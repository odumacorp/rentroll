import { Hono } from 'hono'
import { z } from 'zod'
import { normalisePhone, otp, randomHex, sha256 } from './crypto'
import type { Env } from './env'
import { clientIp, fail, limited, newSession, now, plusMinutes, queueMessage, session, audit } from './lib'
import { b64u, unb64u, verifyAssertion, verifyRegistration, type RpConfig } from './webauthn'

export async function findUserForLogin(env: Env, id: string): Promise<{ id: string; password_hash: string; email: string; phone: string | null; email_verified_at: string | null; phone_verified_at: string | null } | null> {
  const q = id.trim()
  if (q.includes('@')) return env.CONTROL.prepare('SELECT id, password_hash, email, phone, email_verified_at, phone_verified_at FROM users WHERE email = ?').bind(q.toLowerCase()).first<any>()
  if (/^[\d\s+()-]{7,}$/.test(q)) {
    try { return await env.CONTROL.prepare('SELECT id, password_hash, email, phone, email_verified_at, phone_verified_at FROM users WHERE phone = ?').bind(normalisePhone(q)).first<any>() } catch { return null }
  }
  const rows = (await env.CONTROL.prepare("SELECT DISTINCT u.id, u.password_hash, u.email, u.phone, u.email_verified_at, u.phone_verified_at FROM orgs o JOIN memberships m ON m.org_id = o.id AND m.role = 'owner' JOIN users u ON u.id = m.user_id WHERE lower(o.name) = lower(?) OR o.slug = lower(?) LIMIT 2").bind(q, q).all<any>()).results
  return rows.length === 1 ? rows[0] : null // two businesses with the same name: refuse rather than guess
}

// ---------- other ways to sign in: a code by email or SMS, or a passkey ----------
// Administrators are excluded from all of these: they always sign in at /admin with a password and a second step.
export const signin = new Hono<{ Bindings: Env }>()

/** Codes are only "delivered" in development (shown on screen). Until an SMS/email provider is connected, nothing is sent in production. */
const isDev = (env: Env) => env.ENVIRONMENT === 'development'
const emailDelivers = (env: Env) => !!(env.EMAIL && env.EMAIL_FROM) // a real email provider is connected
const codesAvailable = (env: Env, channel: 'email' | 'sms' = 'email') => isDev(env) || (channel === 'email' && emailDelivers(env))
function rpFor(env: Env, origin: string | undefined): RpConfig | null {
  try {
    if (env.APP_URL) { const u = new URL(env.APP_URL); return { rpId: u.hostname, origins: [u.origin] } }
    if (env.ENVIRONMENT === 'development' && origin) { const u = new URL(origin); if (u.hostname === 'localhost') return { rpId: 'localhost', origins: [u.origin] } }
  } catch { /* fall through */ }
  return null
}
const rpOf = (c: any): RpConfig | null => {
  const rp = rpFor(c.env, c.req.header('origin'))
  // in development with APP_URL set to localhost, also allow the dev server's own origin
  if (rp && c.env.ENVIRONMENT === 'development' && rp.rpId === 'localhost') { const o = c.req.header('origin'); if (o && new URL(o).hostname === 'localhost' && !rp.origins.includes(o)) rp.origins.push(o) }
  return rp
}

signin.get('/auth/methods', (c) => c.json({ code_email: codesAvailable(c.env, 'email'), code_sms: codesAvailable(c.env, 'sms'), passkey: !!rpOf(c), codes_shown_on_screen: isDev(c.env) }))

const GENERIC = { ok: true, message: 'If that account can use this method, a code is on its way.' }
const isAdminUser = async (env: Env, id: string) => !!(await env.CONTROL.prepare('SELECT 1 FROM admin_users WHERE user_id = ?').bind(id).first())

signin.post('/auth/code/request', async (c) => {
  const b = z.object({ identifier: z.string().trim().min(2).max(120), channel: z.enum(['email', 'sms']) }).safeParse(await c.req.json().catch(() => ({})))
  if (!b.success) return fail(c, 400, 'Enter your email, phone number or business name')
  if (!codesAvailable(c.env, b.data.channel)) return fail(c, 503, 'Sign-in codes are not available yet.')
  const key = b.data.identifier.toLowerCase()
  if ((await limited(c.env, `code-req:${clientIp(c)}`, 10, 900)) || (await limited(c.env, `code-req-acct:${key}:${b.data.channel}`, 5, 3600))) return fail(c, 429, 'Too many requests. Try again later.')
  const u = await findUserForLogin(c.env, b.data.identifier)
  const verified = b.data.channel === 'email' ? u?.email_verified_at : u?.phone_verified_at
  const target = b.data.channel === 'email' ? u?.email : u?.phone
  if (!u || !verified || !target || (await isAdminUser(c.env, u.id))) return c.json(GENERIC) // same answer: nobody can probe which accounts exist
  const purpose = b.data.channel === 'email' ? 'login_email' : 'login_sms'
  const code = otp()
  await c.env.CONTROL.batch([
    c.env.CONTROL.prepare('UPDATE otp_codes SET used_at = ? WHERE user_id = ? AND purpose = ? AND used_at IS NULL').bind(now(), u.id, purpose),
    c.env.CONTROL.prepare('INSERT INTO otp_codes (id, user_id, purpose, target, code_hash, expires_at) VALUES (?,?,?,?,?,?)').bind(randomHex(8), u.id, purpose, target, await sha256(`${u.id}:${purpose}:${code}`), plusMinutes(10)),
  ])
  await queueMessage(c.env, b.data.channel, target, purpose, `Your RentRoll sign-in code is ${code}. It expires in 10 minutes. Never share it.`)
  return c.json({ ...GENERIC, ...(c.env.ENVIRONMENT === 'development' ? { dev_code: code } : {}) })
})

signin.post('/auth/code/verify', async (c) => {
  const b = z.object({ identifier: z.string().trim().min(2).max(120), channel: z.enum(['email', 'sms']), code: z.string().regex(/^\d{6}$/) }).safeParse(await c.req.json().catch(() => ({})))
  if (!b.success) return fail(c, 400, 'Enter the 6-digit code')
  const key = b.data.identifier.toLowerCase()
  if ((await limited(c.env, `code-ver:${clientIp(c)}`, 20, 900)) || (await limited(c.env, `code-ver-acct:${key}`, 10, 900))) return fail(c, 429, 'Too many attempts. Request a new code in a few minutes.')
  const wrong = () => fail(c, 400, 'Wrong or expired code')
  const u = await findUserForLogin(c.env, b.data.identifier)
  if (!u || (await isAdminUser(c.env, u.id))) return wrong()
  const purpose = b.data.channel === 'email' ? 'login_email' : 'login_sms'
  const row = await c.env.CONTROL.prepare('SELECT * FROM otp_codes WHERE user_id = ? AND purpose = ? AND used_at IS NULL ORDER BY expires_at DESC LIMIT 1').bind(u.id, purpose).first<any>()
  if (!row || row.expires_at < now() || row.attempts >= 5) return wrong()
  if (row.code_hash !== (await sha256(`${u.id}:${purpose}:${b.data.code}`))) {
    await c.env.CONTROL.prepare('UPDATE otp_codes SET attempts = attempts + 1 WHERE id = ?').bind(row.id).run()
    return wrong()
  }
  await c.env.CONTROL.prepare('UPDATE otp_codes SET used_at = ? WHERE id = ?').bind(now(), row.id).run()
  return c.json({ token: await newSession(c, u.id) })
})

// ---------- passkeys ----------
const challenge = async (env: Env, purpose: 'register' | 'login', userId: string | null) => {
  const id = randomHex(12), ch = b64u(crypto.getRandomValues(new Uint8Array(32)))
  await env.CONTROL.prepare('INSERT INTO webauthn_challenges (id, challenge, purpose, user_id, expires_at) VALUES (?,?,?,?,?)').bind(id, ch, purpose, userId, plusMinutes(5)).run()
  if (Math.random() < 0.05) await env.CONTROL.prepare('DELETE FROM webauthn_challenges WHERE expires_at < ?').bind(now()).run()
  return { id, challenge: ch }
}
/** One use only: the challenge is deleted as it is read. */
const takeChallenge = async (env: Env, id: string, purpose: string, userId: string | null) => {
  const r = await env.CONTROL.prepare('DELETE FROM webauthn_challenges WHERE id = ? AND purpose = ? RETURNING challenge, user_id, expires_at').bind(id, purpose).first<any>()
  if (!r || r.expires_at < now() || (userId !== null && r.user_id !== userId)) return null
  return r.challenge as string
}

signin.post('/auth/passkeys/register/options', async (c) => {
  const s = await session(c)
  if (!s) return fail(c, 401, 'Not signed in')
  if (s.support) return fail(c, 403, 'Not available in support mode')
  const rp = rpOf(c); if (!rp) return fail(c, 503, 'Passkeys are not available on this address.')
  if (await isAdminUser(c.env, s.user.id)) return fail(c, 403, 'Not available for administrators')
  const have = (await c.env.CONTROL.prepare('SELECT id FROM passkeys WHERE user_id = ?').bind(s.user.id).all()).results as any[]
  if (have.length >= 10) return fail(c, 400, 'You can register up to 10 passkeys. Remove one first.')
  const ch = await challenge(c.env, 'register', s.user.id)
  return c.json({ challengeId: ch.id, publicKey: {
    challenge: ch.challenge, rp: { id: rp.rpId, name: 'RentRoll' },
    user: { id: b64u(new TextEncoder().encode(s.user.id)), name: s.user.email, displayName: s.user.name },
    pubKeyCredParams: [{ type: 'public-key', alg: -7 }], timeout: 120000, attestation: 'none',
    authenticatorSelection: { residentKey: 'preferred', userVerification: 'required' },
    excludeCredentials: have.map((h) => ({ type: 'public-key', id: h.id })),
  } })
})

signin.post('/auth/passkeys/register/verify', async (c) => {
  const s = await session(c)
  if (!s) return fail(c, 401, 'Not signed in')
  if (s.support) return fail(c, 403, 'Not available in support mode')
  const rp = rpOf(c); if (!rp) return fail(c, 503, 'Passkeys are not available on this address.')
  const b = z.object({ challengeId: z.string().max(64), name: z.string().trim().max(60).optional(), credential: z.object({ id: z.string().max(512), clientDataJSON: z.string().max(4096), attestationObject: z.string().max(16384) }) }).safeParse(await c.req.json().catch(() => ({})))
  if (!b.success) return fail(c, 400, 'Could not read the passkey')
  const ch = await takeChallenge(c.env, b.data.challengeId, 'register', s.user.id)
  if (!ch) return fail(c, 400, 'That request expired. Try again.')
  try {
    const r = await verifyRegistration(b.data.credential, ch, rp)
    if (await c.env.CONTROL.prepare('SELECT 1 FROM passkeys WHERE id = ?').bind(r.id).first()) return fail(c, 409, 'That passkey is already registered')
    await c.env.CONTROL.prepare('INSERT INTO passkeys (id, user_id, public_key, sign_count, name) VALUES (?,?,?,?,?)').bind(r.id, s.user.id, JSON.stringify(r.jwk), r.signCount, b.data.name || 'Passkey').run()
    await audit(c.env, { actor: s.user.id, role: s.role, org: s.org?.id ?? null, action: 'passkey.added' })
    return c.json({ ok: true })
  } catch { return fail(c, 400, 'That passkey could not be verified') }
})

signin.get('/auth/passkeys', async (c) => {
  const s = await session(c)
  if (!s) return fail(c, 401, 'Not signed in')
  return c.json({ items: (await c.env.CONTROL.prepare('SELECT id, name, created_at, last_used_at FROM passkeys WHERE user_id = ? ORDER BY created_at').bind(s.user.id).all()).results })
})
signin.delete('/auth/passkeys/:id', async (c) => {
  const s = await session(c)
  if (!s) return fail(c, 401, 'Not signed in')
  if (s.support) return fail(c, 403, 'Not available in support mode')
  const r = await c.env.CONTROL.prepare('DELETE FROM passkeys WHERE id = ? AND user_id = ?').bind(c.req.param('id'), s.user.id).run()
  if (!r.meta.changes) return fail(c, 404, 'Not found')
  await audit(c.env, { actor: s.user.id, role: s.role, org: s.org?.id ?? null, action: 'passkey.removed' })
  return c.json({ ok: true })
})

signin.post('/auth/passkeys/login/options', async (c) => {
  const rp = rpOf(c); if (!rp) return fail(c, 503, 'Passkeys are not available on this address.')
  if (await limited(c.env, `pk-opt:${clientIp(c)}`, 30, 900)) return fail(c, 429, 'Too many attempts. Try again in a few minutes.')
  const ch = await challenge(c.env, 'login', null)
  // no allow-list: the device offers whichever passkey it holds for this site, so the response never reveals which accounts have one
  return c.json({ challengeId: ch.id, publicKey: { challenge: ch.challenge, rpId: rp.rpId, timeout: 120000, userVerification: 'required' } })
})

signin.post('/auth/passkeys/login/verify', async (c) => {
  const rp = rpOf(c); if (!rp) return fail(c, 503, 'Passkeys are not available on this address.')
  if (await limited(c.env, `pk-ver:${clientIp(c)}`, 30, 900)) return fail(c, 429, 'Too many attempts. Try again in a few minutes.')
  const b = z.object({ challengeId: z.string().max(64), credential: z.object({ id: z.string().max(512), clientDataJSON: z.string().max(4096), authenticatorData: z.string().max(4096), signature: z.string().max(1024), userHandle: z.string().max(256).nullish() }) }).safeParse(await c.req.json().catch(() => ({})))
  const bad = () => fail(c, 401, 'Passkey sign-in failed')
  if (!b.success) return bad()
  const ch = await takeChallenge(c.env, b.data.challengeId, 'login', null)
  if (!ch) return bad()
  const pk = await c.env.CONTROL.prepare('SELECT * FROM passkeys WHERE id = ?').bind(b.data.credential.id).first<any>()
  if (!pk) return bad()
  if (b.data.credential.userHandle && new TextDecoder().decode(unb64u(b.data.credential.userHandle)) !== pk.user_id) return bad()
  if (await isAdminUser(c.env, pk.user_id)) return fail(c, 403, 'Administrators sign in at /admin')
  try {
    const r = await verifyAssertion(b.data.credential, ch, rp, { jwk: JSON.parse(pk.public_key), signCount: pk.sign_count })
    await c.env.CONTROL.prepare('UPDATE passkeys SET sign_count = ?, last_used_at = ? WHERE id = ?').bind(r.signCount, now(), pk.id).run()
  } catch { return bad() }
  return c.json({ token: await newSession(c, pk.user_id) })
})
