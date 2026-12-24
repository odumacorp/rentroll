// LOCAL DEVELOPMENT ONLY. Copies the buildings, units, tenants, leases, bills and payments from the old demo database
// (server/data/rentroll.db) into a brand-new landlord account in the live-mode dev database. Reads the old file, never changes it.
import { createRequire } from 'node:module'
import app from '../src/index'
import { makeEnv } from '../test/harness'

const req = createRequire(import.meta.url)
const Real: any = req(['better', 'sqlite3'].join('-'))
const dir = process.env.DEV_DATA_DIR ?? '.dev-data'
const legacyFile = process.env.LEGACY_DB ?? '../server/data/rentroll.db'
const email = process.env.IMPORT_EMAIL!, password = process.env.IMPORT_PASSWORD!, business = process.env.IMPORT_BUSINESS ?? 'Oduma Corp'
const fromLandlords = (process.env.IMPORT_LANDLORDS ?? '1,3').split(',').map(Number)

const env: any = makeEnv(dir)
const call = async (method: string, path: string, body?: unknown, token?: string) => {
  const r = await app.fetch(new Request('http://localhost/api' + path, { method, headers: { 'cf-connecting-ip': '198.18.9.9', ...(body ? { 'content-type': 'application/json' } : {}), ...(token ? { authorization: `Bearer ${token}` } : {}) }, body: body ? JSON.stringify(body) : undefined }), env)
  const j: any = await r.json().catch(() => null)
  if (!r.ok) throw new Error(`${method} ${path}: ${r.status} ${JSON.stringify(j)}`)
  return j
}
if (await env.CONTROL.prepare('SELECT 1 FROM users WHERE email = ?').bind(email.toLowerCase()).first()) throw new Error(`${email} already exists in the live dev database; nothing changed`)

// 1. the account, through the real sign-up flow
const r = await call('POST', '/auth/register', { name: business, business, email, phone: '0700000000', password, county: 'Nairobi', units: 66, accept_terms: true })
await call('POST', '/auth/verify', { channel: 'email', code: r.dev_codes.email }, r.token)
const org: any = await env.CONTROL.prepare('SELECT o.id FROM orgs o JOIN memberships m ON m.org_id = o.id JOIN users u ON u.id = m.user_id WHERE u.email = ?').bind(email.toLowerCase()).first()
await env.CONTROL.prepare("UPDATE orgs SET status = 'active', plan_id = 'growth', billing_period = 'monthly', period_end = ? WHERE id = ?").bind(new Date(Date.now() + 25 * 864e5).toISOString(), org.id).run()
await env.CONTROL.prepare("UPDATE applications SET status = 'approved' WHERE org_id = ?").bind(org.id).run()
await call('GET', '/building', undefined, r.token) // creates the workspace

// 2. the data
const src = new Real(legacyFile, { readonly: true })
const dst = new Real(`${dir}/org-${org.id}.db`)
dst.pragma('foreign_keys = OFF')
const lid = (dst.prepare('SELECT id FROM landlords ORDER BY id LIMIT 1').get() as any).id
const L = fromLandlords.join(',')
const b = `SELECT id FROM buildings WHERE landlord_id IN (${L})`, u = `SELECT id FROM units WHERE building_id IN (${b})`, bl = `SELECT id FROM bills WHERE unit_id IN (${u})`
const plan: [string, string][] = [
  ['buildings', `landlord_id IN (${L})`], ['units', `building_id IN (${b})`], ['tenant_groups', `landlord_id IN (${L})`],
  ['tenants', `landlord_id IN (${L})`], ['leases', `unit_id IN (${u})`], ['bills', `unit_id IN (${u})`], ['bill_items', `bill_id IN (${bl})`],
  ['payments', `unit_id IN (${u})`], ['type_prices', `building_id IN (${b})`], ['blank_units', `building_id IN (${b})`],
]
dst.transaction(() => {
  for (const t of ['blank_units', 'type_prices', 'payments', 'bill_items', 'bills', 'leases', 'tenants', 'tenant_groups', 'units', 'buildings']) dst.prepare(`DELETE FROM ${t}`).run() // only the empty starter building
  for (const [t, where] of plan) {
    const have = new Set((dst.prepare(`PRAGMA table_info(${t})`).all() as any[]).map((c) => c.name))
    const rows = src.prepare(`SELECT * FROM ${t} WHERE ${where}`).all() as any[]
    for (const row of rows) {
      if ('landlord_id' in row) row.landlord_id = lid
      const cols = Object.keys(row).filter((c) => have.has(c))
      dst.prepare(`INSERT INTO ${t} (${cols.join(',')}) VALUES (${cols.map(() => '?').join(',')})`).run(...cols.map((c) => row[c]))
    }
    console.log(`${t}: ${rows.length}`)
  }
})()
dst.pragma('foreign_keys = ON')
console.log('foreign key problems:', dst.prepare('PRAGMA foreign_key_check').all().length)
console.log(`Imported. Sign in as ${email}`)
process.exit(0)
