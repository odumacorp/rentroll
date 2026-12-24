import crypto from 'node:crypto'
import { Router } from 'express'
import { z } from 'zod'
import { db } from '../db.js'
import { isAdminEmail, requireAdmin } from '../auth.js'
import { HttpError, wrap } from '../http.js'

// ---------- public: event collection ----------

export const trackRouter = Router()
const id = z.string().regex(/^[A-Za-z0-9_-]{6,40}$/)
const short = (n: number) => z.string().max(n).nullish()
const eventSchema = z.object({
  type: z.enum(['pageview', 'click', 'action', 'error', 'api_error', 'perf']),
  name: short(200), path: short(200), props: z.record(z.string(), z.any()).nullish(),
})
const batchSchema = z.object({
  visitor: id, session: id, source: short(60), campaign: short(40),
  device: z.enum(['desktop', 'mobile', 'tablet']).catch('desktop'), browser: short(30),
  events: z.array(eventSchema).min(1).max(50),
})

const hits = new Map<string, { n: number; reset: number }>()
const limited = (ip: string) => {
  const now = Date.now(), h = hits.get(ip)
  if (!h || h.reset < now) { hits.set(ip, { n: 1, reset: now + 60_000 }); return false }
  return ++h.n > 120
}

trackRouter.post('/track', wrap((req, res) => {
  if (limited(String(req.ip))) throw new HttpError(429, 'Slow down')
  const b = batchSchema.parse(req.body)
  const ins = db.prepare('INSERT INTO events (visitor, session, type, name, path, campaign, source, device, browser, props) VALUES (?,?,?,?,?,?,?,?,?,?)')
  for (const e of b.events) {
    const props = e.props ? JSON.stringify(e.props).slice(0, 2000) : null
    ins.run(b.visitor, b.session, e.type, e.name ?? null, e.path ?? null, b.campaign ?? null, (b.source ?? 'direct').toLowerCase(), b.device, b.browser ?? null, props)
  }
  if (Math.random() < 0.01) db.prepare("DELETE FROM events WHERE ts < datetime('now', '-180 days')").run()
  res.json({ ok: true })
}))

// ---------- admin ----------

export const adminRouter = Router()
const A = [requireAdmin]
const fmt = (d: Date) => d.toISOString().slice(0, 19).replace('T', ' ')
const n = (v: any) => Number(v ?? 0)
const BUSINESS = ['bills_generated', 'payment_recorded', 'notification_sent', 'tenant_added', 'property_created', 'design_saved', 'photo_uploaded']
const APP_VIEWS = ['home', 'bills', 'tenants', 'properties', 'settings']
const inList = (xs: string[]) => xs.map((x) => `'${x}'`).join(',')

const daysParam = (v: unknown) => { const d = Number(v); return [1, 7, 30, 90].includes(d) ? d : 7 }

function totals(from: string, to: string) {
  const r = db.prepare(`SELECT COUNT(DISTINCT visitor) visitors, COUNT(DISTINCT session) sessions,
      SUM(CASE WHEN type='pageview' THEN 1 ELSE 0 END) pageviews, SUM(CASE WHEN type='click' THEN 1 ELSE 0 END) clicks,
      SUM(CASE WHEN type IN ('error','api_error') THEN 1 ELSE 0 END) errors,
      SUM(CASE WHEN type='action' AND name='signup_success' THEN 1 ELSE 0 END) signups,
      SUM(CASE WHEN type='action' AND name='demo_start' THEN 1 ELSE 0 END) demos,
      SUM(CASE WHEN type='action' AND name IN (${inList(BUSINESS)}) THEN 1 ELSE 0 END) actions
    FROM events WHERE ts >= ? AND ts < ?`).get(from, to) as any
  return Object.fromEntries(Object.keys(r).map((k) => [k, n(r[k])]))
}

adminRouter.get('/admin/overview', ...A, wrap((req, res) => {
  const days = daysParam(req.query.days)
  const now = new Date(), from = fmt(new Date(now.getTime() - days * 864e5)), prevFrom = fmt(new Date(now.getTime() - 2 * days * 864e5)), to = fmt(new Date(now.getTime() + 1000))
  const cur = totals(from, to), prev = totals(prevFrom, from)

  // daily series in Kenyan time (UTC+3)
  const rows = db.prepare(`SELECT date(ts, '+3 hours') d, COUNT(DISTINCT visitor) visitors,
      SUM(CASE WHEN type='pageview' THEN 1 ELSE 0 END) pageviews, SUM(CASE WHEN type='click' THEN 1 ELSE 0 END) clicks,
      SUM(CASE WHEN type IN ('error','api_error') THEN 1 ELSE 0 END) errors
    FROM events WHERE ts >= ? GROUP BY d`).all(from) as any[]
  const byDay = new Map(rows.map((r) => [r.d, r]))
  const series = Array.from({ length: Math.max(days, 7) }, (_, i) => {
    const d = new Date(now.getTime() + 3 * 3600e3 - (Math.max(days, 7) - 1 - i) * 864e5).toISOString().slice(0, 10)
    const r = byDay.get(d)
    return { day: d, visitors: n(r?.visitors), pageviews: n(r?.pageviews), clicks: n(r?.clicks), errors: n(r?.errors) }
  })

  const dist = (cond: string) => n((db.prepare(`SELECT COUNT(DISTINCT visitor) c FROM events WHERE ts >= ? AND (${cond})`).get(from) as any).c)
  const explored = n((db.prepare(`SELECT COUNT(*) c FROM (SELECT visitor FROM events WHERE ts >= ? AND type='pageview' AND name IN (${inList(APP_VIEWS)}) GROUP BY visitor HAVING COUNT(DISTINCT name) >= 3)`).get(from) as any).c)
  const funnel = [
    { label: 'Visited the site', n: dist(`type='pageview' AND name='landing'`) },
    { label: 'Opened sign-up, sign-in or demo', n: dist(`type='action' AND name IN ('signup_open','login_open','demo_start')`) },
    { label: 'Signed in or started the demo', n: dist(`type='action' AND name IN ('signup_success','login_success','demo_start')`) },
    { label: 'Explored 3+ screens', n: explored },
    { label: 'Billed, recorded a payment or messaged', n: dist(`type='action' AND name IN (${inList(BUSINESS)})`) },
  ]

  const group = (sql: string) => (db.prepare(sql).all(from) as any[]).map((r) => Object.fromEntries(Object.entries(r).map(([k, v]) => [k, typeof v === 'number' ? v : v])))
  const live = n((db.prepare("SELECT COUNT(DISTINCT visitor) c FROM events WHERE ts >= datetime('now', '-5 minutes')").get() as any).c)
  const usage = db.prepare(`SELECT (SELECT COUNT(*) FROM landlords) landlords, (SELECT COUNT(*) FROM landlords WHERE created_at >= ?) new_landlords,
      (SELECT COUNT(*) FROM buildings) buildings, (SELECT COUNT(*) FROM units WHERE removed_at IS NULL) units, (SELECT COUNT(*) FROM leases WHERE active = 1) tenants,
      (SELECT COUNT(*) FROM bills) bills, (SELECT COUNT(*) FROM payments) payments, (SELECT COUNT(*) FROM messages) messages`).get(from)

  res.json({
    days, live, cur, prev, series, funnel, usage,
    pages: group(`SELECT name, COUNT(*) views, COUNT(DISTINCT visitor) visitors FROM events WHERE ts >= ? AND type='pageview' GROUP BY name ORDER BY views DESC LIMIT 8`),
    clicks: group(`SELECT name, COUNT(*) n, COUNT(DISTINCT visitor) visitors FROM events WHERE ts >= ? AND type='click' AND name IS NOT NULL GROUP BY name ORDER BY n DESC LIMIT 10`),
    actions: group(`SELECT name, COUNT(*) n FROM events WHERE ts >= ? AND type='action' GROUP BY name ORDER BY n DESC LIMIT 10`),
    sources: group(`SELECT COALESCE(source,'direct') AS name, COUNT(DISTINCT visitor) visitors, COUNT(DISTINCT CASE WHEN type='action' AND events.name='signup_success' THEN visitor END) signups FROM events WHERE ts >= ? GROUP BY COALESCE(source,'direct') ORDER BY visitors DESC LIMIT 8`),
    devices: group(`SELECT device name, COUNT(DISTINCT visitor) n FROM events WHERE ts >= ? GROUP BY device ORDER BY n DESC`),
    browsers: group(`SELECT COALESCE(browser,'other') AS name, COUNT(DISTINCT visitor) n FROM events WHERE ts >= ? GROUP BY COALESCE(browser,'other') ORDER BY n DESC LIMIT 6`),
  })
}))

// Landlords and their properties, as counts. Tenant names, phones and amounts per person are not shown.
adminRouter.get('/admin/landlords', ...A, wrap((req, res) => {
  const q = `%${String(req.query.q ?? '').trim().toLowerCase()}%`
  const rows = db.prepare(`SELECT l.id, l.name, l.email, l.phone, l.created_at,
      (SELECT COUNT(*) FROM buildings b WHERE b.landlord_id = l.id) properties,
      (SELECT COUNT(*) FROM units u JOIN buildings b ON b.id = u.building_id WHERE b.landlord_id = l.id AND u.removed_at IS NULL) units,
      (SELECT COUNT(*) FROM leases le JOIN units u ON u.id = le.unit_id JOIN buildings b ON b.id = u.building_id WHERE b.landlord_id = l.id AND le.active = 1) occupied,
      (SELECT COUNT(*) FROM tenants t WHERE t.landlord_id = l.id) tenants,
      (SELECT MAX(p.created_at) FROM payments p JOIN units u ON u.id = p.unit_id JOIN buildings b ON b.id = u.building_id WHERE b.landlord_id = l.id) last_payment
    FROM landlords l WHERE (lower(l.name) LIKE ? OR lower(l.email) LIKE ? OR lower(COALESCE(l.phone,'')) LIKE ?) ORDER BY l.created_at DESC LIMIT 300`).all(q, q, q) as any[]
  res.json({ items: rows.filter((r) => !isAdminEmail(r.email)) })
}))
adminRouter.get('/admin/landlords/:id', ...A, wrap((req, res) => {
  const l = db.prepare('SELECT id, name, email, phone, created_at FROM landlords WHERE id = ?').get(Number(req.params.id)) as any
  if (!l || isAdminEmail(l.email)) return res.status(404).json({ error: 'Not found' })
  const properties = db.prepare(`SELECT b.id, b.name, b.location,
      (SELECT COUNT(*) FROM units u WHERE u.building_id = b.id AND u.removed_at IS NULL) units,
      (SELECT COUNT(*) FROM units u JOIN leases le ON le.unit_id = u.id AND le.active = 1 WHERE u.building_id = b.id AND u.removed_at IS NULL) occupied,
      (SELECT COUNT(*) FROM bills bl JOIN units u ON u.id = bl.unit_id WHERE u.building_id = b.id) bills,
      (SELECT COUNT(*) FROM payments p JOIN units u ON u.id = p.unit_id WHERE u.building_id = b.id) payments
    FROM buildings b WHERE b.landlord_id = ? ORDER BY b.id`).all(l.id)
  res.json({ landlord: l, properties })
}))

adminRouter.get('/admin/errors', ...A, wrap((req, res) => {
  const from = fmt(new Date(Date.now() - daysParam(req.query.days) * 864e5))
  const rows = db.prepare(`SELECT type, name, COUNT(*) n, COUNT(DISTINCT visitor) users, MIN(ts) first_seen, MAX(ts) last_seen,
      (SELECT props FROM events e2 WHERE e2.type = e.type AND e2.name = e.name ORDER BY e2.id DESC LIMIT 1) sample,
      (SELECT path FROM events e3 WHERE e3.type = e.type AND e3.name = e.name ORDER BY e3.id DESC LIMIT 1) path
    FROM events e WHERE type IN ('error','api_error') AND ts >= ? GROUP BY type, name ORDER BY last_seen DESC LIMIT 100`).all(from) as any[]
  res.json(rows.map((r) => ({ ...r, sample: r.sample ? JSON.parse(r.sample) : null })))
}))

adminRouter.get('/admin/events', ...A, wrap((req, res) => {
  const type = typeof req.query.type === 'string' && req.query.type ? req.query.type : null
  const rows = db.prepare(`SELECT id, ts, visitor, type, name, path, campaign, source, device, browser FROM events ${type ? 'WHERE type = ?' : ''} ORDER BY id DESC LIMIT 120`).all(...(type ? [type] : [])) as any[]
  res.json(rows.map((r) => ({ ...r, visitor: r.visitor.slice(0, 5) })))
}))

// ---------- campaign (tracked) links ----------

adminRouter.get('/admin/links', ...A, wrap((_req, res) => {
  res.json(db.prepare(`SELECT l.*,
      (SELECT COUNT(*) FROM events WHERE campaign = l.code AND type='pageview' AND name='landing') visits,
      (SELECT COUNT(DISTINCT visitor) FROM events WHERE campaign = l.code) visitors,
      (SELECT COUNT(DISTINCT visitor) FROM events WHERE campaign = l.code AND type='action' AND name='demo_start') demos,
      (SELECT COUNT(DISTINCT visitor) FROM events WHERE campaign = l.code AND type='action' AND name='signup_success') signups,
      (SELECT MAX(ts) FROM events WHERE campaign = l.code) last_seen
    FROM campaign_links l ORDER BY l.id DESC`).all())
}))

adminRouter.post('/admin/links', ...A, wrap((req, res) => {
  const b = z.object({ label: z.string().trim().min(2).max(80), source: z.string().trim().min(2).max(40).regex(/^[A-Za-z0-9 _.-]+$/, 'Letters, numbers, spaces, - _ . only'), medium: z.string().trim().max(40).nullish() }).parse(req.body)
  const code = crypto.randomBytes(4).toString('hex').slice(0, 6)
  db.prepare('INSERT INTO campaign_links (code, label, source, medium) VALUES (?,?,?,?)').run(code, b.label, b.source.toLowerCase().replace(/\s+/g, '-'), b.medium ?? null)
  res.json({ code })
}))

adminRouter.delete('/admin/links/:id', ...A, wrap((req, res) => {
  db.prepare('DELETE FROM campaign_links WHERE id = ?').run(Number(req.params.id))
  res.json({ ok: true })
}))
