// Starts the real RentRoll API inside the browser and routes /api/* calls to it.
import initSqlJs from 'sql.js'
import { files } from './shims/fs'
import { Res, runChain } from './shims/express'

const g = globalThis as any
g.process ??= {}
g.process.env ??= {}
g.process.argv ??= []
Object.assign(g.process.env, { JWT_SECRET: 'demo', DATA_DIR: '/d', UPLOAD_DIR: '/u' })
g.global = g

const mime = (n: string) => (n.endsWith('.svg') ? 'image/svg+xml' : n.endsWith('.png') ? 'image/png' : n.endsWith('.webp') ? 'image/webp' : n.endsWith('.gif') ? 'image/gif' : 'image/jpeg')
const b64 = (u: Uint8Array) => { let s = ''; u.forEach((c) => (s += String.fromCharCode(c))); return btoa(s) }
/** Photos live in memory, so hand the browser data: URLs instead of /uploads/ paths. */
function inlineUploads(text: string) {
  return text.replace(/\/uploads\/([A-Za-z0-9._-]+)/g, (m, name) => {
    const f = files.get(name)
    if (f == null) return m
    return typeof f === 'string' ? `data:${mime(name)};charset=utf-8,${encodeURIComponent(f)}` : `data:${mime(name)};base64,${b64(f)}`
  })
}

export async function startDemo(init?: () => Promise<any>) {
  g.__SQLJS = await (init ? init() : import('sql.js/dist/sql-wasm.wasm?url').then((m) => (initSqlJs as any)({ locateFile: () => m.default })))
  const [{ requireAuth }, { errorHandler }, { authRouter, createLandlord }, { buildingRouter }, { peopleRouter }, billing, { dashboardRouter }, { notifyRouter }, { portfolioRouter }, { adminRouter, trackRouter }, { db }, { seed }] = await Promise.all([
    import('../../../server/src/auth'), import('../../../server/src/http'), import('../../../server/src/routes/auth'), import('../../../server/src/routes/building'),
    import('../../../server/src/routes/people'), import('../../../server/src/routes/billing'), import('../../../server/src/routes/dashboard'), import('../../../server/src/routes/notify'),
    import('../../../server/src/routes/portfolio'), import('../../../server/src/routes/analytics'), import('../../../server/src/db'), import('../../../server/src/seed'),
  ])
  if (!db.prepare('SELECT 1 FROM landlords LIMIT 1').get()) seed()
  // in the online preview the site owner's dashboard is a built-in account (data stays in this browser)
  g.process.env.ADMIN_EMAIL = 'admin@rentroll.test'
  if (!db.prepare('SELECT 1 FROM landlords WHERE email = ?').get('admin@rentroll.test')) createLandlord('Oduma Corp Admin', 'admin@rentroll.test', 'admin1234', 'Admin sandbox', 'Nairobi')
  g.__demoDb = db

  const chains: { prefix: string; handlers: any[] }[] = [
    { prefix: '/auth', handlers: [authRouter] },
    { prefix: '', handlers: [billing.mpesaCallbackRouter] },
    { prefix: '', handlers: [trackRouter] },
    { prefix: '', handlers: [requireAuth, buildingRouter, peopleRouter, billing.billingRouter, dashboardRouter, notifyRouter, portfolioRouter, adminRouter] },
  ]

  const realFetch = window.fetch.bind(window)
  window.fetch = async (input: RequestInfo | URL, init: RequestInit = {}) => {
    const url = new URL(typeof input === 'string' ? input : input instanceof URL ? input.href : input.url, location.href)
    if (url.origin !== location.origin || !url.pathname.startsWith('/api/')) return realFetch(input as any, init)
    const full = url.pathname.slice(4)
    const headers: Record<string, string> = {}
    new Headers(init.headers).forEach((v, k) => (headers[k.toLowerCase()] = v))
    const req: any = { method: (init.method ?? 'GET').toUpperCase(), path: full, query: Object.fromEntries(url.searchParams), headers, ip: 'demo', body: {}, params: {} }
    if (init.body instanceof FormData) req.formData = init.body
    else if (typeof init.body === 'string' && init.body) { try { req.body = JSON.parse(init.body) } catch { return new Response('{"error":"Bad JSON"}', { status: 400 }) } }
    const res = new Res()
    const fail = (e: any) => errorHandler(e, req, res as any, () => {})
    let n = 0
    const next = (err?: any) => {
      if (err) return fail(err)
      const c = chains[n++]
      if (!c) return res.status(404).json({ error: 'Not found' })
      if (!full.startsWith(c.prefix + '/') && c.prefix) return next()
      req.path = full.slice(c.prefix.length) || '/'
      runChain(c.handlers, req, res, next)
    }
    next()
    const r = await res.done
    if (!(r.headers.get('content-type') ?? '').includes('json')) return r
    return new Response(inlineUploads(await r.text()), { status: r.status, headers: r.headers })
  }
}
