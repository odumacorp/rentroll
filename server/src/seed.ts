import bcrypt from 'bcryptjs'
import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { UPLOAD_DIR, db, tx } from './db.js'
import { addDays, draftToItems, insertBill, todayStr, type BillDraft } from './domain.js'

// All people, phone numbers and IDs below are made up for demo purposes.

function rng(seed: number) {
  return () => {
    seed |= 0; seed = (seed + 0x6d2b79f5) | 0
    let t = Math.imul(seed ^ (seed >>> 15), 1 | seed)
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296
  }
}

type Scenario = 'paid' | 'yellow' | 'partial' | 'overdue1' | 'overdue2' | 'overdue3' | 'vacant'
interface Spec { label: string; floor: number; type: string; size: number; rent: number; scenario: Scenario; tenant?: string; water: 'metered' | 'flat'; elec: 'metered' | 'flat' | 'token' }

const SPECS: Spec[] = [
  // ground floor
  { label: 'G1', floor: 0, type: 'Shop', size: 28, rent: 25000, scenario: 'paid', tenant: 'Wanjiru Hair & Beauty', water: 'metered', elec: 'metered' },
  { label: 'G2', floor: 0, type: 'Shop', size: 34, rent: 32000, scenario: 'overdue2', tenant: 'Kamau General Store', water: 'metered', elec: 'metered' },
  { label: 'G3', floor: 0, type: 'Bedsitter', size: 16, rent: 7500, scenario: 'vacant', water: 'flat', elec: 'token' },
  { label: 'G4', floor: 0, type: 'Bedsitter', size: 16, rent: 7500, scenario: 'paid', tenant: 'Brian Otieno', water: 'flat', elec: 'token' },
  // first floor
  { label: 'A1', floor: 1, type: '1BR', size: 42, rent: 15000, scenario: 'paid', tenant: 'Grace Achieng', water: 'metered', elec: 'metered' },
  { label: 'A2', floor: 1, type: '1BR', size: 42, rent: 15000, scenario: 'yellow', tenant: 'Peter Mwangi', water: 'metered', elec: 'metered' },
  { label: 'A3', floor: 1, type: '1BR', size: 44, rent: 16000, scenario: 'overdue3', tenant: 'Samuel Kiptoo', water: 'metered', elec: 'metered' },
  { label: 'A4', floor: 1, type: '1BR', size: 42, rent: 15000, scenario: 'vacant', water: 'metered', elec: 'metered' },
  // second floor
  { label: 'B1', floor: 2, type: '2BR', size: 68, rent: 24000, scenario: 'partial', tenant: 'Faith Njeri', water: 'metered', elec: 'metered' },
  { label: 'B2', floor: 2, type: '2BR', size: 68, rent: 24000, scenario: 'paid', tenant: 'Hassan Abdi', water: 'metered', elec: 'metered' },
  { label: 'B3', floor: 2, type: '2BR', size: 70, rent: 25000, scenario: 'overdue1', tenant: 'Mercy Wambui', water: 'metered', elec: 'metered' },
  { label: 'B4', floor: 2, type: '2BR', size: 68, rent: 24000, scenario: 'paid', tenant: 'Daniel Omondi', water: 'metered', elec: 'metered' },
  // third floor
  { label: 'C1', floor: 3, type: '2BR', size: 72, rent: 26000, scenario: 'paid', tenant: 'Lucy Chebet', water: 'metered', elec: 'flat' },
  { label: 'C2', floor: 3, type: '2BR', size: 72, rent: 26000, scenario: 'vacant', water: 'metered', elec: 'flat' },
  { label: 'C3', floor: 3, type: '1BR', size: 46, rent: 16500, scenario: 'yellow', tenant: 'Joseph Karanja', water: 'metered', elec: 'metered' },
  { label: 'C4', floor: 3, type: '1BR', size: 46, rent: 16500, scenario: 'overdue1', tenant: 'Esther Muthoni', water: 'metered', elec: 'metered' },
]

const mpesaCode = (r: () => number) => {
  const c = 'ABCDEFGHJKLMNPQRSTUVWXYZ0123456789'
  return 'S' + Array.from({ length: 9 }, () => c[Math.floor(r() * c.length)]).join('')
}

function monthKey(offset: number): string {
  const n = new Date()
  const d = new Date(n.getFullYear(), n.getMonth() + offset, 1)
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}`
}

const PHOTO_THEMES: [string, string, string][] = [
  ['Living room', '#cbd5e1', '#94a3b8'], ['Bedroom', '#fde68a', '#f59e0b'], ['Kitchen', '#bbf7d0', '#22c55e'],
  ['Water meter', '#bae6fd', '#0ea5e9'], ['Electricity meter', '#fecaca', '#ef4444'], ['Balcony', '#ddd6fe', '#8b5cf6'],
]
function writePlaceholder(title: string, label: string, c1: string, c2: string): string {
  const name = `seed-${label}-${title.toLowerCase().replace(/\W+/g, '-')}.svg`
  const svg = `<svg xmlns="http://www.w3.org/2000/svg" width="800" height="560" viewBox="0 0 800 560"><defs><linearGradient id="g" x1="0" y1="0" x2="1" y2="1"><stop offset="0" stop-color="${c1}"/><stop offset="1" stop-color="${c2}"/></linearGradient></defs><rect width="800" height="560" fill="url(#g)"/><rect x="60" y="330" width="680" height="170" rx="10" fill="rgba(255,255,255,.35)"/><rect x="120" y="90" width="220" height="170" rx="6" fill="rgba(255,255,255,.5)"/><text x="400" y="500" font-family="sans-serif" font-size="44" font-weight="700" fill="rgba(15,23,42,.75)" text-anchor="middle">Unit ${label} · ${title}</text></svg>`
  fs.writeFileSync(path.join(UPLOAD_DIR, name), svg)
  return name
}


const SPECS2: Spec[] = [
  { label: 'G1', floor: 0, type: 'Shop', size: 30, rent: 40000, scenario: 'paid', tenant: 'Baraka Pharmacy', water: 'metered', elec: 'metered' },
  { label: 'G2', floor: 0, type: 'Shop', size: 26, rent: 32000, scenario: 'overdue1', tenant: 'Coast Cyber & Print', water: 'metered', elec: 'metered' },
  { label: 'G3', floor: 0, type: 'Bedsitter', size: 18, rent: 9000, scenario: 'vacant', water: 'flat', elec: 'token' },
  { label: 'A1', floor: 1, type: '2BR', size: 70, rent: 38000, scenario: 'paid', tenant: 'Amina Said', water: 'metered', elec: 'metered' },
  { label: 'A2', floor: 1, type: '2BR', size: 70, rent: 38000, scenario: 'yellow', tenant: 'Kevin Mutua', water: 'metered', elec: 'metered' },
  { label: 'A3', floor: 1, type: '1BR', size: 48, rent: 24000, scenario: 'overdue2', tenant: 'Zawadi Mwanzia', water: 'metered', elec: 'metered' },
]

const BUILDINGS = [
  {
    name: 'Mwangaza Apartments', location: 'Kilimani, Nairobi', address: 'Kijani Road, Kilimani, Nairobi', company: 'Mwangaza Apartments Ltd', phone: '0700 000 000',
    payment: 'Bank: Example Bank, A/C 0123456789 (Mwangaza Apartments Ltd). Please send your M-Pesa/bank confirmation to the number above.',
    dueDay: 5, water: 150, elec: 28, shortcode: '123456', specs: SPECS, tag: '',
    gallery: { A2: [0, 1, 3], B1: [0, 1, 2, 4], G3: [0, 5], C2: [0, 1, 2], A4: [0, 2] } as Record<string, number[]>,
  },
  {
    name: 'Pwani Court', location: 'Nyali, Mombasa', address: 'Links Road, Nyali, Mombasa', company: 'Pwani Court Properties', phone: '0700 000 050',
    payment: 'M-Pesa Till 987654 (Pwani Court). Send the confirmation SMS to 0700 000 050.',
    dueDay: 1, water: 120, elec: 32, shortcode: '987654', specs: SPECS2, tag: 'P-',
    gallery: { A1: [0, 1], G3: [0, 2] } as Record<string, number[]>,
  },
]

export function seed(reset = false) {
  if (reset) {
    db.pragma('foreign_keys = OFF')
    for (const t of ['messages', 'mpesa_requests', 'payments', 'bill_items', 'bills', 'photos', 'leases', 'tenants', 'tenant_groups', 'type_prices', 'units', 'buildings', 'landlords']) db.exec(`DELETE FROM ${t}`)
    db.exec("DELETE FROM sqlite_sequence")
    db.pragma('foreign_keys = ON')
  }
  const r = rng(42)
  const today = todayStr()

  tx(() => {
    const landlordId = Number(db.prepare('INSERT INTO landlords (name, email, phone, password_hash) VALUES (?,?,?,?)')
      .run('Demo Landlord', 'demo@rentroll.test', '0700 000 000', bcrypt.hashSync('demo1234', 10)).lastInsertRowid)
    const grp = (name: string, color: string) => Number(db.prepare('INSERT INTO tenant_groups (landlord_id, name, color) VALUES (?,?,?)').run(landlordId, name, color).lastInsertRowid)
    const G = { shops: grp('Shops', '#0ea5e9'), watch: grp('Watch list', '#dc2626'), longterm: grp('Long-term', '#16a34a') }
    let n = 0
    for (const B of BUILDINGS) {
    const buildingId = Number(db.prepare(`INSERT INTO buildings
      (landlord_id, name, location, address, landlord_display_name, landlord_phone, landlord_email, payment_instructions, due_day, water_rate, electricity_rate, mpesa_enabled, mpesa_shortcode, mpesa_account_hint)
      VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?)`).run(
      landlordId, B.name, B.location, B.address, B.company, B.phone, 'demo@rentroll.test', B.payment, B.dueDay, B.water, B.elec, 1, B.shortcode, 'unit').lastInsertRowid)

    const unitIds = new Map<string, number>()
    const positions = new Map<number, number>()
    for (const s of B.specs) {
      const pos = positions.get(s.floor) ?? 0; positions.set(s.floor, pos + 1)
      const id = Number(db.prepare('INSERT INTO units (building_id, label, floor, position, type, size_sqm, water_mode, water_flat, elec_mode, elec_flat) VALUES (?,?,?,?,?,?,?,?,?,?)')
        .run(buildingId, s.label, s.floor, pos, s.type, s.size, s.water, s.water === 'flat' ? 400 : 0, s.elec, s.elec === 'token' ? 1000 : s.elec === 'flat' ? 1500 : 0).lastInsertRowid)
      unitIds.set(s.label, id)
    }
    // standard price per type: the first unit of each type sets it
    for (const s of new Map([...B.specs].reverse().map((x) => [x.type, x])).values()) {
      db.prepare('INSERT INTO type_prices (building_id, type, rent) VALUES (?,?,?)').run(buildingId, s.type, s.rent)
    }

    for (const s of B.specs) {
      if (s.scenario === 'vacant') continue
      n++
      const unitId = unitIds.get(s.label)!
      const gid = s.type === 'Shop' ? G.shops : s.scenario.startsWith('overdue') ? G.watch : n % 3 === 0 ? G.longterm : null
      const tenantId = Number(db.prepare('INSERT INTO tenants (landlord_id, name, phone, email, national_id, group_id) VALUES (?,?,?,?,?,?)')
        .run(landlordId, s.tenant!, `0700 000 ${String(100 + n).padStart(3, '0')}`, `tenant${n}@example.com`, String(10000000 + n * 1111), gid).lastInsertRowid)
      const startOffset = -(4 + Math.floor(r() * 18))
      const leaseId = Number(db.prepare('INSERT INTO leases (unit_id, tenant_id, start_date, end_date, monthly_rent, deposit) VALUES (?,?,?,?,?,?)')
        .run(unitId, tenantId, `${monthKey(startOffset)}-01`, `${monthKey(startOffset + 12 * (1 + Math.floor(r() * 2)))}-28`, s.rent, s.rent).lastInsertRowid)

      // How many of the most recent bills stay unpaid
      const unpaidCount = { paid: 0, yellow: 1, partial: 1, overdue1: 1, overdue2: 2, overdue3: 3, vacant: 0 }[s.scenario]
      let wPrev = 100 + n * 37, ePrev = 1000 + n * 91
      for (let off = -3; off <= 0; off++) {
        const period = monthKey(off)
        const wUse = 5 + Math.floor(r() * 14), eUse = 70 + Math.floor(r() * 190)
        const draft: BillDraft = {
          unit_id: unitId, rent: s.rent,
          water: s.water === 'metered' ? { mode: 'metered', prev: wPrev, curr: wPrev + wUse, rate: B.water } : { mode: 'flat', flat: 400 },
          electricity: s.elec === 'metered' ? { mode: 'metered', prev: ePrev, curr: ePrev + eUse, rate: B.elec } : s.elec === 'flat' ? { mode: 'flat', flat: 1500 } : { mode: 'token', flat: 1000 },
          custom: off === -1 && s.label === 'A1' ? [{ description: 'Garbage collection', amount: 300 }] : [],
        }
        wPrev += wUse; ePrev += eUse
        const monthsFromEnd = -off // 0 = current month
        const isUnpaid = monthsFromEnd < unpaidCount
        const first = `${period}-01`
        let issue = first, due = `${period}-05`
        if (off === 0) {
          if (s.scenario === 'yellow' || s.scenario === 'partial') { issue = addDays(today, -2); due = addDays(today, 5) }
          else if (due > today || (isUnpaid && due >= today)) { due = addDays(today, -2); issue = addDays(due, -5) }
          else if (!isUnpaid && issue > today) issue = today
        }
        const billId = insertBill({ unitId, leaseId, period, issue, due, items: draftToItems(draft, period) })
        const total = (db.prepare('SELECT total FROM bills WHERE id = ?').get(billId) as any).total as number
        const pay = (amount: number, paidAt: string) => {
          const method = r() < 0.75 ? 'mpesa' : r() < 0.6 ? 'cash' : 'bank'
          db.prepare('INSERT INTO payments (unit_id, lease_id, bill_id, amount, method, reference, paid_at, note) VALUES (?,?,?,?,?,?,?,?)')
            .run(unitId, leaseId, billId, amount, method, method === 'mpesa' ? mpesaCode(r) : method === 'bank' ? `BNK${Math.floor(r() * 900000 + 100000)}` : null, paidAt, null)
        }
        if (!isUnpaid) {
          let paidAt = addDays(due, -Math.floor(r() * 4))
          if (paidAt > today) paidAt = today
          pay(total, paidAt)
        } else if (s.scenario === 'partial') pay(Math.round(total * 0.4), today)
        else if (s.scenario === 'overdue2' && off === -1) pay(Math.round(total * 0.3), addDays(due, 3))
      }
    }

    // sample photos so the cover/gallery UI has something to show
    for (const [label, idxs] of Object.entries(B.gallery)) {
      idxs.forEach((i, k) => {
        const [title, c1, c2] = PHOTO_THEMES[i]
        db.prepare('INSERT INTO photos (unit_id, filename, caption, is_cover) VALUES (?,?,?,?)').run(unitIds.get(label)!, writePlaceholder(title, `${B.tag}${label}`, c1, c2), title, k === 0 ? 1 : 0)
      })
    }
    }
  })
  console.log('Seeded demo building. Login: demo@rentroll.test / demo1234')
}

if (process.argv[1] && fileURLToPath(import.meta.url) === path.resolve(process.argv[1])) seed(true)
