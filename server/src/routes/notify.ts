import { Router } from 'express'
import { z } from 'zod'
import { db } from '../db.js'
import { HttpError, wrap } from '../http.js'
import { billsForUnit, getBill, periodLabel, summariseUnit, todayStr, type BillRow } from '../domain.js'
import { type Ctx, type Kind, render, sendMessage } from '../notify.js'

export const notifyRouter = Router()

const channel = z.enum(['sms', 'email', 'both'])
const chans = (c: string): ('sms' | 'email')[] => (c === 'both' ? ['sms', 'email'] : [c as 'sms' | 'email'])

interface Target { label: string; tenantId: number; billIds: number[]; phone: string | null; email: string | null; ctx: Ctx; subject: string }

function baseCtx(unit: any, tenant: any, building: any): Pick<Ctx, 'name' | 'first' | 'unit' | 'building' | 'currency' | 'pay'> {
  return { name: tenant.name, first: tenant.name.split(' ')[0], unit: unit?.label ?? '', building: building.landlord_display_name || building.name, currency: building.currency, pay: building.payment_instructions ?? '' }
}

function billTargets(bills: BillRow[], kind: Kind, buildingId: number): Target[] {
  const building = db.prepare('SELECT * FROM buildings WHERE id = ?').get(buildingId) as any
  const load = (b: BillRow) => {
    const unit = db.prepare('SELECT * FROM units WHERE id = ?').get(b.unit_id) as any
    const lease = db.prepare('SELECT * FROM leases WHERE id = ?').get(b.lease_id) as any
    const tenant = db.prepare('SELECT * FROM tenants WHERE id = ?').get(lease.tenant_id) as any
    return { unit, tenant }
  }
  if (kind === 'bill') {
    return bills.map((b) => {
      const { unit, tenant } = load(b)
      return { label: `${unit.label} · ${tenant.name}`, tenantId: tenant.id, billIds: [b.id], phone: tenant.phone, email: tenant.email, subject: `Bill for unit ${unit.label} – ${periodLabel(b.period)}`,
        ctx: { ...baseCtx(unit, tenant, building), balance: b.balance, total: b.total, due: b.due_date, period: periodLabel(b.period), days_overdue: b.days_overdue } }
    })
  }
  // reminders / custom: one message per lease, combining the selected bills
  const byLease = new Map<number, BillRow[]>()
  bills.forEach((b) => byLease.set(b.lease_id, [...(byLease.get(b.lease_id) ?? []), b]))
  return [...byLease.values()].map((group) => {
    const { unit, tenant } = load(group[0])
    const open = group.filter((b) => b.balance > 0)
    const use = open.length ? open : group
    return { label: `${unit.label} · ${tenant.name}`, tenantId: tenant.id, billIds: group.map((b) => b.id), phone: tenant.phone, email: tenant.email, subject: `Payment reminder – unit ${unit.label}`,
      ctx: {
        ...baseCtx(unit, tenant, building), balance: use.reduce((s, b) => s + b.balance, 0), total: use.reduce((s, b) => s + b.total, 0),
        due: use.map((b) => b.due_date).sort()[0], period: use.map((b) => periodLabel(b.period)).join(', '), days_overdue: Math.max(0, ...use.map((b) => b.days_overdue)),
      } }
  })
}

async function dispatch(targets: Target[], kind: Kind, custom: string | undefined, c: 'sms' | 'email' | 'both', dry: boolean) {
  const planned = targets.map((t) => ({ ...t, text: render(kind, t.ctx, custom) }))
  if (dry) {
    return {
      recipients: planned.length,
      sms: planned.filter((t) => t.phone).length, email: planned.filter((t) => t.email).length,
      samples: planned.slice(0, 4).map((t) => ({ label: t.label, text: t.text, phone: t.phone, email: t.email })),
    }
  }
  const results: { label: string; channel: string; status: string; detail?: string }[] = []
  for (const t of planned) {
    for (const ch of chans(c)) {
      const to = ch === 'sms' ? t.phone : t.email
      if (!to) { results.push({ label: t.label, channel: ch, status: 'skipped', detail: `no ${ch === 'sms' ? 'phone' : 'email'} on file` }); continue }
      try {
        const status = await sendMessage({ billId: t.billIds[0] ?? null, tenantId: t.tenantId, channel: ch, to, subject: t.subject, body: t.text })
        results.push({ label: t.label, channel: ch, status })
      } catch (e: any) { results.push({ label: t.label, channel: ch, status: 'failed', detail: e.message }) }
    }
    if (t.billIds.length) db.prepare(`UPDATE bills SET sent_at = ? WHERE id IN (${t.billIds.map(() => '?').join(',')})`).run(new Date().toISOString(), ...t.billIds)
  }
  const n = (s: string) => results.filter((r) => r.status === s).length
  return { sent: n('sent'), simulated: n('simulated'), failed: n('failed'), skipped: n('skipped'), results }
}

notifyRouter.post('/notify/bills', wrap(async (req, res) => {
  const b = z.object({
    bill_ids: z.array(z.number().int()).max(400).optional(), overdue: z.boolean().optional(),
    channel, kind: z.enum(['bill', 'reminder', 'custom']), body: z.string().max(600).optional(), dry_run: z.boolean().optional(),
  }).parse(req.body)
  if (b.kind === 'custom' && !b.body?.trim()) throw new HttpError(400, 'Write the message to send')
  const bid = req.auth.buildingId
  let bills: BillRow[]
  if (b.overdue) {
    const ids = db.prepare('SELECT b.id FROM bills b JOIN units u ON u.id = b.unit_id WHERE u.building_id = ?').all(bid) as any[]
    bills = ids.map((r) => getBill(r.id)!).filter((x) => x.status === 'overdue')
  } else {
    const ids = [...new Set(b.bill_ids ?? [])]
    bills = ids.flatMap((id) => {
      const own = db.prepare('SELECT b.id FROM bills b JOIN units u ON u.id = b.unit_id WHERE b.id = ? AND u.building_id = ?').get(id, bid)
      return own ? [getBill(id)!] : []
    })
  }
  if (!bills.length) throw new HttpError(400, b.overdue ? 'Nobody is overdue right now' : 'No bills selected')
  res.json(await dispatch(billTargets(bills, b.kind, bid), b.kind, b.body, b.channel, !!b.dry_run))
}))

// Free-form message to selected tenants (placeholders filled from their unit & balance)
notifyRouter.post('/notify/tenants', wrap(async (req, res) => {
  const b = z.object({ tenant_ids: z.array(z.number().int()).min(1).max(400), channel, body: z.string().trim().min(1, 'Write the message to send').max(600), dry_run: z.boolean().optional() }).parse(req.body)
  const targets: Target[] = []
  for (const id of new Set(b.tenant_ids)) {
    const t = db.prepare('SELECT * FROM tenants WHERE id = ? AND landlord_id = ?').get(id, req.auth.landlordId) as any
    if (!t) continue
    const lease = db.prepare('SELECT l.*, u.label AS unit_label, u.building_id FROM leases l JOIN units u ON u.id = l.unit_id WHERE l.tenant_id = ? AND l.active = 1').get(id) as any
    const building = (lease ? db.prepare('SELECT * FROM buildings WHERE id = ?').get(lease.building_id) : db.prepare('SELECT * FROM buildings WHERE id = ?').get(req.auth.buildingId)) as any
    const open = lease ? billsForUnit(lease.unit_id).filter((x) => x.balance > 0) : []
    const sum = lease ? summariseUnit(lease.unit_id, true) : null
    targets.push({
      label: lease ? `${lease.unit_label} · ${t.name}` : t.name, tenantId: t.id, billIds: [], phone: t.phone, email: t.email, subject: `Message from ${building.landlord_display_name || building.name}`,
      ctx: { ...baseCtx(lease ? { label: lease.unit_label } : null, t, building), balance: sum?.balance ?? 0, total: open.reduce((s, x) => s + x.total, 0),
        due: open.map((x) => x.due_date).sort()[0] ?? todayStr(), period: open.map((x) => periodLabel(x.period)).join(', '), days_overdue: Math.max(0, ...open.map((x) => x.days_overdue)) },
    })
  }
  if (!targets.length) throw new HttpError(400, 'No tenants selected')
  res.json(await dispatch(targets, 'custom', b.body, b.channel, !!b.dry_run))
}))

notifyRouter.get('/messages', wrap((req, res) => {
  const rows = db.prepare(`
    SELECT m.id, m.channel, m.recipient, m.body, m.status, m.detail, m.created_at, t.name AS tenant_name
    FROM messages m
    LEFT JOIN bills b ON b.id = m.bill_id
    LEFT JOIN leases l ON l.id = b.lease_id
    JOIN tenants t ON t.id = COALESCE(m.tenant_id, l.tenant_id)
    WHERE t.landlord_id = ? ORDER BY m.id DESC LIMIT 100`).all(req.auth.landlordId)
  res.json(rows)
}))
