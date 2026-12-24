import './preload'
import { currentOrg } from './shims/do-sqlite'
import { db, initSchema } from '../../server/src/db'
import { errorHandler } from '../../server/src/http'
import { buildingRouter } from '../../server/src/routes/building'
import { peopleRouter } from '../../server/src/routes/people'
import { billingRouter } from '../../server/src/routes/billing'
import { dashboardRouter } from '../../server/src/routes/dashboard'
import { notifyRouter } from '../../server/src/routes/notify'
import { portfolioRouter } from '../../server/src/routes/portfolio'
import { Res, runChain } from '../../client/src/demo/shims/express'

const chain: any[] = [buildingRouter, peopleRouter, billingRouter, dashboardRouter, notifyRouter, portfolioRouter]

/** Runs one request against ONE organisation's storage. */
export function handleOrgRequest(storage: DurableObjectStorage, request: Request): Promise<Response> {
  return currentOrg.run(storage, async () => handle(request))
}
export function initOrgStorage(storage: DurableObjectStorage) { currentOrg.run(storage, () => initSchema()) }

async function handle(request: Request): Promise<Response> {
  const url = new URL(request.url)
  const h = request.headers
  // Worker-only question: how many units does this organisation have? (billing and plan limits). Clients never send this header.
  if (url.pathname === '/__internal/stats' && h.get('x-rr-internal') === '1') {
    const n = db.prepare('SELECT COUNT(*) n FROM units WHERE removed_at IS NULL').get() as any
    return Response.json({ units: n.n })
  }
  // The Worker has already verified the session. These headers are set by it and stripped from client input.
  const owner = { name: h.get('x-rr-user-name') ?? 'Owner', email: h.get('x-rr-user-email') ?? '', business: h.get('x-rr-org-name') ?? 'My property' }
  let landlord = db.prepare('SELECT id FROM landlords ORDER BY id LIMIT 1').get() as any
  if (!landlord) {
    const lid = Number(db.prepare("INSERT INTO landlords (name, email, password_hash) VALUES (?,?,'-')").run(owner.name, owner.email).lastInsertRowid)
    db.prepare('INSERT INTO buildings (landlord_id, name, landlord_display_name, landlord_email) VALUES (?,?,?,?)').run(lid, owner.business, owner.business, owner.email)
    landlord = { id: lid }
  }
  const wanted = Number(h.get('x-building-id'))
  const b = (wanted ? db.prepare('SELECT id FROM buildings WHERE id = ? AND landlord_id = ?').get(wanted, landlord.id) : db.prepare('SELECT id FROM buildings WHERE landlord_id = ? ORDER BY id LIMIT 1').get(landlord.id)) as any
  if (!b) return Response.json({ error: 'No property for this account' }, { status: 403 })

  const headers: Record<string, string> = {}
  h.forEach((v, k) => (headers[k.toLowerCase()] = v))
  const req: any = {
    method: request.method, path: url.pathname.replace(/^\/api/, '') || '/', query: Object.fromEntries(url.searchParams), headers, ip: 'worker', params: {}, body: {},
    preAuthenticated: true, auth: { landlordId: landlord.id, buildingId: b.id },
  }
  const ct = h.get('content-type') ?? ''
  try {
    if (ct.includes('multipart/form-data')) req.formData = await request.formData()
    else if (ct.includes('json')) req.body = await request.json()
  } catch { return Response.json({ error: 'Bad request body' }, { status: 400 }) }

  const res = new Res()
  runChain([...chain], req, res, (err?: any) => (err ? errorHandler(err, req, res as any, () => {}) : res.status(404).json({ error: 'Not found' })))
  return res.done
}
