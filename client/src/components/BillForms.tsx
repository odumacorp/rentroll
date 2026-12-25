import { useEffect, useMemo, useState } from 'react'
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import { api } from '../api'
import type { ApiDraft, Bill, BuildingResponse, DraftForm, UtilityForm } from '../types'
import { calcDraft, calcUtility, money, parseNum, periodLabel, thisMonth, toApiDraft, toDraftForm, todayStr } from '../util'
import { ErrorBox, Field, Modal, Spinner, useToast } from './ui'

const PRESETS = ['Garbage collection', 'Service charge', 'Late payment penalty', 'Security']

function UtilityEditor({ kind, value, onChange }: { kind: 'Water' | 'Electricity'; value: UtilityForm; onChange: (u: UtilityForm) => void }) {
  const set = (p: Partial<UtilityForm>) => onChange({ ...value, ...p })
  const calc = calcUtility(value, kind)
  const modes = kind === 'Water'
    ? [['metered', 'Meter readings'], ['flat', 'Flat amount'], ['none', 'Not billed']]
    : [['metered', 'Meter readings'], ['flat', 'Fixed charge'], ['token', 'Token top-up'], ['none', 'Not billed']]
  return (
    <fieldset className="util">
      <legend>{kind}</legend>
      <div className="seg">
        {modes.map(([m, l]) => <button type="button" key={m} className={value.mode === m ? 'on' : ''} onClick={() => set({ mode: m as UtilityForm['mode'] })}>{l}</button>)}
      </div>
      {value.mode === 'metered' && (
        <div className="grid3">
          <Field label="Previous"><input inputMode="decimal" value={value.prev} onChange={(e) => set({ prev: e.target.value })} /></Field>
          <Field label="Current"><input inputMode="decimal" value={value.curr} onChange={(e) => set({ curr: e.target.value })} autoFocus={false} /></Field>
          <Field label="Rate / unit"><input inputMode="decimal" value={value.rate} onChange={(e) => set({ rate: e.target.value })} /></Field>
        </div>
      )}
      {(value.mode === 'flat' || value.mode === 'token') && (
        <Field label={value.mode === 'token' ? 'Token amount (KES)' : 'Amount (KES)'}><input inputMode="decimal" value={value.flat} onChange={(e) => set({ flat: e.target.value })} /></Field>
      )}
      {value.mode !== 'none' && (
        <div className={'calc' + (calc.error ? ' bad' : '')}>
          {calc.error ?? (value.mode === 'metered' ? `${calc.qty} units × ${value.rate || 0} = ${money(calc.amount)}` : money(calc.amount))}
        </div>
      )}
    </fieldset>
  )
}

export function BillEditor({ value, onChange }: { value: DraftForm; onChange: (d: DraftForm) => void }) {
  const calc = calcDraft(value)
  const setCustom = (i: number, p: Partial<{ description: string; amount: string }>) =>
    onChange({ ...value, custom: value.custom.map((c, j) => (j === i ? { ...c, ...p } : c)) })
  return (
    <div className="bill-editor">
      <Field label="Rent (KES)"><input inputMode="decimal" value={value.rent} onChange={(e) => onChange({ ...value, rent: e.target.value })} /></Field>
      <UtilityEditor kind="Water" value={value.water} onChange={(water) => onChange({ ...value, water })} />
      <UtilityEditor kind="Electricity" value={value.electricity} onChange={(electricity) => onChange({ ...value, electricity })} />
      <fieldset className="util">
        <legend>Other charges</legend>
        {value.custom.map((c, i) => (
          <div className="custom-row" key={i}>
            <input placeholder="Description" value={c.description} onChange={(e) => setCustom(i, { description: e.target.value })} />
            <input placeholder="Amount" inputMode="decimal" value={c.amount} onChange={(e) => setCustom(i, { amount: e.target.value })} />
            <button type="button" className="icon-btn" aria-label="Remove" onClick={() => onChange({ ...value, custom: value.custom.filter((_, j) => j !== i) })}>✕</button>
          </div>
        ))}
        <div className="presets">
          {PRESETS.map((p) => <button type="button" key={p} className="link" onClick={() => onChange({ ...value, custom: [...value.custom, { description: p, amount: '' }] })}>+ {p}</button>)}
          <button type="button" className="link" onClick={() => onChange({ ...value, custom: [...value.custom, { description: '', amount: '' }] })}>+ Custom</button>
        </div>
      </fieldset>
      <div className="bill-total"><span>Bill total</span><b>{money(calc.total)}</b></div>
    </div>
  )
}

// ---------- issue a single bill ----------
export function IssueBillModal({ unitId, unitLabel, onClose }: { unitId: number; unitLabel: string; onClose: () => void }) {
  const qc = useQueryClient(), toast = useToast()
  const [period, setPeriod] = useState(thisMonth())
  const [issue, setIssue] = useState(todayStr())
  const [due, setDue] = useState('')
  const [form, setForm] = useState<DraftForm | null>(null)
  const draft = useQuery({ queryKey: ['draft', unitId, period], queryFn: () => api<{ issue_date: string; due_date: string; draft: ApiDraft }>(`/units/${unitId}/draft?period=${period}`) })
  useEffect(() => { if (draft.data) { setForm(toDraftForm(draft.data.draft)); setDue(draft.data.due_date); setIssue(draft.data.issue_date) } }, [draft.data])
  const calc = form ? calcDraft(form) : null
  const save = useMutation({
    mutationFn: () => api(`/units/${unitId}/bills`, { body: { period, issue_date: issue, due_date: due, draft: toApiDraft(form!) } }),
    onSuccess: () => { qc.invalidateQueries(); toast('Bill issued'); onClose() },
  })
  return (
    <Modal title={`Issue bill · ${unitLabel}`} onClose={onClose} footer={
      <button className="btn primary" disabled={!form || !!calc?.errors.length || !calc?.total || save.isPending || !due} onClick={() => save.mutate()}>{save.isPending ? 'Saving…' : 'Issue bill'}</button>
    }>
      <div className="grid3">
        <Field label="Month"><input type="month" value={period} onChange={(e) => e.target.value && setPeriod(e.target.value)} /></Field>
        <Field label="Issue date"><input type="date" value={issue} onChange={(e) => setIssue(e.target.value)} /></Field>
        <Field label="Due date"><input type="date" value={due} onChange={(e) => setDue(e.target.value)} /></Field>
      </div>
      {draft.isLoading || !form ? <Spinner /> : <BillEditor value={form} onChange={setForm} />}
      <ErrorBox error={save.error ?? draft.error} />
    </Modal>
  )
}

// ---------- generate for all occupied units, with preview ----------
interface PreviewRow { unit_id: number; label: string; tenant_name: string; already_billed: { id: number; total: number } | null; draft: ApiDraft }
export function GenerateBillsModal({ onClose }: { onClose: () => void }) {
  const qc = useQueryClient(), toast = useToast()
  const cfg = qc.getQueryData<BuildingResponse>(['building'])?.config
  const [period, setPeriod] = useState(thisMonth())
  const [issue, setIssue] = useState(todayStr())
  const [due, setDue] = useState('')
  const [rows, setRows] = useState<{ row: PreviewRow; form: DraftForm; on: boolean }[]>([])
  const [open, setOpen] = useState<number | null>(null)
  const [notify, setNotify] = useState<'' | 'sms' | 'email' | 'both'>('')
  const [result, setResult] = useState<{ created: number; skipped: string[]; notices: string[] } | null>(null)

  const preview = useQuery({ queryKey: ['preview', period], queryFn: () => api<{ issue_date: string; due_date: string; rows: PreviewRow[] }>('/billing/preview', { body: { period } }), gcTime: 0 })
  useEffect(() => {
    if (!preview.data) return
    setIssue(preview.data.issue_date); setDue(preview.data.due_date)
    setRows(preview.data.rows.map((row) => ({ row, form: toDraftForm(row.draft), on: !row.already_billed })))
    setOpen(null)
  }, [preview.data])

  const calcs = useMemo(() => rows.map((r) => calcDraft(r.form)), [rows])
  const active = rows.map((r, i) => ({ ...r, calc: calcs[i] })).filter((r) => r.on)
  const blocked = active.filter((r) => r.calc.errors.length || !r.calc.total).length
  const grand = active.reduce((s, r) => s + r.calc.total, 0)

  const gen = useMutation({
    mutationFn: () => api<{ created: number; skipped: string[]; notices: string[] }>('/billing/generate', {
      body: { period, issue_date: issue, due_date: due, drafts: active.map((r) => toApiDraft(r.form)), notify: notify || null },
    }),
    onSuccess: (r) => { qc.invalidateQueries(); setResult(r); toast(`${r.created} bills generated`) },
  })

  if (result) return (
    <Modal title="Bills generated" onClose={onClose} footer={<button className="btn primary" onClick={onClose}>Done</button>}>
      <p><b>{result.created}</b> bills created for {periodLabel(period)}.</p>
      {result.skipped.length > 0 && <p className="muted">Skipped: {result.skipped.join(', ')}</p>}
      {result.notices.length > 0 && <><h4>Delivery</h4><ul className="plain">{result.notices.map((n, i) => <li key={i}>{n}</li>)}</ul></>}
    </Modal>
  )

  return (
    <Modal wide title="Generate bills for all occupied units" onClose={onClose} footer={
      <>
        <div className="foot-sum"><span>{active.length} bills</span><b>{money(grand)}</b></div>
        <button className="btn primary" disabled={!active.length || blocked > 0 || gen.isPending || !due} onClick={() => gen.mutate()}>
          {gen.isPending ? 'Generating…' : blocked ? `Fix ${blocked} row${blocked > 1 ? 's' : ''} to continue` : `Generate ${active.length} bills`}
        </button>
      </>
    }>
      <div className="grid4 form-grid">
        <Field label="Month"><input type="month" value={period} onChange={(e) => e.target.value && setPeriod(e.target.value)} /></Field>
        <Field label="Issue date"><input type="date" value={issue} onChange={(e) => setIssue(e.target.value)} /></Field>
        <Field label="Due date"><input type="date" value={due} onChange={(e) => setDue(e.target.value)} /></Field>
        <Field label="Notify tenants" hint={notify && cfg && ((notify !== 'email' && !cfg.sms) || (notify !== 'sms' && !cfg.email)) ? 'Gateway not configured: will be logged as simulated' : undefined}>
          <select value={notify} onChange={(e) => setNotify(e.target.value as any)}>
            <option value="">Don't send</option><option value="sms">SMS</option><option value="email">Email</option><option value="both">SMS + Email</option>
          </select>
        </Field>
      </div>
      <p className="muted small">Preview: enter this month's meter readings, tap a row to adjust charges, untick a unit to skip it.</p>
      {preview.isLoading ? <Spinner /> : (
        <div className="gen-list">
          {rows.map((r, i) => {
            const c = calcs[i]
            const bad = r.on && (c.errors.length > 0 || !c.total)
            return (
              <div key={r.row.unit_id} className={'gen-row' + (bad ? ' bad' : '') + (!r.on ? ' off' : '')}>
                <div className="gen-head">
                  <input type="checkbox" checked={r.on} disabled={!!r.row.already_billed} onChange={(e) => setRows(rows.map((x, j) => (j === i ? { ...x, on: e.target.checked } : x)))} aria-label={`Include ${r.row.label}`} />
                  <button type="button" className="gen-main" onClick={() => setOpen(open === i ? null : i)}>
                    <b>{r.row.label}</b><span>{r.row.tenant_name}</span>
                    <span className="gen-status">{r.row.already_billed ? 'Already billed' : c.errors[0] ?? ''}</span>
                    <b className="gen-total">{r.row.already_billed ? money(r.row.already_billed.total) : money(c.total)}</b>
                    <span className="caret">{open === i ? '▾' : '▸'}</span>
                  </button>
                </div>
                {open === i && !r.row.already_billed && <BillEditor value={r.form} onChange={(form) => setRows(rows.map((x, j) => (j === i ? { ...x, form } : x)))} />}
              </div>
            )
          })}
        </div>
      )}
      <ErrorBox error={gen.error ?? preview.error} />
    </Modal>
  )
}

// ---------- record payment ----------
export function PaymentModal({ unitId, unitLabel, bills, defaultBillId, tenantPhone, daraja, onClose }: {
  unitId: number; unitLabel: string; bills: Bill[]; defaultBillId?: number | null; tenantPhone: string | null; daraja: boolean; onClose: () => void
}) {
  const qc = useQueryClient(), toast = useToast()
  const open = bills.filter((b) => b.balance > 0).sort((a, b) => a.due_date.localeCompare(b.due_date))
  const [billId, setBillId] = useState<number | 'auto'>(defaultBillId ?? 'auto')
  const target = billId === 'auto' ? null : open.find((b) => b.id === billId) ?? null
  const totalOwed = open.reduce((s, b) => s + b.balance, 0)
  const [amount, setAmount] = useState(String(target?.balance ?? totalOwed ?? ''))
  const [method, setMethod] = useState<'mpesa' | 'cash' | 'bank'>('mpesa')
  const [ref, setRef] = useState('')
  const [date, setDate] = useState(todayStr())
  const [note, setNote] = useState('')
  const [phone, setPhone] = useState(tenantPhone ?? '')
  const pickBill = (v: string) => { const id = v === 'auto' ? 'auto' : Number(v); setBillId(id); const b = open.find((x) => x.id === id); setAmount(String(b ? b.balance : totalOwed)) }
  const amt = parseNum(amount)
  const over = amt !== null && amt > (target?.balance ?? totalOwed) + 0.001

  const pay = useMutation({
    mutationFn: () => api('/payments', { body: { unit_id: unitId, bill_id: billId === 'auto' ? null : billId, amount: amt, method, reference: ref || null, paid_at: date, note: note || null } }),
    onSuccess: () => { qc.invalidateQueries(); toast('Payment recorded'); onClose() },
  })
  const stk = useMutation({
    mutationFn: () => api<{ message: string }>('/mpesa/stk', { body: { bill_id: target?.id ?? open[0]?.id, phone, amount: amt } }),
    onSuccess: (r) => toast(r.message + '. It will be recorded automatically once paid.'),
  })

  return (
    <Modal title={`Record payment · ${unitLabel}`} onClose={onClose} footer={
      <button className="btn primary" disabled={!amt || amt <= 0 || pay.isPending || (method === 'mpesa' && ref.trim().length < 8)} onClick={() => pay.mutate()}>{pay.isPending ? 'Saving…' : 'Record payment'}</button>
    }>
      <Field label="Apply to">
        <select value={billId} onChange={(e) => pickBill(e.target.value)}>
          <option value="auto">Oldest bills first ({money(totalOwed)} owed)</option>
          {open.map((b) => <option key={b.id} value={b.id}>{periodLabel(b.period)} · balance {money(b.balance)}</option>)}
        </select>
      </Field>
      <div className="grid2">
        <Field label="Amount (KES)" hint={over ? 'More than owed: the extra is kept as credit' : undefined}><input inputMode="decimal" value={amount} onChange={(e) => setAmount(e.target.value)} /></Field>
        <Field label="Date received"><input type="date" value={date} max={todayStr()} onChange={(e) => setDate(e.target.value)} /></Field>
      </div>
      <div className="seg wide">
        {([['mpesa', 'M-Pesa'], ['cash', 'Cash'], ['bank', 'Bank']] as const).map(([m, l]) => <button type="button" key={m} className={method === m ? 'on' : ''} onClick={() => setMethod(m)}>{l}</button>)}
      </div>
      {method !== 'cash' && (
        <Field label={method === 'mpesa' ? 'M-Pesa transaction code' : 'Bank reference (optional)'}>
          <input value={ref} onChange={(e) => setRef(method === 'mpesa' ? e.target.value.toUpperCase() : e.target.value)} placeholder={method === 'mpesa' ? 'e.g. SGH7K2LMNP' : ''} autoCapitalize="characters" />
        </Field>
      )}
      <Field label="Note (optional)"><input value={note} onChange={(e) => setNote(e.target.value)} /></Field>
      {daraja && method === 'mpesa' && open.length > 0 && (
        <div className="stk">
          <b>Or prompt the tenant to pay</b>
          <div className="row"><input value={phone} onChange={(e) => setPhone(e.target.value)} placeholder="07XX XXX XXX" inputMode="tel" />
            <button type="button" className="btn" disabled={stk.isPending || !amt} onClick={() => stk.mutate()}>{stk.isPending ? 'Sending…' : 'Send M-Pesa prompt'}</button></div>
          <ErrorBox error={stk.error} />
        </div>
      )}
      <ErrorBox error={pay.error} />
    </Modal>
  )
}
