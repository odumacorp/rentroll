import { Router } from 'express'
import multer from 'multer'
import crypto from 'node:crypto'
import fs from 'node:fs'
import path from 'node:path'
import { z } from 'zod'
import { UPLOAD_DIR, db, tx } from '../db.js'
import { activeLease, HttpError, ownedUnit, wrap } from '../http.js'
import { billItems, billsForUnit, lastReadings, summariseUnit, todayStr } from '../domain.js'
import { darajaConfigured } from '../mpesa.js'
import { channelsAvailable } from '../notify.js'

export const buildingRouter = Router()

const photoUrl = (f: string | null | undefined) => (f ? `/uploads/${f}` : null)

const typePrices = (buildingId: number) => db.prepare('SELECT type, rent FROM type_prices WHERE building_id = ? ORDER BY type').all(buildingId) as { type: string; rent: number }[]
/** A unit's own price wins; otherwise the standard price for its type. */
const listPrice = (u: any, prices: { type: string; rent: number }[]) => u.price ?? prices.find((p) => p.type.toLowerCase() === u.type.toLowerCase())?.rent ?? null

function assertLabelFree(buildingId: number, label: string, unitId: number) {
  if (db.prepare('SELECT 1 FROM units WHERE building_id = ? AND label = ? COLLATE NOCASE AND id <> ?').get(buildingId, label, unitId)) {
    throw new HttpError(409, `Another unit is already called ${label}`)
  }
}

function unitList(buildingId: number) {
  const prices = typePrices(buildingId)
  const units = db.prepare('SELECT * FROM units WHERE building_id = ? ORDER BY floor, position').all(buildingId) as any[]
  return units.map((u) => {
    const lease = activeLease(u.id)
    const tenant = lease ? (db.prepare('SELECT name, phone FROM tenants WHERE id = ?').get(lease.tenant_id) as any) : null
    const cover = db.prepare('SELECT filename FROM photos WHERE unit_id = ? ORDER BY is_cover DESC, id LIMIT 1').get(u.id) as any
    const s = summariseUnit(u.id, !!lease)
    return { ...u, ...s, list_price: listPrice(u, prices), tenant_name: tenant?.name ?? null, rent: lease?.monthly_rent ?? null, cover_url: photoUrl(cover?.filename) }
  })
}

buildingRouter.get('/building', wrap((req, res) => {
  const building = db.prepare('SELECT * FROM buildings WHERE id = ?').get(req.auth.buildingId)
  res.json({
    building,
    units: unitList(req.auth.buildingId),
    type_prices: typePrices(req.auth.buildingId),
    today: todayStr(),
    config: { daraja: darajaConfigured(), ...channelsAvailable() },
  })
}))

const settings = z.object({
  name: z.string().min(1), location: z.string().nullish(), address: z.string().nullish(),
  landlord_display_name: z.string().nullish(), landlord_phone: z.string().nullish(), landlord_email: z.string().nullish(),
  payment_instructions: z.string().nullish(),
  due_day: z.number().int().min(1).max(28), water_rate: z.number().min(0), electricity_rate: z.number().min(0),
  mpesa_enabled: z.boolean(), mpesa_shortcode: z.string().nullish(), mpesa_account_hint: z.string().nullish(),
})
buildingRouter.put('/building', wrap((req, res) => {
  const s = settings.parse(req.body)
  db.prepare(`UPDATE buildings SET name=?, location=?, address=?, landlord_display_name=?, landlord_phone=?, landlord_email=?, payment_instructions=?,
    due_day=?, water_rate=?, electricity_rate=?, mpesa_enabled=?, mpesa_shortcode=?, mpesa_account_hint=? WHERE id=?`)
    .run(s.name, s.location ?? null, s.address ?? null, s.landlord_display_name ?? null, s.landlord_phone ?? null, s.landlord_email ?? null, s.payment_instructions ?? null,
      s.due_day, s.water_rate, s.electricity_rate, s.mpesa_enabled ? 1 : 0, s.mpesa_shortcode ?? null, s.mpesa_account_hint ?? null, req.auth.buildingId)
  res.json({ ok: true })
}))

// Layout: floors[0] is the ground/bottom floor; each floor is an ordered list of unit labels.
buildingRouter.put('/building/layout', wrap((req, res) => {
  const { floors } = z.object({ floors: z.array(z.array(z.string().trim().min(1).max(12)).min(1, 'Every floor needs at least one unit')).min(1).max(30) }).parse(req.body)
  const all = floors.flat()
  if (all.length > 300) throw new HttpError(400, 'Too many units')
  const dupes = all.filter((l, i) => all.findIndex((x) => x.toLowerCase() === l.toLowerCase()) !== i)
  if (dupes.length) throw new HttpError(400, `Duplicate unit labels: ${[...new Set(dupes)].join(', ')}`)
  const bid = req.auth.buildingId
  tx(() => {
    const existing = db.prepare('SELECT * FROM units WHERE building_id = ?').all(bid) as any[]
    const byLabel = new Map(existing.map((u) => [u.label.toLowerCase(), u]))
    const keep = new Set(all.map((l) => l.toLowerCase()))
    const blocked: string[] = []
    for (const u of existing) {
      if (keep.has(u.label.toLowerCase())) continue
      const hist = db.prepare('SELECT (SELECT COUNT(*) FROM leases WHERE unit_id=@id) + (SELECT COUNT(*) FROM bills WHERE unit_id=@id) n').get({ id: u.id }) as any
      if (hist.n > 0) blocked.push(u.label)
      else {
        for (const p of db.prepare('SELECT filename FROM photos WHERE unit_id = ?').all(u.id) as any[]) fs.rmSync(path.join(UPLOAD_DIR, p.filename), { force: true })
        db.prepare('DELETE FROM units WHERE id = ?').run(u.id)
      }
    }
    if (blocked.length) throw new HttpError(409, `Can't remove ${blocked.join(', ')}: they have tenant or billing history. Keep them, or rename instead.`)
    floors.forEach((labels, floor) => labels.forEach((label, position) => {
      const u = byLabel.get(label.toLowerCase())
      if (u) db.prepare('UPDATE units SET floor = ?, position = ?, label = ? WHERE id = ?').run(floor, position, label, u.id)
      else db.prepare('INSERT INTO units (building_id, label, floor, position) VALUES (?,?,?,?)').run(bid, label, floor, position)
    }))
  })
  res.json({ units: unitList(bid) })
}))

// ---------- unit detail ----------

function unitDetail(unitId: number, buildingId: number) {
  const unit = ownedUnit(unitId, buildingId)
  const building = db.prepare('SELECT * FROM buildings WHERE id = ?').get(buildingId) as any
  const lease = activeLease(unitId)
  const tenant = lease ? db.prepare('SELECT * FROM tenants WHERE id = ?').get(lease.tenant_id) : null
  const summary = summariseUnit(unitId, !!lease)
  const photos = (db.prepare('SELECT * FROM photos WHERE unit_id = ? ORDER BY is_cover DESC, id').all(unitId) as any[]).map((p) => ({ ...p, url: photoUrl(p.filename) }))
  const bills = billsForUnit(unitId).map((b) => ({ ...b, items: billItems(b.id) }))
  const payments = db.prepare(`SELECT p.*, b.period FROM payments p LEFT JOIN bills b ON b.id = p.bill_id WHERE p.unit_id = ? ORDER BY p.paid_at DESC, p.id DESC`).all(unitId)
  const past = db.prepare(`SELECT l.*, t.name tenant_name FROM leases l JOIN tenants t ON t.id = l.tenant_id WHERE l.unit_id = ? AND l.active = 0 ORDER BY l.id DESC`).all(unitId)
  const prices = typePrices(buildingId)
  const standard_price = listPrice({ ...unit, price: null }, prices)
  return { unit, standard_price, list_price: listPrice(unit, prices), lease, tenant, summary, photos, bills, payments, past_leases: past, last_readings: lastReadings(unitId), rates: { water: building.water_rate, electricity: building.electricity_rate } }
}

buildingRouter.get('/units/:id', wrap((req, res) => res.json(unitDetail(Number(req.params.id), req.auth.buildingId))))

const unitBody = z.object({
  label: z.string().trim().min(1).max(12), type: z.string().min(1).max(30), size_sqm: z.number().min(0).nullish(), notes: z.string().nullish(),
  wing: z.enum(['N', 'E', 'S', 'W']).nullish(), price: z.number().min(0).nullish(),
  water_mode: z.enum(['metered', 'flat', 'none']), water_flat: z.number().min(0),
  elec_mode: z.enum(['metered', 'flat', 'token', 'none']), elec_flat: z.number().min(0),
})
buildingRouter.put('/units/:id', wrap((req, res) => {
  const u = ownedUnit(Number(req.params.id), req.auth.buildingId)
  const b = unitBody.parse(req.body)
  assertLabelFree(req.auth.buildingId, b.label, u.id)
  const price = b.price === undefined ? u.price : b.price // omitted keeps it, null clears it
  db.prepare('UPDATE units SET label=?, type=?, size_sqm=?, notes=?, wing=?, price=?, water_mode=?, water_flat=?, elec_mode=?, elec_flat=? WHERE id=?')
    .run(b.label, b.type, b.size_sqm ?? null, b.notes ?? null, b.wing ?? null, price ?? null, b.water_mode, b.water_flat, b.elec_mode, b.elec_flat, u.id)
  res.json(unitDetail(u.id, req.auth.buildingId))
}))

// ---------- names & prices, edited together ----------

buildingRouter.put('/building/pricing', wrap((req, res) => {
  const body = z.object({
    type_prices: z.array(z.object({ type: z.string().trim().min(1).max(30), rent: z.number().min(0).nullable() })).max(100).optional(),
    units: z.array(z.object({ id: z.number().int(), label: z.string().trim().min(1).max(12), type: z.string().trim().min(1).max(30), price: z.number().min(0).nullable() })).max(300).optional(),
  }).parse(req.body)
  const bid = req.auth.buildingId
  tx(() => {
    for (const p of body.type_prices ?? []) {
      db.prepare('DELETE FROM type_prices WHERE building_id = ? AND type = ?').run(bid, p.type)
      if (p.rent !== null) db.prepare('INSERT INTO type_prices (building_id, type, rent) VALUES (?,?,?)').run(bid, p.type, p.rent)
    }
    const edits = new Map((body.units ?? []).map((u) => [u.id, u]))
    if (!edits.size) return
    const existing = db.prepare('SELECT id, label FROM units WHERE building_id = ?').all(bid) as { id: number; label: string }[]
    for (const id of edits.keys()) if (!existing.some((u) => u.id === id)) throw new HttpError(404, 'Unit not found')
    const names = existing.map((u) => (edits.get(u.id)?.label ?? u.label).toLowerCase())
    const dupe = names.find((n, i) => names.indexOf(n) !== i)
    if (dupe) throw new HttpError(409, `Two units would both be called ${dupe.toUpperCase()}`)
    // park the labels first so units can swap names without tripping the unique constraint
    for (const id of edits.keys()) db.prepare('UPDATE units SET label = ? WHERE id = ?').run(`~${id}`, id)
    for (const u of edits.values()) db.prepare('UPDATE units SET label = ?, type = ?, price = ? WHERE id = ?').run(u.label, u.type, u.price, u.id)
  })
  res.json({ units: unitList(bid), type_prices: typePrices(bid) })
}))

// ---------- photos ----------

const upload = multer({
  storage: multer.diskStorage({
    destination: UPLOAD_DIR,
    filename: (_req, file, cb) => cb(null, crypto.randomUUID() + ({ 'image/jpeg': '.jpg', 'image/png': '.png', 'image/webp': '.webp', 'image/gif': '.gif' } as any)[file.mimetype]),
  }),
  limits: { fileSize: 12 * 1024 * 1024, files: 12 },
  fileFilter: (_req, file, cb) => cb(null, ['image/jpeg', 'image/png', 'image/webp', 'image/gif'].includes(file.mimetype)),
})

buildingRouter.post('/units/:id/photos', upload.array('photos', 12), wrap((req, res) => {
  const u = ownedUnit(Number(req.params.id), req.auth.buildingId)
  const files = (req.files as Express.Multer.File[]) ?? []
  if (!files.length) throw new HttpError(400, 'No valid images received (JPG, PNG, WebP or GIF up to 12 MB)')
  const hasCover = db.prepare('SELECT 1 FROM photos WHERE unit_id = ? AND is_cover = 1').get(u.id)
  files.forEach((f, i) => db.prepare('INSERT INTO photos (unit_id, filename, caption, is_cover) VALUES (?,?,?,?)').run(u.id, f.filename, null, !hasCover && i === 0 ? 1 : 0))
  res.json(unitDetail(u.id, req.auth.buildingId))
}))

function ownedPhoto(id: number, buildingId: number): any {
  const p = db.prepare('SELECT p.* FROM photos p JOIN units u ON u.id = p.unit_id WHERE p.id = ? AND u.building_id = ?').get(id, buildingId)
  if (!p) throw new HttpError(404, 'Photo not found')
  return p
}
buildingRouter.patch('/photos/:id', wrap((req, res) => {
  const p = ownedPhoto(Number(req.params.id), req.auth.buildingId)
  const b = z.object({ caption: z.string().nullish(), is_cover: z.boolean().optional() }).parse(req.body)
  tx(() => {
    if (b.caption !== undefined) db.prepare('UPDATE photos SET caption = ? WHERE id = ?').run(b.caption, p.id)
    if (b.is_cover) { db.prepare('UPDATE photos SET is_cover = 0 WHERE unit_id = ?').run(p.unit_id); db.prepare('UPDATE photos SET is_cover = 1 WHERE id = ?').run(p.id) }
  })
  res.json(unitDetail(p.unit_id, req.auth.buildingId))
}))
buildingRouter.delete('/photos/:id', wrap((req, res) => {
  const p = ownedPhoto(Number(req.params.id), req.auth.buildingId)
  db.prepare('DELETE FROM photos WHERE id = ?').run(p.id)
  fs.rmSync(path.join(UPLOAD_DIR, p.filename), { force: true })
  if (p.is_cover) db.prepare('UPDATE photos SET is_cover = 1 WHERE id = (SELECT id FROM photos WHERE unit_id = ? ORDER BY id LIMIT 1)').run(p.unit_id)
  res.json(unitDetail(p.unit_id, req.auth.buildingId))
}))

// ---------- plot design (3D style) ----------

const rect = z.tuple([z.number().int().min(0).max(1000), z.number().int().min(0).max(1000), z.number().int().min(1).max(1000), z.number().int().min(1).max(1000)])
const designSchema = z.object({
  template: z.enum(['stack', 'wings', 'blueprint']),
  preset: z.string().max(30).optional(),
  sides: z.object({ N: z.boolean(), E: z.boolean(), S: z.boolean(), W: z.boolean() }),
  palette: z.enum(['brick', 'white', 'sand', 'slate']),
  balconies: z.boolean(), roofFeatures: z.boolean(), wall: z.boolean(), garden: z.boolean(),
  gate: z.enum(['N', 'E', 'S', 'W']), extra: z.number().min(0).max(10),
  blueprint: z.object({
    close: z.number().int().min(0).max(8).optional(),
    w: z.number().int().min(1).max(1000), h: z.number().int().min(1).max(1000),
    walls: z.array(rect).max(6000),
    rooms: z.array(z.object({ id: z.number().int(), rects: z.array(rect).max(400), cx: z.number(), cy: z.number(), area: z.number(), slot: z.number().int().min(-1).max(500) })).max(300),
  }).nullish(),
})
buildingRouter.put('/building/design', wrap((req, res) => {
  const { design } = z.object({ design: designSchema }).parse(req.body)
  if (design.template === 'wings' && !Object.values(design.sides).some(Boolean)) throw new HttpError(400, 'Choose at least one side for the building')
  if (design.template === 'blueprint' && !design.blueprint?.rooms.length) throw new HttpError(400, 'Upload a blueprint with at least one room first')
  db.prepare('UPDATE buildings SET design = ? WHERE id = ?').run(JSON.stringify(design), req.auth.buildingId)
  res.json({ ok: true })
}))

// ---------- add / remove units ----------

buildingRouter.post('/units', wrap((req, res) => {
  const b = z.object({
    kind: z.enum(['apartment', 'shop']), count: z.number().int().min(1).max(30), floor: z.number().int().min(0).max(40),
    type: z.string().min(1).max(30).optional(), size_sqm: z.number().min(0).nullish(), wing: z.enum(['N', 'E', 'S', 'W']).nullish(),
  }).parse(req.body)
  const bid = req.auth.buildingId
  const total = (db.prepare('SELECT COUNT(*) n FROM units WHERE building_id = ?').get(bid) as any).n
  if (total + b.count > 300) throw new HttpError(400, 'A building can have at most 300 units')
  const letters = 'ABCDEFGHJKLMNPQRTUVWXYZ'
  const created = tx(() => {
    const onFloor = db.prepare('SELECT label, position FROM units WHERE building_id = ? AND floor = ?').all(bid, b.floor) as any[]
    // keep the floor's existing label prefix (G, A, B…); shops on an empty floor use S
    const prefixOf = (l: string) => l.replace(/\d+$/, '')
    let prefix = onFloor.length ? prefixOf(onFloor[0].label) : b.kind === 'shop' ? 'S' : b.floor === 0 ? 'G' : letters[(b.floor - 1) % letters.length]
    if (!prefix) prefix = b.kind === 'shop' ? 'S' : 'U'
    let n = onFloor.reduce((m, u) => (prefixOf(u.label) === prefix ? Math.max(m, parseInt(u.label.slice(prefix.length)) || 0) : m), 0)
    let pos = onFloor.reduce((m, u) => Math.max(m, u.position + 1), 0)
    const type = b.type ?? (b.kind === 'shop' ? 'Shop' : '1BR')
    const out: string[] = []
    for (let i = 0; i < b.count; i++) {
      let label: string
      do { label = `${prefix}${++n}` } while (db.prepare('SELECT 1 FROM units WHERE building_id = ? AND label = ? COLLATE NOCASE').get(bid, label))
      db.prepare(`INSERT INTO units (building_id, label, floor, position, type, size_sqm, wing, water_mode, elec_mode) VALUES (?,?,?,?,?,?,?,?,?)`)
        .run(bid, label, b.floor, pos++, type, b.size_sqm ?? null, b.wing ?? null, 'metered', 'metered')
      out.push(label)
    }
    return out
  })
  res.json({ created, units: unitList(bid) })
}))

buildingRouter.delete('/units/:id', wrap((req, res) => {
  const u = ownedUnit(Number(req.params.id), req.auth.buildingId)
  const hist = db.prepare('SELECT (SELECT COUNT(*) FROM leases WHERE unit_id=@id) + (SELECT COUNT(*) FROM bills WHERE unit_id=@id) n').get({ id: u.id }) as any
  if (hist.n > 0) throw new HttpError(409, 'This unit has tenant or billing history and cannot be deleted.')
  for (const p of db.prepare('SELECT filename FROM photos WHERE unit_id = ?').all(u.id) as any[]) fs.rmSync(path.join(UPLOAD_DIR, p.filename), { force: true })
  db.prepare('DELETE FROM units WHERE id = ?').run(u.id)
  res.json({ ok: true })
}))
