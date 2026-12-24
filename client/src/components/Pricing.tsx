import { useState } from 'react'
import { useQuery } from '@tanstack/react-query'
import { api } from '../api'
import { LIVE } from '../live'

export interface PlanRow { id: string; name: string; kind: 'free' | 'per_unit' | 'fixed' | 'custom'; monthly_price: number | null; yearly_price: number | null; per_unit_price: number | null; min_monthly: number | null; unit_limit: number | null; sms_included: number }
interface PlansResponse { plans: PlanRow[]; prices_include_vat: boolean }

// Shown only on the offline demo build, which has no server. The live app always reads prices from the server (admin-editable).
const DEFAULTS: PlansResponse = {
  prices_include_vat: true,
  plans: [
    { id: 'free', name: 'Free', kind: 'free', monthly_price: 0, yearly_price: 0, per_unit_price: null, min_monthly: null, unit_limit: 3, sms_included: 0 },
    { id: 'per_unit', name: 'Pay per unit', kind: 'per_unit', monthly_price: null, yearly_price: null, per_unit_price: 50, min_monthly: 500, unit_limit: null, sms_included: 0 },
    { id: 'starter', name: 'Starter', kind: 'fixed', monthly_price: 1200, yearly_price: 12000, per_unit_price: null, min_monthly: null, unit_limit: 30, sms_included: 150 },
    { id: 'growth', name: 'Growth', kind: 'fixed', monthly_price: 2900, yearly_price: 29000, per_unit_price: null, min_monthly: null, unit_limit: 100, sms_included: 500 },
    { id: 'business', name: 'Business', kind: 'fixed', monthly_price: 6900, yearly_price: 69000, per_unit_price: null, min_monthly: null, unit_limit: 300, sms_included: 1500 },
    { id: 'enterprise', name: 'Enterprise', kind: 'custom', monthly_price: null, yearly_price: null, per_unit_price: null, min_monthly: null, unit_limit: null, sms_included: 0 },
  ],
}
export const kes = (n: number) => `KSh ${n.toLocaleString('en-KE')}`
export function usePlans() {
  return useQuery({ queryKey: ['plans'], queryFn: () => (LIVE ? api<PlansResponse>('/plans') : Promise.resolve(DEFAULTS)), staleTime: 5 * 60_000 })
}
/** For the estimate only. The server prices every invoice itself. */
export function estimate(p: PlanRow, units: number, yearly: boolean): number | null {
  if (p.kind === 'custom') return null
  if (p.unit_limit !== null && units > p.unit_limit) return null
  if (p.kind === 'free') return 0
  if (p.kind === 'per_unit') return yearly ? null : Math.max(units * (p.per_unit_price ?? 0), p.min_monthly ?? 0)
  return yearly ? p.yearly_price : p.monthly_price
}
function priceLine(p: PlanRow, yearly: boolean) {
  if (p.kind === 'free') return 'KSh 0'
  if (p.kind === 'custom') return 'Contact us'
  if (p.kind === 'per_unit') return `${kes(p.per_unit_price ?? 0)} / unit`
  const v = yearly ? p.yearly_price : p.monthly_price
  return v === null ? 'n/a' : kes(v)
}
const details = (p: PlanRow) => [
  p.kind === 'per_unit' ? `Minimum ${kes(p.min_monthly ?? 0)} a month, billed monthly` : null,
  p.unit_limit ? `Up to ${p.unit_limit} units` : p.kind === 'free' ? null : 'No unit limit',
  p.sms_included ? `${p.sms_included} SMS a month included` : null,
].filter(Boolean) as string[]

export function PricingTable({ units, current, compact }: { units?: number; current?: string | null; compact?: boolean }) {
  const q = usePlans()
  const [yearly, setYearly] = useState(false)
  const [calc, setCalc] = useState(units ?? 12)
  if (q.isLoading) return <p className="muted">Loading prices…</p>
  if (q.error || !q.data) return <p className="muted">Prices could not be loaded. Try again shortly.</p>
  const { plans, prices_include_vat } = q.data
  const fits = plans.map((p) => ({ p, amount: estimate(p, calc, yearly) })).filter((x) => x.amount !== null && x.p.kind !== 'custom') as { p: PlanRow; amount: number }[]
  const best = fits.length ? fits.reduce((a, b) => (b.amount < a.amount ? b : a)) : null
  return (
    <div className="pricing">
      <div className="price-toggle" role="group" aria-label="Billing period">
        <button className={!yearly ? 'on' : ''} onClick={() => setYearly(false)}>Monthly</button>
        <button className={yearly ? 'on' : ''} onClick={() => setYearly(true)}>Yearly</button>
      </div>
      <div className="l-grid price-grid">
        {plans.map((p) => (
          <div key={p.id} className={`l-card price-card${current === p.id ? ' current' : ''}${best?.p.id === p.id ? ' best' : ''}`}>
            <h3>{p.name}{current === p.id && <em> · your plan</em>}</h3>
            <div className="price-amt">{priceLine(p, yearly)}{(p.kind === 'fixed' || p.kind === 'per_unit') && !(p.kind === 'per_unit') && <small>{yearly ? ' / year' : ' / month'}</small>}{p.kind === 'per_unit' && <small> / month</small>}</div>
            <ul>{details(p).map((d) => <li key={d}>{d}</li>)}</ul>
          </div>
        ))}
      </div>
      {!compact && (
        <div className="price-calc">
          <label>How many units do you manage?
            <input type="number" min={1} max={5000} value={calc} onChange={(e) => setCalc(Math.max(0, Math.floor(Number(e.target.value) || 0)))} />
          </label>
          {calc > 0 && (best
            ? <p>For <b>{calc}</b> units the lowest price is <b>{best.p.name}</b> at <b>{kes(best.amount)}</b> {yearly ? 'a year' : 'a month'}.</p>
            : <p>For {calc} units, contact us for an Enterprise quote.</p>)}
        </div>
      )}
      <p className="muted price-note">Prices are in Kenya shillings{prices_include_vat ? ' and include VAT' : ', VAT not included'}. This is an estimate: the final plan and price are confirmed when your application is approved, and you pay by M-Pesa. {LIVE ? '' : 'Sample prices shown in the demo.'}</p>
    </div>
  )
}
