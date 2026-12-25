import { Hono } from 'hono'
import { z } from 'zod'
import { checkPassword, randomHex, sha256 } from './crypto'
import { statsRoutes } from './stats'
import { audit, clientIp, fail, limited, now, orgCall, queueMessage, type C } from './lib'
import { addDays, kes, loadPlans, priceFor, recommend, type Period, type Plan } from './billing'
import { applyConfirmedPayment, createInvoice, getPaymentDetails, getSetting, paymentRequestText } from './subscription'
import { seedWorkspace } from './autosignup'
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
  const pend = await c.env.CONTROL.prepare("SELECT COUNT(*) n FROM applications WHERE status IN ('submitted','info_requested')").first<any>()
  const toConfirm = await c.env.CONTROL.prepare("SELECT COUNT(*) n FROM invoice_payments WHERE status = 'submitted'").first<any>()
  const fresh = await c.env.CONTROL.prepare('SELECT COUNT(*) n FROM orgs WHERE auto_approved = 1 AND admin_reviewed_at IS NULL').first<any>()
  return c.json({ counts, new_signups: fresh.n, pending_approvals: pend.n, payments_to_confirm: toConfirm.n, signups_7d: week.n, messages_failed: failed.n, messages_not_sent: unsent.n })
})

const orgRow = `o.id, o.name, o.slug, o.status, o.status_reason, o.county, o.approx_units, o.created_at, o.approved_at, o.trial_ends_at, o.info_requested, o.auto_approved, o.admin_reviewed_at, o.plan_id,
  u.id owner_id, u.name owner_name, u.email owner_email, u.phone owner_phone, (u.email_verified_at IS NOT NULL) email_verified, (u.phone_verified_at IS NOT NULL) phone_verified`
const ownerJoin = `FROM orgs o LEFT JOIN memberships m ON m.org_id = o.id AND m.role = 'owner' LEFT JOIN users u ON u.id = m.user_id`

admin.get('/orgs', need(...ALL), async (c) => {
  const q = `%${(c.req.query('q') ?? '').trim().toLowerCase()}%`
  const status = c.req.query('status')
  // fixed SQL fragments only; every value is bound
  const where = `(lower(o.name) LIKE ? OR lower(o.slug) LIKE ? OR lower(u.email) LIKE ?)${status ? ' AND o.status = ?' : ''}`
  const rows = (await c.env.CONTROL.prepare(`SELECT ${orgRow} ${ownerJoin} WHERE ${where} ORDER BY o.created_at DESC LIMIT 100`).bind(q, q, q, ...(status ? [status] : [])).all()).results
  // property and unit counts come from each landlord's own workspace (counts only, no tenant data); orgs without a workspace yet use their application
  const items = await Promise.all((rows as any[]).map(async (o) => {
    const hasWorkspace = !['pending_verification', 'pending_approval', 'rejected'].includes(o.status)
    let props: { count: number; units: number; source: 'workspace' | 'application' } | null = null
    if (hasWorkspace) {
      const ov = await unitsOf(c.env, o.id).catch(() => null)
      if (ov) props = { count: ov.buildings.length, units: ov.buildings.reduce((n: number, b: any) => n + b.units, 0), source: 'workspace' }
    }
    if (!props || props.count === 0) {
      const a: any = await c.env.CONTROL.prepare('SELECT details, total_units FROM applications WHERE org_id = ?').bind(o.id).first()
      let n = 0; try { n = (JSON.parse(a?.details ?? '{}').properties ?? []).length } catch { /* ignore */ }
      if (n) props = { count: n, units: a?.total_units ?? 0, source: 'application' }
    }
    return { ...o, props }
  }))
  return c.json({ items })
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

admin.post('/orgs/:id/reject', need('super_admin'), async (c) => {
  const b = reasonSchema.safeParse(await c.req.json().catch(() => ({}))); if (!b.success) return fail(c, 400, b.error.issues[0].message)
  const o = await loadOrg(c); if (!o) return fail(c, 404, 'Not found')
  const r = await transition(c, o, 'rejected', { from: ['pending_approval'], reason: b.data.reason, action: 'org.rejected', notify: `We could not approve your RentRoll account for ${o.name}. Reason: ${b.data.reason}` })
  if (r.status === 200) await c.env.CONTROL.prepare("UPDATE applications SET status = 'rejected', updated_at = ? WHERE org_id = ?").bind(now(), o.id).run()
  return r
})
admin.post('/orgs/:id/request-info', need('super_admin', 'support'), async (c) => {
  const b = z.object({ message: z.string().trim().min(5).max(500) }).safeParse(await c.req.json().catch(() => ({}))); if (!b.success) return fail(c, 400, 'Write what you need from the landlord (at least 5 characters)')
  const o = await loadOrg(c); if (!o) return fail(c, 404, 'Not found')
  if (o.status !== 'pending_approval') return fail(c, 409, 'Only accounts waiting for approval can be asked for more information.')
  const a: Admin = c.get('admin')
  await c.env.CONTROL.batch([
    c.env.CONTROL.prepare('UPDATE orgs SET info_requested = ? WHERE id = ?').bind(b.data.message, o.id),
    c.env.CONTROL.prepare("UPDATE applications SET status = 'info_requested', info_requested = ?, updated_at = ? WHERE org_id = ? AND status IN ('submitted','info_requested')").bind(b.data.message, now(), o.id),
  ])
  await audit(c.env, { actor: a.id, role: a.role, org: o.id, action: 'org.info_requested', detail: { message: b.data.message } })
  if (o.owner_email) await queueMessage(c.env, 'email', o.owner_email, 'org.info_requested', `RentRoll needs a little more information about ${o.name}: ${b.data.message}. Open the app and answer under Application.`)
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
admin.post('/orgs/:id/reviewed', need('super_admin', 'support'), async (c) => {
  const o = await loadOrg(c); if (!o) return fail(c, 404, 'Not found')
  const a: Admin = c.get('admin')
  await c.env.CONTROL.prepare('UPDATE orgs SET admin_reviewed_at = ? WHERE id = ?').bind(now(), o.id).run()
  await audit(c.env, { actor: a.id, role: a.role, org: o.id, action: 'org.reviewed' })
  return c.json({ ok: true })
})
/** Edit an account's business details or plan. Status changes (suspend, reactivate, trial) keep their own actions. */
admin.post('/orgs/:id/modify', need('super_admin'), async (c) => {
  const b = z.object({ name: z.string().trim().min(2).max(80).optional(), county: z.string().trim().max(40).optional(), plan_id: z.string().optional(), reason: z.string().trim().min(5).max(300) }).safeParse(await c.req.json().catch(() => ({})))
  if (!b.success) return fail(c, 400, b.error.issues.map((i) => i.message).join('; '))
  const o = await loadOrg(c); if (!o) return fail(c, 404, 'Not found')
  const a: Admin = c.get('admin')
  const before: Record<string, unknown> = { name: o.name, county: o.county, plan_id: o.plan_id }, after: Record<string, unknown> = {}
  if (b.data.plan_id && !(await loadPlans(c.env)).some((p) => p.id === b.data.plan_id)) return fail(c, 400, 'Unknown plan')
  for (const k of ['name', 'county', 'plan_id'] as const) if (b.data[k] !== undefined && b.data[k] !== (before as any)[k]) after[k] = b.data[k]
  if (!Object.keys(after).length) return fail(c, 400, 'Nothing changed')
  const cols = Object.keys(after) // fixed column names from the list above; values are bound
  await c.env.CONTROL.prepare(`UPDATE orgs SET ${cols.map((k) => `${k} = ?`).join(', ')}, admin_reviewed_at = COALESCE(admin_reviewed_at, ?) WHERE id = ?`).bind(...cols.map((k) => after[k]), now(), o.id).run()
  await audit(c.env, { actor: a.id, role: a.role, org: o.id, action: 'org.modified', detail: { reason: b.data.reason, before: Object.fromEntries(cols.map((k) => [k, before[k]])), after } })
  return c.json({ ok: true })
})
/** Builds the properties and units the landlord asked for at sign-up. Does nothing if the workspace already has units, so it never overwrites real data. */
admin.post('/orgs/:id/seed-units', need('super_admin'), async (c) => {
  const o = await loadOrg(c); if (!o) return fail(c, 404, 'Not found')
  if (['pending_verification', 'pending_approval', 'rejected'].includes(o.status)) return fail(c, 409, 'The account has no workspace yet.')
  const before = await unitsOf(c.env, o.id).catch(() => null)
  const had = (before?.buildings ?? []).reduce((n: number, b: any) => n + b.units, 0)
  if (had > 0) return fail(c, 409, `The workspace already has ${had} units, so nothing was changed.`)
  await seedWorkspace(c.env, o.id)
  const a: Admin = c.get('admin')
  const after = await unitsOf(c.env, o.id).catch(() => null)
  const now_ = (after?.buildings ?? []).reduce((n: number, b: any) => n + b.units, 0)
  await audit(c.env, { actor: a.id, role: a.role, org: o.id, action: 'org.units_seeded', detail: { units: now_ } })
  return c.json({ ok: true, units: now_ })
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


// ---------- applications ----------
const APP_COLS = `a.id, a.ref, a.status, a.total_units, a.submitted_at, a.updated_at, a.info_requested, a.applicant_reply, a.details, a.needs, a.org_id,
  o.name org_name, o.status org_status, o.county, u.name owner_name, u.email owner_email, u.phone owner_phone, (u.phone_verified_at IS NOT NULL) phone_confirmed, (u.email_verified_at IS NOT NULL) email_verified`
const APP_FROM = `FROM applications a JOIN orgs o ON o.id = a.org_id JOIN users u ON u.id = a.user_id`

async function appView(env: Env, r: any) {
  const needs = JSON.parse(r.needs || '{}'), details = JSON.parse(r.details || '{}')
  const plans = await loadPlans(env)
  const period = (needs.period ?? 'monthly') as Period
  const rec = r.total_units > 0 ? recommend(plans, r.total_units, period) : null
  return { ...r, details, needs, waited_days: r.submitted_at ? Math.floor((Date.now() - Date.parse(r.submitted_at)) / 864e5) : null, recommendation: rec ? { plan_id: rec.plan.id, plan: rec.plan.name, amount: rec.amount, period } : null }
}
admin.get('/applications', need(...ALL), async (c) => {
  const all = c.req.query('all') === '1'
  const rows = (await c.env.CONTROL.prepare(`SELECT ${APP_COLS} ${APP_FROM} WHERE ${all ? "a.status != 'draft'" : "a.status IN ('submitted','info_requested')"} ORDER BY a.submitted_at`).all<any>()).results
  return c.json({ count: rows.length, items: await Promise.all(rows.map((r) => appView(c.env, r))) })
})
admin.get('/applications/:id', need(...ALL), async (c) => {
  const r = await c.env.CONTROL.prepare(`SELECT ${APP_COLS} ${APP_FROM} WHERE a.id = ?`).bind(c.req.param('id')).first<any>()
  if (!r) return fail(c, 404, 'Not found')
  const history = (await c.env.CONTROL.prepare('SELECT at, action, actor_role, detail FROM audit_log WHERE org_id = ? ORDER BY id DESC LIMIT 50').bind(r.org_id).all()).results
  return c.json({ application: await appView(c.env, r), history })
})

const decision = z.object({
  mode: z.enum(['request_payment', 'trial', 'free']),
  plan: z.string().optional(), units: z.number().int().min(0).max(100000).optional(), period: z.enum(['monthly', 'yearly']).optional(),
  override: z.object({ amount: z.number().int().min(0), reason: z.string().trim().min(5).max(300) }).optional(),
})
/** Works out what approving would do. Used by the preview and by the real approval, so they can never disagree. */
async function plan(c: C & { env: Env }, id: string, body: unknown) {
  const b = decision.safeParse(body); if (!b.success) return { error: b.error.issues[0].message, status: 400 }
  const r = await c.env.CONTROL.prepare(`SELECT ${APP_COLS} ${APP_FROM} WHERE a.id = ?`).bind(id).first<any>()
  if (!r) return { error: 'Not found', status: 404 }
  if (!['submitted', 'info_requested'].includes(r.status)) return { error: `This application is ${r.status}.`, status: 409 }
  if (r.org_status !== 'pending_approval') return { error: `The account is ${r.org_status.replace('_', ' ')}.`, status: 409 }
  const needs = JSON.parse(r.needs || '{}')
  const d = b.data
  const units = d.units ?? r.total_units
  const period = (d.period ?? needs.period ?? 'monthly') as Period
  const plans = await loadPlans(c.env)
  const planId = d.mode === 'free' ? 'free' : d.mode === 'trial' ? 'growth' : (d.plan ?? needs.plan ?? recommend(plans, units, period)?.plan.id)
  const p = plans.find((x) => x.id === planId)
  if (!p) return { error: 'Choose a plan', status: 400 }
  if (d.mode === 'free' && units > 3) return { error: 'The Free plan is for 3 units or fewer.', status: 400 }
  if (d.override && p.kind === 'free') return { error: 'The Free plan has no price to change.', status: 400 }
  const priced = d.override ? { amount: d.override.amount } : priceFor(p, units, period)
  if ('error' in priced) return { error: priced.error, status: 400 }
  return { r, d, units, period, plan: p, amount: d.mode === 'request_payment' ? priced.amount : 0, listAmount: priced.amount }
}
admin.post('/applications/:id/preview', need('super_admin'), async (c) => {
  const x: any = await plan(c, c.req.param('id'), await c.req.json().catch(() => ({})))
  if (x.error) return fail(c, x.status, x.error)
  const det = await getPaymentDetails(c.env)
  const fake = { number: 'INV-(assigned on approval)', amount_due: x.amount, due_date: addDays(Date.now(), Number((await getSetting(c.env, 'invoice_due_days')) || 7)) }
  const message = x.d.mode === 'request_payment' ? paymentRequestText({ name: x.r.org_name }, fake, det)
    : x.d.mode === 'trial' ? `Your RentRoll account for ${x.r.org_name} is approved. Your 14-day free trial of Growth starts now.`
    : `Your RentRoll account for ${x.r.org_name} is approved on the Free plan.`
  return c.json({ mode: x.d.mode, plan: x.plan.name, units: x.units, period: x.period, amount: x.amount, message, payment_details_set: !!(det.mpesa_number || det.till_or_paybill) })
})
admin.post('/applications/:id/approve', need('super_admin'), async (c) => {
  const x: any = await plan(c, c.req.param('id'), await c.req.json().catch(() => ({})))
  if (x.error) return fail(c, x.status, x.error)
  const a: Admin = c.get('admin')
  const owner = x.r.owner_email as string
  let invoice: any = null, message = ''
  if (x.d.mode === 'request_payment') {
    const det = await getPaymentDetails(c.env)
    if (!det.mpesa_number && !det.till_or_paybill) return fail(c, 409, 'Set the payment details (M-Pesa number or till) before requesting payment.')
    invoice = await createInvoice(c.env, { orgId: x.r.org_id, planId: x.plan.id, units: x.units, period: x.period, kind: 'signup', by: a.id, override: x.d.override })
    if (invoice.error) return fail(c, 400, invoice.error)
    const inv = await c.env.CONTROL.prepare('SELECT number, amount_due, due_date FROM invoices WHERE id = ?').bind(invoice.id).first<any>()
    message = paymentRequestText({ name: x.r.org_name }, inv, det)
    await c.env.CONTROL.prepare("UPDATE orgs SET status = 'awaiting_payment', plan_id = ?, billing_period = ?, info_requested = NULL, status_reason = NULL WHERE id = ?").bind(x.plan.id, x.period, x.r.org_id).run()
  } else if (x.d.mode === 'trial') {
    if (x.plan.unit_limit !== null && x.units > x.plan.unit_limit) return fail(c, 400, `Growth allows up to ${x.plan.unit_limit} units. This application has ${x.units}.`)
    const days = Number((await getSetting(c.env, 'trial_days')) || 14)
    await c.env.CONTROL.prepare("UPDATE orgs SET status = 'trial', plan_id = 'growth', approved_at = ?, approved_by = ?, trial_ends_at = ?, info_requested = NULL WHERE id = ?").bind(now(), a.id, addDays(Date.now(), days), x.r.org_id).run()
    message = `Good news: your RentRoll account for ${x.r.org_name} is approved. Your ${days}-day free trial of Growth has started.`
  } else {
    await c.env.CONTROL.prepare("UPDATE orgs SET status = 'active', plan_id = 'free', billing_period = 'monthly', approved_at = ?, approved_by = ?, info_requested = NULL WHERE id = ?").bind(now(), a.id, x.r.org_id).run()
    message = `Good news: your RentRoll account for ${x.r.org_name} is approved on the Free plan.`
  }
  await c.env.CONTROL.prepare("UPDATE applications SET status = 'approved', updated_at = ? WHERE id = ?").bind(now(), x.r.id).run()
  await audit(c.env, { actor: a.id, role: a.role, org: x.r.org_id, action: 'application.approved', detail: { ref: x.r.ref, mode: x.d.mode, plan: x.plan.id, units: x.units, period: x.period, amount: x.amount, list_amount: x.listAmount, override: x.d.override, before: 'pending_approval', after: x.d.mode === 'request_payment' ? 'awaiting_payment' : x.d.mode === 'trial' ? 'trial' : 'active' } })
  await seedWorkspace(c.env, x.r.org_id).catch(() => { /* the landlord can still add units by hand */ })
  await queueMessage(c.env, 'email', owner, 'application.approved', message)
  return c.json({ ok: true, status: x.d.mode === 'request_payment' ? 'awaiting_payment' : x.d.mode === 'trial' ? 'trial' : 'active', invoice: invoice && { number: (await c.env.CONTROL.prepare('SELECT number FROM invoices WHERE id = ?').bind(invoice.id).first<any>()).number, amount_due: invoice.amount_due }, whatsapp_text: message })
})
admin.post('/orgs/:id/confirm-phone', need('super_admin', 'support'), async (c) => {
  const o = await loadOrg(c); if (!o) return fail(c, 404, 'Not found')
  await c.env.CONTROL.prepare('UPDATE users SET phone_verified_at = ? WHERE id = ?').bind(now(), o.owner_id).run()
  const a: Admin = c.get('admin')
  await audit(c.env, { actor: a.id, role: a.role, org: o.id, action: 'user.phone_confirmed', detail: { phone: o.owner_phone } })
  return c.json({ ok: true })
})

// ---------- payments to confirm ----------
admin.get('/payments', need('super_admin', 'finance'), async (c) => {
  const status = c.req.query('status') ?? 'submitted'
  const rows = (await c.env.CONTROL.prepare(`SELECT p.id, p.mpesa_code, p.amount_claimed, p.payer_phone, p.paid_on, p.status, p.amount_confirmed, p.reject_reason, p.submitted_at, p.reviewed_at,
      i.number invoice_number, i.amount_due, i.paid_amount, i.created_at invoice_created, o.id org_id, o.name org_name, u.phone owner_phone
      FROM invoice_payments p JOIN invoices i ON i.id = p.invoice_id JOIN orgs o ON o.id = p.org_id
      LEFT JOIN memberships m ON m.org_id = o.id AND m.role = 'owner' LEFT JOIN users u ON u.id = m.user_id
      WHERE p.status = ? ORDER BY p.submitted_at`).bind(status).all<any>()).results
  const items = await Promise.all(rows.map(async (r) => {
    const warnings: string[] = []
    const balance = r.amount_due - r.paid_amount
    if (r.amount_claimed !== balance) warnings.push(r.amount_claimed < balance ? `Claims ${kes(r.amount_claimed)}, ${kes(balance - r.amount_claimed)} less than the ${kes(balance)} due` : `Claims ${kes(r.amount_claimed)}, ${kes(r.amount_claimed - balance)} more than the ${kes(balance)} due (the extra would be kept as credit)`)
    if (r.owner_phone && r.payer_phone !== r.owner_phone) warnings.push('Payer phone differs from the account owner phone')
    if (r.paid_on < r.invoice_created.slice(0, 10)) warnings.push('Paid before the invoice was issued')
    const earlier = await c.env.CONTROL.prepare("SELECT COUNT(*) n FROM invoice_payments WHERE mpesa_code = ? AND id != ?").bind(r.mpesa_code, r.id).first<any>()
    if (earlier.n) warnings.push('This code was submitted before (and rejected)')
    return { ...r, balance, warnings }
  }))
  return c.json({ items })
})
admin.post('/payments/:id/confirm', need('super_admin', 'finance'), async (c) => {
  const b = z.object({ amount: z.number().int().min(1).optional(), note: z.string().trim().max(300).optional() }).safeParse(await c.req.json().catch(() => ({})))
  if (!b.success) return fail(c, 400, 'Check the amount')
  const a: Admin = c.get('admin')
  const r = await applyConfirmedPayment(c.env, c.req.param('id') as string, a, b.data.amount, b.data.note)
  return 'error' in r ? fail(c, (r as any).status as number, r.error as string) : c.json(r)
})
admin.post('/payments/:id/reject', need('super_admin', 'finance'), async (c) => {
  const b = reasonSchema.safeParse(await c.req.json().catch(() => ({}))); if (!b.success) return fail(c, 400, b.error.issues[0].message)
  const p = await c.env.CONTROL.prepare('SELECT p.*, i.number FROM invoice_payments p JOIN invoices i ON i.id = p.invoice_id WHERE p.id = ?').bind(c.req.param('id')).first<any>()
  if (!p) return fail(c, 404, 'Not found')
  const a: Admin = c.get('admin')
  const r = await c.env.CONTROL.prepare("UPDATE invoice_payments SET status = 'rejected', reject_reason = ?, reviewed_by = ?, reviewed_at = ? WHERE id = ? AND status = 'submitted'").bind(b.data.reason, a.id, now(), p.id).run()
  if (!(r as any).meta?.changes) return fail(c, 409, 'This payment was already reviewed.')
  await audit(c.env, { actor: a.id, role: a.role, org: p.org_id, action: 'payment.rejected', detail: { invoice: p.number, code: p.mpesa_code, reason: b.data.reason } })
  const owner = await c.env.CONTROL.prepare("SELECT u.email FROM memberships m JOIN users u ON u.id = m.user_id WHERE m.org_id = ? AND m.role = 'owner'").bind(p.org_id).first<any>()
  if (owner) await queueMessage(c.env, 'email', owner.email, 'payment.rejected', `We could not confirm your payment (code ${p.mpesa_code}) for invoice ${p.number}. Reason: ${b.data.reason}. You can submit it again with the correct details.`)
  return c.json({ ok: true })
})
/** For a payment the landlord did not submit (they paid and told you by phone): the code and a note are required. */
admin.post('/invoices/:id/manual-payment', need('super_admin', 'finance'), async (c) => {
  const b = z.object({ code: z.string().trim().toUpperCase().regex(/^[A-Z0-9]{8,12}$/, 'Enter the M-Pesa code'), amount: z.number().int().min(1), note: z.string().trim().min(5, 'A note is required'), phone: z.string().optional(), paid_on: z.string().regex(/^\d{4}-\d{2}-\d{2}$/).optional() }).safeParse(await c.req.json().catch(() => ({})))
  if (!b.success) return fail(c, 400, b.error.issues[0].message)
  const inv = await c.env.CONTROL.prepare('SELECT * FROM invoices WHERE id = ?').bind(c.req.param('id')).first<any>()
  if (!inv) return fail(c, 404, 'Not found')
  if (!['unpaid', 'part_paid'].includes(inv.status)) return fail(c, 409, 'This invoice is not waiting for payment.')
  const id = crypto.randomUUID().replace(/-/g, '').slice(0, 24)
  try { await c.env.CONTROL.prepare('INSERT INTO invoice_payments (id, invoice_id, org_id, mpesa_code, amount_claimed, payer_phone, paid_on) VALUES (?,?,?,?,?,?,?)').bind(id, inv.id, inv.org_id, b.data.code, b.data.amount, b.data.phone ?? 'admin-entered', b.data.paid_on ?? now().slice(0, 10)).run() }
  catch { return fail(c, 409, 'That M-Pesa code has already been used.') }
  const r = await applyConfirmedPayment(c.env, id, c.get('admin'), b.data.amount, `Entered by admin: ${b.data.note}`)
  return 'error' in r ? fail(c, (r as any).status as number, r.error as string) : c.json(r)
})
admin.get('/invoices', need('super_admin', 'finance'), async (c) => {
  const st = c.req.query('status')
  const rows = (await c.env.CONTROL.prepare(`SELECT i.id, i.number, i.status, i.amount_due, i.paid_amount, i.due_date, i.kind, i.plan_id, i.units, i.period, o.name org_name FROM invoices i JOIN orgs o ON o.id = i.org_id${st ? ' WHERE i.status = ?' : ''} ORDER BY i.created_at DESC LIMIT 200`).bind(...(st ? [st] : [])).all()).results
  return c.json({ items: rows })
})
/** Re-sends an invoice's payment details. Email is queued; WhatsApp returns the text for you to send. Two per account per day. */
admin.post('/invoices/:id/send', need('super_admin', 'finance'), async (c) => {
  const channel = ((await c.req.json().catch(() => ({}))) as any).channel ?? 'email'
  if (!['email', 'whatsapp'].includes(channel)) return fail(c, 400, 'Choose email or whatsapp')
  const inv = await c.env.CONTROL.prepare("SELECT i.*, o.name org_name FROM invoices i JOIN orgs o ON o.id = i.org_id WHERE i.id = ?").bind(c.req.param('id')).first<any>()
  if (!inv) return fail(c, 404, 'Not found')
  if (!['unpaid', 'part_paid'].includes(inv.status)) return fail(c, 409, 'Nothing is owed on this invoice.')
  if (await limited(c.env, `sendinv:${inv.org_id}`, 2, 86400)) return fail(c, 429, 'Two requests per account per day. Try again tomorrow.')
  const text = paymentRequestText({ name: inv.org_name }, { number: inv.number, amount_due: inv.amount_due - inv.paid_amount, due_date: inv.due_date }, await getPaymentDetails(c.env))
  if (channel === 'email') {
    const o = await c.env.CONTROL.prepare("SELECT u.email FROM memberships m JOIN users u ON u.id = m.user_id WHERE m.org_id = ? AND m.role = 'owner'").bind(inv.org_id).first<any>()
    await queueMessage(c.env, 'email', o.email, 'invoice.sent', text)
  }
  const a: Admin = c.get('admin')
  await audit(c.env, { actor: a.id, role: a.role, org: inv.org_id, action: 'invoice.sent', detail: { invoice: inv.number, channel } })
  return c.json({ ok: true, text })
})

// ---------- settings (payment details need a super admin who re-enters their two-step code) ----------
async function recheckTotp(c: C & { env: Env; get(k: 'admin'): Admin }, code: unknown) {
  const a: Admin = c.get('admin')
  if (await limited(c.env, `recheck:${a.id}`, 5, 600)) return 'Too many attempts. Try again in a few minutes.'
  const u = await c.env.CONTROL.prepare('SELECT totp_secret FROM users WHERE id = ?').bind(a.id).first<any>()
  if (!u?.totp_secret || !(await totpValid(await unseal(u.totp_secret, key(c.env)), String(code ?? '')))) return 'Enter a current code from your authenticator app'
  return null
}
admin.get('/settings', need('super_admin', 'finance'), async (c) => {
  const g = async (k: string) => getSetting(c.env, k)
  return c.json({ payment_details: await getPaymentDetails(c.env), notify_email: await g('notify_email'), trial_days: Number(await g('trial_days')), invoice_due_days: Number(await g('invoice_due_days')), prices_include_vat: (await g('prices_include_vat')) === 'true', renewal_timings: JSON.parse(await g('renewal_timings')) })
})
admin.put('/settings/payment-details', need('super_admin'), async (c) => {
  const b = z.object({
    details: z.object({ mpesa_number: z.string().trim().max(20), till_or_paybill: z.string().trim().max(20), registered_name: z.string().trim().max(80), instructions: z.string().trim().max(500) }),
    totp: z.string(),
  }).safeParse(await c.req.json().catch(() => ({})))
  if (!b.success) return fail(c, 400, 'Check the details')
  if (!b.data.details.mpesa_number && !b.data.details.till_or_paybill) return fail(c, 400, 'Enter an M-Pesa number or a till/paybill')
  const bad = await recheckTotp(c, b.data.totp); if (bad) return fail(c, 400, bad)
  const before = await getPaymentDetails(c.env)
  await c.env.CONTROL.prepare("UPDATE settings SET value = ? WHERE key = 'payment_details'").bind(JSON.stringify(b.data.details)).run()
  const a: Admin = c.get('admin')
  await audit(c.env, { actor: a.id, role: a.role, action: 'settings.payment_details_changed', detail: { before, after: b.data.details } })
  const to = await getSetting(c.env, 'notify_email')
  const alert = `ALERT: the RentRoll payment details were changed by ${a.email}. New: ${b.data.details.mpesa_number} ${b.data.details.till_or_paybill} (${b.data.details.registered_name}). If this was not you, sign in and review the audit log now.`
  if (to) await queueMessage(c.env, 'email', to, 'settings.payment_details_changed', alert)
  else await c.env.CONTROL.prepare("INSERT INTO outbox (id, channel, recipient_masked, recipient, template, body, status, detail) VALUES (?, 'email', '(not set)', '', 'settings.payment_details_changed', ?, 'failed', 'No notification address is set')").bind(crypto.randomUUID().slice(0, 16), alert).run()
  return c.json({ ok: true })
})
admin.put('/settings/notify-email', need('super_admin'), async (c) => {
  const b = z.object({ email: z.string().email(), totp: z.string() }).safeParse(await c.req.json().catch(() => ({})))
  if (!b.success) return fail(c, 400, 'Enter a valid email address')
  const bad = await recheckTotp(c, b.data.totp); if (bad) return fail(c, 400, bad)
  const before = await getSetting(c.env, 'notify_email')
  await c.env.CONTROL.prepare("UPDATE settings SET value = ? WHERE key = 'notify_email'").bind(b.data.email.toLowerCase()).run()
  const a: Admin = c.get('admin')
  await audit(c.env, { actor: a.id, role: a.role, action: 'settings.notify_email_changed', detail: { before, after: b.data.email.toLowerCase() } })
  if (before) await queueMessage(c.env, 'email', before, 'settings.notify_email_changed', `The RentRoll notification address was changed to ${b.data.email} by ${a.email}.`)
  return c.json({ ok: true })
})
admin.put('/settings/general', need('super_admin'), async (c) => {
  const b = z.object({
    trial_days: z.number().int().min(1).max(90).optional(), invoice_due_days: z.number().int().min(1).max(60).optional(), prices_include_vat: z.boolean().optional(),
    renewal_timings: z.object({ invoice_days_before: z.number().int().min(0).max(60), reminders_before: z.array(z.number().int().min(0).max(60)).max(10), reminders_after: z.array(z.number().int().min(1).max(60)).max(10), read_only_after_days: z.number().int().min(1).max(60) }).optional(),
  }).safeParse(await c.req.json().catch(() => ({})))
  if (!b.success) return fail(c, 400, 'Check the values')
  const a: Admin = c.get('admin')
  for (const [k, v] of Object.entries(b.data)) {
    const before = await getSetting(c.env, k)
    await c.env.CONTROL.prepare('UPDATE settings SET value = ? WHERE key = ?').bind(typeof v === 'object' ? JSON.stringify(v) : String(v), k).run()
    await audit(c.env, { actor: a.id, role: a.role, action: 'settings.changed', detail: { key: k, before, after: v } })
  }
  return c.json({ ok: true })
})
admin.get('/plans', need(...ALL), async (c) => c.json({ items: (await c.env.CONTROL.prepare('SELECT * FROM plans ORDER BY sort').all()).results }))
admin.put('/plans/:id', need('super_admin'), async (c) => {
  const b = z.object({ monthly_price: z.number().int().min(0).nullable().optional(), yearly_price: z.number().int().min(0).nullable().optional(), per_unit_price: z.number().int().min(0).nullable().optional(), min_monthly: z.number().int().min(0).nullable().optional(), unit_limit: z.number().int().min(1).nullable().optional(), sms_included: z.number().int().min(0).optional(), active: z.boolean().optional(), reason: z.string().trim().min(5) }).safeParse(await c.req.json().catch(() => ({})))
  if (!b.success) return fail(c, 400, 'Check the values and give a reason')
  const before = await c.env.CONTROL.prepare('SELECT * FROM plans WHERE id = ?').bind(c.req.param('id')).first<any>()
  if (!before) return fail(c, 404, 'Not found')
  const { reason, ...fields } = b.data
  const cols = Object.keys(fields)
  if (!cols.length) return fail(c, 400, 'Nothing to change')
  // only the typed column names above reach the statement; values are bound. Existing invoices keep their price.
  await c.env.CONTROL.prepare(`UPDATE plans SET ${cols.map((k) => `${k} = ?`).join(', ')} WHERE id = ?`).bind(...cols.map((k) => ((fields as any)[k] === true ? 1 : (fields as any)[k] === false ? 0 : (fields as any)[k])), before.id).run()
  const a: Admin = c.get('admin')
  await audit(c.env, { actor: a.id, role: a.role, action: 'plan.changed', detail: { plan: before.id, reason, before: Object.fromEntries(cols.map((k) => [k, before[k]])), after: fields } })
  return c.json({ ok: true })
})

// ---------- support tools: properties, billing, logs and (with the landlord's permission) their workspace ----------
const unitsOf = async (env: Env, orgId: string) => {
  const r = await orgCall(env, orgId, '/__internal/overview'); return r.ok ? r.json : null
}
const activeGrant = (env: Env, orgId: string) => env.CONTROL.prepare('SELECT id, expires_at FROM support_grants WHERE org_id = ? AND revoked_at IS NULL AND expires_at > ? ORDER BY expires_at DESC LIMIT 1').bind(orgId, now()).first<any>()

statsRoutes(admin, need(...ALL), unitsOf)

/** Where an account stands on paying RentRoll, worked out from its invoices and subscription period. Whole KES. */
export interface Billing {
  state: 'paid' | 'due' | 'overdue' | 'suspended' | 'trial' | 'free' | 'pending' | 'closed'
  outstanding: number; due_date: string | null; invoice_number: string | null; invoice_kind: string | null
  last_paid_amount: number | null; last_paid_on: string | null
  next_payment_date: string | null; next_payment_amount: number | null; period: string | null; credit: number
}
function billingFor(o: any, open: any | undefined, last: any | undefined, units: number, plans: Map<string, Plan>, today: string): Billing {
  const outstanding = open ? Math.max(0, open.amount_due - open.paid_amount) : 0
  const base = { outstanding, due_date: open?.due_date ?? null, invoice_number: open?.number ?? null, invoice_kind: open?.kind ?? null,
    last_paid_amount: last?.amount ?? null, last_paid_on: last?.at ?? null, period: o.billing_period ?? null, credit: o.credit_balance ?? 0 }
  const plan = o.plan_id ? plans.get(o.plan_id) : undefined
  const renewal = plan && o.billing_period ? priceFor(plan, units, o.billing_period) : null
  const renewalAmount = renewal && 'amount' in renewal ? Math.max(0, renewal.amount - (o.credit_balance ?? 0)) : null
  const mk = (state: Billing['state'], next_payment_date: string | null, next_payment_amount: number | null): Billing => ({ ...base, state, next_payment_date, next_payment_amount })
  if (o.status === 'suspended') return mk('suspended', open?.due_date ?? null, outstanding || null)
  if (['rejected', 'closed'].includes(o.status)) return mk('closed', null, null)
  if (['pending_verification', 'pending_approval'].includes(o.status)) return mk('pending', null, null)
  if (open) return mk(open.due_date < today || ['past_due', 'read_only'].includes(o.status) ? 'overdue' : 'due', open.due_date, outstanding)
  if (['past_due', 'read_only'].includes(o.status)) return mk('overdue', o.period_end ?? null, renewalAmount)
  if (o.status === 'awaiting_payment') return mk('due', null, null)
  if (o.status === 'trial') return mk('trial', o.trial_ends_at ?? null, renewalAmount)
  if (plan?.kind === 'free') return mk('free', null, 0)
  return mk('paid', o.period_end ?? null, renewalAmount)
}

/** Every property across every landlord, with its owner and the account's payment standing. Counts and amounts only: no tenant names or phone numbers. */
admin.get('/properties', need(...ALL), async (c) => {
  const orgs = (await c.env.CONTROL.prepare(`SELECT ${orgRow}, o.plan_id, o.billing_period, o.period_end, o.credit_balance, pl.name plan_name ${ownerJoin} LEFT JOIN plans pl ON pl.id = o.plan_id ORDER BY o.created_at DESC LIMIT 300`).all()).results as any[]
  const apps = new Map(((await c.env.CONTROL.prepare('SELECT org_id, details, total_units FROM applications').all()).results as any[]).map((a) => [a.org_id, a]))
  const plans = new Map((await loadPlans(c.env)).map((p) => [p.id, p]))
  // the oldest unpaid invoice per account, and the latest confirmed payment
  const open = new Map<string, any>()
  for (const i of (await c.env.CONTROL.prepare("SELECT org_id, number, kind, amount_due, paid_amount, due_date FROM invoices WHERE status IN ('unpaid','part_paid') ORDER BY due_date DESC").all()).results as any[]) open.set(i.org_id, i)
  const last = new Map<string, any>()
  for (const p of (await c.env.CONTROL.prepare("SELECT org_id, amount_confirmed amount, COALESCE(reviewed_at, submitted_at) at FROM invoice_payments WHERE status = 'confirmed' ORDER BY COALESCE(reviewed_at, submitted_at) ASC").all()).results as any[]) last.set(p.org_id, p)
  const today = new Date().toISOString().slice(0, 10)
  const items: any[] = []
  await Promise.all(orgs.map(async (o) => {
    const ov = !['pending_verification', 'pending_approval', 'rejected'].includes(o.status) ? await unitsOf(c.env, o.id).catch(() => null) : null
    const app = apps.get(o.id)
    const orgUnits = ov?.buildings?.length ? ov.buildings.reduce((n: number, b: any) => n + b.units, 0) : (app?.total_units ?? o.approx_units ?? 0)
    const billing = billingFor(o, open.get(o.id), last.get(o.id), orgUnits, plans, today)
    const base = { org_id: o.id, org_name: o.name, org_status: o.status, plan: o.plan_name ?? null, county: o.county, org_created_at: o.created_at, owner_name: o.owner_name, owner_email: o.owner_email, owner_phone: o.owner_phone, org_units: orgUnits, billing }
    if (ov?.buildings?.length) {
      for (const b of ov.buildings) items.push({ ...base, key: `${o.id}:${b.id}`, source: 'workspace', name: b.name, location: b.location, address: b.address, currency: b.currency, floors: b.floors, units: b.units, occupied: b.occupied, types: b.types })
      return
    }
    let props: any[] = []
    try { props = JSON.parse(app?.details ?? '{}').properties ?? [] } catch { /* ignore */ }
    props.forEach((p, i) => {
      const types = Object.entries(p.units ?? {}).filter(([, n]) => Number(n) > 0).map(([type, count]) => ({ type, count: Number(count) }))
      items.push({ ...base, key: `${o.id}:app${i}`, source: 'application', name: p.name, location: p.area ?? null, address: null, currency: 'KES', floors: null, units: types.reduce((n, t) => n + t.count, 0), occupied: null, types })
    })
  }))
  items.sort((a, b) => String(b.org_created_at).localeCompare(String(a.org_created_at)) || String(a.name).localeCompare(String(b.name)))
  return c.json({ items })
})

admin.get('/orgs/:id/overview', need(...ALL), async (c) => {
  const o = await loadOrg(c); if (!o) return fail(c, 404, 'Not found')
  const ov = await unitsOf(c.env, o.id)
  const invoices = (await c.env.CONTROL.prepare('SELECT i.id, i.number, i.plan_id, i.units, i.period, i.amount_due, i.paid_amount, i.status, i.due_date, i.kind, i.created_at FROM invoices i WHERE i.org_id = ? ORDER BY i.created_at DESC LIMIT 20').bind(o.id).all()).results
  const org = await c.env.CONTROL.prepare('SELECT plan_id, billing_period, period_end, credit_balance FROM orgs WHERE id = ?').bind(o.id).first<any>()
  const grant = await activeGrant(c.env, o.id)
  const a: Admin = c.get('admin')
  return c.json({ org: o, billing: org, invoices, properties: ov?.buildings ?? [], totals: ov ? { tenants: ov.tenants, bills: ov.bills, payments: ov.payments, last_activity: ov.last_activity } : null, support_access: grant ? { active: true, expires_at: grant.expires_at } : { active: false }, support_request: await c.env.CONTROL.prepare("SELECT reason, created_at FROM support_requests WHERE org_id = ? AND status = 'pending' ORDER BY created_at DESC LIMIT 1").bind(o.id).first(), can: { bill: ['super_admin', 'finance'].includes(a.role), workspace: ['super_admin', 'support'].includes(a.role) } })
})

admin.get('/orgs/:id/logs', need(...ALL), async (c) => {
  const id = c.req.param('id')
  const audit_ = (await c.env.CONTROL.prepare('SELECT id, at, actor_role, action, detail FROM audit_log WHERE org_id = ? ORDER BY id DESC LIMIT 100').bind(id).all()).results
  // message log: what was queued and whether it was sent. Recipients stay masked and bodies are not shown.
  const owner = await c.env.CONTROL.prepare("SELECT u.email FROM memberships m JOIN users u ON u.id = m.user_id WHERE m.org_id = ? AND m.role = 'owner'").bind(id).first<any>()
  const messages = owner ? (await c.env.CONTROL.prepare('SELECT created_at, channel, recipient_masked, template, status FROM outbox WHERE recipient = ? ORDER BY created_at DESC LIMIT 30').bind(owner.email).all()).results : []
  const mpesa = (await c.env.CONTROL.prepare("SELECT created_at, amount, status, result_desc, initiated_by FROM mpesa_requests WHERE org_id = ? ORDER BY created_at DESC LIMIT 30").bind(id).all()).results
  const review = (await c.env.CONTROL.prepare('SELECT created_at, reason, amount, resolved_at FROM mpesa_unmatched WHERE org_id = ? ORDER BY id DESC LIMIT 30').bind(id).all()).results
  const application = await c.env.CONTROL.prepare('SELECT ref, status, submitted_at, info_requested, applicant_reply FROM applications WHERE org_id = ?').bind(id).first()
  const submissions = (await c.env.CONTROL.prepare('SELECT p.submitted_at, p.mpesa_code, p.amount_claimed, p.status, p.reject_reason, i.number FROM invoice_payments p JOIN invoices i ON i.id = p.invoice_id WHERE p.org_id = ? ORDER BY p.submitted_at DESC LIMIT 30').bind(id).all()).results
  return c.json({ audit: audit_, messages, mpesa, review, application, submissions })
})

admin.post('/orgs/:id/invoice', need('super_admin', 'finance'), async (c) => {
  const b = z.object({ plan: z.string(), units: z.number().int().min(0).max(100000).optional(), period: z.enum(['monthly', 'yearly']), override: z.object({ amount: z.number().int().min(0), reason: z.string().trim().min(5).max(300) }).optional(), send: z.boolean().default(true) }).safeParse(await c.req.json().catch(() => ({})))
  if (!b.success) return fail(c, 400, b.error.issues[0].message)
  const o = await loadOrg(c); if (!o) return fail(c, 404, 'Not found')
  if (['rejected', 'closed', 'pending_verification'].includes(o.status)) return fail(c, 409, `This account is ${o.status.replace('_', ' ')}.`)
  const det = await getPaymentDetails(c.env)
  if (!det.mpesa_number && !det.till_or_paybill) return fail(c, 409, 'Set the payment details under Settings first.')
  const units = b.data.units ?? (await unitsOf(c.env, o.id))?.buildings?.reduce((n: number, x: any) => n + x.units, 0) ?? 0
  const a: Admin = c.get('admin')
  const inv: any = await createInvoice(c.env, { orgId: o.id, planId: b.data.plan, units, period: b.data.period, kind: 'upgrade', by: a.id, override: b.data.override })
  if (inv.error) return fail(c, 400, inv.error)
  const row = await c.env.CONTROL.prepare('SELECT number, amount_due, due_date FROM invoices WHERE id = ?').bind(inv.id).first<any>()
  const text = paymentRequestText({ name: o.name }, row, det)
  if (b.data.send && o.owner_email && row.amount_due > 0) await queueMessage(c.env, 'email', o.owner_email, 'invoice.sent', text)
  await audit(c.env, { actor: a.id, role: a.role, org: o.id, action: 'invoice.created', detail: { invoice: row.number, plan: b.data.plan, units, period: b.data.period, amount: row.amount_due, override: b.data.override } })
  return c.json({ ok: true, invoice: row, whatsapp_text: text })
})

admin.post('/orgs/:id/request-access', need('super_admin', 'support'), async (c) => {
  const b = z.object({ reason: z.string().trim().min(5).max(300) }).safeParse(await c.req.json().catch(() => ({})))
  if (!b.success) return fail(c, 400, 'Say what you need to help with (a few words)')
  const o = await loadOrg(c); if (!o) return fail(c, 404, 'Not found')
  const a: Admin = c.get('admin')
  await c.env.CONTROL.batch([
    c.env.CONTROL.prepare("UPDATE support_requests SET status = 'replaced', decided_at = ? WHERE org_id = ? AND status = 'pending'").bind(now(), o.id),
    c.env.CONTROL.prepare('INSERT INTO support_requests (id, org_id, admin_user_id, reason) VALUES (?,?,?,?)').bind(randomHex(12), o.id, a.id, b.data.reason),
  ])
  await audit(c.env, { actor: a.id, role: a.role, org: o.id, action: 'support.access_requested', detail: { reason: b.data.reason } })
  if (o.owner_email) await queueMessage(c.env, 'email', o.owner_email, 'support.access_requested', `RentRoll support would like to open your workspace to help you: "${b.data.reason}". If you agree, open RentRoll: you will see the request at the top of the page. Choose how long to allow it. You can switch it off at any time. We cannot see your tenants or properties without your permission.`)
  return c.json({ ok: true })
})

/** Opens the landlord's workspace as support. Needs the landlord's active grant; lasts 2 hours; every change is audited. */
admin.post('/orgs/:id/support-session', need('super_admin', 'support'), async (c) => {
  const o = await loadOrg(c); if (!o) return fail(c, 404, 'Not found')
  if (!(await activeGrant(c.env, o.id))) return fail(c, 403, 'The landlord has not given support access. Ask them to switch it on, or send a request.')
  const a: Admin = c.get('admin')
  const token = randomHex(32)
  await c.env.CONTROL.prepare('INSERT INTO sessions (id, user_id, kind, expires_at, support_admin_id) VALUES (?,?,?,?,?)').bind(await sha256(token), o.owner_id, 'landlord', new Date(Date.now() + 2 * 3600_000).toISOString(), a.id).run()
  await audit(c.env, { actor: a.id, role: a.role, org: o.id, action: 'support.session_opened', detail: { hours: 2 } })
  return c.json({ token })
})
