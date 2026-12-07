import type { BillStatus, UnitStatus, UtilityForm, DraftForm, ApiDraft, ApiUtility } from './types'

export const STATUS_COLOR: Record<UnitStatus, string> = {
  occupied_paid: '#16a34a', occupied_overdue: '#dc2626', occupied_billed: '#eab308', vacant: '#94a3b8',
}
export const STATUS_LABEL: Record<UnitStatus, string> = {
  occupied_paid: 'Paid up', occupied_overdue: 'Overdue', occupied_billed: 'Billed, not due', vacant: 'Vacant',
}
export const BILL_LABEL: Record<BillStatus, string> = { paid: 'Paid', partial: 'Partial', unpaid: 'Unpaid', overdue: 'Overdue' }

export function money(n: number | null | undefined, cur = 'KES'): string {
  const v = n ?? 0
  return `${cur} ${v.toLocaleString('en-KE', { minimumFractionDigits: 0, maximumFractionDigits: 2 })}`
}
export const shortMoney = (n: number) => (n >= 1_000_000 ? `${(n / 1_000_000).toFixed(1)}M` : n >= 10_000 ? `${Math.round(n / 1000)}k` : n >= 1000 ? `${(n / 1000).toFixed(1)}k` : String(Math.round(n)))

export function todayStr(d: Date = new Date()): string {
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`
}
export const thisMonth = () => todayStr().slice(0, 7)
export function addMonths(dateStr: string, n: number): string {
  const [y, m, d] = dateStr.split('-').map(Number)
  const t = new Date(y, m - 1 + n, 1)
  const last = new Date(t.getFullYear(), t.getMonth() + 1, 0).getDate()
  return `${t.getFullYear()}-${String(t.getMonth() + 1).padStart(2, '0')}-${String(Math.min(d, last)).padStart(2, '0')}`
}
export function periodLabel(p: string): string {
  const [y, m] = p.split('-').map(Number)
  return new Date(y, m - 1, 1).toLocaleString('en-GB', { month: 'long', year: 'numeric' })
}
export const shortMonth = (p: string) => new Date(Number(p.slice(0, 4)), Number(p.slice(5)) - 1, 1).toLocaleString('en-GB', { month: 'short' })
export function fmtDate(s: string | null | undefined): string {
  if (!s) return '—'
  const [y, m, d] = s.split('-').map(Number)
  return new Date(y, m - 1, d).toLocaleDateString('en-GB', { day: 'numeric', month: 'short', year: 'numeric' })
}
export const floorName = (f: number) => (f === 0 ? 'Ground floor' : `Floor ${f}`)

// ---------- bill draft maths (mirrors the server; the server recalculates on save) ----------

const num = (s: string): number | null => (s.trim() === '' || !Number.isFinite(Number(s)) ? null : Number(s))
const r2 = (n: number) => Math.round((n + Number.EPSILON) * 100) / 100

export function calcUtility(u: UtilityForm, label: string): { amount: number; qty?: number; error?: string } {
  if (u.mode === 'none') return { amount: 0 }
  if (u.mode === 'metered') {
    const prev = num(u.prev), curr = num(u.curr), rate = num(u.rate) ?? 0
    if (prev === null || curr === null) return { amount: 0, error: `Enter ${label.toLowerCase()} readings` }
    if (curr < prev) return { amount: 0, error: `${label}: current reading is below previous` }
    const qty = r2(curr - prev)
    return { amount: r2(qty * rate), qty }
  }
  return { amount: r2(num(u.flat) ?? 0) }
}

export function calcDraft(d: DraftForm) {
  const rent = num(d.rent) ?? 0
  const w = calcUtility(d.water, 'Water'), e = calcUtility(d.electricity, 'Electricity')
  const custom = d.custom.reduce((s, c) => s + (num(c.amount) ?? 0), 0)
  const errors = [w.error, e.error].filter(Boolean) as string[]
  return { rent, water: w, electricity: e, custom: r2(custom), total: r2(rent + w.amount + e.amount + custom), errors }
}

const toUtilForm = (u: ApiUtility): UtilityForm => ({
  mode: u.mode, prev: u.prev == null ? '' : String(u.prev), curr: u.curr == null ? '' : String(u.curr),
  rate: u.rate == null ? '' : String(u.rate), flat: u.flat == null || u.flat === 0 ? '' : String(u.flat),
})
export const toDraftForm = (d: ApiDraft): DraftForm => ({
  unit_id: d.unit_id, rent: String(d.rent), water: toUtilForm(d.water), electricity: toUtilForm(d.electricity),
  custom: d.custom.map((c) => ({ description: c.description, amount: String(c.amount) })),
})
const toApiUtil = (u: UtilityForm): ApiUtility => ({ mode: u.mode, prev: num(u.prev), curr: num(u.curr), rate: num(u.rate), flat: num(u.flat) })
export const toApiDraft = (d: DraftForm): ApiDraft => ({
  unit_id: d.unit_id, rent: num(d.rent) ?? 0, water: toApiUtil(d.water), electricity: toApiUtil(d.electricity),
  custom: d.custom.filter((c) => c.description.trim() && num(c.amount) !== null && num(c.amount) !== 0).map((c) => ({ description: c.description.trim(), amount: num(c.amount)! })),
})
export const parseNum = num
