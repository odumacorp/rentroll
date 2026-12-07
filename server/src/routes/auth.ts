import { Router } from 'express'
import bcrypt from 'bcryptjs'
import { z } from 'zod'
import { db, tx } from '../db.js'
import { clearFailures, isAdminEmail, noteFailure, requireAuth, signToken, throttled } from '../auth.js'
import { HttpError, wrap } from '../http.js'

export const authRouter = Router()

authRouter.post('/login', wrap((req, res) => {
  const { email, password } = z.object({ email: z.string().email(), password: z.string().min(1) }).parse(req.body)
  const key = `${req.ip}|${email.toLowerCase()}`
  if (throttled(key)) throw new HttpError(429, 'Too many attempts. Try again in a few minutes.')
  const l = db.prepare('SELECT * FROM landlords WHERE email = ?').get(email.toLowerCase()) as any
  // compare even when the user is missing, to keep timing similar
  const ok = bcrypt.compareSync(password, l?.password_hash ?? '$2a$10$invalidinvalidinvalidinvalidinvalidinvalidinvalidinvali')
  if (!l || !ok) { noteFailure(key); throw new HttpError(401, 'Wrong email or password') }
  clearFailures(key)
  res.json({ token: signToken(l.id), is_admin: isAdminEmail(l.email), landlord: { id: l.id, name: l.name, email: l.email } })
}))

authRouter.get('/me', requireAuth, wrap((req, res) => {
  const l = db.prepare('SELECT id, name, email, phone FROM landlords WHERE id = ?').get(req.auth.landlordId) as any
  res.json({ ...l, is_admin: isAdminEmail(l.email) })
}))

authRouter.post('/password', requireAuth, wrap((req, res) => {
  const { current, next } = z.object({ current: z.string(), next: z.string().min(8, 'Use at least 8 characters') }).parse(req.body)
  const l = db.prepare('SELECT * FROM landlords WHERE id = ?').get(req.auth.landlordId) as any
  if (!bcrypt.compareSync(current, l.password_hash)) throw new HttpError(400, 'Current password is incorrect')
  db.prepare('UPDATE landlords SET password_hash = ? WHERE id = ?').run(bcrypt.hashSync(next, 10), l.id)
  res.json({ ok: true })
}))

export function createLandlord(name: string, email: string, password: string, property?: string, location?: string): number {
  return tx(() => {
    const lid = Number(db.prepare('INSERT INTO landlords (name, email, password_hash) VALUES (?,?,?)').run(name, email, bcrypt.hashSync(password, 10)).lastInsertRowid)
    const bid = Number(db.prepare('INSERT INTO buildings (landlord_id, name, location, landlord_display_name, landlord_email, water_rate, electricity_rate) VALUES (?,?,?,?,?,?,?)')
      .run(lid, property || `${name.split(' ')[0]}'s Apartments`, location ?? null, name, email, 150, 28).lastInsertRowid)
    const letters = 'ABCDEFGHJKLMNPQRTUVWXYZ'
    for (let f = 0; f < 3; f++) for (let i = 0; i < 4; i++)
      db.prepare('INSERT INTO units (building_id, label, floor, position, type) VALUES (?,?,?,?,?)').run(bid, `${f === 0 ? 'G' : letters[f - 1]}${i + 1}`, f, i, '1BR')
    return lid
  })
}

// Self-service sign-up: a new landlord gets their own empty property to start from.
authRouter.post('/register', wrap((req, res) => {
  const b = z.object({
    name: z.string().trim().min(2, 'Enter your name').max(80), email: z.string().trim().email().max(120),
    password: z.string().min(8, 'Use at least 8 characters').max(100),
    property: z.string().trim().max(80).optional(), location: z.string().trim().max(80).optional(),
  }).parse(req.body)
  const key = `${req.ip}|register`
  if (throttled(key)) throw new HttpError(429, 'Too many sign-ups. Try again later.')
  const email = b.email.toLowerCase()
  // on a real server the admin account comes from ADMIN_EMAIL + ADMIN_PASSWORD, never from public sign-up
  if (isAdminEmail(email) && process.env.ADMIN_SELF_REGISTER !== '1') throw new HttpError(403, 'This email is reserved')
  if (db.prepare('SELECT 1 FROM landlords WHERE email = ?').get(email)) throw new HttpError(409, 'An account with this email already exists. Try signing in.')
  noteFailure(key)
  const id = createLandlord(b.name, email, b.password, b.property, b.location)
  res.json({ token: signToken(id), is_admin: isAdminEmail(email), landlord: { id, name: b.name, email } })
}))

/** Creates (or re-syncs the password of) the admin account from ADMIN_EMAIL + ADMIN_PASSWORD. The password is never stored in code. */
export function ensureAdminAccount() {
  const email = (process.env.ADMIN_EMAIL ?? '').split(',')[0].trim().toLowerCase()
  const pw = process.env.ADMIN_PASSWORD
  if (!email || !pw) return
  if (pw.length < 8) { console.warn('ADMIN_PASSWORD must be at least 8 characters; admin account not created'); return }
  const existing = db.prepare('SELECT id, password_hash FROM landlords WHERE email = ?').get(email) as any
  if (existing) {
    // the env file is the source of truth for the admin password, so a forgotten password is fixed by editing .env and restarting
    if (!bcrypt.compareSync(pw, existing.password_hash)) { db.prepare('UPDATE landlords SET password_hash = ? WHERE id = ?').run(bcrypt.hashSync(pw, 10), existing.id); console.log(`Admin password for ${email} synced from ADMIN_PASSWORD`) }
    return
  }
  createLandlord('Site admin', email, pw, 'Admin sandbox')
  console.log(`Admin account created for ${email}`)
}
