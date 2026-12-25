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
function priceParts(p: PlanRow, yearly: boolean): { big: string; unit: string } {
  if (p.kind === 'free') return { big: 'KSh 0', unit: 'forever' }
  if (p.kind === 'custom') return { big: 'Custom', unit: 'priced for your size' }
  if (p.kind === 'per_unit') return { big: kes(p.per_unit_price ?? 0), unit: 'per unit, per month' }
  const v = yearly ? p.yearly_price : p.monthly_price
  return v === null ? { big: 'n/a', unit: '' } : { big: kes(v), unit: yearly ? 'per year' : 'per month' }
}
const details = (p: PlanRow) => [
  p.kind === 'per_unit' ? `Minimum ${kes(p.min_monthly ?? 0)} a month` : null,
  p.kind === 'per_unit' ? 'Billed monthly only' : null,
  p.unit_limit ? `Up to ${p.unit_limit} units` : p.kind === 'free' ? null : 'No unit limit',
  p.sms_included ? `${p.sms_included} SMS a month included` : null,
].filter(Boolean) as string[]

export function PricingTable({ units, current, compact, onChoose }: { units?: number; current?: string | null; compact?: boolean; onChoose?: (planId: string) => void }) {
  const q = usePlans()
  const [yearly, setYearly] = useState(false)
  const [calc, setCalc] = useState(units ?? 12)
  const [openId, setOpenId] = useState<string | null | undefined>(undefined) // undefined: follow the best / current plan until the visitor taps one
  if (q.isLoading) return <p className="muted">Loading prices…</p>
  if (q.error || !q.data) return <p className="muted">Prices could not be loaded. Try again shortly.</p>
  const { plans, prices_include_vat } = q.data
  const fits = plans.map((p) => ({ p, amount: estimate(p, calc, yearly) })).filter((x) => x.amount !== null && x.p.kind !== 'custom') as { p: PlanRow; amount: number }[]
  const best = fits.length && calc > 0 ? fits.reduce((a, b) => (b.amount < a.amount ? b : a)) : null
  return (
    <div className="pricing">
      <div className="price-toggle" role="group" aria-label="Billing period">
        <button type="button" className={!yearly ? 'on' : ''} aria-pressed={!yearly} onClick={() => setYearly(false)}>Monthly</button>
        <button type="button" className={yearly ? 'on' : ''} aria-pressed={yearly} onClick={() => setYearly(true)}>Yearly <small>2 months free</small></button>
      </div>
      <div className="price-grid">
        {plans.map((p) => {
          const { big, unit } = priceParts(p, yearly)
          const isBest = best?.p.id === p.id && !compact
          const cantYearly = yearly && p.kind === 'per_unit'
          const open = (openId === undefined ? (isBest || current === p.id) : openId === p.id)
          const tip = p.kind === 'custom' ? 'Priced for your size' : p.unit_limit ? `Up to ${p.unit_limit} units` : 'No unit limit'
          return (
            <div key={p.id} className={`price-card${current === p.id ? ' current' : ''}${isBest ? ' best' : ''}${open ? ' open' : ''}`}>
              {isBest && <span className="price-badge">Best value for {calc} units</span>}
              {current === p.id && <span className="price-badge you">Your plan</span>}
              <button type="button" className="price-head" aria-expanded={open} aria-controls={`plan-${p.id}`} onClick={() => setOpenId(open ? null : p.id)}>
                <span className="ph-main">
                  <h3>{p.name}</h3>
                  <span className="ph-tip">{tip}</span>
                </span>
                <span className="price-amt"><span>{big}</span><small>{unit}</small></span>
                <i className="ph-chev" aria-hidden />
              </button>
              <div className="price-more" id={`plan-${p.id}`}>
                <div className="price-more-in">
                  <ul>{details(p).map((d) => <li key={d}>{d}</li>)}</ul>
                  {cantYearly && <p className="muted small">Billed monthly only.</p>}
                  {onChoose && <button type="button" className={`btn ${isBest ? 'primary' : ''} block`} onClick={() => onChoose(p.id)}>{p.kind === 'custom' ? 'Talk to us' : p.kind === 'free' ? 'Start free' : 'Choose ' + p.name}</button>}
                </div>
              </div>
            </div>
          )
        })}
      </div>
      {!compact && (
        <div className="price-calc">
          <label htmlFor="units-calc">How many units do you manage?</label>
          <input id="units-calc" type="number" min={1} max={5000} inputMode="numeric" value={calc || ''} onChange={(e) => setCalc(Math.max(0, Math.floor(Number(e.target.value) || 0)))} />
          {calc > 0 && (best
            ? <p>For <b>{calc}</b> units the lowest price is <b>{best.p.name}</b> at <b>{kes(best.amount)}</b> {yearly ? 'a year' : 'a month'}.</p>
            : <p>For {calc} units we will quote you an Enterprise price.</p>)}
        </div>
      )}
      <p className="price-note">Prices are in Kenya shillings{prices_include_vat ? ' and include VAT' : ', VAT not included'}.<span className="pn-more"> This is an estimate: the final plan and price are confirmed when your application is approved, and you pay by M-Pesa. {LIVE ? '' : 'Sample prices shown in the demo.'}</span></p>
    </div>
  )
}
