// better-sqlite3 look-alike over a Durable Object's SQLite storage.
//
// SAFETY: several Durable Objects can share one isolate, and the server code keeps a module-level `db`.
// So the adapter never remembers a storage itself. It reads the storage of the organisation that is handling
// the CURRENT request from AsyncLocalStorage, and throws if there is none. Two organisations can therefore
// never share a connection, even when their requests interleave.
import { AsyncLocalStorage } from 'node:async_hooks'

export const currentOrg = new AsyncLocalStorage<DurableObjectStorage>()
const storage = (): DurableObjectStorage => {
  const s = currentOrg.getStore()
  if (!s) throw new Error('No organisation database is attached to this request')
  return s
}
const norm = (v: any) => (v === undefined ? null : typeof v === 'boolean' ? (v ? 1 : 0) : v)
const args = (a: any[]) => (a.length === 1 && Array.isArray(a[0]) ? a[0] : a).map(norm)
function wrapErr(e: any) {
  if (/constraint/i.test(String(e?.message))) e.code = 'SQLITE_CONSTRAINT'
  return e
}

export default class Database {
  constructor(_file?: string) {}
  pragma(_s: string) { /* the platform manages journal mode and foreign keys */ }
  exec(sql: string) { try { storage().sql.exec(sql).toArray() } catch (e) { throw wrapErr(e) } }
  prepare(sql: string) {
    const all = (...a: any[]) => { try { return storage().sql.exec(sql, ...args(a)).toArray() as any[] } catch (e) { throw wrapErr(e) } }
    const run = (...a: any[]) => {
      all(...a)
      const m = storage().sql.exec('SELECT changes() AS c, last_insert_rowid() AS id').one() as any
      return { changes: Number(m.c), lastInsertRowid: Number(m.id) }
    }
    return { run, all, get: (...a: any[]) => all(...a)[0] }
  }
  transaction<F extends (...a: any[]) => any>(fn: F): F {
    return ((...a: any[]) => storage().transactionSync(() => fn(...a))) as F
  }
  close() {}
}
