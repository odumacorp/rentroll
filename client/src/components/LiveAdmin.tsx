import { useEffect, useState } from 'react'
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import { api, setToken } from '../api'
import { BASE, LOGO } from '../route'
import { ErrorBox, Field, Modal, Spinner, useToast } from './ui'
import { QrCode } from './QrCode'
import { AdminProperties } from './AdminProperties'
import { Combo } from './Combo'
import { COUNTIES } from '../kenya'
import { AdminPage as StatsPage } from './Admin'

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
                <p className="muted">First sign-in: open an authenticator app (Google Authenticator, Authy or 1Password) on your phone, choose <b>Scan QR code</b>, and point it at this square. Then enter the 6-digit code it shows.</p>
                <div style={{ display: 'grid', placeItems: 'center', margin: '8px 0' }}><QrCode text={enroll.uri} size={190} label="QR code to add RentRoll Admin to your authenticator app" /></div>
                <details className="small"><summary>Can't scan? Type the key instead</summary>
                  <p style={{ wordBreak: 'break-all', fontFamily: 'monospace', background: '#f1f5f9', padding: 10, borderRadius: 8, userSelect: 'all' }}>{enroll.secret}</p>
                  <p className="muted small">In the app choose <b>Enter a setup key</b>, name it RentRoll Admin, and paste this key (time-based).</p>
                </details>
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
  trial_ends_at: string | null; info_requested: string | null; props?: { count: number; units: number; source: 'workspace' | 'application' } | null
  owner_name: string; owner_email: string; owner_phone: string | null; email_verified: number; phone_verified: number
  auto_approved?: number; admin_reviewed_at?: string | null; plan_id?: string | null
}
type Tab = 'applications' | 'payments' | 'accounts' | 'properties' | 'stats' | 'settings' | 'audit'
const when = (s: string) => new Date(s).toLocaleString('en-KE', { timeZone: 'Africa/Nairobi', dateStyle: 'medium', timeStyle: 'short' })
const STATUS_LABEL: Record<string, string> = { pending_verification: 'Verifying', pending_approval: 'Waiting for approval', awaiting_payment: 'Awaiting payment', trial: 'Trial', active: 'Active', past_due: 'Past due', read_only: 'Read-only', rejected: 'Rejected', suspended: 'Suspended', closed: 'Closed' }

export function LiveAdminPage({ me }: { me: AdminMe }) {
  const [tab, setTab] = useState<Tab>('applications')
  const [acct, setAcct] = useState<string | null>(null) // an account opened from the Properties tab
  const ov = useQuery({ queryKey: ['a-overview'], queryFn: () => api<{ counts: Record<string, number>; pending_approvals: number; new_signups?: number; signups_7d: number; messages_not_sent: number; messages_failed: number; payments_to_confirm: number }>('/admin/overview'), refetchInterval: 30_000 })
  const c = ov.data?.counts ?? {}
  return (
    <div className="page">
      <div className="page-head"><div><h1>Admin</h1><p className="muted">{me.name} · {me.role.replace('_', ' ')}</p></div></div>
      <div className="grid4" style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit,minmax(140px,1fr))', gap: 10, marginBottom: 14 }}>
        {([['New sign-ups to review', ov.data?.new_signups ?? 0], ['Waiting for approval', ov.data?.pending_approvals ?? 0], ['Payments to confirm', ov.data?.payments_to_confirm ?? 0], ['Awaiting payment', c.awaiting_payment ?? 0], ['On trial', c.trial ?? 0], ['Active', c.active ?? 0], ['Past due / read-only', (c.past_due ?? 0) + (c.read_only ?? 0)], ['Suspended', c.suspended ?? 0], ['Sign-ups, 7 days', ov.data?.signups_7d ?? 0]] as [string, number][]).map(([t, n]) => (
          <div className="a-kpi" key={t}><small>{t}</small><div className="a-kpi-v"><b>{n}</b></div></div>
        ))}
      </div>
      {!!ov.data?.messages_not_sent && <p className="muted small">{ov.data.messages_not_sent} message{ov.data.messages_not_sent === 1 ? '' : 's'} queued but not sent: no SMS or email provider is connected yet.</p>}
      <div className="seg a-bottom" role="tablist" style={{ marginBottom: 12 }}>
        {(['applications', 'payments', 'accounts', 'properties', 'stats', 'settings', 'audit'] as Tab[]).filter((t) => (t === 'audit' ? me.role === 'super_admin' : t === 'payments' || t === 'settings' ? ['super_admin', 'finance'].includes(me.role) : true)).map((t) => (
          <button key={t} role="tab" aria-selected={tab === t} className={tab === t ? 'on' : ''} onClick={() => setTab(t)}>{t === 'applications' ? `Applications${ov.data?.pending_approvals ? ` (${ov.data.pending_approvals})` : ''}` : t === 'payments' ? `Payments to confirm${ov.data?.payments_to_confirm ? ` (${ov.data.payments_to_confirm})` : ''}` : t[0].toUpperCase() + t.slice(1)}</button>
        ))}
      </div>
      {tab === 'applications' && <Applications me={me} />}
      {tab === 'payments' && <Payments />}
      {tab === 'settings' && <AdminSettings me={me} />}
      {tab === 'accounts' && <Accounts me={me} />}
      {tab === 'properties' && <AdminProperties statusLabel={STATUS_LABEL} onOpenAccount={(id) => setAcct(id)} />}
      {tab === 'stats' && <StatsPage embedded />}
      {acct && <AccountModal id={acct} me={me} onClose={() => setAcct(null)} />}
      {tab === 'audit' && <Audit />}
    </div>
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
        <table className="table"><thead><tr><th>Business</th><th>Owner</th><th>Properties</th><th>Status</th><th>Signed up</th></tr></thead>
          <tbody>{(q.data?.items ?? []).map((o) => <tr key={o.id} className="clickable" onClick={() => setOpen(o.id)}><td><b>{o.name}</b>{!!o.auto_approved && !o.admin_reviewed_at && <span className="chip new">New</span>}<div className="muted small">{o.county}</div></td><td>{o.owner_name}<div className="muted small">{o.owner_email}</div></td><td>{o.props ? <><b>{o.props.count}</b> {o.props.count === 1 ? 'property' : 'properties'}<div className="muted small">{o.props.units} units{o.props.source === 'application' ? ' (applied for)' : ''}</div></> : <span className="muted">None yet</span>}</td><td>{STATUS_LABEL[o.status] ?? o.status}</td><td>{when(o.created_at)}</td></tr>)}</tbody></table>
        {q.data && !q.data.items.length && <p className="muted">No accounts match.</p>}
      </div>
      {open && <AccountModal id={open} me={me} onClose={() => setOpen(null)} />}
    </>
  )
}

function EditAccount({ o, onDone }: { o: OrgRow; onDone: () => void }) {
  const toast = useToast()
  const plans = useQuery({ queryKey: ['a-plans'], queryFn: () => api<{ items: { id: string; name: string }[] }>('/admin/plans') })
  const [open, setOpen] = useState(false)
  const [name, setName] = useState(o.name), [county, setCounty] = useState(o.county ?? ''), [plan, setPlan] = useState(o.plan_id ?? ''), [why, setWhy] = useState('')
  const save = useMutation({
    mutationFn: () => api(`/admin/orgs/${o.id}/modify`, { body: { name, county, ...(plan ? { plan_id: plan } : {}), reason: why } }),
    onSuccess: () => { toast('Saved'); setOpen(false); setWhy(''); onDone() },
  })
  if (!open) return <p><button className="btn" onClick={() => setOpen(true)}>Edit details and plan</button></p>
  return (
    <div className="card tight">
      <Field label="Business name"><input value={name} onChange={(e) => setName(e.target.value)} /></Field>
      <div className="row">
        <Field label="County"><Combo value={county} onChange={setCounty} options={COUNTIES} /></Field>
        <Field label="Plan"><select value={plan} onChange={(e) => setPlan(e.target.value)}><option value="">Unchanged</option>{(plans.data?.items ?? []).map((p) => <option key={p.id} value={p.id}>{p.name}</option>)}</select></Field>
      </div>
      <Field label="Reason" hint="Stored in the audit log."><input value={why} onChange={(e) => setWhy(e.target.value)} /></Field>
      <ErrorBox error={save.error} />
      <div className="row"><button className="btn primary" disabled={save.isPending || why.trim().length < 5 || name.trim().length < 2} onClick={() => save.mutate()}>Save changes</button><button className="btn ghost" onClick={() => setOpen(false)}>Cancel</button></div>
    </div>
  )
}

function AccountModal({ id, me, onClose }: { id: string; me: AdminMe; onClose: () => void }) {
  const qc = useQueryClient(), toast = useToast()
  const q = useQuery({ queryKey: ['a-org', id], queryFn: () => api<{ org: OrgRow; notes: { note: string; created_at: string; author: string }[]; history: { at: string; action: string; actor_role: string | null; detail: string | null }[] }>(`/admin/orgs/${id}`) })
  const [reason, setReason] = useState(''), [note, setNote] = useState(''), [days, setDays] = useState('7')
  const [tab, setTab] = useState<'account' | 'billing' | 'logs' | 'support'>('account')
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
          <div className="seg" role="tablist" style={{ marginBottom: 10 }}>{([['account', 'Account'], ['billing', 'Properties & billing'], ['logs', 'Logs'], ['support', 'Support']] as const).map(([k, l]) => <button key={k} role="tab" aria-selected={tab === k} className={tab === k ? 'on' : ''} onClick={() => setTab(k)}>{l}</button>)}</div>
          {tab === 'billing' && <OrgBilling id={id} />}
          {tab === 'logs' && <OrgLogs id={id} />}
          {tab === 'support' && <OrgSupport id={id} name={o.name} />}
          {tab === 'account' && <>
          <p><b>{STATUS_LABEL[o.status] ?? o.status}</b>{o.status_reason ? ` · ${o.status_reason}` : ''}{o.trial_ends_at ? ` · trial ends ${when(o.trial_ends_at)}` : ''}</p>
          <p className="muted small">{o.owner_name} · {o.owner_email} · {o.owner_phone} · {o.county ?? ''} · signed up {when(o.created_at)}</p>
          {!!o.auto_approved && !o.admin_reviewed_at && (
            <div className="card tight" style={{ borderColor: '#f59e0b' }}>
              <p className="small"><b>New sign-up.</b> This landlord was let in automatically on a trial. Check the details, edit or suspend if something looks wrong, or mark it reviewed.</p>
              {canNote && <button className="btn primary" disabled={act.isPending} onClick={() => act.mutate({ path: 'reviewed', body: {} })}>Mark reviewed</button>}
            </div>
          )}
          {full && <EditAccount o={o} onDone={() => qc.invalidateQueries()} />}
          {full && !['pending_verification', 'pending_approval', 'rejected'].includes(o.status) && <p><button className="btn" disabled={act.isPending} onClick={() => act.mutate({ path: 'seed-units', body: {} })}>Build units from sign-up</button> <span className="muted small">Creates the properties and units they asked for. Does nothing if they already have units.</span></p>}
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
          </>}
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

// ---------------- Applications ----------------
const KIND_LABEL: Record<string, string> = { single_room: 'single room', bedsitter: 'bedsitter', studio: 'studio', br1: '1 bedroom', br2: '2 bedroom', br3: '3 bedroom', br4plus: '4+ bedroom', shop: 'shop', office: 'office', other: 'other' }
interface AppRow {
  id: string; ref: string; status: string; total_units: number; submitted_at: string; waited_days: number | null; info_requested: string | null; applicant_reply: string | null
  org_id: string; org_name: string; county: string | null; owner_name: string; owner_email: string; owner_phone: string | null; phone_confirmed: number; email_verified: number
  details: { business?: string; county?: string; town?: string; role?: string; properties?: { name: string; area: string; units: Record<string, number> }[] }
  needs: { plan?: string; period?: string; modules?: string[]; collection?: string; note?: string }
  recommendation: { plan_id: string; plan: string; amount: number; period: string } | null
}
const waLink = (phone: string | null, text: string) => `https://wa.me/${(phone ?? '').replace(/\D/g, '')}?text=${encodeURIComponent(text)}`

function Applications({ me }: { me: AdminMe }) {
  const q = useQuery({ queryKey: ['a-apps'], queryFn: () => api<{ items: AppRow[] }>('/admin/applications'), refetchInterval: 30_000 })
  const [open, setOpen] = useState<AppRow | null>(null)
  // a link from the notification email opens the application directly (after sign-in)
  useEffect(() => { const m = /application=([a-f0-9]+)/.exec(location.hash); if (m && q.data) setOpen(q.data.items.find((x) => x.id === m[1]) ?? null) }, [q.data])
  if (q.isLoading) return <Spinner />
  return (
    <>
      <ErrorBox error={q.error} />
      {!q.data?.items.length ? <div className="card"><p className="muted">No applications are waiting.</p></div> : (
        <div className="card">
          {q.data.items.map((a) => (
            <div key={a.id} className="row" style={{ justifyContent: 'space-between', padding: '10px 0', borderBottom: '1px solid var(--line)', flexWrap: 'wrap', gap: 8 }}>
              <div>
                <b>{a.org_name}</b> <span className="muted small">{a.ref} · {a.total_units} units · {a.county}</span>
                <div className="muted small">{a.owner_name} · {a.owner_email} · {a.owner_phone}</div>
                <div className="small">Waiting {a.waited_days ?? 0} day{a.waited_days === 1 ? '' : 's'} · prefers {a.needs.plan ?? 'no plan'} · suggested {a.recommendation ? `${a.recommendation.plan} ${money(a.recommendation.amount)}` : 'n/a'}{a.status === 'info_requested' ? ' · waiting for the applicant' : ''}{a.applicant_reply ? ' · they replied' : ''}</div>
              </div>
              <button className="btn primary" onClick={() => setOpen(a)}>Review</button>
            </div>
          ))}
        </div>
      )}
      {open && <ApplicationModal app={open} me={me} onClose={() => setOpen(null)} />}
    </>
  )
}
const money = (n: number) => `KSh ${n.toLocaleString('en-KE')}`

function ApplicationModal({ app, me, onClose }: { app: AppRow; me: AdminMe; onClose: () => void }) {
  const qc = useQueryClient(), toast = useToast()
  const plans = useQuery({ queryKey: ['a-plans'], queryFn: () => api<{ items: { id: string; name: string }[] }>('/admin/plans') })
  const [mode, setMode] = useState<'request_payment' | 'trial' | 'free'>('request_payment')
  const [plan, setPlan] = useState(app.needs.plan ?? app.recommendation?.plan_id ?? 'starter')
  const [units, setUnits] = useState(String(app.total_units))
  const [period, setPeriod] = useState(app.needs.period ?? 'monthly')
  const [price, setPrice] = useState(''), [why, setWhy] = useState(''), [text, setText] = useState('')
  const [preview, setPreview] = useState<{ message: string; amount: number; plan: string; payment_details_set: boolean } | null>(null)
  const [done, setDone] = useState<{ whatsapp_text: string; invoice: { number: string; amount_due: number } | null } | null>(null)
  const body = () => ({ mode, plan: mode === 'request_payment' ? plan : undefined, units: Number(units), period, ...(price ? { override: { amount: Number(price), reason: why } } : {}) })
  const prev = useMutation({ mutationFn: () => api<any>(`/admin/applications/${app.id}/preview`, { body: body() }), onSuccess: setPreview })
  const approve = useMutation({ mutationFn: () => api<any>(`/admin/applications/${app.id}/approve`, { body: body() }), onSuccess: (r) => { qc.invalidateQueries(); setDone(r) } })
  const act = useMutation({ mutationFn: (a: { path: string; body: object }) => api(`/admin/orgs/${app.org_id}/${a.path}`, { body: a.body }), onSuccess: () => { qc.invalidateQueries(); toast('Done'); onClose() } })
  const phone = useMutation({ mutationFn: () => api(`/admin/orgs/${app.org_id}/confirm-phone`, { body: {} }), onSuccess: () => { toast('Phone confirmed'); qc.invalidateQueries() } })
  const full = me.role === 'super_admin'
  if (done) return (
    <Modal title="Approved" onClose={onClose}>
      <p>{done.invoice ? <>Invoice <b>{done.invoice.number}</b> for <b>{money(done.invoice.amount_due)}</b> created and the payment details emailed.</> : 'The landlord has been told by email.'}</p>
      <p className="muted small">Email is queued, not sent, until an email provider is connected. You can send it yourself on WhatsApp:</p>
      <a className="btn primary" href={waLink(app.owner_phone, done.whatsapp_text)} target="_blank" rel="noreferrer">Send by WhatsApp</a>
    </Modal>
  )
  return (
    <Modal title={`${app.org_name} · ${app.ref}`} wide onClose={onClose}>
      <p><b>{app.owner_name}</b> · {app.owner_email} · {app.owner_phone} {app.phone_confirmed ? '✓ phone confirmed' : <button className="btn ghost" disabled={phone.isPending} onClick={() => phone.mutate()}>I called them: confirm phone</button>}</p>
      <p className="muted small">{app.details.town}, {app.details.county} · {app.details.role} · {app.needs.period} · modules: {(app.needs.modules ?? []).join(', ') || 'none'} · waiting {app.waited_days ?? 0} days</p>
      {(app.details.properties ?? []).map((p, i) => <p key={i} className="small"><b>{p.name}</b>{p.area ? ` (${p.area})` : ''}: {Object.entries(p.units).filter(([, v]) => v > 0).map(([k, v]) => `${v} ${KIND_LABEL[k] ?? k}`).join(', ')}</p>)}
      {app.needs.collection && <p className="small"><b>Collects rent:</b> {app.needs.collection}</p>}
      {app.needs.note && <p className="small"><b>Note:</b> {app.needs.note}</p>}
      {app.info_requested && <p className="small"><b>You asked:</b> {app.info_requested}{app.applicant_reply && <><br /><b>They replied:</b> {app.applicant_reply}</>}</p>}
      {full && (
        <>
          <h4>Decision</h4>
          <div className="seg" style={{ marginBottom: 8 }}>
            {([['request_payment', 'Request payment'], ['trial', '14-day trial'], ['free', 'Free plan']] as const).map(([k, l]) => <button key={k} className={mode === k ? 'on' : ''} onClick={() => { setMode(k); setPreview(null) }}>{l}</button>)}
          </div>
          <div className="row" style={{ flexWrap: 'wrap' }}>
            {mode === 'request_payment' && <Field label="Plan"><select value={plan} onChange={(e) => { setPlan(e.target.value); setPreview(null) }}>{(plans.data?.items ?? []).filter((p) => p.id !== 'free').map((p) => <option key={p.id} value={p.id}>{p.name}</option>)}</select></Field>}
            <Field label="Units"><input style={{ width: 90 }} inputMode="numeric" value={units} onChange={(e) => { setUnits(e.target.value); setPreview(null) }} /></Field>
            <Field label="Billing"><select value={period} onChange={(e) => { setPeriod(e.target.value); setPreview(null) }}><option value="monthly">Monthly</option><option value="yearly">Yearly</option></select></Field>
            {mode === 'request_payment' && <><Field label="Agreed price (optional)" hint="Replaces the calculated price"><input style={{ width: 120 }} inputMode="numeric" value={price} onChange={(e) => { setPrice(e.target.value.replace(/\D/g, '')); setPreview(null) }} /></Field>{price && <Field label="Reason for the price"><input value={why} onChange={(e) => setWhy(e.target.value)} /></Field>}</>}
          </div>
          <div className="row">
            <button className="btn primary" disabled={approve.isPending || (!!price && why.trim().length < 5)} onClick={() => approve.mutate()}>{approve.isPending ? 'Approving…' : mode === 'request_payment' ? 'Approve and request payment' : mode === 'trial' ? 'Approve with 14-day trial' : 'Approve on Free plan'}</button>
            <button className="btn" disabled={prev.isPending || (!!price && why.trim().length < 5)} onClick={() => prev.mutate()}>Preview the message</button>
          </div>
          {preview && (
            <div className="card tight">
              <p className="small"><b>{preview.plan}</b> · amount to pay now: <b>{money(preview.amount)}</b></p>
              {!preview.payment_details_set && mode === 'request_payment' && <p style={{ color: '#b91c1c' }}>Payment details are not set. Add them under Settings first.</p>}
              <pre style={{ whiteSpace: 'pre-wrap', fontFamily: 'inherit', margin: 0 }}>{preview.message}</pre>
              <button className="btn primary" disabled={approve.isPending} onClick={() => approve.mutate()}>Approve and send</button>
            </div>
          )}
          <ErrorBox error={prev.error ?? approve.error} />
        </>
      )}
      <h4>Or</h4>
      <Field label="Message or reason" hint="Required to reject or to ask for more information. The applicant is told."><textarea rows={2} value={text} onChange={(e) => setText(e.target.value)} /></Field>
      <div className="row">
        <button className="btn" disabled={act.isPending || text.trim().length < 5} onClick={() => act.mutate({ path: 'request-info', body: { message: text } })}>Ask for more information</button>
        {full && <button className="btn danger" disabled={act.isPending || text.trim().length < 5} onClick={() => act.mutate({ path: 'reject', body: { reason: text } })}>Reject</button>}
      </div>
      {!full && <p className="muted small">Your role can ask for information. Approving and rejecting need a super admin.</p>}
      <ErrorBox error={act.error ?? phone.error} />
    </Modal>
  )
}

// ---------------- Payments to confirm ----------------
interface PayRow { id: string; mpesa_code: string; amount_claimed: number; payer_phone: string; paid_on: string; invoice_number: string; amount_due: number; balance: number; org_name: string; submitted_at: string; warnings: string[] }
function Payments() {
  const qc = useQueryClient(), toast = useToast()
  const q = useQuery({ queryKey: ['a-pay'], queryFn: () => api<{ items: PayRow[] }>('/admin/payments'), refetchInterval: 30_000 })
  const [amt, setAmt] = useState<Record<string, string>>({}), [reason, setReason] = useState<Record<string, string>>({})
  const done = (m: string) => { qc.invalidateQueries(); toast(m) }
  const confirm = useMutation({ mutationFn: (p: PayRow) => api(`/admin/payments/${p.id}/confirm`, { body: { amount: Number(amt[p.id] || p.amount_claimed) } }), onSuccess: () => done('Confirmed. Receipt issued and the plan activated if paid in full.') })
  const reject = useMutation({ mutationFn: (p: PayRow) => api(`/admin/payments/${p.id}/reject`, { body: { reason: reason[p.id] } }), onSuccess: () => done('Rejected. The landlord was told why.') })
  if (q.isLoading) return <Spinner />
  return (
    <>
      <p className="muted small">Check each code on your M-Pesa statement before confirming. Never confirm from a screenshot alone. Enter the amount you actually see.</p>
      <ErrorBox error={q.error ?? confirm.error ?? reject.error} />
      {!q.data?.items.length ? <div className="card"><p className="muted">No payments are waiting.</p></div> : q.data.items.map((p) => (
        <div className="card" key={p.id}>
          <p><b>{p.org_name}</b> · invoice {p.invoice_number} · due {money(p.balance)}</p>
          <p>Code <b>{p.mpesa_code}</b> · claims <b>{money(p.amount_claimed)}</b> from {p.payer_phone} on {p.paid_on}</p>
          {p.warnings.map((w) => <p key={w} className="small" style={{ color: '#b45309' }}>⚠ {w}</p>)}
          <div className="row" style={{ flexWrap: 'wrap' }}>
            <input style={{ width: 120 }} inputMode="numeric" aria-label="Amount on statement" placeholder={String(p.amount_claimed)} value={amt[p.id] ?? ''} onChange={(e) => setAmt({ ...amt, [p.id]: e.target.value.replace(/\D/g, '') })} />
            <button className="btn primary" disabled={confirm.isPending} onClick={() => confirm.mutate(p)}>Confirm: it is on the statement</button>
            <input style={{ flex: 1, minWidth: 140 }} aria-label="Reason to reject" placeholder="Reason to reject" value={reason[p.id] ?? ''} onChange={(e) => setReason({ ...reason, [p.id]: e.target.value })} />
            <button className="btn danger" disabled={reject.isPending || (reason[p.id] ?? '').trim().length < 5} onClick={() => reject.mutate(p)}>Reject</button>
          </div>
        </div>
      ))}
    </>
  )
}

// ---------------- Settings ----------------
function AdminSettings({ me }: { me: AdminMe }) {
  const qc = useQueryClient(), toast = useToast()
  const q = useQuery({ queryKey: ['a-settings'], queryFn: () => api<{ payment_details: { mpesa_number: string; till_or_paybill: string; registered_name: string; instructions: string }; notify_email: string; trial_days: number; invoice_due_days: number }>('/admin/settings') })
  const plans = useQuery({ queryKey: ['a-plans-full'], queryFn: () => api<{ items: any[] }>('/admin/plans') })
  const [pd, setPd] = useState<any>(null), [email, setEmail] = useState<string | null>(null), [totp, setTotp] = useState('')
  const [edit, setEdit] = useState<Record<string, any>>({}), [why, setWhy] = useState('')
  useEffect(() => { if (q.data && !pd) setPd(q.data.payment_details) }, [q.data, pd])
  const full = me.role === 'super_admin'
  const savePd = useMutation({ mutationFn: () => api('/admin/settings/payment-details', { method: 'PUT', body: { details: pd, totp } }), onSuccess: () => { setTotp(''); qc.invalidateQueries({ queryKey: ['a-settings'] }); toast('Payment details saved. An alert was sent.') } })
  const saveEmail = useMutation({ mutationFn: () => api('/admin/settings/notify-email', { method: 'PUT', body: { email, totp } }), onSuccess: () => { setTotp(''); qc.invalidateQueries({ queryKey: ['a-settings'] }); toast('Saved') } })
  const savePlan = useMutation({ mutationFn: (id: string) => api(`/admin/plans/${id}`, { method: 'PUT', body: { ...edit[id], reason: why } }), onSuccess: () => { setEdit({}); setWhy(''); qc.invalidateQueries(); toast('Plan updated. Existing invoices keep their price.') } })
  if (!q.data || !pd) return <Spinner />
  const num = (v: string) => (v === '' ? null : Number(v.replace(/\D/g, '')))
  return (
    <>
      <div className="card">
        <h3>Payment details</h3>
        <p className="muted small">Shown to landlords and in payment emails. {full ? 'Changing them needs a current code from your authenticator app, and sends an alert email.' : 'Only a super admin can change them.'}</p>
        <div className="row" style={{ flexWrap: 'wrap' }}>
          <Field label="M-Pesa number"><input disabled={!full} value={pd.mpesa_number} onChange={(e) => setPd({ ...pd, mpesa_number: e.target.value })} /></Field>
          <Field label="Till or paybill"><input disabled={!full} value={pd.till_or_paybill} onChange={(e) => setPd({ ...pd, till_or_paybill: e.target.value })} /></Field>
          <Field label="Registered name"><input disabled={!full} value={pd.registered_name} onChange={(e) => setPd({ ...pd, registered_name: e.target.value })} /></Field>
        </div>
        <Field label="Extra instructions (optional)"><input disabled={!full} value={pd.instructions} onChange={(e) => setPd({ ...pd, instructions: e.target.value })} /></Field>
        {full && <div className="row"><Field label="Authenticator code"><input inputMode="numeric" maxLength={6} style={{ width: 110 }} value={totp} onChange={(e) => setTotp(e.target.value.replace(/\D/g, ''))} /></Field><button className="btn primary" disabled={totp.length !== 6 || savePd.isPending} onClick={() => savePd.mutate()}>Save payment details</button></div>}
        <ErrorBox error={savePd.error} />
      </div>
      <div className="card">
        <h3>Notification address</h3>
        <p className="muted small">New applications, payments to confirm and security alerts are emailed here.</p>
        <div className="row"><input style={{ flex: 1 }} disabled={!full} type="email" value={email ?? q.data.notify_email} onChange={(e) => setEmail(e.target.value)} aria-label="Notification email" />
          {full && <button className="btn" disabled={totp.length !== 6 || !email || saveEmail.isPending} onClick={() => saveEmail.mutate()}>Save (uses the code above)</button>}</div>
        <ErrorBox error={saveEmail.error} />
      </div>
      <div className="card" style={{ overflowX: 'auto' }}>
        <h3>Plans and prices (KSh)</h3>
        <table className="table"><thead><tr><th>Plan</th><th>Monthly</th><th>Yearly</th><th>Per unit</th><th>Unit limit</th><th /></tr></thead>
          <tbody>{(plans.data?.items ?? []).map((p) => {
            const e = edit[p.id] ?? {}, val = (k: string) => (k in e ? (e[k] ?? '') : (p[k] ?? ''))
            const cell = (k: string, enabled: boolean) => enabled ? <input style={{ width: 80 }} disabled={!full} inputMode="numeric" value={val(k)} onChange={(ev) => setEdit({ ...edit, [p.id]: { ...e, [k]: num(ev.target.value) } })} aria-label={`${p.name} ${k}`} /> : '–'
            return <tr key={p.id}><td>{p.name}</td><td>{cell('monthly_price', p.kind === 'fixed' || p.kind === 'free')}</td><td>{cell('yearly_price', p.kind === 'fixed' || p.kind === 'free')}</td><td>{cell('per_unit_price', p.kind === 'per_unit')}</td><td>{cell('unit_limit', p.kind !== 'custom')}</td>
              <td>{full && Object.keys(e).length > 0 && <button className="btn" disabled={why.trim().length < 5 || savePlan.isPending} onClick={() => savePlan.mutate(p.id)}>Save</button>}</td></tr>
          })}</tbody></table>
        {full && Object.keys(edit).length > 0 && <Field label="Reason for the change" hint="Stored in the audit log. Existing invoices keep the price they were issued at."><input value={why} onChange={(e) => setWhy(e.target.value)} /></Field>}
        <ErrorBox error={savePlan.error} />
      </div>
    </>
  )
}

// ---------------- per-landlord support views ----------------
interface Overview {
  org: OrgRow; billing: { plan_id: string | null; billing_period: string | null; period_end: string | null; credit_balance: number }
  invoices: { id: string; number: string; plan_id: string; units: number; period: string; amount_due: number; paid_amount: number; status: string; due_date: string; kind: string }[]
  properties: { id: number; name: string; location: string | null; units: number; occupied: number }[]
  totals: { tenants: number; bills: number; payments: number; last_activity: string | null } | null
  support_request?: { reason: string; created_at: string } | null; support_access: { active: boolean; expires_at?: string }; can: { bill: boolean; workspace: boolean }
}
function OrgBilling({ id }: { id: string }) {
  const qc = useQueryClient(), toast = useToast()
  const q = useQuery({ queryKey: ['a-org-ov', id], queryFn: () => api<Overview>(`/admin/orgs/${id}/overview`) })
  const plans = useQuery({ queryKey: ['a-plans'], queryFn: () => api<{ items: { id: string; name: string }[] }>('/admin/plans') })
  const [f, setF] = useState({ plan: 'starter', period: 'monthly', units: '', price: '', why: '' })
  const [done, setDone] = useState<{ text: string } | null>(null)
  const bill = useMutation({
    mutationFn: () => api<{ whatsapp_text: string }>(`/admin/orgs/${id}/invoice`, { body: { plan: f.plan, period: f.period, ...(f.units ? { units: Number(f.units) } : {}), ...(f.price ? { override: { amount: Number(f.price), reason: f.why } } : {}) } }),
    onSuccess: (r) => { qc.invalidateQueries({ queryKey: ['a-org-ov', id] }); setDone({ text: r.whatsapp_text }); toast('Invoice created and emailed') },
  })
  if (!q.data) return <Spinner />
  const d = q.data, units = d.properties.reduce((n, p) => n + p.units, 0)
  return (
    <>
      <p className="small">Plan <b>{d.billing.plan_id ?? 'none'}</b>{d.billing.period_end ? ` · paid until ${d.billing.period_end.slice(0, 10)}` : ''}{d.billing.credit_balance ? ` · credit ${money(d.billing.credit_balance)}` : ''} · <b>{units}</b> units in {d.properties.length} propert{d.properties.length === 1 ? 'y' : 'ies'}</p>
      {d.totals && <p className="muted small">{d.totals.tenants} tenants · {d.totals.bills} bills · {d.totals.payments} payments recorded{d.totals.last_activity ? ` · last payment ${d.totals.last_activity.slice(0, 10)}` : ''}. Tenant details are not shown here.</p>}
      <h4>Properties</h4>
      <table className="table"><thead><tr><th>Property</th><th>Units</th><th>Occupied</th></tr></thead><tbody>{d.properties.map((p) => <tr key={p.id}><td>{p.name}<div className="muted small">{p.location}</div></td><td>{p.units}</td><td>{p.occupied}</td></tr>)}</tbody></table>
      <h4>Invoices</h4>
      {d.invoices.length ? <table className="table"><thead><tr><th>No.</th><th>Plan</th><th>Amount</th><th>Paid</th><th>Status</th><th>Due</th></tr></thead><tbody>{d.invoices.map((i) => <tr key={i.id}><td>{i.number}</td><td>{i.plan_id} · {i.units}u · {i.period}</td><td>{money(i.amount_due)}</td><td>{money(i.paid_amount)}</td><td>{i.status.replace('_', ' ')}</td><td>{i.due_date.slice(0, 10)}</td></tr>)}</tbody></table> : <p className="muted small">No invoices yet.</p>}
      {d.can.bill ? (
        <>
          <h4>Bill this landlord</h4>
          <div className="row" style={{ flexWrap: 'wrap' }}>
            <Field label="Plan"><select value={f.plan} onChange={(e) => setF({ ...f, plan: e.target.value })}>{(plans.data?.items ?? []).map((p) => <option key={p.id} value={p.id}>{p.name}</option>)}</select></Field>
            <Field label="Billing"><select value={f.period} onChange={(e) => setF({ ...f, period: e.target.value })}><option value="monthly">Monthly</option><option value="yearly">Yearly</option></select></Field>
            <Field label="Units" hint={`Default ${units}`}><input style={{ width: 80 }} inputMode="numeric" value={f.units} onChange={(e) => setF({ ...f, units: e.target.value.replace(/\D/g, '') })} /></Field>
            <Field label="Agreed price (optional)"><input style={{ width: 110 }} inputMode="numeric" value={f.price} onChange={(e) => setF({ ...f, price: e.target.value.replace(/\D/g, '') })} /></Field>
            {f.price && <Field label="Reason"><input value={f.why} onChange={(e) => setF({ ...f, why: e.target.value })} /></Field>}
          </div>
          <button className="btn primary" disabled={bill.isPending || (!!f.price && f.why.trim().length < 5)} onClick={() => bill.mutate()}>Create invoice and email payment details</button>
          <ErrorBox error={bill.error} />
          {done && <p className="small"><a className="btn sm" href={waLink(q.data.org.owner_phone, done.text)} target="_blank" rel="noreferrer">Send by WhatsApp</a></p>}
        </>
      ) : <p className="muted small">Your role can look but not bill. Finance and super admin can create invoices.</p>}
    </>
  )
}

function OrgLogs({ id }: { id: string }) {
  const q = useQuery({ queryKey: ['a-org-logs', id], queryFn: () => api<{ audit: { id: number; at: string; actor_role: string | null; action: string; detail: string | null }[]; messages: { created_at: string; channel: string; recipient_masked: string; template: string; status: string }[]; mpesa: { created_at: string; amount: number; status: string; result_desc: string | null; initiated_by: string }[]; review: { created_at: string; reason: string; amount: number | null; resolved_at: string | null }[]; application: { ref: string | null; status: string; submitted_at: string | null; info_requested: string | null; applicant_reply: string | null } | null; submissions: { submitted_at: string; mpesa_code: string; amount_claimed: number; status: string; reject_reason: string | null; number: string }[] }>(`/admin/orgs/${id}/logs`) })
  if (!q.data) return <Spinner />
  const d = q.data
  return (
    <>
      {d.application && <><h4>Application</h4><p className="small">{d.application.ref ?? 'draft'} · {d.application.status}{d.application.info_requested ? ` · asked: ${d.application.info_requested}` : ''}{d.application.applicant_reply ? ` · replied: ${d.application.applicant_reply}` : ''}</p></>}
      <h4>Payment submissions</h4>
      {d.submissions.length ? <ul className="plain small">{d.submissions.map((s, i) => <li key={i}>{when(s.submitted_at)} · {s.number} · {s.mpesa_code} · {money(s.amount_claimed)} · <b>{s.status}</b>{s.reject_reason ? ` (${s.reject_reason})` : ''}</li>)}</ul> : <p className="muted small">None.</p>}
      <h4>Tenant M-Pesa prompts</h4>
      {d.mpesa.length ? <ul className="plain small">{d.mpesa.map((m, i) => <li key={i}>{when(m.created_at)} · {money(m.amount)} · {m.status}{m.result_desc ? ` · ${m.result_desc}` : ''} · by {m.initiated_by}</li>)}</ul> : <p className="muted small">None.</p>}
      {d.review.length > 0 && <><h4>Payments needing review</h4><ul className="plain small">{d.review.map((r, i) => <li key={i}>{when(r.created_at)} · {r.reason}{r.amount ? ` (${money(r.amount)})` : ''} · {r.resolved_at ? 'resolved' : 'open'}</li>)}</ul></>}
      <h4>Messages queued to the owner</h4>
      {d.messages.length ? <ul className="plain small">{d.messages.map((m, i) => <li key={i}>{when(m.created_at)} · {m.channel} to {m.recipient_masked} · {m.template} · <b>{m.status.replace('_', ' ')}</b></li>)}</ul> : <p className="muted small">None.</p>}
      <h4>Account history</h4>
      <ul className="plain small">{d.audit.map((a) => <li key={a.id}>{when(a.at)} · {a.actor_role ?? 'system'} · <b>{a.action}</b>{a.detail ? <span className="muted"> {a.detail.slice(0, 140)}</span> : null}</li>)}</ul>
    </>
  )
}

function OrgSupport({ id, name }: { id: string; name: string }) {
  const qc = useQueryClient(), toast = useToast()
  const q = useQuery({ queryKey: ['a-org-ov', id], queryFn: () => api<Overview>(`/admin/orgs/${id}/overview`), refetchInterval: (query) => (query.state.data && !query.state.data.support_access.active ? 8000 : false) })
  const REASONS = ['Help setting up your property and units', 'Help adding tenants', 'Fix a billing or payment problem', 'Check an issue you reported']
  const [pick, setPick] = useState(REASONS[0]), [more, setMore] = useState('')
  const reason = pick === 'other' ? more : more.trim() ? `${pick}: ${more.trim()}` : pick
  const ask = useMutation({ mutationFn: () => api(`/admin/orgs/${id}/request-access`, { body: { reason } }), onSuccess: () => { setMore(''); toast('Request sent. They will see it at the top of their app.'); qc.invalidateQueries({ queryKey: ['a-org-logs', id] }); qc.invalidateQueries({ queryKey: ['a-org-ov', id] }) } })
  const open = useMutation({
    mutationFn: () => api<{ token: string }>(`/admin/orgs/${id}/support-session`, { body: {} }),
    onSuccess: (r) => { window.open(`${BASE}#support=${r.token}`, '_blank', 'noopener'); toast('Opened in a new tab') },
  })
  if (!q.data) return <Spinner />
  const g = q.data.support_access
  return (
    <>
      <p className="small">To help {name} design their building, add tenants or fix a problem, you open their workspace as them. You send a request and they see it at the top of their app. Once they allow it, the button below turns on. It lasts as long as they choose (up to 3 days), they can switch it off at any time, and every change you make is logged with your name.</p>
      {g.active
        ? <p>✅ Access is <b>on</b> until {when(g.expires_at!)}.</p>
        : <p>🔒 Access is <b>off</b>. You cannot see their tenants or properties in detail.</p>}
      {q.data.can.workspace ? (
        <>
          <button className="btn primary" disabled={!g.active || open.isPending} onClick={() => open.mutate()}>Open their workspace</button>
          {!g.active && (
            <>
              {q.data.support_request
                ? <p className="card tight small">⏳ Waiting for the landlord to approve: “{q.data.support_request.reason}” (asked {when(q.data.support_request.created_at)}). This page updates by itself.</p>
                : null}
              <Field label={q.data.support_request ? 'Send a new request' : 'Why do you need access?'} hint="They see this at the top of their app and decide whether to allow it.">
                <select value={pick} onChange={(e) => setPick(e.target.value)}>{REASONS.map((r) => <option key={r} value={r}>{r}</option>)}<option value="other">Something else (write it below)</option></select>
              </Field>
              <Field label={pick === 'other' ? 'Your reason' : 'Add a detail (optional)'}><input value={more} onChange={(e) => setMore(e.target.value)} placeholder="e.g. floor 2 numbering" /></Field>
              <button className="btn primary" disabled={reason.trim().length < 5 || ask.isPending} onClick={() => ask.mutate()}>{ask.isPending ? 'Sending…' : 'Request access'}</button>
            </>
          )}
        </>
      ) : <p className="muted small">Only support and super admin can open a workspace.</p>}
      <ErrorBox error={open.error ?? ask.error} />
    </>
  )
}
