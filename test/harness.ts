// Test harness: talks to the real API server (default) or to the in-browser demo backend (TEST_TARGET=demo).
import { spawn, type ChildProcess } from 'node:child_process'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { createRequire } from 'node:module'

export interface Res { status: number; body: any; raw?: Uint8Array; type?: string }
export interface Api {
  call(method: string, p: string, body?: unknown, o?: { token?: string | null; building?: number }): Promise<Res>
  upload(p: string, files: { name: string; type: string; bytes: Uint8Array }[], token: string): Promise<Res>
  adminPassword: string
  sql: { prepare(s: string): { run(...a: any[]): any; get(...a: any[]): any; all(...a: any[]): any[] } }
  stop(): Promise<void>
}

const root = path.resolve(path.dirname(new URL(import.meta.url).pathname), '..')

export async function setup(): Promise<Api> {
  if (process.env.TEST_TARGET === 'demo') return (await import('./.harness-demo.mjs')).setupDemo()
  const adminPassword = 'pw-' + Math.random().toString(36).slice(2) + 'Qz7'
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'rentroll-test-'))
  const port = 4100 + Math.floor(Math.random() * 500)
  const child: ChildProcess = spawn('npx', ['tsx', 'src/index.ts'], {
    cwd: path.join(root, 'server'), env: { ...process.env, ADMIN_EMAIL: 'admin@rentroll.test', ADMIN_PASSWORD: adminPassword, PORT: String(port), DATA_DIR: dir, UPLOAD_DIR: path.join(dir, 'uploads') }, stdio: 'ignore',
  })
  const base = `http://localhost:${port}`
  for (let i = 0; i < 80; i++) {
    try { if ((await fetch(base + '/api/auth/me')).status === 401) break } catch { /* not up yet */ }
    await new Promise((r) => setTimeout(r, 250))
  }
  const req = createRequire(path.join(root, 'server', 'package.json'))
  const Database = req('better-sqlite3')
  const sql = new Database(path.join(dir, 'rentroll.db'))
  const hdr = (token?: string | null, building?: number): Record<string, string> => ({ ...(token ? { authorization: `Bearer ${token}` } : {}), ...(building ? { 'x-building-id': String(building) } : {}) })
  return {
    adminPassword, sql,
    async call(method, p, body, o = {}) {
      const r = await fetch(base + '/api' + p, { method, headers: { 'content-type': 'application/json', ...hdr(o.token, o.building) }, body: body === undefined ? undefined : JSON.stringify(body) })
      const type = r.headers.get('content-type') ?? ''
      if (!type.includes('json')) return { status: r.status, body: null, raw: new Uint8Array(await r.arrayBuffer()), type }
      return { status: r.status, body: await r.json(), type }
    },
    async upload(p, files, token) {
      const fd = new FormData()
      files.forEach((f) => fd.append('photos', new Blob([f.bytes], { type: f.type }), f.name))
      const r = await fetch(base + '/api' + p, { method: 'POST', headers: hdr(token), body: fd })
      return { status: r.status, body: await r.json() }
    },
    async stop() { sql.close(); child.kill(); fs.rmSync(dir, { recursive: true, force: true }) },
  }
}
