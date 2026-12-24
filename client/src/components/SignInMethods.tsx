import { useEffect, useState } from 'react'
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import { api, setToken } from '../api'
import { passkeysSupported, addPasskey, signInWithPasskey } from '../passkey'
import { LOGO } from '../route'
import { fmtDate } from '../util'
import { ErrorBox, Spinner, useToast } from './ui'

export interface Methods { code_email: boolean; code_sms: boolean; passkey: boolean; codes_shown_on_screen: boolean }
export const useSignInMethods = () => useQuery({ queryKey: ['signin-methods'], queryFn: () => api<Methods>('/auth/methods'), staleTime: 300_000, retry: false })

/** The other ways in, shown under the password button. */
export function AltMethods({ identifier, onCode, onPasskey, busy }: { identifier: string; onCode: (channel: 'email' | 'sms') => void; onPasskey: () => void; busy: boolean }) {
  const m = useSignInMethods().data
  const pk = !!m?.passkey && passkeysSupported()
  if (!m || (!m.code_email && !m.code_sms && !pk)) return null
  const need = !identifier.trim()
  return (
    <div className="alt-methods">
      <div className="alt-sep"><span>or sign in with</span></div>
      <div className="alt-row">
        {pk && <button type="button" className="btn" disabled={busy} onClick={onPasskey}><span aria-hidden>🔑</span> Passkey</button>}
        {m.code_email && <button type="button" className="btn" disabled={busy || need} title={need ? 'Type your email, phone or business name first' : undefined} onClick={() => onCode('email')}><span aria-hidden>✉️</span> Email code</button>}
        {m.code_sms && <button type="button" className="btn" disabled={busy || need} title={need ? 'Type your email, phone or business name first' : undefined} onClick={() => onCode('sms')}><span aria-hidden>💬</span> SMS code</button>}
      </div>
      {(m.code_email || m.code_sms) && need && <p className="muted small" style={{ textAlign: 'center', margin: '6px 0 0' }}>For a code, type your email, phone or business name above first.</p>}
    </div>
  )
}

/** Enter the one-time code that was sent by email or SMS. */
export function CodePanel({ identifier, channel, onBack, onToken }: { identifier: string; channel: 'email' | 'sms'; onBack: () => void; onToken: (t: string) => void }) {
  const m = useSignInMethods().data
  const [code, setCode] = useState('')
  const [dev, setDev] = useState<string | null>(null)
  const [sent, setSent] = useState(false)
  const [err, setErr] = useState<Error | null>(null)
  const [busy, setBusy] = useState(false)
  const send = async () => {
    setBusy(true); setErr(null)
    try { const r = await api<{ dev_code?: string }>('/auth/code/request', { body: { identifier, channel } }); setDev(r.dev_code ?? null); setSent(true) }
    catch (e) { setErr(e as Error) } finally { setBusy(false) }
  }
  useEffect(() => { void send() }, []) // eslint-disable-line react-hooks/exhaustive-deps
  const verify = async () => {
    setBusy(true); setErr(null)
    try { const r = await api<{ token: string }>('/auth/code/verify', { body: { identifier, channel, code } }); onToken(r.token) }
    catch (e) { setErr(e as Error) } finally { setBusy(false) }
  }
  const where = channel === 'email' ? 'your email address' : 'your phone'
  return (
    <form className="login-card" onSubmit={(e) => { e.preventDefault(); if (code.length === 6) void verify() }}>
      <button type="button" className="logo-btn" aria-label="Back" onClick={onBack}><img className="oduma-big" src={LOGO} alt="Oduma Corp" width="72" height="72" /></button>
      <h1>Enter your code</h1>
      <p className="muted">{sent ? `If an account matches, a 6-digit code is on its way to ${where}. It works once and expires in 10 minutes.` : 'Sending your code…'}</p>
      {sent && channel === 'sms' && <p className="muted small">SMS sign-in needs a phone number that RentRoll has confirmed on your account.</p>}
      {dev && <div className="notice" role="status" style={{ background: '#fef9c3', border: '1px solid #fde047', borderRadius: 10, padding: '8px 10px', fontSize: 13 }}>Test mode: no {channel === 'email' ? 'email' : 'SMS'} provider is connected, so the code is shown here: <b style={{ letterSpacing: 2 }}>{dev}</b></div>}
      {sent && !dev && m?.codes_shown_on_screen && <p className="muted small">No code appeared? That account may not have a confirmed {channel === 'email' ? 'email address' : 'phone number'}.</p>}
      <label className="field"><span>6-digit code</span><input inputMode="numeric" autoComplete="one-time-code" maxLength={6} value={code} onChange={(e) => setCode(e.target.value.replace(/\D/g, ''))} autoFocus placeholder="123456" /></label>
      <ErrorBox error={err} />
      <button className="btn primary block" disabled={busy || code.length !== 6}>{busy ? 'Please wait…' : 'Sign in'}</button>
      <button type="button" className="btn block ghost" disabled={busy} onClick={() => { setCode(''); void send() }}>Send a new code</button>
      <p className="demo-hint"><button type="button" className="link" onClick={onBack}>← Back to password sign-in</button></p>
    </form>
  )
}

export async function passkeySignIn(onToken: (t: string) => void, onError: (e: Error) => void) {
  try { onToken(await signInWithPasskey()) } catch (e) { if (!(e as any).cancelled) onError(e as Error) } // closing the prompt is a choice, not an error
}

/** Settings card: passkeys on this account. */
export function SecurityCard() {
  const m = useSignInMethods().data
  const qc = useQueryClient(), toast = useToast()
  const list = useQuery({ queryKey: ['passkeys'], queryFn: () => api<{ items: { id: string; name: string; created_at: string; last_used_at: string | null }[] }>('/auth/passkeys') })
  const [name, setName] = useState('')
  const add = useMutation({ mutationFn: () => addPasskey(name.trim() || 'This device'), onSuccess: () => { toast('Passkey added'); setName(''); qc.invalidateQueries({ queryKey: ['passkeys'] }) } })
  const del = useMutation({ mutationFn: (id: string) => api(`/auth/passkeys/${id}`, { method: 'DELETE' }), onSuccess: () => { toast('Passkey removed'); qc.invalidateQueries({ queryKey: ['passkeys'] }) } })
  const ok = !!m?.passkey && passkeysSupported()
  return (
    <div className="card">
      <h3>Passkeys</h3>
      <p className="muted small">Sign in with your fingerprint, face or screen lock instead of a password. The private key never leaves your device.</p>
      {list.isLoading ? <Spinner /> : !list.data?.items.length ? <p className="muted small">No passkeys yet.</p> : (
        <ul className="plain">{list.data.items.map((p) => (
          <li key={p.id} className="row" style={{ justifyContent: 'space-between' }}>
            <span><b>{p.name}</b><div className="muted small">Added {fmtDate(p.created_at)}{p.last_used_at ? ` · last used ${fmtDate(p.last_used_at)}` : ' · not used yet'}</div></span>
            <button className="link danger" disabled={del.isPending} onClick={() => { if (confirm(`Remove the passkey "${p.name}"? You will no longer be able to sign in with it.`)) del.mutate(p.id) }}>Remove</button>
          </li>))}</ul>
      )}
      {ok ? (
        <div className="row" style={{ marginTop: 8 }}>
          <input value={name} onChange={(e) => setName(e.target.value)} placeholder="Name, e.g. My phone" maxLength={60} aria-label="Passkey name" />
          <button className="btn" disabled={add.isPending} onClick={() => add.mutate()}>{add.isPending ? 'Waiting for your device…' : 'Add a passkey'}</button>
        </div>
      ) : <p className="muted small">This browser or web address does not support passkeys.</p>}
      <ErrorBox error={add.error ?? del.error ?? list.error} />
    </div>
  )
}
