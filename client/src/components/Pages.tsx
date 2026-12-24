import { IconPicker } from './BuildingIcon'
import { SecurityCard } from './SignInMethods'
import { LIVE } from '../live'
import { useState } from 'react'
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import { api, openBillPdf, setToken } from '../api'
import type { Bill, BuildingResponse, Building } from '../types'
import { BILL_LABEL, fmtDate, money, periodLabel, thisMonth } from '../util'
import { GenerateBillsModal, PaymentModal } from './BillForms'
import { MessageLogModal, NotifyModal } from './Notify'
import { PricingEditor } from './PricingEditor'
import { Chip, ErrorBox, Field, Spinner, useToast } from './ui'

const BILL_COLOR = { paid: '#16a34a', partial: '#f59e0b', unpaid: '#eab308', overdue: '#dc2626' } as const

// ---------------- Bills ----------------
export function BillsPage({ onOpenUnit }: { onOpenUnit: (id: number) => void }) {
  const toast = useToast()
  const qc = useQueryClient()
  const cfg = qc.getQueryData<BuildingResponse>(['building'])
  const [period, setPeriod] = useState(thisMonth())
  const [status, setStatus] = useState('')
  const [gen, setGen] = useState(false)
  const [pay, setPay] = useState<Bill | null>(null)
  const [sel, setSel] = useState<Set<number>>(new Set())
  const [notify, setNotify] = useState<null | { billIds?: number[]; overdue?: boolean }>(null)
  const [log, setLog] = useState(false)
  const q = useQuery({ queryKey: ['bills', period], queryFn: () => api<Bill[]>(`/bills?period=${period}`) })
  const all = q.data ?? []
  const rows = status ? all.filter((b) => b.status === status) : all
  const total = all.reduce((s, b) => s + b.total, 0), paid = all.reduce((s, b) => s + b.paid, 0)
  return (
    <div className="page">
      <div className="page-head">
        <div><h1>Bills</h1><p className="muted">{periodLabel(period)} · {all.length} bills · {money(paid)} of {money(total)} collected</p></div>
        <div className="row"><input type="month" value={period} onChange={(e) => { e.target.value && setPeriod(e.target.value); setSel(new Set()) }} aria-label="Month" /><button className="btn" onClick={() => setLog(true)}>Sent messages</button><button className="btn" onClick={() => setNotify({ overdue: true })}>Remind overdue</button><button className="btn primary" onClick={() => setGen(true)}>Generate bills</button></div>
      </div>
      <div className="chips">
        {['', 'overdue', 'unpaid', 'partial', 'paid'].map((s) => <button key={s} className={'filter' + (status === s ? ' on' : '')} onClick={() => setStatus(s)}>{s ? BILL_LABEL[s as keyof typeof BILL_LABEL] : 'All'}{s ? ` (${all.filter((b) => b.status === s).length})` : ''}</button>)}
      </div>
      {sel.size > 0 && (
        <div className="selbar" role="region" aria-label="Selected bills">
          <b>{sel.size} selected</b>
          <button className="btn sm" onClick={() => setNotify({ billIds: [...sel] })}>Send notice / reminder…</button>
          <button className="btn sm ghost" onClick={() => setSel(new Set())}>Clear</button>
        </div>
      )}
      {q.isLoading ? <Spinner /> : rows.length === 0 ? <div className="card"><p className="muted">No bills {status ? 'with this status ' : ''}for {periodLabel(period)}. Use “Generate bills” to create them for every occupied unit.</p></div> : (
        <div className="card table-card">
          <table className="table">
            <thead><tr><th className="chk"><input type="checkbox" aria-label="Select all" checked={rows.length > 0 && rows.every((b) => sel.has(b.id))} onChange={(e) => setSel(e.target.checked ? new Set(rows.map((b) => b.id)) : new Set())} /></th><th>Unit</th><th>Tenant</th><th className="num">Total</th><th className="num">Balance</th><th>Due</th><th>Status</th><th /></tr></thead>
            <tbody>
              {rows.map((b) => (
                <tr key={b.id} className={sel.has(b.id) ? 'picked' : ''}>
                  <td className="chk"><input type="checkbox" aria-label={`Select ${b.unit_label}`} checked={sel.has(b.id)} onChange={(e) => { const n = new Set(sel); e.target.checked ? n.add(b.id) : n.delete(b.id); setSel(n) }} /></td>
                  <td><button className="link strong" onClick={() => onOpenUnit(b.unit_id)}>{b.unit_label}</button></td>
                  <td>{b.tenant_name}</td>
                  <td className="num">{money(b.total)}</td>
                  <td className={'num' + (b.balance > 0 ? ' neg' : '')}>{money(b.balance)}</td>
                  <td>{fmtDate(b.due_date)}</td>
                  <td><Chip color={BILL_COLOR[b.status]}>{BILL_LABEL[b.status]}</Chip></td>
                  <td className="row-actions">
                    <button className="btn sm" onClick={() => openBillPdf(b.id).catch((e) => toast(e.message, 'err'))}>PDF</button>
                    {b.balance > 0 && <button className="btn sm" onClick={() => setPay(b)}>Pay</button>}
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
      {gen && <GenerateBillsModal onClose={() => setGen(false)} />}
      {notify && <NotifyModal source={{ kind: 'bills', ...notify }} title={notify.overdue ? 'Remind everyone who is overdue' : `Notify ${notify.billIds!.length} bill${notify.billIds!.length === 1 ? '' : 's'}`} onClose={() => { setNotify(null); setSel(new Set()) }} />}
      {log && <MessageLogModal onClose={() => setLog(false)} />}
      {pay && <PaymentModal unitId={pay.unit_id} unitLabel={pay.unit_label ?? ''} bills={[pay]} defaultBillId={pay.id} tenantPhone={null} daraja={!!cfg?.config.daraja} onClose={() => setPay(null)} />}
    </div>
  )
}

// ---------------- Settings ----------------
function LayoutEditor({ onDone }: { onDone: () => void }) {
  const qc = useQueryClient(), toast = useToast()
  const cur = qc.getQueryData<BuildingResponse>(['building'])!
  const initial = (() => {
    const m = new Map<number, string[]>()
    cur.units.forEach((u) => m.set(u.floor, [...(m.get(u.floor) ?? []), u.label]))
    return [...m.entries()].sort((a, b) => a[0] - b[0]).map(([, l]) => l.join(', '))
  })()
  const [floors, setFloors] = useState<string[]>(initial) // index 0 = ground
  const [nFloors, setNFloors] = useState(String(initial.length))
  const [perFloor, setPerFloor] = useState('4')
  const generate = () => {
    const nf = Math.max(1, Math.min(30, Number(nFloors) || 1)), pf = Math.max(1, Math.min(20, Number(perFloor) || 1))
    const letters = 'ABCDEFGHJKLMNPQRSTUVWXYZ'
    setFloors(Array.from({ length: nf }, (_, f) => Array.from({ length: pf }, (_, i) => `${f === 0 ? 'G' : letters[(f - 1) % letters.length]}${i + 1}`).join(', ')))
  }
  const parsed = floors.map((f) => f.split(/[\s,;]+/).map((x) => x.trim()).filter(Boolean))
  const save = useMutation({
    mutationFn: () => api('/building/layout', { method: 'PUT', body: { floors: parsed } }),
    onSuccess: () => { qc.invalidateQueries(); toast('Building layout updated'); onDone() },
  })
  const count = parsed.flat().length
  return (
    <div>
      <div className="grid3 gen-layout">
        <Field label="Floors"><input inputMode="numeric" value={nFloors} onChange={(e) => setNFloors(e.target.value)} /></Field>
        <Field label="Units per floor"><input inputMode="numeric" value={perFloor} onChange={(e) => setPerFloor(e.target.value)} /></Field>
        <button className="btn" type="button" onClick={generate}>Auto-fill labels</button>
      </div>
      <p className="muted small">One line per floor, ground floor first. Separate unit labels with commas. Existing units keep their tenants and history when their label is unchanged.</p>
      {floors.map((f, i) => (
        <Field key={i} label={i === 0 ? 'Ground floor' : `Floor ${i}`}>
          <div className="row"><input value={f} onChange={(e) => setFloors(floors.map((x, j) => (j === i ? e.target.value : x)))} placeholder="A1, A2, A3" />
            <button type="button" className="icon-btn" aria-label="Remove floor" onClick={() => floors.length > 1 && setFloors(floors.filter((_, j) => j !== i))}>✕</button></div>
        </Field>
      ))}
      <div className="row"><button className="btn ghost" type="button" onClick={() => setFloors([...floors, ''])}>+ Add floor</button><span className="muted">{count} units on {floors.length} floors</span></div>
      <ErrorBox error={save.error} />
      <div className="actions"><button className="btn primary" disabled={save.isPending || parsed.some((p) => !p.length)} onClick={() => save.mutate()}>Apply layout</button></div>
    </div>
  )
}

export function SettingsPage({ onLogout, onPropertyDeleted }: { onLogout: () => void; onPropertyDeleted: () => void }) {
  const qc = useQueryClient(), toast = useToast()
  const q = useQuery({ queryKey: ['building'], queryFn: () => api<BuildingResponse>('/building') })
  const [f, setF] = useState<Building | null>(null)
  const [editLayout, setEditLayout] = useState(false)
  const [pw, setPw] = useState({ current: '', next: '' })
  const b = f ?? q.data?.building
  const set = (p: Partial<Building>) => setF({ ...(b as Building), ...p })
  const save = useMutation({
    mutationFn: () => api('/building', { method: 'PUT', body: { ...b, due_day: Number(b!.due_day), water_rate: Number(b!.water_rate), electricity_rate: Number(b!.electricity_rate), mpesa_enabled: !!b!.mpesa_enabled } }),
    onSuccess: () => { qc.invalidateQueries(); toast('Settings saved'); setF(null) },
  })
  const delProp = useMutation({ mutationFn: () => api(`/buildings/${q.data!.building.id}`, { method: 'DELETE' }), onSuccess: () => { toast('Property deleted'); onPropertyDeleted() } })
  const changePw = useMutation({ mutationFn: () => api('/auth/password', { body: pw }), onSuccess: () => { toast('Password changed'); setPw({ current: '', next: '' }) } })
  if (!b || !q.data) return <Spinner />
  const cfg = q.data.config
  return (
    <div className="page narrow">
      <div className="page-head"><h1>Settings</h1><button className="btn ghost" onClick={onLogout}>Sign out</button></div>

      <section className="card">
        <h3>Building & landlord details <small className="muted">(shown on bills)</small></h3>
        <Field label="Icon and colour"><IconPicker name={b.name} icon={b.icon ?? null} color={b.icon_color ?? null} onChange={(v) => set(v)} /></Field>
        <Field label="Building name"><input value={b.name} onChange={(e) => set({ name: e.target.value })} /></Field>
        <Field label="Location (town / area)"><input value={b.location ?? ''} onChange={(e) => set({ location: e.target.value })} placeholder="e.g. Nyali, Mombasa" /></Field>
        <Field label="Address"><input value={b.address ?? ''} onChange={(e) => set({ address: e.target.value })} /></Field>
        <Field label="Landlord / company name on bills"><input value={b.landlord_display_name ?? ''} onChange={(e) => set({ landlord_display_name: e.target.value })} /></Field>
        <div className="grid2">
          <Field label="Phone"><input value={b.landlord_phone ?? ''} onChange={(e) => set({ landlord_phone: e.target.value })} /></Field>
          <Field label="Email"><input value={b.landlord_email ?? ''} onChange={(e) => set({ landlord_email: e.target.value })} /></Field>
        </div>
        <Field label="Payment instructions"><textarea rows={3} value={b.payment_instructions ?? ''} onChange={(e) => set({ payment_instructions: e.target.value })} placeholder="Bank details, who to send confirmation to…" /></Field>
        <h3>Billing defaults</h3>
        <div className="grid3">
          <Field label="Rent due day" hint="Day of month (1–28)"><input inputMode="numeric" value={b.due_day} onChange={(e) => set({ due_day: e.target.value as any })} /></Field>
          <Field label="Water rate / unit"><input inputMode="decimal" value={b.water_rate} onChange={(e) => set({ water_rate: e.target.value as any })} /></Field>
          <Field label="Electricity rate / unit"><input inputMode="decimal" value={b.electricity_rate} onChange={(e) => set({ electricity_rate: e.target.value as any })} /></Field>
        </div>
        <h3>M-Pesa</h3>
        <label className="check"><input type="checkbox" checked={!!b.mpesa_enabled} onChange={(e) => set({ mpesa_enabled: e.target.checked ? 1 : 0 })} /> Show M-Pesa details on bills</label>
        <div className="grid2">
          <Field label="Paybill / Till number"><input value={b.mpesa_shortcode ?? ''} onChange={(e) => set({ mpesa_shortcode: e.target.value })} /></Field>
          <Field label="Account number"><select value={b.mpesa_account_hint ? 'unit' : ''} onChange={(e) => set({ mpesa_account_hint: e.target.value })}><option value="unit">Tenant uses their unit label</option><option value="">Not required (Till)</option></select></Field>
        </div>
        <ErrorBox error={save.error} />
        <div className="actions"><button className="btn primary" disabled={!f || save.isPending} onClick={() => save.mutate()}>Save changes</button></div>
        <ul className="integrations">
          <li><i className={cfg.daraja ? 'on' : ''} />M-Pesa API (STK push & auto-reconcile): {cfg.daraja ? 'connected' : 'not configured. Manual transaction codes work.'}</li>
          <li><i className={cfg.sms ? 'on' : ''} />SMS gateway: {cfg.sms ? 'connected' : 'not configured. Sends are logged as demo.'}</li>
          <li><i className={cfg.email ? 'on' : ''} />Email (SMTP): {cfg.email ? 'connected' : 'not configured. Sends are logged as demo.'}</li>
        </ul>
      </section>

      <section className="card">
        <div className="card-title"><h3>Building layout</h3>{!editLayout && <button className="link" onClick={() => setEditLayout(true)}>Edit floors & units</button>}</div>
        {editLayout ? <LayoutEditor onDone={() => setEditLayout(false)} /> : <p className="muted">{new Set(q.data.units.map((u) => u.floor)).size} floors · {q.data.units.length} units. Set how many floors and units there are and how each unit is labelled.</p>}
      </section>

      <section className="card">
        <h3>Units & prices</h3>
        <PricingEditor key={q.data.building.id} data={q.data} />
      </section>

      <section className="card">
        <h3>Delete this property</h3>
        <p className="muted small">Only possible while it has no tenant or billing history, for example a property added by mistake.</p>
        <ErrorBox error={delProp.error} />
        <button className="btn ghost danger" onClick={() => confirm(`Delete ${b.name}? This cannot be undone.`) && delProp.mutate()}>Delete {b.name}</button>
      </section>

      {LIVE && <SecurityCard />}

      <section className="card">
        <h3>Change password</h3>
        <div className="grid2">
          <Field label="Current password"><input type="password" autoComplete="current-password" value={pw.current} onChange={(e) => setPw({ ...pw, current: e.target.value })} /></Field>
          <Field label="New password"><input type="password" autoComplete="new-password" value={pw.next} onChange={(e) => setPw({ ...pw, next: e.target.value })} /></Field>
        </div>
        <ErrorBox error={changePw.error} />
        <div className="actions"><button className="btn" disabled={!pw.current || pw.next.length < 8 || changePw.isPending} onClick={() => changePw.mutate()}>Update password</button></div>
      </section>
    </div>
  )
}

export const signOut = () => {
  if (LIVE) api('/auth/logout', { method: 'POST', body: {} }).catch(() => {}) // revoke on the server; ignore failures
  setToken(null); window.dispatchEvent(new Event('rentroll:logout'))
}
