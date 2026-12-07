import { useEffect, useState } from 'react'
import { api, setToken } from '../api'
import { ErrorBox } from './ui'
import { action, pageview } from '../track'
import { LOGO, adminUrl } from '../route'

type View = 'landing' | 'login' | 'signup'

/** Isometric building drawn in SVG so the page needs no image files. */
function Hero3D() {
  const cols = ['#22c55e', '#22c55e', '#facc15', '#ef4444', '#22c55e', '#9ca3af', '#facc15', '#22c55e', '#ef4444', '#22c55e', '#22c55e', '#facc15']
  return (
    <svg className="hero-art" viewBox="0 0 520 420" role="img" aria-label="Colour-coded 3D apartment building">
      <defs>
        <linearGradient id="gside" x1="0" y1="0" x2="1" y2="1"><stop offset="0" stopColor="#f8fafc" /><stop offset="1" stopColor="#cbd5e1" /></linearGradient>
        <linearGradient id="gtop" x1="0" y1="0" x2="1" y2="1"><stop offset="0" stopColor="#fb923c" /><stop offset="1" stopColor="#c2410c" /></linearGradient>
        <filter id="sh"><feDropShadow dx="0" dy="18" stdDeviation="14" floodOpacity=".35" /></filter>
      </defs>
      <ellipse cx="260" cy="385" rx="220" ry="26" fill="#000" opacity=".25" />
      <g filter="url(#sh)">
        <polygon points="60,150 260,210 260,380 60,320" fill="url(#gside)" />
        <polygon points="260,210 460,150 460,320 260,380" fill="#94a3b8" />
        <polygon points="60,150 260,90 460,150 260,210" fill="url(#gtop)" />
      </g>
      {/* left facade windows */}
      {[0, 1, 2].map((r) => [0, 1].map((c) => {
        const x = 82 + c * 86, y = 190 + c * 26 + r * 52
        return <g key={`l${r}${c}`}><polygon points={`${x},${y} ${x + 64},${y + 20} ${x + 64},${y + 54} ${x},${y + 34}`} fill={cols[r * 4 + c]} /><polygon points={`${x},${y} ${x + 64},${y + 20} ${x + 64},${y + 54} ${x},${y + 34}`} fill="#fff" opacity=".12" /></g>
      }))}
      {/* right facade windows */}
      {[0, 1, 2].map((r) => [0, 1].map((c) => {
        const x = 284 + c * 86, y = 224 - c * 26 + r * 52
        return <g key={`r${r}${c}`}><polygon points={`${x},${y} ${x + 64},${y - 20} ${x + 64},${y + 14} ${x},${y + 34}`} fill={cols[r * 4 + c + 2]} /><polygon points={`${x},${y} ${x + 64},${y - 20} ${x + 64},${y + 14} ${x},${y + 34}`} fill="#000" opacity=".1" /></g>
      }))}
      <g className="tag t1"><rect x="20" y="60" rx="14" width="140" height="36" fill="#fff" /><circle cx="40" cy="78" r="7" fill="#22c55e" /><text x="56" y="83" fontSize="14" fontWeight="700" fill="#0f172a">A2 · Paid</text></g>
      <g className="tag t2"><rect x="360" y="40" rx="14" width="150" height="36" fill="#fff" /><circle cx="380" cy="58" r="7" fill="#ef4444" /><text x="396" y="63" fontSize="14" fontWeight="700" fill="#0f172a">B3 · Overdue</text></g>
      <g className="tag t3"><rect x="390" y="300" rx="14" width="120" height="36" fill="#fff" /><circle cx="410" cy="318" r="7" fill="#9ca3af" /><text x="426" y="323" fontSize="14" fontWeight="700" fill="#0f172a">G4 · Vacant</text></g>
    </svg>
  )
}

const FEATURES: [string, string, string][] = [
  ['🏢', 'See your whole building', 'A colour-coded 3D model: green paid, yellow billed, red overdue, grey vacant. Tap any unit for tenant, bills and photos.'],
  ['📐', 'Design your plot', 'Courtyard, L-shape or your own blueprint. Rotate to see every side and add apartments or shops as you grow.'],
  ['🧾', 'Bill in minutes', 'Enter meter readings once, generate the whole month, send PDF bills and reminders by SMS or email.'],
  ['💸', 'KES and M-Pesa ready', 'Record payments by M-Pesa code, cash or bank. Overpayments carry forward automatically.'],
  ['🗺️', 'Many properties, one login', 'Different towns, different rates and payment details, all under one account.'],
  ['👥', 'Organise your tenants', 'Group, search, sort, multi-select and bulk-edit leases and rent in a few clicks.'],
]

export function Landing({ onDone }: { onDone: () => void }) {
  const [view, setView] = useState<View>('landing')
  const [f, setF] = useState({ name: '', email: '', password: '', property: '', location: '' })
  const [err, setErr] = useState<Error | null>(null)
  const [busy, setBusy] = useState(false)
  const go = async (path: string, body: object) => {
    setBusy(true); setErr(null)
    try {
      const r = await api<{ token: string }>(path, { body }); setToken(r.token)
      const demoLogin = (body as any).email === 'demo@rentroll.test'
      action(demoLogin ? 'demo_start' : path.endsWith('register') ? 'signup_success' : 'login_success')
      onDone()
    }
    catch (x) { setErr(x as Error) } finally { setBusy(false) }
  }
  useEffect(() => { pageview(view) }, [view])
  const open = (v: View) => { setErr(null); if (v !== 'landing') action(v === 'signup' ? 'signup_open' : 'login_open'); setView(v) }
  const demo = () => go('/auth/login', { email: 'demo@rentroll.test', password: 'demo1234' })
  const set = (k: keyof typeof f) => (e: React.ChangeEvent<HTMLInputElement>) => setF({ ...f, [k]: e.target.value })

  const form = view !== 'landing' && (
    <div className="auth-overlay" onMouseDown={(e) => e.target === e.currentTarget && setView('landing')}>
      <form className="login-card" onSubmit={(e) => { e.preventDefault(); view === 'login' ? go('/auth/login', { email: f.email, password: f.password }) : go('/auth/register', f) }}>
        <button type="button" className="auth-x" aria-label="Close" onClick={() => setView('landing')}>×</button>
        <img className="oduma-big" src={LOGO} alt="Oduma Corp" width="72" height="72" />
        <h1>{view === 'login' ? 'Welcome back' : 'Create your account'}</h1>
        <p className="muted">{view === 'login' ? 'Sign in to manage your buildings' : 'Free to try. Add your first property in a minute.'}</p>
        {view === 'signup' && <label className="field"><span>Your name</span><input value={f.name} onChange={set('name')} autoComplete="name" required autoFocus /></label>}
        <label className="field"><span>Email</span><input type="email" value={f.email} onChange={set('email')} autoComplete="username" required autoFocus={view === 'login'} /></label>
        <label className="field"><span>Password{view === 'signup' && ' (8+ characters)'}</span><input type="password" value={f.password} onChange={set('password')} autoComplete={view === 'login' ? 'current-password' : 'new-password'} minLength={view === 'signup' ? 8 : 1} required /></label>
        {view === 'signup' && (
          <div className="grid2">
            <label className="field"><span>Property name</span><input value={f.property} onChange={set('property')} placeholder="Optional" /></label>
            <label className="field"><span>Town / area</span><input value={f.location} onChange={set('location')} placeholder="e.g. Nyali" /></label>
          </div>
        )}
        <ErrorBox error={err} />
        <button className="btn primary block" disabled={busy}>{busy ? 'Please wait…' : view === 'login' ? 'Sign in' : 'Create account'}</button>
        <button type="button" className="btn block ghost" disabled={busy} onClick={demo}>Or explore the demo account</button>
        <p className="demo-hint">{view === 'login' ? <>New here? <button type="button" className="link" onClick={() => { setErr(null); setView('signup') }}>Create an account</button></> : <>Already have an account? <button type="button" className="link" onClick={() => { setErr(null); setView('login') }}>Sign in</button></>}</p>
        {import.meta.env.MODE === 'demo' && <p className="demo-hint">Online preview: everything runs in your browser. Accounts and changes are kept only until you reload.</p>}
      </form>
    </div>
  )

  return (
    <div className="landing">
      <header className="l-nav">
        <div className="brand"><img className="oduma-mark" src={LOGO} alt="Oduma Corp" width="38" height="38" /><b>RentRoll</b><small>by Oduma Corp</small></div>
        <nav><a href="#features">Features</a><a href="#how">How it works</a><button className="btn ghost light" onClick={() => open('login')}>Sign in</button><button className="btn primary" onClick={() => open('signup')}>Sign up</button></nav>
      </header>

      <section className="l-hero">
        <div className="l-copy">
          <span className="badge">Built for landlords in Kenya</span>
          <h1>Know who has paid, <span>at a glance.</span></h1>
          <p>RentRoll turns your building into a live 3D map. Bill tenants, send reminders and track every shilling, from one screen, for as many properties as you own.</p>
          <div className="cta">
            <button className="btn primary lg" onClick={() => open('signup')}>Create free account</button>
            <button className="btn lg ghost light" disabled={busy} onClick={demo}>{busy ? 'Opening…' : '▶ Try the live demo'}</button>
          </div>
          <ErrorBox error={view === 'landing' ? err : null} />
          <ul className="legend"><li><i style={{ background: '#22c55e' }} />Paid</li><li><i style={{ background: '#facc15' }} />Billed</li><li><i style={{ background: '#ef4444' }} />Overdue</li><li><i style={{ background: '#9ca3af' }} />Vacant</li></ul>
        </div>
        <Hero3D />
      </section>

      <section id="features" className="l-section">
        <h2>Everything a rental building needs</h2>
        <div className="l-grid">{FEATURES.map(([i, t, d]) => <div key={t} className="l-card"><span>{i}</span><h3>{t}</h3><p>{d}</p></div>)}</div>
      </section>

      <section id="how" className="l-section alt">
        <h2>Up and running in three steps</h2>
        <ol className="steps">
          <li><b>1</b><h3>Add your property</h3><p>Pick a layout or upload a blueprint, then add units and shops.</p></li>
          <li><b>2</b><h3>Add tenants and rates</h3><p>Set rent, water and electricity once per unit.</p></li>
          <li><b>3</b><h3>Bill, remind, relax</h3><p>Generate the month, send notices, record payments.</p></li>
        </ol>
        <div className="cta center"><button className="btn primary lg" onClick={() => open('signup')}>Get started</button><button className="btn lg" disabled={busy} onClick={demo}>Explore the demo</button></div>
      </section>

      <footer className="l-foot"><span className="foot-brand"><img src={LOGO} alt="" width="22" height="22" /> © {new Date().getFullYear()} Oduma Corp · RentRoll</span><span>Demo data is made up. SMS, email and M-Pesa are simulated in the online preview.<> <a href={adminUrl}>Admin</a></></span></footer>
      {form}
    </div>
  )
}
