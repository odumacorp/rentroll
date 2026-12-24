import { useEffect, useState } from 'react'
import { useQuery, useQueryClient } from '@tanstack/react-query'
import { api, getToken, setToken } from '../api'
import { BASE, LOGO } from '../route'
import { AdminPage } from './Admin'
import { ErrorBox } from './ui'
import { LIVE } from '../live'
import { LiveAdminLogin, LiveAdminPage, type AdminMe } from './LiveAdmin'

const DEMO = import.meta.env.MODE === 'demo'
const PREVIEW_EMAIL = 'admin@rentroll.test'

function AdminLogin({ onDone }: { onDone: () => void }) {
  const [email, setEmail] = useState('')
  const [password, setPassword] = useState('')
  const [setup, setSetup] = useState(false)
  const [err, setErr] = useState<Error | null>(null)
  const [busy, setBusy] = useState(false)
  const submit = async (e: React.FormEvent) => {
    e.preventDefault(); setBusy(true); setErr(null)
    try {
      const r = setup
        ? await api<{ token: string }>('/auth/register', { body: { name: 'Site admin', email: PREVIEW_EMAIL, password } })
        : await api<{ token: string }>('/auth/login', { body: { email, password } })
      setToken(r.token); onDone()
    } catch (x) { setErr(x as Error) } finally { setBusy(false) }
  }
  return (
    <div className="login admin-login">
      <form className="login-card" onSubmit={submit}>
        <a className="logo-btn" href={BASE} aria-label="Back to the website"><img className="oduma-big" src={LOGO} alt="Oduma Corp" width="72" height="72" /></a>
        <h1>Admin sign in</h1>
        <p className="muted">{setup ? 'Preview setup: choose an admin password for this browser' : 'RentRoll console · Oduma Corp'}</p>
        {!setup && <label className="field"><span>Admin email</span><input type="email" autoComplete="username" value={email} onChange={(e) => setEmail(e.target.value)} required autoFocus /></label>}
        <label className="field"><span>{setup ? 'New password (8+ characters)' : 'Password'}</span><input type="password" autoComplete={setup ? 'new-password' : 'current-password'} minLength={setup ? 8 : 1} value={password} onChange={(e) => setPassword(e.target.value)} required autoFocus={setup} /></label>
        <ErrorBox error={err} />
        <button className="btn primary block" disabled={busy}>{busy ? 'Please wait…' : setup ? 'Create admin' : 'Sign in'}</button>
        {DEMO && <p className="demo-hint">{setup ? <>Already created it? <button type="button" className="link" onClick={() => { setErr(null); setSetup(false) }}>Sign in</button></> : <>First time in this preview? <button type="button" className="link" onClick={() => { setErr(null); setSetup(true) }}>Create the admin account</button></>}</p>}
        <p className="demo-hint"><a href={BASE}>← Back to RentRoll</a></p>
      </form>
    </div>
  )
}

export function AdminApp() {
  const qc = useQueryClient()
  const [authed, setAuthed] = useState(!!getToken())
  useEffect(() => { document.title = 'RentRoll Admin'; const h = () => { qc.clear(); setAuthed(false) }; window.addEventListener('rentroll:logout', h); return () => window.removeEventListener('rentroll:logout', h) }, [qc])
  const me = useQuery({ queryKey: ['me'], queryFn: () => (LIVE ? api<AdminMe>('/admin/me').then((m) => ({ ...m, is_admin: true })) : api<{ email: string; is_admin: boolean }>('/auth/me')), enabled: authed, retry: false })
  const signOut = () => { if (LIVE) api('/admin/logout', { method: 'POST', body: {} }).catch(() => {}); setToken(null); qc.clear(); setAuthed(false) }
  if (!authed) return LIVE ? <LiveAdminLogin onDone={() => setAuthed(true)} /> : <AdminLogin onDone={() => setAuthed(true)} />
  if (me.isLoading) return <div className="spinner">Loading…</div>
  if (me.error || !me.data?.is_admin) {
    return (
      <div className="login admin-login"><div className="login-card">
        <div className="logo big">⛔</div><h1>Not an admin account</h1>
        <p className="muted">{me.data?.email ? `${me.data.email} does not have admin access.` : 'Your session could not be verified.'}</p>
        <button className="btn primary block" onClick={signOut}>Sign in with another account</button>
      </div></div>
    )
  }
  return (
    <div className="app">
      <header className="topbar">
        <a className="brand brand-link" href={BASE} aria-label="View the website"><img className="oduma-mark" src={LOGO} alt="Oduma Corp" width="34" height="34" /><b>RentRoll Admin</b></a>
        <div className="row"><span className="muted small admin-email">{me.data.email}</span><a className="btn sm ghost light" href={BASE}>View site ↗</a><button className="btn sm ghost light" onClick={signOut}>Sign out</button></div>
      </header>
      <main className="main">{LIVE ? <LiveAdminPage me={me.data as unknown as AdminMe} /> : <AdminPage />}</main>
    </div>
  )
}
