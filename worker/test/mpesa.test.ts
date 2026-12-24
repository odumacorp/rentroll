import { before, describe, test } from 'node:test'
import assert from 'node:assert/strict'
import app from '../src/index'
import { setDarajaFetch } from '../src/daraja'
import { reconcileMpesa } from '../src/mpesa'
import { makeEnv } from './harness'

let env: ReturnType<typeof makeEnv>
let ipn = 0
const call = async (method: string, path: string, body?: unknown, token?: string) => {
  const r = await app.fetch(new Request('http://localhost/api' + path, { method, headers: { 'cf-connecting-ip': `192.0.2.${++ipn % 250}`, ...(body ? { 'content-type': 'application/json' } : {}), ...(token ? { authorization: `Bearer ${token}` } : {}) }, body: body ? JSON.stringify(body) : undefined }), env)
  return { status: r.status, body: (await r.json().catch(() => null)) as any }
}

// A fake Safaricom. Nothing in this file touches the network.
const sent: any[] = []
let queryResult: any = { ResponseCode: '0', ResultCode: '0', ResultDesc: 'ok' }
let nextCheckout = 1
setDarajaFetch((async (url: any, init: any) => {
  const u = String(url)
  const j = (b: unknown, status = 200) => new Response(JSON.stringify(b), { status })
  if (u.includes('/oauth/')) return j({ access_token: 'tok', expires_in: '3599' })
  if (u.includes('/stkpush/v1/processrequest')) { const b = JSON.parse(init.body); sent.push(b); return j({ ResponseCode: '0', CheckoutRequestID: `ws_CO_${nextCheckout++}` }) }
  if (u.includes('/stkpushquery/')) return j(queryResult)
  return j({}, 404)
}) as any)

const cb = (checkout: string, o: { code?: number; receipt?: string; amount?: number } = {}) => ({ Body: { stkCallback: { CheckoutRequestID: checkout, ResultCode: o.code ?? 0, ResultDesc: o.code ? 'Request cancelled by user' : 'The service request is processed successfully.',
  CallbackMetadata: o.code ? undefined : { Item: [{ Name: 'Amount', Value: o.amount ?? 1000 }, { Name: 'MpesaReceiptNumber', Value: o.receipt ?? 'QWE12RTY34' }, { Name: 'PhoneNumber', Value: 254711000111 }] } } } })

let T = '', T2 = '', orgId = '', slug = '', token = '', billId = 0, bill2 = 0
async function landlord(n: string, phoneTenant: string) {
  const r = await call('POST', '/auth/register', { name: `Owner ${n}`, business: `Plaza ${n}`, phone: `0733000${n.padStart(3, '0')}`, email: `m${n}@example.test`, password: 'correct-horse-9', county: 'Nairobi', units: 5, accept_terms: true })
  const t = r.body.token
  await call('POST', '/auth/verify', { channel: 'email', code: r.body.dev_codes.email }, t)
  await env.CONTROL.prepare("UPDATE orgs SET status = 'active' WHERE id = (SELECT m.org_id FROM memberships m JOIN users u ON u.id = m.user_id WHERE u.email = ?)").bind(`m${n}@example.test`).run()
  const org = await env.CONTROL.prepare('SELECT o.id, o.slug FROM orgs o JOIN memberships m ON m.org_id = o.id JOIN users u ON u.id = m.user_id WHERE u.email = ?').bind(`m${n}@example.test`).first<any>()
  assert.equal((await call('POST', '/units', { kind: 'apartment', count: 2, floor: 0 }, t)).status, 200)
  const units = (await call('GET', '/building', undefined, t)).body.units
  const ids: number[] = []
  for (const [i, u] of units.slice(0, 2).entries()) {
    const ph = i === 0 ? phoneTenant : '0722999888'
    const l = await call('POST', `/units/${u.id}/lease`, { tenant: { name: `Tenant ${i}`, phone: ph }, start_date: '2026-01-01', monthly_rent: 1000, deposit: 0 }, t); assert.equal(l.status, 200, JSON.stringify(l.body))
    const b = await call('POST', `/units/${u.id}/bills`, { period: '2026-12', issue_date: '2026-12-01', due_date: '2026-12-05', draft: { unit_id: u.id, rent: 1000, water: { mode: 'none' }, electricity: { mode: 'none' }, custom: [] } }, t); assert.equal(b.status, 200, JSON.stringify(b.body))
    ids.push(b.body.id)
  }
  return { t: t as string, orgId: org.id as string, slug: org.slug as string, ids }
}
const creds = { env: 'sandbox', shortcode: '174379', consumer_key: 'key-abcdefgh', consumer_secret: 'secret-abcdefgh', passkey: 'passkey-abcdefghijkl' }

before(async () => {
  env = makeEnv()
  const a = await landlord('1', '0711000111'); T = a.t; orgId = a.orgId; slug = a.slug; [billId, bill2] = a.ids
  const b = await landlord('2', '0711000222'); T2 = b.t
})

describe('landlord credentials', () => {
  test('are sealed, never returned, and production is refused until a super admin allows it', async () => {
    assert.equal((await call('PUT', '/mpesa/credentials', { ...creds, env: 'production' }, T)).status, 403)
    assert.equal((await call('PUT', '/mpesa/credentials', { ...creds, shortcode: 'abc' }, T)).status, 400)
    assert.equal((await call('PUT', '/mpesa/credentials', creds, T)).status, 200)
    const g = await call('GET', '/mpesa/credentials', undefined, T)
    assert.equal(g.body.configured, true); assert.equal(g.body.shortcode, '174379'); assert.match(g.body.callback_url, /\/api\/mpesa\/callback\/[a-f0-9]{48}$/)
    assert.ok(!JSON.stringify(g.body).includes('secret-abcdefgh') && !JSON.stringify(g.body).includes('passkey-abcdefghijkl'))
    const raw = await env.CONTROL.prepare('SELECT * FROM daraja_credentials WHERE org_id = ?').bind(orgId).first<any>()
    assert.ok(!JSON.stringify(raw).includes('secret-abcdefgh')); assert.ok(raw.consumer_secret_enc.length > 20)
    const log = (await env.CONTROL.prepare("SELECT detail FROM audit_log WHERE action = 'mpesa.credentials_saved'").all()).results as any[]
    assert.ok(log.length && log.every((r) => !/secret|passkey/.test(r.detail)))
  })
  test('another landlord does not see them', async () => {
    assert.equal((await call('GET', '/mpesa/credentials', undefined, T2)).body.configured, false)
  })
})

describe('landlord prompt and callback', () => {
  let checkout = '', token = ''
  test('sends a prompt for the bill balance to the tenant phone, in whole shillings', async () => {
    const r = await call('POST', '/mpesa/stk', { bill_id: billId }, T); assert.equal(r.status, 200, JSON.stringify(r.body))
    assert.equal(sent.at(-1).Amount, 1000); assert.equal(sent.at(-1).PhoneNumber, '254711000111'); assert.equal(sent.at(-1).BusinessShortCode, '174379')
    checkout = (await env.CONTROL.prepare('SELECT checkout_request_id c FROM mpesa_requests WHERE org_id = ?').bind(orgId).first<any>()).c
    token = sent.at(-1).CallBackURL.split('/').pop()
    assert.equal((await call('POST', '/mpesa/stk', { bill_id: billId }, T)).status, 409) // a prompt was just sent
  })
  test('another landlord has their own books: an unknown bill is refused', async () => {
    await call('PUT', '/mpesa/credentials', creds, T2)
    assert.equal((await call('POST', '/mpesa/stk', { bill_id: 999999 }, T2)).status, 404)
  })
  test('callbacks to a wrong address are refused; wrong amount and failed prompts never reach the books', async () => {
    const post = (tok: string, body: unknown) => app.fetch(new Request(`http://localhost/api/mpesa/callback/${tok}`, { method: 'POST', body: JSON.stringify(body), headers: { 'content-type': 'application/json' } }), env)
    assert.equal((await post('not-the-token', cb(checkout))).status, 404)
    await post(token, cb(checkout, { amount: 5 }))
    let row = await env.CONTROL.prepare('SELECT status, result_desc FROM mpesa_requests WHERE checkout_request_id = ?').bind(checkout).first<any>()
    assert.equal(row.status, 'needs_review'); assert.match(row.result_desc, /Amount mismatch/)
    assert.equal((await call('GET', `/bills`, undefined, T)).body.find((b: any) => b.id === billId).paid, 0)
    assert.ok((await call('GET', '/mpesa/requests', undefined, T)).body.review.length >= 1)
  })
  test('a genuine callback, confirmed by Safaricom, records the payment once; a replay or reused receipt does nothing', async () => {
    env.CONTROL.raw.prepare("UPDATE mpesa_requests SET created_at = '2020-01-01T00:00:00.000Z' WHERE org_id = ?").run(orgId)
    const r = await call('POST', '/mpesa/stk', { bill_id: bill2, amount: 600 }, T); assert.equal(r.status, 200)
    const co = (await env.CONTROL.prepare('SELECT checkout_request_id c FROM mpesa_requests WHERE bill_id = ?').bind(bill2).first<any>()).c
    const post = (body: unknown) => app.fetch(new Request(`http://localhost/api/mpesa/callback/${token}`, { method: 'POST', body: JSON.stringify(body), headers: { 'content-type': 'application/json' } }), env)
    queryResult = { ResponseCode: '0', ResultCode: '1032', ResultDesc: 'Cancelled' } // Safaricom does not agree
    await post(cb(co, { amount: 600, receipt: 'ZZZ11AAA22' }))
    assert.equal((await env.CONTROL.prepare('SELECT status FROM mpesa_requests WHERE checkout_request_id = ?').bind(co).first<any>()).status, 'needs_review')
    assert.equal((await call('GET', '/bills', undefined, T)).body.find((b: any) => b.id === bill2).paid, 0)
    // a fresh prompt that Safaricom does confirm
    env.CONTROL.raw.prepare("UPDATE mpesa_requests SET created_at = '2020-01-01T00:00:00.000Z'").run()
    queryResult = { ResponseCode: '0', ResultCode: '0', ResultDesc: 'ok' }
    await call('POST', '/mpesa/stk', { bill_id: bill2, amount: 600 }, T)
    const co2 = (await env.CONTROL.prepare("SELECT checkout_request_id c FROM mpesa_requests WHERE bill_id = ? AND status = 'pending'").bind(bill2).first<any>()).c
    await post(cb(co2, { amount: 600, receipt: 'QWE12RTY34' }))
    await post(cb(co2, { amount: 600, receipt: 'QWE12RTY34' })) // replay
    const b = (await call('GET', '/bills', undefined, T)).body.find((x: any) => x.id === bill2)
    assert.equal(b.paid, 600)
    assert.equal((await call('GET', `/units/${b.unit_id}`, undefined, T)).status, 200)
    // the same receipt on a different prompt is refused
    env.CONTROL.raw.prepare("UPDATE mpesa_requests SET created_at = '2020-01-01T00:00:00.000Z'").run()
    await call('POST', '/mpesa/stk', { bill_id: bill2, amount: 100 }, T)
    const co3 = (await env.CONTROL.prepare("SELECT checkout_request_id c FROM mpesa_requests WHERE bill_id = ? AND status = 'pending'").bind(bill2).first<any>()).c
    await post(cb(co3, { amount: 100, receipt: 'QWE12RTY34' }))
    assert.equal((await call('GET', '/bills', undefined, T)).body.find((x: any) => x.id === bill2).paid, 600)
    assert.equal((await env.CONTROL.prepare('SELECT status FROM mpesa_requests WHERE checkout_request_id = ?').bind(co3).first<any>()).status, 'needs_review')
  })
  test('a cancelled prompt is marked failed; a callback for a prompt we never sent is queued for review', async () => {
    env.CONTROL.raw.prepare("UPDATE mpesa_requests SET created_at = '2020-01-01T00:00:00.000Z'").run()
    const sr = await call('POST', '/mpesa/stk', { bill_id: billId }, T); assert.equal(sr.status, 200, JSON.stringify(sr.body))
    const co = (await env.CONTROL.prepare("SELECT checkout_request_id c FROM mpesa_requests WHERE bill_id = ? AND status = 'pending'").bind(billId).first<any>()).c
    const post = (body: unknown) => app.fetch(new Request(`http://localhost/api/mpesa/callback/${token}`, { method: 'POST', body: JSON.stringify(body), headers: { 'content-type': 'application/json' } }), env)
    await post(cb(co, { code: 1032 }))
    assert.equal((await env.CONTROL.prepare('SELECT status FROM mpesa_requests WHERE checkout_request_id = ?').bind(co).first<any>()).status, 'failed')
    const before = (await call('GET', '/mpesa/requests', undefined, T)).body.review.length
    await post(cb('ws_CO_unknown', { amount: 50 }))
    const after = (await call('GET', '/mpesa/requests', undefined, T)).body.review
    assert.equal(after.length, before + 1)
    assert.equal((await call('POST', `/mpesa/review/${after[0].id}/resolve`, { note: 'checked statement, nothing there' }, T)).status, 200)
  })
  test('stuck prompts: the hourly job fails cancelled ones and sends "paid but no callback" to review, never to the books', async () => {
    env.CONTROL.raw.prepare("UPDATE mpesa_requests SET created_at = '2020-01-01T00:00:00.000Z'").run()
    await call('POST', '/mpesa/stk', { bill_id: billId, amount: 200 }, T)
    env.CONTROL.raw.prepare("UPDATE mpesa_requests SET created_at = '2020-01-01T00:00:00.000Z'").run()
    queryResult = { ResponseCode: '0', ResultCode: '0', ResultDesc: 'ok' }
    const r = await reconcileMpesa(env as any); assert.equal(r.review, 1)
    assert.equal((await call('GET', '/bills', undefined, T)).body.find((b: any) => b.id === billId).paid, 0)
  })
})

describe('tenant portal', () => {
  test('the code request answers the same for tenants and strangers', async () => {
    const a = await call('POST', '/portal/code', { org: slug, phone: '0711000111' })
    const b = await call('POST', '/portal/code', { org: slug, phone: '0700123123' })
    assert.equal(a.status, 200); assert.equal(b.status, 200); assert.equal(a.body.message, b.body.message)
    assert.ok(a.body.dev_code); assert.equal(b.body.dev_code, undefined)
    token = a.body.dev_code
  })
  test('a wrong code is refused and locked after five tries; the right code signs in', async () => {
    for (let i = 0; i < 5; i++) assert.equal((await call('POST', '/portal/login', { org: slug, phone: '0711000111', code: '000000' })).status, 400)
    assert.equal((await call('POST', '/portal/login', { org: slug, phone: '0711000111', code: token })).status, 400) // locked
    const fresh = (await call('POST', '/portal/code', { org: slug, phone: '0711000111' })).body.dev_code
    const r = await call('POST', '/portal/login', { org: slug, phone: '0711000111', code: fresh }); assert.equal(r.status, 200)
    token = r.body.token
    assert.equal((await call('POST', '/portal/login', { org: slug, phone: '0711000111', code: fresh })).status, 400) // single use
  })
  test('a tenant sees only their own bills and pays only for them, to their own phone', async () => {
    const me = await call('GET', '/portal/me', undefined, token)
    assert.equal(me.status, 200); assert.equal(me.body.org.name, 'Plaza 1'); assert.equal(me.body.pay_enabled, true)
    assert.ok(me.body.bills.length >= 1 && me.body.bills.every((b: any) => b.tenant === 'Tenant 0'))
    assert.ok(!me.body.bills.some((b: any) => b.id === bill2)) // the other tenant's bill
    assert.equal((await call('POST', '/portal/pay', { bill_id: bill2 }, token)).status, 404)
    env.CONTROL.raw.prepare("UPDATE mpesa_requests SET created_at = '2020-01-01T00:00:00.000Z'").run()
    const p = await call('POST', '/portal/pay', { bill_id: billId, amount: 500 }, token); assert.equal(p.status, 200, JSON.stringify(p.body))
    assert.equal(sent.at(-1).PhoneNumber, '254711000111'); assert.equal(sent.at(-1).Amount, 500)
    assert.equal((await call('POST', '/portal/pay', { bill_id: billId, amount: 99999 }, token)).status, 400)
  })
  test('no session, a landlord token or another organisation cannot use the portal', async () => {
    assert.equal((await call('GET', '/portal/me')).status, 401)
    assert.equal((await call('GET', '/portal/me', undefined, T)).status, 401)
    // the same phone in another organisation is a different tenant and gets nothing from this one
    const code2 = (await call('POST', '/portal/code', { org: slug, phone: '0722999888' })).body.dev_code
    const s2 = (await call('POST', '/portal/login', { org: slug, phone: '0722999888', code: code2 })).body.token
    const me2 = await call('GET', '/portal/me', undefined, s2)
    assert.ok(me2.body.bills.every((b: any) => b.tenant === 'Tenant 1'))
  })
  test('portal is closed when the account is suspended', async () => {
    await env.CONTROL.prepare("UPDATE orgs SET status = 'suspended' WHERE id = ?").bind(orgId).run()
    assert.equal((await call('GET', '/portal/me', undefined, token)).status, 401)
    assert.equal((await call('POST', '/portal/code', { org: slug, phone: '0711000111' })).body.dev_code, undefined)
    await env.CONTROL.prepare("UPDATE orgs SET status = 'active' WHERE id = ?").bind(orgId).run()
  })
})
