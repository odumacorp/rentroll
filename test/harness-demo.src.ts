// Runs the in-browser demo backend (same code the GitHub Pages build ships) inside Node.
import initSqlJs from 'sql.js'
import type { Api } from './harness'
import { startDemo } from '../client/src/demo/boot'

export async function setupDemo(): Promise<Api> {
  const SQL = await (initSqlJs as any)()
  const g = globalThis as any
  g.window = g
  g.location = { href: 'http://demo.test/', origin: 'http://demo.test' }
  await startDemo(async () => SQL)
  const hdr = (token?: string | null, building?: number): Record<string, string> => ({ ...(token ? { authorization: `Bearer ${token}` } : {}), ...(building ? { 'x-building-id': String(building) } : {}) })
  const base = 'http://demo.test/api'
  return {
    adminPassword: 'pw-' + Math.random().toString(36).slice(2) + 'Qz7',
    sql: g.__demoDb,
    async call(method, p, body, o = {}) {
      const r = await fetch(base + p, { method, headers: { 'content-type': 'application/json', ...hdr(o.token, o.building) }, body: body === undefined ? undefined : JSON.stringify(body) })
      const type = r.headers.get('content-type') ?? ''
      if (!type.includes('json')) return { status: r.status, body: null, raw: new Uint8Array(await r.arrayBuffer()), type }
      return { status: r.status, body: await r.json(), type }
    },
    async upload(p, files, token) {
      const fd = new FormData()
      files.forEach((f) => fd.append('photos', new Blob([f.bytes], { type: f.type }), f.name))
      const r = await fetch(base + p, { method: 'POST', headers: hdr(token), body: fd })
      return { status: r.status, body: await r.json() }
    },
    async stop() {},
  }
}
