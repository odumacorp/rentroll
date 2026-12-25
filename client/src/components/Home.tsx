import { useEffect, useMemo, useState } from 'react'
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import { api, downloadReport } from '../api'
import type { BuildingResponse, Dashboard } from '../types'
import { fmtDate, money, periodLabel, shortMonth, shortMoney } from '../util'
import { Building3D, webglAvailable } from './Building3D'
import { FloorPlan2D, Legend } from './FloorPlan2D'
import { Designer } from './Designer'
import { NotifyModal } from './Notify'
import { AddAtSpotModal } from './UnitForms'
import { ErrorBox, Field, Modal, Spinner, useToast } from './ui'
import { NumberingModal } from './NumberingModal'
import { parseDesign, withBlanks } from '../design'

const VIEW_KEY = 'rentroll.view'

export function Kpis({ d, cur }: { d: Dashboard; cur: string }) {
  const rate = Math.round(d.occupancy.rate * 100)
  const pct = d.billed ? Math.min(100, Math.round((d.collected / d.billed) * 100)) : 0
  return (
    <div className="kpis">
      <div className="kpi"><small>Occupancy</small><b>{rate}%</b><span>{d.occupancy.occupied} of {d.occupancy.total} units · {d.occupancy.vacant} vacant</span></div>
      <div className="kpi"><small>Expected rent</small><b>{money(d.expected_rent, cur)}</b><span>{periodLabel(d.period)}</span></div>
      <div className="kpi"><small>Collected</small><b className="pos">{money(d.collected, cur)}</b><span>{pct}% of {money(d.billed, cur)} billed this month</span></div>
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

function ReportModal({ name, today, onClose }: { name: string; today: string; onClose: () => void }) {
  const toast = useToast()
  const current = today.slice(0, 7)
  const back = (n: number) => { const [y, m] = current.split('-').map(Number); const d = new Date(y, m - 1 - n, 1); return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}` }
  const [from, setFrom] = useState(back(5))
  const [to, setTo] = useState(current)
  const get = useMutation({ mutationFn: () => downloadReport(from, to, name), onSuccess: () => { toast('Report downloaded'); onClose() } })
  return (
    <Modal title="Download report" onClose={onClose} footer={<button className="btn primary" disabled={!from || !to || get.isPending} onClick={() => get.mutate()}>{get.isPending ? 'Preparing…' : 'Download PDF'}</button>}>
      <div className="seg wide">
        {[1, 3, 6, 12].map((n) => <button key={n} type="button" className={from === back(n - 1) && to === current ? 'on' : ''} onClick={() => { setFrom(back(n - 1)); setTo(current) }}>{n === 1 ? 'This month' : `${n} months`}</button>)}
      </div>
      <div className="grid2">
        <Field label="From month"><input type="month" value={from} max={to} onChange={(e) => setFrom(e.target.value)} /></Field>
        <Field label="To month"><input type="month" value={to} min={from} max={current} onChange={(e) => setTo(e.target.value)} /></Field>
      </div>
      <p className="muted small">Includes the wings and their occupation, month-by-month occupancy and money, every unit with its tenant, and move-ins and move-outs. Up to 24 months. The file contains tenant names and phone numbers.</p>
      <ErrorBox error={get.error} />
    </Modal>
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
  const [reporting, setReporting] = useState(false)
  const [numbering, setNumbering] = useState(false)
  const [manage, setManage] = useState(false)
  useEffect(() => { localStorage.setItem(VIEW_KEY, view) }, [view])
  const use3d = view === '3d' && gl && !failed
  const cur = b.data?.building.currency ?? 'KES'
  const slots = useMemo(() => withBlanks(b.data?.units ?? [], b.data?.blanks), [b.data])
  const qc = useQueryClient(), toast = useToast()
  const [marked, setMarked] = useState<ReadonlySet<number> | null>(null) // non-null while picking units to delete
  const del = useMutation({
    mutationFn: (ids: number[]) => api<{ deleted: string[]; kept: string[] }>('/units/delete', { body: { ids } }),
    onSuccess: (r) => {
      setMarked(null)
      qc.invalidateQueries()
      if (r.deleted.length) toast(`Deleted ${r.deleted.join(', ')}`)
      if (r.kept.length) toast(`Kept ${r.kept.join(', ')}: move tenants out and settle balances first`, 'err')
    },
  })
  const busy = (b.data?.units ?? []).filter((u) => marked?.has(u.id) && (u.status !== 'vacant' || u.balance > 0))
  const free = (marked?.size ?? 0) - busy.length
  const [spot, setSpot] = useState<{ id: number; floor: number } | null>(null) // blank spot being built into
  const pick = (id: number) => {
    if (id < 0) { // a blank spot
      const blank = b.data?.blanks.find((x) => x.id === -id)
      if (blank && !marked) { onSelect(null); setSpot(blank) }
      return
    }
    if (!marked) return onSelect(id)
    const next = new Set(marked)
    if (!next.delete(id)) next.add(id)
    setMarked(next)
  }

  if (b.isLoading || d.isLoading) return <Spinner />
  if (!b.data || !d.data) return <div className="error-box">Could not load the building. {(b.error as Error)?.message}</div>
  return (
    <div className="home">
      <Kpis d={d.data} cur={cur} />
      <div className="home-grid">
        <section className="card building-card">
          <div className="card-title">
            <div><h3>{b.data.building.name}</h3><Legend units={b.data.units} /></div>
            <div className="row card-actions">
            <div className="actions-inline">
              <button className="btn sm" onClick={() => setReporting(true)}>Download report</button>
              <button className="btn sm" onClick={() => setNumbering(true)}>Numbering</button>
              <button className="btn sm" onClick={() => setDesigning(true)}>Design plot</button>
              {!marked && <button className="btn sm" onClick={() => { onSelect(null); del.reset(); setMarked(new Set()) }}>Delete units</button>}
            </div>
            <div className="manage">
              <button className="btn sm" aria-haspopup="menu" aria-expanded={manage} onClick={() => setManage((m) => !m)}>Manage <i className="m-chev" aria-hidden /></button>
              {manage && <button type="button" className="manage-back" aria-label="Close menu" onClick={() => setManage(false)} />}
              {manage && (
                <div className="manage-menu" role="menu">
                  <button role="menuitem" onClick={() => { setManage(false); setReporting(true) }}>Download report</button>
                  <button role="menuitem" onClick={() => { setManage(false); setNumbering(true) }}>Numbering</button>
                  <button role="menuitem" onClick={() => { setManage(false); setDesigning(true) }}>Design plot</button>
                  {!marked && <button role="menuitem" className="danger" onClick={() => { setManage(false); onSelect(null); del.reset(); setMarked(new Set()) }}>Delete units…</button>}
                </div>
              )}
            </div>
            <div className="seg small" role="group" aria-label="View mode">
              <button className={use3d ? 'on' : ''} disabled={!gl} onClick={() => setView('3d')} title={!gl ? '3D not supported on this device' : ''}>3D</button>
              <button className={!use3d ? 'on' : ''} onClick={() => setView('2d')}>Floor plan</button>
            </div></div>
          </div>
          {failed !== false && <p className="muted small">3D couldn't start{failed ? ` (${failed})` : ''}, showing floor plans. <button className="link" onClick={() => { setFailed(false); setView('3d') }}>Try 3D again</button></p>}
          {marked && (
            <div className="mark-bar" role="status">
              <span>
                Tap units to pick them. <b>{marked.size}</b> picked.
                {busy.length > 0 && <em className="mark-warn">{busy.map((u) => u.label).join(', ')} can’t be deleted yet: move the tenant out and settle any balance first.</em>}
              </span>
              <button className="btn sm" onClick={() => setMarked(null)}>Cancel</button>
              <button className="btn sm ghost danger" disabled={!free || del.isPending} onClick={() => confirm(`Delete ${free} unit${free === 1 ? '' : 's'}? Their spots stay blank. Tenant and billing records are kept. This cannot be undone.`) && del.mutate([...marked].filter((id) => !busy.some((u) => u.id === id)))}>{del.isPending ? 'Deleting…' : `Delete ${free || ''}`}</button>
            </div>
          )}
          <ErrorBox error={del.error} />
          {use3d ? <Building3D units={slots} design={parseDesign(b.data.building.design)} selectedId={selectedId} marked={marked ?? undefined} onSelect={pick} onFail={(w) => setFailed(w ?? 'unknown error')} /> : <FloorPlan2D units={slots} selectedId={selectedId} marked={marked ?? undefined} onSelect={pick} />}
        </section>
        <div className="side">
          <ArrearsList d={d.data} cur={cur} onSelect={onSelect} selectedId={selectedId} />
        </div>
      </div>
      <TrendCard d={d.data} />
      <section className="card" aria-label="Stats">
        <div className="card-title"><h3>Stats</h3><span className="muted small">{b.data.building.name}</span></div>
        <Kpis d={d.data} cur={cur} />
        <div className="kpis" style={{ marginTop: 10 }}>
          {([['occupied_paid', 'Paid up'], ['occupied_billed', 'Billed, not yet due'], ['occupied_overdue', 'Overdue'], ['vacant', 'Vacant']] as const).map(([k, label]) => (
            <div className="kpi" key={k}><small>{label}</small><b>{b.data.units.filter((u) => !u.blank && u.status === k).length}</b><span>unit{b.data.units.filter((u) => !u.blank && u.status === k).length === 1 ? '' : 's'}</span></div>
          ))}
        </div>
      </section>
      {spot && <AddAtSpotModal spot={spot} onClose={() => setSpot(null)} onAdded={onSelect} />}
      {reporting && <ReportModal name={b.data.building.name} today={b.data.today} onClose={() => setReporting(false)} />}
      {numbering && <NumberingModal current={b.data.building.numbering ?? null} onClose={() => setNumbering(false)} />}
      {designing && <Designer initial={parseDesign(b.data.building.design)} onClose={() => setDesigning(false)} />}
      <p className="muted small center">Today is {fmtDate(b.data.today)}</p>
    </div>
  )
}
