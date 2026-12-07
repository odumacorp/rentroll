// Demo-only token: base64 JSON with an expiry. Not secure, and not meant to be.
const enc = (o: unknown) => btoa(JSON.stringify(o))
export function sign(payload: any, _secret: string, opts: { expiresIn?: string } = {}) {
  const days = Number(/(\d+)d/.exec(opts.expiresIn ?? '')?.[1] ?? 14)
  return 'demo.' + enc({ ...payload, exp: Date.now() + days * 864e5 })
}
export function verify(token: string, _secret: string) {
  if (!token.startsWith('demo.')) throw new Error('invalid token')
  const p = JSON.parse(atob(token.slice(5)))
  if (p.exp < Date.now()) throw new Error('expired')
  return p
}
export default { sign, verify }
