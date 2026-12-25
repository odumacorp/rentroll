import { Router } from 'express'
import { z } from 'zod'
import { db, tx } from '../db.js'
import { activeLease, HttpError, ownedTenant, ownedUnit, wrap } from '../http.js'
import { normalisePhone } from '../mpesa.js'
import { renderTenantReportPdf } from '../tenant-report.js'
import { applyPayment, billsForUnit, draftToItems, insertBill, round2, summariseUnit, todayStr } from '../domain.js'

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
      l.id AS lease_id, l.monthly_rent, l.start_date, l.end_date, l.deposit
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

/** Blank stays blank; anything else must be a Kenyan mobile (07xx, 01xx, +254…, 254…) and is stored as 2547XXXXXXXX / 2541XXXXXXXX. */
function cleanPhone(p: string | null | undefined): string | null {
  if (!p || !p.trim()) return null
  try { return normalisePhone(p) } catch { throw new HttpError(400, `"${p.trim()}" is not a valid Kenyan phone number. Use 07xx, 01xx or +254…`) }
}

/** A statement for chosen tenants, for their whole history or a date range. Registered before /tenants/:id so "report.pdf" is not read as an id. */
peopleRouter.get('/tenants/report.pdf', wrap((req, res) => {
  const day = z.string().regex(/^\d{4}-\d{2}-\d{2}$/, 'Choose a date').optional()
  const q = z.object({ ids: z.string().regex(/^\d+(,\d+)*$/, 'Choose at least one tenant'), from: day, to: day }).parse(req.query)
  if (q.from && q.to && q.from > q.to) throw new HttpError(400, 'The first date is after the last')
  const ids = [...new Set(q.ids.split(',').map(Number))].slice(0, 200)
  const owned = ids.filter((id) => db.prepare('SELECT 1 FROM tenants WHERE id = ? AND landlord_id = ?').get(id, req.auth.landlordId))
  if (!owned.length) throw new HttpError(404, 'Tenant not found')
  const doc = renderTenantReportPdf(req.auth.landlordId, owned, q.from, q.to)
  res.setHeader('Content-Type', 'application/pdf')
  res.setHeader('Content-Disposition', `attachment; filename="tenant-statement${owned.length === 1 ? `-${owned[0]}` : ''}.pdf"`)
  doc.pipe(res)
  doc.end()
}))

peopleRouter.post('/tenants', wrap((req, res) => {
  const b = tenantBody.extend({ group_id: groupId }).parse(req.body)
  checkGroup(b.group_id, req.auth.landlordId)
  const id = db.prepare('INSERT INTO tenants (landlord_id, name, phone, email, national_id, group_id) VALUES (?,?,?,?,?,?)')
    .run(req.auth.landlordId, b.name, cleanPhone(b.phone), b.email || null, b.national_id || null, b.group_id ?? null).lastInsertRowid
  res.json(db.prepare('SELECT * FROM tenants WHERE id = ?').get(id))
}))

// Import many tenants at once (from a spreadsheet, CSV or pasted table). `dry_run` validates only.
// Rows with a Unit that is vacant in the current property also get a lease (rent from the row or the unit's price).
const importRow = z.object({
  name: z.string().trim().default(''), phone: z.string().trim().default(''), email: z.string().trim().default(''),
  national_id: z.string().trim().default(''), group: z.string().trim().default(''), unit: z.string().trim().default(''),
  rent: z.number().finite().min(0).nullish(), deposit: z.number().finite().min(0).nullish(), garbage: z.number().finite().min(0).nullish(), paid: z.number().finite().min(0).nullish(), start_date: z.string().trim().default(''),
})
peopleRouter.post('/tenants/import', wrap((req, res) => {
  const b = z.object({ rows: z.array(importRow).min(1).max(1000), dry_run: z.boolean().default(false) }).parse(req.body)
  const lid = req.auth.landlordId
  const groups = new Map((db.prepare('SELECT id, name FROM tenant_groups WHERE landlord_id = ?').all(lid) as any[]).map((g) => [g.name.toLowerCase(), g.id as number]))
  const units = new Map((db.prepare('SELECT * FROM units WHERE building_id = ? AND removed_at IS NULL').all(req.auth.buildingId) as any[]).map((u) => [String(u.label).toLowerCase(), u]))
  const existingPhones = new Set((db.prepare('SELECT phone FROM tenants WHERE landlord_id = ? AND phone IS NOT NULL').all(lid) as any[]).map((r) => r.phone))
  const usedUnits = new Set<number>(), seenPhones = new Set<string>()
  const today = todayStr()
  type Plan = { row: number; name: string; phone: string | null; email: string | null; national_id: string | null; group: string; unit: any | null; rent: number; deposit: number; garbage: number; paid: number; start: string }
  const plans: Plan[] = [], results: { row: number; status: 'ok' | 'error' | 'warning'; message: string }[] = []
  b.rows.forEach((r, i) => {
    const row = i + 1
    const fail = (message: string) => results.push({ row, status: 'error', message })
    if (!r.name) return fail('Name is missing')
    let phone: string | null = null
    if (r.phone) { try { phone = normalisePhone(r.phone) } catch { return fail(`Phone "${r.phone}" is not a valid Kenyan number`) } }
    if (r.email && !z.string().email().safeParse(r.email).success) return fail(`Email "${r.email}" is not valid`)
    if (r.start_date && !/^\d{4}-\d{2}-\d{2}$/.test(r.start_date)) return fail('Start date must be YYYY-MM-DD')
    let unit: any = null, rent = 0
    if (r.unit) {
      unit = units.get(r.unit.toLowerCase())
      if (!unit) return fail(`Unit "${r.unit}" does not exist in this property`)
      if (activeLease(unit.id) || usedUnits.has(unit.id)) return fail(`Unit ${unit.label} already has a tenant`)
      rent = r.rent ?? unit.price ?? 0
      if (!rent) return fail(`Unit ${unit.label} has no price. Add a Rent column value`)
      usedUnits.add(unit.id)
    }
    const warn: string[] = []
    if (phone && (existingPhones.has(phone) || seenPhones.has(phone))) warn.push('a tenant with this phone already exists (added anyway)')
    if (phone) seenPhones.add(phone)
    if (r.group && !groups.has(r.group.toLowerCase())) warn.push(`group "${r.group}" will be created`)
    plans.push({ row, name: r.name, phone, email: r.email || null, national_id: r.national_id || null, group: r.group, unit, rent, deposit: r.deposit ?? 0, garbage: r.garbage ?? 0, paid: r.paid ?? 0, start: r.start_date || today })
    results.push({ row, status: warn.length ? 'warning' : 'ok', message: [unit ? `assign to ${unit.label}` : '', ...warn].filter(Boolean).join('; ') })
  })
  const bad = results.filter((x) => x.status === 'error').length
  if (b.dry_run || !plans.length) return res.json({ imported: 0, skipped: bad, results })
  tx(() => {
    for (const p of plans) {
      let gid: number | null = null
      if (p.group) {
        gid = groups.get(p.group.toLowerCase()) ?? null
        if (!gid) { gid = Number(db.prepare('INSERT INTO tenant_groups (landlord_id, name) VALUES (?,?)').run(lid, p.group).lastInsertRowid); groups.set(p.group.toLowerCase(), gid) }
      }
      const tid = Number(db.prepare('INSERT INTO tenants (landlord_id, name, phone, email, national_id, group_id) VALUES (?,?,?,?,?,?)').run(lid, p.name, p.phone, p.email, p.national_id, gid).lastInsertRowid)
      if (p.unit) {
        const lid2 = Number(db.prepare('INSERT INTO leases (unit_id, tenant_id, start_date, monthly_rent, deposit, garbage) VALUES (?,?,?,?,?,?)').run(p.unit.id, tid, p.start, p.rent, p.deposit, p.garbage).lastInsertRowid)
        billMoveIn(p.unit.id, lid2, p.start.slice(0, 7) > today.slice(0, 7) ? p.start.slice(0, 7) : today.slice(0, 7), p.rent, p.garbage, p.start)
        const beyond = round2(p.paid - p.deposit)
        if (beyond > 0) applyPayment({ unitId: p.unit.id, leaseId: lid2, billId: null, amount: beyond, method: 'cash', reference: null, paidAt: today, note: 'Paid at move-in (imported)' })
      }
    }
  })
  res.json({ imported: plans.length, skipped: bad, results })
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
    .run(b.name, cleanPhone(b.phone), b.email || null, b.national_id || null, b.group_id === undefined ? t.group_id : b.group_id, t.id)
  res.json(db.prepare('SELECT * FROM tenants WHERE id = ?').get(t.id))
}))

// Tenant records are kept for future reference: they can be edited, never deleted.
peopleRouter.delete('/tenants/:id', wrap((req, res) => {
  ownedTenant(Number(req.params.id), req.auth.landlordId)
  throw new HttpError(409, 'Tenant records are kept for future reference and cannot be deleted.')
}))

// the full record: every tenancy, past and present, across the landlord's properties
peopleRouter.get('/tenancies', wrap((req, res) => {
  res.json(db.prepare(`SELECT l.id, l.active, l.start_date, l.end_date, l.moved_out_on, l.monthly_rent, l.deposit, l.deposit_refunded, l.deposit_deductions, l.move_out_note,
      t.id AS tenant_id, t.name, t.phone, t.email, t.national_id, u.label AS unit_label, b.name AS building_name
    FROM leases l JOIN tenants t ON t.id = l.tenant_id JOIN units u ON u.id = l.unit_id JOIN buildings b ON b.id = u.building_id
    WHERE t.landlord_id = ? ORDER BY l.active, COALESCE(l.moved_out_on, l.start_date) DESC, l.id DESC`).all(req.auth.landlordId))
}))

// payment and bill records across the landlord's properties, deleted units included
peopleRouter.get('/history/payments', wrap((req, res) => {
  res.json(db.prepare(`SELECT p.id, p.paid_at, p.amount, p.method, p.reference, bl.period, t.name, u.label AS unit_label, b.name AS building_name
    FROM payments p JOIN units u ON u.id = p.unit_id JOIN buildings b ON b.id = u.building_id
    LEFT JOIN leases l ON l.id = p.lease_id LEFT JOIN tenants t ON t.id = l.tenant_id LEFT JOIN bills bl ON bl.id = p.bill_id
    WHERE b.landlord_id = ? ORDER BY p.paid_at DESC, p.id DESC`).all(req.auth.landlordId))
}))
peopleRouter.get('/history/bills', wrap((req, res) => {
  res.json(db.prepare(`SELECT bl.id, bl.period, bl.issue_date, bl.due_date, bl.total,
      COALESCE((SELECT SUM(p.amount) FROM payments p WHERE p.bill_id = bl.id), 0) AS paid, t.name, u.label AS unit_label, b.name AS building_name
    FROM bills bl JOIN units u ON u.id = bl.unit_id JOIN buildings b ON b.id = u.building_id JOIN leases l ON l.id = bl.lease_id JOIN tenants t ON t.id = l.tenant_id
    WHERE b.landlord_id = ? ORDER BY bl.period DESC, bl.id DESC`).all(req.auth.landlordId))
}))

// recent bills and payments for this person (current and past tenancies)
peopleRouter.get('/tenants/:id/activity', wrap((req, res) => {
  const t = ownedTenant(Number(req.params.id), req.auth.landlordId)
  const bills = db.prepare(`SELECT bl.id, bl.period, bl.due_date, bl.total, COALESCE((SELECT SUM(p.amount) FROM payments p WHERE p.bill_id = bl.id), 0) AS paid, u.label AS unit_label
    FROM bills bl JOIN leases l ON l.id = bl.lease_id JOIN units u ON u.id = bl.unit_id WHERE l.tenant_id = ? ORDER BY bl.period DESC, bl.id DESC LIMIT 12`).all(t.id)
  const payments = db.prepare(`SELECT p.id, p.paid_at, p.amount, p.method, p.reference, u.label AS unit_label
    FROM payments p JOIN leases l ON l.id = p.lease_id JOIN units u ON u.id = p.unit_id WHERE l.tenant_id = ? ORDER BY p.paid_at DESC, p.id DESC LIMIT 12`).all(t.id)
  res.json({ bills, payments })
}))

// every tenancy this person has had, across properties
peopleRouter.get('/tenants/:id/history', wrap((req, res) => {
  const t = ownedTenant(Number(req.params.id), req.auth.landlordId)
  res.json(db.prepare(`SELECT l.id, l.active, l.start_date, l.end_date, l.moved_out_on, l.monthly_rent, l.deposit, l.deposit_refunded, l.deposit_deductions, l.move_out_note,
      u.label AS unit_label, b.name AS building_name
    FROM leases l JOIN units u ON u.id = l.unit_id JOIN buildings b ON b.id = u.building_id
    WHERE l.tenant_id = ? ORDER BY l.id DESC`).all(t.id))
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
  garbage: z.number().min(0).default(0),   // optional monthly garbage fee, added to every bill
  paid: z.number().min(0).default(0),      // total received at move-in (deposit + first rent + garbage)
  paid_method: z.enum(['cash', 'bank', 'mpesa']).default('cash'), paid_reference: z.string().trim().nullish(),
})
/** Bills the first month's rent (and garbage fee) when a tenant is assigned, so the move-in payment counts against a real bill.
 *  Bulk billing skips a unit that already has a bill for the period, so the month is not billed twice. */
function billMoveIn(unitId: number, leaseId: number, period: string, rent: number, garbage: number, startDate: string) {
  const items = draftToItems({ unit_id: unitId, rent, water: { mode: 'none' }, electricity: { mode: 'none' },
    custom: garbage > 0 ? [{ description: 'Garbage collection', amount: garbage }] : [] }, period)
  if (!items.length || db.prepare('SELECT 1 FROM bills WHERE unit_id = ? AND period = ?').get(unitId, period)) return
  const today = todayStr()
  insertBill({ unitId, leaseId, period, issue: today, due: startDate > today ? startDate : today, note: 'Move-in', items })
}

peopleRouter.post('/units/:id/lease', wrap((req, res) => {
  const unit = ownedUnit(Number(req.params.id), req.auth.buildingId)
  const b = leaseBody.parse(req.body)
  if (activeLease(unit.id)) throw new HttpError(409, 'This unit already has an active tenant. Move them out first.')
  if (b.end_date && b.end_date < b.start_date) throw new HttpError(400, 'Lease end is before its start')
  const lease = tx(() => {
    let tenantId = b.tenant_id
    if (tenantId) ownedTenant(tenantId, req.auth.landlordId)
    else if (b.tenant) tenantId = Number(db.prepare('INSERT INTO tenants (landlord_id, name, phone, email, national_id) VALUES (?,?,?,?,?)')
      .run(req.auth.landlordId, b.tenant.name, cleanPhone(b.tenant.phone), b.tenant.email || null, b.tenant.national_id || null).lastInsertRowid)
    else throw new HttpError(400, 'Choose or enter a tenant')
    const id = db.prepare('INSERT INTO leases (unit_id, tenant_id, start_date, end_date, monthly_rent, deposit, garbage) VALUES (?,?,?,?,?,?,?)')
      .run(unit.id, tenantId, b.start_date, b.end_date || null, b.monthly_rent, b.deposit, b.garbage).lastInsertRowid
    // The deposit is held, not income: only what was paid beyond it is recorded as a payment (credit for the first bills).
    const beyondDeposit = round2(b.paid - b.deposit)
    billMoveIn(unit.id, Number(id), b.start_date.slice(0, 7), b.monthly_rent, b.garbage, b.start_date)
    if (beyondDeposit > 0) {
      let ref = b.paid_reference || null
      if (b.paid_method === 'mpesa') {
        ref = (ref ?? '').toUpperCase()
        if (!/^[A-Z0-9]{8,12}$/.test(ref)) throw new HttpError(400, 'Enter the M-Pesa transaction code (e.g. SGH7K2LMNP)')
      }
      applyPayment({ unitId: unit.id, leaseId: Number(id), billId: null, amount: beyondDeposit, method: b.paid_method, reference: ref, paidAt: todayStr(), note: 'Paid at move-in' })
    }
    return db.prepare('SELECT * FROM leases WHERE id = ?').get(id)
  })
  res.json(lease)
}))

peopleRouter.put('/leases/:id', wrap((req, res) => {
  const l = db.prepare('SELECT l.* FROM leases l JOIN units u ON u.id = l.unit_id JOIN buildings bd ON bd.id = u.building_id WHERE l.id = ? AND bd.landlord_id = ?').get(Number(req.params.id), req.auth.landlordId) as any // any of this landlord's properties
  if (!l) throw new HttpError(404, 'Lease not found')
  const b = z.object({ start_date: date, end_date: date.nullish().or(z.literal('')), monthly_rent: z.number().min(0), deposit: z.number().min(0), garbage: z.number().min(0).optional() }).parse(req.body)
  if (b.end_date && b.end_date < b.start_date) throw new HttpError(400, 'Lease end is before its start')
  db.prepare('UPDATE leases SET start_date=?, end_date=?, monthly_rent=?, deposit=?, garbage=? WHERE id=?').run(b.start_date, b.end_date || null, b.monthly_rent, b.deposit, b.garbage ?? l.garbage, l.id)
  res.json({ ok: true })
}))

// Transfer: the tenant moves to a vacant unit. The old tenancy is closed and kept; deposit and credit go with them.
peopleRouter.post('/leases/:id/transfer', wrap((req, res) => {
  const l = db.prepare('SELECT l.*, u.label FROM leases l JOIN units u ON u.id = l.unit_id WHERE l.id = ? AND u.building_id = ?').get(Number(req.params.id), req.auth.buildingId) as any
  if (!l || !l.active) throw new HttpError(404, 'Active lease not found')
  const b = z.object({ unit_id: z.number().int(), date: date.default(todayStr()), monthly_rent: z.number().min(0), deposit: z.number().min(0) }).parse(req.body)
  const to = ownedUnit(b.unit_id, req.auth.buildingId)
  if (to.id === l.unit_id) throw new HttpError(400, 'Choose a different unit')
  if (activeLease(to.id)) throw new HttpError(409, `${to.label} already has a tenant`)
  if (billsForUnit(to.id).some((x) => x.balance > 0)) throw new HttpError(409, `${to.label} still has money owed by a former tenant. Settle it first.`)
  if (billsForUnit(l.unit_id).some((x) => x.balance > 0)) throw new HttpError(409, `Money is still owed on ${l.label}. Record the payment before moving the tenant.`)
  if (b.date < l.start_date) throw new HttpError(400, 'The move date is before the tenancy started')
  const lease = tx(() => {
    db.prepare('UPDATE leases SET active = 0, moved_out_on = ?, end_date = ?, move_out_note = ? WHERE id = ?')
      .run(b.date, b.date, `Moved to unit ${to.label}; deposit carried over`, l.id)
    const id = db.prepare('INSERT INTO leases (unit_id, tenant_id, start_date, end_date, monthly_rent, deposit, garbage) VALUES (?,?,?,?,?,?,?)')
      .run(to.id, l.tenant_id, b.date, l.end_date && l.end_date > b.date ? l.end_date : null, b.monthly_rent, b.deposit, l.garbage ?? 0).lastInsertRowid
    db.prepare('UPDATE payments SET unit_id = ?, lease_id = ? WHERE unit_id = ? AND lease_id = ? AND bill_id IS NULL').run(to.id, id, l.unit_id, l.id)
    return db.prepare('SELECT * FROM leases WHERE id = ?').get(id)
  })
  res.json(lease)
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
