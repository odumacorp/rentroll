import './preload'
import { currentOrg } from './shims/do-sqlite'
import { db, initSchema, tx } from '../../server/src/db'
import { errorHandler } from '../../server/src/http'
import { buildingRouter } from '../../server/src/routes/building'
import { peopleRouter } from '../../server/src/routes/people'
import { billingRouter } from '../../server/src/routes/billing'
import { dashboardRouter } from '../../server/src/routes/dashboard'
import { notifyRouter } from '../../server/src/routes/notify'
import { portfolioRouter } from '../../server/src/routes/portfolio'
import { applyPayment, getBill, todayStr } from '../../server/src/domain'
import { activeLease } from '../../server/src/http'
import { normalisePhone } from '../../server/src/mpesa'
import { Res, runChain } from '../../client/src/demo/shims/express'

/** Order matters: parents before the rows that point at them. */
export const RESTORE_TABLES = ['buildings', 'units', 'tenants', 'tenant_groups', 'leases', 'bills', 'bill_items', 'payments', 'photos', 'messages', 'mpesa_requests', 'events', 'campaign_links', 'type_prices', 'blank_units']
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
  if (url.pathname.startsWith('/__internal/') && h.get('x-rr-internal') === '1') return internal(url, request)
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
    else if (ct.includes('json') && request.method !== 'GET' && request.method !== 'HEAD') {
      // browsers send a JSON content type even on requests with no body; an empty body means "nothing sent", not an error
      const text = await request.text()
      if (text.trim()) req.body = JSON.parse(text)
    }
  } catch { return Response.json({ error: 'Bad request body' }, { status: 400 }) }

  const res = new Res()
  runChain([...chain], req, res, (err?: any) => (err ? errorHandler(err, req, res as any, () => {}) : res.status(404).json({ error: 'Not found' })))
  return res.done
}

// ---------- Worker-only questions and actions. Only the Worker can send x-rr-internal; clients' x-rr-* headers are dropped. ----------
const tenantsByPhone = (phone: string) =>
  (db.prepare('SELECT t.id, t.name, t.phone FROM tenants t WHERE t.phone IS NOT NULL').all() as any[]).filter((t) => { try { return normalisePhone(t.phone) === phone } catch { return false } })

function openBillsFor(phone: string) {
  const out: any[] = []
  for (const t of tenantsByPhone(phone)) {
    for (const l of db.prepare('SELECT l.id, l.unit_id, u.label FROM leases l JOIN units u ON u.id = l.unit_id WHERE l.tenant_id = ? AND l.active = 1').all(t.id) as any[]) {
      const bills = (db.prepare('SELECT id FROM bills WHERE unit_id = ? AND lease_id = ? ORDER BY period DESC LIMIT 24').all(l.unit_id, l.id) as any[]).map((r) => getBill(r.id)!)
      for (const b of bills) out.push({ id: b.id, unit: l.label, unit_id: l.unit_id, tenant: t.name, period: b.period, due_date: b.due_date, total: b.total, paid: b.paid, balance: b.balance, status: b.status })
    }
  }
  return out
}

async function internal(url: URL, request: Request): Promise<Response> {
  const q = url.searchParams
  const body: any = request.method === 'POST' ? await request.json().catch(() => ({})) : {}
  switch (url.pathname) {
    case '/__internal/overview': {
      // counts only: no tenant names, phones or amounts per person
      const buildings = (db.prepare('SELECT b.id, b.name, b.location, b.address, b.currency, (SELECT COUNT(DISTINCT u.floor) FROM units u WHERE u.building_id = b.id AND u.removed_at IS NULL) floors, (SELECT COUNT(*) FROM units u WHERE u.building_id = b.id AND u.removed_at IS NULL) units, (SELECT COUNT(*) FROM units u JOIN leases l ON l.unit_id = u.id AND l.active = 1 WHERE u.building_id = b.id AND u.removed_at IS NULL) occupied FROM buildings b ORDER BY b.id').all() as any[]).map((b) => ({ ...b, types: db.prepare('SELECT type, COUNT(*) count FROM units WHERE building_id = ? AND removed_at IS NULL GROUP BY type ORDER BY count DESC').all(b.id) }))
      const n = (sql: string) => (db.prepare(sql).get() as any).n
      return Response.json({ buildings, tenants: n('SELECT COUNT(*) n FROM tenants'), bills: n('SELECT COUNT(*) n FROM bills'), payments: n('SELECT COUNT(*) n FROM payments'), last_activity: (db.prepare('SELECT MAX(created_at) t FROM payments').get() as any).t })
    }
    case '/__internal/seed': {
      // Builds the landlord's properties and units from what they told us at sign-up. Only fills an empty workspace, so it can never overwrite real data.
      const props = (Array.isArray(body.properties) ? body.properties : []).slice(0, 20) as { name: string; area?: string; counts: Record<string, number> }[]
      const n = (sql: string) => (db.prepare(sql).get() as any).n
      if (n('SELECT COUNT(*) n FROM units') || n('SELECT COUNT(*) n FROM tenants') || n('SELECT COUNT(*) n FROM bills')) return Response.json({ skipped: true })
      const owner = { name: String(body.owner?.name ?? 'Owner'), email: String(body.owner?.email ?? ''), business: String(body.owner?.business ?? 'My property') }
      let created = 0
      tx(() => {
        let landlord = db.prepare('SELECT id FROM landlords ORDER BY id LIMIT 1').get() as any
        if (!landlord) landlord = { id: Number(db.prepare("INSERT INTO landlords (name, email, password_hash) VALUES (?,?,'-')").run(owner.name, owner.email).lastInsertRowid) }
        const letters = 'ABCDEFGHJKLMNPQRTUVWXYZ'
        let first = db.prepare('SELECT id FROM buildings WHERE landlord_id = ? ORDER BY id LIMIT 1').get(landlord.id) as any
        let budget = 300
        props.forEach((p, i) => {
          const name = String(p.name || owner.business).slice(0, 80), area = p.area ? String(p.area).slice(0, 80) : null
          let bid: number
          if (i === 0 && first) { bid = first.id; db.prepare('UPDATE buildings SET name = ?, location = ? WHERE id = ?').run(name, area, bid) }
          else bid = Number(db.prepare('INSERT INTO buildings (landlord_id, name, location, landlord_display_name, landlord_email) VALUES (?,?,?,?,?)').run(landlord.id, name, area, owner.business, owner.email).lastInsertRowid)
          const entries = Object.entries(p.counts ?? {}).map(([type, c]) => [String(type).slice(0, 30), Math.max(0, Math.min(300, Math.floor(Number(c) || 0)))] as const).filter(([, c]) => c > 0)
          const shops = entries.filter(([t]) => t.toLowerCase() === 'shop'), rest = entries.filter(([t]) => t.toLowerCase() !== 'shop')
          const take = (list: readonly (readonly [string, number])[]) => list.flatMap(([t, c]) => { const k = Math.min(c, budget); budget -= k; return Array.from({ length: k }, () => t) })
          const shopTypes = take(shops), homes = take(rest)
          let shopN = 0
          shopTypes.forEach((type, pos) => { db.prepare('INSERT INTO units (building_id, label, floor, position, type) VALUES (?,?,?,?,?)').run(bid, `S${++shopN}`, 0, pos, type); created++ })
          const PER_FLOOR = 6, start = shopTypes.length ? 1 : 0
          for (let f = 0; f * PER_FLOOR < homes.length; f++) {
            const floor = start + f
            homes.slice(f * PER_FLOOR, (f + 1) * PER_FLOOR).forEach((type, pos) => {
              db.prepare('INSERT INTO units (building_id, label, floor, position, type) VALUES (?,?,?,?,?)').run(bid, `${floor === 0 ? 'G' : letters[(floor - 1) % letters.length]}${pos + 1}`, floor, pos, type); created++
            })
          }
        })
      })
      return Response.json({ ok: true, created })
    }
    case '/__internal/restore': {
      // One-time copy of an existing organisation database into an EMPTY one (staging only; the Worker route that reaches this is off unless a temporary token is set).
      const step = String(body.step)
      if (step === 'begin') {
        const n = (sql: string) => (db.prepare(sql).get() as any).n
        if (n('SELECT COUNT(*) n FROM tenants') || n('SELECT COUNT(*) n FROM bills') || n('SELECT COUNT(*) n FROM payments') || n('SELECT COUNT(*) n FROM units')) return Response.json({ error: 'This organisation already has data. Restore only fills an empty one.' }, { status: 409 })
        tx(() => {
          let l = db.prepare('SELECT id FROM landlords ORDER BY id LIMIT 1').get() as any
          if (!l) l = { id: Number(db.prepare("INSERT INTO landlords (name, email, password_hash) VALUES (?,?,'-')").run(String(body.name ?? 'Owner'), String(body.email ?? '')).lastInsertRowid) }
          db.prepare('DELETE FROM buildings').run() // only the empty starter property
        })
        return Response.json({ ok: true })
      }
      if (step === 'rows') {
        const table = String(body.table)
        if (!RESTORE_TABLES.includes(table)) return Response.json({ error: 'Unknown table' }, { status: 400 })
        const landlord = db.prepare('SELECT id FROM landlords ORDER BY id LIMIT 1').get() as any
        let inserted = 0
        try { tx(() => {
          for (const row of body.rows as Record<string, unknown>[]) {
            const cols = Object.keys(row)
            if (!cols.length || cols.some((c) => !/^[a-z_][a-z0-9_]*$/.test(c))) throw new Error('Bad column name')
            const vals = cols.map((c) => (c === 'landlord_id' ? landlord.id : (row as any)[c]))
            db.prepare(`INSERT INTO ${table} (${cols.join(',')}) VALUES (${cols.map(() => '?').join(',')})`).run(...vals)
            inserted++
          }
        }) } catch (e: any) { return Response.json({ error: `Could not copy ${table}: ${String(e?.message ?? e).slice(0, 200)}` }, { status: 400 }) }
        return Response.json({ ok: true, inserted })
      }
      if (step === 'end') return Response.json({ ok: true, counts: Object.fromEntries(RESTORE_TABLES.map((t) => [t, (db.prepare(`SELECT COUNT(*) n FROM ${t}`).get() as any).n])) })
      return Response.json({ error: 'Unknown step' }, { status: 400 })
    }
    case '/__internal/tenant-exists': return Response.json({ exists: tenantsByPhone(String(q.get('phone'))).some((t) => !!db.prepare('SELECT 1 FROM leases WHERE tenant_id = ? AND active = 1').get(t.id)) })
    case '/__internal/tenant-bills': {
      const bills = openBillsFor(String(q.get('phone')))
      return Response.json({ bills })
    }
    case '/__internal/bill': {
      const b = getBill(Number(q.get('id')))
      if (!b) return Response.json({ error: 'Bill not found' }, { status: 404 })
      const unit = db.prepare('SELECT label FROM units WHERE id = ?').get(b.unit_id) as any
      const tenant = db.prepare('SELECT t.name, t.phone FROM tenants t JOIN leases l ON l.tenant_id = t.id WHERE l.id = ?').get(b.lease_id) as any
      return Response.json({ id: b.id, unit_id: b.unit_id, unit: unit.label, balance: b.balance, total: b.total, tenant_name: tenant?.name, tenant_phone: tenant?.phone ?? null })
    }
    case '/__internal/apply-mpesa': {
      // idempotent: the receipt is unique among M-Pesa payments
      const receipt = String(body.receipt ?? '').toUpperCase()
      if (!/^[A-Z0-9]{8,12}$/.test(receipt)) return Response.json({ error: 'Bad receipt' }, { status: 400 })
      const b = getBill(Number(body.bill_id))
      if (!b) return Response.json({ error: 'Bill not found' }, { status: 404 })
      if (db.prepare("SELECT 1 FROM payments WHERE method = 'mpesa' AND (reference = ? OR reference LIKE ?)").get(receipt, receipt + '#%')) return Response.json({ applied: false, duplicate: true })
      const lease = activeLease(b.unit_id)
      tx(() => applyPayment({ unitId: b.unit_id, leaseId: lease?.id ?? null, billId: b.id, amount: Number(body.amount), method: 'mpesa', reference: receipt, paidAt: todayStr(), note: 'M-Pesa prompt (auto-reconciled)' }))
      return Response.json({ applied: true })
    }
  }
  return Response.json({ error: 'Not found' }, { status: 404 })
}
