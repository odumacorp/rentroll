import { Router } from 'express'
import bcrypt from 'bcryptjs'
import { z } from 'zod'
import { db } from '../db.js'
import { clearFailures, noteFailure, requireAuth, signToken, throttled } from '../auth.js'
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
  res.json({ token: signToken(l.id), landlord: { id: l.id, name: l.name, email: l.email } })
}))

authRouter.get('/me', requireAuth, wrap((req, res) => {
  const l = db.prepare('SELECT id, name, email, phone FROM landlords WHERE id = ?').get(req.auth.landlordId)
  res.json(l)
}))

authRouter.post('/password', requireAuth, wrap((req, res) => {
  const { current, next } = z.object({ current: z.string(), next: z.string().min(8, 'Use at least 8 characters') }).parse(req.body)
  const l = db.prepare('SELECT * FROM landlords WHERE id = ?').get(req.auth.landlordId) as any
  if (!bcrypt.compareSync(current, l.password_hash)) throw new HttpError(400, 'Current password is incorrect')
  db.prepare('UPDATE landlords SET password_hash = ? WHERE id = ?').run(bcrypt.hashSync(next, 10), l.id)
  res.json({ ok: true })
}))
