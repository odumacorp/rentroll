import { useEffect, useState } from 'react'
import { useQuery } from '@tanstack/react-query'
import { api } from '../api'
import type { BuildingResponse, Dashboard } from '../types'
import { fmtDate, money, periodLabel, shortMonth, shortMoney } from '../util'
import { Building3D, webglAvailable } from './Building3D'
import { FloorPlan2D, Legend } from './FloorPlan2D'
import { Designer } from './Designer'
import { NotifyModal } from './Notify'
import { Spinner } from './ui'
import { parseDesign } from '../design'

const VIEW_KEY = 'rentroll.view'

export function Kpis({ d, cur }: { d: Dashboard; cur: string }) {
  const rate = Math.round(d.occupancy.rate * 100)
  const pct = d.billed ? Math.min(100, Math.round((d.collected / d.billed) * 100)) : 0
  return (
    <div className="kpis">
      <div className="kpi"><small>Occupancy</small><b>{rate}%</b><span>{d.occupancy.occupied} of {d.occupancy.total} units · {d.occupancy.vacant} vacant</span></div>
      <div className="kpi"><small>Expected rent</small><b>{money(d.expected_rent, cur)}</b><span>{periodLabel(d.period)}</span></div>
      <div className="kpi"><small>Collected this month</small><b className="pos">{money(d.collected, cur)}</b><span>{pct}% of {money(d.billed, cur)} billed</span></div>
      <div className="kpi"><small>Outstanding</small><b className={d.outstanding ? 'neg' : ''}>{money(d.outstanding, cur)}</b><span>{d.arrears_units} unit{d.arrears_units === 1 ? '' : 's'} in arrears</span></div>
    </div>
  )
}

export function ArrearsList({ d, cur, onSelect, selectedId }: { d: Dashboard; cur: string; onSelect: (id: number) => void; selectedId: number | null }) {
  const [remind, setRemind] = useState(false)
  return (
    <section className="card arrears">
      <div className="card-title"><h3>Arrears</h3><span className="row tight"><span className="muted">{d.overdue.length} overdue</span>{d.overdue.length > 0 && <button className="btn sm" onClick={() => setRemind(true)}>Send reminders</button>}</span></div>
      {remind && <NotifyModal source={{ kind: 'bills', overdue: true }} title="Remind everyone who is overdue" onClose={() => setRemind(false)} />}
      {d.overdue.length === 0 ? <p className="muted">Nobody is overdue. 🎉</p> : (
        <ul>
          {d.overdue.map((o) => (
            <li key={o.unit_id}>
              <button className={o.unit_id === selectedId ? 'on' : ''} onClick={() => onSelect(o.unit_id)}>
                <span className="u-label">{o.label}</span>
                <span className="u-who"><b>{o.tenant_name}</b><small>{o.former ? 'Moved out · ' : ''}{o.days_overdue} day{o.days_overdue === 1 ? '' : 's'} overdue{o.bills > 1 ? ` · ${o.bills} bills` : ''}</small></span>
                <span className="u-amt">{money(o.amount, cur)}</span>
              </button>
            </li>
          ))}
        </ul>
      )}
    </section>
  )
}

export function TrendCard({ d }: { d: Dashboard }) {
  const max = Math.max(1, ...d.trend.flatMap((t) => [t.billed, t.collected]))
  return (
    <section className="card">
      <div className="card-title"><h3>Collections</h3><span className="legend inline"><span><i style={{ background: '#cbd5e1' }} />Billed</span><span><i style={{ background: '#0f766e' }} />Collected</span></span></div>
      <div className="trend" role="img" aria-label="Monthly billed versus collected">
        {d.trend.map((t) => (
          <div key={t.period} className="trend-col">
            <div className="bars">
              <div className="bar billed" style={{ height: `${(t.billed / max) * 100}%` }} title={`Billed ${money(t.billed)}`}><em>{shortMoney(t.billed)}</em></div>
              <div className="bar coll" style={{ height: `${(t.collected / max) * 100}%` }} title={`Collected ${money(t.collected)}`}><em>{shortMoney(t.collected)}</em></div>
            </div>
            <small>{shortMonth(t.period)}</small>
          </div>
        ))}
      </div>
    </section>
  )
}

export function Home({ selectedId, onSelect }: { selectedId: number | null; onSelect: (id: number | null) => void }) {
  const b = useQuery({ queryKey: ['building'], queryFn: () => api<BuildingResponse>('/building') })
  const d = useQuery({ queryKey: ['dashboard'], queryFn: () => api<Dashboard>('/dashboard') })
  const gl = webglAvailable()
  const [view, setView] = useState<'3d' | '2d'>(() => {
    const saved = localStorage.getItem(VIEW_KEY)
    if (saved === '2d' || saved === '3d') return gl ? saved : '2d'
    return gl && window.innerWidth >= 900 ? '3d' : '2d'
  })
  const [failed, setFailed] = useState<string | false>(false)
  const [designing, setDesigning] = useState(false)
  useEffect(() => { localStorage.setItem(VIEW_KEY, view) }, [view])
  const use3d = view === '3d' && gl && !failed
  const cur = b.data?.building.currency ?? 'KES'

  if (b.isLoading || d.isLoading) return <Spinner />
  if (!b.data || !d.data) return <div className="error-box">Could not load the building. {(b.error as Error)?.message}</div>
  return (
    <div className="home">
      <Kpis d={d.data} cur={cur} />
      <div className="home-grid">
        <section className="card building-card">
          <div className="card-title">
            <div><h3>{b.data.building.name}</h3><Legend units={b.data.units} /></div>
            <div className="row tight">
            <button className="btn sm" onClick={() => setDesigning(true)}>Design plot</button>
            <div className="seg small" role="group" aria-label="View mode">
              <button className={use3d ? 'on' : ''} disabled={!gl} onClick={() => setView('3d')} title={!gl ? '3D not supported on this device' : ''}>3D</button>
              <button className={!use3d ? 'on' : ''} onClick={() => setView('2d')}>Floor plan</button>
            </div></div>
          </div>
          {failed !== false && <p className="muted small">3D couldn't start{failed ? ` (${failed})` : ''}, showing floor plans. <button className="link" onClick={() => { setFailed(false); setView('3d') }}>Try 3D again</button></p>}
          {use3d ? <Building3D units={b.data.units} design={parseDesign(b.data.building.design)} selectedId={selectedId} onSelect={onSelect} onFail={(w) => setFailed(w ?? 'unknown error')} /> : <FloorPlan2D units={b.data.units} selectedId={selectedId} onSelect={onSelect} />}
        </section>
        <div className="side">
          <ArrearsList d={d.data} cur={cur} onSelect={onSelect} selectedId={selectedId} />
        </div>
      </div>
      <TrendCard d={d.data} />
      {designing && <Designer initial={parseDesign(b.data.building.design)} onClose={() => setDesigning(false)} />}
      <p className="muted small center">Today is {fmtDate(b.data.today)}</p>
    </div>
  )
}
