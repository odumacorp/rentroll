// Pricing, invoice numbering and the plan limits. The server is the only place an amount is ever calculated.
import type { Env } from './env'

export interface Plan {
  id: string; name: string; kind: 'free' | 'per_unit' | 'fixed' | 'custom'
  monthly_price: number | null; yearly_price: number | null; per_unit_price: number | null; min_monthly: number | null
  unit_limit: number | null; sms_included: number; sort: number; active: number
}
export type Period = 'monthly' | 'yearly'

export async function loadPlans(env: Env): Promise<Plan[]> {
  return (await env.CONTROL.prepare('SELECT * FROM plans WHERE active = 1 ORDER BY sort').all<Plan>()).results
}

/** Whole-KES price for a plan, or an error string when the plan does not fit. Never trusts a price from the browser. */
export function priceFor(plan: Plan, units: number, period: Period): { amount: number } | { error: string } {
  if (!Number.isInteger(units) || units < 0) return { error: 'Units must be a whole number' }
  if (plan.kind === 'custom') return { error: `${plan.name} is priced by agreement. Contact us.` }
  if (plan.unit_limit !== null && units > plan.unit_limit) return { error: `${plan.name} allows up to ${plan.unit_limit} units. You have ${units}.` }
  if (plan.kind === 'free') return { amount: 0 }
  if (plan.kind === 'per_unit') {
    if (period === 'yearly') return { error: `${plan.name} is billed monthly only.` }
    return { amount: Math.max(units * (plan.per_unit_price ?? 0), plan.min_monthly ?? 0) }
  }
  const p = period === 'yearly' ? plan.yearly_price : plan.monthly_price
  return p === null ? { error: 'No price for this period' } : { amount: p }
}

/** The cheapest plan that fits, for the "recommended" line on the application and in admin. */
export function recommend(plans: Plan[], units: number, period: Period): { plan: Plan; amount: number } | null {
  let best: { plan: Plan; amount: number } | null = null
  for (const plan of plans) {
    if (plan.kind === 'custom') continue
    const r = priceFor(plan, units, period)
    if ('error' in r) continue
    if (!best || r.amount < best.amount) best = { plan, amount: r.amount }
  }
  return best
}

/** Next number in a named sequence, e.g. nextNumber(env, 'INV') -> INV-2026-0001. */
export async function nextNumber(env: Env, prefix: string): Promise<string> {
  const year = new Date().getUTCFullYear()
  const name = `${prefix}-${year}`
  const r = await env.CONTROL.prepare('INSERT INTO counters (name, value) VALUES (?, 1) ON CONFLICT(name) DO UPDATE SET value = value + 1 RETURNING value').bind(name).first<{ value: number }>()
  return `${prefix}-${year}-${String(r!.value).padStart(4, '0')}`
}

export const addDays = (iso: string | number, d: number) => new Date((typeof iso === 'number' ? iso : Date.parse(iso)) + d * 864e5).toISOString()
export function addPeriod(fromIso: string, period: Period): string {
  const d = new Date(fromIso)
  if (period === 'yearly') d.setUTCFullYear(d.getUTCFullYear() + 1); else d.setUTCMonth(d.getUTCMonth() + 1)
  return d.toISOString()
}
export const kes = (n: number) => `KSh ${n.toLocaleString('en-KE')}`
