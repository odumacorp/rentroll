import { Router } from 'express'
import { z } from 'zod'
import { db, tx } from '../db.js'
import { activeLease, HttpError, ownedTenant, ownedUnit, wrap } from '../http.js'
import { applyPayment, billsForUnit, round2, summariseUnit, todayStr } from '../domain.js'

export const peopleRouter = Router()

const tenantBody = z.object({
  name: z.string().trim().min(1), phone: z.string().trim().nullish(), email: z.string().trim().email().nullish().or(z.literal('')),
  national_id: z.string().trim().nullish(),
})
const date = z.string().regex(/^\d{4}-\d{2}-\d{2}$/, 'Use a valid date')

const groupId = z.number().int().nullish()
function checkGroup(id: number | null | undefined, landlordId: number) {
  if (id && !db.prepare('SELECT 1 FROM tenant_groups WHERE id = ? AND landlord_id = ?').get(id, landlordId)) throw new HttpError(400, 'Unknown group')
}

peopleRouter.get('/tenants', wrap((req, res) => {
  const all = req.query.scope === 'all'
  const rows = db.prepare(`
    SELECT t.*, g.name AS group_name, g.color AS group_color,
      u.id AS unit_id, u.label AS unit_label, u.type AS unit_type, u.floor AS unit_floor, b.id AS building_id, b.name AS building_name,
      l.monthly_rent, l.start_date, l.end_date, l.deposit
    FROM tenants t
    LEFT JOIN tenant_groups g ON g.id = t.group_id
    LEFT JOIN leases l ON l.tenant_id = t.id AND l.active = 1
    LEFT JOIN units u ON u.id = l.unit_id
    LEFT JOIN buildings b ON b.id = u.building_id
    WHERE t.landlord_id = ? ${all ? '' : 'AND (u.id IS NULL OR u.building_id = ?)'}
    ORDER BY t.name COLLATE NOCASE`).all(...(all ? [req.auth.landlordId] : [req.auth.landlordId, req.auth.buildingId])) as any[]
  res.json(rows.map((r) => {
    const s = r.unit_id ? summariseUnit(r.unit_id, true) : null
    return { ...r, balance: s?.balance ?? 0, overdue_amount: s?.overdue_amount ?? 0, days_overdue: s?.oldest_days_overdue ?? 0 }
  }))
}))

peopleRouter.post('/tenants', wrap((req, res) => {
  const b = tenantBody.extend({ group_id: groupId }).parse(req.body)
  checkGroup(b.group_id, req.auth.landlordId)
  const id = db.prepare('INSERT INTO tenants (landlord_id, name, phone, email, national_id, group_id) VALUES (?,?,?,?,?,?)')
    .run(req.auth.landlordId, b.name, b.phone || null, b.email || null, b.national_id || null, b.group_id ?? null).lastInsertRowid
  res.json(db.prepare('SELECT * FROM tenants WHERE id = ?').get(id))
}))

// Bulk edit: group, lease end date, rent (set / % change). Registered before /tenants/:id.
peopleRouter.put('/tenants/bulk', wrap((req, res) => {
  const b = z.object({
    ids: z.array(z.number().int()).min(1).max(500), group_id: groupId, set_group: z.boolean().default(false),
    lease_end: date.optional(), rent: z.object({ mode: z.enum(['set', 'percent']), value: z.number() }).optional(),
  }).parse(req.body)
  if (b.set_group) checkGroup(b.group_id, req.auth.landlordId)
  if (b.rent && b.rent.mode === 'set' && b.rent.value < 0) throw new HttpError(400, 'Rent cannot be negative')
  if (b.rent && b.rent.mode === 'percent' && b.rent.value <= -100) throw new HttpError(400, 'A decrease of 100% or more is not allowed')
  let tenants = 0, leases = 0
  tx(() => {
    for (const id of new Set(b.ids)) {
      const t = db.prepare('SELECT id FROM tenants WHERE id = ? AND landlord_id = ?').get(id, req.auth.landlordId)
      if (!t) continue
      tenants++
      if (b.set_group) db.prepare('UPDATE tenants SET group_id = ? WHERE id = ?').run(b.group_id ?? null, id)
      const l = db.prepare('SELECT id, monthly_rent, start_date FROM leases WHERE tenant_id = ? AND active = 1').get(id) as any
      if (!l) continue
      if (b.lease_end) {
        if (b.lease_end < l.start_date) throw new HttpError(400, 'Lease end is before a selected lease starts')
        db.prepare('UPDATE leases SET end_date = ? WHERE id = ?').run(b.lease_end, l.id); leases++
      }
      if (b.rent) {
        const next = b.rent.mode === 'set' ? b.rent.value : round2(l.monthly_rent * (1 + b.rent.value / 100))
        db.prepare('UPDATE leases SET monthly_rent = ? WHERE id = ?').run(round2(next), l.id)
        if (!b.lease_end) leases++
      }
    }
  })
  res.json({ tenants, leases })
}))

peopleRouter.put('/tenants/:id', wrap((req, res) => {
  const t = ownedTenant(Number(req.params.id), req.auth.landlordId)
  const b = tenantBody.extend({ group_id: groupId }).parse(req.body)
  if (b.group_id !== undefined) checkGroup(b.group_id, req.auth.landlordId)
  db.prepare('UPDATE tenants SET name=?, phone=?, email=?, national_id=?, group_id=? WHERE id=?')
    .run(b.name, b.phone || null, b.email || null, b.national_id || null, b.group_id === undefined ? t.group_id : b.group_id, t.id)
  res.json(db.prepare('SELECT * FROM tenants WHERE id = ?').get(t.id))
}))

peopleRouter.delete('/tenants/:id', wrap((req, res) => {
  const t = ownedTenant(Number(req.params.id), req.auth.landlordId)
  if (db.prepare('SELECT 1 FROM leases WHERE tenant_id = ?').get(t.id)) throw new HttpError(409, 'This tenant has lease history and cannot be deleted. Move them out instead.')
  db.prepare('DELETE FROM tenants WHERE id = ?').run(t.id)
  res.json({ ok: true })
}))

// ---------- tenant groups ----------
peopleRouter.get('/tenant-groups', wrap((req, res) => {
  res.json(db.prepare('SELECT g.*, (SELECT COUNT(*) FROM tenants t WHERE t.group_id = g.id) AS count FROM tenant_groups g WHERE g.landlord_id = ? ORDER BY g.name COLLATE NOCASE').all(req.auth.landlordId))
}))
const groupBody = z.object({ name: z.string().trim().min(1).max(40), color: z.string().regex(/^#[0-9a-fA-F]{6}$/) })
peopleRouter.post('/tenant-groups', wrap((req, res) => {
  const b = groupBody.parse(req.body)
  const id = db.prepare('INSERT INTO tenant_groups (landlord_id, name, color) VALUES (?,?,?)').run(req.auth.landlordId, b.name, b.color).lastInsertRowid
  res.json(db.prepare('SELECT * FROM tenant_groups WHERE id = ?').get(id))
}))
peopleRouter.put('/tenant-groups/:id', wrap((req, res) => {
  const b = groupBody.parse(req.body)
  const r = db.prepare('UPDATE tenant_groups SET name = ?, color = ? WHERE id = ? AND landlord_id = ?').run(b.name, b.color, Number(req.params.id), req.auth.landlordId)
  if (!r.changes) throw new HttpError(404, 'Group not found')
  res.json({ ok: true })
}))
peopleRouter.delete('/tenant-groups/:id', wrap((req, res) => {
  const id = Number(req.params.id)
  tx(() => {
    db.prepare('UPDATE tenants SET group_id = NULL WHERE group_id = ? AND landlord_id = ?').run(id, req.auth.landlordId)
    db.prepare('DELETE FROM tenant_groups WHERE id = ? AND landlord_id = ?').run(id, req.auth.landlordId)
  })
  res.json({ ok: true })
}))

// Assign a tenant (existing or new) to a vacant unit
const leaseBody = z.object({
  tenant_id: z.number().int().optional(),
  tenant: tenantBody.optional(),
  start_date: date, end_date: date.nullish().or(z.literal('')),
  monthly_rent: z.number().min(0), deposit: z.number().min(0),
})
peopleRouter.post('/units/:id/lease', wrap((req, res) => {
  const unit = ownedUnit(Number(req.params.id), req.auth.buildingId)
  const b = leaseBody.parse(req.body)
  if (activeLease(unit.id)) throw new HttpError(409, 'This unit already has an active tenant. Move them out first.')
  if (b.end_date && b.end_date < b.start_date) throw new HttpError(400, 'Lease end is before its start')
  const lease = tx(() => {
    let tenantId = b.tenant_id
    if (tenantId) ownedTenant(tenantId, req.auth.landlordId)
    else if (b.tenant) tenantId = Number(db.prepare('INSERT INTO tenants (landlord_id, name, phone, email, national_id) VALUES (?,?,?,?,?)')
      .run(req.auth.landlordId, b.tenant.name, b.tenant.phone || null, b.tenant.email || null, b.tenant.national_id || null).lastInsertRowid)
    else throw new HttpError(400, 'Choose or enter a tenant')
    const id = db.prepare('INSERT INTO leases (unit_id, tenant_id, start_date, end_date, monthly_rent, deposit) VALUES (?,?,?,?,?,?)')
      .run(unit.id, tenantId, b.start_date, b.end_date || null, b.monthly_rent, b.deposit).lastInsertRowid
    return db.prepare('SELECT * FROM leases WHERE id = ?').get(id)
  })
  res.json(lease)
}))

peopleRouter.put('/leases/:id', wrap((req, res) => {
  const l = db.prepare('SELECT l.* FROM leases l JOIN units u ON u.id = l.unit_id WHERE l.id = ? AND u.building_id = ?').get(Number(req.params.id), req.auth.buildingId) as any
  if (!l) throw new HttpError(404, 'Lease not found')
  const b = z.object({ start_date: date, end_date: date.nullish().or(z.literal('')), monthly_rent: z.number().min(0), deposit: z.number().min(0) }).parse(req.body)
  if (b.end_date && b.end_date < b.start_date) throw new HttpError(400, 'Lease end is before its start')
  db.prepare('UPDATE leases SET start_date=?, end_date=?, monthly_rent=?, deposit=? WHERE id=?').run(b.start_date, b.end_date || null, b.monthly_rent, b.deposit, l.id)
  res.json({ ok: true })
}))

// Move-out: end lease, mark unit vacant, settle the deposit.
peopleRouter.post('/leases/:id/move-out', wrap((req, res) => {
  const l = db.prepare('SELECT l.* FROM leases l JOIN units u ON u.id = l.unit_id WHERE l.id = ? AND u.building_id = ?').get(Number(req.params.id), req.auth.buildingId) as any
  if (!l || !l.active) throw new HttpError(404, 'Active lease not found')
  const b = z.object({
    moved_out_on: date.default(todayStr()), deposit_refunded: z.number().min(0), deposit_deductions: z.number().min(0),
    apply_deductions_to_balance: z.boolean().default(true), note: z.string().nullish(),
  }).parse(req.body)
  if (round2(b.deposit_refunded + b.deposit_deductions) > l.deposit) throw new HttpError(400, `Refund + deductions exceed the deposit held (${l.deposit})`)
  const result = tx(() => {
    let applied = 0
    if (b.apply_deductions_to_balance && b.deposit_deductions > 0) {
      const owed = round2(billsForUnit(l.unit_id).reduce((s, x) => s + x.balance, 0))
      applied = round2(Math.min(owed, b.deposit_deductions))
      if (applied > 0) applyPayment({ unitId: l.unit_id, leaseId: l.id, amount: applied, method: 'deposit', paidAt: b.moved_out_on, note: 'Deducted from deposit at move-out' })
    }
    db.prepare('UPDATE leases SET active = 0, moved_out_on = ?, end_date = ?, deposit_refunded = ?, deposit_deductions = ?, move_out_note = ? WHERE id = ?')
      .run(b.moved_out_on, b.moved_out_on, b.deposit_refunded, b.deposit_deductions, b.note ?? null, l.id)
    const left = round2(billsForUnit(l.unit_id).reduce((s, x) => s + x.balance, 0))
    return { applied_to_balance: applied, unpaid_balance: left }
  })
  res.json(result)
}))
