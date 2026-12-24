// Tenant rent payments through each landlord's OWN Daraja credentials (flow B). SANDBOX unless a super admin allows production.
// Safaricom's callback is NOT signed, so it is never trusted on its own: it must match a prompt we sent, carry the amount we asked for,
// and agree with a status query we make ourselves. Anything else goes to a review queue instead of the books.
import { Hono } from 'hono'
import { z } from 'zod'
import type { Env } from './env'
import { audit, encKey, fail, landlordGate, limited, now, orgCall, session } from './lib'
import { normalisePhone, randomHex } from './crypto'
import { seal, unseal } from './totp'
import { stkPush, stkQuery, type DarajaCreds } from './daraja'

export const mpesa = new Hono<{ Bindings: Env }>()
const ACCEPT = { ResultCode: 0, ResultDesc: 'Accepted' }

export async function loadCreds(env: Env, orgId: string): Promise<(DarajaCreds & { callbackToken: string }) | null> {
  const r = await env.CONTROL.prepare('SELECT * FROM daraja_credentials WHERE org_id = ?').bind(orgId).first<any>()
  if (!r) return null
  const k = encKey(env)
  return { env: r.env, shortcode: r.shortcode, consumerKey: await unseal(r.consumer_key_enc, k), consumerSecret: await unseal(r.consumer_secret_enc, k), passkey: await unseal(r.passkey_enc, k), callbackToken: r.callback_token }
}
const callbackUrl = (env: Env, token: string) => `${env.PUBLIC_API_URL ?? 'http://localhost:4001'}/api/mpesa/callback/${token}`

/** Sends an M-Pesa prompt for a bill. Shared by the landlord's button and the tenant portal. */
export async function startPrompt(env: Env, org: { id: string; name: string }, o: { billId: number; phone: string; amount?: number; by: 'landlord' | 'tenant'; mustOwnPhone?: boolean }): Promise<{ ok: true; amount: number; phone: string } | { ok: false; status: number; error: string }> {
  const creds = await loadCreds(env, org.id)
  if (!creds) return { ok: false, status: 400, error: 'M-Pesa payments are not set up for this property yet.' }
  const bill = await orgCall(env, org.id, `/__internal/bill?id=${o.billId}`)
  if (!bill.ok) return { ok: false, status: 404, error: 'Bill not found' }
  const b = bill.json
  if (o.mustOwnPhone) { try { if (!b.tenant_phone || normalisePhone(b.tenant_phone) !== o.phone) return { ok: false, status: 404, error: 'Bill not found' } } catch { return { ok: false, status: 404, error: 'Bill not found' } } }
  if (b.balance <= 0) return { ok: false, status: 400, error: 'This bill is already paid.' }
  const max = Math.ceil(b.balance)
  const amount = o.amount ?? max
  if (!Number.isInteger(amount) || amount < 1 || amount > max) return { ok: false, status: 400, error: `Enter a whole amount between 1 and ${max}.` }
  if (await limited(env, `stk:${org.id}:${o.billId}`, 5, 3600)) return { ok: false, status: 429, error: 'Too many prompts for this bill. Try again in an hour.' }
  if (await env.CONTROL.prepare("SELECT 1 FROM mpesa_requests WHERE org_id = ? AND bill_id = ? AND status = 'pending' AND created_at > ?").bind(org.id, o.billId, new Date(Date.now() - 120_000).toISOString()).first())
    return { ok: false, status: 409, error: 'A prompt was just sent. Check the phone, or wait two minutes.' }
  let checkout: string
  try { checkout = await stkPush(creds, { phone: o.phone, amount, account: b.unit, description: `Rent ${b.unit}`, callbackUrl: callbackUrl(env, creds.callbackToken) }) }
  catch (e: any) { return { ok: false, status: 502, error: e.message } }
  await env.CONTROL.prepare('INSERT INTO mpesa_requests (id, org_id, bill_id, unit_id, phone, amount, checkout_request_id, initiated_by) VALUES (?,?,?,?,?,?,?,?)').bind(randomHex(12), org.id, o.billId, b.unit_id, o.phone, amount, checkout, o.by).run()
  return { ok: true, amount, phone: o.phone }
}

const unmatched = (env: Env, orgId: string, reason: string, x: { checkout?: string | null; receipt?: string | null; amount?: number | null } = {}) =>
  env.CONTROL.prepare('INSERT INTO mpesa_unmatched (org_id, checkout_request_id, receipt, amount, reason) VALUES (?,?,?,?,?)').bind(orgId, x.checkout ?? null, x.receipt ?? null, x.amount ?? null, reason).run()
const review = async (env: Env, row: any, reason: string, x: { receipt?: string | null; amount?: number | null } = {}) => {
  await env.CONTROL.prepare("UPDATE mpesa_requests SET status = 'needs_review', result_desc = ?, updated_at = ? WHERE id = ? AND status = 'pending'").bind(reason, now(), row.id).run()
  await unmatched(env, row.org_id, reason, { checkout: row.checkout_request_id, ...x })
}

/** Public. Always answers "accepted" so Safaricom does not retry; what we do with the content is decided below. */
mpesa.post('/callback/:token', async (c) => {
  const creds = await c.env.CONTROL.prepare('SELECT org_id FROM daraja_credentials WHERE callback_token = ?').bind(c.req.param('token')).first<any>()
  if (!creds) return c.json({ error: 'Not found' }, 404) // an unguessable URL: strangers learn nothing
  const orgId = creds.org_id as string
  const body: any = await c.req.json().catch(() => null)
  const cb = body?.Body?.stkCallback
  if (!cb?.CheckoutRequestID) { await unmatched(c.env, orgId, 'Malformed callback'); return c.json(ACCEPT) }
  const row = await c.env.CONTROL.prepare('SELECT * FROM mpesa_requests WHERE checkout_request_id = ? AND org_id = ?').bind(String(cb.CheckoutRequestID), orgId).first<any>()
  if (!row) { await unmatched(c.env, orgId, 'No prompt of ours matches this callback', { checkout: String(cb.CheckoutRequestID) }); return c.json(ACCEPT) }
  if (row.status !== 'pending') return c.json(ACCEPT) // a replay: already handled
  if (Number(cb.ResultCode) !== 0) {
    await c.env.CONTROL.prepare("UPDATE mpesa_requests SET status = 'failed', result_desc = ?, updated_at = ? WHERE id = ? AND status = 'pending'").bind(String(cb.ResultDesc ?? 'Not paid').slice(0, 200), now(), row.id).run()
    return c.json(ACCEPT)
  }
  const items: any[] = cb.CallbackMetadata?.Item ?? []
  const get = (n: string) => items.find((i) => i.Name === n)?.Value
  const receipt = String(get('MpesaReceiptNumber') ?? '').toUpperCase()
  const amount = Number(get('Amount'))
  if (!/^[A-Z0-9]{8,12}$/.test(receipt)) { await review(c.env, row, 'The callback had no valid M-Pesa receipt'); return c.json(ACCEPT) }
  if (amount !== row.amount) { await review(c.env, row, `Amount mismatch: we asked for ${row.amount} and the callback says ${amount}`, { receipt, amount }); return c.json(ACCEPT) }
  // do not trust the callback alone: ask Safaricom
  const full = await loadCreds(c.env, orgId)
  let verdict: Awaited<ReturnType<typeof stkQuery>>
  try { verdict = await stkQuery(full!, row.checkout_request_id) }
  catch { return c.json(ACCEPT) } // cannot verify right now: stays pending, the hourly job checks again
  if (verdict.state === 'processing') return c.json(ACCEPT)
  if (verdict.state !== 'paid') { await review(c.env, row, 'The callback said paid but Safaricom does not confirm it', { receipt, amount }); return c.json(ACCEPT) }
  // claim the receipt first: the unique index makes a replay or a reused receipt fail here
  try { await c.env.CONTROL.prepare("UPDATE mpesa_requests SET status = 'paid', receipt = ?, result_desc = 'Confirmed', updated_at = ? WHERE id = ? AND status = 'pending'").bind(receipt, now(), row.id).run() }
  catch { await review(c.env, row, 'This M-Pesa receipt was already used', { receipt, amount }); return c.json(ACCEPT) }
  const applied = await orgCall(c.env, orgId, '/__internal/apply-mpesa', { bill_id: row.bill_id, amount, receipt })
  if (!applied.ok) {
    await c.env.CONTROL.prepare("UPDATE mpesa_requests SET status = 'needs_review', result_desc = 'Paid, but could not be recorded in your books. Record it under Payments.', updated_at = ? WHERE id = ?").bind(now(), row.id).run()
    await unmatched(c.env, orgId, 'Paid, but could not be recorded in the books', { checkout: row.checkout_request_id, receipt, amount })
  } else await audit(c.env, { role: 'system', org: orgId, action: 'mpesa.payment_applied', detail: { receipt, amount, bill: row.bill_id, by: row.initiated_by } })
  return c.json(ACCEPT)
})

/** Hourly: prompts that never got a callback. A payment found this way has no receipt number, so it goes to review, never straight to the books. */
export async function reconcileMpesa(env: Env) {
  const out = { checked: 0, failed: 0, review: 0 }
  const rows = (await env.CONTROL.prepare("SELECT * FROM mpesa_requests WHERE status = 'pending' AND created_at < ? ORDER BY created_at LIMIT 50").bind(new Date(Date.now() - 120_000).toISOString()).all<any>()).results
  for (const row of rows) {
    const creds = await loadCreds(env, row.org_id); if (!creds) continue
    out.checked++
    try {
      const v = await stkQuery(creds, row.checkout_request_id)
      if (v.state === 'failed') { await env.CONTROL.prepare("UPDATE mpesa_requests SET status = 'failed', result_desc = ?, updated_at = ? WHERE id = ? AND status = 'pending'").bind(v.desc.slice(0, 200), now(), row.id).run(); out.failed++ }
      else if (v.state === 'paid') { await review(env, row, 'Safaricom says this was paid but the callback never arrived. Find the receipt on your M-Pesa statement and record it under Payments.', { amount: row.amount }); out.review++ }
      else if (row.created_at < new Date(Date.now() - 30 * 60_000).toISOString()) { await review(env, row, 'No result from Safaricom after 30 minutes'); out.review++ }
    } catch { /* try again next hour */ }
  }
  return out
}

// ---------- landlord-facing ----------
async function who(c: any, owner: boolean) {
  const s = await session(c)
  if (!s) return { err: fail(c, 401, 'Not signed in') }
  if (!s.org) return { err: fail(c, 403, 'No organisation for this account') }
  const refused = landlordGate(s, `/mpesa/${new URL(c.req.url).pathname.split('/api/mpesa/')[1] ?? ''}`, c.req.method)
  if (refused) return { err: fail(c, refused.status, refused.error, refused.code) }
  if (owner && s.support) return { err: fail(c, 403, 'Support cannot change M-Pesa settings. Ask the account owner.') }
  if (owner && s.role !== 'owner') return { err: fail(c, 403, 'Only the account owner can change M-Pesa settings') }
  if (s.role === 'caretaker') return { err: fail(c, 403, 'Your role cannot use M-Pesa payments') }
  return { s }
}

mpesa.get('/credentials', async (c) => {
  const w = await who(c, false); if (w.err) return w.err
  const r = await c.env.CONTROL.prepare('SELECT env, shortcode, callback_token, updated_at FROM daraja_credentials WHERE org_id = ?').bind(w.s!.org.id).first<any>()
  // secrets are never sent back. The owner needs the callback address to register with Safaricom.
  return c.json(r ? { configured: true, env: r.env, shortcode: r.shortcode, callback_url: callbackUrl(c.env, r.callback_token), updated_at: r.updated_at } : { configured: false })
})
mpesa.put('/credentials', async (c) => {
  const w = await who(c, true); if (w.err) return w.err
  const b = z.object({ env: z.enum(['sandbox', 'production']).default('sandbox'), shortcode: z.string().regex(/^\d{5,7}$/, 'The shortcode is 5 to 7 digits'), consumer_key: z.string().trim().min(8).max(200), consumer_secret: z.string().trim().min(8).max(200), passkey: z.string().trim().min(8).max(300) }).safeParse(await c.req.json().catch(() => ({})))
  if (!b.success) return fail(c, 400, b.error.issues[0].message)
  if (b.data.env === 'production' && (await c.env.CONTROL.prepare("SELECT value FROM settings WHERE key = 'allow_production_mpesa'").first<any>())?.value !== 'true')
    return fail(c, 403, 'Live M-Pesa is not switched on yet. Use the sandbox for now.')
  const k = encKey(c.env), id = w.s!.org.id
  const existing = await c.env.CONTROL.prepare('SELECT callback_token FROM daraja_credentials WHERE org_id = ?').bind(id).first<any>()
  await c.env.CONTROL.prepare('INSERT INTO daraja_credentials (org_id, env, shortcode, consumer_key_enc, consumer_secret_enc, passkey_enc, callback_token, updated_at) VALUES (?,?,?,?,?,?,?,?) ON CONFLICT(org_id) DO UPDATE SET env = excluded.env, shortcode = excluded.shortcode, consumer_key_enc = excluded.consumer_key_enc, consumer_secret_enc = excluded.consumer_secret_enc, passkey_enc = excluded.passkey_enc, updated_at = excluded.updated_at')
    .bind(id, b.data.env, b.data.shortcode, await seal(b.data.consumer_key, k), await seal(b.data.consumer_secret, k), await seal(b.data.passkey, k), existing?.callback_token ?? randomHex(24), now()).run()
  await audit(c.env, { actor: w.s!.user.id, role: 'owner', org: id, action: 'mpesa.credentials_saved', detail: { env: b.data.env, shortcode: b.data.shortcode } }) // never the secrets
  return c.json({ ok: true })
})
mpesa.delete('/credentials', async (c) => {
  const w = await who(c, true); if (w.err) return w.err
  await c.env.CONTROL.prepare('DELETE FROM daraja_credentials WHERE org_id = ?').bind(w.s!.org.id).run()
  await audit(c.env, { actor: w.s!.user.id, role: 'owner', org: w.s!.org.id, action: 'mpesa.credentials_removed' })
  return c.json({ ok: true })
})

mpesa.post('/stk', async (c) => {
  const w = await who(c, false); if (w.err) return w.err
  const b = z.object({ bill_id: z.number().int(), phone: z.string().optional(), amount: z.number().int().min(1).optional() }).safeParse(await c.req.json().catch(() => ({})))
  if (!b.success) return fail(c, 400, 'Check the bill and amount')
  let phone = b.data.phone
  if (!phone) { const bill = await orgCall(c.env, w.s!.org.id, `/__internal/bill?id=${b.data.bill_id}`); if (!bill.ok) return fail(c, 404, 'Bill not found'); phone = bill.json.tenant_phone ?? '' }
  let norm: string; try { norm = normalisePhone(phone ?? '') } catch (e: any) { return fail(c, 400, e.message) }
  const r = await startPrompt(c.env, w.s!.org, { billId: b.data.bill_id, phone: norm, amount: b.data.amount, by: 'landlord' })
  return r.ok ? c.json({ ok: true, message: `Payment prompt sent to ${norm.slice(0, 5)}***${norm.slice(-2)}` }) : fail(c, r.status, r.error)
})

mpesa.get('/requests', async (c) => {
  const w = await who(c, false); if (w.err) return w.err
  const id = w.s!.org.id
  const requests = (await c.env.CONTROL.prepare('SELECT id, bill_id, amount, status, receipt, result_desc, initiated_by, created_at, substr(phone,1,5) || \'***\' || substr(phone,-2) phone FROM mpesa_requests WHERE org_id = ? ORDER BY created_at DESC LIMIT 50').bind(id).all()).results
  const review = (await c.env.CONTROL.prepare("SELECT id, checkout_request_id, receipt, amount, reason, created_at FROM mpesa_unmatched WHERE org_id = ? AND resolved_at IS NULL ORDER BY id DESC").bind(id).all()).results
  return c.json({ requests, review })
})
mpesa.post('/review/:id/resolve', async (c) => {
  const w = await who(c, false); if (w.err) return w.err
  const b = z.object({ note: z.string().trim().min(3).max(300) }).safeParse(await c.req.json().catch(() => ({})))
  if (!b.success) return fail(c, 400, 'Add a short note on what you did')
  const r = await c.env.CONTROL.prepare('UPDATE mpesa_unmatched SET resolved_at = ?, resolved_note = ? WHERE id = ? AND org_id = ? AND resolved_at IS NULL').bind(now(), b.data.note, Number(c.req.param('id')), w.s!.org.id).run()
  if (!(r as any).meta?.changes) return fail(c, 404, 'Not found')
  await audit(c.env, { actor: w.s!.user.id, role: w.s!.role, org: w.s!.org.id, action: 'mpesa.review_resolved', detail: { id: c.req.param('id'), note: b.data.note } })
  return c.json({ ok: true })
})
