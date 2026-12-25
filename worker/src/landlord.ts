import { Hono } from 'hono'
import { z } from 'zod'
import { loadPlans, nextNumber, recommend, type Period } from './billing'
import { audit, fail, limited, now, publicOrg, queueMessage, session } from './lib'
import { normalisePhone } from './crypto'
import { getPaymentDetails, getSetting, paymentRequestText } from './subscription'
import type { Env } from './env'

export const landlord = new Hono<{ Bindings: Env }>()

export const UNIT_KINDS = ['single_room', 'bedsitter', 'studio', 'br1', 'br2', 'br3', 'br4plus', 'shop', 'office', 'other'] as const
export const MODULES = ['water', 'electricity', 'garbage', 'service_charge', 'parking', 'maintenance'] as const
const detailsSchema = z.object({
  business: z.string().trim().min(2).max(80), county: z.string().trim().min(2).max(40), town: z.string().trim().min(2).max(60),
  role: z.enum(['landlord', 'manager', 'agent']),
  properties: z.array(z.object({
    name: z.string().trim().min(1).max(80), area: z.string().trim().max(80).default(''),
    units: z.partialRecord(z.enum(UNIT_KINDS), z.number().int().min(0).max(10000)),
  })).min(1).max(50),
})
const needsSchema = z.object({
  plan: z.string().max(30).optional(), period: z.enum(['monthly', 'yearly']).default('monthly'),
  modules: z.array(z.enum(MODULES)).default([]), collection: z.string().trim().max(300).default(''), note: z.string().trim().max(1000).default(''),
})
export const countUnits = (d: z.infer<typeof detailsSchema> | undefined) => (d?.properties ?? []).reduce((n, p) => n + Object.values(p.units).reduce((a, b) => a + b, 0), 0)

async function owner(c: any) {
  const s = await session(c)
  if (!s) return { err: fail(c, 401, 'Not signed in') }
  if (!s.org) return { err: fail(c, 403, 'No organisation for this account') }
  if (s.role !== 'owner') return { err: fail(c, 403, 'Only the account owner can do this') }
  if (s.support) return { err: fail(c, 403, 'Support cannot do this. Ask the account owner.') }
  return { s }
}
const loadApp = (env: Env, orgId: string) => env.CONTROL.prepare('SELECT * FROM applications WHERE org_id = ?').bind(orgId).first<any>()
const shape = async (env: Env, a: any) => {
  const details = JSON.parse(a.details), needs = JSON.parse(a.needs)
  const plans = await loadPlans(env)
  const units = countUnits(details.properties ? details : undefined)
  const rec = units > 0 ? recommend(plans, units, (needs.period ?? 'monthly') as Period) : null
  return {
    id: a.id, ref: a.ref, status: a.status, details, needs, total_units: units, info_requested: a.info_requested, submitted_at: a.submitted_at,
    // an estimate only: the final plan and price are set when the application is approved
    recommendation: rec ? { plan_id: rec.plan.id, plan: rec.plan.name, amount: rec.amount, period: needs.period ?? 'monthly', note: 'Estimate, subject to approval' } : null,
  }
}
const EDITABLE = ['draft', 'submitted', 'info_requested']

/** Public: the plans and prices shown on the landing page and in the app. Read from the plans table, so admin edits show up everywhere. */
landlord.get('/plans', async (c) => {
  const plans = await loadPlans(c.env)
  const vat = (await getSetting(c.env, 'prices_include_vat')) === 'true'
  return c.json({ plans: plans.map(({ id, name, kind, monthly_price, yearly_price, per_unit_price, min_monthly, unit_limit, sms_included }) => ({ id, name, kind, monthly_price, yearly_price, per_unit_price, min_monthly, unit_limit, sms_included })), prices_include_vat: vat, currency: 'KES' })
})

landlord.get('/application', async (c) => {
  const o = await owner(c); if (o.err) return o.err
  const a = await loadApp(c.env, o.s!.org.id)
  return c.json({ application: await shape(c.env, a), org_status: o.s!.org.status })
})

/** Saves one step at a time, so a half-finished application is never lost. */
landlord.put('/application', async (c) => {
  const o = await owner(c); if (o.err) return o.err
  const s = o.s!
  if (s.org.status === 'pending_verification') return fail(c, 403, 'Verify your email first', 'pending_verification')
  const a = await loadApp(c.env, s.org.id)
  if (!EDITABLE.includes(a.status)) return fail(c, 409, `This application is ${a.status}, so it can no longer be edited.`)
  const body = (await c.req.json().catch(() => ({}))) as any
  const upd: [string, string][] = []
  if (body.details !== undefined) {
    const d = detailsSchema.safeParse(body.details); if (!d.success) return fail(c, 400, d.error.issues.map((i) => `${i.path.join('.')}: ${i.message}`).join('; '))
    upd.push(['details', JSON.stringify(d.data)])
  }
  if (body.needs !== undefined) {
    const n = needsSchema.safeParse(body.needs); if (!n.success) return fail(c, 400, n.error.issues.map((i) => `${i.path.join('.')}: ${i.message}`).join('; '))
    if (n.data.plan && !(await loadPlans(c.env)).some((p) => p.id === n.data.plan)) return fail(c, 400, 'Unknown plan')
    upd.push(['needs', JSON.stringify(n.data)])
  }
  if (!upd.length) return fail(c, 400, 'Nothing to save')
  const details = upd.find(([k]) => k === 'details') ? JSON.parse(upd.find(([k]) => k === 'details')![1]) : JSON.parse(a.details)
  const total = details.properties ? countUnits(details) : a.total_units
  const sets = upd.map(([k]) => `${k} = ?`).join(', ') // column names are the two literals above
  await c.env.CONTROL.prepare(`UPDATE applications SET ${sets}, total_units = ?, updated_at = ? WHERE id = ?`).bind(...upd.map(([, v]) => v), total, now(), a.id).run()
  if (a.status !== 'draft') await audit(c.env, { actor: s.user.id, role: 'owner', org: s.org.id, action: 'application.edited', detail: { ref: a.ref, fields: upd.map(([k]) => k) } })
  return c.json({ application: await shape(c.env, (await loadApp(c.env, s.org.id))!) })
})

landlord.post('/application/submit', async (c) => {
  const o = await owner(c); if (o.err) return o.err
  const s = o.s!
  if (s.org.status === 'pending_verification') return fail(c, 403, 'Verify your email first', 'pending_verification')
  if (await limited(c.env, `appsubmit:${s.user.id}`, 5, 3600)) return fail(c, 429, 'Too many submissions. Try again later.')
  const a = await loadApp(c.env, s.org.id)
  if (a.status !== 'draft') return fail(c, 409, a.status === 'submitted' ? 'Your application is already submitted. You can still edit it while it waits.' : `This application is ${a.status}.`)
  const d = detailsSchema.safeParse(JSON.parse(a.details)), n = needsSchema.safeParse(JSON.parse(a.needs))
  if (!d.success) return fail(c, 400, 'Complete the property details before submitting')
  if (!n.success) return fail(c, 400, 'Complete the needs step before submitting')
  const total = countUnits(d.data)
  if (total < 1) return fail(c, 400, 'Add at least one unit')
  const ref = await nextNumber(c.env, 'RR')
  await c.env.CONTROL.batch([
    c.env.CONTROL.prepare("UPDATE applications SET status = 'submitted', ref = ?, total_units = ?, submitted_at = ?, updated_at = ? WHERE id = ?").bind(ref, total, now(), now(), a.id),
    c.env.CONTROL.prepare('UPDATE orgs SET name = ?, county = ?, approx_units = ?, modules = ? WHERE id = ?').bind(d.data.business, d.data.county, total, JSON.stringify(Object.fromEntries(MODULES.map((m) => [m, n.data.modules.includes(m)]))), s.org.id),
  ])
  await audit(c.env, { actor: s.user.id, role: 'owner', org: s.org.id, action: 'application.submitted', detail: { ref, total_units: total } })
  // the application row is the record of truth; emails are best effort and any failure is visible in admin
  const to = await getSetting(c.env, 'notify_email')
  const link = `${c.env.APP_URL ?? ''}/admin#application=${a.id}`
  const summary = `${d.data.business} (${d.data.county}, ${d.data.town}), ${d.data.role}, ${total} units in ${d.data.properties.length} propert${d.data.properties.length === 1 ? 'y' : 'ies'}. Preferred plan: ${n.data.plan ?? 'not chosen'} (${n.data.period}).`
  if (to) await queueMessage(c.env, 'email', to, 'application.new', `New RentRoll application ${ref}: ${summary}\nReview it (admin sign-in required): ${link}`)
  else await c.env.CONTROL.prepare("INSERT INTO outbox (id, channel, recipient_masked, recipient, template, body, status, detail) VALUES (?, 'email', '(not set)', '', 'application.new', ?, 'failed', 'No notification address is set. Add one in admin settings.')").bind(crypto.randomUUID().slice(0, 16), `New RentRoll application ${ref}: ${summary}`).run()
  await queueMessage(c.env, 'email', s.user.email, 'application.received', `We received your RentRoll application ${ref}. We will review it and email you the decision. You can check its status and edit it in the app while you wait.`)
  return c.json({ application: await shape(c.env, (await loadApp(c.env, s.org.id))!) })
})

landlord.post('/application/respond', async (c) => {
  const o = await owner(c); if (o.err) return o.err
  const s = o.s!
  const b = z.object({ message: z.string().trim().min(2).max(1000) }).safeParse(await c.req.json().catch(() => ({})))
  if (!b.success) return fail(c, 400, 'Write your answer')
  const a = await loadApp(c.env, s.org.id)
  if (a.status !== 'info_requested') return fail(c, 409, 'No information has been requested.')
  await c.env.CONTROL.prepare("UPDATE applications SET status = 'submitted', applicant_reply = ?, updated_at = ? WHERE id = ?").bind(b.data.message, now(), a.id).run()
  await audit(c.env, { actor: s.user.id, role: 'owner', org: s.org.id, action: 'application.replied', detail: { ref: a.ref, message: b.data.message } })
  const to = await getSetting(c.env, 'notify_email')
  if (to) await queueMessage(c.env, 'email', to, 'application.reply', `${a.ref}: the applicant replied: ${b.data.message}\n${c.env.APP_URL ?? ''}/admin#application=${a.id}`)
  return c.json({ ok: true })
})

// ---------- subscription page ----------
landlord.get('/subscription', async (c) => {
  const o = await owner(c); if (o.err) return o.err
  const s = o.s!
  const invoices = (await c.env.CONTROL.prepare('SELECT i.*, p.name plan_name FROM invoices i JOIN plans p ON p.id = i.plan_id WHERE i.org_id = ? ORDER BY i.created_at DESC').bind(s.org.id).all<any>()).results
  const subs = (await c.env.CONTROL.prepare('SELECT id, invoice_id, mpesa_code, amount_claimed, status, reject_reason, submitted_at FROM invoice_payments WHERE org_id = ? ORDER BY submitted_at DESC').bind(s.org.id).all<any>()).results
  const receipts = (await c.env.CONTROL.prepare('SELECT id, number, invoice_id, amount, issued_at FROM receipts WHERE org_id = ? ORDER BY issued_at DESC').bind(s.org.id).all<any>()).results
  const open = invoices.some((i) => i.status === 'unpaid' || i.status === 'part_paid')
  const plan = s.org.plan_id ? (await loadPlans(c.env)).find((p) => p.id === s.org.plan_id) ?? null : null
  return c.json({
    org: publicOrg(s.org), plan: plan && { id: plan.id, name: plan.name, unit_limit: plan.unit_limit, sms_included: plan.sms_included }, invoices, submissions: subs, receipts,
    payment_details: open ? await getPaymentDetails(c.env) : null, // shown only while there is something to pay
  })
})

landlord.post('/invoices/:id/paid', async (c) => {
  const o = await owner(c); if (o.err) return o.err
  const s = o.s!
  const b = z.object({ code: z.string().trim().toUpperCase().regex(/^[A-Z0-9]{8,12}$/, 'Enter the M-Pesa code from the confirmation message (8 to 12 letters and numbers)'), amount: z.number().int().min(1).max(10_000_000), phone: z.string(), paid_on: z.string().regex(/^\d{4}-\d{2}-\d{2}$/) }).safeParse(await c.req.json().catch(() => ({})))
  if (!b.success) return fail(c, 400, b.error.issues[0].message)
  let phone: string; try { phone = normalisePhone(b.data.phone) } catch (e: any) { return fail(c, 400, e.message) }
  if (await limited(c.env, `paid:${s.org.id}`, 10, 3600)) return fail(c, 429, 'Too many submissions. Try again later.')
  const inv = await c.env.CONTROL.prepare('SELECT * FROM invoices WHERE id = ? AND org_id = ?').bind(c.req.param('id'), s.org.id).first<any>() // only the landlord's own invoices
  if (!inv) return fail(c, 404, 'Invoice not found')
  if (!['unpaid', 'part_paid'].includes(inv.status)) return fail(c, 409, 'This invoice is not waiting for payment.')
  const id = crypto.randomUUID().replace(/-/g, '').slice(0, 24)
  try {
    await c.env.CONTROL.prepare('INSERT INTO invoice_payments (id, invoice_id, org_id, mpesa_code, amount_claimed, payer_phone, paid_on) VALUES (?,?,?,?,?,?,?)').bind(id, inv.id, s.org.id, b.data.code, b.data.amount, phone, b.data.paid_on).run()
  } catch { return fail(c, 409, 'That M-Pesa code has already been submitted. Each code can only be used once.') }
  await audit(c.env, { actor: s.user.id, role: 'owner', org: s.org.id, action: 'payment.submitted', detail: { invoice: inv.number, code: b.data.code, amount: b.data.amount } })
  const to = await getSetting(c.env, 'notify_email')
  if (to) await queueMessage(c.env, 'email', to, 'payment.submitted', `${s.org.name} says they paid KSh ${b.data.amount} for ${inv.number} (code ${b.data.code}). Check it against your M-Pesa statement, then confirm or reject: ${c.env.APP_URL ?? ''}/admin#payments`)
  return c.json({ ok: true, status: 'submitted', message: 'Submitted. Your plan is activated after we confirm the payment against our M-Pesa statement.' })
})

export { paymentRequestText }


// ---------- support access: the landlord decides, and can switch it off at any time ----------
landlord.get('/support-access', async (c) => {
  const o = await owner(c); if (o.err) return o.err
  const g = await c.env.CONTROL.prepare('SELECT id, expires_at FROM support_grants WHERE org_id = ? AND revoked_at IS NULL AND expires_at > ? ORDER BY expires_at DESC LIMIT 1').bind(o.s!.org.id, now()).first<any>()
  const req = g ? null : await c.env.CONTROL.prepare("SELECT r.id, r.reason, r.created_at, u.name requested_by FROM support_requests r JOIN users u ON u.id = r.admin_user_id WHERE r.org_id = ? AND r.status = 'pending' AND r.created_at > ? ORDER BY r.created_at DESC LIMIT 1").bind(o.s!.org.id, new Date(Date.now() - 7 * 864e5).toISOString()).first<any>()
  return c.json({ active: !!g, expires_at: g?.expires_at ?? null, request: req ?? null })
})
landlord.post('/support-access/decline', async (c) => {
  const o = await owner(c); if (o.err) return o.err
  await c.env.CONTROL.prepare("UPDATE support_requests SET status = 'declined', decided_at = ? WHERE org_id = ? AND status = 'pending'").bind(now(), o.s!.org.id).run()
  await audit(c.env, { actor: o.s!.user.id, role: 'owner', org: o.s!.org.id, action: 'support.request_declined' })
  return c.json({ ok: true })
})
landlord.post('/support-access', async (c) => {
  const o = await owner(c); if (o.err) return o.err
  const b = z.object({ hours: z.number().int().min(1).max(72).default(24) }).safeParse(await c.req.json().catch(() => ({})))
  if (!b.success) return fail(c, 400, 'Choose between 1 and 72 hours')
  const expires = new Date(Date.now() + b.data.hours * 3600_000).toISOString()
  await c.env.CONTROL.prepare('INSERT INTO support_grants (id, org_id, granted_by, expires_at) VALUES (?,?,?,?)').bind(crypto.randomUUID().replace(/-/g, '').slice(0, 24), o.s!.org.id, o.s!.user.id, expires).run()
  await c.env.CONTROL.prepare("UPDATE support_requests SET status = 'approved', decided_at = ? WHERE org_id = ? AND status = 'pending'").bind(now(), o.s!.org.id).run()
  await audit(c.env, { actor: o.s!.user.id, role: 'owner', org: o.s!.org.id, action: 'support.access_granted', detail: { hours: b.data.hours } })
  return c.json({ active: true, expires_at: expires })
})
landlord.delete('/support-access', async (c) => {
  const o = await owner(c); if (o.err) return o.err
  await c.env.CONTROL.prepare('UPDATE support_grants SET revoked_at = ? WHERE org_id = ? AND revoked_at IS NULL').bind(now(), o.s!.org.id).run()
  await c.env.CONTROL.prepare('UPDATE sessions SET revoked_at = ? WHERE support_admin_id IS NOT NULL AND revoked_at IS NULL AND user_id IN (SELECT user_id FROM memberships WHERE org_id = ?)').bind(now(), o.s!.org.id).run() // open support sessions end now
  await audit(c.env, { actor: o.s!.user.id, role: 'owner', org: o.s!.org.id, action: 'support.access_revoked' })
  return c.json({ active: false })
})
