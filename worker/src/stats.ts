// Usage statistics for the admin console: the same numbers the old admin dashboard showed, now stored in the control database
// and visible to every admin account. Collection never stores anything a person typed.
import { Hono } from 'hono'
import { z } from 'zod'
import type { Env } from './env'
import { clientIp, fail, limited } from './lib'
import { randomHex } from './crypto'

// ---------- public: event collection (POST /api/track) ----------
export const track = new Hono<{ Bindings: Env }>()
const id = z.string().regex(/^[A-Za-z0-9_-]{6,40}$/)
const short = (n: number) => z.string().max(n).nullish()
const batchSchema = z.object({
  visitor: id, session: id, source: short(60), campaign: short(40),
  device: z.enum(['desktop', 'mobile', 'tablet']).catch('desktop'), browser: short(30),
  events: z.array(z.object({ type: z.enum(['pageview', 'click', 'action', 'error', 'api_error', 'perf']), name: short(200), path: short(200), props: z.record(z.string(), z.any()).nullish() })).min(1).max(50),
})
track.post('/track', async (c) => {
  if (await limited(c.env, `track:${clientIp(c)}`, 120, 60)) return fail(c, 429, 'Slow down')
  const raw = await c.req.text()
  if (raw.length > 64_000) return fail(c, 413, 'Too large')
  let body: unknown; try { body = JSON.parse(raw) } catch { return c.body(null, 204) } // beacons: never make the page wait or complain
  const b = batchSchema.safeParse(body)
  if (!b.success) return c.body(null, 204)
  const sql = 'INSERT INTO events (visitor, session, type, name, path, campaign, source, device, browser, props) VALUES (?,?,?,?,?,?,?,?,?,?)'
  await c.env.CONTROL.batch(b.data.events.map((e) => c.env.CONTROL.prepare(sql).bind(b.data.visitor, b.data.session, e.type, e.name ?? null, e.path ?? null, b.data.campaign ?? null, (b.data.source ?? 'direct').toLowerCase(), b.data.device, b.data.browser ?? null, e.props ? JSON.stringify(e.props).slice(0, 2000) : null)))
  if (Math.random() < 0.01) await c.env.CONTROL.prepare("DELETE FROM events WHERE ts < datetime('now', '-180 days')").run()
  return c.body(null, 204)
})

// ---------- admin: /api/admin/stats/* (every admin role) ----------
const BUSINESS = ['bills_generated', 'payment_recorded', 'notification_sent', 'tenant_added', 'property_created', 'design_saved', 'photo_uploaded']
const APP_VIEWS = ['home', 'bills', 'tenants', 'properties', 'settings']
const inList = (xs: string[]) => xs.map((x) => `'${x}'`).join(',') // fixed lists defined above, never user input
const fmt = (d: Date) => d.toISOString().slice(0, 19).replace('T', ' ')
const n = (v: any) => Number(v ?? 0)
const daysParam = (v: unknown) => { const d = Number(v); return [1, 7, 30, 90].includes(d) ? d : 7 }

export function statsRoutes(admin: Hono<{ Bindings: Env; Variables: any }>, guard: any, orgOverview: (env: Env, orgId: string) => Promise<any>) {
  const one = async (env: Env, sql: string, ...a: unknown[]) => (await env.CONTROL.prepare(sql).bind(...a).first<any>()) ?? {}
  const rows = async (env: Env, sql: string, ...a: unknown[]) => (await env.CONTROL.prepare(sql).bind(...a).all<any>()).results as any[]

  const totals = async (env: Env, from: string, to: string) => {
    const r = await one(env, `SELECT COUNT(DISTINCT visitor) visitors, COUNT(DISTINCT session) sessions,
        SUM(CASE WHEN type='pageview' THEN 1 ELSE 0 END) pageviews, SUM(CASE WHEN type='click' THEN 1 ELSE 0 END) clicks,
        SUM(CASE WHEN type IN ('error','api_error') THEN 1 ELSE 0 END) errors,
        SUM(CASE WHEN type='action' AND name='signup_success' THEN 1 ELSE 0 END) signups,
        SUM(CASE WHEN type='action' AND name='demo_start' THEN 1 ELSE 0 END) demos,
        SUM(CASE WHEN type='action' AND name IN (${inList(BUSINESS)}) THEN 1 ELSE 0 END) actions
      FROM events WHERE ts >= ? AND ts < ?`, from, to)
    return Object.fromEntries(Object.keys(r).map((k) => [k, n(r[k])]))
  }

  admin.get('/stats/overview', guard, async (c) => {
    const env = c.env as Env
    const days = daysParam(c.req.query('days'))
    const now = new Date(), from = fmt(new Date(now.getTime() - days * 864e5)), prevFrom = fmt(new Date(now.getTime() - 2 * days * 864e5)), to = fmt(new Date(now.getTime() + 1000))
    const [cur, prev] = [await totals(env, from, to), await totals(env, prevFrom, from)]
    const dayRows = await rows(env, `SELECT date(ts, '+3 hours') d, COUNT(DISTINCT visitor) visitors,
        SUM(CASE WHEN type='pageview' THEN 1 ELSE 0 END) pageviews, SUM(CASE WHEN type='click' THEN 1 ELSE 0 END) clicks,
        SUM(CASE WHEN type IN ('error','api_error') THEN 1 ELSE 0 END) errors
      FROM events WHERE ts >= ? GROUP BY d`, from)
    const byDay = new Map(dayRows.map((r) => [r.d, r]))
    const len = Math.max(days, 7)
    const series = Array.from({ length: len }, (_, i) => {
      const d = new Date(now.getTime() + 3 * 3600e3 - (len - 1 - i) * 864e5).toISOString().slice(0, 10)
      const r = byDay.get(d)
      return { day: d, visitors: n(r?.visitors), pageviews: n(r?.pageviews), clicks: n(r?.clicks), errors: n(r?.errors) }
    })
    const dist = async (cond: string) => n((await one(env, `SELECT COUNT(DISTINCT visitor) c FROM events WHERE ts >= ? AND (${cond})`, from)).c)
    const explored = n((await one(env, `SELECT COUNT(*) c FROM (SELECT visitor FROM events WHERE ts >= ? AND type='pageview' AND name IN (${inList(APP_VIEWS)}) GROUP BY visitor HAVING COUNT(DISTINCT name) >= 3)`, from)).c)
    const funnel = [
      { label: 'Visited the site', n: await dist(`type='pageview' AND name='landing'`) },
      { label: 'Opened sign-up, sign-in or demo', n: await dist(`type='action' AND name IN ('signup_open','login_open','demo_start')`) },
      { label: 'Signed in or started the demo', n: await dist(`type='action' AND name IN ('signup_success','login_success','demo_start')`) },
      { label: 'Explored 3+ screens', n: explored },
      { label: 'Billed, recorded a payment or messaged', n: await dist(`type='action' AND name IN (${inList(BUSINESS)})`) },
    ]
    const live = n((await one(env, "SELECT COUNT(DISTINCT visitor) c FROM events WHERE ts >= datetime('now', '-5 minutes')")).c)

    // product usage: landlords from the control database, everything else as counts from each landlord's workspace
    const orgs = await rows(env, "SELECT id, created_at FROM orgs WHERE status NOT IN ('pending_verification','pending_approval','rejected')")
    const all = n((await one(env, 'SELECT COUNT(*) c FROM orgs')).c)
    const ovs = await Promise.all(orgs.slice(0, 300).map((o) => orgOverview(env, o.id).catch(() => null)))
    const sum = (f: (o: any) => number) => ovs.reduce((t, o) => t + (o ? f(o) : 0), 0)
    const usage = {
      landlords: all, new_landlords: n((await one(env, 'SELECT COUNT(*) c FROM orgs WHERE created_at >= ?', from.replace(' ', 'T'))).c),
      buildings: sum((o) => o.buildings.length), units: sum((o) => o.buildings.reduce((t: number, b: any) => t + b.units, 0)),
      tenants: sum((o) => o.buildings.reduce((t: number, b: any) => t + b.occupied, 0)), bills: sum((o) => o.bills), payments: sum((o) => o.payments),
      messages: n((await one(env, 'SELECT COUNT(*) c FROM outbox')).c),
    }
    const group = (sql: string) => rows(env, sql, from)
    return c.json({
      days, live, cur, prev, series, funnel, usage,
      pages: await group(`SELECT name, COUNT(*) views, COUNT(DISTINCT visitor) visitors FROM events WHERE ts >= ? AND type='pageview' GROUP BY name ORDER BY views DESC LIMIT 8`),
      clicks: await group(`SELECT name, COUNT(*) n, COUNT(DISTINCT visitor) visitors FROM events WHERE ts >= ? AND type='click' AND name IS NOT NULL GROUP BY name ORDER BY n DESC LIMIT 10`),
      actions: await group(`SELECT name, COUNT(*) n FROM events WHERE ts >= ? AND type='action' GROUP BY name ORDER BY n DESC LIMIT 10`),
      sources: await group(`SELECT COALESCE(source,'direct') AS name, COUNT(DISTINCT visitor) visitors, COUNT(DISTINCT CASE WHEN type='action' AND events.name='signup_success' THEN visitor END) signups FROM events WHERE ts >= ? GROUP BY COALESCE(source,'direct') ORDER BY visitors DESC LIMIT 8`),
      devices: await group(`SELECT device name, COUNT(DISTINCT visitor) n FROM events WHERE ts >= ? GROUP BY device ORDER BY n DESC`),
      browsers: await group(`SELECT COALESCE(browser,'other') AS name, COUNT(DISTINCT visitor) n FROM events WHERE ts >= ? GROUP BY COALESCE(browser,'other') ORDER BY n DESC LIMIT 6`),
    })
  })

  admin.get('/stats/errors', guard, async (c) => {
    const from = fmt(new Date(Date.now() - daysParam(c.req.query('days')) * 864e5))
    const r = await rows(c.env, `SELECT type, name, COUNT(*) n, COUNT(DISTINCT visitor) users, MIN(ts) first_seen, MAX(ts) last_seen,
        (SELECT props FROM events e2 WHERE e2.type = e.type AND e2.name = e.name ORDER BY e2.id DESC LIMIT 1) sample,
        (SELECT path FROM events e3 WHERE e3.type = e.type AND e3.name = e.name ORDER BY e3.id DESC LIMIT 1) path
      FROM events e WHERE type IN ('error','api_error') AND ts >= ? GROUP BY type, name ORDER BY last_seen DESC LIMIT 100`, from)
    return c.json(r.map((x) => ({ ...x, sample: x.sample ? (() => { try { return JSON.parse(x.sample) } catch { return null } })() : null })))
  })

  admin.get('/stats/events', guard, async (c) => {
    const type = c.req.query('type') || null
    const r = await rows(c.env, `SELECT id, ts, visitor, type, name, path, campaign, source, device, browser FROM events ${type ? 'WHERE type = ?' : ''} ORDER BY id DESC LIMIT 120`, ...(type ? [type] : []))
    return c.json(r.map((x) => ({ ...x, visitor: String(x.visitor).slice(0, 5) })))
  })

  admin.get('/stats/links', guard, async (c) => c.json(await rows(c.env, `SELECT l.*,
      (SELECT COUNT(*) FROM events WHERE campaign = l.code AND type='pageview' AND name='landing') visits,
      (SELECT COUNT(DISTINCT visitor) FROM events WHERE campaign = l.code) visitors,
      (SELECT COUNT(DISTINCT visitor) FROM events WHERE campaign = l.code AND type='action' AND name='demo_start') demos,
      (SELECT COUNT(DISTINCT visitor) FROM events WHERE campaign = l.code AND type='action' AND name='signup_success') signups,
      (SELECT MAX(ts) FROM events WHERE campaign = l.code) last_seen
    FROM campaign_links l ORDER BY l.id DESC`)))
  admin.post('/stats/links', guard, async (c) => {
    const b = z.object({ label: z.string().trim().min(2).max(80), source: z.string().trim().min(2).max(40).regex(/^[A-Za-z0-9 _.-]+$/, 'Letters, numbers, spaces, - _ . only'), medium: z.string().trim().max(40).nullish() }).safeParse(await c.req.json().catch(() => ({})))
    if (!b.success) return fail(c, 400, b.error.issues[0]?.message ?? 'Check the label and source')
    const code = randomHex(3)
    await c.env.CONTROL.prepare('INSERT INTO campaign_links (code, label, source, medium) VALUES (?,?,?,?)').bind(code, b.data.label, b.data.source.toLowerCase().replace(/\s+/g, '-'), b.data.medium ?? null).run()
    return c.json({ code })
  })
  admin.delete('/stats/links/:id', guard, async (c) => {
    await c.env.CONTROL.prepare('DELETE FROM campaign_links WHERE id = ?').bind(Number(c.req.param('id'))).run()
    return c.json({ ok: true })
  })
}
