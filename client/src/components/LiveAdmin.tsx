import { useState } from 'react'
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import { api, setToken } from '../api'
import { BASE, LOGO } from '../route'
import { ErrorBox, Field, Modal, Spinner, useToast } from './ui'

export interface AdminMe { id: string; name: string; email: string; role: 'super_admin' | 'finance' | 'support' }

/** Password first, then a code from the authenticator app. First sign-in also sets the app up. */
export function LiveAdminLogin({ onDone }: { onDone: () => void }) {
  const [email, setEmail] = useState(''), [password, setPassword] = useState(''), [code, setCode] = useState('')
  const [step, setStep] = useState<'password' | 'totp'>('password')
  const [enroll, setEnroll] = useState<{ secret: string; uri: string } | null>(null)
  const [temp, setTemp] = useState('')
  const [err, setErr] = useState<Error | null>(null), [busy, setBusy] = useState(false)
  const submit = async (e: React.FormEvent) => {
    e.preventDefault(); setBusy(true); setErr(null)
    try {
      if (step === 'password') {
        const r = await api<{ step: string; token: string; totp?: { secret: string; uri: string } }>('/admin/login', { body: { email, password } })
        setTemp(r.token); setEnroll(r.totp ?? null); setStep('totp')
      } else {
        setToken(temp) // the half-signed-in token is only good for the code check
        const r = await api<{ token: string }>('/admin/totp', { body: { code } })
        setToken(r.token); onDone()
      }
    } catch (x) { setToken(null); setErr(x as Error) } finally { setBusy(false) }
  }
  return (
    <div className="login admin-login">
      <form className="login-card" onSubmit={submit}>
        <a className="logo-btn" href={BASE} aria-label="Back to the website"><img className="oduma-big" src={LOGO} alt="Oduma Corp" width="72" height="72" /></a>
        <h1>Admin sign in</h1>
        {step === 'password' ? (
          <>
            <p className="muted">RentRoll console · Oduma Corp</p>
            <label className="field"><span>Admin email</span><input type="email" autoComplete="username" value={email} onChange={(e) => setEmail(e.target.value)} required autoFocus /></label>
            <label className="field"><span>Password</span><input type="password" autoComplete="current-password" value={password} onChange={(e) => setPassword(e.target.value)} required /></label>
          </>
        ) : (
          <>
            {enroll ? (
              <>
                <p className="muted">First sign-in: add RentRoll to an authenticator app (Google Authenticator, Authy or 1Password) using this key, then enter the 6-digit code it shows.</p>
                <p style={{ wordBreak: 'break-all', fontFamily: 'monospace', background: '#f1f5f9', padding: 10, borderRadius: 8 }}>{enroll.secret}</p>
                <p className="muted small">Or open <a href={enroll.uri}>this link</a> on a phone that has an authenticator app.</p>
              </>
            ) : <p className="muted">Enter the 6-digit code from your authenticator app.</p>}
            <label className="field"><span>Code</span><input inputMode="numeric" maxLength={6} autoComplete="one-time-code" value={code} onChange={(e) => setCode(e.target.value.replace(/\D/g, ''))} required autoFocus /></label>
          </>
        )}
        <ErrorBox error={err} />
        <button className="btn primary block" disabled={busy}>{busy ? 'Please wait…' : step === 'password' ? 'Continue' : 'Sign in'}</button>
        <p className="demo-hint"><a href={BASE}>← Back to RentRoll</a></p>
      </form>
    </div>
  )
}

interface OrgRow {
  id: string; name: string; slug: string; status: string; status_reason: string | null; county: string | null; approx_units: number | null; created_at: string
  trial_ends_at: string | null; info_requested: string | null
  owner_name: string; owner_email: string; owner_phone: string | null; email_verified: number; phone_verified: number
}
type Tab = 'approvals' | 'accounts' | 'audit'
const when = (s: string) => new Date(s).toLocaleString('en-KE', { timeZone: 'Africa/Nairobi', dateStyle: 'medium', timeStyle: 'short' })
const STATUS_LABEL: Record<string, string> = { pending_verification: 'Verifying', pending_approval: 'Waiting for approval', trial: 'Trial', active: 'Active', past_due: 'Past due', read_only: 'Read-only', rejected: 'Rejected', suspended: 'Suspended', closed: 'Closed' }

export function LiveAdminPage({ me }: { me: AdminMe }) {
  const [tab, setTab] = useState<Tab>('approvals')
  const ov = useQuery({ queryKey: ['a-overview'], queryFn: () => api<{ counts: Record<string, number>; pending_approvals: number; signups_7d: number; messages_not_sent: number; messages_failed: number }>('/admin/overview'), refetchInterval: 30_000 })
  const c = ov.data?.counts ?? {}
  return (
    <div className="page">
      <div className="page-head"><div><h1>Admin</h1><p className="muted">{me.name} · {me.role.replace('_', ' ')}</p></div></div>
      <div className="grid4" style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit,minmax(140px,1fr))', gap: 10, marginBottom: 14 }}>
        {([['Waiting for approval', ov.data?.pending_approvals ?? 0], ['On trial', c.trial ?? 0], ['Active', c.active ?? 0], ['Past due / read-only', (c.past_due ?? 0) + (c.read_only ?? 0)], ['Suspended', c.suspended ?? 0], ['Sign-ups, 7 days', ov.data?.signups_7d ?? 0]] as [string, number][]).map(([t, n]) => (
          <div className="a-kpi" key={t}><small>{t}</small><div className="a-kpi-v"><b>{n}</b></div></div>
        ))}
      </div>
      {!!ov.data?.messages_not_sent && <p className="muted small">{ov.data.messages_not_sent} message{ov.data.messages_not_sent === 1 ? '' : 's'} queued but not sent: no SMS or email provider is connected yet.</p>}
      <div className="seg" role="tablist" style={{ marginBottom: 12 }}>
        {(['approvals', 'accounts', 'audit'] as Tab[]).filter((t) => t !== 'audit' || me.role === 'super_admin').map((t) => (
          <button key={t} role="tab" aria-selected={tab === t} className={tab === t ? 'on' : ''} onClick={() => setTab(t)}>{t === 'approvals' ? `Approvals${ov.data?.pending_approvals ? ` (${ov.data.pending_approvals})` : ''}` : t[0].toUpperCase() + t.slice(1)}</button>
        ))}
      </div>
      {tab === 'approvals' && <Approvals me={me} />}
      {tab === 'accounts' && <Accounts me={me} />}
      {tab === 'audit' && <Audit />}
    </div>
  )
}

function Approvals({ me }: { me: AdminMe }) {
  const q = useQuery({ queryKey: ['a-approvals'], queryFn: () => api<{ items: OrgRow[] }>('/admin/approvals') })
  const [open, setOpen] = useState<OrgRow | null>(null)
  if (q.isLoading) return <Spinner />
  return (
    <>
      <ErrorBox error={q.error} />
      {!q.data?.items.length ? <div className="card"><p className="muted">Nothing is waiting for approval.</p></div> : (
        <div className="card">
          {q.data.items.map((o) => (
            <div key={o.id} className="row" style={{ justifyContent: 'space-between', padding: '10px 0', borderBottom: '1px solid var(--line)', flexWrap: 'wrap', gap: 8 }}>
              <div>
                <b>{o.name}</b> <span className="muted small">{o.county ?? ''}{o.approx_units ? ` · about ${o.approx_units} units` : ''}</span>
                <div className="muted small">{o.owner_name} · {o.owner_email} · {o.owner_phone} · signed up {when(o.created_at)}</div>
                <div className="small">{o.email_verified ? '✓ email' : '✗ email'} · {o.phone_verified ? '✓ phone' : '✗ phone'}{o.info_requested ? ` · asked: “${o.info_requested}”` : ''}</div>
              </div>
              <button className="btn primary" onClick={() => setOpen(o)}>Review</button>
            </div>
          ))}
        </div>
      )}
      {open && <ReviewModal org={open} me={me} onClose={() => setOpen(null)} />}
    </>
  )
}

function ReviewModal({ org, me, onClose }: { org: OrgRow; me: AdminMe; onClose: () => void }) {
  const qc = useQueryClient(), toast = useToast()
  const [text, setText] = useState('')
  const act = useMutation({
    mutationFn: (a: { path: string; body: object }) => api(`/admin/orgs/${org.id}/${a.path}`, { body: a.body }),
    onSuccess: () => { qc.invalidateQueries(); toast('Done'); onClose() },
  })
  const full = me.role === 'super_admin'
  return (
    <Modal title={`Review ${org.name}`} onClose={onClose} footer={full ? <button className="btn primary" disabled={act.isPending} onClick={() => act.mutate({ path: 'approve', body: {} })}>Approve and start trial</button> : undefined}>
      <p><b>{org.owner_name}</b><br />{org.owner_email}<br />{org.owner_phone}</p>
      <p className="muted small">{org.county ?? 'County not given'} · {org.approx_units ?? '?'} units · signed up {when(org.created_at)}</p>
      <Field label="Message or reason" hint="Required to reject or to ask for more information. The landlord is told."><textarea rows={3} value={text} onChange={(e) => setText(e.target.value)} /></Field>
      <div className="row">
        <button className="btn" disabled={act.isPending || text.trim().length < 5} onClick={() => act.mutate({ path: 'request-info', body: { message: text } })}>Ask for more information</button>
        {full && <button className="btn danger" disabled={act.isPending || text.trim().length < 5} onClick={() => act.mutate({ path: 'reject', body: { reason: text } })}>Reject</button>}
      </div>
      {!full && <p className="muted small">Your role can ask for information. Approving and rejecting need a super admin.</p>}
      <ErrorBox error={act.error} />
    </Modal>
  )
}

function Accounts({ me }: { me: AdminMe }) {
  const [search, setSearch] = useState(''), [status, setStatus] = useState('')
  const q = useQuery({ queryKey: ['a-orgs', search, status], queryFn: () => api<{ items: OrgRow[] }>(`/admin/orgs?q=${encodeURIComponent(search)}${status ? `&status=${status}` : ''}`) })
  const [open, setOpen] = useState<string | null>(null)
  return (
    <>
      <div className="toolbar">
        <input type="search" className="search" placeholder="Search business, address or email…" value={search} onChange={(e) => setSearch(e.target.value)} aria-label="Search accounts" />
        <select value={status} onChange={(e) => setStatus(e.target.value)} aria-label="Status"><option value="">All statuses</option>{Object.entries(STATUS_LABEL).map(([k, v]) => <option key={k} value={k}>{v}</option>)}</select>
      </div>
      <ErrorBox error={q.error} />
      <div className="card" style={{ overflowX: 'auto' }}>
        <table className="table"><thead><tr><th>Business</th><th>Owner</th><th>Status</th><th>Signed up</th></tr></thead>
          <tbody>{(q.data?.items ?? []).map((o) => <tr key={o.id} className="clickable" onClick={() => setOpen(o.id)}><td><b>{o.name}</b><div className="muted small">{o.county}</div></td><td>{o.owner_name}<div className="muted small">{o.owner_email}</div></td><td>{STATUS_LABEL[o.status] ?? o.status}</td><td>{when(o.created_at)}</td></tr>)}</tbody></table>
        {q.data && !q.data.items.length && <p className="muted">No accounts match.</p>}
      </div>
      {open && <AccountModal id={open} me={me} onClose={() => setOpen(null)} />}
    </>
  )
}

function AccountModal({ id, me, onClose }: { id: string; me: AdminMe; onClose: () => void }) {
  const qc = useQueryClient(), toast = useToast()
  const q = useQuery({ queryKey: ['a-org', id], queryFn: () => api<{ org: OrgRow; notes: { note: string; created_at: string; author: string }[]; history: { at: string; action: string; actor_role: string | null; detail: string | null }[] }>(`/admin/orgs/${id}`) })
  const [reason, setReason] = useState(''), [note, setNote] = useState(''), [days, setDays] = useState('7')
  const act = useMutation({
    mutationFn: (a: { path: string; body: object }) => api(`/admin/orgs/${id}/${a.path}`, { body: a.body }),
    onSuccess: () => { qc.invalidateQueries(); toast('Done'); setReason(''); setNote('') },
  })
  const o = q.data?.org
  const full = me.role === 'super_admin', canNote = full || me.role === 'support'
  return (
    <Modal title={o?.name ?? 'Account'} wide onClose={onClose}>
      {!o ? <Spinner /> : (
        <>
          <p><b>{STATUS_LABEL[o.status] ?? o.status}</b>{o.status_reason ? ` · ${o.status_reason}` : ''}{o.trial_ends_at ? ` · trial ends ${when(o.trial_ends_at)}` : ''}</p>
          <p className="muted small">{o.owner_name} · {o.owner_email} · {o.owner_phone} · {o.county ?? ''} · signed up {when(o.created_at)}</p>
          {full && (
            <>
              <Field label="Reason" hint="Required to suspend, reactivate or extend. It is stored in the audit log."><input value={reason} onChange={(e) => setReason(e.target.value)} /></Field>
              <div className="row">
                {o.status !== 'suspended' && <button className="btn danger" disabled={act.isPending || reason.trim().length < 5} onClick={() => act.mutate({ path: 'suspend', body: { reason } })}>Suspend</button>}
                {o.status === 'suspended' && <button className="btn primary" disabled={act.isPending || reason.trim().length < 5} onClick={() => act.mutate({ path: 'reactivate', body: { reason } })}>Reactivate</button>}
                {['trial', 'read_only', 'past_due'].includes(o.status) && <><input style={{ width: 70 }} inputMode="numeric" value={days} onChange={(e) => setDays(e.target.value)} aria-label="Days" /><button className="btn" disabled={act.isPending || reason.trim().length < 5} onClick={() => act.mutate({ path: 'extend-trial', body: { days: Number(days), reason } })}>Extend trial</button></>}
              </div>
            </>
          )}
          <h4>Internal notes</h4>
          {q.data!.notes.map((n, i) => <p key={i} className="small"><b>{n.author}</b> · {when(n.created_at)}<br />{n.note}</p>)}
          {canNote && <div className="row"><input style={{ flex: 1 }} value={note} onChange={(e) => setNote(e.target.value)} placeholder="Add a note" aria-label="Note" /><button className="btn" disabled={!note.trim() || act.isPending} onClick={() => act.mutate({ path: 'notes', body: { note } })}>Add</button></div>}
          <h4>History</h4>
          <ul className="plain small">{q.data!.history.map((h, i) => <li key={i}>{when(h.at)} · <b>{h.action}</b>{h.detail ? ` · ${JSON.parse(h.detail).reason ?? ''}` : ''}</li>)}</ul>
          <ErrorBox error={act.error} />
        </>
      )}
    </Modal>
  )
}

function Audit() {
  const q = useQuery({ queryKey: ['a-audit'], queryFn: () => api<{ items: { id: number; at: string; actor_role: string | null; org_id: string | null; action: string; detail: string | null }[] }>('/admin/audit') })
  return (
    <div className="card" style={{ overflowX: 'auto' }}>
      <ErrorBox error={q.error} />
      <table className="table"><thead><tr><th>When</th><th>Who</th><th>Action</th><th>Detail</th></tr></thead>
        <tbody>{(q.data?.items ?? []).map((a) => <tr key={a.id}><td>{when(a.at)}</td><td>{a.actor_role ?? 'system'}</td><td>{a.action}</td><td className="small">{a.detail ?? ''}</td></tr>)}</tbody></table>
    </div>
  )
}
