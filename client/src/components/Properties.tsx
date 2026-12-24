import { BuildingIcon, IconPicker } from './BuildingIcon'
import { UnitTypeSelect } from './UnitTypeSelect'
import { useState } from 'react'
import { useMutation, useQuery } from '@tanstack/react-query'
import { api } from '../api'
import type { PropertyRow } from '../types'
import { money } from '../util'
import { ErrorBox, Field, Modal, Spinner } from './ui'

export function PropertiesPage({ onSwitch }: { onSwitch: (id: number) => void }) {
  const q = useQuery({ queryKey: ['buildings'], queryFn: () => api<{ current: number; buildings: PropertyRow[] }>('/buildings') })
  const [adding, setAdding] = useState(false)
  const list = q.data?.buildings ?? []
  const totals = list.reduce((a, b) => ({ units: a.units + b.units, occ: a.occ + b.occupied, owed: a.owed + b.outstanding, arrears: a.arrears + b.arrears_units, rent: a.rent + b.expected_rent }), { units: 0, occ: 0, owed: 0, arrears: 0, rent: 0 })
  return (
    <div className="page">
      <div className="page-head">
        <div><h1>Properties</h1><p className="muted">{list.length} propert{list.length === 1 ? 'y' : 'ies'} · each has its own units, rates, payment details and bills</p></div>
        <button className="btn primary" onClick={() => setAdding(true)}>Add property</button>
      </div>
      {q.isLoading ? <Spinner /> : (
        <>
          <div className="kpis">
            <div className="kpi"><small>Units</small><b>{totals.units}</b><span>{totals.occ} occupied · {totals.units ? Math.round((totals.occ / totals.units) * 100) : 0}%</span></div>
            <div className="kpi"><small>Expected rent / month</small><b>{money(totals.rent)}</b><span>all properties</span></div>
            <div className="kpi"><small>Outstanding</small><b className={totals.owed ? 'neg' : ''}>{money(totals.owed)}</b><span>{totals.arrears} unit{totals.arrears === 1 ? '' : 's'} in arrears</span></div>
          </div>
          <div className="props">
            {list.map((p) => (
              <button key={p.id} className={'prop' + (p.id === q.data!.current ? ' current' : '')} onClick={() => onSwitch(p.id)}>
                <div className="prop-top"><span className="row" style={{ gap: 8, alignItems: 'center' }}><BuildingIcon name={p.name} icon={p.icon} color={p.icon_color} size={28} /><b>{p.name}</b></span>{p.id === q.data!.current && <span className="pill ok">Open</span>}</div>
                <span className="muted">{p.location || p.address || 'No location set'}</span>
                <div className="prop-stats">
                  <span><b>{p.units}</b><small>units</small></span>
                  <span><b>{Math.round(p.occupancy * 100)}%</b><small>occupied</small></span>
                  <span><b className={p.outstanding ? 'neg' : ''}>{money(p.outstanding, p.currency)}</b><small>{p.arrears_units} in arrears</small></span>
                </div>
              </button>
            ))}
          </div>
        </>
      )}
      {adding && <AddProperty onClose={() => setAdding(false)} onCreated={onSwitch} />}
    </div>
  )
}

type FloorPlan = { type: string; count: string }[]
const floorName = (f: number) => (f === 0 ? 'Ground floor' : `Floor ${f}`)

function AddProperty({ onClose, onCreated }: { onClose: () => void; onCreated: (id: number) => void }) {
  const [f, setF] = useState<{ name: string; location: string; address: string; currency: string; copy: boolean; icon: string; icon_color: string }>({ name: '', location: '', address: '', currency: 'KES', copy: true, icon: 'initials', icon_color: '#0f766e' })
  const [floors, setFloors] = useState<FloorPlan[]>([[{ type: '1BR', count: '4' }], [{ type: '1BR', count: '4' }], [{ type: '1BR', count: '4' }]])
  const n = (c: string) => Math.max(0, Math.min(30, Math.floor(Number(c) || 0)))
  const floorTotal = (p: FloorPlan) => p.reduce((t, r) => t + n(r.count), 0)
  const total = floors.reduce((t, p) => t + floorTotal(p), 0)
  const problem = !f.name.trim() ? '' : total === 0 ? 'Add at least one unit.' : floors.some((p) => floorTotal(p) > 30) ? 'A floor can have at most 30 units.' : total > 300 ? 'A property can have at most 300 units.' : ''
  const setFloorCount = (k: number) => {
    const count = Math.max(1, Math.min(30, k || 1))
    setFloors((cur) => count <= cur.length ? cur.slice(0, count) : [...cur, ...Array.from({ length: count - cur.length }, () => cur[cur.length - 1].map((r) => ({ ...r })))]) // new floors start as a copy of the one below
  }
  const setRow = (fl: number, i: number, p: Partial<{ type: string; count: string }>) => setFloors((cur) => cur.map((rows, x) => (x === fl ? rows.map((r, y) => (y === i ? { ...r, ...p } : r)) : rows)))
  const create = useMutation({
    mutationFn: () => api<{ id: number }>('/buildings', { body: {
      name: f.name, location: f.location || null, address: f.address || null, currency: f.currency, copy_from_current: f.copy, icon: f.icon, icon_color: f.icon_color,
      layout: floors.map((rows, floor) => ({ floor, units: rows.filter((r) => n(r.count) > 0 && r.type.trim()).map((r) => ({ type: r.type.trim(), count: n(r.count) })) })).filter((x) => x.units.length),
    } }),
    onSuccess: (r) => { onCreated(r.id); onClose() },
  })
  return (
    <Modal title="Add a property" wide onClose={onClose} footer={<><span className="muted small" style={{ marginRight: 'auto' }}>{total} unit{total === 1 ? '' : 's'} on {floors.length} floor{floors.length === 1 ? '' : 's'}</span><button className="btn primary" disabled={!f.name.trim() || total === 0 || !!problem || create.isPending} onClick={() => create.mutate()}>{create.isPending ? 'Creating…' : 'Create property'}</button></>}>
      <Field label="Icon and colour"><IconPicker name={f.name} icon={f.icon} color={f.icon_color} onChange={(v) => setF({ ...f, ...v })} /></Field>
      <Field label="Name"><input value={f.name} onChange={(e) => setF({ ...f, name: e.target.value })} placeholder="e.g. Pwani Court" autoFocus /></Field>
      <div className="grid2">
        <Field label="Location (town / area)"><input value={f.location} onChange={(e) => setF({ ...f, location: e.target.value })} placeholder="Nyali, Mombasa" /></Field>
        <Field label="Currency"><input value={f.currency} maxLength={3} onChange={(e) => setF({ ...f, currency: e.target.value.toUpperCase() })} /></Field>
      </div>
      <Field label="Address"><input value={f.address} onChange={(e) => setF({ ...f, address: e.target.value })} /></Field>
      <h4>Units on each floor</h4>
      <div className="row" style={{ alignItems: 'end', marginBottom: 8 }}>
        <Field label="Number of floors (including ground)"><input inputMode="numeric" style={{ maxWidth: 120 }} value={floors.length} onChange={(e) => setFloorCount(Number(e.target.value))} /></Field>
      </div>
      <p className="muted small">For every floor choose the kind of unit and how many. Mix kinds if you need to, for example shops on the ground floor and bedsitters above.</p>
      <div className="floorplan">
        {floors.map((rows, fl) => (
          <div key={fl} className="fp-floor">
            <div className="fp-head"><b>{floorName(fl)}</b><span className="muted small">{floorTotal(rows)} unit{floorTotal(rows) === 1 ? '' : 's'}</span>
              {floors.length > 1 && <button type="button" className="link" onClick={() => setFloors((cur) => cur.map((r, x) => (x === fl ? r : rows.map((q) => ({ ...q })))))}>Copy to all floors</button>}
            </div>
            {rows.map((r, i) => (
              <div key={i} className="fp-row">
                <UnitTypeSelect value={r.type} onChange={(v) => setRow(fl, i, { type: v })} label={`${floorName(fl)} unit type`} />
                <input inputMode="numeric" aria-label={`${floorName(fl)} how many ${r.type}`} value={r.count} onChange={(e) => setRow(fl, i, { count: e.target.value.replace(/\D/g, '').slice(0, 2) })} />
                {rows.length > 1 && <button type="button" className="icon-btn" aria-label="Remove this kind" onClick={() => setFloors((cur) => cur.map((x, k) => (k === fl ? x.filter((_, y) => y !== i) : x)))}>×</button>}
              </div>
            ))}
            <button type="button" className="link" onClick={() => setFloors((cur) => cur.map((x, k) => (k === fl ? [...x, { type: 'Shop', count: '1' }] : x)))}>+ Add shops or another kind of unit on this floor</button>
          </div>
        ))}
      </div>
      {problem && <p className="muted small" style={{ color: '#b91c1c' }}>{problem}</p>}
      <p className="muted small">You can reshape it afterwards with Design plot, add more units, or edit the layout in Settings.</p>
      <label className="check"><input type="checkbox" checked={f.copy} onChange={(e) => setF({ ...f, copy: e.target.checked })} /> Start with the current property's landlord details, payment instructions, rates and M-Pesa settings</label>
      <ErrorBox error={create.error} />
    </Modal>
  )
}
