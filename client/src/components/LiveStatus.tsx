import { useState } from 'react'
import { useMutation, useQueryClient } from '@tanstack/react-query'
import { api } from '../api'
import { BASE, LOGO } from '../route'
import { signOut } from './Pages'
import { ErrorBox, Field, useToast } from './ui'

export interface LiveMe {
  user: { id: string; name: string; email: string; phone: string | null; email_verified: boolean; phone_verified: boolean }
  role: string
  org: { id: string; name: string; status: string; status_reason: string | null; trial_ends_at: string | null; brand_color: string } | null
}

/** Shown until the owner has confirmed both their email and phone. */
export function VerifyScreen({ me }: { me: LiveMe }) {
  const qc = useQueryClient(), toast = useToast()
  const [codes, setCodes] = useState({ email: '', phone: '' })
  const [dev, setDev] = useState<Record<string, string>>({})
  const verify = useMutation({
    mutationFn: (channel: 'email' | 'phone') => api('/auth/verify', { body: { channel, code: codes[channel] } }),
    onSuccess: () => { qc.invalidateQueries({ queryKey: ['me'] }); toast('Verified') },
  })
  const resend = useMutation({
    mutationFn: (channel: 'email' | 'phone') => api<{ dev_code?: string }>('/auth/resend', { body: { channel } }).then((r) => ({ r, channel })),
    onSuccess: ({ r, channel }) => { if (r.dev_code) setDev((d) => ({ ...d, [channel]: r.dev_code! })); toast('New code requested') },
  })
  const row = (channel: 'email' | 'phone', done: boolean, target: string | null) => (
    <div className="card tight" key={channel}>
      <b>{channel === 'email' ? 'Email' : 'Phone'}</b> <span className="muted small">{target}</span>
      {done ? <p style={{ color: 'var(--green, #15803d)' }}>✓ Verified</p> : (
        <>
          <Field label="6-digit code"><input inputMode="numeric" maxLength={6} value={codes[channel]} onChange={(e) => setCodes({ ...codes, [channel]: e.target.value.replace(/\D/g, '') })} autoComplete="one-time-code" /></Field>
          {dev[channel] && <p className="muted small">Local development only. Your code is {dev[channel]}. Real messages are not sent yet.</p>}
          <div className="row">
            <button className="btn primary" disabled={codes[channel].length !== 6 || verify.isPending} onClick={() => verify.mutate(channel)}>Confirm</button>
            <button className="btn ghost" disabled={resend.isPending} onClick={() => resend.mutate(channel)}>Send a new code</button>
          </div>
        </>
      )}
    </div>
  )
  return (
    <div className="login"><div className="login-card" style={{ maxWidth: 460 }}>
      <img className="oduma-big" src={LOGO} alt="Oduma Corp" width="64" height="64" />
      <h1>Confirm your details</h1>
      <p className="muted">We sent a code to your email and your phone. Enter both to continue.</p>
      {row('email', me.user.email_verified, me.user.email)}
      {row('phone', me.user.phone_verified, me.user.phone)}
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
export function StatusBanner({ me }: { me: LiveMe }) {
  const o = me.org; if (!o) return null
  const days = o.trial_ends_at ? Math.max(0, Math.ceil((Date.parse(o.trial_ends_at) - Date.now()) / 864e5)) : null
  const text = o.status === 'pending_approval' ? 'Waiting for approval. You can set up your property now; messaging tenants and collecting payments unlock once you are approved.'
    : o.status === 'read_only' ? 'Your account is read-only until the subscription is paid. You can view and export your data.'
    : o.status === 'past_due' ? 'Your subscription payment is overdue.'
    : o.status === 'trial' && days !== null ? `Free trial: ${days} day${days === 1 ? '' : 's'} left.`
    : null
  if (!text) return null
  const warn = o.status === 'read_only' || o.status === 'past_due'
  return <div role="status" style={{ background: warn ? '#fef2f2' : '#eff6ff', color: warn ? '#991b1b' : '#1e3a8a', padding: '8px 16px', fontSize: 14, textAlign: 'center' }}>{text}</div>
}
