// RFC 6238 time-based one-time passwords (Google Authenticator, Authy, 1Password) and AES-GCM storage of the secret.
const B32 = 'ABCDEFGHIJKLMNOPQRSTUVWXYZ234567'
export function base32(bytes: Uint8Array) {
  let bits = '', out = ''
  for (const b of bytes) bits += b.toString(2).padStart(8, '0')
  for (let i = 0; i < bits.length; i += 5) out += B32[parseInt(bits.slice(i, i + 5).padEnd(5, '0'), 2)]
  return out
}
function unbase32(s: string) {
  let bits = ''
  for (const c of s.replace(/=+$/, '')) bits += B32.indexOf(c).toString(2).padStart(5, '0')
  return Uint8Array.from(bits.match(/.{8}/g)!.map((b) => parseInt(b, 2)))
}
export const newTotpSecret = () => base32(crypto.getRandomValues(new Uint8Array(20)))
async function hotp(secret: string, counter: number) {
  const key = await crypto.subtle.importKey('raw', unbase32(secret), { name: 'HMAC', hash: 'SHA-1' }, false, ['sign'])
  const msg = new DataView(new ArrayBuffer(8)); msg.setUint32(0, Math.floor(counter / 2 ** 32)); msg.setUint32(4, counter >>> 0)
  const h = new Uint8Array(await crypto.subtle.sign('HMAC', key, msg.buffer))
  const o = h[19] & 15
  const n = ((h[o] & 0x7f) << 24) | (h[o + 1] << 16) | (h[o + 2] << 8) | h[o + 3]
  return String(n % 1_000_000).padStart(6, '0')
}
export const totpAt = (secret: string, ms = Date.now()) => hotp(secret, Math.floor(ms / 30_000))
/** Accepts the current code and one step either side (clock drift). */
export async function totpValid(secret: string, code: string, ms = Date.now()) {
  if (!/^\d{6}$/.test(code)) return false
  const c = Math.floor(ms / 30_000)
  for (const d of [-1, 0, 1]) if ((await hotp(secret, c + d)) === code) return true
  return false
}
export const totpUri = (secret: string, account: string) => `otpauth://totp/RentRoll%20Admin:${encodeURIComponent(account)}?secret=${secret}&issuer=RentRoll%20Admin`

async function aesKey(secret: string) {
  return crypto.subtle.importKey('raw', await crypto.subtle.digest('SHA-256', new TextEncoder().encode(secret)), 'AES-GCM', false, ['encrypt', 'decrypt'])
}
export async function seal(plain: string, secret: string) {
  const iv = crypto.getRandomValues(new Uint8Array(12))
  const ct = new Uint8Array(await crypto.subtle.encrypt({ name: 'AES-GCM', iv }, await aesKey(secret), new TextEncoder().encode(plain)))
  return btoa(String.fromCharCode(...iv, ...ct))
}
export async function unseal(sealed: string, secret: string) {
  const raw = Uint8Array.from(atob(sealed), (c) => c.charCodeAt(0))
  return new TextDecoder().decode(await crypto.subtle.decrypt({ name: 'AES-GCM', iv: raw.slice(0, 12) }, await aesKey(secret), raw.slice(12)))
}
