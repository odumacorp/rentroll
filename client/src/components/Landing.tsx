import { useCallback, useEffect, useState } from 'react'
import { Combo } from './Combo'
import { COUNTIES } from '../kenya'
import { Turnstile, TURNSTILE_SITE_KEY } from './Turnstile'
import { Capacitor } from '@capacitor/core'
import { adoptAdminSession, api, setToken } from '../api'
import { ErrorBox } from './ui'
import { action, pageview } from '../track'
import { BASE, LOGO, adminUrl, hasAdminSession } from '../route'
import { DEMO_SITE, LIVE, LIVE_APP, ON_DEMO_SITE } from '../live'
import { PricingTable } from './Pricing'
import { Icon } from './Icon'
import { AltMethods, CodePanel, passkeySignIn } from './SignInMethods'

type View = 'landing' | 'login' | 'signup'

export const APK_URL = 'https://github.com/odumacorp/rentroll/releases/latest/download/RentRoll.apk'
const IN_APP = Capacitor.isNativePlatform() || /RentRollApp/.test(navigator.userAgent) // native shell or the Expo app

function GetTheApp() {
  const [ios, setIos] = useState(false)
  const [prompt, setPrompt] = useState<any>(null)
  const [installed, setInstalled] = useState(false)
  useEffect(() => {
    const on = (e: Event) => { e.preventDefault(); setPrompt(e) }
    window.addEventListener('beforeinstallprompt', on); window.addEventListener('appinstalled', () => setInstalled(true))
    return () => window.removeEventListener('beforeinstallprompt', on)
  }, [])
  return (
    <section id="get-app" className="l-section">
      <h2>Take RentRoll with you</h2>
      <p className="l-sub">Check who has paid, send reminders and record payments from your phone.</p>
      <div className="store-row">
        <a className="store-btn" href={APK_URL} onClick={() => action('download_android')} data-track="Download Android app"><span className="store-ico">🤖</span><span><small>Download for</small><b>Android</b><em>APK · free</em></span></a>
        <button className="store-btn" onClick={() => { action('download_ios_open'); setIos(true) }} data-track="Get iPhone app"><span className="store-ico"></span><span><small>Get it on</small><b>iPhone &amp; iPad</b><em>Add to Home Screen</em></span></button>
        {prompt && !installed && <button className="store-btn" onClick={async () => { prompt.prompt(); await prompt.userChoice; setPrompt(null) }} data-track="Install web app"><span className="store-ico">⬇️</span><span><small>Any phone or PC</small><b>Install web app</b><em>works offline</em></span></button>}
      </div>
      <p className="l-fine">Play Store and App Store listings are coming. Android: after downloading, open the file and allow installs from your browser when asked.</p>
      {ios && (
        <div className="auth-overlay" onMouseDown={(e) => e.target === e.currentTarget && setIos(false)}>
          <div className="login-card">
            <button type="button" className="auth-x" aria-label="Close" onClick={() => setIos(false)}>×</button>
            <img className="oduma-big" src={LOGO} alt="" width="72" height="72" />
            <h1>Install on iPhone or iPad</h1>
            <ol className="ios-steps">
              <li>Open <b>{location.host}{location.pathname}</b> in <b>Safari</b>.</li>
              <li>Tap the <b>Share</b> button <span aria-hidden>⬆️</span> at the bottom.</li>
              <li>Choose <b>Add to Home Screen</b>, then <b>Add</b>.</li>
              <li>Open <b>RentRoll</b> from your home screen. It runs full screen like a normal app.</li>
            </ol>
            <p className="muted small">An App Store version is on the way.</p>
          </div>
        </div>
      )}
    </section>
  )
}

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
  const [menu, setMenu] = useState(false)
  const [feat, setFeat] = useState(0) // phones: one feature open at a time
  const [here, setHere] = useState('top')
  const [f, setF] = useState({ name: '', email: '', password: '', property: '', location: '', business: '', phone: '', county: '', units: '' })
  const [terms, setTerms] = useState(false)
  const [human, setHuman] = useState('')
  const setHumanToken = useCallback((t: string) => setHuman(t), [])
  const [err, setErr] = useState<Error | null>(null)
  const [busy, setBusy] = useState(false)
  const [codeChannel, setCodeChannel] = useState<null | 'email' | 'sms'>(null)
  const finish = (token: string) => { setToken(token); action('login_success'); onDone() }
  const go = async (path: string, body: object) => {
    setBusy(true); setErr(null)
    try {
      const r = await api<{ token: string; is_admin?: boolean }>(path, { body })
      if (r.is_admin) return adoptAdminSession(r.token) // admins only use the admin console
      setToken(r.token)
      const demoLogin = (body as any).email === 'demo@rentroll.test'
      action(demoLogin ? 'demo_start' : path.endsWith('register') ? 'signup_success' : 'login_success')
      onDone()
    }
    catch (x) { setErr(x as Error) } finally { setBusy(false) }
  }
  useEffect(() => { pageview(view) }, [view])
  useEffect(() => {
    const ids = ['features', 'how', 'pricing', 'get-app']
    const io = new IntersectionObserver((es) => { for (const e of es) if (e.isIntersecting) setHere(e.target.id) }, { rootMargin: '-45% 0px -50% 0px' })
    ids.forEach((id) => { const el = document.getElementById(id); if (el) io.observe(el) })
    const top = () => { if (window.scrollY < 200) setHere('top') }
    window.addEventListener('scroll', top, { passive: true })
    return () => { io.disconnect(); window.removeEventListener('scroll', top) }
  }, [])
  // On the public demo, signing up happens in the real app, not in the sample-data sandbox.
  useEffect(() => { if (ON_DEMO_SITE && view === 'signup') location.assign(LIVE_APP) }, [view])
  const jump = (id: string) => { setMenu(false); if (id === 'top') window.scrollTo({ top: 0, behavior: 'smooth' }); else document.getElementById(id)?.scrollIntoView({ behavior: 'smooth' }) }
  const open = (v: View) => { setErr(null); if (v !== 'landing') action(v === 'signup' ? 'signup_open' : 'login_open'); setView(v) }
  const demo = () => (LIVE ? location.assign(DEMO_SITE) : go('/auth/login', { email: 'demo@rentroll.test', password: 'demo1234' }))
  const set = (k: keyof typeof f) => (e: React.ChangeEvent<HTMLInputElement>) => setF({ ...f, [k]: e.target.value })

  const form = view !== 'landing' && (
    <div className="auth-overlay" onMouseDown={(e) => e.target === e.currentTarget && (setErr(null), setView('landing'))}>
      {codeChannel ? <CodePanel identifier={f.email} channel={codeChannel} onBack={() => setCodeChannel(null)} onToken={finish} /> : <form className="login-card" onSubmit={(e) => { e.preventDefault(); view === 'login' ? go('/auth/login', { identifier: f.email, password: f.password }) : go('/auth/register', LIVE ? { name: f.name, business: f.business, phone: f.phone, email: f.email, password: f.password, county: f.county || undefined, units: f.units ? Number(f.units) : undefined, accept_terms: terms, turnstile: human || undefined } : f) }}>
        <button type="button" className="auth-x" aria-label="Close" onClick={() => (setErr(null), setView('landing'))}>×</button>
        <button type="button" className="logo-btn" aria-label="Back to home" onClick={() => (setErr(null), setView('landing'))}><img className="oduma-big" src={LOGO} alt="Oduma Corp" width="72" height="72" /></button>
        <h1>{view === 'login' ? 'Welcome back' : 'Create your account'}</h1>
        <p className="muted">{view === 'login' ? 'Sign in to manage your buildings' : 'Free to try. Add your first property in a minute.'}</p>
        {view === 'signup' && <label className="field"><span>Your name</span><input value={f.name} onChange={set('name')} autoComplete="name" required autoFocus /></label>}
        <label className="field"><span>{view === 'login' ? 'Email, phone or business name' : 'Email'}</span><input type={view === 'login' ? 'text' : 'email'} value={f.email} onChange={set('email')} autoComplete="username" placeholder={view === 'login' ? 'you@example.com, 0712 345 678 or your business' : undefined} required autoFocus={view === 'login'} /></label>
        <label className="field"><span>Password{view === 'signup' && (LIVE ? ' (10+ characters)' : ' (8+ characters)')}</span><input type="password" value={f.password} onChange={set('password')} autoComplete={view === 'login' ? 'current-password' : 'new-password'} minLength={view === 'signup' ? (LIVE ? 10 : 8) : 1} required /></label>
        {view === 'signup' && LIVE && (
          <>
            <label className="field"><span>Business or property name</span><input value={f.business} onChange={set('business')} required /></label>
            <div className="grid2">
              <label className="field"><span>Phone</span><input value={f.phone} onChange={set('phone')} inputMode="tel" placeholder="07XX XXX XXX" required /></label>
              <div className="field"><span>County</span><Combo value={f.county} onChange={(v) => setF({ ...f, county: v })} options={COUNTIES} placeholder="e.g. Nakuru" /></div>
            </div>
            <label className="field"><span>About how many units?</span><input value={f.units} onChange={set('units')} inputMode="numeric" placeholder="e.g. 24" /></label>
            <label className="check terms"><input type="checkbox" checked={terms} onChange={(e) => setTerms(e.target.checked)} required /><span>I accept the terms and privacy policy <small>(draft, pending legal review)</small></span></label>
            <Turnstile onToken={setHumanToken} />
          </>
        )}
        {view === 'signup' && !LIVE && (
          <div className="grid2">
            <label className="field"><span>Property name</span><input value={f.property} onChange={set('property')} placeholder="Optional" /></label>
            <label className="field"><span>Town / area</span><input value={f.location} onChange={set('location')} placeholder="e.g. Nyali" /></label>
          </div>
        )}
        <ErrorBox error={err} />
        <button className="btn primary block" disabled={busy || (view === 'signup' && LIVE && !!TURNSTILE_SITE_KEY && !human)}>{busy ? 'Please wait…' : view === 'login' ? 'Sign in' : 'Create account'}</button>
        {LIVE ? <a className="btn block ghost" href={DEMO_SITE}>Or explore the demo</a> : <button type="button" className="btn block ghost" disabled={busy} onClick={demo}>Or explore the demo account</button>}
        <p className="demo-hint">{view === 'login' ? <>New here? <button type="button" className="link" onClick={() => { setErr(null); setView('signup') }}>Create an account</button></> : <>Already have an account? <button type="button" className="link" onClick={() => { setErr(null); setView('login') }}>Sign in</button></>}</p>
        {LIVE && view === 'login' && <AltMethods identifier={f.email} busy={busy} onCode={(ch) => { setErr(null); setCodeChannel(ch) }} onPasskey={async () => { setBusy(true); setErr(null); await passkeySignIn(finish, setErr); setBusy(false) }} />}
        {import.meta.env.MODE === 'demo' && <p className="demo-hint">Online preview: everything runs in your browser. Accounts and changes are kept only until you reload.</p>}
      </form>}
    </div>
  )

  return (
    <div className="landing">
      <header className="l-nav">
        <a className="brand brand-link" href={BASE} aria-label="RentRoll home" onClick={(e) => { e.preventDefault(); (setErr(null), setView('landing')); window.scrollTo({ top: 0, behavior: 'smooth' }) }}><img className="oduma-mark" src={LOGO} alt="Oduma Corp" width="38" height="38" /><b>RentRoll</b><small>by Oduma Corp</small></a>
        <nav>{hasAdminSession() && <a className="btn primary" href={adminUrl}>← Back to admin dashboard</a>}<a href="#features">Features</a><a href="#how">How it works</a><a href="#pricing">Pricing</a><button className="btn ghost light" onClick={() => open('login')}>Sign in</button><button className="btn primary" onClick={() => open('signup')}>Sign up</button></nav>
        <button type="button" className="l-burger" aria-label="Open menu" aria-expanded={menu} onClick={() => setMenu(true)}><span /><span /><span /></button>
      </header>
      {menu && (
        <div className="l-menu" role="dialog" aria-label="Menu" onMouseDown={(e) => e.target === e.currentTarget && setMenu(false)}>
          <div className="l-menu-panel">
            <button type="button" className="auth-x" aria-label="Close menu" onClick={() => setMenu(false)}>×</button>
            {([['top', 'Home'], ['features', 'Features'], ['how', 'How it works'], ['pricing', 'Pricing'], ['get-app', 'Get the app']] as const).map(([id, l]) => <button type="button" key={id} className={here === id ? 'on' : ''} onClick={() => jump(id)}>{l}</button>)}
            <hr />
            <button type="button" onClick={() => { setMenu(false); demo() }}>{LIVE ? 'Try the demo' : 'Explore the demo'}</button>
            <button type="button" onClick={() => { setMenu(false); open('login') }}>Sign in</button>
            <button type="button" className="primary" onClick={() => { setMenu(false); open('signup') }}>{LIVE ? 'Apply for my app' : 'Create free account'}</button>
            {hasAdminSession() && <a href={adminUrl}>← Back to admin dashboard</a>}
          </div>
        </div>
      )}

      <section className="l-hero">
        <div className="l-copy">
          <span className="badge"><span className="pips" aria-hidden><i /><i /><i /><i /></span>Built for landlords in Kenya</span>
          <h1><span className="h-line">Know who has <em>paid</em>,</span><span className="glance">at a glance.</span></h1>
          <p>RentRoll turns your building into a live 3D map. Bill tenants, send reminders and track every shilling, from one screen, for as many properties as you own.</p>
          <div className="cta">
            <button className="btn primary lg" onClick={() => open('signup')}>Create free account</button>
            <button className="btn lg ghost light" disabled={busy} onClick={demo}>{busy ? 'Opening…' : '▶ Try the live demo'}</button>
          </div>
          {!IN_APP && <p className="hero-apps"><a href="#get-app">🤖 Android app</a><a href="#get-app"> iPhone app</a></p>}
          <ErrorBox error={view === 'landing' ? err : null} />
          <ul className="trust"><li>✓ Pay by M-Pesa</li><li>✓ Works on any phone</li><li>✓ Free up to 3 units</li></ul>
          <ul className="legend"><li><i style={{ background: '#22c55e' }} />Paid</li><li><i style={{ background: '#facc15' }} />Billed</li><li><i style={{ background: '#ef4444' }} />Overdue</li><li><i style={{ background: '#9ca3af' }} />Vacant</li></ul>
        </div>
        <Hero3D />
      </section>

      <section id="features" className="l-section">
        <span className="eyebrow">Features</span><h2>Everything a rental building needs</h2>
        <div className="l-grid">{FEATURES.map(([i, t, d], n) => {
          const open = feat === n
          return (
            <div key={t} className={'l-card' + (open ? ' open' : '')}>
              <button type="button" className="l-head" aria-expanded={open} aria-controls={`feat-${n}`} onClick={() => setFeat(open ? -1 : n)}>
                <span className="l-ico">{i}</span><h3>{t}</h3><i className="l-chev" aria-hidden />
              </button>
              <div className="l-more" id={`feat-${n}`}><div className="l-more-in"><p>{d}</p></div></div>
            </div>
          )
        })}</div>
      </section>

      <section id="how" className="l-section alt">
        <span className="eyebrow">How it works</span><h2>{LIVE ? 'Get your app in four steps' : 'Up and running in three steps'}</h2>
        {LIVE ? (
          <ol className="steps four">
            <li><b>1</b><h3>Apply</h3><p>Tell us about your properties and the units in each. It takes a few minutes.</p></li>
            <li><b>2</b><h3>Get approved</h3><p>We review your application and email you the decision and your price.</p></li>
            <li><b>3</b><h3>Pay by M-Pesa</h3><p>Pay the invoice and report the M-Pesa code. We confirm it and switch you on.</p></li>
            <li><b>4</b><h3>Install on your phone</h3><p>Add RentRoll to your home screen, then bill, remind and record payments.</p></li>
          </ol>
        ) : (
          <ol className="steps">
            <li><b>1</b><h3>Add your property</h3><p>Pick a layout or upload a blueprint, then add units and shops.</p></li>
            <li><b>2</b><h3>Add tenants and rates</h3><p>Set rent, water and electricity once per unit.</p></li>
            <li><b>3</b><h3>Bill, remind, relax</h3><p>Generate the month, send notices, record payments.</p></li>
          </ol>
        )}
        <div className="cta center"><button className="btn primary lg" onClick={() => open('signup')}>{LIVE ? 'Apply for my app' : 'Get started'}</button><button className="btn lg" disabled={busy} onClick={demo}>{LIVE ? 'Try the demo' : 'Explore the demo'}</button></div>
      </section>

      <section id="pricing" className="l-section">
        <span className="eyebrow">Pricing</span><h2>Simple pricing</h2>
        <p className="l-sub">Start free with up to 3 units. Pay by M-Pesa. No card needed.</p>
        <PricingTable onChoose={() => open('signup')} />
        <div className="cta center"><button className="btn primary lg" onClick={() => open('signup')}>{LIVE ? 'Apply for my app' : 'Get started'}</button></div>
      </section>

      {!IN_APP && <GetTheApp />}

      <footer className="l-foot"><span className="foot-brand"><img src={LOGO} alt="" width="22" height="22" /> © {new Date().getFullYear()} Oduma Corp · RentRoll</span><span className="foot-demo">Demo data is made up. SMS, email and M-Pesa are simulated in the online preview.</span></footer>
      <nav className="l-bottom" aria-label="Sections">
        {([['top', 'home', 'Home'], ['features', 'sparkles', 'Features'], ['pricing', 'card', 'Pricing'], ['get-app', 'phone', 'Get app']] as const).map(([id, ic, l]) => <button type="button" key={id} className={here === id ? 'on' : ''} onClick={() => jump(id)}><Icon name={ic} />{l}</button>)}
        <button type="button" onClick={() => open('login')}><Icon name="signin" />Sign in</button>
      </nav>
      {form}
    </div>
  )
}
