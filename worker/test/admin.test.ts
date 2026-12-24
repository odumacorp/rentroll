import { before, describe, test } from 'node:test'
import assert from 'node:assert/strict'
import app from '../src/index'
import { hashPassword, randomHex } from '../src/crypto'
import { totpAt } from '../src/totp'
import { makeEnv } from './harness'

let env: ReturnType<typeof makeEnv>
let ipn = 0
const call = async (method: string, path: string, body?: unknown, token?: string, ip = `198.51.100.${++ipn % 250}`) => {
  const r = await app.fetch(new Request('http://localhost/api' + path, {
    method, headers: { 'cf-connecting-ip': ip, ...(body ? { 'content-type': 'application/json' } : {}), ...(token ? { authorization: `Bearer ${token}` } : {}) }, body: body ? JSON.stringify(body) : undefined,
  }), env)
  return { status: r.status, body: (await r.json().catch(() => null)) as any }
}
async function makeAdmin(email: string, role: string) {
  const id = randomHex(12)
  await env.CONTROL.batch([
    env.CONTROL.prepare('INSERT INTO users (id, email, name, password_hash) VALUES (?,?,?,?)').bind(id, email, `Admin ${role}`, await hashPassword('admin-pass-long-1')),
    env.CONTROL.prepare('INSERT INTO admin_users (user_id, role) VALUES (?,?)').bind(id, role),
  ])
}
/** Full two-step sign-in, as an admin would do it with an authenticator app. */
async function adminLogin(email: string) {
  const l = await call('POST', '/admin/login', { email, password: 'admin-pass-long-1' }); assert.equal(l.status, 200, JSON.stringify(l.body))
  const secret = l.body.totp?.secret ?? (await unsealFor(email))
  const t = await call('POST', '/admin/totp', { code: await totpAt(secret) }, l.body.token); assert.equal(t.status, 200, JSON.stringify(t.body))
  return t.body.token as string
}
import { unseal } from '../src/totp'
async function unsealFor(email: string) {
  const u = await env.CONTROL.prepare('SELECT totp_secret FROM users WHERE email = ?').bind(email).first<any>()
  return unseal(u.totp_secret, 'dev-only-encryption-key')
}
async function landlord(n: string) {
  const r = await call('POST', '/auth/register', { name: `Owner ${n}`, business: `Biz ${n}`, phone: `0722000${n.padStart(3, '0')}`, email: `l${n}@example.test`, password: 'correct-horse-9', county: 'Nakuru', units: 12, accept_terms: true })
  const t = r.body.token
  await call('POST', '/auth/verify', { channel: 'email', code: r.body.dev_codes.email }, t)
  await call('POST', '/auth/verify', { channel: 'phone', code: r.body.dev_codes.phone }, t)
  return { token: t as string, email: `l${n}@example.test` }
}
const orgIdOf = async (email: string) => (await env.CONTROL.prepare('SELECT m.org_id id FROM memberships m JOIN users u ON u.id = m.user_id WHERE u.email = ?').bind(email).first<any>()).id

let S = '', SUP = '', FIN = ''
before(async () => {
  env = makeEnv()
  await makeAdmin('boss@oduma.test', 'super_admin'); await makeAdmin('help@oduma.test', 'support'); await makeAdmin('money@oduma.test', 'finance')
  S = await adminLogin('boss@oduma.test'); SUP = await adminLogin('help@oduma.test'); FIN = await adminLogin('money@oduma.test')
})

describe('bootstrap command', () => {
  test('creates one super admin from environment variables, refuses a second, and refuses weak input', async () => {
    const { execFileSync } = await import('node:child_process')
    const saved = env; env = makeEnv() // an empty database, as on a fresh install
    try {
    const run = (e: Record<string, string>) => execFileSync('node', ['scripts/create-admin.mjs', '--print-sql'], { env: { PATH: process.env.PATH!, ...e }, encoding: 'utf8' })
    assert.throws(() => run({ ADMIN_EMAIL: 'a@b.co', ADMIN_NAME: 'A', ADMIN_PASSWORD: 'short' }), /at least 12/)
    assert.throws(() => run({ ADMIN_NAME: 'A', ADMIN_PASSWORD: 'long enough passphrase' }), /ADMIN_EMAIL/)
    const sql = run({ ADMIN_EMAIL: 'First@Oduma.test', ADMIN_NAME: 'First Admin', ADMIN_PASSWORD: 'a long passphrase here' })
    assert.ok(!sql.includes('a long passphrase here'), 'the password is never written out')
    ;(env.CONTROL as any).raw.exec(sql)
    assert.equal((await call('POST', '/admin/login', { email: 'first@oduma.test', password: 'a long passphrase here' })).body.step, 'enroll_totp')
    const again = run({ ADMIN_EMAIL: 'second@oduma.test', ADMIN_NAME: 'Second', ADMIN_PASSWORD: 'another long passphrase' })
    ;(env.CONTROL as any).raw.exec(again)
    assert.equal((await env.CONTROL.prepare("SELECT COUNT(*) n FROM users WHERE email = 'second@oduma.test'").first<any>()).n, 0)
    } finally { env = saved }
  })
})

describe('admin sign-in', () => {
  test('a landlord login cannot be used as an admin, and admins cannot use the landlord login', async () => {
    const l = await landlord('1')
    assert.equal((await call('POST', '/admin/login', { email: l.email, password: 'correct-horse-9' })).status, 401)
    assert.equal((await call('POST', '/auth/login', { email: 'boss@oduma.test', password: 'admin-pass-long-1' })).status, 403)
    assert.equal((await call('GET', '/admin/overview', undefined, l.token)).status, 401)
  })
  test('password alone is not enough: the first step gives no access', async () => {
    const l = await call('POST', '/admin/login', { email: 'boss@oduma.test', password: 'admin-pass-long-1' })
    assert.equal(l.body.step, 'totp')
    assert.equal((await call('GET', '/admin/overview', undefined, l.body.token)).status, 401)
    assert.equal((await call('POST', '/admin/totp', { code: '000000' }, l.body.token)).status, 400)
  })
  test('first sign-in forces authenticator set-up', async () => {
    await makeAdmin('new@oduma.test', 'support')
    const l = await call('POST', '/admin/login', { email: 'new@oduma.test', password: 'admin-pass-long-1' })
    assert.equal(l.body.step, 'enroll_totp'); assert.match(l.body.totp.uri, /^otpauth:\/\/totp\//)
    const raw = (await env.CONTROL.prepare('SELECT totp_secret FROM users WHERE email = ?').bind('new@oduma.test').first<any>()).totp_secret
    assert.ok(!raw.includes(l.body.totp.secret), 'the secret is stored encrypted')
  })
  test('wrong password is rate limited', async () => {
    let last = 0
    for (let i = 0; i < 7; i++) last = (await call('POST', '/admin/login', { email: 'money@oduma.test', password: 'wrong-wrong-wrong' }, undefined, '203.0.113.99')).status
    assert.equal(last, 429)
  })
  test('logout ends the session', async () => {
    const t = await adminLogin('help@oduma.test')
    assert.equal((await call('POST', '/admin/logout', {}, t)).status, 200)
    assert.equal((await call('GET', '/admin/me', undefined, t)).status, 401)
  })
})

describe('approvals', () => {
  test('a verified sign-up appears in the queue and the overview counts it', async () => {
    const l = await landlord('2')
    const q = await call('GET', '/admin/approvals', undefined, S)
    const row = q.body.items.find((x: any) => x.owner_email === l.email)
    assert.ok(row); assert.equal(row.county, 'Nakuru'); assert.equal(row.email_verified, 1); assert.equal(row.phone_verified, 1)
    assert.ok((await call('GET', '/admin/overview', undefined, S)).body.pending_approvals >= 1)
  })
  test('approve starts the trial, unlocks messaging, tells the landlord and is audited', async () => {
    const l = await landlord('3'); const id = await orgIdOf(l.email)
    assert.equal((await call('POST', '/notify/bills', { bill_ids: [1], channel: 'sms', kind: 'bill' }, l.token)).status, 403)
    const r = await call('POST', `/admin/orgs/${id}/approve`, {}, S); assert.equal(r.status, 200)
    const me = (await call('GET', '/auth/me', undefined, l.token)).body.org
    assert.equal(me.status, 'trial'); assert.ok(me.trial_ends_at > new Date().toISOString())
    assert.notEqual((await call('POST', '/notify/bills', { bill_ids: [1], channel: 'sms', kind: 'bill' }, l.token)).status, 403)
    const msg = await env.CONTROL.prepare("SELECT body FROM outbox WHERE template = 'org.approved' AND recipient = ?").bind(l.email).first<any>()
    assert.match(msg.body, /approved/)
    const log = await call('GET', `/admin/orgs/${id}`, undefined, S)
    assert.ok(log.body.history.some((h: any) => h.action === 'org.approved' && JSON.parse(h.detail).after === 'trial'))
  })
  test('approving twice is refused', async () => {
    const id = await orgIdOf('l3@example.test')
    assert.equal((await call('POST', `/admin/orgs/${id}/approve`, {}, S)).status, 409)
  })
  test('reject needs a reason, locks the landlord out and tells them why', async () => {
    const l = await landlord('4'); const id = await orgIdOf(l.email)
    assert.equal((await call('POST', `/admin/orgs/${id}/reject`, { reason: 'no' }, S)).status, 400)
    assert.equal((await call('POST', `/admin/orgs/${id}/reject`, { reason: 'Could not confirm the property exists' }, S)).status, 200)
    assert.equal((await call('GET', '/building', undefined, l.token)).status, 403)
    assert.match((await env.CONTROL.prepare("SELECT body FROM outbox WHERE template = 'org.rejected' AND recipient = ?").bind(l.email).first<any>()).body, /Could not confirm/)
  })
  test('request more information keeps the account waiting and records the question', async () => {
    const l = await landlord('5'); const id = await orgIdOf(l.email)
    assert.equal((await call('POST', `/admin/orgs/${id}/request-info`, { message: 'Please send a photo of the building' }, SUP)).status, 200)
    const o = (await call('GET', `/admin/orgs/${id}`, undefined, S)).body.org
    assert.equal(o.status, 'pending_approval'); assert.match(o.info_requested, /photo/)
  })
})

describe('suspend and reactivate', () => {
  test('suspending needs a reason, blocks the landlord immediately and shows them the reason', async () => {
    const l = await landlord('6'); const id = await orgIdOf(l.email)
    await call('POST', `/admin/orgs/${id}/approve`, {}, S)
    assert.equal((await call('POST', `/admin/orgs/${id}/suspend`, { reason: '' }, S)).status, 400)
    assert.equal((await call('POST', `/admin/orgs/${id}/suspend`, { reason: 'Unpaid and unreachable' }, S)).status, 200)
    const r = await call('GET', '/building', undefined, l.token)
    assert.equal(r.status, 403); assert.match(r.body.error, /Unpaid and unreachable/)
    assert.equal((await call('GET', '/auth/me', undefined, l.token)).body.org.status_reason, 'Unpaid and unreachable')
  })
  test('reactivating restores the previous status, not a blanket "active"', async () => {
    const id = await orgIdOf('l6@example.test')
    assert.equal((await call('POST', `/admin/orgs/${id}/reactivate`, { reason: 'Paid in full' }, S)).status, 200)
    assert.equal((await call('GET', '/admin/orgs/' + id, undefined, S)).body.org.status, 'trial')
    assert.equal((await call('POST', `/admin/orgs/${id}/reactivate`, { reason: 'again again' }, S)).status, 409)
  })
  test('extend trial adds days and records why', async () => {
    const id = await orgIdOf('l6@example.test')
    const before = (await env.CONTROL.prepare('SELECT trial_ends_at t FROM orgs WHERE id = ?').bind(id).first<any>()).t
    const r = await call('POST', `/admin/orgs/${id}/extend-trial`, { days: 7, reason: 'Waiting for M-Pesa approval' }, S)
    assert.equal(r.status, 200); assert.ok(r.body.trial_ends_at > before)
  })
})

describe('roles and audit', () => {
  test('support cannot approve or suspend; finance cannot write', async () => {
    const id = await orgIdOf('l6@example.test')
    assert.equal((await call('POST', `/admin/orgs/${id}/suspend`, { reason: 'trying it' }, SUP)).status, 403)
    assert.equal((await call('POST', `/admin/orgs/${id}/approve`, {}, SUP)).status, 403)
    assert.equal((await call('POST', `/admin/orgs/${id}/notes`, { note: 'hi' }, FIN)).status, 403)
    assert.equal((await call('GET', '/admin/overview', undefined, FIN)).status, 200)
    assert.equal((await call('GET', '/admin/audit', undefined, SUP)).status, 403)
  })
  test('support can add notes and read accounts', async () => {
    const id = await orgIdOf('l6@example.test')
    assert.equal((await call('POST', `/admin/orgs/${id}/notes`, { note: 'Called, will pay Friday' }, SUP)).status, 200)
    assert.equal((await call('GET', `/admin/orgs/${id}`, undefined, SUP)).body.notes[0].note, 'Called, will pay Friday')
  })
  test('search and status filter work', async () => {
    assert.equal((await call('GET', '/admin/orgs?q=biz%206', undefined, S)).body.items.length, 1)
    assert.ok((await call('GET', '/admin/orgs?status=rejected', undefined, S)).body.items.every((x: any) => x.status === 'rejected'))
  })
  test('every decision is in the audit log with who, what and before/after', async () => {
    const a = (await call('GET', '/admin/audit', undefined, S)).body.items
    for (const action of ['org.approved', 'org.rejected', 'org.suspended', 'org.reactivated', 'org.trial_extended', 'admin.signed_in']) assert.ok(a.some((x: any) => x.action === action), action)
    const s = a.find((x: any) => x.action === 'org.suspended')
    assert.equal(s.actor_role, 'super_admin'); assert.equal(JSON.parse(s.detail).before, 'trial')
  })
})
