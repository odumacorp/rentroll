import { before, describe, test } from 'node:test'
import assert from 'node:assert/strict'
import app from '../src/index'
import { hashPassword, randomHex } from '../src/crypto'
import { totpAt } from '../src/totp'
import { makeEnv } from './harness'
import { runRenewals } from '../src/renewals'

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
  return { token: t as string, email: `l${n}@example.test` }
}
const UNITS = { single_room: 4, bedsitter: 6, br1: 2 }
const detailsFor = (n: string) => ({ business: `Biz ${n}`, county: 'Nakuru', town: 'Nakuru Town', role: 'landlord', properties: [{ name: 'Main block', area: 'Milimani', units: UNITS }] })
/** A landlord with a submitted application (12 units), waiting in the queue. */
async function applicant(n: string) {
  const l = await landlord(n)
  assert.equal((await call('PUT', '/application', { details: detailsFor(n) }, l.token)).status, 200)
  assert.equal((await call('PUT', '/application', { needs: { plan: 'growth', period: 'monthly', modules: ['water'] } }, l.token)).status, 200)
  const r = await call('POST', '/application/submit', {}, l.token); assert.equal(r.status, 200, JSON.stringify(r.body))
  return { ...l, ref: r.body.application.ref as string, appId: r.body.application.id as string }
}
const appIdOf = async (email: string) => (await env.CONTROL.prepare('SELECT a.id FROM applications a JOIN users u ON u.id = a.user_id WHERE u.email = ?').bind(email).first<any>()).id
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
    const l = await applicant('2')
    const q = await call('GET', '/admin/applications', undefined, S)
    const row = q.body.items.find((x: any) => x.owner_email === l.email)
    assert.ok(row); assert.equal(row.county, 'Nakuru'); assert.equal(row.email_verified, 1); assert.equal(row.total_units, 12); assert.equal(row.ref, l.ref)
    assert.equal(row.recommendation.plan_id, 'per_unit'); assert.equal(row.recommendation.amount, 600)
    assert.ok((await call('GET', '/admin/overview', undefined, S)).body.pending_approvals >= 1)
  })
  test('approve starts the trial, unlocks messaging, tells the landlord and is audited', async () => {
    const l = await applicant('3'); const id = await orgIdOf(l.email)
    assert.equal((await call('POST', '/notify/bills', { bill_ids: [1], channel: 'sms', kind: 'bill' }, l.token)).status, 403)
    const r = await call('POST', `/admin/applications/${l.appId}/approve`, { mode: 'trial' }, S); assert.equal(r.status, 200, JSON.stringify(r.body))
    const me = (await call('GET', '/auth/me', undefined, l.token)).body.org
    assert.equal(me.status, 'trial'); assert.ok(me.trial_ends_at > new Date().toISOString())
    const bld = (await call('GET', '/building', undefined, l.token)).body // 4 single rooms + 6 bedsitters + 2 one-bedrooms from the application
    assert.equal(bld.units.length, 12); assert.equal(bld.units.filter((u: any) => u.type === 'Bedsitter').length, 6); assert.equal(bld.building.name, 'Main block')
    assert.notEqual((await call('POST', '/notify/bills', { bill_ids: [1], channel: 'sms', kind: 'bill' }, l.token)).status, 403)
    const msg = await env.CONTROL.prepare("SELECT body FROM outbox WHERE template = 'application.approved' AND recipient = ?").bind(l.email).first<any>()
    assert.match(msg.body, /approved/)
    const log = await call('GET', `/admin/orgs/${id}`, undefined, S)
    assert.ok(log.body.history.some((h: any) => h.action === 'application.approved' && JSON.parse(h.detail).after === 'trial'))
  })
  test('approving twice is refused', async () => {
    const aid = await appIdOf('l3@example.test')
    assert.equal((await call('POST', `/admin/applications/${aid}/approve`, { mode: 'trial' }, S)).status, 409)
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
    const l = await applicant('6'); const id = await orgIdOf(l.email)
    await call('POST', `/admin/applications/${l.appId}/approve`, { mode: 'trial' }, S)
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
    assert.equal((await call('POST', `/admin/applications/${await appIdOf('l6@example.test')}/approve`, { mode: 'trial' }, SUP)).status, 403)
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
    for (const action of ['application.approved', 'org.rejected', 'org.suspended', 'org.reactivated', 'org.trial_extended', 'admin.signed_in']) assert.ok(a.some((x: any) => x.action === action), action)
    const s = a.find((x: any) => x.action === 'org.suspended')
    assert.equal(s.actor_role, 'super_admin'); assert.equal(JSON.parse(s.detail).before, 'trial')
  })
})


describe('manual subscription payments', () => {
  let l: Awaited<ReturnType<typeof applicant>>, invId = '', invNo = '', payId = ''
  const TOTP = async () => totpAt(await unsealFor('boss@oduma.test'))
  test('payment details can only be changed by a super admin who re-enters a current code, and it alerts', async () => {
    const d = { mpesa_number: '0700000000', till_or_paybill: '', registered_name: 'Oduma Corp', instructions: '' }
    assert.equal((await call('PUT', '/admin/settings/payment-details', { details: d, totp: '000000' }, S)).status, 400)
    assert.equal((await call('PUT', '/admin/settings/payment-details', { details: d, totp: await TOTP() }, FIN)).status, 403)
    await call('PUT', '/admin/settings/notify-email', { email: 'alerts@oduma.test', totp: await TOTP() }, S)
    const r = await call('PUT', '/admin/settings/payment-details', { details: d, totp: await TOTP() }, S); assert.equal(r.status, 200, JSON.stringify(r.body))
    assert.ok(await env.CONTROL.prepare("SELECT 1 x FROM outbox WHERE template = 'settings.payment_details_changed' AND recipient = 'alerts@oduma.test'").first())
  })
  test('application submit emails the admin and the applicant and issues a reference', async () => {
    l = await applicant('20')
    assert.match(l.ref, /^RR-\d{4}-\d{4}$/)
    assert.ok(await env.CONTROL.prepare("SELECT 1 x FROM outbox WHERE template = 'application.new' AND recipient = 'alerts@oduma.test'").first())
    assert.ok(await env.CONTROL.prepare("SELECT 1 x FROM outbox WHERE template = 'application.received' AND recipient = ?").bind(l.email).first())
    assert.equal((await call('POST', '/application/submit', {}, l.token)).status, 409)
  })
  test('the applicant can edit while waiting; the Free plan is refused above 3 units', async () => {
    assert.equal((await call('PUT', '/application', { needs: { plan: 'starter', period: 'monthly' } }, l.token)).status, 200)
    assert.equal((await call('POST', `/admin/applications/${l.appId}/approve`, { mode: 'free' }, S)).status, 400)
  })
  test('approving with payment creates an invoice, locks messaging, and the server prices it', async () => {
    const pre = await call('POST', `/admin/applications/${l.appId}/preview`, { mode: 'request_payment', plan: 'starter' }, S)
    assert.equal(pre.status, 200); assert.equal(pre.body.amount, 1200); assert.match(pre.body.message, /0700000000/)
    const r = await call('POST', `/admin/applications/${l.appId}/approve`, { mode: 'request_payment', plan: 'starter' }, S); assert.equal(r.status, 200, JSON.stringify(r.body))
    assert.equal(r.body.status, 'awaiting_payment'); assert.equal(r.body.invoice.amount_due, 1200)
    assert.equal((await call('GET', '/auth/me', undefined, l.token)).body.org.status, 'awaiting_payment')
    assert.equal((await call('POST', '/notify/bills', { bill_ids: [1], channel: 'sms', kind: 'bill' }, l.token)).status, 403)
    assert.notEqual((await call('GET', '/building', undefined, l.token)).status, 403) // setup continues
    const sub = (await call('GET', '/subscription', undefined, l.token)).body
    assert.equal(sub.payment_details.mpesa_number, '0700000000'); invId = sub.invoices[0].id; invNo = sub.invoices[0].number
  })
  test('"I have paid" is only a submission: nothing is activated by a code alone', async () => {
    const bad = await call('POST', `/invoices/${invId}/paid`, { code: 'short', amount: 1200, phone: '0722000020', paid_on: '2026-12-20' }, l.token); assert.equal(bad.status, 400)
    const r = await call('POST', `/invoices/${invId}/paid`, { code: 'sa12bc34de', amount: 1000, phone: '0722000020', paid_on: '2026-12-20' }, l.token); assert.equal(r.status, 200)
    assert.equal((await call('GET', '/auth/me', undefined, l.token)).body.org.status, 'awaiting_payment')
    assert.ok(await env.CONTROL.prepare("SELECT 1 x FROM outbox WHERE template = 'payment.submitted'").first())
  })
  test('a code can be used once, and another landlord cannot pay my invoice', async () => {
    assert.equal((await call('POST', `/invoices/${invId}/paid`, { code: 'SA12BC34DE', amount: 1200, phone: '0722000020', paid_on: '2026-12-20' }, l.token)).status, 409)
    const other = await landlord('21')
    assert.equal((await call('POST', `/invoices/${invId}/paid`, { code: 'ZZ12BC34DE', amount: 1200, phone: '0722000021', paid_on: '2026-12-20' }, other.token)).status, 404)
  })
  test('the confirm queue shows the amount mismatch; finance cannot be skipped by support', async () => {
    const q = await call('GET', '/admin/payments', undefined, S)
    const row = q.body.items.find((x: any) => x.mpesa_code === 'SA12BC34DE'); assert.ok(row); payId = row.id
    assert.equal(row.amount_due, 1200); assert.ok(row.warnings.some((w: string) => /less than/.test(w)))
    assert.equal((await call('GET', '/admin/payments', undefined, SUP)).status, 403)
    assert.equal((await call('POST', `/admin/payments/${payId}/confirm`, {}, SUP)).status, 403)
  })
  test('a part payment is recorded but does not activate; the balance is paid with a second code', async () => {
    const r = await call('POST', `/admin/payments/${payId}/confirm`, { amount: 1000 }, FIN); assert.equal(r.status, 200, JSON.stringify(r.body))
    assert.equal(r.body.invoice_paid, false)
    assert.equal((await call('GET', '/auth/me', undefined, l.token)).body.org.status, 'awaiting_payment')
    assert.equal((await call('POST', `/admin/payments/${payId}/confirm`, {}, S)).status, 409) // already reviewed
    assert.equal((await call('POST', `/invoices/${invId}/paid`, { code: 'SB12BC34DE', amount: 500, phone: '0722000020', paid_on: '2026-12-21' }, l.token)).status, 200)
  })
  test('rejecting needs a reason and frees nothing silently; confirming the rest activates, issues a receipt and keeps overpayment as credit', async () => {
    const q = (await call('GET', '/admin/payments', undefined, S)).body.items.find((x: any) => x.mpesa_code === 'SB12BC34DE')
    assert.equal((await call('POST', `/admin/payments/${q.id}/reject`, { reason: 'no' }, S)).status, 400)
    const r = await call('POST', `/admin/payments/${q.id}/confirm`, { amount: 500 }, S); assert.equal(r.status, 200, JSON.stringify(r.body))
    assert.equal(r.body.invoice_paid, true); assert.equal(r.body.surplus, 300); assert.match(r.body.receipt, /^RCPT-/)
    const me = (await call('GET', '/auth/me', undefined, l.token)).body.org
    assert.equal(me.status, 'active'); assert.equal(me.plan_id, 'starter'); assert.equal(me.credit_balance, 300); assert.ok(me.period_end > new Date().toISOString())
    assert.notEqual((await call('POST', '/notify/bills', { bill_ids: [1], channel: 'sms', kind: 'bill' }, l.token)).status, 403)
    assert.equal((await call('GET', '/subscription', undefined, l.token)).body.receipts.length, 2)
  })
  test('a rejected submission frees its code and tells the landlord why', async () => {
    const m = await applicant('22'); await call('POST', `/admin/applications/${m.appId}/approve`, { mode: 'request_payment', plan: 'starter' }, S)
    const inv = (await call('GET', '/subscription', undefined, m.token)).body.invoices[0]
    await call('POST', `/invoices/${inv.id}/paid`, { code: 'RJ12BC34DE', amount: 1200, phone: '0722000022', paid_on: '2026-12-20' }, m.token)
    const p = (await call('GET', '/admin/payments', undefined, S)).body.items.find((x: any) => x.mpesa_code === 'RJ12BC34DE')
    assert.equal((await call('POST', `/admin/payments/${p.id}/reject`, { reason: 'Not on our statement' }, S)).status, 200)
    assert.match((await env.CONTROL.prepare("SELECT body FROM outbox WHERE template = 'payment.rejected' AND recipient = ?").bind(m.email).first<any>()).body, /Not on our statement/)
    assert.equal((await call('POST', `/invoices/${inv.id}/paid`, { code: 'RJ12BC34DE', amount: 1200, phone: '0722000022', paid_on: '2026-12-20' }, m.token)).status, 200)
  })
  test('activate Free and trial modes work, and payment cannot be requested without payment details', async () => {
    const f = await applicant('23')
    // 12 units, so lower the count by editing the application first
    await call('PUT', '/application', { details: { ...detailsFor('23'), properties: [{ name: 'Small', area: '', units: { br1: 3 } }] } }, f.token)
    assert.equal((await call('POST', `/admin/applications/${f.appId}/approve`, { mode: 'free' }, S)).status, 200)
    assert.equal((await call('GET', '/auth/me', undefined, f.token)).body.org.status, 'active')
    await env.CONTROL.prepare("UPDATE settings SET value = '{\"mpesa_number\":\"\",\"till_or_paybill\":\"\",\"registered_name\":\"\",\"instructions\":\"\"}' WHERE key = 'payment_details'").run()
    const g = await applicant('24')
    assert.equal((await call('POST', `/admin/applications/${g.appId}/approve`, { mode: 'request_payment', plan: 'starter' }, S)).status, 409)
  })
})

describe('renewals', () => {
  test('invoice, reminder, past due, read-only, then a confirmed payment restores access', async () => {
    const l = await applicant('30'); const id = await orgIdOf(l.email)
    await env.CONTROL.prepare("UPDATE settings SET value = '{\"mpesa_number\":\"0700000000\",\"till_or_paybill\":\"\",\"registered_name\":\"Oduma\",\"instructions\":\"\"}' WHERE key = 'payment_details'").run()
    await call('POST', `/admin/applications/${l.appId}/approve`, { mode: 'trial' }, S)
    const day = 864e5
    await env.CONTROL.prepare("UPDATE orgs SET status = 'active', plan_id = 'starter', billing_period = 'monthly', period_end = ? WHERE id = ?").bind(new Date(Date.now() + 5 * day).toISOString(), id).run()
    const r1 = await runRenewals(env); assert.ok(r1.invoices >= 1)
    assert.equal((await runRenewals(env)).invoices, 0) // no duplicate invoice
    const inv = (await call('GET', '/subscription', undefined, l.token)).body.invoices[0]
    assert.equal(inv.kind, 'renewal'); assert.equal(inv.amount_due, 1200)
    // 3 days after the due date the account is past due; after the grace period it is read-only
    await env.CONTROL.prepare('UPDATE invoices SET due_date = ? WHERE id = ?').bind(new Date(Date.now() - 3 * day).toISOString(), inv.id).run()
    await runRenewals(env)
    assert.equal((await call('GET', '/auth/me', undefined, l.token)).body.org.status, 'past_due')
    assert.ok(await env.CONTROL.prepare("SELECT 1 x FROM outbox WHERE template = 'invoice.reminder' AND recipient = ?").bind(l.email).first())
    await env.CONTROL.prepare('UPDATE invoices SET due_date = ? WHERE id = ?').bind(new Date(Date.now() - 9 * day).toISOString(), inv.id).run()
    await runRenewals(env)
    assert.equal((await call('GET', '/auth/me', undefined, l.token)).body.org.status, 'read_only')
    assert.equal((await call('POST', '/units', { name: 'X1' }, l.token)).status, 403) // writes blocked, reads allowed
    assert.notEqual((await call('GET', '/building', undefined, l.token)).status, 403)
    await call('POST', `/invoices/${inv.id}/paid`, { code: 'RN12BC34DE', amount: 1200, phone: '0722000030', paid_on: '2026-12-25' }, l.token)
    const p = (await call('GET', '/admin/payments', undefined, S)).body.items.find((x: any) => x.mpesa_code === 'RN12BC34DE')
    assert.equal((await call('POST', `/admin/payments/${p.id}/confirm`, {}, S)).status, 200)
    assert.equal((await call('GET', '/auth/me', undefined, l.token)).body.org.status, 'active')
  })
  test('an ended trial becomes read-only, never deleted', async () => {
    const l = await applicant('31'); const id = await orgIdOf(l.email)
    await call('POST', `/admin/applications/${l.appId}/approve`, { mode: 'trial' }, S)
    await env.CONTROL.prepare('UPDATE orgs SET trial_ends_at = ? WHERE id = ?').bind(new Date(Date.now() - 1000).toISOString(), id).run()
    assert.ok((await runRenewals(env)).trials_ended >= 1)
    assert.equal((await call('GET', '/auth/me', undefined, l.token)).body.org.status, 'read_only')
  })
})

describe('support tools', () => {
  let l: Awaited<ReturnType<typeof applicant>>, id = ''
  test('properties and billing are visible to admins without the landlord opening anything; no tenant details', async () => {
    l = await applicant('50'); id = await orgIdOf(l.email)
    await call('POST', `/admin/applications/${l.appId}/approve`, { mode: 'trial' }, S)
    await call('POST', '/units', { kind: 'apartment', count: 3, floor: 0 }, l.token)
    const o = await call('GET', `/admin/orgs/${id}/overview`, undefined, SUP); assert.equal(o.status, 200, JSON.stringify(o.body))
    assert.equal(o.body.properties[0].units, 15); assert.equal(o.body.support_access.active, false)
    assert.ok(!JSON.stringify(o.body).includes('phone') || !/07\d{8}/.test(JSON.stringify(o.body.properties)))
    assert.equal(o.body.can.bill, false); assert.equal((await call('GET', `/admin/orgs/${id}/overview`, undefined, FIN)).body.can.bill, true)
  })
  test('the properties list shows every landlord\'s properties with owner details, and no tenant data', async () => {
    const r = await call('GET', '/admin/properties', undefined, SUP); assert.equal(r.status, 200, JSON.stringify(r.body))
    const mine = r.body.items.find((x: any) => x.org_id === id && x.source === 'workspace')
    assert.ok(mine, 'the approved landlord\'s property is listed')
    assert.equal(mine.units, 15); assert.equal(mine.owner_email, l.email); assert.ok(mine.owner_name && mine.org_status && Array.isArray(mine.types))
    assert.ok(r.body.items.some((x: any) => x.source === 'application'), 'properties from pending applications are listed and marked as applied for')
    assert.ok(!/"(tenant|tenants|payments|bills)"/.test(JSON.stringify(r.body.items[0])), 'counts only')
    assert.equal(mine.billing.state, 'trial'); assert.ok(mine.billing.next_payment_date, 'a trial shows when it ends')
    assert.equal((await call('GET', '/admin/properties')).status, 401)
    assert.equal((await call('GET', '/admin/properties', undefined, l.token)).status, 401, 'landlords cannot read it')
  })
  test('logs show the account trail, messages (masked) and requests', async () => {
    const r = await call('GET', `/admin/orgs/${id}/logs`, undefined, SUP); assert.equal(r.status, 200)
    assert.ok(r.body.audit.some((a: any) => a.action === 'application.approved'))
    assert.ok(r.body.messages.length > 0 && r.body.messages.every((m: any) => !('body' in m) && m.recipient_masked.includes('*')))
    assert.equal(r.body.application.ref, l.ref)
  })
  test('billing a landlord: finance can raise an invoice, support cannot', async () => {
    await env.CONTROL.prepare("UPDATE settings SET value = '{\"mpesa_number\":\"0700000000\",\"till_or_paybill\":\"\",\"registered_name\":\"Oduma\",\"instructions\":\"\"}' WHERE key = 'payment_details'").run()
    assert.equal((await call('POST', `/admin/orgs/${id}/invoice`, { plan: 'starter', period: 'monthly' }, SUP)).status, 403)
    const r = await call('POST', `/admin/orgs/${id}/invoice`, { plan: 'starter', period: 'monthly' }, FIN); assert.equal(r.status, 200, JSON.stringify(r.body))
    assert.equal(r.body.invoice.amount_due, 1200)
    assert.equal((await call('POST', `/admin/orgs/${id}/invoice`, { plan: 'free', units: 9, period: 'monthly' }, S)).status, 400) // free is for 3 units
    assert.equal((await call('GET', `/admin/orgs/${id}/overview`, undefined, S)).body.invoices.length, 1)
    // the properties list shows the account's payment standing: due, then overdue, suspended and paid
    const stand = async () => (await call('GET', '/admin/properties', undefined, SUP)).body.items.find((x: any) => x.org_id === id).billing
    let b = await stand(); assert.equal(b.state, 'due'); assert.equal(b.outstanding, 1200); assert.match(b.invoice_number, /^INV-/); assert.ok(b.due_date)
    await env.CONTROL.prepare("UPDATE invoices SET due_date = '2020-01-01' WHERE org_id = ?").bind(id).run()
    assert.equal((await stand()).state, 'overdue')
    await env.CONTROL.prepare("UPDATE orgs SET status = 'suspended' WHERE id = ?").bind(id).run()
    assert.equal((await stand()).state, 'suspended')
    await env.CONTROL.prepare("UPDATE orgs SET status = 'active', period_end = '2030-01-31T00:00:00.000Z', plan_id = 'starter', billing_period = 'monthly' WHERE id = ?").bind(id).run()
    await env.CONTROL.prepare("UPDATE invoices SET status = 'void' WHERE org_id = ?").bind(id).run()
    b = await stand(); assert.equal(b.state, 'paid'); assert.equal(b.outstanding, 0); assert.equal(b.next_payment_amount, 1200); assert.match(b.next_payment_date, /^2030-01-31/)
    await env.CONTROL.prepare("UPDATE orgs SET status = 'trial' WHERE id = ?").bind(id).run() // later tests expect the trial state
  })
  test('the workspace stays closed until the landlord grants access; then it opens, is audited, and closes when revoked', async () => {
    assert.equal((await call('POST', `/admin/orgs/${id}/support-session`, {}, SUP)).status, 403)
    assert.equal((await call('POST', `/admin/orgs/${id}/request-access`, { reason: 'Help setting up floors' }, SUP)).status, 200)
    assert.ok(await env.CONTROL.prepare("SELECT 1 x FROM outbox WHERE template = 'support.access_requested' AND recipient = ?").bind(l.email).first())
    const pend = (await call('GET', '/support-access', undefined, l.token)).body // the landlord sees the request inside the app
    assert.equal(pend.active, false); assert.equal(pend.request.reason, 'Help setting up floors'); assert.ok(pend.request.requested_by)
    assert.equal((await call('GET', `/admin/orgs/${id}/overview`, undefined, SUP)).body.support_request.reason, 'Help setting up floors')
    assert.equal((await call('POST', '/support-access', { hours: 2 }, l.token)).status, 200)
    assert.equal((await call('GET', '/support-access', undefined, l.token)).body.active, true)
    assert.equal((await call('GET', '/support-access', undefined, l.token)).body.request, null) // answered
    assert.equal((await call('POST', `/admin/orgs/${id}/support-session`, {}, FIN)).status, 403) // finance has no workspace access
    const ss = await call('POST', `/admin/orgs/${id}/support-session`, {}, SUP); assert.equal(ss.status, 200)
    const T = ss.body.token
    assert.equal((await call('GET', '/auth/me', undefined, T)).body.support, true)
    assert.equal((await call('POST', '/units', { kind: 'apartment', count: 1, floor: 0 }, T)).status, 200) // helps design / add
    assert.equal((await call('POST', '/support-access', { hours: 1 }, T)).status, 403)                       // cannot extend its own access
    assert.equal((await call('PUT', '/mpesa/credentials', { shortcode: '174379', consumer_key: 'aaaaaaaaaa', consumer_secret: 'bbbbbbbbbb', passkey: 'cccccccccc' }, T)).status, 403)
    assert.equal((await call('POST', '/auth/password', { current: 'x', next: 'another-long-pass-9' }, T)).status, 403)
    const log = (await call('GET', `/admin/orgs/${id}/logs`, undefined, S)).body.audit
    assert.ok(log.some((a: any) => a.action === 'support.session_opened')); assert.ok(log.some((a: any) => a.action === 'support.change' && JSON.parse(a.detail).path === '/units'))
    assert.equal((await call('DELETE', '/support-access', undefined, l.token)).status, 200)
    assert.equal((await call('GET', '/building', undefined, T)).status, 401) // the session dies with the grant
    assert.ok(await env.CONTROL.prepare('SELECT 1 FROM sessions WHERE support_admin_id IS NOT NULL AND revoked_at IS NOT NULL').first(), 'the support session is ended, not just blocked')
    assert.equal((await call('GET', '/support-access', undefined, l.token)).body.active, false)
  })
})

describe('usage statistics (every admin sees the same numbers)', () => {
  const batch = (visitor: string, events: object[], extra: object = {}) => ({ visitor, session: visitor + 's1', device: 'mobile', browser: 'chrome', source: 'whatsapp', events, ...extra })
  test('the site and app report usage without any login; junk is ignored', async () => {
    assert.equal((await call('POST', '/track', batch('visitorAAAA', [{ type: 'pageview', name: 'landing' }, { type: 'action', name: 'signup_open' }, { type: 'action', name: 'signup_success' }, { type: 'click', name: 'Pricing' }], { campaign: 'abc123' }))).status, 204)
    assert.equal((await call('POST', '/track', batch('visitorBBBB', [{ type: 'pageview', name: 'landing' }, { type: 'error', name: 'TypeError', props: { message: 'x is undefined' } }]))).status, 204)
    assert.equal((await call('POST', '/track', { visitor: 'x', events: [] })).status, 204, 'invalid batches are dropped quietly')
    assert.equal((await env.CONTROL.prepare('SELECT COUNT(*) n FROM events').first() as any).n, 6)
  })
  test('an unknown admin address answers 404, not a sign-out style 401', async () => {
    assert.equal((await call('GET', '/admin/no-such-page', undefined, S)).status, 404)
  })
  test('overview, bugs, activity and campaign links work for every admin role and are closed to everyone else', async () => {
    for (const t of [S, SUP, FIN]) {
      const o = await call('GET', '/admin/stats/overview?days=7', undefined, t); assert.equal(o.status, 200, JSON.stringify(o.body))
      assert.equal(o.body.cur.visitors, 2); assert.equal(o.body.cur.signups, 1); assert.equal(o.body.cur.errors, 1)
      assert.equal(o.body.funnel[0].n, 2); assert.ok(o.body.sources.some((x: any) => x.name === 'whatsapp' && x.visitors === 2))
      assert.ok(o.body.usage.landlords >= 1 && typeof o.body.usage.units === 'number'); assert.equal(o.body.series.length, 7)
    }
    assert.equal((await call('GET', '/admin/stats/errors?days=7', undefined, SUP)).body[0].name, 'TypeError')
    assert.equal((await call('GET', '/admin/stats/events?type=pageview', undefined, FIN)).body.length, 2)
    assert.ok((await call('GET', '/admin/stats/events', undefined, S)).body.every((e: any) => e.visitor.length <= 5), 'visitor ids are shortened')
    const made = await call('POST', '/admin/stats/links', { label: 'WhatsApp group', source: 'WhatsApp', medium: 'chat' }, SUP); assert.equal(made.status, 200)
    assert.equal((await call('POST', '/admin/stats/links', { label: 'x', source: '<script>' }, SUP)).status, 400)
    assert.equal((await call('GET', '/admin/stats/links', undefined, FIN)).body[0].source, 'whatsapp')
    assert.equal((await call('DELETE', `/admin/stats/links/${(await call('GET', '/admin/stats/links', undefined, S)).body[0].id}`, undefined, S)).status, 200)
    assert.equal((await call('GET', '/admin/stats/overview')).status, 401)
    assert.equal((await call('GET', '/admin/stats/overview', undefined, (await applicant('97')).token)).status, 401, 'landlords cannot read it')
  })
})

describe('automatic sign-up (temporary, staging)', () => {
  test('lets the landlord straight in on a trial, alerts the admin, and the admin can review, edit, suspend and reactivate', async () => {
    ;(env as any).AUTO_APPROVE = '1'; (env as any).SKIP_EMAIL_VERIFICATION = '1'
    let token = ''
    try {
      const r = await call('POST', '/auth/register', { name: 'Auto One', business: 'Auto Court', phone: '0711222333', email: 'auto1@example.test', password: 'correct-horse-9', county: 'Nakuru', units: 5, accept_terms: true }, undefined, '192.0.2.77')
      assert.equal(r.status, 200, JSON.stringify(r.body)); token = r.body.token
    } finally { delete (env as any).AUTO_APPROVE; delete (env as any).SKIP_EMAIL_VERIFICATION }
    const me = (await call('GET', '/auth/me', undefined, token)).body
    assert.equal(me.org.status, 'trial')
    assert.equal((await call('GET', '/buildings', undefined, token)).status, 200) // the app works straight away
    const bld = (await call('GET', '/building', undefined, token)).body
    assert.equal(bld.units.length, 5, 'the 5 units chosen at sign-up appear in the model'); assert.equal(bld.building.name, 'Auto Court')
    // the admin is told (a queued or failed message is recorded) and sees it as new
    assert.ok(await env.CONTROL.prepare("SELECT 1 FROM outbox WHERE template = 'signup.new'").first())
    const ov = (await call('GET', '/admin/overview', undefined, S)).body
    assert.ok(ov.new_signups >= 1)
    const orgId = await orgIdOf('auto1@example.test')
    const row = (await call('GET', `/admin/orgs/${orgId}`, undefined, S)).body.org
    assert.equal(row.auto_approved, 1); assert.equal(row.admin_reviewed_at, null)
    assert.equal((await call('POST', `/admin/orgs/${orgId}/seed-units`, {}, S)).status, 409) // already has its units: nothing is overwritten
    assert.equal((await call('POST', `/admin/orgs/${orgId}/seed-units`, {}, SUP)).status, 403)
    // edit needs a reason, a known plan, and a real change; support cannot edit
    assert.equal((await call('POST', `/admin/orgs/${orgId}/modify`, { name: 'Auto Court Ltd' }, S)).status, 400)
    assert.equal((await call('POST', `/admin/orgs/${orgId}/modify`, { plan_id: 'nope', reason: 'testing it' }, S)).status, 400)
    assert.equal((await call('POST', `/admin/orgs/${orgId}/modify`, { name: 'Auto Court Ltd', reason: 'fix the name' }, SUP)).status, 403)
    assert.equal((await call('POST', `/admin/orgs/${orgId}/modify`, { name: 'Auto Court Ltd', county: 'Nairobi', reason: 'fix the name' }, S)).status, 200)
    const after = (await call('GET', `/admin/orgs/${orgId}`, undefined, S)).body
    assert.equal(after.org.name, 'Auto Court Ltd'); assert.ok(after.org.admin_reviewed_at)
    assert.ok(after.history.some((h: any) => h.action === 'org.modified'))
    // suspend locks the landlord out of the app; reactivate brings the trial back
    assert.equal((await call('POST', `/admin/orgs/${orgId}/suspend`, { reason: 'checking the account' }, S)).status, 200)
    assert.equal((await call('GET', '/buildings', undefined, token)).status, 403)
    assert.equal((await call('POST', `/admin/orgs/${orgId}/reactivate`, { reason: 'all fine now' }, S)).status, 200)
    assert.equal((await call('GET', '/auth/me', undefined, token)).body.org.status, 'trial')
  })
  test('is never honoured in production', async () => {
    ;(env as any).AUTO_APPROVE = '1'; (env as any).SKIP_EMAIL_VERIFICATION = '1'; (env as any).ENVIRONMENT = 'production'
    const f = globalThis.fetch; globalThis.fetch = (async () => new Response('{"success":true}')) as typeof fetch; (env as any).TURNSTILE_SECRET = 't'
    try {
      const r = await call('POST', '/auth/register', { name: 'Auto Two', business: 'Auto Two', phone: '0711222444', email: 'auto2@example.test', password: 'correct-horse-9', accept_terms: true, turnstile: 'x' }, undefined, '192.0.2.78')
      assert.equal(r.status, 200, JSON.stringify(r.body)); assert.deepEqual(r.body.needs, ['email'])
      assert.equal((await call('GET', '/auth/me', undefined, r.body.token)).body.org.status, 'pending_verification')
    } finally { globalThis.fetch = f; (env as any).ENVIRONMENT = 'development'; delete (env as any).AUTO_APPROVE; delete (env as any).SKIP_EMAIL_VERIFICATION; delete (env as any).TURNSTILE_SECRET }
  })
})

describe('support request can be declined', () => {
  test('the landlord can decline and the request goes away', async () => {
    const l = await applicant('77'); const id = await orgIdOf(l.email)
    await call('POST', `/admin/applications/${l.appId}/approve`, { mode: 'trial' }, S)
    await call('POST', `/admin/orgs/${id}/request-access`, { reason: 'Look at your bills' }, SUP)
    assert.equal((await call('GET', '/support-access', undefined, l.token)).body.request.reason, 'Look at your bills')
    assert.equal((await call('POST', '/support-access/decline', {}, l.token)).status, 200)
    const after = (await call('GET', '/support-access', undefined, l.token)).body
    assert.equal(after.request, null); assert.equal(after.active, false)
    assert.equal((await call('POST', `/admin/orgs/${id}/support-session`, {}, SUP)).status, 403) // still no access
  })
})
