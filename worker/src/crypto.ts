const enc = new TextEncoder()
const hex = (b: ArrayBuffer | Uint8Array) => [...new Uint8Array(b)].map((x) => x.toString(16).padStart(2, '0')).join('')
const unhex = (s: string) => Uint8Array.from(s.match(/.{2}/g)!.map((x) => parseInt(x, 16)))
export const randomHex = (bytes = 32) => hex(crypto.getRandomValues(new Uint8Array(bytes)))
export const sha256 = async (s: string) => hex(await crypto.subtle.digest('SHA-256', enc.encode(s)))

// PBKDF2-SHA256 is the strongest password hash WebCrypto offers; Workers cap it at 100,000 iterations.
const ITER = 100_000
async function pbkdf2(password: string, salt: Uint8Array, iter: number) {
  const key = await crypto.subtle.importKey('raw', enc.encode(password), 'PBKDF2', false, ['deriveBits'])
  return hex(await crypto.subtle.deriveBits({ name: 'PBKDF2', hash: 'SHA-256', salt, iterations: iter }, key, 256))
}
export async function hashPassword(password: string) {
  const salt = crypto.getRandomValues(new Uint8Array(16))
  return `pbkdf2$${ITER}$${hex(salt)}$${await pbkdf2(password, salt, ITER)}`
}
export async function checkPassword(password: string, stored: string) {
  const [alg, iter, salt, hash] = stored.split('$')
  if (alg !== 'pbkdf2') { await pbkdf2(password, new Uint8Array(16), ITER); return false } // keep timing similar
  const got = await pbkdf2(password, unhex(salt), Number(iter))
  let diff = got.length ^ hash.length
  for (let i = 0; i < got.length && i < hash.length; i++) diff |= got.charCodeAt(i) ^ hash.charCodeAt(i)
  return diff === 0
}
/** Six-digit one-time code. */
export const otp = () => String(crypto.getRandomValues(new Uint32Array(1))[0] % 1_000_000).padStart(6, '0')

/** Kenyan numbers to 2547XXXXXXXX / 2541XXXXXXXX */
export function normalisePhone(p: string): string {
  const d = p.replace(/[^\d]/g, '')
  if (/^0[17]\d{8}$/.test(d)) return '254' + d.slice(1)
  if (/^254[17]\d{8}$/.test(d)) return d
  if (/^[17]\d{8}$/.test(d)) return '254' + d
  throw new Error('Enter a valid Kenyan phone number (e.g. 0712345678)')
}
export const maskPhone = (p: string) => p.slice(0, 5) + '***' + p.slice(-2)
export const maskEmail = (e: string) => e.replace(/^(.).*(@.*)$/, '$1***$2')

/** Checks a password against Have I Been Pwned using k-anonymity (only 5 hash characters leave the Worker). Fails open on network errors. */
export async function isBreached(password: string): Promise<boolean> {
  try {
    const h = (await crypto.subtle.digest('SHA-1', enc.encode(password))) as ArrayBuffer
    const full = hex(h).toUpperCase()
    const r = await fetch(`https://api.pwnedpasswords.com/range/${full.slice(0, 5)}`, { headers: { 'Add-Padding': 'true' }, signal: AbortSignal.timeout(2500) })
    if (!r.ok) return false
    return (await r.text()).split('\n').some((l) => { const [suffix, n] = l.trim().split(':'); return suffix === full.slice(5) && Number(n) > 0 })
  } catch { return false }
}
