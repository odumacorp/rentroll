import { Hono } from 'hono'
import { z } from 'zod'
import { OrgDO } from './org-do'
import { admin } from './admin'
import { landlord } from './landlord'
import { runRenewals } from './renewals'
import { checkPassword, hashPassword, isBreached, maskEmail, maskPhone, normalisePhone, otp, randomHex, sha256 } from './crypto'
import type { Env } from './env'
import { audit, session, publicOrg, clientIp, fail, issueCode, limited, newSession, now, plusMinutes, queueMessage, turnstileOk, type C } from './lib'

export { OrgDO }

const app = new Hono<{ Bindings: Env }>()




// ---------- security headers on every response ----------
app.use('*', async (c, next) => {
  await next()
  c.header('X-Content-Type-Options', 'nosniff')
  c.header('Referrer-Policy', 'strict-origin-when-cross-origin')
  c.header('Cache-Control', 'no-store')
  c.header('Strict-Transport-Security', 'max-age=63072000; includeSubDomains')
})

// ---------- public ----------
app.get('/api/health', async (c) => {
  await c.env.CONTROL.prepare('SELECT 1').first()
  return c.json({ ok: true, environment: c.env.ENVIRONMENT })
})
app.post('/api/track', (c) => c.body(null, 204)) // analytics move to the control plane in Phase 4

const PASSWORD = z.string().min(10, 'Use at least 10 characters').max(128)
app.post('/api/auth/register', async (c) => {
  if (await limited(c.env, `reg:${clientIp(c)}`, 10, 3600)) return fail(c, 429, 'Too many sign-ups from this network. Try again later.')
  const b = z.object({
    name: z.string().trim().min(2).max(80), business: z.string().trim().min(2).max(80).optional(), phone: z.string().trim(), email: z.string().trim().email().max(120),
    password: PASSWORD, county: z.string().trim().max(40).optional(), units: z.number().int().min(0).max(100000).optional(),
    accept_terms: z.literal(true, { error: 'Accept the terms and privacy policy to continue' }), turnstile: z.string().optional(),
  }).safeParse(await c.req.json().catch(() => ({})))
  if (!b.success) return fail(c, 400, b.error.issues.map((i) => i.message).join('; '))
  const d = b.data
  if (!(await turnstileOk(c, d.turnstile))) return fail(c, 400, 'Could not verify you are human. Please try again.')
  let phone: string
  try { phone = normalisePhone(d.phone) } catch (e: any) { return fail(c, 400, e.message) }
  if (c.env.ENVIRONMENT !== 'development' && (await isBreached(d.password))) return fail(c, 400, 'That password has appeared in a data breach. Choose a different one.')
  const email = d.email.toLowerCase()
  // same answer whether or not the email exists would need email-based flows; sign-up must say so, sign-in must not
  if (await c.env.CONTROL.prepare('SELECT 1 FROM users WHERE email = ?').bind(email).first()) return fail(c, 409, 'An account with this email already exists. Try signing in.')
  const userId = randomHex(12), orgId = randomHex(12)
  const business = d.business ?? `${d.name.split(' ')[0]}'s properties`
  let slug = business.toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '').slice(0, 40) || 'landlord'
  if (await c.env.CONTROL.prepare('SELECT 1 FROM orgs WHERE slug = ?').bind(slug).first()) slug += '-' + randomHex(2)
  await c.env.CONTROL.batch([
    c.env.CONTROL.prepare('INSERT INTO users (id, email, phone, name, password_hash) VALUES (?,?,?,?,?)').bind(userId, email, phone, d.name, await hashPassword(d.password)),
    c.env.CONTROL.prepare('INSERT INTO orgs (id, name, slug, county, approx_units, terms_accepted_at) VALUES (?,?,?,?,?,?)').bind(orgId, business, slug, d.county ?? null, d.units ?? null, now()),
    c.env.CONTROL.prepare("INSERT INTO memberships (org_id, user_id, role) VALUES (?,?,'owner')").bind(orgId, userId),
    c.env.CONTROL.prepare('INSERT INTO applications (id, org_id, user_id) VALUES (?,?,?)').bind(randomHex(12), orgId, userId),
  ])
  await audit(c.env, { actor: userId, role: 'owner', org: orgId, action: 'org.registered' })
  const emailCode = await issueCode(c.env, userId, 'verify_email', email)
  const token = await newSession(c, userId)
  return c.json({ token, needs: ['email'], ...(c.env.ENVIRONMENT === 'development' ? { dev_codes: { email: emailCode } } : {}) })
})

/** Sign in with an email, a phone number, or the business name. A name must match exactly one account; otherwise use email or phone. */
async function findUserForLogin(env: Env, id: string): Promise<{ id: string; password_hash: string } | null> {
  const q = id.trim()
  if (q.includes('@')) return env.CONTROL.prepare('SELECT id, password_hash FROM users WHERE email = ?').bind(q.toLowerCase()).first<any>()
  if (/^[\d\s+()-]{7,}$/.test(q)) {
    try { return await env.CONTROL.prepare('SELECT id, password_hash FROM users WHERE phone = ?').bind(normalisePhone(q)).first<any>() } catch { return null }
  }
  const rows = (await env.CONTROL.prepare("SELECT DISTINCT u.id, u.password_hash FROM orgs o JOIN memberships m ON m.org_id = o.id AND m.role = 'owner' JOIN users u ON u.id = m.user_id WHERE lower(o.name) = lower(?) OR o.slug = lower(?) LIMIT 2").bind(q, q).all<any>()).results
  return rows.length === 1 ? rows[0] : null // two businesses with the same name: refuse rather than guess
}
app.post('/api/auth/login', async (c) => {
  const b = z.object({ identifier: z.string().trim().min(2).max(120).optional(), email: z.string().trim().max(120).optional(), password: z.string().min(1).max(128) }).safeParse(await c.req.json().catch(() => ({})))
  const ident = (b.success && (b.data.identifier ?? b.data.email)) || ''
  if (!b.success || ident.length < 2) return fail(c, 400, 'Enter your email, phone number or business name, and your password')
  const key = ident.toLowerCase()
  if ((await limited(c.env, `login:${clientIp(c)}:${key}`, 8, 900)) || (await limited(c.env, `login-acct:${key}`, 30, 3600))) return fail(c, 429, 'Too many attempts. Try again in a few minutes.')
  const u = await findUserForLogin(c.env, ident)
  const ok = await checkPassword(b.data.password, u?.password_hash ?? 'none')
  if (!u || !ok) return fail(c, 401, 'Wrong sign-in details or password') // identical for unknown account and wrong password
  const isAdmin = await c.env.CONTROL.prepare('SELECT 1 FROM admin_users WHERE user_id = ?').bind(u.id).first()
  if (isAdmin) return fail(c, 403, 'Administrators sign in at /admin') // admin sessions have their own two-step flow
  return c.json({ token: await newSession(c, u.id) })
})

// ---------- signed-in ----------
app.post('/api/auth/logout', async (c) => {
  const s = await session(c)
  if (s) await c.env.CONTROL.prepare('UPDATE sessions SET revoked_at = ? WHERE id = ?').bind(now(), s.sid).run()
  return c.json({ ok: true })
})
app.get('/api/auth/me', async (c) => {
  const s = await session(c)
  if (!s) return fail(c, 401, 'Not signed in')
  return c.json({ user: s.user, role: s.role, org: publicOrg(s.org) })
})
app.post('/api/auth/verify', async (c) => {
  const s = await session(c)
  if (!s) return fail(c, 401, 'Not signed in')
  const b = z.object({ channel: z.literal('email'), code: z.string().regex(/^\d{6}$/) }).safeParse(await c.req.json().catch(() => ({})))
  if (!b.success) return fail(c, 400, 'Enter the 6-digit code')
  if (await limited(c.env, `verify:${s.user.id}`, 10, 900)) return fail(c, 429, 'Too many attempts. Request a new code in a few minutes.')
  const purpose = b.data.channel === 'email' ? 'verify_email' : 'verify_phone'
  const row = await c.env.CONTROL.prepare('SELECT * FROM otp_codes WHERE user_id = ? AND purpose = ? AND used_at IS NULL ORDER BY expires_at DESC LIMIT 1').bind(s.user.id, purpose).first<any>()
  if (!row || row.expires_at < now() || row.attempts >= 5) return fail(c, 400, 'That code has expired. Request a new one.')
  if (row.code_hash !== (await sha256(`${s.user.id}:${purpose}:${b.data.code}`))) {
    await c.env.CONTROL.prepare('UPDATE otp_codes SET attempts = attempts + 1 WHERE id = ?').bind(row.id).run()
    return fail(c, 400, 'Wrong code')
  }
  await c.env.CONTROL.batch([
    c.env.CONTROL.prepare('UPDATE otp_codes SET used_at = ? WHERE id = ?').bind(now(), row.id),
    c.env.CONTROL.prepare(`UPDATE users SET ${b.data.channel}_verified_at = ? WHERE id = ?`).bind(now(), s.user.id),
  ])
  if (s.org?.status === 'pending_verification') {
    await c.env.CONTROL.prepare("UPDATE orgs SET status = 'pending_approval' WHERE id = ?").bind(s.org.id).run()
    await audit(c.env, { actor: s.user.id, role: s.role, org: s.org.id, action: 'org.email_verified' })
  }
  return c.json({ ok: true })
})
app.post('/api/auth/resend', async (c) => {
  const s = await session(c)
  if (!s) return fail(c, 401, 'Not signed in')
  const channel = z.literal('email').safeParse(((await c.req.json().catch(() => ({}))) as any).channel ?? 'email')
  if (!channel.success) return fail(c, 400, 'Only the email address is verified by code')
  if (await limited(c.env, `resend:${s.user.id}:${channel.data}`, 3, 3600)) return fail(c, 429, 'You can request three codes per hour.')
  const code = await issueCode(c.env, s.user.id, 'verify_email', s.user.email)
  return c.json({ ok: true, ...(c.env.ENVIRONMENT === 'development' ? { dev_code: code } : {}) })
})
app.post('/api/auth/password', async (c) => {
  const s = await session(c)
  if (!s) return fail(c, 401, 'Not signed in')
  const b = z.object({ current: z.string(), next: PASSWORD }).safeParse(await c.req.json().catch(() => ({})))
  if (!b.success) return fail(c, 400, b.error.issues.map((i) => i.message).join('; '))
  const u = await c.env.CONTROL.prepare('SELECT password_hash FROM users WHERE id = ?').bind(s.user.id).first<any>()
  if (!(await checkPassword(b.data.current, u.password_hash))) return fail(c, 400, 'Current password is incorrect')
  if (c.env.ENVIRONMENT !== 'development' && (await isBreached(b.data.next))) return fail(c, 400, 'That password has appeared in a data breach. Choose a different one.')
  await c.env.CONTROL.batch([
    c.env.CONTROL.prepare('UPDATE users SET password_hash = ? WHERE id = ?').bind(await hashPassword(b.data.next), s.user.id),
    c.env.CONTROL.prepare('UPDATE sessions SET revoked_at = ? WHERE user_id = ? AND id != ?').bind(now(), s.user.id, s.sid), // other devices are signed out
  ])
  await audit(c.env, { actor: s.user.id, role: s.role, org: s.org?.id, action: 'user.password_changed' })
  return c.json({ ok: true })
})

app.route('/api/admin', admin) // must come before the catch-all below
app.route('/api', landlord)

// ---------- landlord data: status and role gate, then the organisation's own database ----------
const COMMS = [/^\/notify\//, /^\/bills\/\d+\/send$/, /^\/mpesa\//]
const CARETAKER_WRITE = [/^\/units\/\d+\/draft$/] // meter readings and maintenance only (extended in Phase 3)

app.all('/api/*', async (c) => {
  const s = await session(c)
  if (!s) return fail(c, 401, 'Not signed in')
  if (!s.org) return fail(c, 403, 'No organisation for this account')
  const path = new URL(c.req.url).pathname.replace(/^\/api/, '')
  const write = !['GET', 'HEAD', 'OPTIONS'].includes(c.req.method)
  const st = s.org.status as string

  if (st === 'pending_verification') return fail(c, 403, 'Verify your email and phone to continue', 'pending_verification')
  if (st === 'suspended') return fail(c, 403, `This account is suspended${s.org.status_reason ? `: ${s.org.status_reason}` : ''}. Contact support.`, 'suspended')
  if (st === 'rejected' || st === 'closed') return fail(c, 403, `This account is ${st}.`, st)
  if (st === 'read_only' && write) return fail(c, 403, 'Your account is read-only until the subscription is paid.', 'read_only')
  if ((st === 'pending_approval' || st === 'awaiting_payment') && write && COMMS.some((r) => r.test(path)))
    return st === 'awaiting_payment' ? fail(c, 403, 'Messaging and collections unlock once your payment is confirmed.', 'awaiting_payment') : fail(c, 403, 'You can message tenants and collect payments once your account is approved.', 'pending_approval')

  if (s.role === 'accountant' && write && !/^\/(payments|expenses)/.test(path)) return fail(c, 403, 'Your role cannot change this')
  if (s.role === 'caretaker' && write && !CARETAKER_WRITE.some((r) => r.test(path))) return fail(c, 403, 'Your role cannot change this')

  // Only these headers reach the organisation database. Anything the browser sent as x-rr-* is dropped.
  const h = new Headers()
  for (const k of ['content-type', 'x-building-id']) { const v = c.req.header(k); if (v) h.set(k, v) }
  h.set('x-rr-user-name', s.user.name); h.set('x-rr-user-email', s.user.email); h.set('x-rr-org-name', s.org.name)
  const stub = c.env.ORG.get(c.env.ORG.idFromName(s.org.id)) // the id comes only from the verified session
  const url = new URL(c.req.url)
  return stub.fetch(new Request(url, { method: c.req.method, headers: h, body: write ? await c.req.arrayBuffer() : undefined }))
})

app.notFound((c) => fail(c, 404, 'Not found'))
app.onError((e, c) => { console.error(e); return fail(c, 500, 'Something went wrong') })
export default {
  fetch: (req: Request, env: Env, ctx?: ExecutionContext) => app.fetch(req, env, ctx),
  async scheduled(_e: ScheduledController, env: Env, ctx: ExecutionContext) { ctx.waitUntil(runRenewals(env)) },
}
