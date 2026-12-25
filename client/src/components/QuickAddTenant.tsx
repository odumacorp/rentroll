import { useMemo, useRef, useState } from 'react'
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import { api } from '../api'
import type { BuildingResponse, TenantGroup, TenantRow } from '../types'
import { money, parseNum, todayStr } from '../util'
import { validKePhone } from '../kenya'
import { ErrorBox, Field, Modal, useToast } from './ui'

const digits = (s: string) => s.replace(/\D/g, '')

/** Fast entry: type the person, pick a vacant unit, save, and the form is ready for the next tenant. */
export function QuickAddTenant({ groups, existing, onClose }: { groups: TenantGroup[]; existing: TenantRow[]; onClose: () => void }) {
  const qc = useQueryClient(), toast = useToast()
  const b = useQuery({ queryKey: ['building'], queryFn: () => api<BuildingResponse>('/building') })
  const vacant = useMemo(() => (b.data?.units ?? []).filter((u) => !u.blank && !u.tenant_name && u.status === 'vacant').sort((x, y) => x.floor - y.floor || x.position - y.position), [b.data])
  const [p, setP] = useState({ name: '', phone: '', email: '', national_id: '' })
  const [unitId, setUnitId] = useState<number | ''>('')
  const [rentEdit, setRent] = useState<string | null>(null)
  const [depositEdit, setDeposit] = useState<string | null>(null)
  const [start, setStart] = useState(todayStr())
  const [end, setEnd] = useState('')
  const [group, setGroup] = useState('')
  const [paidEdit, setPaid] = useState<string | null>(null)
  const [method, setMethod] = useState<'cash' | 'mpesa' | 'bank'>('cash')
  const [code, setCode] = useState('')
  const [more, setMore] = useState(false)
  const [added, setAdded] = useState<{ name: string; unit: string | null }[]>([])
  const nameRef = useRef<HTMLInputElement>(null)
  const unit = vacant.find((u) => u.id === unitId)
  const listPrice = unit ? unit.list_price ?? unit.price ?? null : null
  const rent = rentEdit ?? (listPrice !== null ? String(listPrice) : '')
  const deposit = depositEdit ?? rent

  const dupe = p.phone.trim().length >= 9 ? existing.find((t) => t.phone && digits(t.phone).slice(-9) === digits(p.phone).slice(-9)) : undefined
  const phoneBad = !!p.phone.trim() && !validKePhone(p.phone)
  const emailBad = !!p.email.trim() && !/^\S+@\S+\.\S+$/.test(p.email.trim())
  const rentBad = !!unit && (parseNum(rent) === null || (parseNum(rent) ?? 0) < 0)
  // Recorded as paid in full by default; change it, or tap Not paid yet, when the tenant has not paid
  const paid = paidEdit ?? String((parseNum(deposit) ?? 0) + (parseNum(rent) ?? 0))
  const paidNow = parseNum(paid) ?? 0
  const codeBad = paidNow > 0 && method === 'mpesa' && !/^[A-Za-z0-9]{8,12}$/.test(code.trim())
  const ok = !codeBad && !!p.name.trim() && !phoneBad && !emailBad && !rentBad && !(end && end < start)

  const save = useMutation({
    mutationFn: async () => {
      const person = { name: p.name.trim(), phone: p.phone.trim() || undefined, email: p.email.trim() || undefined, national_id: p.national_id.trim() || undefined }
      if (unit) {
        const r = await api<{ tenant_id: number }>(`/units/${unit.id}/lease`, { body: { tenant: person, start_date: start, end_date: end || null, monthly_rent: parseNum(rent) ?? 0, deposit: parseNum(deposit) ?? 0, paid: paidNow, paid_method: method, paid_reference: method === 'mpesa' ? code.trim().toUpperCase() : null } })
        if (group) await api(`/tenants/${r.tenant_id}`, { method: 'PUT', body: { ...person, email: person.email ?? null, group_id: Number(group) } })
      } else {
        await api('/tenants', { body: { ...person, email: person.email ?? null, group_id: group ? Number(group) : null } })
      }
      return { name: person.name, unit: unit?.label ?? null }
    },
  })
  const submit = async (another: boolean) => {
    if (!ok || save.isPending) return
    try {
      const r = await save.mutateAsync()
      await qc.invalidateQueries()
      setAdded((a) => [...a, r])
      if (!another) { toast(`${r.name} added${r.unit ? ` to ${r.unit}` : ''}`); onClose(); return }
      toast(`${r.name} added. Ready for the next tenant.`)
      // clear the person, move to the next vacant unit, keep dates and group
      const left = vacant.filter((u) => u.id !== unit?.id)
      setP({ name: '', phone: '', email: '', national_id: '' }); setRent(null); setDeposit(null); setPaid(null); setCode('')
      setUnitId(unit ? (left.find((u) => u.floor === unit.floor) ?? left[0])?.id ?? '' : '')
      setTimeout(() => nameRef.current?.focus(), 30)
    } catch { /* shown below */ }
  }

  return (
    <Modal title="Add tenants" wide onClose={onClose} footer={
      <>
        <span className="muted small" style={{ marginRight: 'auto' }}>{added.length ? `${added.length} added this time` : 'Enter adds the next tenant'}</span>
        <button className="btn" disabled={!ok || save.isPending} onClick={() => submit(false)}>Save and close</button>
        <button className="btn primary" disabled={!ok || save.isPending} onClick={() => submit(true)}>{save.isPending ? 'Saving…' : 'Save and add next'}</button>
      </>
    }>
      <form onSubmit={(e) => { e.preventDefault(); void submit(true) }}>
        <Field label="Full name"><input ref={nameRef} value={p.name} onChange={(e) => setP({ ...p, name: e.target.value })} autoComplete="off" autoFocus placeholder="e.g. Grace Wanjiru" /></Field>
        <div className="grid2">
          <Field label="Phone" hint={phoneBad ? 'Use 07xx, 01xx or +254… e.g. 0712 345 678' : undefined}><input value={p.phone} onChange={(e) => setP({ ...p, phone: e.target.value })} inputMode="tel" placeholder="07XX XXX XXX" aria-invalid={phoneBad} /></Field>
          <Field label="Email (optional)" hint={emailBad ? 'That email does not look right' : undefined}><input value={p.email} onChange={(e) => setP({ ...p, email: e.target.value })} type="email" aria-invalid={emailBad} /></Field>
        </div>
        {dupe && <p className="small" role="status" style={{ background: '#fef9c3', border: '1px solid #fde047', borderRadius: 10, padding: '6px 10px' }}>{dupe.name} already has this number{dupe.unit_label ? ` (${dupe.unit_label})` : ''}. You can still save.</p>}
        <h4>Where do they live?</h4>
        <Field label={`Vacant unit${b.data ? ` in ${b.data.building.name}` : ''} (optional)`} hint={!b.isLoading && !vacant.length ? 'No vacant units here. The tenant will be saved without a unit.' : 'Leave empty to save the tenant now and assign a unit later.'}>
          <select value={unitId} onChange={(e) => { setUnitId(e.target.value ? Number(e.target.value) : ''); setRent(null); setDeposit(null) }}>
            <option value="">No unit yet</option>
            {vacant.map((u) => <option key={u.id} value={u.id}>{u.label} · {u.type}{u.list_price ?? u.price ? ` · ${money((u.list_price ?? u.price)!)}` : ''}</option>)}
          </select>
        </Field>
        {unit && (
          <div className="grid2">
            <Field label="Monthly rent (KSh)" hint={rentBad ? 'Enter the rent as a number' : undefined}><input inputMode="decimal" value={rent} onChange={(e) => setRent(e.target.value)} aria-invalid={rentBad} /></Field>
            <Field label="Moved in on"><input type="date" value={start} onChange={(e) => setStart(e.target.value)} /></Field>
          </div>
        )}
        {unit && (
          <>
            <div className="grid2">
              <Field label="Paid so far (KSh)" hint={`Deposit ${money(parseNum(deposit) ?? 0)} + first rent ${money(parseNum(rent) ?? 0)} = ${money((parseNum(deposit) ?? 0) + (parseNum(rent) ?? 0))}. Only money paid beyond the deposit counts as collected.`}><input inputMode="decimal" value={paid} onChange={(e) => setPaid(e.target.value)} placeholder="0" /></Field>
              {paidNow > 0 && <Field label="Paid by"><select value={method} onChange={(e) => setMethod(e.target.value as any)}><option value="cash">Cash</option><option value="mpesa">M-Pesa</option><option value="bank">Bank</option></select></Field>}
            </div>
            <div className="row" style={{ gap: 8, flexWrap: 'wrap' }}>
              <button type="button" className="btn sm" onClick={() => setPaid('0')} disabled={paidNow === 0}>Not paid yet</button>
              <button type="button" className="btn sm" onClick={() => setPaid(null)} disabled={paidEdit === null}>Paid in full</button>
            </div>
            {paidNow > 0 && method === 'mpesa' && <Field label="M-Pesa code" hint={codeBad ? 'Enter the code from the message, e.g. SGH7K2LMNP' : undefined}><input value={code} onChange={(e) => setCode(e.target.value)} autoCapitalize="characters" aria-invalid={codeBad} /></Field>}
          </>
        )}
        <button type="button" className="link" onClick={() => setMore(!more)} aria-expanded={more}>{more ? '− Fewer details' : '+ More details (ID number, group, deposit, lease end)'}</button>
        {more && (
          <div className="grid2" style={{ marginTop: 6 }}>
            <Field label="National ID"><input value={p.national_id} onChange={(e) => setP({ ...p, national_id: e.target.value })} /></Field>
            <Field label="Group"><select value={group} onChange={(e) => setGroup(e.target.value)}><option value="">No group</option>{groups.map((g) => <option key={g.id} value={g.id}>{g.name}</option>)}</select></Field>
            {unit && <Field label="Deposit held (KSh)" hint="Defaults to one month's rent"><input inputMode="decimal" value={deposit} onChange={(e) => setDeposit(e.target.value)} /></Field>}
            {unit && <Field label="Lease ends (optional)"><input type="date" value={end} min={start} onChange={(e) => setEnd(e.target.value)} /></Field>}
          </div>
        )}
        <button type="submit" hidden aria-hidden tabIndex={-1} />
      </form>
      <ErrorBox error={save.error} />
      {!!added.length && (
        <div style={{ marginTop: 10 }}>
          <div className="muted small">Added so far</div>
          <div className="chips" style={{ flexWrap: 'wrap' }}>{added.map((a, i) => <span key={i} className="tchip" style={{ ['--c' as any]: '#16a34a' }}>✓ {a.name}{a.unit ? ` → ${a.unit}` : ''}</span>)}</div>
        </div>
      )}
    </Modal>
  )
}
