// One-time copy of a local organisation database into an EMPTY organisation on staging.
// Needs RESTORE_TOKEN set on the Worker (temporary) and the same value in RR_RESTORE_TOKEN here. Never works in production.
// Usage: RR_RESTORE_TOKEN=... node scripts/copy-org-to-staging.mjs <source.db> <target-org-id> [base-url]
import Database from 'better-sqlite3'
const [src, orgId, base = 'https://rentroll-api-staging.rentroll-6b0.workers.dev'] = process.argv.slice(2)
const token = process.env.RR_RESTORE_TOKEN
if (!src || !orgId || !token) { console.error('Usage: RR_RESTORE_TOKEN=... node scripts/copy-org-to-staging.mjs <source.db> <target-org-id> [base-url]'); process.exit(1) }
if (!/^[a-f0-9]+$/.test(orgId)) { console.error('Bad organisation id'); process.exit(1) }
const TABLES = ['buildings', 'units', 'tenants', 'tenant_groups', 'leases', 'bills', 'bill_items', 'payments', 'photos', 'messages', 'mpesa_requests', 'events', 'campaign_links', 'type_prices', 'blank_units']
const db = new Database(src, { readonly: true })
const post = async (body) => {
  const r = await fetch(`${base}/api/__restore/${orgId}`, { method: 'POST', headers: { 'content-type': 'application/json', authorization: `Bearer ${token}` }, body: JSON.stringify(body) })
  const j = await r.json().catch(() => ({}))
  if (!r.ok) { console.error(`Stopped: ${r.status} ${j.error ?? ''}`); process.exit(1) }
  return j
}
const owner = db.prepare('SELECT name, email FROM landlords ORDER BY id LIMIT 1').get() ?? {}
await post({ step: 'begin', name: owner.name, email: owner.email })
const sent = {}
for (const t of TABLES) {
  const rows = db.prepare(`SELECT * FROM ${t}`).all()
  for (const r of rows) for (const v of Object.values(r)) if (Buffer.isBuffer(v)) { console.error(`${t} holds binary data; not supported`); process.exit(1) }
  let batch = [], size = 0
  const flush = async () => { if (batch.length) { await post({ step: 'rows', table: t, rows: batch }); batch = []; size = 0 } }
  for (const r of rows) { const n = JSON.stringify(r).length; if (size + n > 800_000) await flush(); batch.push(r); size += n }
  await flush()
  sent[t] = rows.length
}
const end = await post({ step: 'end' })
let ok = true
for (const t of TABLES) { const same = end.counts[t] === sent[t]; ok &&= same; console.log(`${t.padEnd(16)} local ${String(sent[t]).padStart(4)}   staging ${String(end.counts[t]).padStart(4)} ${same ? 'ok' : 'MISMATCH'}`) }
console.log(ok ? 'Copy complete.' : 'Counts differ: check above.')
process.exit(ok ? 0 : 1)
