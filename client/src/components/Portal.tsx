import { useEffect, useState } from 'react'
import { API_URL } from '../api'
import { LOGO } from '../route'

/** Tenant payment page. Opened from a link the landlord shares: <site>#/pay/<business-address>. Separate from landlord sign-in. */
export const portalSlug = () => /^#\/pay\/([a-z0-9-]{2,80})\/?$/i.exec(location.hash)?.[1]?.toLowerCase() ?? null

const KEY = 'rentroll.portal.token'
async function papi<T = any>(path: string, body?: unknown, token?: string | null): Promise<T> {
  const r = await fetch(`${API_URL}/api/portal${path}`, { method: body === undefined ? 'GET' : 'POST', headers: { ...(body !== undefined ? { 'Content-Type': 'application/json' } : {}), ...(token ? { Authorization: `Bearer ${token}` } : {}) }, body: body === undefined ? undefined : JSON.stringify(body) })
  const j = await r.json().catch(() => ({}))
  if (!r.ok) throw Object.assign(new Error(j.error ?? 'Something went wrong'), { status: r.status })
  return j
}
const kes = (n: number) => `KSh ${Math.round(n).toLocaleString('en-KE')}`
interface Bill { id: number; unit: string; tenant: string; period: string; due_date: string; total: number; paid: number; balance: number; status: string }
interface Me { org: { name: string }; pay_enabled: boolean; bills: Bill[]; recent_prompts: { bill_id: number; status: string; amount: number; result_desc: string | null }[] }

export function PortalApp({ slug }: { slug: string }) {
  const [token, setToken] = useState<string | null>(() => sessionStorage.getItem(KEY))
  const [name, setName] = useState<string | null>(null)
  const [phone, setPhone] = useState(''), [code, setCode] = useState(''), [sent, setSent] = useState(false), [dev, setDev] = useState('')
  const [err, setErr] = useState(''), [info, setInfo] = useState(''), [busy, setBusy] = useState(false)
  const [me, setMe] = useState<Me | null>(null)
  useEffect(() => { papi<{ name: string }>(`/org/${slug}`).then((o) => setName(o.name)).catch(() => setName('')) }, [slug])
  const load = () => papi<Me>('/me', undefined, token).then(setMe).catch((e) => { if (e.status === 401) { sessionStorage.removeItem(KEY); setToken(null) } else setErr(e.message) })
  useEffect(() => { if (token) { load(); const t = setInterval(load, 8000); return () => clearInterval(t) } }, [token]) // eslint-disable-line react-hooks/exhaustive-deps
  const run = async (fn: () => Promise<void>) => { setBusy(true); setErr(''); try { await fn() } catch (e: any) { setErr(e.message) } finally { setBusy(false) } }

  const shell = (children: React.ReactNode) => (
    <div className="login"><div className="login-card" style={{ maxWidth: 480, textAlign: 'left' }}>
      <img className="oduma-big" src={LOGO} alt="" width="56" height="56" />
      <h1>{me?.org.name ?? name ?? 'Pay rent'}</h1>
      {children}
      {err && <p role="alert" style={{ color: '#b91c1c' }}>{err}</p>}
      {info && <p role="status" style={{ color: '#047857' }}>{info}</p>}
    </div></div>
  )
  if (name === '') return shell(<p>This payment page is not available. Check the link your landlord gave you.</p>)

  if (!token) {
    return shell(
      <>
        <p className="muted">Enter the phone number your landlord has for you. We will text you a code.</p>
        <label className="field"><span>Phone number</span><input inputMode="tel" autoComplete="tel" placeholder="0712 345 678" value={phone} onChange={(e) => setPhone(e.target.value)} /></label>
        {!sent
          ? <button className="btn primary block" disabled={busy || phone.replace(/\D/g, '').length < 9} onClick={() => run(async () => { const r = await papi('/code', { org: slug, phone }); setSent(true); setInfo(r.message); if (r.dev_code) setDev(r.dev_code) })}>Send me a code</button>
          : <>
              <label className="field"><span>6-digit code</span><input inputMode="numeric" maxLength={6} autoComplete="one-time-code" value={code} onChange={(e) => setCode(e.target.value.replace(/\D/g, ''))} /></label>
              {dev && <p className="muted small">Test mode only. Your code is {dev}. Real SMS is not connected yet.</p>}
              <button className="btn primary block" disabled={busy || code.length !== 6} onClick={() => run(async () => { const r = await papi('/login', { org: slug, phone, code }); sessionStorage.setItem(KEY, r.token); setToken(r.token); setInfo('') })}>See my bills</button>
              <button className="btn ghost block" onClick={() => { setSent(false); setCode(''); setInfo('') }}>Use a different number</button>
            </>}
      </>,
    )
  }
  if (!me) return shell(<p>Loading your bills…</p>)
  const open = me.bills.filter((b) => b.balance > 0)
  const pending = (id: number) => me.recent_prompts.find((p) => p.bill_id === id && p.status === 'pending')
  return shell(
    <>
      {!me.pay_enabled && <p className="muted">Your landlord has not turned on M-Pesa payments yet. You can still see what you owe.</p>}
      {open.length === 0 ? <p>🎉 You have nothing to pay right now.</p> : open.map((b) => (
        <div className="card tight" key={b.id}>
          <p><b>{b.unit}</b> · {b.period} · due {b.due_date} {b.status === 'overdue' && <span style={{ color: '#b91c1c' }}>(overdue)</span>}</p>
          <p>Balance <b>{kes(b.balance)}</b> <span className="muted small">of {kes(b.total)}</span></p>
          {pending(b.id)
            ? <p className="small">⏳ Waiting for you to enter your M-Pesa PIN on your phone…</p>
            : me.pay_enabled && <button className="btn primary" disabled={busy} onClick={() => run(async () => { const r = await papi('/pay', { bill_id: b.id }, token); setInfo(r.message); load() })}>Pay {kes(Math.ceil(b.balance))} with M-Pesa</button>}
        </div>
      ))}
      {me.bills.filter((b) => b.balance <= 0).length > 0 && <details><summary className="small">Paid bills</summary><ul className="plain small">{me.bills.filter((b) => b.balance <= 0).map((b) => <li key={b.id}>{b.unit} · {b.period} · {kes(b.total)} ✓</li>)}</ul></details>}
      <button className="btn ghost block" onClick={async () => { await papi('/logout', {}, token).catch(() => {}); sessionStorage.removeItem(KEY); setToken(null); setMe(null); setSent(false); setCode('') }}>Sign out</button>
    </>,
  )
}
