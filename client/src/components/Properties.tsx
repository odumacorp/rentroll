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
                <div className="prop-top"><b>{p.name}</b>{p.id === q.data!.current && <span className="pill ok">Open</span>}</div>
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

function AddProperty({ onClose, onCreated }: { onClose: () => void; onCreated: (id: number) => void }) {
  const [f, setF] = useState({ name: '', location: '', address: '', currency: 'KES', floors: '3', per_floor: '4', copy: true })
  const create = useMutation({
    mutationFn: () => api<{ id: number }>('/buildings', { body: { name: f.name, location: f.location || null, address: f.address || null, currency: f.currency, floors: Number(f.floors) || 1, per_floor: Number(f.per_floor) || 1, copy_from_current: f.copy } }),
    onSuccess: (r) => { onCreated(r.id); onClose() },
  })
  return (
    <Modal title="Add a property" onClose={onClose} footer={<button className="btn primary" disabled={!f.name.trim() || create.isPending} onClick={() => create.mutate()}>{create.isPending ? 'Creating…' : 'Create property'}</button>}>
      <Field label="Name"><input value={f.name} onChange={(e) => setF({ ...f, name: e.target.value })} placeholder="e.g. Pwani Court" autoFocus /></Field>
      <div className="grid2">
        <Field label="Location (town / area)"><input value={f.location} onChange={(e) => setF({ ...f, location: e.target.value })} placeholder="Nyali, Mombasa" /></Field>
        <Field label="Currency"><input value={f.currency} maxLength={3} onChange={(e) => setF({ ...f, currency: e.target.value.toUpperCase() })} /></Field>
      </div>
      <Field label="Address"><input value={f.address} onChange={(e) => setF({ ...f, address: e.target.value })} /></Field>
      <h4>Starting layout</h4>
      <div className="grid2">
        <Field label="Floors"><input inputMode="numeric" value={f.floors} onChange={(e) => setF({ ...f, floors: e.target.value })} /></Field>
        <Field label="Units per floor"><input inputMode="numeric" value={f.per_floor} onChange={(e) => setF({ ...f, per_floor: e.target.value })} /></Field>
      </div>
      <p className="muted small">You can reshape it afterwards with Design plot, add shops, or edit the layout in Settings.</p>
      <label className="check"><input type="checkbox" checked={f.copy} onChange={(e) => setF({ ...f, copy: e.target.checked })} /> Start with the current property's landlord details, payment instructions, rates and M-Pesa settings</label>
      <ErrorBox error={create.error} />
    </Modal>
  )
}
