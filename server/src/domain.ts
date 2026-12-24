import { db } from './db.js'

export const round2 = (n: number) => Math.round((n + Number.EPSILON) * 100) / 100

export function todayStr(d = new Date()): string {
  const y = d.getFullYear()
  const m = String(d.getMonth() + 1).padStart(2, '0')
  const day = String(d.getDate()).padStart(2, '0')
  return `${y}-${m}-${day}`
}

export function daysBetween(fromStr: string, toStr: string): number {
  const a = Date.parse(fromStr + 'T00:00:00Z')
  const b = Date.parse(toStr + 'T00:00:00Z')
  return Math.round((b - a) / 86400000)
}

export function addDays(dateStr: string, n: number): string {
  const d = new Date(dateStr + 'T00:00:00Z')
  d.setUTCDate(d.getUTCDate() + n)
  return d.toISOString().slice(0, 10)
}

export function periodLabel(period: string): string {
  const [y, m] = period.split('-').map(Number)
  return new Date(Date.UTC(y, m - 1, 1)).toLocaleString('en-GB', { month: 'long', year: 'numeric', timeZone: 'UTC' })
}

export type BillStatus = 'paid' | 'partial' | 'unpaid' | 'overdue'
export type UnitStatus = 'occupied_paid' | 'occupied_overdue' | 'occupied_billed' | 'vacant'

export function billStatus(total: number, paid: number, due: string, today = todayStr()): BillStatus {
  const balance = round2(total - paid)
  if (balance <= 0) return 'paid'
  if (due < today) return 'overdue'
  return paid > 0 ? 'partial' : 'unpaid'
}

export interface BillRow {
  id: number; unit_id: number; lease_id: number; period: string
  issue_date: string; due_date: string; total: number; note: string | null; sent_at: string | null
  paid: number; balance: number; status: BillStatus; days_overdue: number
}

const BILL_SELECT = `
  SELECT b.*, COALESCE((SELECT SUM(p.amount) FROM payments p WHERE p.bill_id = b.id), 0) AS paid
  FROM bills b`

export function decorateBill(r: any, today = todayStr()): BillRow {
  const paid = round2(r.paid)
  const balance = round2(r.total - paid)
  const status = billStatus(r.total, paid, r.due_date, today)
  return { ...r, paid, balance, status, days_overdue: status === 'overdue' ? daysBetween(r.due_date, today) : 0 }
}

export function billsForUnit(unitId: number): BillRow[] {
  return db.prepare(`${BILL_SELECT} WHERE b.unit_id = ? ORDER BY b.period DESC, b.id DESC`).all(unitId).map((r) => decorateBill(r))
}

export function getBill(id: number): BillRow | undefined {
  const r = db.prepare(`${BILL_SELECT} WHERE b.id = ?`).get(id)
  return r ? decorateBill(r) : undefined
}

export function billItems(billId: number) {
  return db.prepare('SELECT * FROM bill_items WHERE bill_id = ? ORDER BY id').all(billId) as any[]
}

/** Unallocated credit (payments with no bill) for a unit's current lease */
export function unitCredit(unitId: number): number {
  const r = db.prepare('SELECT COALESCE(SUM(amount),0) c FROM payments WHERE unit_id = ? AND bill_id IS NULL').get(unitId) as any
  return round2(r.c)
}

export interface UnitSummary {
  status: UnitStatus
  balance: number          // outstanding across bills, minus credit (never < 0 here; credit shown separately)
  overdue_amount: number
  oldest_days_overdue: number
  credit: number
}

export function summariseUnit(unitId: number, occupied: boolean, today = todayStr()): UnitSummary {
  const credit = unitCredit(unitId)
  if (!occupied) return { status: 'vacant', balance: 0, overdue_amount: 0, oldest_days_overdue: 0, credit }
  const bills = billsForUnit(unitId).filter((b) => b.balance > 0)
  const owed = round2(bills.reduce((s, b) => s + b.balance, 0))
  const overdue = bills.filter((b) => b.status === 'overdue')
  const overdueAmt = round2(overdue.reduce((s, b) => s + b.balance, 0))
  const oldest = overdue.reduce((m, b) => Math.max(m, b.days_overdue), 0)
  const balance = round2(Math.max(0, owed - credit))
  let status: UnitStatus = 'occupied_paid'
  if (balance > 0) status = overdue.length && overdueAmt > credit ? 'occupied_overdue' : 'occupied_billed'
  return { status, balance, overdue_amount: round2(Math.max(0, overdueAmt - credit)), oldest_days_overdue: oldest, credit }
}

// ---------- billing calculation (single source of truth for bill amounts) ----------

export interface UtilityDraft {
  mode: 'metered' | 'flat' | 'token' | 'none'
  prev?: number | null
  curr?: number | null
  rate?: number | null
  flat?: number | null
}
export interface BillDraft {
  unit_id: number
  rent: number
  water: UtilityDraft
  electricity: UtilityDraft
  custom: { description: string; amount: number }[]
}

export interface ItemInput {
  kind: 'rent' | 'water' | 'electricity' | 'custom'
  description: string
  quantity: number | null
  unit_price: number | null
  prev_reading: number | null
  curr_reading: number | null
  amount: number
}

function utilityItem(kind: 'water' | 'electricity', u: UtilityDraft): ItemInput | null {
  const name = kind === 'water' ? 'Water' : 'Electricity'
  if (u.mode === 'none') return null
  if (u.mode === 'metered') {
    const prev = Number(u.prev ?? 0), curr = Number(u.curr ?? 0), rate = Number(u.rate ?? 0)
    if (!(curr >= prev)) throw new Error(`${name}: current reading (${curr}) is lower than previous (${prev})`)
    const qty = round2(curr - prev)
    return { kind, description: `${name} (${qty} units @ ${rate})`, quantity: qty, unit_price: rate, prev_reading: prev, curr_reading: curr, amount: round2(qty * rate) }
  }
  const amt = round2(Number(u.flat ?? 0))
  if (amt < 0) throw new Error(`${name}: amount cannot be negative`)
  if (amt === 0) return null
  const desc = u.mode === 'token' ? 'Electricity token top-up' : `${name} (fixed charge)`
  return { kind, description: desc, quantity: null, unit_price: null, prev_reading: null, curr_reading: null, amount: amt }
}

export function draftToItems(d: BillDraft, period: string): ItemInput[] {
  const items: ItemInput[] = []
  if (d.rent > 0) items.push({ kind: 'rent', description: `Rent – ${periodLabel(period)}`, quantity: null, unit_price: null, prev_reading: null, curr_reading: null, amount: round2(d.rent) })
  const w = utilityItem('water', d.water); if (w) items.push(w)
  const e = utilityItem('electricity', d.electricity); if (e) items.push(e)
  for (const c of d.custom ?? []) {
    if (!c.description?.trim() || !Number.isFinite(c.amount) || c.amount === 0) continue
    items.push({ kind: 'custom', description: c.description.trim(), quantity: null, unit_price: null, prev_reading: null, curr_reading: null, amount: round2(c.amount) })
  }
  return items
}

/** Insert a bill + items inside the caller's transaction. */
export function insertBill(opts: { unitId: number; leaseId: number; period: string; issue: string; due: string; note?: string | null; items: ItemInput[] }): number {
  if (!opts.items.length) throw new Error('A bill needs at least one line item')
  const total = round2(opts.items.reduce((s, i) => s + i.amount, 0))
  const info = db.prepare('INSERT INTO bills (unit_id, lease_id, period, issue_date, due_date, total, note) VALUES (?,?,?,?,?,?,?)')
    .run(opts.unitId, opts.leaseId, opts.period, opts.issue, opts.due, total, opts.note ?? null)
  const billId = Number(info.lastInsertRowid)
  const ins = db.prepare('INSERT INTO bill_items (bill_id, kind, description, quantity, unit_price, prev_reading, curr_reading, amount) VALUES (?,?,?,?,?,?,?,?)')
  for (const i of opts.items) ins.run(billId, i.kind, i.description, i.quantity, i.unit_price, i.prev_reading, i.curr_reading, i.amount)
  return billId
}

/** Last meter readings recorded on a unit's bills, to prefill "previous reading". */
export function lastReadings(unitId: number): { water: number | null; electricity: number | null } {
  const q = (kind: string) => (db.prepare(`
    SELECT i.curr_reading c FROM bill_items i JOIN bills b ON b.id = i.bill_id
    WHERE b.unit_id = ? AND i.kind = ? AND i.curr_reading IS NOT NULL ORDER BY b.period DESC, b.id DESC LIMIT 1`).get(unitId, kind) as any)?.c ?? null
  return { water: q('water'), electricity: q('electricity') }
}

// ---------- payments ----------

export interface PaymentInput {
  unitId: number; leaseId: number | null; billId?: number | null; amount: number
  method: 'mpesa' | 'cash' | 'bank' | 'deposit'; reference?: string | null; paidAt: string; note?: string | null
}

/** Records a payment. With a billId it goes to that bill (max its balance, remainder becomes credit).
 *  Without one it is allocated oldest-bill-first; any remainder is stored as unallocated credit. */
export function applyPayment(p: PaymentInput): number[] {
  const ids: number[] = []
  const ins = db.prepare('INSERT INTO payments (unit_id, lease_id, bill_id, amount, method, reference, paid_at, note) VALUES (?,?,?,?,?,?,?,?)')
  let remaining = round2(p.amount)
  let first = true
  const put = (billId: number | null, amt: number) => {
    // the transaction code is unique, so only the first slice carries it; later slices get a suffix
    const ref = p.reference ? (first ? p.reference : `${p.reference}#${ids.length + 1}`) : null
    first = false
    ids.push(Number(ins.run(p.unitId, p.leaseId, billId, amt, p.method, ref, p.paidAt, p.note ?? null).lastInsertRowid))
  }
  let targets: BillRow[]
  if (p.billId) {
    const b = getBill(p.billId)
    if (!b || b.unit_id !== p.unitId) throw new Error('Bill not found for this unit')
    targets = [b]
  } else {
    targets = billsForUnit(p.unitId).filter((b) => b.balance > 0).sort((a, b) => a.due_date.localeCompare(b.due_date) || a.id - b.id)
  }
  for (const b of targets) {
    if (remaining <= 0) break
    const apply = round2(Math.min(remaining, b.balance))
    if (apply <= 0) continue
    put(b.id, apply)
    remaining = round2(remaining - apply)
  }
  if (remaining > 0) put(null, remaining)
  return ids
}

/** Move unallocated credit onto the oldest open bills (call after issuing new bills). */
export function absorbCredit(unitId: number) {
  // reversed payments and the reversal entries themselves are never moved onto bills
  const credits = db.prepare('SELECT * FROM payments p WHERE p.unit_id = ? AND p.bill_id IS NULL AND p.amount > 0 AND p.reversal_of IS NULL AND NOT EXISTS (SELECT 1 FROM payments r WHERE r.reversal_of = p.id) ORDER BY p.id').all(unitId) as any[]
  for (const c of credits) {
    let left = c.amount as number
    for (const b of billsForUnit(unitId).filter((x) => x.balance > 0).sort((a, b) => a.due_date.localeCompare(b.due_date))) {
      if (left <= 0) break
      const apply = round2(Math.min(left, b.balance))
      if (apply >= left) {
        db.prepare('UPDATE payments SET bill_id = ? WHERE id = ?').run(b.id, c.id)
        left = 0
      } else {
        db.prepare('UPDATE payments SET amount = ? WHERE id = ?').run(round2(left - apply), c.id)
        db.prepare('INSERT INTO payments (unit_id, lease_id, bill_id, amount, method, reference, paid_at, note) VALUES (?,?,?,?,?,?,?,?)')
          .run(c.unit_id, c.lease_id, b.id, apply, c.method, null, c.paid_at, c.note)
        left = round2(left - apply)
      }
    }
  }
}
