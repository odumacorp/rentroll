import crypto from 'node:crypto'
import fs from 'node:fs'
import path from 'node:path'
import jwt from 'jsonwebtoken'
import type { NextFunction, Request, Response } from 'express'
import { DATA_DIR, db } from './db.js'

// A stable secret: from env, or generated once and kept in the data dir.
function loadSecret(): string {
  if (process.env.JWT_SECRET) return process.env.JWT_SECRET
  const f = path.join(DATA_DIR, '.jwt-secret')
  if (fs.existsSync(f)) return fs.readFileSync(f, 'utf8')
  const s = crypto.randomBytes(48).toString('hex')
  fs.writeFileSync(f, s, { mode: 0o600 })
  return s
}
const SECRET = loadSecret()

export interface Auth { landlordId: number; buildingId: number }
declare global { namespace Express { interface Request { auth: Auth } } }

export const signToken = (landlordId: number) => jwt.sign({ sub: landlordId }, SECRET, { expiresIn: '14d' })

export function requireAuth(req: Request, res: Response, next: NextFunction) {
  // The Cloudflare host authenticates the session itself and sets req.auth before the routes run.
  if ((req as any).preAuthenticated) return next()
  const h = req.headers.authorization
  if (!h?.startsWith('Bearer ')) return res.status(401).json({ error: 'Not signed in' })
  try {
    const payload = jwt.verify(h.slice(7), SECRET) as any
    const landlordId = Number(payload.sub)
    // v1 serves one building; X-Building-Id lets a later UI switch, always checked against ownership.
    const wanted = Number(req.headers['x-building-id'])
    const b = (wanted
      ? db.prepare('SELECT id FROM buildings WHERE id = ? AND landlord_id = ?').get(wanted, landlordId)
      : db.prepare('SELECT id FROM buildings WHERE landlord_id = ? ORDER BY id LIMIT 1').get(landlordId)) as any
    if (!b) return res.status(403).json({ error: 'No building for this account' })
    req.auth = { landlordId, buildingId: b.id }
    next()
  } catch {
    res.status(401).json({ error: 'Session expired, please sign in again' })
  }
}

// naive in-memory login throttle: 8 failures / 15 min per ip+email
const fails = new Map<string, { n: number; until: number }>()
export function throttled(key: string): boolean {
  const f = fails.get(key)
  return !!f && f.n >= 8 && f.until > Date.now()
}
export function noteFailure(key: string) {
  const f = fails.get(key)
  if (!f || f.until < Date.now()) fails.set(key, { n: 1, until: Date.now() + 15 * 60_000 })
  else f.n++
}
export const clearFailures = (key: string) => fails.delete(key)

/** Admins are the comma-separated emails in ADMIN_EMAIL (nobody is admin if it is unset). */
export const isAdminEmail = (email: string) => (process.env.ADMIN_EMAIL ?? '').toLowerCase().split(',').map((x) => x.trim()).filter(Boolean).includes(String(email).toLowerCase())

export function requireAdmin(req: Request, res: Response, next: NextFunction) {
  const l = db.prepare('SELECT email FROM landlords WHERE id = ?').get(req.auth.landlordId) as any
  if (!l || !isAdminEmail(l.email)) return res.status(403).json({ error: 'Admins only' })
  next()
}

/** Admin accounts only use the admin console: they never touch landlord data (and landlords never touch admin data). */
export function blockAdmin(req: Request, res: Response, next: NextFunction) {
  if ((req as any).preAuthenticated) return next()
  const l = db.prepare('SELECT email FROM landlords WHERE id = ?').get(req.auth.landlordId) as any
  if (l && isAdminEmail(l.email)) return res.status(403).json({ error: 'Admin accounts use the admin console at /admin' })
  next()
}
