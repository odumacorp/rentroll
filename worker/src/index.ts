import { Hono, type Context } from 'hono'
import { z } from 'zod'
import { OrgDO } from './org-do'
import { checkPassword, hashPassword, isBreached, maskEmail, maskPhone, normalisePhone, otp, randomHex, sha256 } from './crypto'
import type { Env } from './env'

export { OrgDO }
type C = Context<{ Bindings: Env }>

const app = new Hono<{ Bindings: Env }>()
const SESSION_DAYS = 14
const now = () => new Date().toISOString()
const plusMinutes = (m: number) => new Date(Date.now() + m * 60_000).toISOString()

const fail = (c: C, status: number, error: string, code?: string) => c.json({ error, ...(code ? { code } : {}) }, status as any)

// ---------- security headers on every response ----------
app.use('*', async (c, next) => {
  await next()
  c.header('X-Content-Type-Options', 'nosniff')
  c.header('Referrer-Policy', 'strict-origin-when-cross-origin')
  c.header('Cache-Control', 'no-store')
  c.header('Strict-Transport-Security', 'max-age=63072000; includeSubDomains')
})

// ---------- helpers ----------
async function audit(env: Env, a: { actor?: string | null; role?: string | null; org?: string | null; action: string; detail?: unknown }) {
  await env.CONTROL.prepare('INSERT INTO audit_log (actor_user_id, actor_role, org_id, action, detail) VALUES (?,?,?,?,?)')
    .bind(a.actor ?? null, a.role ?? null, a.org ?? null, a.action, a.detail ? JSON.stringify(a.detail) : null).run()
}

/** Fixed-window limiter in D1. Returns true when the caller is over the limit. */
async function limited(env: Env, key: string, max: number, windowSec: number): Promise<boolean> {
  const w = Math.floor(Date.now() / 1000 / windowSec)
  const r = await env.CONTROL.prepare('INSERT INTO rate_limits (key, window_start, count) VALUES (?,?,1) ON CONFLICT(key, window_start) DO UPDATE SET count = count + 1 RETURNING count').bind(key, w).first<{ count: number }>()
  if (Math.random() < 0.02) await env.CONTROL.prepare('DELETE FROM rate_limits WHERE window_start < ?').bind(w - 2).run()
  return (r?.count ?? 1) > max
}
const clientIp = (c: C) => c.req.header('cf-connecting-ip') ?? 'local'

async function turnstileOk(c: C, token?: string): Promise<boolean> {
  const secret = c.env.TURNSTILE_SECRET
  if (!secret) return c.env.ENVIRONMENT === 'development' // never skipped outside local development
  if (!token) return false
  const r = await fetch('https://challenges.cloudflare.com/turnstile/v0/siteverify', { method: 'POST', body: new URLSearchParams({ secret, response: token, remoteip: clientIp(c) }) })
  return !!((await r.json().catch(() => ({}))) as any).success
}

/** Queue a message. Nothing is sent until a provider is configured (Phase 6); the row says so honestly. */
async function queueMessage(env: Env, channel: 'sms' | 'email', to: string, template: string, body: string) {
  await env.CONTROL.prepare('INSERT INTO outbox (id, channel, recipient_masked, recipient, template, body) VALUES (?,?,?,?,?,?)')
    .bind(randomHex(8), channel, channel === 'sms' ? maskPhone(to) : maskEmail(to), to, template, body).run()
}
async function issueCode(env: Env, userId: string, purpose: 'verify_email' | 'verify_phone', target: string) {
  const code = otp()
  await env.CONTROL.prepare('UPDATE otp_codes SET used_at = ? WHERE user_id = ? AND purpose = ? AND used_at IS NULL').bind(now(), userId, purpose).run()
  await env.CONTROL.prepare('INSERT INTO otp_codes (id, user_id, purpose, target, code_hash, expires_at) VALUES (?,?,?,?,?,?)')
    .bind(randomHex(8), userId, purpose, target, await sha256(`${userId}:${purpose}:${code}`), plusMinutes(15)).run()
  await queueMessage(env, purpose === 'verify_phone' ? 'sms' : 'email', target, purpose, `Your RentRoll verification code is ${code}. It expires in 15 minutes.`)
  return code
}

interface Sess { sid: string; user: any; org: any | null; role: string | null }
async function session(c: C): Promise<Sess | null> {
  const h = c.req.header('authorization')
  if (!h?.startsWith('Bearer ')) return null
  const sid = await sha256(h.slice(7))
  const s = await c.env.CONTROL.prepare(`SELECT s.id sid, s.expires_at, s.revoked_at, s.kind, u.id uid, u.email, u.name, u.phone, u.email_verified_at, u.phone_verified_at FROM sessions s JOIN users u ON u.id = s.user_id WHERE s.id = ?`).bind(sid).first<any>()
  if (!s || s.revoked_at || s.expires_at < now() || s.kind !== 'landlord') return null
  const m = await c.env.CONTROL.prepare(`SELECT o.*, m.role FROM memberships m JOIN orgs o ON o.id = m.org_id WHERE m.user_id = ? ORDER BY o.created_at LIMIT 1`).bind(s.uid).first<any>()
  return { sid, user: { id: s.uid, email: s.email, name: s.name, phone: s.phone, email_verified: !!s.email_verified_at, phone_verified: !!s.phone_verified_at }, org: m ?? null, role: m?.role ?? null }
}
async function newSession(c: C, userId: string) {
  const token = randomHex(32)
  await c.env.CONTROL.prepare('INSERT INTO sessions (id, user_id, expires_at, ip_masked, user_agent) VALUES (?,?,?,?,?)')
    .bind(await sha256(token), userId, new Date(Date.now() + SESSION_DAYS * 864e5).toISOString(), clientIp(c).replace(/(\d+)\.(\d+)\.\d+\.\d+/, '$1.$2.x.x'), (c.req.header('user-agent') ?? '').slice(0, 200)).run()
  return token
}
const publicOrg = (o: any) => o && ({ id: o.id, name: o.name, slug: o.slug, status: o.status, status_reason: o.status_reason, brand_color: o.brand_color, property_type: o.property_type, language: o.language, modules: JSON.parse(o.modules), trial_ends_at: o.trial_ends_at })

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
    name: z.string().trim().min(2).max(80), business: z.string().trim().min(2).max(80), phone: z.string().trim(), email: z.string().trim().email().max(120),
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
  let slug = d.business.toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '').slice(0, 40) || 'landlord'
  if (await c.env.CONTROL.prepare('SELECT 1 FROM orgs WHERE slug = ?').bind(slug).first()) slug += '-' + randomHex(2)
  await c.env.CONTROL.batch([
    c.env.CONTROL.prepare('INSERT INTO users (id, email, phone, name, password_hash) VALUES (?,?,?,?,?)').bind(userId, email, phone, d.name, await hashPassword(d.password)),
    c.env.CONTROL.prepare('INSERT INTO orgs (id, name, slug, county, approx_units, terms_accepted_at) VALUES (?,?,?,?,?,?)').bind(orgId, d.business, slug, d.county ?? null, d.units ?? null, now()),
    c.env.CONTROL.prepare("INSERT INTO memberships (org_id, user_id, role) VALUES (?,?,'owner')").bind(orgId, userId),
  ])
  await audit(c.env, { actor: userId, role: 'owner', org: orgId, action: 'org.registered' })
  const emailCode = await issueCode(c.env, userId, 'verify_email', email)
  const phoneCode = await issueCode(c.env, userId, 'verify_phone', phone)
  const token = await newSession(c, userId)
  return c.json({ token, needs: ['email', 'phone'], ...(c.env.ENVIRONMENT === 'development' ? { dev_codes: { email: emailCode, phone: phoneCode } } : {}) })
})

app.post('/api/auth/login', async (c) => {
  const b = z.object({ email: z.string().email(), password: z.string().min(1).max(128) }).safeParse(await c.req.json().catch(() => ({})))
  if (!b.success) return fail(c, 400, 'Enter your email and password')
  const email = b.data.email.toLowerCase()
  if ((await limited(c.env, `login:${clientIp(c)}:${email}`, 8, 900)) || (await limited(c.env, `login-acct:${email}`, 30, 3600))) return fail(c, 429, 'Too many attempts. Try again in a few minutes.')
  const u = await c.env.CONTROL.prepare('SELECT id, password_hash FROM users WHERE email = ?').bind(email).first<any>()
  const ok = await checkPassword(b.data.password, u?.password_hash ?? 'none')
  if (!u || !ok) return fail(c, 401, 'Wrong email or password') // identical for unknown email and wrong password
  const isAdmin = await c.env.CONTROL.prepare('SELECT 1 FROM admin_users WHERE user_id = ?').bind(u.id).first()
  if (isAdmin) return fail(c, 403, 'Administrators sign in at /admin') // admin sessions have their own two-step flow (Phase 4)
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
  const b = z.object({ channel: z.enum(['email', 'phone']), code: z.string().regex(/^\d{6}$/) }).safeParse(await c.req.json().catch(() => ({})))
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
  const u = await c.env.CONTROL.prepare('SELECT email_verified_at, phone_verified_at FROM users WHERE id = ?').bind(s.user.id).first<any>()
  if (u.email_verified_at && u.phone_verified_at && s.org?.status === 'pending_verification') {
    const auto = (await c.env.CONTROL.prepare("SELECT value FROM settings WHERE key = 'auto_approve'").first<any>())?.value === 'true'
    const days = Number((await c.env.CONTROL.prepare("SELECT value FROM settings WHERE key = 'trial_days'").first<any>())?.value ?? 14)
    if (auto) await c.env.CONTROL.prepare("UPDATE orgs SET status = 'trial', approved_at = ?, trial_ends_at = ? WHERE id = ?").bind(now(), new Date(Date.now() + days * 864e5).toISOString(), s.org.id).run()
    else await c.env.CONTROL.prepare("UPDATE orgs SET status = 'pending_approval' WHERE id = ?").bind(s.org.id).run()
    await audit(c.env, { actor: s.user.id, role: s.role, org: s.org.id, action: auto ? 'org.auto_approved' : 'org.verified' })
  }
  return c.json({ ok: true })
})
app.post('/api/auth/resend', async (c) => {
  const s = await session(c)
  if (!s) return fail(c, 401, 'Not signed in')
  const channel = z.enum(['email', 'phone']).safeParse(((await c.req.json().catch(() => ({}))) as any).channel)
  if (!channel.success) return fail(c, 400, 'Choose email or phone')
  if (await limited(c.env, `resend:${s.user.id}:${channel.data}`, 3, 3600)) return fail(c, 429, 'You can request three codes per hour.')
  const code = await issueCode(c.env, s.user.id, channel.data === 'email' ? 'verify_email' : 'verify_phone', channel.data === 'email' ? s.user.email : s.user.phone)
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
  if (st === 'pending_approval' && write && COMMS.some((r) => r.test(path))) return fail(c, 403, 'You can message tenants and collect payments once your account is approved.', 'pending_approval')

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
export default app
