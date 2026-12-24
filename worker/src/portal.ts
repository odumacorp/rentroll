// Tenant portal: a tenant signs in with a code sent to the phone number their landlord has on file, sees their own bills, and pays by M-Pesa.
// A tenant can only ever see bills linked to the phone number they signed in with, inside one organisation.
import { Hono } from 'hono'
import { z } from 'zod'
import type { Env } from './env'
import { clientIp, fail, limited, now, orgCall, plusMinutes, queueMessage } from './lib'
import { normalisePhone, otp, randomHex, sha256 } from './crypto'
import { startPrompt } from './mpesa'

export const portal = new Hono<{ Bindings: Env }>()
const OPEN = ['active', 'trial', 'past_due']
const GENERIC = { ok: true, message: 'If that number belongs to a tenant here, we have sent a code by SMS.' }

const orgBySlug = (env: Env, slug: string) => env.CONTROL.prepare('SELECT id, name, status, brand_color FROM orgs WHERE slug = ?').bind(slug.toLowerCase()).first<any>()

portal.get('/org/:slug', async (c) => {
  const o = await orgBySlug(c.env, c.req.param('slug'))
  return o && OPEN.includes(o.status) ? c.json({ name: o.name, brand_color: o.brand_color }) : fail(c, 404, 'This payment page is not available')
})

portal.post('/code', async (c) => {
  const b = z.object({ org: z.string().min(2).max(80), phone: z.string() }).safeParse(await c.req.json().catch(() => ({})))
  if (!b.success) return fail(c, 400, 'Enter your phone number')
  let phone: string; try { phone = normalisePhone(b.data.phone) } catch (e: any) { return fail(c, 400, e.message) }
  if ((await limited(c.env, `pcode-ip:${clientIp(c)}`, 10, 3600)) || (await limited(c.env, `pcode:${b.data.org}:${phone}`, 5, 3600))) return fail(c, 429, 'Too many requests. Try again later.')
  const o = await orgBySlug(c.env, b.data.org)
  if (o && OPEN.includes(o.status)) {
    const t = await orgCall(c.env, o.id, `/__internal/tenant-exists?phone=${phone}`)
    if (t.ok && t.json.exists) {
      const code = otp()
      await c.env.CONTROL.prepare('UPDATE portal_codes SET used_at = ? WHERE org_id = ? AND phone = ? AND used_at IS NULL').bind(now(), o.id, phone).run()
      await c.env.CONTROL.prepare('INSERT INTO portal_codes (id, org_id, phone, code_hash, expires_at) VALUES (?,?,?,?,?)').bind(randomHex(8), o.id, phone, await sha256(`${o.id}:${phone}:${code}`), plusMinutes(10)).run()
      await queueMessage(c.env, 'sms', phone, 'portal.code', `${o.name}: your payment page code is ${code}. It expires in 10 minutes. Never share it.`)
      return c.json({ ...GENERIC, ...(c.env.ENVIRONMENT === 'development' ? { dev_code: code } : {}) })
    }
  }
  return c.json(GENERIC) // identical whether or not the number is a tenant, so numbers cannot be probed
})

portal.post('/login', async (c) => {
  const b = z.object({ org: z.string(), phone: z.string(), code: z.string().regex(/^\d{6}$/) }).safeParse(await c.req.json().catch(() => ({})))
  if (!b.success) return fail(c, 400, 'Enter the 6-digit code')
  let phone: string; try { phone = normalisePhone(b.data.phone) } catch (e: any) { return fail(c, 400, e.message) }
  if (await limited(c.env, `plogin:${clientIp(c)}`, 20, 900)) return fail(c, 429, 'Too many attempts. Try again later.')
  const o = await orgBySlug(c.env, b.data.org)
  const bad = () => fail(c, 400, 'That code is wrong or has expired. Request a new one.')
  if (!o || !OPEN.includes(o.status)) return bad()
  const row = await c.env.CONTROL.prepare('SELECT * FROM portal_codes WHERE org_id = ? AND phone = ? AND used_at IS NULL ORDER BY expires_at DESC LIMIT 1').bind(o.id, phone).first<any>()
  if (!row || row.expires_at < now() || row.attempts >= 5) return bad()
  if (row.code_hash !== (await sha256(`${o.id}:${phone}:${b.data.code}`))) { await c.env.CONTROL.prepare('UPDATE portal_codes SET attempts = attempts + 1 WHERE id = ?').bind(row.id).run(); return bad() }
  await c.env.CONTROL.prepare('UPDATE portal_codes SET used_at = ? WHERE id = ?').bind(now(), row.id).run()
  const token = randomHex(32)
  await c.env.CONTROL.prepare('INSERT INTO portal_sessions (id, org_id, phone, expires_at) VALUES (?,?,?,?)').bind(await sha256(token), o.id, phone, plusMinutes(12 * 60)).run()
  return c.json({ token })
})

async function tenant(c: { env: Env; req: { header(n: string): string | undefined } }) {
  const m = /^Bearer (\S+)$/.exec(c.req.header('authorization') ?? '')
  if (!m) return null
  const sid = await sha256(m[1])
  const s = await c.env.CONTROL.prepare('SELECT ps.*, o.name, o.status, o.brand_color, o.id oid FROM portal_sessions ps JOIN orgs o ON o.id = ps.org_id WHERE ps.id = ?').bind(sid).first<any>()
  if (!s || s.revoked_at || s.expires_at < now() || !OPEN.includes(s.status)) return null
  return { sid, orgId: s.org_id as string, phone: s.phone as string, org: { id: s.oid as string, name: s.name as string }, brand: s.brand_color as string }
}

portal.get('/me', async (c) => {
  const t = await tenant(c); if (!t) return fail(c, 401, 'Please sign in again')
  const bills = await orgCall(c.env, t.orgId, `/__internal/tenant-bills?phone=${t.phone}`)
  const configured = !!(await c.env.CONTROL.prepare('SELECT 1 FROM daraja_credentials WHERE org_id = ?').bind(t.orgId).first())
  const pending = (await c.env.CONTROL.prepare("SELECT bill_id, status, amount, result_desc FROM mpesa_requests WHERE org_id = ? AND phone = ? ORDER BY created_at DESC LIMIT 5").bind(t.orgId, t.phone).all()).results
  return c.json({ org: { name: t.org.name, brand_color: t.brand }, pay_enabled: configured, bills: bills.json.bills ?? [], recent_prompts: pending })
})
portal.post('/pay', async (c) => {
  const t = await tenant(c); if (!t) return fail(c, 401, 'Please sign in again')
  const b = z.object({ bill_id: z.number().int(), amount: z.number().int().min(1).optional() }).safeParse(await c.req.json().catch(() => ({})))
  if (!b.success) return fail(c, 400, 'Check the bill and amount')
  // the prompt always goes to the phone that signed in, and only for a bill that belongs to that phone's tenant
  const r = await startPrompt(c.env, t.org, { billId: b.data.bill_id, phone: t.phone, amount: b.data.amount, by: 'tenant', mustOwnPhone: true })
  return r.ok ? c.json({ ok: true, message: 'Check your phone and enter your M-Pesa PIN to finish.' }) : fail(c, r.status, r.error)
})
portal.post('/logout', async (c) => {
  const t = await tenant(c); if (t) await c.env.CONTROL.prepare('UPDATE portal_sessions SET revoked_at = ? WHERE id = ?').bind(now(), t.sid).run()
  return c.json({ ok: true })
})
