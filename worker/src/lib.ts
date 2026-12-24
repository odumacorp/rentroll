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
  const w = Math.floor(Date.now() / 1000 / windowSec)
  const r = await env.CONTROL.prepare('INSERT INTO rate_limits (key, window_start, count) VALUES (?,?,1) ON CONFLICT(key, window_start) DO UPDATE SET count = count + 1 RETURNING count').bind(key, w).first<{ count: number }>()
  if (Math.random() < 0.02) await env.CONTROL.prepare('DELETE FROM rate_limits WHERE window_start < ?').bind(w - 2).run()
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

/** Queue a message. Nothing is sent until a provider is configured (Phase 6); the row says so honestly. */
export async function queueMessage(env: Env, channel: 'sms' | 'email', to: string, template: string, body: string) {
  await env.CONTROL.prepare('INSERT INTO outbox (id, channel, recipient_masked, recipient, template, body) VALUES (?,?,?,?,?,?)')
    .bind(randomHex(8), channel, channel === 'sms' ? maskPhone(to) : maskEmail(to), to, template, body).run()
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

export interface Sess { sid: string; user: any; org: any | null; role: string | null }
export async function session(c: C): Promise<Sess | null> {
  const h = c.req.header('authorization')
  if (!h?.startsWith('Bearer ')) return null
  const sid = await sha256(h.slice(7))
  const s = await c.env.CONTROL.prepare(`SELECT s.id sid, s.expires_at, s.revoked_at, s.kind, u.id uid, u.email, u.name, u.phone, u.email_verified_at, u.phone_verified_at FROM sessions s JOIN users u ON u.id = s.user_id WHERE s.id = ?`).bind(sid).first<any>()
  if (!s || s.revoked_at || s.expires_at < now() || s.kind !== 'landlord') return null
  const m = await c.env.CONTROL.prepare(`SELECT o.*, m.role FROM memberships m JOIN orgs o ON o.id = m.org_id WHERE m.user_id = ? ORDER BY o.created_at LIMIT 1`).bind(s.uid).first<any>()
  return { sid, user: { id: s.uid, email: s.email, name: s.name, phone: s.phone, email_verified: !!s.email_verified_at, phone_verified: !!s.phone_verified_at }, org: m ?? null, role: m?.role ?? null }
}
export const publicOrg = (o: any) => o && ({ id: o.id, name: o.name, slug: o.slug, status: o.status, status_reason: o.status_reason, brand_color: o.brand_color, property_type: o.property_type, language: o.language, modules: JSON.parse(o.modules), trial_ends_at: o.trial_ends_at, plan_id: o.plan_id, billing_period: o.billing_period, period_end: o.period_end, credit_balance: o.credit_balance })

