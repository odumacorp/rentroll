import { before, describe, test } from 'node:test'
import assert from 'node:assert/strict'
import app from '../src/index'
import { makeEnv } from './harness'

let env: ReturnType<typeof makeEnv>
const call = (method: string, path: string, body?: unknown, token?: string, extra: Record<string, string> = {}) => callFrom('203.0.113.7', method, path, body, token, extra)
const callFrom = async (ip: string, method: string, path: string, body?: unknown, token?: string, extra: Record<string, string> = {}) => {
  const r = await app.fetch(new Request('http://localhost/api' + path, {
    method, headers: { 'cf-connecting-ip': ip, ...(body ? { 'content-type': 'application/json' } : {}), ...(token ? { authorization: `Bearer ${token}` } : {}), ...extra }, body: body ? JSON.stringify(body) : undefined,
  }), env)
  return { status: r.status, body: (await r.json().catch(() => null)) as any, headers: r.headers }
}
let ipn = 0
const signup = (n: string, over: Record<string, unknown> = {}) => callFrom(`10.0.${++ipn}.1`, 'POST', '/auth/register', {
  name: `Owner ${n}`, business: `Business ${n}`, phone: `0711000${n.padStart(3, '0')}`, email: `owner${n}@example.test`, password: 'correct-horse-9', county: 'Nairobi', units: 10, accept_terms: true, ...over,
})
const setStatus = (email: string, status: string, reason?: string) =>
  env.CONTROL.prepare('UPDATE orgs SET status = ?, status_reason = ? WHERE id = (SELECT m.org_id FROM memberships m JOIN users u ON u.id = m.user_id WHERE u.email = ?)').bind(status, reason ?? null, email).run()
/** Sign up and verify the email (the admin confirms the phone during review): the account then waits for approval. */
async function verified(n: string) {
  const r = await signup(n); assert.equal(r.status, 200, JSON.stringify(r.body))
  const t = r.body.token
  assert.equal((await call('POST', '/auth/verify', { channel: 'email', code: r.body.dev_codes.email }, t)).status, 200)
  return { token: t as string, email: `owner${n}@example.test` }
}

before(() => { env = makeEnv() })

describe('sign-up and verification', () => {
  test('health check works', async () => { assert.equal((await call('GET', '/health')).body.ok, true) })
  test('rejects missing terms, weak password, bad phone', async () => {
    assert.equal((await signup('1', { accept_terms: false })).status, 400)
    assert.equal((await signup('1', { password: 'short' })).status, 400)
    assert.equal((await signup('1', { phone: '12345' })).status, 400)
  })
  test('with the temporary skip switch on, staging lets people in without a code; production never does', async () => {
    const real = { ...env }; let realFetch: typeof fetch | undefined
    ;(env as any).SKIP_EMAIL_VERIFICATION = '1'
    try {
      const r = await signup('90'); assert.equal(r.status, 200, JSON.stringify(r.body))
      assert.deepEqual(r.body.needs, [])
      const me = (await call('GET', '/auth/me', undefined, r.body.token)).body
      assert.equal(me.org.status, 'pending_approval'); assert.equal(me.user.email_verified, true)
      ;(env as any).ENVIRONMENT = 'production'
      realFetch = globalThis.fetch; globalThis.fetch = (async () => new Response('{"success":true}')) as typeof fetch // bot check and breached-password lookup
      ;(env as any).TURNSTILE_SECRET = 'test'
      const p = await signup('91', { turnstile: 'ok' }); assert.equal(p.status, 200)
      assert.deepEqual(p.body.needs, ['email'])
    } finally { if (realFetch) globalThis.fetch = realFetch; Object.assign(env, real); delete (env as any).SKIP_EMAIL_VERIFICATION; delete (env as any).TURNSTILE_SECRET }
  })
  test('new account is locked until the email is verified, then waits for approval', async () => {
    const r = await signup('10'); assert.equal(r.status, 200)
    const t = r.body.token
    let me = (await call('GET', '/auth/me', undefined, t)).body
    assert.equal(me.org.status, 'pending_verification')
    const blocked = await call('GET', '/building', undefined, t)
    assert.equal(blocked.status, 403); assert.equal(blocked.body.code, 'pending_verification')
    assert.equal((await call('POST', '/auth/verify', { channel: 'email', code: '000000' }, t)).status, 400)
    assert.equal((await call('POST', '/auth/verify', { channel: 'email', code: r.body.dev_codes.email }, t)).status, 200)
    me = (await call('GET', '/auth/me', undefined, t)).body
    assert.equal(me.org.status, 'pending_approval')
    assert.equal(me.org.name, 'Business 10')
  })
  test('codes are locked after five wrong tries', async () => {
    const r = await signup('11'); const t = r.body.token
    for (let i = 0; i < 5; i++) await call('POST', '/auth/verify', { channel: 'email', code: '111111' }, t)
    const ok = await call('POST', '/auth/verify', { channel: 'email', code: r.body.dev_codes.email }, t)
    assert.equal(ok.status, 400)
  })
  test('messages are queued as not_sent and never claim to have been delivered', async () => {
    const rows = (await env.CONTROL.prepare("SELECT status, recipient_masked FROM outbox").all()).results
    assert.ok(rows.length > 0)
    assert.ok(rows.every((x: any) => x.status === 'not_sent'))
    assert.ok(rows.some((x: any) => /\*\*\*/.test(x.recipient_masked)))
  })
  test('duplicate email is refused', async () => { assert.equal((await signup('10')).status, 409) })
})

describe('browser-style requests', () => {
  test('reads that carry a JSON content type but no body still work (browsers send this on every call)', async () => {
    const r = await signup('95'); const t = r.body.token
    await call('POST', '/auth/verify', { channel: 'email', code: r.body.dev_codes.email }, t)
    await setStatus('owner95@example.test', 'active')
    const json = { 'content-type': 'application/json' }
    for (const path of ['/building', '/buildings', '/dashboard']) assert.equal((await call('GET', path, undefined, t, json)).status, 200, path)
    // a write with a broken body is still refused
    const bad = await app.fetch(new Request('http://localhost/api/buildings', { method: 'POST', headers: { 'cf-connecting-ip': '203.0.113.7', authorization: `Bearer ${t}`, ...json }, body: '{nope' }), env)
    assert.equal(bad.status >= 400 && bad.status < 500, true)
  })
})

describe('login and sessions', () => {
  test('sign in with email, phone number or business name; wrong or ambiguous names are refused', async () => {
    const pw = 'correct-horse-9'
    for (const identifier of ['owner10@example.test', '0711000010', '+254 711 000 010', 'Business 10', 'business 10']) {
      const r = await callFrom(`10.7.${++ipn}.1`, 'POST', '/auth/login', { identifier, password: pw })
      assert.equal(r.status, 200, identifier); assert.ok(r.body.token)
    }
    assert.equal((await callFrom(`10.7.${++ipn}.1`, 'POST', '/auth/login', { identifier: '0711000010', password: 'wrong-password-1' })).status, 401)
    assert.equal((await callFrom(`10.7.${++ipn}.1`, 'POST', '/auth/login', { identifier: 'No Such Business', password: pw })).status, 401)
    // two businesses with the same name: refuse to guess
    await signup('80', { business: 'Twin Plaza' }); await signup('81', { business: 'Twin Plaza' })
    assert.equal((await callFrom(`10.7.${++ipn}.1`, 'POST', '/auth/login', { identifier: 'Twin Plaza', password: pw })).status, 401)
  })
  test('wrong password and unknown email give the same answer', async () => {
    const a = await call('POST', '/auth/login', { email: 'owner10@example.test', password: 'nope-nope-nope' })
    const b = await call('POST', '/auth/login', { email: 'nobody@example.test', password: 'nope-nope-nope' })
    assert.equal(a.status, 401); assert.equal(b.status, 401); assert.deepEqual(a.body, b.body)
  })
  test('login works, logout revokes the session', async () => {
    const l = await call('POST', '/auth/login', { email: 'owner10@example.test', password: 'correct-horse-9' }); assert.equal(l.status, 200)
    assert.equal((await call('GET', '/auth/me', undefined, l.body.token)).status, 200)
    await call('POST', '/auth/logout', {}, l.body.token)
    assert.equal((await call('GET', '/auth/me', undefined, l.body.token)).status, 401)
  })
  test('changing the password signs out other devices', async () => {
    const a = (await call('POST', '/auth/login', { email: 'owner11@example.test', password: 'correct-horse-9' })).body.token
    const b = (await call('POST', '/auth/login', { email: 'owner11@example.test', password: 'correct-horse-9' })).body.token
    assert.equal((await call('POST', '/auth/password', { current: 'correct-horse-9', next: 'another-long-pass-1' }, a)).status, 200)
    assert.equal((await call('GET', '/auth/me', undefined, a)).status, 200)
    assert.equal((await call('GET', '/auth/me', undefined, b)).status, 401)
  })
  test('repeated failures are rate limited', async () => {
    let last = 0
    for (let i = 0; i < 10; i++) last = (await call('POST', '/auth/login', { email: 'victim@example.test', password: 'wrong-wrong-1' })).status
    assert.equal(last, 429)
  })
  test('garbage tokens are rejected', async () => {
    assert.equal((await call('GET', '/building', undefined, 'garbage')).status, 401)
    assert.equal((await call('GET', '/building')).status, 401)
  })
})

describe('account status is enforced on the server', () => {
  let t = '', email = ''
  before(async () => { ({ token: t, email } = await verified('20')) })
  test('while waiting for approval: can set up, cannot message tenants or collect payments', async () => {
    assert.equal((await call('GET', '/building', undefined, t)).status, 200)
    assert.equal((await call('POST', '/units', { kind: 'apartment', count: 3, floor: 0 }, t)).status, 200)
    const n = await call('POST', '/notify/bills', { bill_ids: [1], channel: 'sms', kind: 'bill' }, t)
    assert.equal(n.status, 403); assert.equal(n.body.code, 'pending_approval')
    assert.equal((await call('POST', '/mpesa/stk', { bill_id: 1 }, t)).status, 403)
  })
  test('trial: messaging is no longer blocked by status', async () => {
    await setStatus(email, 'trial')
    assert.notEqual((await call('POST', '/notify/bills', { bill_ids: [1], channel: 'sms', kind: 'bill' }, t)).status, 403)
  })
  test('read_only: can view, cannot change', async () => {
    await setStatus(email, 'read_only')
    assert.equal((await call('GET', '/building', undefined, t)).status, 200)
    const w = await call('POST', '/units', { kind: 'apartment', count: 1, floor: 0 }, t)
    assert.equal(w.status, 403); assert.equal(w.body.code, 'read_only')
  })
  test('suspended: sees only the reason', async () => {
    await setStatus(email, 'suspended', 'Chargeback dispute')
    const r = await call('GET', '/building', undefined, t)
    assert.equal(r.status, 403); assert.match(r.body.error, /Chargeback dispute/)
    assert.equal((await call('GET', '/auth/me', undefined, t)).body.org.status_reason, 'Chargeback dispute')
  })
  test('reactivating restores access immediately', async () => {
    await setStatus(email, 'active')
    assert.equal((await call('POST', '/units', { kind: 'apartment', count: 1, floor: 0 }, t)).status, 200)
  })
  test('rejected and closed accounts are locked out', async () => {
    await setStatus(email, 'rejected'); assert.equal((await call('GET', '/building', undefined, t)).status, 403)
    await setStatus(email, 'closed'); assert.equal((await call('GET', '/building', undefined, t)).status, 403)
    await setStatus(email, 'active')
  })
})

describe('organisation isolation', () => {
  let A = '', B = '', aBuilding = 0
  before(async () => {
    A = (await verified('30')).token; B = (await verified('31')).token
    await setStatus('owner30@example.test', 'active'); await setStatus('owner31@example.test', 'active')
    assert.equal((await call('POST', '/units', { kind: 'apartment', count: 5, floor: 0 }, A)).status, 200)
    aBuilding = (await call('GET', '/building', undefined, A)).body.building.id
  })
  test('each organisation has its own database', async () => {
    await call('GET', '/building', undefined, B)
    assert.ok(env.ORG.stores.size >= 3)
    const [a, b] = [...env.ORG.stores.values()].slice(-2)
    assert.notEqual(a, b)
  })
  test("B sees none of A's units, and A sees them", async () => {
    assert.equal((await call('GET', '/building', undefined, A)).body.units.length, 5)
    assert.equal((await call('GET', '/building', undefined, B)).body.units.length, 0)
  })
  test("B cannot reach A's unit by id, bill, tenant or photo", async () => {
    const unit = (await call('GET', '/building', undefined, A)).body.units[0]
    assert.equal((await call('GET', `/units/${unit.id}`, undefined, B)).status, 404)
    assert.equal((await call('POST', '/payments', { unit_id: unit.id, amount: 100, method: 'cash' }, B)).status, 404)
    assert.equal((await call('GET', '/bills/1/pdf', undefined, B)).status, 404)
    assert.equal((await call('GET', '/tenants?scope=all', undefined, B)).body.length, 0)
  })
  test("B cannot pick A's building with X-Building-Id, and forged x-rr headers change nothing", async () => {
    const r = await call('GET', '/building', undefined, B, { 'x-building-id': String(aBuilding + 1000) })
    assert.equal(r.status, 403)
    const spoof = await call('GET', '/building', undefined, B, { 'x-rr-user-email': 'owner30@example.test', 'x-rr-org-name': 'Business 30', 'x-rr-org-id': 'x' })
    assert.equal(spoof.body.units.length, 0)
  })
  test('interleaved requests from two organisations never mix', async () => {
    const jobs = Array.from({ length: 20 }, (_, i) => call('GET', '/building', undefined, i % 2 ? A : B).then((r) => [i % 2 ? 5 : 0, r.body.units.length]))
    for (const [want, got] of await Promise.all(jobs)) assert.equal(got, want)
  })
  test('the organisation database cannot be used without a session context', async () => {
    const { currentOrg } = await import('../src/shims/do-sqlite')
    const { db } = await import('../../server/src/db')
    assert.equal(currentOrg.getStore(), undefined)
    assert.throws(() => db.prepare('SELECT 1').get(), /No organisation database/)
  })
})

describe('roles', () => {
  test('accountants and caretakers cannot change property data', async () => {
    const owner = await verified('40'); await setStatus(owner.email, 'active')
    const orgId = (await env.CONTROL.prepare('SELECT org_id FROM memberships m JOIN users u ON u.id = m.user_id WHERE u.email = ?').bind(owner.email).first()).org_id
    for (const role of ['accountant', 'caretaker']) {
      const email = `${role}@example.test`
      const r = await signup(role === 'accountant' ? '41' : '42', { email })
      await env.CONTROL.batch([
        env.CONTROL.prepare('DELETE FROM memberships WHERE user_id = (SELECT id FROM users WHERE email = ?)').bind(email),
        env.CONTROL.prepare('INSERT INTO memberships (org_id, user_id, role) SELECT ?, id, ? FROM users WHERE email = ?').bind(orgId, role, email),
      ])
      const t = r.body.token
      assert.equal((await call('GET', '/building', undefined, t)).status, 200)
      assert.equal((await call('POST', '/units', { kind: 'apartment', count: 1, floor: 0 }, t)).status, 403)
    }
  })
})

describe('audit log', () => {
  test('is append-only', async () => {
    assert.ok((await env.CONTROL.prepare('SELECT COUNT(*) n FROM audit_log').first()).n > 0)
    await assert.rejects(() => env.CONTROL.prepare("UPDATE audit_log SET action = 'x'").run(), /append-only/)
    await assert.rejects(() => env.CONTROL.prepare('DELETE FROM audit_log').run(), /append-only/)
  })
})

describe('one-time database copy (staging only)', () => {
  const post = (orgId: string, token: string | undefined, body: unknown) => call('POST', `/__restore/${orgId}`, body, token)
  test('is off unless a temporary token is set, wrong tokens are refused, and it only fills an empty organisation', async () => {
    const r = await signup('96'); assert.equal(r.status, 200)
    const orgId = (await env.CONTROL.prepare('SELECT m.org_id id FROM memberships m JOIN users u ON u.id = m.user_id WHERE u.email = ?').bind('owner96@example.test').first<any>()).id
    assert.equal((await post(orgId, 'anything', { step: 'begin' })).status, 404) // switch is off
    ;(env as any).RESTORE_TOKEN = 'temporary-token'
    try {
      assert.equal((await post(orgId, 'wrong', { step: 'begin' })).status, 401)
      assert.equal((await post(orgId, undefined, { step: 'begin' })).status, 401)
      assert.equal((await post('no-such-org', 'temporary-token', { step: 'begin' })).status, 404)
      assert.equal((await post(orgId, 'temporary-token', { step: 'begin', name: 'Owner', email: 'o@example.test' })).status, 200)
      assert.equal((await post(orgId, 'temporary-token', { step: 'rows', table: 'sqlite_master', rows: [{ a: 1 }] })).status, 400)
      assert.equal((await post(orgId, 'temporary-token', { step: 'rows', table: 'units', rows: [{ 'id) VALUES (1); DROP TABLE units; --': 1 }] })).status, 400) // bad column names are refused
      const b = await post(orgId, 'temporary-token', { step: 'rows', table: 'buildings', rows: [{ id: 7, landlord_id: 99, name: 'Copied Court' }] })
      assert.equal(b.status, 200, JSON.stringify(b.body))
      const u = await post(orgId, 'temporary-token', { step: 'rows', table: 'units', rows: [{ id: 11, building_id: 7, label: 'A1', floor: 1, position: 1, type: '1BR', price: 5000 }] })
      assert.equal(u.status, 200, JSON.stringify(u.body))
      const end = await post(orgId, 'temporary-token', { step: 'end' })
      assert.equal(end.body.counts.buildings, 1); assert.equal(end.body.counts.units, 1)
      assert.equal((await post(orgId, 'temporary-token', { step: 'begin' })).status, 409) // no longer empty
    } finally { delete (env as any).RESTORE_TOKEN }
  })
})

describe('tenant statements', () => {
  let A = '', B = '', tenantId = 0, unitId = 0
  const raw = async (path: string, token: string) => {
    const r = await app.fetch(new Request('http://localhost/api' + path, { headers: { 'cf-connecting-ip': '203.0.113.9', authorization: `Bearer ${token}` } }), env)
    return { status: r.status, type: r.headers.get('content-type') ?? '', bytes: new Uint8Array(await r.arrayBuffer()) }
  }
  before(async () => {
    A = (await verified('97')).token; B = (await verified('98')).token
    await setStatus('owner97@example.test', 'active'); await setStatus('owner98@example.test', 'active')
    assert.equal((await call('POST', '/units', { kind: 'apartment', count: 1, floor: 0 }, A)).status, 200)
    unitId = (await call('GET', '/building', undefined, A)).body.units[0].id
    const lease = await call('POST', `/units/${unitId}/lease`, { tenant: { name: 'Statement Tenant', phone: '+254 712 345 678' }, start_date: '2026-01-01', monthly_rent: 10000, deposit: 0 }, A)
    assert.equal(lease.status, 200, JSON.stringify(lease.body))
    tenantId = (await call('GET', '/tenants?scope=all', undefined, A)).body[0].id
    const bill = await call('POST', `/units/${unitId}/bills`, { period: '2026-02', issue_date: '2026-02-01', due_date: '2026-02-05', draft: { unit_id: unitId, rent: 10000, water: { mode: 'none' }, electricity: { mode: 'none' }, custom: [] } }, A)
    assert.equal(bill.status, 200, JSON.stringify(bill.body))
    assert.equal((await call('POST', '/payments', { unit_id: unitId, amount: 4000, method: 'cash', paid_at: '2026-02-03' }, A)).status, 200)
  })
  test('the phone typed as +254 is stored in the standard form', async () => {
    assert.equal((await call('GET', '/tenants?scope=all', undefined, A)).body[0].phone, '254712345678')
  })
  test('a statement for the whole history and one for a range both download as PDFs', async () => {
    for (const q of ['', '&from=2026-02-01&to=2026-02-28']) {
      const r = await raw(`/tenants/report.pdf?ids=${tenantId}${q}`, A)
      assert.equal(r.status, 200, new TextDecoder().decode(r.bytes)); assert.match(r.type, /pdf/)
      assert.equal(new TextDecoder().decode(r.bytes.slice(0, 5)), '%PDF-')
    }
  })
  test('bad dates and other landlords\' tenants are refused', async () => {
    assert.equal((await raw(`/tenants/report.pdf?ids=${tenantId}&from=2026-03-01&to=2026-02-01`, A)).status, 400)
    assert.equal((await raw('/tenants/report.pdf?ids=abc', A)).status, 400)
    assert.equal((await raw(`/tenants/report.pdf?ids=${tenantId}`, B)).status, 404)
  })
  test('an invalid phone number is refused when adding a tenant', async () => {
    assert.equal((await call('POST', '/tenants', { name: 'Bad Phone', phone: '070555555' }, A)).status, 400)
    assert.equal((await call('POST', '/tenants', { name: 'Good Phone', phone: '0155 123 456' }, A)).status, 200)
  })
})
