import { validKePhone } from '../kenya'
import { useState } from 'react'
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import { api } from '../api'
import type { BuildingResponse, Lease, Tenant, TenantRow, UnitDetail, UnitRow } from '../types'
import { floorName, addMonths, money, parseNum, todayStr } from '../util'
import { ErrorBox, Field, Modal, useToast } from './ui'
import { UnitTypeSelect } from './UnitTypeSelect'
import { typicalArea } from '../sizes'

export function TenantFields({ v, set }: { v: { name: string; phone: string; email: string; national_id: string }; set: (p: Partial<typeof v>) => void }) {
  return (
    <>
      <Field label="Full name"><input value={v.name} onChange={(e) => set({ name: e.target.value })} autoComplete="off" /></Field>
      <div className="grid2">
        <Field label="Phone" hint={v.phone.trim() && !validKePhone(v.phone) ? 'Use 07xx, 01xx or +254… e.g. 0712 345 678' : undefined}><input value={v.phone} onChange={(e) => set({ phone: e.target.value })} inputMode="tel" placeholder="07XX XXX XXX" aria-invalid={!!v.phone.trim() && !validKePhone(v.phone)} /></Field>
        <Field label="Email"><input value={v.email} onChange={(e) => set({ email: e.target.value })} type="email" /></Field>
      </div>
      <Field label="National ID"><input value={v.national_id} onChange={(e) => set({ national_id: e.target.value })} /></Field>
    </>
  )
}
const blankTenant = { name: '', phone: '', email: '', national_id: '' }
const fromTenant = (t: Tenant) => ({ name: t.name, phone: t.phone ?? '', email: t.email ?? '', national_id: t.national_id ?? '' })

export function AssignTenantModal({ unit, listPrice, onClose }: { unit: UnitRow; listPrice: number | null; onClose: () => void }) {
  const qc = useQueryClient(), toast = useToast()
  const tenants = useQuery({ queryKey: ['tenants'], queryFn: () => api<TenantRow[]>('/tenants') })
  const free = (tenants.data ?? []).filter((t) => !t.unit_id)
  const [mode, setMode] = useState<'new' | 'existing'>('new')
  const [existing, setExisting] = useState<number | ''>('')
  const [t, setT] = useState(blankTenant)
  const [start, setStart] = useState(todayStr())
  const [end, setEnd] = useState(addMonths(todayStr(), 12))
  const [rentEdit, setRent] = useState<string | null>(null)
  const rent = rentEdit ?? String(listPrice ?? '')
  const [depositEdit, setDeposit] = useState<string | null>(null)
  const deposit = depositEdit ?? rent
  const [garbage, setGarbage] = useState('')
  const [paidEdit, setPaid] = useState<string | null>(null)
  const [method, setMethod] = useState<'cash' | 'mpesa' | 'bank'>('cash')
  const [code, setCode] = useState('')
  const dueNow = (parseNum(rent) ?? 0) + (parseNum(deposit) ?? 0) + (parseNum(garbage) ?? 0)
  // Recorded as paid in full by default; the landlord changes it when the tenant has not paid
  const paid = paidEdit ?? String(dueNow)
  const paidNow = parseNum(paid) ?? 0
  const save = useMutation({
    mutationFn: () => api(`/units/${unit.id}/lease`, { body: {
      ...(mode === 'existing' ? { tenant_id: Number(existing) } : { tenant: { ...t, email: t.email || undefined } }),
      start_date: start, end_date: end || null, monthly_rent: parseNum(rent) ?? 0, deposit: parseNum(deposit) ?? 0, garbage: parseNum(garbage) ?? 0,
      paid: paidNow, paid_method: method, paid_reference: method === 'mpesa' ? code : null,
    } }),
    onSuccess: () => { qc.invalidateQueries(); toast(`Tenant assigned to ${unit.label}`); onClose() },
  })
  const ok = (mode === 'existing' ? !!existing : t.name.trim()) && parseNum(rent) !== null
  return (
    <Modal title={`Assign tenant · ${unit.label}`} onClose={onClose} footer={<button className="btn primary" disabled={!ok || save.isPending} onClick={() => save.mutate()}>{save.isPending ? 'Saving…' : 'Assign tenant'}</button>}>
      <div className="seg wide">
        <button type="button" className={mode === 'new' ? 'on' : ''} onClick={() => setMode('new')}>New tenant</button>
        <button type="button" className={mode === 'existing' ? 'on' : ''} onClick={() => setMode('existing')} disabled={!free.length}>Existing ({free.length})</button>
      </div>
      {mode === 'existing'
        ? <Field label="Tenant"><select value={existing} onChange={(e) => setExisting(e.target.value ? Number(e.target.value) : '')}><option value="">Choose…</option>{free.map((x) => <option key={x.id} value={x.id}>{x.name}</option>)}</select></Field>
        : <TenantFields v={t} set={(p) => setT({ ...t, ...p })} />}
      <h4>Lease</h4>
      <div className="grid2">
        <Field label="Start date"><input type="date" value={start} onChange={(e) => setStart(e.target.value)} /></Field>
        <Field label="End date"><input type="date" value={end} onChange={(e) => setEnd(e.target.value)} /></Field>
        <Field label="Monthly rent (KES)" hint={listPrice === null ? undefined : `Unit price: ${money(listPrice)}`}><input inputMode="decimal" value={rent} onChange={(e) => setRent(e.target.value)} /></Field>
        <Field label="Deposit held (KES)" hint="Defaults to one month's rent"><input inputMode="decimal" value={deposit} onChange={(e) => setDeposit(e.target.value)} /></Field>
        <Field label="Garbage fee per month (KES)" hint="Optional. Added to every bill"><input inputMode="decimal" value={garbage} onChange={(e) => setGarbage(e.target.value)} placeholder="0" /></Field>
      </div>
      <h4>Paid at move-in</h4>
      <div className="grid2">
        <Field label="Total paid (KES)" hint={`Due now: ${money(dueNow)} (rent + deposit${parseNum(garbage) ? ' + garbage' : ''})`}><input inputMode="decimal" value={paid} onChange={(e) => setPaid(e.target.value)} placeholder="0" /></Field>
        <Field label="Paid by"><select value={method} onChange={(e) => setMethod(e.target.value as any)}><option value="cash">Cash</option><option value="mpesa">M-Pesa</option><option value="bank">Bank</option></select></Field>
        {method === 'mpesa' && paidNow > (parseNum(deposit) ?? 0) && <Field label="M-Pesa code"><input value={code} onChange={(e) => setCode(e.target.value.toUpperCase())} placeholder="SGH7K2LMNP" /></Field>}
      </div>
      <div className="row" style={{ gap: 8, flexWrap: 'wrap' }}>
        <button type="button" className="btn sm" onClick={() => setPaid('0')} disabled={paidNow === 0}>Not paid yet</button>
        <button type="button" className="btn sm" onClick={() => setPaid(null)} disabled={paidEdit === null}>Paid in full</button>
      </div>
      {paidNow > 0 && (
        <p className="muted small">
          {paidNow < (parseNum(deposit) ?? 0) ? `The deposit is only part paid (${money(paidNow)} of ${money(parseNum(deposit) ?? 0)}). ` : ''}
          The deposit is held for the tenant and is not counted as rent. {paidNow > (parseNum(deposit) ?? 0) ? `${money(paidNow - (parseNum(deposit) ?? 0))} is recorded as a payment and applied to the first bill. ` : ''}
          {paidNow < dueNow ? `Still to pay: ${money(dueNow - paidNow)}.` : paidNow > dueNow ? `${money(paidNow - dueNow)} extra is kept as credit.` : 'Paid in full.'}
        </p>
      )}
      <ErrorBox error={save.error} />
    </Modal>
  )
}

export function EditTenancyModal({ d, onClose }: { d: UnitDetail; onClose: () => void }) {
  const qc = useQueryClient(), toast = useToast()
  const lease = d.lease as Lease, tenant = d.tenant as Tenant
  const [t, setT] = useState(fromTenant(tenant))
  const [start, setStart] = useState(lease.start_date)
  const [end, setEnd] = useState(lease.end_date ?? '')
  const [rent, setRent] = useState(String(lease.monthly_rent))
  const [deposit, setDeposit] = useState(String(lease.deposit))
  const [garbage, setGarbage] = useState(String(lease.garbage ?? 0))
  const save = useMutation({
    mutationFn: async () => {
      await api(`/tenants/${tenant.id}`, { method: 'PUT', body: { ...t, email: t.email } })
      await api(`/leases/${lease.id}`, { method: 'PUT', body: { start_date: start, end_date: end || null, monthly_rent: parseNum(rent) ?? 0, deposit: parseNum(deposit) ?? 0, garbage: parseNum(garbage) ?? 0 } })
    },
    onSuccess: () => { qc.invalidateQueries(); toast('Saved'); onClose() },
  })
  return (
    <Modal title="Edit tenant & lease" onClose={onClose} footer={<button className="btn primary" disabled={!t.name.trim() || save.isPending} onClick={() => save.mutate()}>Save</button>}>
      <TenantFields v={t} set={(p) => setT({ ...t, ...p })} />
      <h4>Lease</h4>
      <div className="grid2">
        <Field label="Start date"><input type="date" value={start} onChange={(e) => setStart(e.target.value)} /></Field>
        <Field label="End date"><input type="date" value={end} onChange={(e) => setEnd(e.target.value)} /></Field>
        <Field label="Monthly rent (KES)" hint="Applies to future bills"><input inputMode="decimal" value={rent} onChange={(e) => setRent(e.target.value)} /></Field>
        <Field label="Deposit held (KES)"><input inputMode="decimal" value={deposit} onChange={(e) => setDeposit(e.target.value)} /></Field>
        <Field label="Garbage fee per month (KES)" hint="Optional. Applies to future bills"><input inputMode="decimal" value={garbage} onChange={(e) => setGarbage(e.target.value)} /></Field>
      </div>
      <ErrorBox error={save.error} />
    </Modal>
  )
}

export function MoveOutModal({ d, onClose }: { d: UnitDetail; onClose: () => void }) {
  const qc = useQueryClient(), toast = useToast()
  const lease = d.lease as Lease
  const [date, setDate] = useState(todayStr())
  const [deduct, setDeduct] = useState('0')
  const [refundTouched, setRefundTouched] = useState<string | null>(null)
  const ded = parseNum(deduct) ?? 0
  const refund = refundTouched ?? String(Math.max(0, lease.deposit - ded))
  const [apply, setApply] = useState(true)
  const [note, setNote] = useState('')
  const owed = d.summary.balance
  const over = ded + (parseNum(refund) ?? 0) > lease.deposit
  const save = useMutation({
    mutationFn: () => api<{ applied_to_balance: number; unpaid_balance: number }>(`/leases/${lease.id}/move-out`, { body: { moved_out_on: date, deposit_refunded: parseNum(refund) ?? 0, deposit_deductions: ded, apply_deductions_to_balance: apply, note: note || null } }),
    onSuccess: (r) => { qc.invalidateQueries(); toast(r.unpaid_balance > 0 ? `Moved out. ${money(r.unpaid_balance)} remains unpaid.` : 'Moved out. Unit is now vacant.'); onClose() },
  })
  return (
    <Modal title={`Move out · ${d.unit.label}`} onClose={onClose} footer={<button className="btn danger" disabled={over || save.isPending} onClick={() => save.mutate()}>{save.isPending ? 'Saving…' : 'End lease & mark vacant'}</button>}>
      <p>Ending the lease for <b>{d.tenant?.name}</b>. The unit turns grey (vacant) and billing stops.</p>
      {owed > 0 && <div className="warn">Outstanding balance: <b>{money(owed)}</b>. Deduct it from the deposit below, or it stays on record as unpaid.</div>}
      <div className="grid2">
        <Field label="Move-out date"><input type="date" value={date} onChange={(e) => setDate(e.target.value)} /></Field>
        <Field label="Deposit held"><input value={money(lease.deposit)} disabled /></Field>
        <Field label="Deductions (KES)" hint="Damages, unpaid bills…"><input inputMode="decimal" value={deduct} onChange={(e) => { setDeduct(e.target.value); setRefundTouched(null) }} /></Field>
        <Field label="Refund to tenant (KES)"><input inputMode="decimal" value={refund} onChange={(e) => setRefundTouched(e.target.value)} /></Field>
      </div>
      {over && <div className="error-box">Deductions + refund exceed the deposit held.</div>}
      {ded > 0 && owed > 0 && <label className="check"><input type="checkbox" checked={apply} onChange={(e) => setApply(e.target.checked)} /> Apply deductions to the unpaid bills</label>}
      <Field label="Note"><textarea rows={2} value={note} onChange={(e) => setNote(e.target.value)} placeholder="Condition of unit, keys returned…" /></Field>
      <ErrorBox error={save.error} />
    </Modal>
  )
}

export function EditUnitModal({ d, onClose }: { d: UnitDetail; onClose: () => void }) {
  const qc = useQueryClient(), toast = useToast()
  const u = d.unit
  const [f, setF] = useState({ price: String(u.price ?? ''), label: u.label, type: u.type, size: u.size_sqm == null ? '' : String(u.size_sqm), width: u.width_m == null ? '' : String(u.width_m), length: u.length_m == null ? '' : String(u.length_m), notes: u.notes ?? '', wing: (u.wing ?? '') as '' | 'N' | 'E' | 'S' | 'W', balcony: u.balcony == null ? '' : u.balcony ? 'yes' : 'no', water_mode: u.water_mode, water_flat: String(u.water_flat || ''), elec_mode: u.elec_mode, elec_flat: String(u.elec_flat || '') })
  const area = parseNum(f.width) && parseNum(f.length) ? Math.round(parseNum(f.width)! * parseNum(f.length)! * 10) / 10 : null
  const save = useMutation({
    mutationFn: () => api(`/units/${u.id}`, { method: 'PUT', body: { price: f.price.trim() ? parseNum(f.price) : null, label: f.label, type: f.type, size_sqm: area ?? parseNum(f.size), width_m: parseNum(f.width), length_m: parseNum(f.length), notes: f.notes || null, wing: f.wing || null, balcony: f.balcony ? f.balcony === 'yes' : null, water_mode: f.water_mode, water_flat: parseNum(f.water_flat) ?? 0, elec_mode: f.elec_mode, elec_flat: parseNum(f.elec_flat) ?? 0 } }),
    onSuccess: () => { qc.invalidateQueries(); toast('Unit updated'); onClose() },
  })
  const del = useMutation({ mutationFn: () => api(`/units/${u.id}`, { method: 'DELETE' }), onSuccess: () => { qc.invalidateQueries(); toast('Unit deleted'); onClose() } })
  return (
    <Modal title={`Edit unit ${u.label}`} onClose={onClose} footer={<>{!d.lease && !(d.summary.balance > 0) && <button className="btn ghost danger" style={{ marginRight: 'auto' }} onClick={() => confirm(`Delete unit ${u.label}? Tenant and billing records are kept.`) && del.mutate()}>Delete unit</button>}<button className="btn primary" onClick={() => save.mutate()} disabled={save.isPending || !f.label.trim() || !f.type.trim() || (!!f.price.trim() && parseNum(f.price) === null)}>Save</button></>}>
      <div className="grid3">
        <Field label="Unit name"><input value={f.label} maxLength={12} onChange={(e) => setF({ ...f, label: e.target.value })} /></Field>
        <Field label="Type"><UnitTypeSelect value={f.type} onChange={(type) => setF((x) => ({ ...x, type }))} /></Field>
        <Field label="Size (m²)" hint={area !== null ? 'From width × length' : f.size.trim() ? undefined : `Estimate: ${typicalArea(f.type)} m²`}><input inputMode="decimal" disabled={area !== null} value={area ?? f.size} onChange={(e) => setF({ ...f, size: e.target.value })} /></Field>
        <Field label="Width (m)" hint="Front of the unit, shown in 3D"><input inputMode="decimal" value={f.width} onChange={(e) => setF({ ...f, width: e.target.value })} /></Field>
        <Field label="Length (m)"><input inputMode="decimal" value={f.length} onChange={(e) => setF({ ...f, length: e.target.value })} /></Field>
      </div>
      <Field label="Balcony" hint={f.type.toLowerCase() === 'shop' ? 'Shops have an awning instead of a balcony' : 'Shown on multi-side building styles'}>
        <select value={f.balcony} onChange={(e) => setF({ ...f, balcony: e.target.value })}><option value="">Same as building design</option><option value="yes">Has a balcony</option><option value="no">No balcony</option></select>
      </Field>
      <Field label="Wing (multi-side building styles)"><select value={f.wing} onChange={(e) => setF({ ...f, wing: e.target.value as any })}><option value="">Automatic</option><option value="N">North</option><option value="E">East</option><option value="S">South</option><option value="W">West</option></select></Field>
      <Field label="Monthly price for this unit (KES)" hint={d.standard_price === null ? 'No standard price for this type yet. Set one under Settings.' : `Leave empty to use the standard ${u.type} price, ${money(d.standard_price)}.${d.lease ? ' The current lease keeps its rent.' : ''}`}>
        <input inputMode="decimal" value={f.price} placeholder={d.standard_price === null ? '' : String(d.standard_price)} onChange={(e) => setF({ ...f, price: e.target.value })} />
      </Field>
      <h4>Default utility billing</h4>
      <div className="grid2">
        <Field label="Water"><select value={f.water_mode} onChange={(e) => setF({ ...f, water_mode: e.target.value as any })}><option value="metered">Meter readings</option><option value="flat">Flat amount</option><option value="none">Not billed</option></select></Field>
        <Field label="Flat water (KES)"><input inputMode="decimal" value={f.water_flat} disabled={f.water_mode !== 'flat'} onChange={(e) => setF({ ...f, water_flat: e.target.value })} /></Field>
        <Field label="Electricity"><select value={f.elec_mode} onChange={(e) => setF({ ...f, elec_mode: e.target.value as any })}><option value="metered">Meter readings</option><option value="flat">Fixed charge</option><option value="token">Prepaid token top-up</option><option value="none">Not billed</option></select></Field>
        <Field label="Fixed / token (KES)"><input inputMode="decimal" value={f.elec_flat} disabled={f.elec_mode !== 'flat' && f.elec_mode !== 'token'} onChange={(e) => setF({ ...f, elec_flat: e.target.value })} /></Field>
      </div>
      <Field label="Notes"><textarea rows={2} value={f.notes} onChange={(e) => setF({ ...f, notes: e.target.value })} /></Field>
      <ErrorBox error={save.error} />
    </Modal>
  )
}

/** Builds a new unit into the blank spot a deleted one left. */
export function AddAtSpotModal({ spot, onClose, onAdded }: { spot: { id: number; floor: number }; onClose: () => void; onAdded: (unitId: number) => void }) {
  const qc = useQueryClient(), toast = useToast()
  const [type, setType] = useState('1BR')
  const add = useMutation({
    mutationFn: () => api<{ created: string[]; units: UnitRow[] }>('/units', { body: { kind: type.toLowerCase() === 'shop' ? 'shop' : 'apartment', count: 1, floor: spot.floor, type: type.trim() || '1BR', fill: [spot.id] } }),
    onSuccess: async (r) => {
      await qc.invalidateQueries()
      toast(`Added ${r.created[0]}`)
      onClose()
      const unit = r.units.find((u) => u.label === r.created[0])
      if (unit) onAdded(unit.id)
    },
  })
  return (
    <Modal title={`Add a unit · ${floorName(spot.floor)}`} onClose={onClose} footer={<button className="btn primary" disabled={add.isPending} onClick={() => add.mutate()}>{add.isPending ? 'Adding…' : 'Add unit'}</button>}>
      <Field label="Type"><UnitTypeSelect value={type} onChange={setType} /></Field>
      <p className="muted small">The new unit takes this empty spot and starts as vacant.</p>
      <ErrorBox error={add.error} />
    </Modal>
  )
}

/** Moves the tenant to a vacant unit in the same property. */
export function TransferModal({ d, onClose, onMoved }: { d: UnitDetail; onClose: () => void; onMoved: (unitId: number) => void }) {
  const qc = useQueryClient(), toast = useToast()
  // taken once: after the move this unit reloads with no tenant while the dialog is still open
  const [{ lease, tenant }] = useState(() => ({ lease: d.lease as Lease, tenant: d.tenant as Tenant }))
  const q = useQuery({ queryKey: ['building'], queryFn: () => api<BuildingResponse>('/building') })
  const vacant = (q.data?.units ?? []).filter((u) => u.status === 'vacant' && !(u.balance > 0) && u.id !== d.unit.id)
  const [to, setTo] = useState<number | ''>('')
  const [date, setDate] = useState(todayStr())
  const [rentEdit, setRent] = useState<string | null>(null)
  const [deposit, setDeposit] = useState(String(lease.deposit))
  const target = vacant.find((u) => u.id === to)
  const rent = rentEdit ?? String(target?.list_price ?? lease.monthly_rent)
  const move = useMutation({
    mutationFn: () => api(`/leases/${lease.id}/transfer`, { body: { unit_id: to, date, monthly_rent: parseNum(rent) ?? 0, deposit: parseNum(deposit) ?? 0 } }),
    onSuccess: async () => { await qc.invalidateQueries(); toast(`${tenant.name} moved to ${target?.label}`); onClose(); onMoved(Number(to)) },
  })
  const owes = d.summary.balance > 0
  return (
    <Modal title={`Move ${tenant.name} from ${d.unit.label}`} onClose={onClose} footer={<button className="btn primary" disabled={!to || !date || owes || parseNum(rent) === null || parseNum(deposit) === null || move.isPending} onClick={() => move.mutate()}>{move.isPending ? 'Moving…' : 'Move tenant'}</button>}>
      {owes && <div className="warn">Money is still owed on {d.unit.label}. Record the payment before moving the tenant.</div>}
      {!vacant.length && <div className="warn">There is no vacant unit to move to.</div>}
      <Field label="Move to">
        <select value={to} onChange={(e) => { setTo(e.target.value ? Number(e.target.value) : ''); setRent(null) }}>
          <option value="">Choose a vacant unit…</option>
          {vacant.map((u) => <option key={u.id} value={u.id}>{u.label} · {floorName(u.floor)} · {u.type}{u.list_price !== null ? ` · ${money(u.list_price)}` : ''}</option>)}
        </select>
      </Field>
      <div className="grid2">
        <Field label="Move date"><input type="date" value={date} min={lease.start_date} onChange={(e) => setDate(e.target.value)} /></Field>
        <Field label="New monthly rent (KES)"><input inputMode="decimal" value={rent} onChange={(e) => setRent(e.target.value)} /></Field>
        <Field label="Deposit held (KES)" hint={`Currently ${money(lease.deposit)}`}><input inputMode="decimal" value={deposit} onChange={(e) => setDeposit(e.target.value)} /></Field>
      </div>
      <p className="muted small">The old tenancy is kept in history. Any credit moves with the tenant. If this month is already billed on {d.unit.label}, don’t bill the new unit for it again.</p>
      <ErrorBox error={move.error} />
    </Modal>
  )
}
