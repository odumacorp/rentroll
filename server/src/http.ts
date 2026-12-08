import type { NextFunction, Request, RequestHandler, Response } from 'express'
import { ZodError } from 'zod'
import { db } from './db.js'

export class HttpError extends Error {
  constructor(public status: number, message: string) { super(message) }
}

export const wrap = (fn: (req: Request, res: Response) => any): RequestHandler => (req, res, next) => {
  try {
    const r = fn(req, res)
    if (r && typeof r.then === 'function') r.catch(next)
  } catch (e) { next(e) }
}

export function errorHandler(err: any, _req: Request, res: Response, _next: NextFunction) {
  if (err instanceof HttpError) return res.status(err.status).json({ error: err.message })
  if (err instanceof ZodError) {
    const msg = err.issues.map((i) => `${i.path.join('.') || 'input'}: ${i.message}`).join('; ')
    return res.status(400).json({ error: msg })
  }
  if (String(err?.code).startsWith('SQLITE_CONSTRAINT')) {
    const m = String(err.message)
    if (m.includes('payments.reference')) return res.status(409).json({ error: 'That M-Pesa transaction code has already been recorded' })
    if (m.includes('units.building_id')) return res.status(409).json({ error: 'Duplicate unit label' })
    if (m.includes('leases.unit_id')) return res.status(409).json({ error: 'This unit already has an active tenant' })
    return res.status(409).json({ error: 'Conflict: ' + m })
  }
  if (err?.message && !err.status) return res.status(400).json({ error: err.message })
  console.error(err)
  res.status(500).json({ error: 'Something went wrong' })
}

/** Load a unit only if it belongs to the signed-in landlord's building. */
export function ownedUnit(unitId: number, buildingId: number, { removed = false } = {}): any {
  const u = db.prepare('SELECT * FROM units WHERE id = ? AND building_id = ?').get(unitId, buildingId) as any
  if (!u || (u.removed_at && !removed)) throw new HttpError(404, 'Unit not found') // deleted units are read-only records
  return u
}
export function ownedBill(billId: number, buildingId: number): any {
  const b = db.prepare('SELECT b.* FROM bills b JOIN units u ON u.id = b.unit_id WHERE b.id = ? AND u.building_id = ?').get(billId, buildingId)
  if (!b) throw new HttpError(404, 'Bill not found')
  return b
}
export function ownedTenant(id: number, landlordId: number): any {
  const t = db.prepare('SELECT * FROM tenants WHERE id = ? AND landlord_id = ?').get(id, landlordId)
  if (!t) throw new HttpError(404, 'Tenant not found')
  return t
}
export const activeLease = (unitId: number): any => db.prepare('SELECT * FROM leases WHERE unit_id = ? AND active = 1').get(unitId)
