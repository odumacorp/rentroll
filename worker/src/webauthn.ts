// Minimal WebAuthn (passkey) verification: ES256 (ECDSA P-256) credentials only, which every current platform and security key supports.
// No attestation is requested ("none"), so there is nothing to trust from the device maker; the credential's own signatures prove possession.
export const b64u = (b: Uint8Array) => btoa(String.fromCharCode(...b)).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '')
export const unb64u = (s: string) => Uint8Array.from(atob(s.replace(/-/g, '+').replace(/_/g, '/').padEnd(Math.ceil(s.length / 4) * 4, '=')), (c) => c.charCodeAt(0))
const sha = async (d: Uint8Array) => new Uint8Array(await crypto.subtle.digest('SHA-256', d))
const eq = (a: Uint8Array, b: Uint8Array) => a.length === b.length && a.every((v, i) => v === b[i])

/** Just enough CBOR for attestation objects and COSE keys: ints, byte/text strings, arrays, maps. */
export function cborDecode(buf: Uint8Array): { value: any; end: number } {
  let p = 0
  const read = (): any => {
    const ib = buf[p++], major = ib >> 5, ai = ib & 31
    let n: number
    if (ai < 24) n = ai
    else if (ai === 24) n = buf[p++]
    else if (ai === 25) { n = (buf[p] << 8) | buf[p + 1]; p += 2 }
    else if (ai === 26) { n = ((buf[p] << 24) | (buf[p + 1] << 16) | (buf[p + 2] << 8) | buf[p + 3]) >>> 0; p += 4 }
    else throw new Error('unsupported CBOR')
    switch (major) {
      case 0: return n
      case 1: return -1 - n
      case 2: { const v = buf.slice(p, p + n); p += n; return v }
      case 3: { const v = new TextDecoder().decode(buf.slice(p, p + n)); p += n; return v }
      case 4: return Array.from({ length: n }, read)
      case 5: { const m = new Map<any, any>(); for (let i = 0; i < n; i++) { const k = read(); m.set(k, read()) } return m }
      default: throw new Error('unsupported CBOR')
    }
  }
  const value = read()
  return { value, end: p }
}

/** ECDSA signatures from authenticators are DER encoded; WebCrypto wants r||s. */
export function derToRaw(der: Uint8Array): Uint8Array {
  let p = 2 + (der[1] & 0x80 ? der[1] & 0x7f : 0)
  const int = () => { if (der[p++] !== 2) throw new Error('bad signature'); const n = der[p++]; let v = der.slice(p, p + n); p += n; while (v.length > 32 && v[0] === 0) v = v.slice(1); const out = new Uint8Array(32); out.set(v, 32 - v.length); return out }
  const r = int(), s = int()
  const raw = new Uint8Array(64); raw.set(r, 0); raw.set(s, 32); return raw
}

export interface RpConfig { rpId: string; origins: string[] }
const text = (b: Uint8Array) => new TextDecoder().decode(b)

function checkClientData(clientDataJSON: Uint8Array, type: string, challenge: string, rp: RpConfig) {
  let cd: any
  try { cd = JSON.parse(text(clientDataJSON)) } catch { throw new Error('bad client data') }
  if (cd.type !== type) throw new Error('wrong ceremony')
  if (cd.challenge !== challenge) throw new Error('challenge mismatch')
  if (!rp.origins.includes(cd.origin)) throw new Error('origin not allowed')
  if (cd.crossOrigin === true) throw new Error('cross-origin')
}

async function parseAuthData(ad: Uint8Array, rp: RpConfig) {
  if (ad.length < 37) throw new Error('short authenticator data')
  if (!eq(ad.slice(0, 32), await sha(new TextEncoder().encode(rp.rpId)))) throw new Error('rp id mismatch')
  const flags = ad[32]
  const signCount = ((ad[33] << 24) | (ad[34] << 16) | (ad[35] << 8) | ad[36]) >>> 0
  return { flags, up: !!(flags & 1), uv: !!(flags & 4), at: !!(flags & 64), signCount }
}

/** Registration: returns the credential id and the public key (JWK) to store. */
export async function verifyRegistration(cred: { id: string; clientDataJSON: string; attestationObject: string }, challenge: string, rp: RpConfig) {
  checkClientData(unb64u(cred.clientDataJSON), 'webauthn.create', challenge, rp)
  const att = cborDecode(unb64u(cred.attestationObject)).value as Map<string, any>
  const ad: Uint8Array = att.get('authData')
  const a = await parseAuthData(ad, rp)
  if (!a.up || !a.uv || !a.at) throw new Error('user presence/verification missing')
  const idLen = (ad[53] << 8) | ad[54]
  const credId = ad.slice(55, 55 + idLen)
  if (b64u(credId) !== cred.id) throw new Error('credential id mismatch')
  const cose = cborDecode(ad.slice(55 + idLen)).value as Map<number, any>
  if (cose.get(1) !== 2 || cose.get(3) !== -7 || cose.get(-1) !== 1) throw new Error('only ES256 passkeys are supported')
  const x: Uint8Array = cose.get(-2), y: Uint8Array = cose.get(-3)
  if (x?.length !== 32 || y?.length !== 32) throw new Error('bad key')
  const jwk = { kty: 'EC', crv: 'P-256', x: b64u(x), y: b64u(y) }
  await crypto.subtle.importKey('jwk', jwk, { name: 'ECDSA', namedCurve: 'P-256' }, false, ['verify']) // must be a valid point
  return { id: cred.id, jwk, signCount: a.signCount }
}

/** Sign-in: checks the signature and the counter; returns the new counter. */
export async function verifyAssertion(cred: { clientDataJSON: string; authenticatorData: string; signature: string }, challenge: string, rp: RpConfig, stored: { jwk: JsonWebKey; signCount: number }) {
  const cdj = unb64u(cred.clientDataJSON)
  checkClientData(cdj, 'webauthn.get', challenge, rp)
  const ad = unb64u(cred.authenticatorData)
  const a = await parseAuthData(ad, rp)
  if (!a.up || !a.uv) throw new Error('user presence/verification missing')
  if ((stored.signCount > 0 || a.signCount > 0) && a.signCount <= stored.signCount) throw new Error('counter did not increase (cloned key?)')
  const key = await crypto.subtle.importKey('jwk', stored.jwk, { name: 'ECDSA', namedCurve: 'P-256' }, false, ['verify'])
  const data = new Uint8Array(ad.length + 32); data.set(ad, 0); data.set(await sha(cdj), ad.length)
  if (!(await crypto.subtle.verify({ name: 'ECDSA', hash: 'SHA-256' }, key, derToRaw(unb64u(cred.signature)), data))) throw new Error('bad signature')
  return { signCount: a.signCount }
}
