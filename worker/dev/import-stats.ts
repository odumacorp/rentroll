// LOCAL DEVELOPMENT ONLY. Copies the old admin dashboard's statistics (events and campaign links) from server/data/rentroll.db
// into the live-mode dev database, so every admin account shows them. Reads the old file, never changes it. Refuses to run twice.
import { createRequire } from 'node:module'
import { makeEnv } from '../test/harness'

const req = createRequire(import.meta.url)
const Real: any = req(['better', 'sqlite3'].join('-'))
const env: any = makeEnv(process.env.DEV_DATA_DIR ?? '.dev-data') // opening it also applies any new migrations
const src = new Real(process.env.LEGACY_DB ?? '../server/data/rentroll.db', { readonly: true })

const have = (await env.CONTROL.prepare('SELECT COUNT(*) n FROM events').first()) as any
if (have.n > 0) { console.log(`Nothing copied: the new system already has ${have.n} events.`); process.exit(0) }

const ev = src.prepare('SELECT ts, visitor, session, type, name, path, campaign, source, device, browser, props FROM events ORDER BY id').all() as any[]
const links = src.prepare('SELECT code, label, source, medium, created_at FROM campaign_links ORDER BY id').all() as any[]
const run = async (stmts: any[]) => { for (let i = 0; i < stmts.length; i += 50) await env.CONTROL.batch(stmts.slice(i, i + 50)) }
await run(ev.map((e) => env.CONTROL.prepare('INSERT INTO events (ts, visitor, session, type, name, path, campaign, source, device, browser, props) VALUES (?,?,?,?,?,?,?,?,?,?,?)').bind(e.ts, e.visitor, e.session, e.type, e.name, e.path, e.campaign, e.source, e.device, e.browser, e.props)))
await run(links.map((l) => env.CONTROL.prepare('INSERT OR IGNORE INTO campaign_links (code, label, source, medium, created_at) VALUES (?,?,?,?,?)').bind(l.code, l.label, l.source, l.medium, l.created_at)))
console.log(`Copied ${ev.length} events and ${links.length} campaign links from the old admin.`)
process.exit(0)
