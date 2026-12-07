import { useState } from 'react'
import { api, setToken } from '../api'
import { ErrorBox } from './ui'

export function Login({ onDone }: { onDone: () => void }) {
  const [email, setEmail] = useState('')
  const [password, setPassword] = useState('')
  const [err, setErr] = useState<Error | null>(null)
  const [busy, setBusy] = useState(false)
  const submit = async (e: React.FormEvent) => {
    e.preventDefault(); setBusy(true); setErr(null)
    try { const r = await api<{ token: string }>('/auth/login', { body: { email, password } }); setToken(r.token); onDone() }
    catch (x) { setErr(x as Error) } finally { setBusy(false) }
  }
  return (
    <div className="login">
      <form className="login-card" onSubmit={submit}>
        <div className="logo big">▦</div>
        <h1>RentRoll</h1>
        <p className="muted">Sign in to manage your building</p>
        <label className="field"><span>Email</span><input type="email" autoComplete="username" value={email} onChange={(e) => setEmail(e.target.value)} required autoFocus /></label>
        <label className="field"><span>Password</span><input type="password" autoComplete="current-password" value={password} onChange={(e) => setPassword(e.target.value)} required /></label>
        <ErrorBox error={err} />
        <button className="btn primary block" disabled={busy}>{busy ? 'Signing in…' : 'Sign in'}</button>
        <p className="demo-hint">Demo account: <code>demo@rentroll.test</code> / <code>demo1234</code></p>
        {import.meta.env.MODE === 'demo' && <p className="demo-hint">Online preview: runs entirely in your browser with made-up data. Changes reset when you reload; SMS, email and M-Pesa are simulated.</p>}
        <p className="demo-hint brandline">RentRoll by Oduma Corp</p>
      </form>
    </div>
  )
}
