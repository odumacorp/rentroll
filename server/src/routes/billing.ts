import { Router } from 'express'
import { z } from 'zod'
import { db, tx } from '../db.js'
import { HttpError, activeLease, ownedBill, ownedUnit, wrap } from '../http.js'
import {
  absorbCredit, addDays, applyPayment, billItems, draftToItems, getBill, insertBill, lastReadings, periodLabel, round2, todayStr, type BillDraft,
} from '../domain.js'
import { render, sendMessage } from '../notify.js'
import { renderBillPdf } from '../pdf.js'
import { darajaConfigured, normalisePhone, stkPush } from '../mpesa.js'

export const billingRouter = Router()

const date = z.string().regex(/^\d{4}-\d{2}-\d{2}$/, 'Use a valid date')
const period = z.string().regex(/^\d{4}-(0[1-9]|1[0-2])$/, 'Period must be YYYY-MM')
const num = z.number().finite()

const utility = z.object({
  mode: z.enum(['metered', 'flat', 'token', 'none']),
  prev: num.nullish(), curr: num.nullish(), rate: num.nullish(), flat: num.nullish(),
})
const draftSchema = z.object({
  unit_id: z.number().int(), rent: num.min(0),
  water: utility, electricity: utility,
  custom: z.array(z.object({ description: z.string(), amount: num })).default([]),
})

function defaultDue(per: string, dueDay: number, issue: string): string {
  const d = `${per}-${String(dueDay).padStart(2, '0')}`
  return d >= issue ? d : addDays(issue, 7)
}

function makeDraft(unit: any, lease: any, building: any): BillDraft {
  const last = lastReadings(unit.id)
  return {
    unit_id: unit.id, rent: lease.monthly_rent,
    water: { mode: unit.water_mode, prev: last.water, curr: null, rate: building.water_rate, flat: unit.water_flat },
    electricity: { mode: unit.elec_mode, prev: last.electricity, curr: null, rate: building.electricity_rate, flat: unit.elec_flat },
    custom: lease.garbage > 0 ? [{ description: 'Garbage collection', amount: lease.garbage }] : [],
  }
}

// Prefilled draft for one unit (used by "Issue bill")
billingRouter.get('/units/:id/draft', wrap((req, res) => {
  const unit = ownedUnit(Number(req.params.id), req.auth.buildingId)
  const lease = activeLease(unit.id)
  if (!lease) throw new HttpError(400, 'This unit is vacant')
  const building = db.prepare('SELECT * FROM buildings WHERE id = ?').get(req.auth.buildingId) as any
  const per = period.parse(req.query.period ?? todayStr().slice(0, 7))
  const issue = todayStr()
  res.json({ period: per, issue_date: issue, due_date: defaultDue(per, building.due_day, issue), draft: makeDraft(unit, lease, building) })
}))

// Bulk preview: one draft per occupied unit, flagged if already billed for the period
billingRouter.post('/billing/preview', wrap((req, res) => {
  const { period: per } = z.object({ period }).parse(req.body)
  const building = db.prepare('SELECT * FROM buildings WHERE id = ?').get(req.auth.buildingId) as any
  const issue = todayStr()
  const units = db.prepare('SELECT * FROM units WHERE building_id = ? ORDER BY floor, position').all(req.auth.buildingId) as any[]
  const rows = []
  for (const u of units) {
    const lease = activeLease(u.id)
    if (!lease) continue
    const tenant = db.prepare('SELECT name FROM tenants WHERE id = ?').get(lease.tenant_id) as any
    const existing = db.prepare('SELECT id, total FROM bills WHERE unit_id = ? AND period = ?').get(u.id, per) as any
    rows.push({ unit_id: u.id, label: u.label, tenant_name: tenant.name, already_billed: existing ?? null, draft: makeDraft(u, lease, building) })
  }
  res.json({ period: per, issue_date: issue, due_date: defaultDue(per, building.due_day, issue), rows })
}))

async function notifyBill(billId: number, channels: ('sms' | 'email')[]) {
  const b = getBill(billId)!
  const unit = db.prepare('SELECT * FROM units WHERE id = ?').get(b.unit_id) as any
  const building = db.prepare('SELECT * FROM buildings WHERE id = ?').get(unit.building_id) as any
  const lease = db.prepare('SELECT * FROM leases WHERE id = ?').get(b.lease_id) as any
  const tenant = db.prepare('SELECT * FROM tenants WHERE id = ?').get(lease.tenant_id) as any
  const body = render('bill', {
    name: tenant.name, first: tenant.name.split(' ')[0], unit: unit.label, building: building.landlord_display_name || building.name, currency: building.currency,
    balance: b.balance, total: b.total, due: b.due_date, period: periodLabel(b.period), days_overdue: b.days_overdue, pay: building.payment_instructions ?? '',
  })
  const results: string[] = []
  for (const ch of channels) {
    const to = ch === 'sms' ? tenant.phone : tenant.email
    if (!to) { results.push(`${unit.label} ${ch}: tenant has no ${ch === 'sms' ? 'phone' : 'email'}`); continue }
    results.push(`${unit.label} ${ch}: ${await sendMessage({ billId, channel: ch, to, subject: `Bill for unit ${unit.label} – ${b.period}`, body })}`)
  }
  db.prepare('UPDATE bills SET sent_at = ? WHERE id = ?').run(new Date().toISOString(), billId)
  return results
}
const channelList = (c: string | null | undefined): ('sms' | 'email')[] => (c === 'both' ? ['sms', 'email'] : c === 'sms' ? ['sms'] : c === 'email' ? ['email'] : [])

const generateBody = z.object({
  period, issue_date: date, due_date: date, drafts: z.array(draftSchema).min(1),
  notify: z.enum(['sms', 'email', 'both']).nullish(),
})
billingRouter.post('/billing/generate', wrap(async (req, res) => {
  const b = generateBody.parse(req.body)
  if (b.due_date < b.issue_date) throw new HttpError(400, 'Due date is before the issue date')
  const created: number[] = [], skipped: string[] = []
  tx(() => {
    for (const d of b.drafts) {
      const unit = ownedUnit(d.unit_id, req.auth.buildingId)
      const lease = activeLease(unit.id)
      if (!lease) { skipped.push(`${unit.label} (vacant)`); continue }
      if (db.prepare('SELECT 1 FROM bills WHERE unit_id = ? AND period = ?').get(unit.id, b.period)) { skipped.push(`${unit.label} (already billed)`); continue }
      try {
        created.push(insertBill({ unitId: unit.id, leaseId: lease.id, period: b.period, issue: b.issue_date, due: b.due_date, items: draftToItems(d, b.period) }))
      } catch (e: any) { throw new HttpError(400, `Unit ${unit.label}: ${e.message}`) }
      absorbCredit(unit.id)
    }
  })
  const notices: string[] = []
  for (const id of created) {
    try { if (b.notify) notices.push(...(await notifyBill(id, channelList(b.notify)))) } catch (e: any) { notices.push(e.message) }
  }
  res.json({ created: created.length, skipped, notices })
}))

billingRouter.post('/units/:id/bills', wrap((req, res) => {
  const unit = ownedUnit(Number(req.params.id), req.auth.buildingId)
  const lease = activeLease(unit.id)
  if (!lease) throw new HttpError(400, 'This unit is vacant')
  const b = z.object({ period, issue_date: date, due_date: date, draft: draftSchema, note: z.string().nullish() }).parse(req.body)
  if (b.due_date < b.issue_date) throw new HttpError(400, 'Due date is before the issue date')
  const id = tx(() => {
    const bid = insertBill({ unitId: unit.id, leaseId: lease.id, period: b.period, issue: b.issue_date, due: b.due_date, note: b.note, items: draftToItems({ ...b.draft, unit_id: unit.id }, b.period) })
    absorbCredit(unit.id)
    return bid
  })
  res.json(getBill(id))
}))

billingRouter.get('/bills', wrap((req, res) => {
  const per = req.query.period ? period.parse(req.query.period) : null
  const rows = db.prepare(`
    SELECT b.id, u.label AS unit_label, u.id AS unit_id, t.name AS tenant_name
    FROM bills b JOIN units u ON u.id = b.unit_id JOIN leases l ON l.id = b.lease_id JOIN tenants t ON t.id = l.tenant_id
    WHERE u.building_id = ? ${per ? 'AND b.period = ?' : ''} ORDER BY b.period DESC, u.floor, u.position`).all(...(per ? [req.auth.buildingId, per] : [req.auth.buildingId])) as any[]
  let out = rows.map((r) => ({ ...getBill(r.id)!, unit_label: r.unit_label, tenant_name: r.tenant_name }))
  if (req.query.status) out = out.filter((b) => b.status === req.query.status)
  res.json(out)
}))

billingRouter.get('/bills/:id', wrap((req, res) => {
  const row = ownedBill(Number(req.params.id), req.auth.buildingId)
  res.json({ ...getBill(row.id), items: billItems(row.id), messages: db.prepare('SELECT * FROM messages WHERE bill_id = ? ORDER BY id DESC').all(row.id) })
}))

billingRouter.delete('/bills/:id', wrap((req, res) => {
  const row = ownedBill(Number(req.params.id), req.auth.buildingId)
  if (getBill(row.id)!.paid > 0) throw new HttpError(409, 'This bill has payments recorded. Delete those payments first.')
  db.prepare('DELETE FROM bills WHERE id = ?').run(row.id)
  res.json({ ok: true })
}))

billingRouter.post('/bills/:id/send', wrap(async (req, res) => {
  const row = ownedBill(Number(req.params.id), req.auth.buildingId)
  const { channel } = z.object({ channel: z.enum(['sms', 'email', 'both']) }).parse(req.body)
  res.json({ results: await notifyBill(row.id, channelList(channel)) })
}))

billingRouter.get('/bills/:id/pdf', wrap((req, res) => {
  const row = ownedBill(Number(req.params.id), req.auth.buildingId)
  const bill = getBill(row.id)!
  const unit = db.prepare('SELECT * FROM units WHERE id = ?').get(bill.unit_id) as any
  const building = db.prepare('SELECT * FROM buildings WHERE id = ?').get(req.auth.buildingId)
  const lease = db.prepare('SELECT * FROM leases WHERE id = ?').get(bill.lease_id) as any
  const tenant = db.prepare('SELECT * FROM tenants WHERE id = ?').get(lease.tenant_id)
  const payments = db.prepare('SELECT * FROM payments WHERE bill_id = ? ORDER BY paid_at, id').all(bill.id)
  res.setHeader('Content-Type', 'application/pdf')
  res.setHeader('Content-Disposition', `inline; filename="bill-${unit.label}-${bill.period}.pdf"`)
  const doc = renderBillPdf({ bill, building, unit, tenant, payments })
  doc.pipe(res)
  doc.end()
}))

// ---------- payments ----------

const paymentBody = z.object({
  unit_id: z.number().int(), bill_id: z.number().int().nullish(), amount: num.positive('Enter an amount'),
  method: z.enum(['mpesa', 'cash', 'bank']), reference: z.string().trim().nullish(), paid_at: date.default(todayStr()), note: z.string().nullish(),
})
billingRouter.post('/payments', wrap((req, res) => {
  const b = paymentBody.parse(req.body)
  const unit = ownedUnit(b.unit_id, req.auth.buildingId)
  let ref = b.reference || null
  if (b.method === 'mpesa') {
    ref = (ref ?? '').toUpperCase()
    if (!/^[A-Z0-9]{8,12}$/.test(ref)) throw new HttpError(400, 'Enter the M-Pesa transaction code (e.g. SGH7K2LMNP)')
  }
  if (b.bill_id) ownedBill(b.bill_id, req.auth.buildingId)
  const lease = activeLease(unit.id)
  const ids = tx(() => applyPayment({ unitId: unit.id, leaseId: lease?.id ?? null, billId: b.bill_id, amount: b.amount, method: b.method, reference: ref, paidAt: b.paid_at, note: b.note }))
  res.json({ ids })
}))

// A payment is never edited or deleted. Mistakes are corrected with a reversal: a new entry of the same amount, negative,
// linked to the original, so the history stays complete and every total nets out.
billingRouter.delete('/payments/:id', wrap(() => { throw new HttpError(410, 'Payments are never deleted. Reverse the payment instead, with a reason.') }))
billingRouter.post('/payments/:id/reverse', wrap((req, res) => {
  const { reason } = z.object({ reason: z.string().trim().min(3, 'Say why the payment is being reversed').max(200) }).parse(req.body)
  const p = db.prepare('SELECT p.*, u.removed_at FROM payments p JOIN units u ON u.id = p.unit_id WHERE p.id = ? AND u.building_id = ?').get(Number(req.params.id), req.auth.buildingId) as any
  if (!p) throw new HttpError(404, 'Payment not found')
  if (p.removed_at) throw new HttpError(409, 'This unit was deleted. Its records are kept as they are.')
  if (p.reversal_of || p.amount <= 0) throw new HttpError(409, 'A reversal cannot itself be reversed')
  // one M-Pesa/bank payment can be split over several bills (same code, #2, #3): reverse the whole receipt
  const group = p.reference
    ? db.prepare('SELECT * FROM payments WHERE unit_id = ? AND (reference = ? OR reference LIKE ?) AND reversal_of IS NULL AND amount > 0').all(p.unit_id, String(p.reference).split('#')[0], String(p.reference).split('#')[0] + '#%') as any[]
    : [p]
  const ids = tx(() => {
    const out: number[] = []
    for (const g of group) {
      if (db.prepare('SELECT 1 FROM payments WHERE reversal_of = ?').get(g.id)) throw new HttpError(409, 'This payment was already reversed')
      out.push(Number(db.prepare('INSERT INTO payments (unit_id, lease_id, bill_id, amount, method, reference, paid_at, note, reversal_of) VALUES (?,?,?,?,?,?,?,?,?)')
        .run(g.unit_id, g.lease_id, g.bill_id, -g.amount, g.method, null, todayStr(), `Reversal of payment #${g.id}: ${reason}`, g.id).lastInsertRowid))
    }
    return out
  })
  res.json({ ok: true, ids })
}))

// ---------- M-Pesa (Daraja) ----------

billingRouter.post('/mpesa/stk', wrap(async (req, res) => {
  if (!darajaConfigured()) throw new HttpError(400, 'M-Pesa API is not configured on the server (see README)')
  const b = z.object({ bill_id: z.number().int(), phone: z.string().optional(), amount: num.positive().optional() }).parse(req.body)
  const row = ownedBill(b.bill_id, req.auth.buildingId)
  const bill = getBill(row.id)!
  if (bill.balance <= 0) throw new HttpError(400, 'This bill is already paid')
  const unit = db.prepare('SELECT * FROM units WHERE id = ?').get(bill.unit_id) as any
  const tenant = db.prepare('SELECT t.* FROM tenants t JOIN leases l ON l.tenant_id = t.id WHERE l.id = ?').get(bill.lease_id) as any
  const phone = normalisePhone(b.phone || tenant.phone || '')
  const amount = round2(Math.min(b.amount ?? bill.balance, bill.balance))
  const checkout = await stkPush({ phone, amount, account: unit.label, description: `Rent ${unit.label}` })
  db.prepare('INSERT INTO mpesa_requests (bill_id, unit_id, phone, amount, checkout_request_id) VALUES (?,?,?,?,?)').run(bill.id, unit.id, phone, amount, checkout)
  res.json({ ok: true, message: `Payment prompt sent to ${phone}` })
}))

// Public endpoint called by Safaricom. Protected by an unguessable path secret (set DARAJA_CALLBACK_SECRET).
export const mpesaCallbackRouter = Router()
mpesaCallbackRouter.post('/mpesa/callback/:secret?', wrap((req, res) => {
  const expected = process.env.DARAJA_CALLBACK_SECRET
  if (expected && req.params.secret !== expected) return res.status(404).end()
  const cb = req.body?.Body?.stkCallback
  const ok = { ResultCode: 0, ResultDesc: 'Accepted' }
  if (!cb?.CheckoutRequestID) return res.json(ok)
  const reqRow = db.prepare('SELECT * FROM mpesa_requests WHERE checkout_request_id = ?').get(cb.CheckoutRequestID) as any
  if (!reqRow || reqRow.status !== 'pending') return res.json(ok)
  if (cb.ResultCode !== 0) {
    db.prepare("UPDATE mpesa_requests SET status = 'failed', result_desc = ? WHERE id = ?").run(String(cb.ResultDesc ?? ''), reqRow.id)
    return res.json(ok)
  }
  const items: any[] = cb.CallbackMetadata?.Item ?? []
  const get = (n: string) => items.find((i) => i.Name === n)?.Value
  const receipt = String(get('MpesaReceiptNumber') ?? '').toUpperCase()
  const amount = Number(get('Amount') ?? reqRow.amount)
  const lease = activeLease(reqRow.unit_id)
  tx(() => {
    if (!db.prepare("SELECT 1 FROM payments WHERE method='mpesa' AND reference = ?").get(receipt)) {
      applyPayment({ unitId: reqRow.unit_id, leaseId: lease?.id ?? null, billId: reqRow.bill_id, amount, method: 'mpesa', reference: receipt || null, paidAt: todayStr(), note: 'STK push (auto-reconciled)' })
    }
    db.prepare("UPDATE mpesa_requests SET status = 'paid', result_desc = ? WHERE id = ?").run(receipt, reqRow.id)
  })
  res.json(ok)
}))
