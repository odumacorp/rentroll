// Passkeys (WebAuthn) in the browser. The server never sees a private key: the device signs a one-time challenge.
import { api } from './api'

const toB64u = (b: ArrayBuffer) => btoa(String.fromCharCode(...new Uint8Array(b))).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '')
const fromB64u = (s: string) => Uint8Array.from(atob(s.replace(/-/g, '+').replace(/_/g, '/').padEnd(Math.ceil(s.length / 4) * 4, '=')), (c) => c.charCodeAt(0)).buffer

export const passkeysSupported = () => typeof window !== 'undefined' && !!window.PublicKeyCredential && !!navigator.credentials

function friendly(e: unknown): Error {
  const name = (e as any)?.name
  if (name === 'NotAllowedError' || name === 'AbortError') return Object.assign(new Error('The passkey prompt was cancelled or timed out.'), { cancelled: true })
  if (name === 'InvalidStateError') return new Error('This device already has a passkey for your account.')
  if (name === 'SecurityError') return new Error('Passkeys do not work on this web address.')
  return e instanceof Error ? e : new Error('Passkey failed')
}

export async function signInWithPasskey(): Promise<string> {
  const o = await api<{ challengeId: string; publicKey: any }>('/auth/passkeys/login/options', { body: {} })
  let cred: PublicKeyCredential
  try {
    cred = (await navigator.credentials.get({ publicKey: { ...o.publicKey, challenge: fromB64u(o.publicKey.challenge) } })) as PublicKeyCredential
  } catch (e) { throw friendly(e) }
  const r = cred.response as AuthenticatorAssertionResponse
  const out = await api<{ token: string }>('/auth/passkeys/login/verify', { body: { challengeId: o.challengeId, credential: {
    id: cred.id, clientDataJSON: toB64u(r.clientDataJSON), authenticatorData: toB64u(r.authenticatorData), signature: toB64u(r.signature), userHandle: r.userHandle ? toB64u(r.userHandle) : null,
  } } })
  return out.token
}

export async function addPasskey(name: string): Promise<void> {
  const o = await api<{ challengeId: string; publicKey: any }>('/auth/passkeys/register/options', { body: {} })
  const pk = o.publicKey
  let cred: PublicKeyCredential
  try {
    cred = (await navigator.credentials.create({ publicKey: { ...pk, challenge: fromB64u(pk.challenge), user: { ...pk.user, id: fromB64u(pk.user.id) }, excludeCredentials: (pk.excludeCredentials ?? []).map((c: any) => ({ ...c, id: fromB64u(c.id) })) } })) as PublicKeyCredential
  } catch (e) { throw friendly(e) }
  const r = cred.response as AuthenticatorAttestationResponse
  await api('/auth/passkeys/register/verify', { body: { challengeId: o.challengeId, name, credential: { id: cred.id, clientDataJSON: toB64u(r.clientDataJSON), attestationObject: toB64u(r.attestationObject) } } })
}
