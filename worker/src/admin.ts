import { Hono } from 'hono'
import { z } from 'zod'
import { checkPassword, randomHex, sha256 } from './crypto'
import { audit, clientIp, fail, limited, now, queueMessage, type C } from './lib'
import { newTotpSecret, seal, totpUri, totpValid, unseal } from './totp'
import type { Env } from './env'

type Role = 'super_admin' | 'finance' | 'support'
interface Admin { sid: string; id: string; email: string; name: string; role: Role }
type Vars = { admin: Admin }
export const admin = new Hono<{ Bindings: Env; Variables: Vars }>()

const ADMIN_HOURS = 8
const key = (env: Env) => {
  if (env.ENCRYPTION_KEY) return env.ENCRYPTION_KEY
  if (env.ENVIRONMENT === 'development') return 'dev-only-encryption-key'
  throw new Error('ENCRYPTION_KEY is not set') // never fall back outside local development
}

async function adminSession(c: C, needMfa: boolean) {
  const h = c.req.header('authorization')
  if (!h?.startsWith('Bearer ')) return null
  const sid = await sha256(h.slice(7))
  const r = await c.env.CONTROL.prepare(`SELECT s.id sid, s.expires_at, s.revoked_at, s.mfa_done, u.id, u.email, u.name, a.role FROM sessions s JOIN users u ON u.id = s.user_id JOIN admin_users a ON a.user_id = u.id WHERE s.id = ? AND s.kind = 'admin'`).bind(sid).first<any>()
  if (!r || r.revoked_at || r.expires_at < now() || (needMfa && !r.mfa_done)) return null
  return { sid, id: r.id, email: r.email, name: r.name, role: r.role as Role }
}

// ---------- two-step sign-in (mandatory for every admin) ----------
admin.post('/login', async (c) => {
  const b = z.object({ email: z.string().email(), password: z.string().min(1).max(128) }).safeParse(await c.req.json().catch(() => ({})))
  if (!b.success) return fail(c, 400, 'Enter your email and password')
  const email = b.data.email.toLowerCase()
  if ((await limited(c.env, `alogin:${clientIp(c)}:${email}`, 5, 900)) || (await limited(c.env, `alogin-acct:${email}`, 15, 3600))) return fail(c, 429, 'Too many attempts. Try again later.')
  const u = await c.env.CONTROL.prepare('SELECT u.id, u.password_hash, u.totp_secret, u.totp_enabled, (SELECT 1 FROM admin_users a WHERE a.user_id = u.id) is_admin FROM users u WHERE u.email = ?').bind(email).first<any>()
  const ok = await checkPassword(b.data.password, u?.password_hash ?? 'none')
  if (!u || !ok || !u.is_admin) return fail(c, 401, 'Wrong email or password')
  let secret = u.totp_secret ? await unseal(u.totp_secret, key(c.env)) : ''
  let enroll: { secret: string; uri: string } | undefined
  if (!u.totp_enabled) {
    secret = newTotpSecret() // set up on first sign-in; only becomes active once a code from the app is confirmed
    await c.env.CONTROL.prepare('UPDATE users SET totp_secret = ? WHERE id = ?').bind(await seal(secret, key(c.env)), u.id).run()
    enroll = { secret, uri: totpUri(secret, email) }
  }
  const token = randomHex(32)
  await c.env.CONTROL.prepare("INSERT INTO sessions (id, user_id, kind, mfa_done, expires_at, ip_masked) VALUES (?,?, 'admin', 0, ?, ?)")
    .bind(await sha256(token), u.id, new Date(Date.now() + 10 * 60_000).toISOString(), clientIp(c).replace(/(\d+)\.(\d+)\.\d+\.\d+/, '$1.$2.x.x')).run()
  return c.json({ step: enroll ? 'enroll_totp' : 'totp', token, ...(enroll ? { totp: enroll } : {}) })
})

admin.post('/totp', async (c) => {
  const s = await adminSession(c, false)
  if (!s) return fail(c, 401, 'Sign in again')
  const code = ((await c.req.json().catch(() => ({}))) as any).code
  if (await limited(c.env, `atotp:${s.id}`, 6, 600)) return fail(c, 429, 'Too many attempts. Sign in again in a few minutes.')
  const u = await c.env.CONTROL.prepare('SELECT totp_secret FROM users WHERE id = ?').bind(s.id).first<any>()
  if (!u?.totp_secret || !(await totpValid(await unseal(u.totp_secret, key(c.env)), String(code ?? '')))) return fail(c, 400, 'Wrong code')
  const token = randomHex(32)
  await c.env.CONTROL.batch([
    c.env.CONTROL.prepare('UPDATE users SET totp_enabled = 1 WHERE id = ?').bind(s.id),
    c.env.CONTROL.prepare('UPDATE sessions SET revoked_at = ? WHERE id = ?').bind(now(), s.sid),
    c.env.CONTROL.prepare("INSERT INTO sessions (id, user_id, kind, mfa_done, expires_at) VALUES (?,?, 'admin', 1, ?)").bind(await sha256(token), s.id, new Date(Date.now() + ADMIN_HOURS * 3600_000).toISOString()),
  ])
  await audit(c.env, { actor: s.id, role: s.role, action: 'admin.signed_in' })
  return c.json({ token, role: s.role, name: s.name })
})

// ---------- everything below needs a completed two-step sign-in ----------
const need = (...roles: Role[]) => async (c: any, next: any) => {
  const s = await adminSession(c, true)
  if (!s) return fail(c, 401, 'Not signed in')
  if (roles.length && !roles.includes(s.role)) return fail(c, 403, 'Your admin role cannot do this')
  c.set('admin', s)
  await next()
}
const ALL: Role[] = ['super_admin', 'finance', 'support']
const reasonSchema = z.object({ reason: z.string().trim().min(5, 'A reason of at least 5 characters is required').max(500) })

admin.post('/logout', need(...ALL), async (c) => {
  await c.env.CONTROL.prepare('UPDATE sessions SET revoked_at = ? WHERE id = ?').bind(now(), c.get('admin').sid).run()
  return c.json({ ok: true })
})
admin.get('/me', need(...ALL), (c) => { const a = c.get('admin'); return c.json({ id: a.id, name: a.name, email: a.email, role: a.role }) })

admin.get('/overview', need(...ALL), async (c) => {
  const by = (await c.env.CONTROL.prepare('SELECT status, COUNT(*) n FROM orgs GROUP BY status').all<any>()).results
  const counts: Record<string, number> = Object.fromEntries(by.map((r) => [r.status, r.n]))
  const week = await c.env.CONTROL.prepare("SELECT COUNT(*) n FROM orgs WHERE created_at >= strftime('%Y-%m-%dT%H:%M:%fZ','now','-7 days')").first<any>()
  const failed = await c.env.CONTROL.prepare("SELECT COUNT(*) n FROM outbox WHERE status = 'failed'").first<any>()
  const unsent = await c.env.CONTROL.prepare("SELECT COUNT(*) n FROM outbox WHERE status = 'not_sent'").first<any>()
  return c.json({ counts, pending_approvals: counts.pending_approval ?? 0, signups_7d: week.n, messages_failed: failed.n, messages_not_sent: unsent.n })
})

const orgRow = `o.id, o.name, o.slug, o.status, o.status_reason, o.county, o.approx_units, o.created_at, o.approved_at, o.trial_ends_at, o.info_requested,
  u.id owner_id, u.name owner_name, u.email owner_email, u.phone owner_phone, (u.email_verified_at IS NOT NULL) email_verified, (u.phone_verified_at IS NOT NULL) phone_verified`
const ownerJoin = `FROM orgs o LEFT JOIN memberships m ON m.org_id = o.id AND m.role = 'owner' LEFT JOIN users u ON u.id = m.user_id`

admin.get('/approvals', need(...ALL), async (c) => {
  const rows = (await c.env.CONTROL.prepare(`SELECT ${orgRow} ${ownerJoin} WHERE o.status = 'pending_approval' ORDER BY o.created_at`).all()).results
  return c.json({ count: rows.length, items: rows })
})
admin.get('/orgs', need(...ALL), async (c) => {
  const q = `%${(c.req.query('q') ?? '').trim().toLowerCase()}%`
  const status = c.req.query('status')
  // fixed SQL fragments only; every value is bound
  const where = `(lower(o.name) LIKE ? OR lower(o.slug) LIKE ? OR lower(u.email) LIKE ?)${status ? ' AND o.status = ?' : ''}`
  const rows = (await c.env.CONTROL.prepare(`SELECT ${orgRow} ${ownerJoin} WHERE ${where} ORDER BY o.created_at DESC LIMIT 100`).bind(q, q, q, ...(status ? [status] : [])).all()).results
  return c.json({ items: rows })
})
admin.get('/orgs/:id', need(...ALL), async (c) => {
  const id = c.req.param('id')
  const org = await c.env.CONTROL.prepare(`SELECT ${orgRow} ${ownerJoin} WHERE o.id = ?`).bind(id).first()
  if (!org) return fail(c, 404, 'Not found')
  const notes = (await c.env.CONTROL.prepare('SELECT n.note, n.created_at, u.name author FROM org_notes n JOIN users u ON u.id = n.admin_user_id WHERE n.org_id = ? ORDER BY n.id DESC').bind(id).all()).results
  const history = (await c.env.CONTROL.prepare('SELECT at, action, actor_role, detail FROM audit_log WHERE org_id = ? ORDER BY id DESC LIMIT 50').bind(id).all()).results
  return c.json({ org, notes, history })
})

async function loadOrg(c: any) {
  const o = await c.env.CONTROL.prepare(`SELECT ${orgRow}, o.suspended_from ${ownerJoin} WHERE o.id = ?`).bind(c.req.param('id')).first()
  return o as any
}
/** One place for every status change: checks the allowed transition, writes before/after to the audit log, tells the landlord. */
async function transition(c: any, org: any, to: string, opts: { reason?: string; from: string[]; action: string; set?: Partial<Record<'approved_at' | 'approved_by' | 'trial_ends_at' | 'info_requested' | 'suspended_from', string | null>>; notify?: string }) {
  if (!opts.from.includes(org.status)) return fail(c, 409, `This account is ${org.status.replace('_', ' ')}, so it cannot be changed this way.`)
  const a: Admin = c.get('admin')
  const cols = Object.keys(opts.set ?? {}) // column names come from the typed list above, values are bound
  await c.env.CONTROL.prepare(`UPDATE orgs SET status = ?, status_reason = ?${cols.map((k) => `, ${k} = ?`).join('')} WHERE id = ?`).bind(to, opts.reason ?? null, ...cols.map((k) => (opts.set as any)[k]), org.id).run()
  await audit(c.env, { actor: a.id, role: a.role, org: org.id, action: opts.action, detail: { reason: opts.reason, before: org.status, after: to } })
  if (opts.notify && org.owner_email) await queueMessage(c.env, 'email', org.owner_email, opts.action, opts.notify)
  return c.json({ ok: true, status: to })
}

admin.post('/orgs/:id/approve', need('super_admin'), async (c) => {
  const o = await loadOrg(c); if (!o) return fail(c, 404, 'Not found')
  const days = Number((await c.env.CONTROL.prepare("SELECT value FROM settings WHERE key = 'trial_days'").first<any>())?.value ?? 14)
  const a: Admin = c.get('admin')
  return transition(c, o, 'trial', { from: ['pending_approval'], action: 'org.approved', set: { approved_at: now(), approved_by: a.id, trial_ends_at: new Date(Date.now() + days * 864e5).toISOString(), info_requested: null },
    notify: `Good news: your RentRoll account for ${o.name} is approved. Your ${days}-day free trial of Growth has started.` })
})
admin.post('/orgs/:id/reject', need('super_admin'), async (c) => {
  const b = reasonSchema.safeParse(await c.req.json().catch(() => ({}))); if (!b.success) return fail(c, 400, b.error.issues[0].message)
  const o = await loadOrg(c); if (!o) return fail(c, 404, 'Not found')
  return transition(c, o, 'rejected', { from: ['pending_approval'], reason: b.data.reason, action: 'org.rejected', notify: `We could not approve your RentRoll account for ${o.name}. Reason: ${b.data.reason}` })
})
admin.post('/orgs/:id/request-info', need('super_admin', 'support'), async (c) => {
  const b = z.object({ message: z.string().trim().min(5).max(500) }).safeParse(await c.req.json().catch(() => ({}))); if (!b.success) return fail(c, 400, 'Write what you need from the landlord (at least 5 characters)')
  const o = await loadOrg(c); if (!o) return fail(c, 404, 'Not found')
  if (o.status !== 'pending_approval') return fail(c, 409, 'Only accounts waiting for approval can be asked for more information.')
  const a: Admin = c.get('admin')
  await c.env.CONTROL.prepare('UPDATE orgs SET info_requested = ? WHERE id = ?').bind(b.data.message, o.id).run()
  await audit(c.env, { actor: a.id, role: a.role, org: o.id, action: 'org.info_requested', detail: { message: b.data.message } })
  if (o.owner_email) await queueMessage(c.env, 'email', o.owner_email, 'org.info_requested', `RentRoll needs a little more information about ${o.name}: ${b.data.message}`)
  return c.json({ ok: true })
})
admin.post('/orgs/:id/suspend', need('super_admin'), async (c) => {
  const b = reasonSchema.safeParse(await c.req.json().catch(() => ({}))); if (!b.success) return fail(c, 400, b.error.issues[0].message)
  const o = await loadOrg(c); if (!o) return fail(c, 404, 'Not found')
  return transition(c, o, 'suspended', { from: ['pending_approval', 'trial', 'active', 'past_due', 'read_only'], reason: b.data.reason, action: 'org.suspended', set: { suspended_from: o.status },
    notify: `Your RentRoll account for ${o.name} has been suspended. Reason: ${b.data.reason}. Please contact support.` })
})
admin.post('/orgs/:id/reactivate', need('super_admin'), async (c) => {
  const b = reasonSchema.safeParse(await c.req.json().catch(() => ({}))); if (!b.success) return fail(c, 400, b.error.issues[0].message)
  const o = await loadOrg(c); if (!o) return fail(c, 404, 'Not found')
  return transition(c, o, o.suspended_from || 'active', { from: ['suspended'], reason: undefined, action: 'org.reactivated', set: { suspended_from: null },
    notify: `Your RentRoll account for ${o.name} is active again.` })
})
admin.post('/orgs/:id/extend-trial', need('super_admin'), async (c) => {
  const b = z.object({ days: z.number().int().min(1).max(90), reason: z.string().trim().min(5).max(500) }).safeParse(await c.req.json().catch(() => ({}))); if (!b.success) return fail(c, 400, 'Give the number of days (1 to 90) and a reason')
  const o = await loadOrg(c); if (!o) return fail(c, 404, 'Not found')
  if (!['trial', 'read_only', 'past_due'].includes(o.status)) return fail(c, 409, 'Only trial or unpaid accounts can have the trial extended.')
  const full = await c.env.CONTROL.prepare('SELECT trial_ends_at FROM orgs WHERE id = ?').bind(o.id).first<any>()
  const base = full.trial_ends_at && full.trial_ends_at > now() ? Date.parse(full.trial_ends_at) : Date.now()
  const to = new Date(base + b.data.days * 864e5).toISOString()
  await c.env.CONTROL.prepare("UPDATE orgs SET trial_ends_at = ?, status = 'trial' WHERE id = ?").bind(to, o.id).run()
  const a: Admin = c.get('admin')
  await audit(c.env, { actor: a.id, role: a.role, org: o.id, action: 'org.trial_extended', detail: { days: b.data.days, reason: b.data.reason, before: full.trial_ends_at, after: to } })
  return c.json({ ok: true, trial_ends_at: to })
})
admin.post('/orgs/:id/notes', need('super_admin', 'support'), async (c) => {
  const b = z.object({ note: z.string().trim().min(1).max(1000) }).safeParse(await c.req.json().catch(() => ({}))); if (!b.success) return fail(c, 400, 'Write a note')
  const o = await loadOrg(c); if (!o) return fail(c, 404, 'Not found')
  await c.env.CONTROL.prepare('INSERT INTO org_notes (org_id, admin_user_id, note) VALUES (?,?,?)').bind(o.id, c.get('admin').id, b.data.note).run()
  return c.json({ ok: true })
})
admin.get('/audit', need('super_admin'), async (c) => {
  const org = c.req.query('org')
  const rows = (await c.env.CONTROL.prepare(`SELECT id, at, actor_user_id, actor_role, org_id, action, detail FROM audit_log${org ? ' WHERE org_id = ?' : ''} ORDER BY id DESC LIMIT 200`).bind(...(org ? [org] : [])).all()).results
  return c.json({ items: rows })
})
