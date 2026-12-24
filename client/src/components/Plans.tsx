import { useState } from 'react'
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import { api } from '../api'
import { LIVE } from '../live'
import { ErrorBox, Field, useToast } from './ui'
import { PricingTable, kes } from './Pricing'
import { inSupportMode } from '../api'

interface Invoice { id: string; number: string; plan_name: string; amount_due: number; paid_amount: number; status: string; due_date: string; kind: string }
interface Sub {
  org: { status: string; plan_id: string | null; period_end: string | null; credit_balance: number; trial_ends_at: string | null }
  plan: { id: string; name: string; unit_limit: number | null } | null
  invoices: Invoice[]; submissions: { id: string; invoice_id: string; mpesa_code: string; amount_claimed: number; status: string; reject_reason: string | null }[]
  receipts: { id: string; number: string; amount: number; issued_at: string }[]
  payment_details: { mpesa_number: string; till_or_paybill: string; registered_name: string; instructions: string } | null
}

function PayForm({ inv, onDone }: { inv: Invoice; onDone: () => void }) {
  const toast = useToast()
  const [f, setF] = useState({ code: '', amount: String(inv.amount_due - inv.paid_amount), phone: '', paid_on: new Date().toISOString().slice(0, 10) })
  const m = useMutation({ mutationFn: () => api(`/invoices/${inv.id}/paid`, { method: 'POST', body: { code: f.code, amount: Number(f.amount), phone: f.phone, paid_on: f.paid_on } }), onSuccess: (r: any) => { toast(r.message); onDone() } })
  return (
    <form className="form" onSubmit={(e) => { e.preventDefault(); m.mutate() }}>
      <Field label="M-Pesa code"><input value={f.code} onChange={(e) => setF({ ...f, code: e.target.value.toUpperCase() })} placeholder="e.g. SA12BC34DE" required /></Field>
      <Field label="Amount paid (KSh)"><input type="number" min={1} value={f.amount} onChange={(e) => setF({ ...f, amount: e.target.value })} required /></Field>
      <Field label="Phone you paid from"><input value={f.phone} onChange={(e) => setF({ ...f, phone: e.target.value })} placeholder="07XX XXX XXX" required /></Field>
      <Field label="Date paid"><input type="date" value={f.paid_on} onChange={(e) => setF({ ...f, paid_on: e.target.value })} required /></Field>
      <ErrorBox error={m.error} />
      <button className="btn primary" disabled={m.isPending}>I have paid</button>
      <p className="muted">Your plan is activated after we check the payment against our M-Pesa statement. A code on its own does not activate anything.</p>
    </form>
  )
}

function Subscription() {
  const qc = useQueryClient()
  const q = useQuery({ queryKey: ['subscription'], queryFn: () => api<Sub>('/subscription') })
  const [open, setOpen] = useState<string | null>(null)
  if (q.isLoading) return <p className="muted">Loading…</p>
  if (!q.data) return <ErrorBox error={q.error} />
  const s = q.data
  const owing = s.invoices.filter((i) => i.status === 'unpaid' || i.status === 'part_paid')
  return (
    <>
      <section className="card">
        <h3>Your subscription</h3>
        <p>Plan: <b>{s.plan?.name ?? 'None yet'}</b> · Status: <b>{s.org.status.replace('_', ' ')}</b>{s.org.period_end && <> · Paid until <b>{s.org.period_end.slice(0, 10)}</b></>}{s.org.status === 'trial' && s.org.trial_ends_at && <> · Trial ends <b>{s.org.trial_ends_at.slice(0, 10)}</b></>}</p>
        {s.org.credit_balance > 0 && <p>Account credit: <b>{kes(s.org.credit_balance)}</b> (applied to your next invoice)</p>}
      </section>
      {owing.map((i) => (
        <section key={i.id} className="card">
          <h3>Invoice {i.number}: pay {kes(i.amount_due - i.paid_amount)} by {i.due_date.slice(0, 10)}</h3>
          {s.payment_details && (
            <p>Pay by M-Pesa to {s.payment_details.mpesa_number && <b>{s.payment_details.mpesa_number}</b>}{s.payment_details.till_or_paybill && <> (Till/Paybill <b>{s.payment_details.till_or_paybill}</b>)</>}{s.payment_details.registered_name && <> · name: <b>{s.payment_details.registered_name}</b></>}. Use <b>{i.number}</b> as the reference. {s.payment_details.instructions}</p>
          )}
          {open === i.id ? <PayForm inv={i} onDone={() => { setOpen(null); qc.invalidateQueries({ queryKey: ['subscription'] }) }} /> : <button className="btn primary" onClick={() => setOpen(i.id)}>I have paid</button>}
        </section>
      ))}
      {s.submissions.length > 0 && (
        <section className="card"><h3>Payments you reported</h3>
          <ul>{s.submissions.map((p) => <li key={p.id}>{p.mpesa_code} · {kes(p.amount_claimed)} · <b>{p.status === 'submitted' ? 'waiting for us to confirm' : p.status}</b>{p.reject_reason && <> ({p.reject_reason})</>}</li>)}</ul>
        </section>
      )}
      {s.receipts.length > 0 && <section className="card"><h3>Receipts</h3><ul>{s.receipts.map((r) => <li key={r.id}>{r.number} · {kes(r.amount)} · {r.issued_at.slice(0, 10)}</li>)}</ul></section>}
    </>
  )
}

function SupportAccess() {
  const qc = useQueryClient(), toast = useToast()
  const q = useQuery({ queryKey: ['support-access'], queryFn: () => api<{ active: boolean; expires_at: string | null }>('/support-access') })
  const [hours, setHours] = useState('24')
  const grant = useMutation({ mutationFn: () => api('/support-access', { body: { hours: Number(hours) } }), onSuccess: () => { qc.invalidateQueries({ queryKey: ['support-access'] }); toast('Support can now help you') } })
  const revoke = useMutation({ mutationFn: () => api('/support-access', { method: 'DELETE' }), onSuccess: () => { qc.invalidateQueries({ queryKey: ['support-access'] }); toast('Support access switched off') } })
  return (
    <section className="card">
      <h3>Support access</h3>
      <p className="muted small">If you ask RentRoll support for help, you can let them into your workspace for a limited time to set things up with you. Without this switch on, support cannot see your properties or tenants. Everything they change is logged.</p>
      {q.data?.active
        ? <><p>Support access is <b>on</b> until {new Date(q.data.expires_at!).toLocaleString('en-KE', { timeZone: 'Africa/Nairobi', dateStyle: 'medium', timeStyle: 'short' })}.</p><button className="btn danger" disabled={revoke.isPending} onClick={() => revoke.mutate()}>Switch off now</button></>
        : <div className="row"><Field label="Allow support for"><select value={hours} onChange={(e) => setHours(e.target.value)}>{[['1', '1 hour'], ['4', '4 hours'], ['24', '24 hours'], ['72', '3 days']].map(([v, l]) => <option key={v} value={v}>{l}</option>)}</select></Field><button className="btn primary" disabled={grant.isPending} onClick={() => grant.mutate()}>Allow support access</button></div>}
      <ErrorBox error={grant.error ?? revoke.error} />
    </section>
  )
}

function MpesaSetup() {
  const qc = useQueryClient(), toast = useToast()
  const q = useQuery({ queryKey: ['mpesa-creds'], queryFn: () => api<{ configured: boolean; env?: string; shortcode?: string; callback_url?: string }>('/mpesa/credentials') })
  const [f, setF] = useState({ shortcode: '', consumer_key: '', consumer_secret: '', passkey: '' })
  const save = useMutation({ mutationFn: () => api('/mpesa/credentials', { method: 'PUT', body: { env: 'sandbox', ...f } }), onSuccess: () => { setF({ shortcode: '', consumer_key: '', consumer_secret: '', passkey: '' }); qc.invalidateQueries({ queryKey: ['mpesa-creds'] }); toast('M-Pesa details saved') } })
  const remove = useMutation({ mutationFn: () => api('/mpesa/credentials', { method: 'DELETE' }), onSuccess: () => { qc.invalidateQueries({ queryKey: ['mpesa-creds'] }); toast('Removed') } })
  const rq = useQuery({ queryKey: ['mpesa-review'], queryFn: () => api<{ review: { id: number; reason: string; amount: number | null; receipt: string | null; created_at: string }[] }>('/mpesa/requests'), enabled: !!q.data?.configured })
  const resolve = useMutation({ mutationFn: (id: number) => api(`/mpesa/review/${id}/resolve`, { body: { note: 'Checked against my M-Pesa statement' } }), onSuccess: () => qc.invalidateQueries({ queryKey: ['mpesa-review'] }) })
  return (
    <section className="card">
      <h3>Tenant M-Pesa payments</h3>
      <p className="muted small">Let tenants pay rent by M-Pesa prompt, into your own paybill or till, with your own Safaricom Daraja app. Your keys are stored encrypted and are never shown again. This is the <b>sandbox</b> (test mode): no real money moves until live M-Pesa is switched on.</p>
      {q.data?.configured ? (
        <>
          <p>Connected (sandbox) · shortcode <b>{q.data.shortcode}</b></p>
          <p className="small">Callback address to register in your Daraja app:<br /><code style={{ wordBreak: 'break-all' }}>{q.data.callback_url}</code></p>
          <p className="small">Share this payment page with your tenants:<br /><code style={{ wordBreak: 'break-all' }}>{`${location.origin}${location.pathname}#/pay/${(qc.getQueryData<any>(['me']))?.org?.slug ?? ''}`}</code> <button type="button" className="btn sm" onClick={() => navigator.clipboard?.writeText(`${location.origin}${location.pathname}#/pay/${(qc.getQueryData<any>(['me']))?.org?.slug ?? ''}`).then(() => toast('Link copied'))}>Copy link</button></p>
          {rq.data && rq.data.review.length > 0 && (
            <div className="card tight"><b>Check these payments</b>
              <ul>{rq.data.review.map((r) => <li key={r.id} className="small">{r.reason}{r.amount ? ` (KSh ${r.amount})` : ''}{r.receipt ? ` · ${r.receipt}` : ''} <button className="btn sm" onClick={() => resolve.mutate(r.id)}>I have checked this</button></li>)}</ul>
              <p className="muted small">Money found here is not in your books yet. If it is on your M-Pesa statement, record it under Bills, then Record payment.</p></div>
          )}
          <button className="btn danger" disabled={remove.isPending} onClick={() => remove.mutate()}>Remove M-Pesa details</button>
        </>
      ) : (
        <form className="form" onSubmit={(e) => { e.preventDefault(); save.mutate() }}>
          <Field label="Paybill or till (shortcode)"><input value={f.shortcode} inputMode="numeric" onChange={(e) => setF({ ...f, shortcode: e.target.value })} /></Field>
          <Field label="Consumer key"><input value={f.consumer_key} autoComplete="off" onChange={(e) => setF({ ...f, consumer_key: e.target.value })} /></Field>
          <Field label="Consumer secret"><input type="password" value={f.consumer_secret} autoComplete="off" onChange={(e) => setF({ ...f, consumer_secret: e.target.value })} /></Field>
          <Field label="Passkey"><input type="password" value={f.passkey} autoComplete="off" onChange={(e) => setF({ ...f, passkey: e.target.value })} /></Field>
          <button className="btn primary" disabled={save.isPending}>Save (sandbox)</button>
        </form>
      )}
      <ErrorBox error={save.error ?? remove.error} />
    </section>
  )
}

/** The "Plans" tab: what each plan costs, and (when signed in to the live app) your own subscription and invoices. */
export function PlansPage() {
  const me = useQuery({ queryKey: ['me-plan'], queryFn: () => (LIVE ? api<Sub>('/subscription') : Promise.resolve(null)) })
  return (
    <div className="plans-page page">
      <h1>Plans and prices</h1>
      {LIVE && <Subscription />}
      {LIVE && !inSupportMode() && <MpesaSetup />}
      {LIVE && !inSupportMode() && <SupportAccess />}
      <section><h3>All plans</h3><PricingTable current={me.data?.plan?.id ?? null} /></section>
    </div>
  )
}
