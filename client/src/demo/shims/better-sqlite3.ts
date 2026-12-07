// Minimal better-sqlite3 look-alike on top of sql.js (SQLite compiled to WASM).
declare const globalThis: any

function wrapErr(e: any) {
  const m = String(e?.message ?? e)
  if (/constraint failed/i.test(m)) e.code = 'SQLITE_CONSTRAINT'
  return e
}
const norm = (v: any) => (v === undefined ? null : typeof v === 'boolean' ? (v ? 1 : 0) : v)
// named parameters ({ id: 1 } for @id) need their prefix for sql.js
const clean = (a: any[]): any => a.length === 1 && a[0] && typeof a[0] === 'object' && !Array.isArray(a[0]) && !(a[0] instanceof Uint8Array)
  ? Object.fromEntries(Object.entries(a[0]).map(([k, v]) => ['@' + k, norm(v)]))
  : (a.length === 1 && Array.isArray(a[0]) ? a[0] : a).map(norm)

export default class Database {
  raw: any
  depth = 0
  constructor(_file?: string) { this.raw = new globalThis.__SQLJS.Database() }
  pragma(s: string) { try { this.raw.exec('PRAGMA ' + s) } catch { /* journal_mode etc. not applicable */ } }
  exec(sql: string) { try { this.raw.exec(sql) } catch (e) { throw wrapErr(e) } }
  prepare(sql: string) {
    const db = this
    const run = (...a: any[]) => {
      try {
        db.raw.run(sql, clean(a))
        const changes = db.raw.getRowsModified()
        const id = db.raw.exec('SELECT last_insert_rowid()')[0]?.values[0][0] ?? 0
        return { changes, lastInsertRowid: id }
      } catch (e) { throw wrapErr(e) }
    }
    const all = (...a: any[]) => {
      const st = db.raw.prepare(sql)
      try {
        st.bind(clean(a))
        const rows: any[] = []
        while (st.step()) rows.push(st.getAsObject())
        return rows
      } catch (e) { throw wrapErr(e) } finally { st.free() }
    }
    return { run, all, get: (...a: any[]) => all(...a)[0] }
  }
  transaction<F extends (...a: any[]) => any>(fn: F): F {
    const db = this
    return ((...args: any[]) => {
      const sp = `sp${++db.depth}`
      db.raw.exec(`SAVEPOINT ${sp}`)
      try {
        const r = fn(...args)
        db.raw.exec(`RELEASE ${sp}`)
        return r
      } catch (e) {
        db.raw.exec(`ROLLBACK TO ${sp}`); db.raw.exec(`RELEASE ${sp}`)
        throw e
      } finally { db.depth-- }
    }) as F
  }
  close() { this.raw.close() }
}
