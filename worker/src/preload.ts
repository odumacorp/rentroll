// Must be imported before any server module: tells server/src/db.ts not to build a schema at import time.
const g = globalThis as any
g.__RENTROLL_DEFER_SCHEMA = true
g.process ??= { env: {} }
g.process.env ??= {}
Object.assign(g.process.env, { DATA_DIR: '/tmp/rentroll', UPLOAD_DIR: '/tmp/rentroll/uploads', JWT_SECRET: 'unused-in-worker' })
export {}
