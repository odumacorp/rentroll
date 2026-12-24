// Runs the real Worker code in Node: D1 and Durable Object SQLite are emulated over better-sqlite3.
// (workerd itself cannot run on this Mac; CI on Linux runs the same Worker under wrangler.)
import { createRequire } from 'node:module'
import path from 'node:path'
import { handleOrgRequest, initOrgStorage } from '../src/org-core'

// The Worker bundle maps "better-sqlite3" to the Durable Object adapter, so load the real one under a computed name.
const req = createRequire(import.meta.url)
const Real: any = req(['better', 'sqlite3'].join('-'))
const fs: typeof import('node:fs') = req(['node', 'fs'].join(':')) // the bundle maps node:fs to the in-memory shim

class FakeD1 {
  raw = new Real(':memory:')
  constructor() { for (const f of fs.readdirSync(path.resolve('migrations')).sort()) this.raw.exec(fs.readFileSync(path.join('migrations', f), 'utf8')) }
  prepare(sql: string) { return new Stmt(this.raw, sql) }
  async batch(stmts: Stmt[]) { return this.raw.transaction(() => stmts.map((s) => s.execSync()))() }
}
class Stmt {
  args: any[] = []
  constructor(private raw: any, private sql: string) {}
  bind(...a: any[]) { this.args = a; return this }
  execSync() {
    const st = this.raw.prepare(this.sql)
    const a = this.args.map((x) => (x === undefined ? null : x))
    if (st.reader) return { results: st.all(...a), success: true }
    const r = st.run(...a); return { results: [], success: true, meta: { changes: r.changes } }
  }
  async run() { return this.execSync() }
  async all() { return this.execSync() }
  async first() { return (this.execSync().results as any[])[0] ?? null }
}

export class FakeStorage {
  raw = new Real(':memory:')
  sql = {
    exec: (q: string, ...b: any[]) => {
      let rows: any[] = []
      try {
        const st = this.raw.prepare(q)
        rows = st.reader ? st.all(...b) : (st.run(...b), [])
      } catch (e: any) {
        if (/more than one statement/i.test(String(e.message)) && !b.length) this.raw.exec(q)
        else throw e
      }
      return { toArray: () => rows, one: () => { if (rows.length !== 1) throw new Error('expected one row'); return rows[0] } }
    },
  }
  transactionSync<T>(fn: () => T): T { return this.raw.transaction(fn)() }
}

export class FakeOrgNamespace {
  stores = new Map<string, FakeStorage>()
  idFromName(n: string) { return n }
  get(id: string) {
    if (!this.stores.has(id)) { const s = new FakeStorage(); initOrgStorage(s as any); this.stores.set(id, s) }
    const s = this.stores.get(id)!
    return { fetch: (r: Request) => handleOrgRequest(s as any, r) }
  }
}

export function makeEnv() {
  return { CONTROL: new FakeD1() as any, ORG: new FakeOrgNamespace() as any, ENVIRONMENT: 'development' as const }
}
