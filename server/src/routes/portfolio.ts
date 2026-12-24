import { PROPERTY_COLORS, validIcon } from '../propertyIcons.js'
import { Router } from 'express'
import fs from 'node:fs'
import path from 'node:path'
import { z } from 'zod'
import { UPLOAD_DIR, db, tx } from '../db.js'
import { HttpError, wrap } from '../http.js'
import { billsForUnit, round2 } from '../domain.js'

export const portfolioRouter = Router()

function stats(buildingId: number) {
  const units = db.prepare('SELECT id FROM units WHERE building_id = ? AND removed_at IS NULL').all(buildingId) as any[]
  let occupied = 0, outstanding = 0, overdueUnits = 0, rent = 0
  for (const u of units) {
    const lease = db.prepare('SELECT monthly_rent FROM leases WHERE unit_id = ? AND active = 1').get(u.id) as any
    if (lease) { occupied++; rent += lease.monthly_rent }
    const open = billsForUnit(u.id).filter((b) => b.balance > 0)
    outstanding += open.reduce((s, b) => s + b.balance, 0)
    if (open.some((b) => b.status === 'overdue')) overdueUnits++
  }
  return { units: units.length, occupied, occupancy: units.length ? occupied / units.length : 0, outstanding: round2(outstanding), arrears_units: overdueUnits, expected_rent: round2(rent) }
}

portfolioRouter.get('/buildings', wrap((req, res) => {
  const rows = db.prepare('SELECT id, name, location, address, currency, icon, icon_color FROM buildings WHERE landlord_id = ? ORDER BY id').all(req.auth.landlordId) as any[]
  res.json({ current: req.auth.buildingId, buildings: rows.map((b) => ({ ...b, ...stats(b.id) })) })
}))

portfolioRouter.post('/buildings', wrap((req, res) => {
  const b = z.object({
    name: z.string().trim().min(1).max(80), location: z.string().trim().max(80).nullish(), address: z.string().trim().max(160).nullish(),
    currency: z.string().trim().min(3).max(3).default('KES'),
    floors: z.number().int().min(1).max(30).default(1), per_floor: z.number().int().min(1).max(30).default(4),
    // optional floor-by-floor plan: which kinds of unit, and how many of each, on every floor (replaces floors/per_floor)
    layout: z.array(z.object({
      floor: z.number().int().min(0).max(40),
      units: z.array(z.object({ type: z.string().trim().min(1).max(30), count: z.number().int().min(1).max(30) })).min(1).max(12),
    })).min(1).max(31).optional(),
    copy_from_current: z.boolean().default(false),
    icon: z.string().refine(validIcon, 'Choose an icon or upload a PNG, JPEG or WebP picture (small)').nullish(), icon_color: z.enum(PROPERTY_COLORS as [string, ...string[]]).nullish(),
  }).parse(req.body)
  if (b.layout) {
    if (new Set(b.layout.map((f) => f.floor)).size !== b.layout.length) throw new HttpError(400, 'A floor is listed twice')
    for (const f of b.layout) if (f.units.reduce((n, u) => n + u.count, 0) > 30) throw new HttpError(400, `Floor ${f.floor} has more than 30 units`)
    if (b.layout.reduce((n, f) => n + f.units.reduce((m, u) => m + u.count, 0), 0) > 300) throw new HttpError(400, 'A property can have at most 300 units')
  }
  const id = tx(() => {
    const src = b.copy_from_current ? (db.prepare('SELECT * FROM buildings WHERE id = ?').get(req.auth.buildingId) as any) : null
    const bid = Number(db.prepare(`INSERT INTO buildings (landlord_id, name, location, address, currency, landlord_display_name, landlord_phone, landlord_email, payment_instructions, due_day, water_rate, electricity_rate, mpesa_enabled, mpesa_shortcode, mpesa_account_hint)
      VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)`).run(
      req.auth.landlordId, b.name, b.location ?? null, b.address ?? null, b.currency.toUpperCase(),
      src?.landlord_display_name ?? null, src?.landlord_phone ?? null, src?.landlord_email ?? null, src?.payment_instructions ?? null,
      src?.due_day ?? 5, src?.water_rate ?? 0, src?.electricity_rate ?? 0, src?.mpesa_enabled ?? 1, src?.mpesa_shortcode ?? null, src?.mpesa_account_hint ?? 'unit').lastInsertRowid)
    if (b.icon || b.icon_color) db.prepare('UPDATE buildings SET icon = ?, icon_color = ? WHERE id = ?').run(b.icon ?? null, b.icon_color ?? null, bid)
    if (src) db.prepare('INSERT INTO type_prices (building_id, type, rent) SELECT ?, type, rent FROM type_prices WHERE building_id = ?').run(bid, src.id)
    const letters = 'ABCDEFGHJKLMNPQRTUVWXYZ'
    const plan = b.layout
      ? [...b.layout].sort((x, y) => x.floor - y.floor).map((f) => ({ floor: f.floor, types: f.units.flatMap((u) => Array.from({ length: u.count }, () => u.type)) }))
      : Array.from({ length: b.floors }, (_, f) => ({ floor: f, types: Array.from({ length: b.per_floor }, () => '1BR') }))
    let shopN = 0 // shops are numbered S1, S2… across the whole property, like shops added later
    for (const f of plan) {
      let n = 0
      f.types.forEach((type, i) => {
        const label = type.toLowerCase() === 'shop' ? `S${++shopN}` : `${f.floor === 0 ? 'G' : letters[(f.floor - 1) % letters.length]}${++n}`
        db.prepare('INSERT INTO units (building_id, label, floor, position, type) VALUES (?,?,?,?,?)').run(bid, label, f.floor, i, type)
      })
    }
    return bid
  })
  res.json({ id })
}))

portfolioRouter.delete('/buildings/:id', wrap((req, res) => {
  const id = Number(req.params.id)
  const own = db.prepare('SELECT id FROM buildings WHERE id = ? AND landlord_id = ?').get(id, req.auth.landlordId)
  if (!own) throw new HttpError(404, 'Property not found')
  if ((db.prepare('SELECT COUNT(*) n FROM buildings WHERE landlord_id = ?').get(req.auth.landlordId) as any).n < 2) throw new HttpError(409, 'You need at least one property.')
  const hist = db.prepare('SELECT (SELECT COUNT(*) FROM leases l JOIN units u ON u.id = l.unit_id WHERE u.building_id = @id) + (SELECT COUNT(*) FROM bills b JOIN units u ON u.id = b.unit_id WHERE u.building_id = @id) n').get({ id }) as any
  if (hist.n > 0) throw new HttpError(409, 'This property has tenant or billing history and cannot be deleted.')
  for (const p of db.prepare('SELECT p.filename FROM photos p JOIN units u ON u.id = p.unit_id WHERE u.building_id = ?').all(id) as any[]) fs.rmSync(path.join(UPLOAD_DIR, p.filename), { force: true })
  db.prepare('DELETE FROM buildings WHERE id = ?').run(id)
  res.json({ ok: true })
}))
