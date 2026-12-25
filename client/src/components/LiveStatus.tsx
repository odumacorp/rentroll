import { useState } from 'react'
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import { api } from '../api'
import { BASE, LOGO } from '../route'
import { signOut } from './Pages'
import { ErrorBox, Field, useToast } from './ui'

export interface LiveMe {
  user: { id: string; name: string; email: string; phone: string | null; email_verified: boolean; phone_verified: boolean }
  role: string
  org: { id: string; name: string; status: string; status_reason: string | null; trial_ends_at: string | null; brand_color: string; plan_id?: string | null } | null
}

/** Shown until the owner has confirmed their email. The phone number is confirmed by us when we review the application. */
export function VerifyScreen({ me }: { me: LiveMe }) {
  const qc = useQueryClient(), toast = useToast()
  const [code, setCode] = useState('')
  const [dev, setDev] = useState('')
  const verify = useMutation({
    mutationFn: () => api('/auth/verify', { body: { channel: 'email', code } }),
    onSuccess: () => { qc.invalidateQueries({ queryKey: ['me'] }); toast('Email confirmed') },
  })
  const resend = useMutation({
    mutationFn: () => api<{ dev_code?: string }>('/auth/resend', { body: { channel: 'email' } }),
    onSuccess: (r) => { if (r.dev_code) setDev(r.dev_code); toast('New code requested') },
  })
  return (
    <div className="login"><div className="login-card" style={{ maxWidth: 460 }}>
      <img className="oduma-big" src={LOGO} alt="Oduma Corp" width="64" height="64" />
      <h1>Confirm your email</h1>
      <p className="muted">We sent a 6-digit code to <b>{me.user.email}</b>.</p>
      <Field label="6-digit code"><input inputMode="numeric" maxLength={6} value={code} onChange={(e) => setCode(e.target.value.replace(/\D/g, ''))} autoComplete="one-time-code" /></Field>
      {dev && <p className="muted small">Local development only. Your code is {dev}. Real emails are not sent yet.</p>}
      <div className="row">
        <button className="btn primary" disabled={code.length !== 6 || verify.isPending} onClick={() => verify.mutate()}>Confirm</button>
        <button className="btn ghost" disabled={resend.isPending} onClick={() => resend.mutate()}>Send a new code</button>
      </div>
      <ErrorBox error={verify.error ?? resend.error} />
      <button className="btn ghost block" onClick={signOut}>Sign out</button>
    </div></div>
  )
}

/** Suspended, rejected or closed: the owner sees the reason and nothing else. */
export function BlockedScreen({ me }: { me: LiveMe }) {
  const st = me.org?.status
  const title = st === 'suspended' ? 'Account suspended' : st === 'rejected' ? 'Account not approved' : 'Account closed'
  return (
    <div className="login"><div className="login-card" style={{ maxWidth: 460 }}>
      <div className="logo big">⛔</div>
      <h1>{title}</h1>
      {me.org?.status_reason && <p><b>Reason:</b> {me.org.status_reason}</p>}
      <p className="muted">{st === 'closed' ? 'This account has been closed.' : 'Please contact RentRoll support if you think this is a mistake.'}</p>
      <button className="btn primary block" onClick={signOut}>Sign out</button>
      <p className="demo-hint"><a href={BASE}>← Back to RentRoll</a></p>
    </div></div>
  )
}

/** A thin strip above the app that explains what the account can and cannot do right now. */
export function StatusBanner({ me, onTour }: { me: LiveMe; onTour?: () => void }) {
  const o = me.org; if (!o) return null
  const days = o.trial_ends_at ? Math.max(0, Math.ceil((Date.parse(o.trial_ends_at) - Date.now()) / 864e5)) : null
  const text = o.status === 'awaiting_payment' ? 'Approved. Open Plans to see your invoice and pay by M-Pesa. You can set up your property now; messaging tenants and collecting payments unlock once your payment is confirmed.'
    : o.status === 'read_only' ? 'Your account is read-only until the subscription is paid. You can view and export your data.'
    : o.status === 'past_due' ? 'Your subscription payment is overdue.'
    : o.status === 'trial' && days !== null ? `Free trial: ${days} day${days === 1 ? '' : 's'} left.`
    : null
  if (!text) return null
  const warn = o.status === 'read_only' || o.status === 'past_due'
  return (
    <div role="status" style={{ background: warn ? '#fef2f2' : '#eff6ff', color: warn ? '#991b1b' : '#1e3a8a', padding: '6px 16px', fontSize: 14, display: 'flex', alignItems: 'center', justifyContent: 'center', gap: 12, flexWrap: 'wrap', position: 'relative' }}>
      <span style={{ flex: onTour ? '1 1 auto' : undefined, textAlign: 'center' }}>{text}</span>
      {onTour && <button type="button" className="btn sm tour-btn" onClick={onTour}>▶ Start tutorial</button>}
    </div>
  )
}

/** When RentRoll staff ask to open the workspace, the owner is asked here, right inside the app. Nothing opens without a yes. */
export function SupportRequestBanner({ me }: { me: LiveMe }) {
  const qc = useQueryClient(), toast = useToast()
  const [hours, setHours] = useState('4')
  const isOwner = me.role === 'owner' && !!me.org && ['trial', 'active', 'awaiting_payment', 'past_due', 'read_only'].includes(me.org.status)
  const q = useQuery({
    queryKey: ['support-access'], enabled: isOwner, refetchInterval: 20_000, refetchOnWindowFocus: true,
    queryFn: () => api<{ active: boolean; expires_at: string | null; request: { id: string; reason: string; requested_by: string } | null }>('/support-access'),
  })
  const allow = useMutation({ mutationFn: () => api('/support-access', { body: { hours: Number(hours) } }), onSuccess: () => { qc.invalidateQueries({ queryKey: ['support-access'] }); toast('Support can now help you. You can switch it off any time in Plans.') } })
  const decline = useMutation({ mutationFn: () => api('/support-access/decline', { body: {} }), onSuccess: () => { qc.invalidateQueries({ queryKey: ['support-access'] }); toast('Declined') } })
  const revoke = useMutation({ mutationFn: () => api('/support-access', { method: 'DELETE' }), onSuccess: () => { qc.invalidateQueries({ queryKey: ['support-access'] }); toast('Support access cancelled') } })
  const r = q.data?.request
  if (isOwner && q.data?.active) return (
    <div className="support-ask on" role="status">
      <div className="sa-text"><b>Support has access to your workspace</b><span>Until {new Date(q.data.expires_at!).toLocaleString('en-KE', { timeZone: 'Africa/Nairobi', dateStyle: 'medium', timeStyle: 'short' })}. Everything they change is logged.</span></div>
      <div className="sa-actions"><button className="btn danger sm" disabled={revoke.isPending} onClick={() => revoke.mutate()}>Cancel access</button></div>
      <ErrorBox error={revoke.error} />
    </div>
  )
  if (!isOwner || !r) return null
  return (
    <div className="support-ask" role="alertdialog" aria-label="Support access request">
      <div className="sa-text">
        <b>Support wants to open your workspace</b>
        <span>“{r.reason}” · asked by {r.requested_by}</span>
        <details><summary>What this means</summary>They could see your properties and tenants and make changes, all logged with their name. You choose how long and can switch it off any time in Plans.</details>
      </div>
      <div className="sa-actions">
        <select value={hours} onChange={(e) => setHours(e.target.value)} aria-label="How long">{[['1', '1 hour'], ['4', '4 hours'], ['24', '24 hours'], ['72', '3 days']].map(([v, l]) => <option key={v} value={v}>{l}</option>)}</select>
        <button className="btn primary sm" disabled={allow.isPending} onClick={() => allow.mutate()}>Allow</button>
        <button className="btn ghost sm" disabled={decline.isPending} onClick={() => decline.mutate()}>Decline</button>
      </div>
      <ErrorBox error={allow.error ?? decline.error} />
    </div>
  )
}
