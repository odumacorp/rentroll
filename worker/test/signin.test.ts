import { before, describe, test } from 'node:test'
import assert from 'node:assert/strict'
import app from '../src/index'
import { makeEnv } from './harness'
import { b64u, unb64u } from '../src/webauthn'

let env: ReturnType<typeof makeEnv>
let ipn = 0
const ORIGIN = 'http://localhost:5173'
const call = async (method: string, path: string, body?: unknown, token?: string, extra: Record<string, string> = {}, e: any = env) => {
  const r = await app.fetch(new Request('http://localhost/api' + path, {
    method, headers: { 'cf-connecting-ip': `10.9.${Math.floor(++ipn / 250)}.${ipn % 250}`, origin: ORIGIN, ...(body ? { 'content-type': 'application/json' } : {}), ...(token ? { authorization: `Bearer ${token}` } : {}), ...extra }, body: body ? JSON.stringify(body) : undefined,
  }), e)
  return { status: r.status, body: (await r.json().catch(() => null)) as any }
}
const sameIp = async (ip: string, method: string, path: string, body?: unknown) => {
  const r = await app.fetch(new Request('http://localhost/api' + path, { method, headers: { 'cf-connecting-ip': ip, 'content-type': 'application/json' }, body: JSON.stringify(body) }), env)
  return { status: r.status, body: (await r.json().catch(() => null)) as any }
}
async function account(n: number, opts: { phoneVerified?: boolean } = {}) {
  const email = `signin${n}@example.test`
  const r = await call('POST', '/auth/register', { name: `Person ${n}`, business: `Sign-in Biz ${n}`, phone: `0733000${String(n).padStart(3, '0')}`, email, password: 'correct-horse-9', county: 'Nairobi', units: 5, accept_terms: true })
  assert.equal(r.status, 200, JSON.stringify(r.body))
  await call('POST', '/auth/verify', { channel: 'email', code: r.body.dev_codes.email }, r.body.token)
  if (opts.phoneVerified) await env.CONTROL.prepare("UPDATE users SET phone_verified_at = ? WHERE email = ?").bind(new Date().toISOString(), email).run()
  return { email, phone: `0733000${String(n).padStart(3, '0')}`, token: r.body.token as string }
}
before(() => { env = makeEnv() })

describe('sign in with a code', () => {
  test('email code signs in; the code works once; a wrong code does not', async () => {
    const a = await account(1)
    const req = await call('POST', '/auth/code/request', { identifier: a.email, channel: 'email' })
    assert.equal(req.status, 200); assert.match(req.body.dev_code, /^\d{6}$/)
    assert.equal((await call('POST', '/auth/code/verify', { identifier: a.email, channel: 'email', code: req.body.dev_code === '000000' ? '111111' : '000000' })).status, 400)
    const ok = await call('POST', '/auth/code/verify', { identifier: a.email, channel: 'email', code: req.body.dev_code })
    assert.equal(ok.status, 200); assert.ok(ok.body.token)
    assert.equal((await call('GET', '/auth/me', undefined, ok.body.token)).status, 200)
    assert.equal((await call('POST', '/auth/code/verify', { identifier: a.email, channel: 'email', code: req.body.dev_code })).status, 400, 'used codes are dead')
  })
  test('works by phone number and business name too; sms needs a confirmed phone', async () => {
    const a = await account(2)
    const none = await call('POST', '/auth/code/request', { identifier: a.phone, channel: 'sms' })
    assert.equal(none.status, 200); assert.equal(none.body.dev_code, undefined, 'unconfirmed phone: no code is issued, same answer')
    await env.CONTROL.prepare("UPDATE users SET phone_verified_at = ? WHERE email = ?").bind(new Date().toISOString(), a.email).run()
    const r = await call('POST', '/auth/code/request', { identifier: 'Sign-in Biz 2', channel: 'sms' })
    assert.match(r.body.dev_code, /^\d{6}$/)
    assert.equal((await call('POST', '/auth/code/verify', { identifier: a.phone, channel: 'sms', code: r.body.dev_code })).status, 200)
    const queued = (await env.CONTROL.prepare("SELECT status, channel FROM outbox WHERE template = 'login_sms'").all()).results as any[]
    assert.ok(queued.length && queued.every((q) => q.status === 'not_sent' && q.channel === 'sms'), 'recorded honestly as not sent')
  })
  test('unknown accounts get the same answer; five wrong tries lock the code', async () => {
    const ghost = await call('POST', '/auth/code/request', { identifier: 'nobody@example.test', channel: 'email' })
    assert.equal(ghost.status, 200); assert.equal(ghost.body.dev_code, undefined)
    const a = await account(3)
    const r = await call('POST', '/auth/code/request', { identifier: a.email, channel: 'email' })
    const wrong = r.body.dev_code === '123456' ? '654321' : '123456'
    for (let i = 0; i < 5; i++) await call('POST', '/auth/code/verify', { identifier: a.email, channel: 'email', code: wrong })
    assert.equal((await call('POST', '/auth/code/verify', { identifier: a.email, channel: 'email', code: r.body.dev_code })).status, 400, 'locked even with the right code')
  })
  test('administrators cannot use codes', async () => {
    const id = 'adm-signin-1'
    await env.CONTROL.batch([
      env.CONTROL.prepare('INSERT INTO users (id, email, name, password_hash, email_verified_at) VALUES (?,?,?,?,?)').bind(id, 'boss@example.test', 'Boss', 'x', new Date().toISOString()),
      env.CONTROL.prepare("INSERT INTO admin_users (user_id, role) VALUES (?, 'super_admin')").bind(id),
    ])
    const r = await call('POST', '/auth/code/request', { identifier: 'boss@example.test', channel: 'email' })
    assert.equal(r.status, 200); assert.equal(r.body.dev_code, undefined)
  })
  test('requests are rate limited and codes are off outside development', async () => {
    const a = await account(4)
    let last = 0
    const seen: number[] = []; for (let i = 0; i < 7; i++) { last = (await sameIp('198.51.100.9', 'POST', '/auth/code/request', { identifier: a.email, channel: 'email' })).status; seen.push(last) }; console.log('STATUSES', seen.join(','))
    assert.equal(last, 429)
    assert.equal((await call('POST', '/auth/code/request', { identifier: a.email, channel: 'email' }, undefined, {}, { ...env, ENVIRONMENT: 'production' })).status, 503)
    const m = await call('GET', '/auth/methods', undefined, undefined, {}, { ...env, ENVIRONMENT: 'production', APP_URL: 'https://app.example.test' })
    assert.deepEqual([m.body.code_email, m.body.code_sms, m.body.passkey], [false, false, true])
  })
  test('with a real email provider connected, email codes work in production, are emailed and never shown on screen', async () => {
    const a = await account(8)
    const sent: any[] = []
    const prod: any = { ...env, ENVIRONMENT: 'production', APP_URL: 'https://app.example.test', EMAIL_FROM: 'no-reply@example.test', EMAIL: { send: async (m: any) => { sent.push(m); return { messageId: 'm-1' } } } }
    const m = await call('GET', '/auth/methods', undefined, undefined, {}, prod)
    assert.deepEqual([m.body.code_email, m.body.code_sms, m.body.codes_shown_on_screen], [true, false, false])
    const r = await call('POST', '/auth/code/request', { identifier: a.email, channel: 'email' }, undefined, {}, prod)
    assert.equal(r.status, 200); assert.equal(r.body.dev_code, undefined)
    assert.equal(sent.length, 1); assert.equal(sent[0].to, a.email); assert.match(sent[0].text, /\d{6}/); assert.equal(sent[0].from.email, 'no-reply@example.test')
    const row = await env.CONTROL.prepare("SELECT status, detail FROM outbox WHERE recipient = ? ORDER BY created_at DESC LIMIT 1").bind(a.email).first() as any
    assert.equal(row.status, 'sent'); assert.ok(!/\d{6}/.test(row.detail), 'no code in the delivery record')
    assert.equal((await call('POST', '/auth/code/request', { identifier: a.email, channel: 'sms' }, undefined, {}, prod)).status, 503, 'SMS stays off')
  })
  test('a failed email send is recorded as failed with its error code only', async () => {
    const a = await account(9)
    const bad: any = { ...env, ENVIRONMENT: 'production', EMAIL_FROM: 'no-reply@example.test', EMAIL: { send: async () => { throw Object.assign(new Error('secret detail'), { code: 'E_SENDER_DOMAIN_NOT_AVAILABLE' }) } } }
    await call('POST', '/auth/code/request', { identifier: a.email, channel: 'email' }, undefined, {}, bad)
    const row = await env.CONTROL.prepare("SELECT status, detail FROM outbox WHERE recipient = ? ORDER BY created_at DESC LIMIT 1").bind(a.email).first() as any
    assert.equal(row.status, 'failed'); assert.equal(row.detail, 'E_SENDER_DOMAIN_NOT_AVAILABLE')
  })
})

// a software authenticator: makes real ES256 keys and real WebAuthn messages
const enc = new TextEncoder()
const cbor = (v: any): Uint8Array => {
  const head = (major: number, n: number) => (n < 24 ? [major << 5 | n] : n < 256 ? [major << 5 | 24, n] : [major << 5 | 25, n >> 8, n & 255])
  if (typeof v === 'number') return Uint8Array.from(v >= 0 ? head(0, v) : head(1, -1 - v))
  if (typeof v === 'string') { const b = enc.encode(v); return Uint8Array.from([...head(3, b.length), ...b]) }
  if (v instanceof Uint8Array) return Uint8Array.from([...head(2, v.length), ...v])
  const entries = [...(v as Map<any, any>)]
  return Uint8Array.from([...head(5, entries.length), ...entries.flatMap(([k, x]) => [...cbor(k), ...cbor(x)])])
}
const cat = (...p: Uint8Array[]) => { const o = new Uint8Array(p.reduce((n, x) => n + x.length, 0)); let i = 0; for (const x of p) { o.set(x, i); i += x.length } return o }
const sha = async (d: Uint8Array) => new Uint8Array(await crypto.subtle.digest('SHA-256', d))
const rawToDer = (raw: Uint8Array) => {
  const int = (b: Uint8Array) => { let v = Array.from(b); while (v.length > 1 && v[0] === 0) v.shift(); if (v[0] & 0x80) v.unshift(0); return [2, v.length, ...v] }
  const r = int(raw.slice(0, 32)), s = int(raw.slice(32))
  return Uint8Array.from([0x30, r.length + s.length, ...r, ...s])
}
class Authenticator {
  id = crypto.getRandomValues(new Uint8Array(32)); count = 0
  constructor(private keys: CryptoKeyPair, private pub: JsonWebKey) {}
  static async make() { const k = await crypto.subtle.generateKey({ name: 'ECDSA', namedCurve: 'P-256' }, true, ['sign', 'verify']); return new Authenticator(k, await crypto.subtle.exportKey('jwk', k.publicKey)) }
  private flags(uv = true, at = false) { return (1) | (uv ? 4 : 0) | (at ? 64 : 0) }
  private counter() { const c = new Uint8Array(4); new DataView(c.buffer).setUint32(0, this.count); return c }
  async create(options: any, over: { origin?: string; rpId?: string; type?: string; uv?: boolean; challenge?: string } = {}) {
    const cd = enc.encode(JSON.stringify({ type: over.type ?? 'webauthn.create', challenge: over.challenge ?? options.challenge, origin: over.origin ?? ORIGIN }))
    const cose = cbor(new Map<any, any>([[1, 2], [3, -7], [-1, 1], [-2, unb64u(this.pub.x!)], [-3, unb64u(this.pub.y!)]]))
    const len = Uint8Array.from([0, this.id.length])
    const ad = cat(await sha(enc.encode(over.rpId ?? options.rp.id)), Uint8Array.from([this.flags(over.uv ?? true, true)]), this.counter(), new Uint8Array(16), len, this.id, cose)
    const att = cbor(new Map<any, any>([['fmt', 'none'], ['attStmt', new Map()], ['authData', ad]]))
    return { id: b64u(this.id), clientDataJSON: b64u(cd), attestationObject: b64u(att) }
  }
  async get(options: any, userId: string | null, over: { origin?: string; uv?: boolean; challenge?: string; bump?: boolean } = {}) {
    if (over.bump !== false) this.count++
    const cd = enc.encode(JSON.stringify({ type: 'webauthn.get', challenge: over.challenge ?? options.challenge, origin: over.origin ?? ORIGIN }))
    const ad = cat(await sha(enc.encode(options.rpId)), Uint8Array.from([this.flags(over.uv ?? true)]), this.counter())
    const sig = new Uint8Array(await crypto.subtle.sign({ name: 'ECDSA', hash: 'SHA-256' }, this.keys.privateKey, cat(ad, await sha(cd))))
    return { id: b64u(this.id), clientDataJSON: b64u(cd), authenticatorData: b64u(ad), signature: b64u(rawToDer(sig)), userHandle: userId ? b64u(enc.encode(userId)) : null }
  }
}
const userIdOf = async (email: string) => ((await env.CONTROL.prepare('SELECT id FROM users WHERE email = ?').bind(email).first()) as any).id as string
async function addPasskey(a: { token: string }, dev: Authenticator, name = 'Test key') {
  const o = await call('POST', '/auth/passkeys/register/options', {}, a.token); assert.equal(o.status, 200, JSON.stringify(o.body))
  const credential = await dev.create(o.body.publicKey)
  return call('POST', '/auth/passkeys/register/verify', { challengeId: o.body.challengeId, name, credential }, a.token)
}
async function signInWith(dev: Authenticator, userId: string | null, over: Parameters<Authenticator['get']>[2] = {}) {
  const o = await call('POST', '/auth/passkeys/login/options', {}); assert.equal(o.status, 200)
  return call('POST', '/auth/passkeys/login/verify', { challengeId: o.body.challengeId, credential: await dev.get(o.body.publicKey, userId, over) })
}

describe('passkeys', () => {
  test('register, list, sign in, counter moves forward, remove', async () => {
    const a = await account(10), dev = await Authenticator.make(), uid = await userIdOf(a.email)
    const add = await addPasskey(a, dev); assert.equal(add.status, 200, JSON.stringify(add.body))
    const list = await call('GET', '/auth/passkeys', undefined, a.token)
    assert.equal(list.body.items.length, 1); assert.equal(list.body.items[0].name, 'Test key'); assert.equal(list.body.items[0].public_key, undefined, 'key material is not returned')
    const s1 = await signInWith(dev, uid); assert.equal(s1.status, 200, JSON.stringify(s1.body))
    assert.equal((await call('GET', '/auth/me', undefined, s1.body.token)).body.user.email, a.email)
    assert.equal((await signInWith(dev, null)).status, 200, 'works without a user handle too')
    assert.equal((await signInWith(dev, uid, { bump: false })).status, 401, 'a repeated counter is refused (cloned key)')
    assert.equal((await call('DELETE', `/auth/passkeys/${b64u(dev.id)}`, undefined, a.token)).status, 200)
    assert.equal((await signInWith(dev, uid)).status, 401, 'removed passkey no longer works')
  })
  test('rejects wrong origin, wrong challenge, no user verification, replayed challenge, and a different key', async () => {
    const a = await account(11), dev = await Authenticator.make(), uid = await userIdOf(a.email)
    assert.equal((await addPasskey(a, dev)).status, 200)
    assert.equal((await signInWith(dev, uid, { origin: 'https://evil.example' })).status, 401)
    assert.equal((await signInWith(dev, uid, { challenge: b64u(crypto.getRandomValues(new Uint8Array(32))) })).status, 401)
    assert.equal((await signInWith(dev, uid, { uv: false })).status, 401)
    const o = await call('POST', '/auth/passkeys/login/options', {})
    const cred = await dev.get(o.body.publicKey, uid)
    assert.equal((await call('POST', '/auth/passkeys/login/verify', { challengeId: o.body.challengeId, credential: cred })).status, 200)
    assert.equal((await call('POST', '/auth/passkeys/login/verify', { challengeId: o.body.challengeId, credential: cred })).status, 401, 'a challenge works once')
    const other = await Authenticator.make(); other.id = dev.id // same credential id, different private key
    assert.equal((await signInWith(other, uid)).status, 401, 'signature from another key')
  })
  test('registration refuses bad ceremonies; passkeys are private to their owner', async () => {
    const a = await account(12), b = await account(13), dev = await Authenticator.make()
    const o = await call('POST', '/auth/passkeys/register/options', {}, a.token)
    for (const over of [{ origin: 'https://evil.example' }, { rpId: 'evil.example' }, { type: 'webauthn.get' }, { uv: false }, { challenge: 'AAAA' }]) {
      const r = await call('POST', '/auth/passkeys/register/verify', { challengeId: (await call('POST', '/auth/passkeys/register/options', {}, a.token)).body.challengeId, credential: await dev.create(o.body.publicKey, over) }, a.token)
      assert.equal(r.status, 400, JSON.stringify(over))
    }
    assert.equal((await call('POST', '/auth/passkeys/register/options', {})).status, 401, 'must be signed in')
    assert.equal((await addPasskey(a, dev)).status, 200)
    assert.equal((await addPasskey(b, dev)).status, 409, 'a credential id already owned by someone else is refused')
    assert.equal((await call('GET', '/auth/passkeys', undefined, b.token)).body.items.length, 0)
    assert.equal((await call('DELETE', `/auth/passkeys/${b64u(dev.id)}`, undefined, b.token)).status, 404, 'cannot remove someone else\'s passkey')
  })
  test('administrators cannot use or register passkeys for landlord sign-in', async () => {
    const dev = await Authenticator.make()
    const adminId = 'adm-signin-1'
    await env.CONTROL.prepare('INSERT INTO passkeys (id, user_id, public_key, name) VALUES (?,?,?,?)').bind(b64u(dev.id), adminId, JSON.stringify((dev as any).pub), 'x').run()
    assert.equal((await signInWith(dev, adminId)).status, 403)
  })
})
