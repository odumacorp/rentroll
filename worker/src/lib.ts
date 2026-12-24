import { maskEmail, maskPhone, otp, randomHex, sha256 } from './crypto'
import type { Env } from './env'

/** The small part of a Hono context the helpers use, so they work for both the landlord and admin routers. */
export interface C { env: Env; req: { header(name: string): string | undefined; url: string }; json(body: any, status?: any): any }
export const SESSION_DAYS = 14
export const now = () => new Date().toISOString()
export const plusMinutes = (m: number) => new Date(Date.now() + m * 60_000).toISOString()
export const fail = (c: C, status: number, error: string, code?: string) => c.json({ error, ...(code ? { code } : {}) }, status as any)

// ---------- helpers ----------
export async function audit(env: Env, a: { actor?: string | null; role?: string | null; org?: string | null; action: string; detail?: unknown }) {
  await env.CONTROL.prepare('INSERT INTO audit_log (actor_user_id, actor_role, org_id, action, detail) VALUES (?,?,?,?,?)')
    .bind(a.actor ?? null, a.role ?? null, a.org ?? null, a.action, a.detail ? JSON.stringify(a.detail) : null).run()
}

/** Fixed-window limiter in D1. Returns true when the caller is over the limit. */
export async function limited(env: Env, key: string, max: number, windowSec: number): Promise<boolean> {
  const nowSec = Math.floor(Date.now() / 1000)
  const w = Math.floor(nowSec / windowSec) * windowSec // the window's start in epoch seconds, so every limiter's rows share one scale
  const r = await env.CONTROL.prepare('INSERT INTO rate_limits (key, window_start, count) VALUES (?,?,1) ON CONFLICT(key, window_start) DO UPDATE SET count = count + 1 RETURNING count').bind(key, w).first<{ count: number }>()
  if (Math.random() < 0.02) await env.CONTROL.prepare('DELETE FROM rate_limits WHERE window_start < ?').bind(nowSec - 2 * 86400).run() // only rows older than two days
  return (r?.count ?? 1) > max
}
export const clientIp = (c: C) => c.req.header('cf-connecting-ip') ?? 'local'

export async function turnstileOk(c: C, token?: string): Promise<boolean> {
  const secret = c.env.TURNSTILE_SECRET
  if (!secret) return c.env.ENVIRONMENT === 'development' // never skipped outside local development
  if (!token) return false
  const r = await fetch('https://challenges.cloudflare.com/turnstile/v0/siteverify', { method: 'POST', body: new URLSearchParams({ secret, response: token, remoteip: clientIp(c) }) })
  return !!((await r.json().catch(() => ({}))) as any).success
}

const SUBJECTS: Record<string, string> = {
  verify_email: 'Your RentRoll verification code', login_email: 'Your RentRoll sign-in code', 'application.received': 'We received your RentRoll application',
  'application.approved': 'Your RentRoll application', 'application.reply': 'Reply to a RentRoll application', 'application.new': 'New RentRoll application',
  'invoice.sent': 'Your RentRoll invoice', 'invoice.renewal': 'Your RentRoll renewal', 'invoice.reminder': 'Reminder: RentRoll payment due',
  'payment.confirmed': 'RentRoll payment received', 'payment.rejected': 'We could not confirm your RentRoll payment', 'payment.submitted': 'A landlord says they paid',
  'org.info_requested': 'RentRoll needs a little more information', 'trial.ended': 'Your RentRoll free trial has ended', 'support.access_requested': 'RentRoll support would like access',
}
/** Queue a message. Email is sent straight away when the Cloudflare Email binding and EMAIL_FROM are configured; otherwise (and always for SMS, which has no provider yet)
 *  the row stays `not_sent`. The row records the real outcome and only an error code, never the message text. */
export async function queueMessage(env: Env, channel: 'sms' | 'email', to: string, template: string, body: string) {
  const id = randomHex(8)
  await env.CONTROL.prepare('INSERT INTO outbox (id, channel, recipient_masked, recipient, template, body) VALUES (?,?,?,?,?,?)')
    .bind(id, channel, channel === 'sms' ? maskPhone(to) : maskEmail(to), to, template, body).run()
  if (channel !== 'email' || !env.EMAIL || !env.EMAIL_FROM) return
  try {
    const r = await env.EMAIL.send({ from: { email: env.EMAIL_FROM, name: 'RentRoll' }, to, subject: SUBJECTS[template] ?? 'RentRoll notification', text: body })
    await env.CONTROL.prepare("UPDATE outbox SET status = 'sent', detail = ? WHERE id = ?").bind(`messageId ${String(r?.messageId ?? '').slice(0, 80)}`, id).run()
  } catch (e: any) {
    await env.CONTROL.prepare("UPDATE outbox SET status = 'failed', detail = ? WHERE id = ?").bind(String(e?.code ?? e?.name ?? 'send_failed').slice(0, 60), id).run()
  }
}
export async function issueCode(env: Env, userId: string, purpose: 'verify_email' | 'verify_phone', target: string) {
  const code = otp()
  await env.CONTROL.prepare('UPDATE otp_codes SET used_at = ? WHERE user_id = ? AND purpose = ? AND used_at IS NULL').bind(now(), userId, purpose).run()
  await env.CONTROL.prepare('INSERT INTO otp_codes (id, user_id, purpose, target, code_hash, expires_at) VALUES (?,?,?,?,?,?)')
    .bind(randomHex(8), userId, purpose, target, await sha256(`${userId}:${purpose}:${code}`), plusMinutes(15)).run()
  await queueMessage(env, purpose === 'verify_phone' ? 'sms' : 'email', target, purpose, `Your RentRoll verification code is ${code}. It expires in 15 minutes.`)
  return code
}


export async function newSession(c: C, userId: string) {
  const token = randomHex(32)
  await c.env.CONTROL.prepare('INSERT INTO sessions (id, user_id, expires_at, ip_masked, user_agent) VALUES (?,?,?,?,?)')
    .bind(await sha256(token), userId, new Date(Date.now() + SESSION_DAYS * 864e5).toISOString(), clientIp(c).replace(/(\d+)\.(\d+)\.\d+\.\d+/, '$1.$2.x.x'), (c.req.header('user-agent') ?? '').slice(0, 200)).run()
  return token
}

export interface Sess { sid: string; user: any; org: any | null; role: string | null; support?: string | null }
export async function session(c: C): Promise<Sess | null> {
  const h = c.req.header('authorization')
  if (!h?.startsWith('Bearer ')) return null
  const sid = await sha256(h.slice(7))
  const s = await c.env.CONTROL.prepare(`SELECT s.id sid, s.expires_at, s.revoked_at, s.kind, s.support_admin_id, u.id uid, u.email, u.name, u.phone, u.email_verified_at, u.phone_verified_at FROM sessions s JOIN users u ON u.id = s.user_id WHERE s.id = ?`).bind(sid).first<any>()
  if (!s || s.revoked_at || s.expires_at < now() || s.kind !== 'landlord') return null
  const m = await c.env.CONTROL.prepare(`SELECT o.*, m.role FROM memberships m JOIN orgs o ON o.id = m.org_id WHERE m.user_id = ? ORDER BY o.created_at LIMIT 1`).bind(s.uid).first<any>()
  // a support session only works while the landlord's grant is active
  if (s.support_admin_id) {
    const g = m && await c.env.CONTROL.prepare('SELECT 1 FROM support_grants WHERE org_id = ? AND revoked_at IS NULL AND expires_at > ?').bind(m.id, now()).first()
    if (!g) return null
  }
  return { sid, support: s.support_admin_id ?? null, user: { id: s.uid, email: s.email, name: s.name, phone: s.phone, email_verified: !!s.email_verified_at, phone_verified: !!s.phone_verified_at }, org: m ?? null, role: m?.role ?? null }
}
export const publicOrg = (o: any) => o && ({ id: o.id, name: o.name, slug: o.slug, status: o.status, status_reason: o.status_reason, brand_color: o.brand_color, property_type: o.property_type, language: o.language, modules: JSON.parse(o.modules), trial_ends_at: o.trial_ends_at, plan_id: o.plan_id, billing_period: o.billing_period, period_end: o.period_end, credit_balance: o.credit_balance })


// ---------- the landlord status and role gate, shared by the data catch-all and the Worker-level M-Pesa routes ----------
const COMMS = [/^\/notify\//, /^\/bills\/\d+\/send$/, /^\/mpesa\//]
const CARETAKER_WRITE = [/^\/units\/\d+\/draft$/] // meter readings and maintenance only
/** Returns a refusal, or null when the request may go ahead. `path` has no /api prefix. */
export function landlordGate(s: Sess, path: string, method: string): { status: number; error: string; code?: string } | null {
  const write = !['GET', 'HEAD', 'OPTIONS'].includes(method)
  const st = s.org.status as string
  if (st === 'pending_verification') return { status: 403, error: 'Verify your email to continue', code: 'pending_verification' }
  if (st === 'suspended') return { status: 403, error: `This account is suspended${s.org.status_reason ? `: ${s.org.status_reason}` : ''}. Contact support.`, code: 'suspended' }
  if (st === 'rejected' || st === 'closed') return { status: 403, error: `This account is ${st}.`, code: st }
  if (st === 'read_only' && write) return { status: 403, error: 'Your account is read-only until the subscription is paid.', code: 'read_only' }
  if ((st === 'pending_approval' || st === 'awaiting_payment') && write && COMMS.some((r) => r.test(path)))
    return st === 'awaiting_payment' ? { status: 403, error: 'Messaging and collections unlock once your payment is confirmed.', code: 'awaiting_payment' } : { status: 403, error: 'You can message tenants and collect payments once your account is approved.', code: 'pending_approval' }
  if (s.support && write && /^\/(mpesa\/credentials|support-access)/.test(path)) return { status: 403, error: 'Support cannot change this. Ask the account owner.' }
  if (s.role === 'accountant' && write && !/^\/(payments|expenses)/.test(path)) return { status: 403, error: 'Your role cannot change this' }
  if (s.role === 'caretaker' && write && !CARETAKER_WRITE.some((r) => r.test(path))) return { status: 403, error: 'Your role cannot change this' }
  return null
}

export const encKey = (env: Env) => {
  if (env.ENCRYPTION_KEY) return env.ENCRYPTION_KEY
  if (env.ENVIRONMENT === 'development') return 'dev-only-encryption-key'
  throw new Error('ENCRYPTION_KEY is not set') // never fall back outside local development
}
/** Talks to ONE organisation's database from the Worker. Only the Worker can set x-rr-internal. */
export async function orgCall(env: Env, orgId: string, path: string, body?: unknown): Promise<{ ok: boolean; status: number; json: any }> {
  const r = await env.ORG.get(env.ORG.idFromName(orgId)).fetch(new Request(`http://org${path}`, { method: body === undefined ? 'GET' : 'POST', headers: { 'x-rr-internal': '1', 'content-type': 'application/json' }, body: body === undefined ? undefined : JSON.stringify(body) }))
  return { ok: r.ok, status: r.status, json: await r.json().catch(() => ({})) }
}
