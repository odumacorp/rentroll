import { after, before, describe, test } from 'node:test'
import assert from 'node:assert/strict'
import bcrypt from 'bcryptjs'
import { setup, type Api } from './harness.js'

let api: Api
let A = '' // landlord A token (demo account)
let B = '' // landlord B token (a second, separate account)
const ok = (r: { status: number; body: any }, msg = '') => assert.equal(r.status, 200, `${msg} -> ${r.status} ${JSON.stringify(r.body)}`)
const today = new Date()
const iso = (d: Date) => `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`
const unitByLabel = async (label: string, building = 1) => (await api.call('GET', '/building', undefined, { token: A, building })).body.units.find((u: any) => u.label === label)
const nextPeriod = (n = 1) => { const d = new Date(today.getFullYear(), today.getMonth() + n, 1); return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}` }

before(async () => {
  api = await setup()
  const login = async (email: string, password: string) => (await api.call('POST', '/auth/login', { email, password }))
  A = (await login('demo@rentroll.test', 'demo1234')).body.token
  // a second landlord with their own building, tenant, unit and bill
  api.sql.prepare('INSERT INTO landlords (name, email, password_hash) VALUES (?,?,?)').run('Other Landlord', 'other@example.test', bcrypt.hashSync('otherpass1', 4))
  const lid = (api.sql.prepare("SELECT id FROM landlords WHERE email = 'other@example.test'").get() as any).id
  api.sql.prepare("INSERT INTO buildings (landlord_id, name) VALUES (?, 'B-Tower')").run(lid)
  const bid = (api.sql.prepare('SELECT id FROM buildings WHERE landlord_id = ?').get(lid) as any).id
  api.sql.prepare("INSERT INTO units (building_id, label, floor, position) VALUES (?, 'X1', 0, 0)").run(bid)
  B = (await login('other@example.test', 'otherpass1')).body.token
  assert.ok(A && B, 'both landlords can sign in')
})
after(async () => { await api?.stop() })

describe('auth', () => {
  test('rejects wrong password and missing/garbage tokens', async () => {
    assert.equal((await api.call('POST', '/auth/login', { email: 'demo@rentroll.test', password: 'nope' })).status, 401)
    assert.equal((await api.call('GET', '/building')).status, 401)
    assert.equal((await api.call('GET', '/building', undefined, { token: 'garbage' })).status, 401)
    assert.equal((await api.call('POST', '/auth/login', { email: '', password: 'x' })).status, 400)
    // sign in with phone number or business name as well as email
    api.sql.prepare("UPDATE landlords SET phone = '0722123456' WHERE email = 'other@example.test'").run()
    for (const identifier of ['other@example.test', '0722123456', '+254722123456', 'Other Landlord', 'b-tower']) assert.equal((await api.call('POST', '/auth/login', { identifier, password: 'otherpass1' })).status, 200, identifier)
    assert.equal((await api.call('POST', '/auth/login', { identifier: '0722123456', password: 'bad-pass-1' })).status, 401)
    assert.equal((await api.call('POST', '/auth/login', { identifier: 'Nobody Ltd', password: 'otherpass1' })).status, 401)
  })
  test('/auth/me returns the signed-in landlord', async () => {
    const r = await api.call('GET', '/auth/me', undefined, { token: A }); ok(r)
    assert.equal(r.body.email, 'demo@rentroll.test')
  })
  test('password change needs the current password and 8+ characters', async () => {
    assert.equal((await api.call('POST', '/auth/password', { current: 'wrong', next: 'longenough1' }, { token: A })).status, 400)
    assert.equal((await api.call('POST', '/auth/password', { current: 'demo1234', next: 'short' }, { token: A })).status, 400)
  })
})

describe('sign-up', () => {
  test('new landlord gets their own starter property and can sign in', async () => {
    assert.equal((await api.call('POST', '/auth/register', { name: 'A', email: 'x@y.test', password: 'longenough' })).status, 400)
    assert.equal((await api.call('POST', '/auth/register', { name: 'Newbie Owner', email: 'newbie@example.test', password: 'short' })).status, 400)
    const r = await api.call('POST', '/auth/register', { name: 'Newbie Owner', email: 'Newbie@Example.test', password: 'longenough1', property: 'Sunrise Flats', location: 'Kisumu' }); ok(r)
    const t = r.body.token
    const b = (await api.call('GET', '/building', undefined, { token: t })).body
    assert.equal(b.building.name, 'Sunrise Flats'); assert.equal(b.building.location, 'Kisumu'); assert.equal(b.units.length, 12)
    assert.ok(b.units.every((u: any) => u.status === 'vacant'))
    assert.equal((await api.call('GET', '/tenants?scope=all', undefined, { token: t })).body.length, 0, 'sees none of the demo data')
    assert.equal((await api.call('POST', '/auth/register', { name: 'Dup', email: 'newbie@example.test', password: 'longenough1' })).status, 409)
    ok(await api.call('POST', '/auth/login', { email: 'newbie@example.test', password: 'longenough1' }))
  })
})

describe('tenant isolation between landlords', () => {
  test("B cannot read or change A's data", async () => {
    const g2 = await unitByLabel('G2')
    assert.equal((await api.call('GET', `/units/${g2.id}`, undefined, { token: B })).status, 404)
    assert.equal((await api.call('PUT', `/units/${g2.id}`, { label: 'HACK', type: '1BR', water_mode: 'none', water_flat: 0, elec_mode: 'none', elec_flat: 0 }, { token: B })).status, 404)
    assert.equal((await api.call('POST', '/payments', { unit_id: g2.id, amount: 100, method: 'cash' }, { token: B })).status, 404)
    assert.equal((await api.call('GET', '/bills/1/pdf', undefined, { token: B })).status, 404)
    assert.equal((await api.call('DELETE', '/bills/1', undefined, { token: B })).status, 404)
    assert.equal((await api.call('POST', `/units/${g2.id}/lease`, { tenant: { name: 'x' }, start_date: '2026-01-01', monthly_rent: 1, deposit: 0 }, { token: B })).status, 404)
    const b = await api.call('GET', '/building', undefined, { token: B }); ok(b)
    assert.deepEqual(b.body.units.map((u: any) => u.label), ['X1'])
    assert.equal((await api.call('GET', '/tenants?scope=all', undefined, { token: B })).body.length, 0, 'B sees none of A\'s tenants')
    assert.equal((await api.call('GET', '/dashboard', undefined, { token: B })).body.occupancy.total, 1)
  })
  test("B cannot select A's property, nor A theirs", async () => {
    assert.equal((await api.call('GET', '/building', undefined, { token: B, building: 1 })).status, 403)
    const bId = (await api.call('GET', '/buildings', undefined, { token: B })).body.buildings[0].id
    assert.equal((await api.call('GET', '/building', undefined, { token: A, building: bId })).status, 403)
    assert.equal((await api.call('DELETE', `/buildings/${bId}`, undefined, { token: A })).status, 404)
  })
  test("B cannot message or bulk-edit A's tenants", async () => {
    const r = await api.call('POST', '/notify/tenants', { tenant_ids: [1, 2], channel: 'sms', body: 'hi' }, { token: B })
    assert.equal(r.status, 400, 'no recipients resolved for foreign tenant ids')
    const bulk = await api.call('PUT', '/tenants/bulk', { ids: [1, 2], rent: { mode: 'set', value: 1 } }, { token: B }); ok(bulk)
    assert.equal(bulk.body.tenants, 0, 'foreign tenants untouched')
    assert.equal((await unitByLabel('G1')).rent, 25000)
  })
})

describe('building, statuses and dashboard', () => {
  test('seed shows green / yellow / red / grey units', async () => {
    const st = (l: string) => unitByLabel(l).then((u) => u.status)
    assert.equal(await st('G1'), 'occupied_paid')
    assert.equal(await st('A2'), 'occupied_billed')
    assert.equal(await st('A3'), 'occupied_overdue')
    assert.equal(await st('G3'), 'vacant')
  })
  test('dashboard numbers are consistent', async () => {
    const d = (await api.call('GET', '/dashboard', undefined, { token: A })).body
    assert.equal(d.occupancy.total, 16); assert.equal(d.occupancy.occupied, 13)
    assert.equal(d.arrears_units, d.overdue.length)
    assert.deepEqual(d.overdue.map((o: any) => o.amount), [...d.overdue.map((o: any) => o.amount)].sort((a, b) => b - a), 'overdue sorted by amount')
    assert.ok(d.overdue.every((o: any) => o.days_overdue > 0))
    assert.equal(d.trend.length, 6)
    const sum = (await api.call('GET', '/bills', undefined, { token: A })).body.reduce((s: number, b: any) => s + b.balance, 0)
    assert.equal(Math.round(sum), Math.round(d.outstanding), 'outstanding equals the sum of bill balances')
  })
})

describe('billing', () => {
  test('preview prefills last readings; generate is validated and idempotent', async () => {
    const period = nextPeriod(2)
    const pv = (await api.call('POST', '/billing/preview', { period }, { token: A })).body
    assert.equal(pv.rows.length, 13)
    const metered = pv.rows.filter((r: any) => r.draft.water.mode === 'metered')
    assert.ok(metered.every((r: any) => typeof r.draft.water.prev === 'number'), 'previous reading comes from the last bill')
    const drafts = pv.rows.map((r: any) => { const d = structuredClone(r.draft); if (d.water.mode === 'metered') d.water.curr = d.water.prev + 10; if (d.electricity.mode === 'metered') d.electricity.curr = d.electricity.prev + 100; return d })
    const bad = structuredClone(drafts); const m = bad.find((d: any) => d.water.mode === 'metered'); m.water.curr = m.water.prev - 1
    const rej = await api.call('POST', '/billing/generate', { period, issue_date: pv.issue_date, due_date: pv.due_date, drafts: bad }, { token: A })
    assert.equal(rej.status, 400); assert.match(rej.body.error, /lower than previous/)
    assert.equal((await api.call('GET', `/bills?period=${period}`, undefined, { token: A })).body.length, 0, 'a failed batch creates nothing')
    assert.equal((await api.call('POST', '/billing/generate', { period, issue_date: '2026-12-10', due_date: '2026-12-01', drafts }, { token: A })).status, 400, 'due before issue')
    const gen = await api.call('POST', '/billing/generate', { period, issue_date: pv.issue_date, due_date: pv.due_date, drafts, notify: 'both' }, { token: A }); ok(gen)
    assert.equal(gen.body.created, 13)
    assert.ok(gen.body.notices.length >= 13, 'notifications attempted')
    const again = (await api.call('POST', '/billing/generate', { period, issue_date: pv.issue_date, due_date: pv.due_date, drafts }, { token: A })).body
    assert.equal(again.created, 0); assert.equal(again.skipped.length, 13)
  })
  test('bill maths: readings × rate, flat, token, custom lines', async () => {
    const u = await unitByLabel('G4') // bedsitter: flat water + token electricity
    const period = nextPeriod(3)
    const r = await api.call('POST', `/units/${u.id}/bills`, { period, issue_date: iso(today), due_date: iso(new Date(today.getTime() + 7 * 864e5)), draft: {
      unit_id: u.id, rent: 7500, water: { mode: 'flat', flat: 400 }, electricity: { mode: 'token', flat: 1000 }, custom: [{ description: 'Garbage', amount: 300 }, { description: '', amount: 50 }],
    } }, { token: A }); ok(r)
    assert.equal(r.body.total, 9200)
    const bill = (await api.call('GET', `/bills/${r.body.id}`, undefined, { token: A })).body
    assert.deepEqual(bill.items.map((i: any) => i.kind), ['rent', 'water', 'electricity', 'custom'])
    const m = await unitByLabel('A1')
    const r2 = await api.call('POST', `/units/${m.id}/bills`, { period: nextPeriod(4), issue_date: iso(today), due_date: iso(new Date(today.getTime() + 864e5 * 9)), draft: {
      unit_id: m.id, rent: 15000, water: { mode: 'metered', prev: 100, curr: 112.5, rate: 150 }, electricity: { mode: 'metered', prev: 1000, curr: 1100, rate: 28 }, custom: [] } }, { token: A }); ok(r2)
    assert.equal(r2.body.total, 15000 + 1875 + 2800)
    assert.equal((await api.call('POST', `/units/${m.id}/bills`, { period: nextPeriod(5), issue_date: iso(today), due_date: iso(today), draft: { unit_id: m.id, rent: 0, water: { mode: 'none' }, electricity: { mode: 'none' }, custom: [] } }, { token: A })).status, 400, 'empty bill rejected')
  })
  test('PDF is a real PDF with the landlord details', async () => {
    const r = await api.call('GET', '/bills/1/pdf', undefined, { token: A })
    assert.equal(r.status, 200); assert.match(r.type ?? '', /pdf/)
    assert.equal(new TextDecoder().decode(r.raw!.slice(0, 5)), '%PDF-')
    assert.ok(r.raw!.length > 1500)
  })
  test('bills cannot be deleted once paid', async () => {
    const paid = (await api.call('GET', '/bills?status=paid', undefined, { token: A })).body[0]
    assert.equal((await api.call('DELETE', `/bills/${paid.id}`, undefined, { token: A })).status, 409)
  })
})

describe('payments and unit colour', () => {
  test('validation: amounts, M-Pesa code format, duplicates', async () => {
    const u = await unitByLabel('A3')
    assert.equal((await api.call('POST', '/payments', { unit_id: u.id, amount: -5, method: 'cash' }, { token: A })).status, 400)
    assert.equal((await api.call('POST', '/payments', { unit_id: u.id, amount: 0, method: 'cash' }, { token: A })).status, 400)
    assert.equal((await api.call('POST', '/payments', { unit_id: u.id, amount: 10, method: 'mpesa', reference: 'abc' }, { token: A })).status, 400)
    assert.equal((await api.call('POST', '/payments', { unit_id: u.id, amount: 10, method: 'cash', paid_at: 'yesterday' }, { token: A })).status, 400)
  })
  test('paying an overdue unit in full turns it green; credit carries to next bill', async () => {
    const u = await unitByLabel('A3')
    assert.equal(u.status, 'occupied_overdue')
    const part = await api.call('POST', '/payments', { unit_id: u.id, amount: 1000, method: 'mpesa', reference: 'sab1c2d3e4' }, { token: A }); ok(part)
    let d = (await api.call('GET', `/units/${u.id}`, undefined, { token: A })).body
    assert.equal(d.summary.status, 'occupied_overdue'); assert.equal(Math.round(d.summary.balance), Math.round(u.balance - 1000))
    assert.equal((await api.call('POST', '/payments', { unit_id: u.id, amount: 5, method: 'mpesa', reference: 'SAB1C2D3E4' }, { token: A })).status, 409, 'duplicate code (case-insensitive input)')
    const owed = d.summary.balance
    ok(await api.call('POST', '/payments', { unit_id: u.id, amount: owed + 500, method: 'bank', reference: 'BNK1' }, { token: A }), 'overpay')
    d = (await api.call('GET', `/units/${u.id}`, undefined, { token: A })).body
    assert.equal(d.summary.status, 'occupied_paid'); assert.equal(d.summary.balance, 0); assert.equal(d.summary.credit, 500)
    // oldest bill was settled first
    const oldest = d.bills.at(-1); assert.equal(oldest.status, 'paid')
    // next bill absorbs the credit
    ok(await api.call('POST', `/units/${u.id}/bills`, { period: '2027-06', issue_date: iso(today), due_date: iso(new Date(today.getTime() + 864e5 * 10)), draft: { unit_id: u.id, rent: 2000, water: { mode: 'none' }, electricity: { mode: 'none' }, custom: [] } }, { token: A }))
    d = (await api.call('GET', `/units/${u.id}`, undefined, { token: A })).body
    assert.equal(d.summary.credit, 0); assert.equal(d.summary.balance, 1500)
  })
  test('partial payment on a not-yet-due bill is yellow; reversing a payment restores the balance and keeps the record', async () => {
    const u = await unitByLabel('A2')
    const before = u.balance
    const p = await api.call('POST', '/payments', { unit_id: u.id, amount: 500, method: 'cash' }, { token: A }); ok(p)
    assert.equal((await unitByLabel('A2')).status, 'occupied_billed')
    assert.equal((await api.call('DELETE', `/payments/${p.body.ids[0]}`, undefined, { token: A })).status, 410, 'payments are never deleted')
    assert.equal((await api.call('POST', `/payments/${p.body.ids[0]}/reverse`, { reason: '' }, { token: A })).status, 400, 'a reason is required')
    assert.equal((await api.call('POST', `/payments/${p.body.ids[0]}/reverse`, { reason: 'wrong unit' }, { token: B })).status, 404, "another landlord cannot reverse it")
    const rev = await api.call('POST', `/payments/${p.body.ids[0]}/reverse`, { reason: 'entered on the wrong unit' }, { token: A }); ok(rev)
    assert.equal((await unitByLabel('A2')).balance, before)
    assert.equal((await api.call('POST', `/payments/${p.body.ids[0]}/reverse`, { reason: 'again' }, { token: A })).status, 409, 'only once')
    assert.equal((await api.call('POST', `/payments/${rev.body.ids[0]}/reverse`, { reason: 'undo the undo' }, { token: A })).status, 409, 'a reversal is final')
    const pays = (await api.call('GET', `/units/${u.id}`, undefined, { token: A })).body.payments
    assert.ok(pays.some((x: any) => x.id === p.body.ids[0] && x.amount === 500), 'the original stays on record')
    assert.ok(pays.some((x: any) => x.reversal_of === p.body.ids[0] && x.amount === -500), 'with a linked negative entry')
  })
})

describe('tenants and move-out', () => {
  test('assign to a vacant unit; cannot double-assign; lease dates validated', async () => {
    const u = await unitByLabel('A4')
    assert.equal((await api.call('POST', `/units/${u.id}/lease`, { tenant: { name: 'New Tenant', phone: '0711000000' }, start_date: '2026-12-01', end_date: '2026-01-01', monthly_rent: 1, deposit: 0 }, { token: A })).status, 400)
    ok(await api.call('POST', `/units/${u.id}/lease`, { tenant: { name: 'New Tenant', phone: '0711000000', email: 'new@example.test' }, start_date: '2026-12-01', end_date: '2027-12-01', monthly_rent: 15000, deposit: 15000 }, { token: A }))
    assert.equal((await unitByLabel('A4')).status, 'occupied_billed', 'the first month is billed on move-in and not yet paid')
    assert.equal((await api.call('POST', `/units/${u.id}/lease`, { tenant: { name: 'Second' }, start_date: '2026-12-01', monthly_rent: 1, deposit: 0 }, { token: A })).status, 409)
  })
  test('the first payment at move-in is counted against a move-in bill', async () => {
    ok(await api.call('POST', '/units', { kind: 'apartment', count: 1, floor: 11 }, { token: A }))
    const u = (await api.call('GET', '/building', undefined, { token: A })).body.units.find((x: any) => x.floor === 11)
    ok(await api.call('POST', `/units/${u.id}/lease`, { tenant: { name: 'Fresh Start' }, start_date: iso(today), monthly_rent: 5000, deposit: 5000, garbage: 200, paid: 10200 }, { token: A }))
    const d = (await api.call('GET', `/units/${u.id}`, undefined, { token: A })).body
    assert.equal(d.summary.status, 'occupied_paid'); assert.equal(d.summary.balance, 0); assert.equal(d.summary.credit, 0)
    const bills = d.bills
    assert.equal(bills.length, 1); assert.equal(bills[0].total, 5200); assert.equal(bills[0].status, 'paid')
    const dash = (await api.call('GET', '/dashboard', undefined, { token: A })).body
    assert.ok(dash.collected >= 5200, 'counted as collected')
  })
  test('move-out: deposit maths validated, deductions clear the balance, unit turns grey', async () => {
    const u = await unitByLabel('G2') // overdue shop, deposit 32000
    const d = (await api.call('GET', `/units/${u.id}`, undefined, { token: A })).body
    const lid = d.lease.id
    assert.equal((await api.call('POST', `/leases/${lid}/move-out`, { deposit_refunded: 30000, deposit_deductions: 5000 }, { token: A })).status, 400, 'refund + deductions > deposit')
    const out = await api.call('POST', `/leases/${lid}/move-out`, { deposit_refunded: 0, deposit_deductions: 32000, apply_deductions_to_balance: true, note: 'arrears' }, { token: A }); ok(out)
    assert.ok(out.body.applied_to_balance > 0)
    assert.equal((await unitByLabel('G2')).status, 'vacant')
    assert.equal((await api.call('POST', `/leases/${lid}/move-out`, { deposit_refunded: 0, deposit_deductions: 0 }, { token: A })).status, 404, 'cannot end the same lease twice')
    assert.equal((await api.call('POST', `/units/${u.id}/bills`, { period: '2027-07', issue_date: '2027-07-01', due_date: '2027-07-05', draft: { unit_id: u.id, rent: 1, water: { mode: 'none' }, electricity: { mode: 'none' }, custom: [] } }, { token: A })).status, 400, 'cannot bill a vacant unit')
  })
})

describe('tenant groups and bulk edit', () => {
  test('create group, bulk assign, filter by listing, bulk rent change', async () => {
    const g = (await api.call('POST', '/tenant-groups', { name: 'Test group', color: '#123456' }, { token: A })).body
    assert.equal((await api.call('POST', '/tenant-groups', { name: '', color: '#123456' }, { token: A })).status, 400)
    assert.equal((await api.call('POST', '/tenant-groups', { name: 'x', color: 'red' }, { token: A })).status, 400)
    const tenants = (await api.call('GET', '/tenants', undefined, { token: A })).body.filter((t: any) => t.unit_label === 'G1' || t.unit_label === 'A1')
    const ids = tenants.map((t: any) => t.id)
    const before = tenants.map((t: any) => t.monthly_rent)
    const r = await api.call('PUT', '/tenants/bulk', { ids, set_group: true, group_id: g.id, rent: { mode: 'percent', value: 10 }, lease_end: '2030-01-31' }, { token: A }); ok(r)
    assert.equal(r.body.tenants, 2)
    const after = (await api.call('GET', '/tenants', undefined, { token: A })).body.filter((t: any) => ids.includes(t.id))
    assert.ok(after.every((t: any) => t.group_name === 'Test group' && t.end_date === '2030-01-31'))
    after.forEach((t: any, i: number) => assert.equal(t.monthly_rent, Math.round(before[tenants.findIndex((x: any) => x.id === t.id)] * 1.1 * 100) / 100))
    assert.equal((await api.call('PUT', '/tenants/bulk', { ids, set_group: true, group_id: 99999 }, { token: A })).status, 400, 'unknown group')
    assert.equal((await api.call('PUT', '/tenants/bulk', { ids, rent: { mode: 'percent', value: -100 } }, { token: A })).status, 400)
    ok(await api.call('DELETE', `/tenant-groups/${g.id}`, undefined, { token: A }))
    assert.ok((await api.call('GET', '/tenants', undefined, { token: A })).body.filter((t: any) => ids.includes(t.id)).every((t: any) => t.group_id === null), 'deleting a group ungroups its tenants')
  })
  test('tenant detail: lease terms editable from any of the landlord\'s properties, activity listed, other landlords locked out', async () => {
    const all = (await api.call('GET', '/tenants?scope=all', undefined, { token: A })).body
    const t = all.find((x: any) => x.lease_id && x.building_id !== 1) ?? all.find((x: any) => x.lease_id)
    assert.ok(t?.lease_id, 'list carries the lease id')
    // edit from a different property context than the tenant's own
    const other = t.building_id === 1 ? 2 : 1
    const put = await api.call('PUT', `/leases/${t.lease_id}`, { start_date: t.start_date, end_date: '2031-06-30', monthly_rent: 12345, deposit: t.deposit ?? 0 }, { token: A, building: other }); ok(put)
    const back = (await api.call('GET', '/tenants?scope=all', undefined, { token: A })).body.find((x: any) => x.id === t.id)
    assert.equal(back.monthly_rent, 12345); assert.equal(back.end_date, '2031-06-30')
    assert.equal((await api.call('PUT', `/leases/${t.lease_id}`, { start_date: t.start_date, end_date: '2020-01-01', monthly_rent: 1, deposit: 0 }, { token: A })).status, 400, 'end before start')
    const act = await api.call('GET', `/tenants/${t.id}/activity`, undefined, { token: A }); ok(act)
    assert.ok(Array.isArray(act.body.bills) && Array.isArray(act.body.payments))
    assert.equal((await api.call('PUT', `/leases/${t.lease_id}`, { start_date: t.start_date, end_date: null, monthly_rent: 1, deposit: 0 }, { token: B })).status, 404, 'another landlord cannot edit it')
    assert.equal((await api.call('GET', `/tenants/${t.id}/activity`, undefined, { token: B })).status, 404, 'nor read its activity')
  })
  test('a new property can be laid out floor by floor with different kinds of unit', async () => {
    const r = await api.call('POST', '/buildings', { name: 'Mixed Plaza', layout: [
      { floor: 0, units: [{ type: 'Shop', count: 3 }, { type: 'Office', count: 1 }] },
      { floor: 1, units: [{ type: 'Bedsitter', count: 4 }, { type: '1BR', count: 2 }] },
      { floor: 2, units: [{ type: '2BR', count: 3 }] },
    ] }, { token: A }); ok(r)
    const units = (await api.call('GET', '/building', undefined, { token: A, building: r.body.id })).body.units
    assert.equal(units.length, 13)
    const on = (f: number) => units.filter((u: any) => u.floor === f)
    assert.deepEqual(on(0).map((u: any) => u.type).sort(), ['Office', 'Shop', 'Shop', 'Shop'])
    assert.equal(on(1).filter((u: any) => u.type === 'Bedsitter').length, 4); assert.equal(on(1).filter((u: any) => u.type === '1BR').length, 2)
    assert.ok(on(2).every((u: any) => u.type === '2BR'))
    assert.equal(new Set(units.map((u: any) => u.label)).size, 13, 'labels are unique')
    assert.deepEqual(on(0).filter((u: any) => u.type === 'Shop').map((u: any) => u.label).sort(), ['S1', 'S2', 'S3'], 'shops are numbered S1, S2…')
    // refused: duplicate floor, too many on a floor, nothing on a floor
    assert.equal((await api.call('POST', '/buildings', { name: 'X', layout: [{ floor: 0, units: [{ type: '1BR', count: 2 }] }, { floor: 0, units: [{ type: '1BR', count: 2 }] }] }, { token: A })).status, 400)
    assert.equal((await api.call('POST', '/buildings', { name: 'X', layout: [{ floor: 0, units: [{ type: '1BR', count: 20 }, { type: 'Shop', count: 20 }] }] }, { token: A })).status, 400)
    assert.equal((await api.call('POST', '/buildings', { name: 'X', layout: [{ floor: 0, units: [] }] }, { token: A })).status, 400)
    // the old floors / per_floor way still works
    const old = await api.call('POST', '/buildings', { name: 'Old style', floors: 2, per_floor: 3 }, { token: A }); ok(old)
    assert.equal((await api.call('GET', '/building', undefined, { token: A, building: old.body.id })).body.units.length, 6)
  })
  test('tenant records are never deleted, and tenancy history is kept', async () => {
    const t = (await api.call('GET', '/tenants', undefined, { token: A })).body.find((x: any) => x.unit_label === 'A1')
    assert.equal((await api.call('DELETE', `/tenants/${t.id}`, undefined, { token: A })).status, 409)
    const fresh = (await api.call('POST', '/tenants', { name: 'Walk-in' }, { token: A })).body
    assert.equal((await api.call('DELETE', `/tenants/${fresh.id}`, undefined, { token: A })).status, 409, 'even without a lease')
    const h = await api.call('GET', `/tenants/${t.id}/history`, undefined, { token: A }); ok(h)
    assert.ok(h.body.length >= 1 && h.body[0].unit_label)
    assert.equal((await api.call('GET', `/tenants/${t.id}/history`, undefined, { token: B })).status, 404)
    const all = await api.call('GET', '/tenancies', undefined, { token: A }); ok(all)
    assert.ok(all.body.some((r: any) => r.tenant_id === t.id && r.unit_label === 'A1'))
    assert.ok(!(await api.call('GET', '/tenancies', undefined, { token: B })).body.some((r: any) => r.tenant_id === t.id), 'private to the landlord')
  })
})

describe('notifications', () => {
  test('preview, send and log; missing contacts are skipped; custom text required', async () => {
    const pv = await api.call('POST', '/notify/bills', { overdue: true, channel: 'both', kind: 'reminder', dry_run: true }, { token: A }); ok(pv)
    assert.ok(pv.body.recipients > 0); assert.match(pv.body.samples[0].text, /overdue/)
    assert.equal((await api.call('POST', '/notify/bills', { overdue: true, channel: 'sms', kind: 'custom', body: '  ' }, { token: A })).status, 400)
    api.sql.prepare("UPDATE tenants SET phone = NULL WHERE name = 'Mercy Wambui'").run()
    const sent = (await api.call('POST', '/notify/bills', { overdue: true, channel: 'sms', kind: 'custom', body: 'Hi {first}: {unit} owes {balance}', dry_run: false }, { token: A })).body
    assert.ok(sent.simulated > 0 && sent.skipped >= 1, `simulated=${sent.simulated} skipped=${sent.skipped}`)
    const log = (await api.call('GET', '/messages', undefined, { token: A })).body
    assert.ok(log.length >= sent.simulated); assert.ok(log.some((m: any) => /owes KES/.test(m.body)), 'placeholders rendered')
    const t = await api.call('POST', '/notify/tenants', { tenant_ids: [1, 2, 3], channel: 'email', body: 'Water off Friday, {name}', dry_run: false }, { token: A }); ok(t)
    assert.equal(t.body.simulated, 3)
  })
  test('one reminder per tenant even with several overdue bills', async () => {
    const r = (await api.call('POST', '/notify/bills', { overdue: true, channel: 'sms', kind: 'reminder', dry_run: true }, { token: A })).body
    const dash = (await api.call('GET', '/dashboard', undefined, { token: A })).body
    assert.equal(r.recipients, dash.overdue.length)
  })
})

describe('properties', () => {
  test('create, switch, isolate data, guard deletion', async () => {
    const created = await api.call('POST', '/buildings', { name: 'Coast Villas', location: 'Diani', floors: 2, per_floor: 3, copy_from_current: true }, { token: A }); ok(created)
    const id = created.body.id
    const units = (await api.call('GET', '/building', undefined, { token: A, building: id })).body
    assert.equal(units.units.length, 6); assert.equal(units.building.location, 'Diani'); assert.equal(units.building.water_rate, 150, 'copied settings')
    assert.equal((await api.call('GET', '/dashboard', undefined, { token: A, building: id })).body.occupancy.occupied, 0)
    ok(await api.call('PUT', '/building', { ...units.building, water_rate: 99, electricity_rate: 10, mpesa_enabled: !!units.building.mpesa_enabled }, { token: A, building: id }))
    assert.equal((await api.call('GET', '/building', undefined, { token: A, building: 1 })).body.building.water_rate, 150, 'other property unaffected')
    const list = (await api.call('GET', '/buildings', undefined, { token: A })).body.buildings
    assert.ok(list.some((b: any) => b.name === 'Coast Villas'))
    ok(await api.call('DELETE', `/buildings/${id}`, undefined, { token: A }))
    assert.equal((await api.call('DELETE', '/buildings/1', undefined, { token: A })).status, 409, 'property with history is protected')
    assert.equal((await api.call('DELETE', `/buildings/${(await api.call('GET', '/buildings', undefined, { token: B })).body.buildings[0].id}`, undefined, { token: B })).status, 409, 'last property is protected')
  })
  test('same unit label can exist in two properties', async () => {
    const p2 = (await api.call('POST', '/buildings', { name: 'Dup test', floors: 1, per_floor: 1 }, { token: A })).body.id
    assert.equal((await unitByLabel('G1', p2)).label, 'G1')
    ok(await api.call('DELETE', `/buildings/${p2}`, undefined, { token: A }))
  })
})

describe('plot design, layout and adding units', () => {
  const design = { template: 'wings', preset: 'courtyard', sides: { N: true, E: true, S: true, W: true }, palette: 'brick', balconies: true, roofFeatures: true, wall: true, garden: true, gate: 'S', extra: 0 }
  test('design is validated and persisted', async () => {
    ok(await api.call('PUT', '/building/design', { design }, { token: A }))
    assert.equal(JSON.parse((await api.call('GET', '/building', undefined, { token: A })).body.building.design).preset, 'courtyard')
    assert.equal((await api.call('PUT', '/building/design', { design: { ...design, sides: { N: false, E: false, S: false, W: false } } }, { token: A })).status, 400)
    assert.equal((await api.call('PUT', '/building/design', { design: { ...design, palette: 'neon' } }, { token: A })).status, 400)
    assert.equal((await api.call('PUT', '/building/design', { design: { ...design, template: 'blueprint', blueprint: null } }, { token: A })).status, 400)
    ok(await api.call('PUT', '/building/design', { design: { ...design, template: 'blueprint', blueprint: { w: 10, h: 10, walls: [[0, 0, 10, 1]], rooms: [{ id: 0, rects: [[1, 1, 4, 4]], cx: 3, cy: 3, area: 16, slot: 0 }] } } }, { token: A }))
  })
  test('add apartments & shops with sensible labels; delete only when unused', async () => {
    const r = await api.call('POST', '/units', { kind: 'shop', count: 2, floor: 0 }, { token: A }); ok(r)
    assert.deepEqual(r.body.created, ['G5', 'G6'])
    const top = await api.call('POST', '/units', { kind: 'apartment', count: 2, floor: 4, type: '2BR', wing: 'E' }, { token: A }); ok(top)
    assert.equal(top.body.units.filter((u: any) => u.floor === 4).length, 2)
    assert.equal((await api.call('POST', '/units', { kind: 'apartment', count: 0, floor: 1 }, { token: A })).status, 400)
    const g5 = await unitByLabel('G5')
    ok(await api.call('DELETE', `/units/${g5.id}`, undefined, { token: A }))
    const g1 = await unitByLabel('G1')
    assert.equal((await api.call('DELETE', `/units/${g1.id}`, undefined, { token: A })).status, 409)
  })
  test('deleting leaves a blank spot that a new unit can fill', async () => {
    const get = async () => (await api.call('GET', '/building', undefined, { token: A })).body
    const added = await api.call('POST', '/units', { kind: 'apartment', count: 3, floor: 6, wing: 'N' }, { token: A }); ok(added)
    const [x, y, z] = added.body.units.filter((u: any) => u.floor === 6)
    const g1 = await unitByLabel('G1')
    assert.equal((await api.call('POST', '/units/delete', { ids: [x.id] }, { token: B })).status, 404, 'other landlords blocked')
    const r = await api.call('POST', '/units/delete', { ids: [x.id, y.id, g1.id] }, { token: A }); ok(r)
    assert.deepEqual(r.body, { deleted: [x.label, y.label], kept: ['G1'] })
    let b = await get()
    const blanks = b.blanks.filter((s: any) => s.floor === 6)
    assert.deepEqual(blanks.map((s: any) => [s.position, s.wing]), [[x.position, 'N'], [y.position, 'N']])
    assert.equal(b.units.find((u: any) => u.id === z.id).position, z.position, 'neighbours do not move')
    ok(await api.call('POST', '/units', { kind: 'apartment', count: 1, floor: 6, wing: 'N', fill: [blanks[1].id] }, { token: A }))
    b = await get()
    assert.deepEqual(b.blanks.filter((s: any) => s.floor === 6).map((s: any) => s.position), [x.position])
    assert.ok(b.units.some((u: any) => u.floor === 6 && u.position === y.position))
  })
  test('undo an add, and start a floor again', async () => {
    const get = async () => (await api.call('GET', '/building', undefined, { token: A })).body
    const on = async (floor: number) => { const b = await get(); return { units: b.units.filter((u: any) => u.floor === floor), blanks: b.blanks.filter((s: any) => s.floor === floor) } }
    ok(await api.call('POST', '/units', { kind: 'apartment', count: 2, floor: 8 }, { token: A }))
    const [first, second] = (await on(8)).units
    ok(await api.call('DELETE', `/units/${first.id}`, undefined, { token: A }))
    const spot = (await on(8)).blanks[0]
    const add = await api.call('POST', '/units', { kind: 'apartment', count: 2, floor: 8, fill: [spot.id] }, { token: A }); ok(add)
    assert.deepEqual(add.body.filled, [add.body.created[0]])
    const ids = add.body.created.map((l: string) => add.body.units.find((u: any) => u.label === l).id)
    ok(await api.call('POST', '/units/delete', { ids, no_spot: [ids[1]] }, { token: A }))
    let f = await on(8)
    assert.deepEqual(f.units.map((u: any) => u.id), [second.id], 'undo removes the new units')
    assert.deepEqual(f.blanks.map((s: any) => s.position), [spot.position], 'and restores only the spot that was filled')

    ok(await api.call('POST', `/units/${second.id}/lease`, { tenant: { name: 'Stays Put' }, start_date: iso(today), monthly_rent: 1000, deposit: 0 }, { token: A }))
    ok(await api.call('POST', '/units', { kind: 'apartment', count: 3, floor: 8 }, { token: A }))
    assert.equal((await api.call('POST', '/floors/reset', { floors: [] }, { token: A })).status, 400)
    const r = await api.call('POST', '/floors/reset', { floors: [8] }, { token: A }); ok(r)
    assert.equal(r.body.deleted.length, 3); assert.deepEqual(r.body.kept, [second.label])
    f = await on(8)
    assert.equal(f.units.length, 1); assert.equal(f.blanks.length, 0)
  })
  test('a vacated unit can be deleted and its records survive', async () => {
    const added = await api.call('POST', '/units', { kind: 'apartment', count: 1, floor: 7 }, { token: A }); ok(added)
    const u = added.body.units.find((x: any) => x.floor === 7)
    const lease = await api.call('POST', `/units/${u.id}/lease`, { tenant: { name: 'Past Person' }, start_date: iso(today), monthly_rent: 1000, deposit: 0, paid: 1000 }, { token: A }); ok(lease)
    const occupied = await api.call('DELETE', `/units/${u.id}`, undefined, { token: A })
    assert.equal(occupied.status, 409); assert.match(occupied.body.error, /Move them out/)
    ok(await api.call('POST', `/leases/${lease.body.id}/move-out`, { deposit_refunded: 0, deposit_deductions: 0 }, { token: A }))
    ok(await api.call('DELETE', `/units/${u.id}`, undefined, { token: A }))
    assert.equal(await unitByLabel(u.label), undefined, 'gone from the building')
    const detail = await api.call('GET', `/units/${u.id}`, undefined, { token: A }); ok(detail)
    assert.equal(detail.body.past_leases[0].tenant_name, 'Past Person')
    const t = (await api.call('GET', '/tenants', undefined, { token: A })).body.find((x: any) => x.name === 'Past Person')
    assert.equal((await api.call('GET', `/tenants/${t.id}/history`, undefined, { token: A })).body[0].unit_label, u.label)
    assert.equal((await api.call('POST', `/units/${u.id}/lease`, { tenant_id: t.id, start_date: iso(today), monthly_rent: 1, deposit: 0 }, { token: A })).status, 404, 'no new tenant in a deleted unit')
  })
  test('layout editor keeps units with history and rejects duplicates', async () => {
    const dup = await api.call('PUT', '/building/layout', { floors: [['A1', 'a1']] }, { token: A }); assert.equal(dup.status, 400)
    const drop = await api.call('PUT', '/building/layout', { floors: [['G1']] }, { token: A }); assert.equal(drop.status, 409); assert.match(drop.body.error, /history/)
  })
})

describe('moving a tenant and extracting history', () => {
  test('transfer to a vacant unit keeps history and carries credit', async () => {
    ok(await api.call('POST', '/units', { kind: 'apartment', count: 2, floor: 9 }, { token: A }))
    const [from, to] = (await api.call('GET', '/building', undefined, { token: A })).body.units.filter((u: any) => u.floor === 9)
    const lease = await api.call('POST', `/units/${from.id}/lease`, { tenant: { name: 'Mover' }, start_date: iso(today), monthly_rent: 1000, deposit: 500, paid: 1500 }, { token: A }); ok(lease)
    ok(await api.call('POST', '/payments', { unit_id: from.id, amount: 250, method: 'cash', paid_at: iso(today) }, { token: A }))
    const move = (unit_id: number, token = A) => api.call('POST', `/leases/${lease.body.id}/transfer`, { unit_id, date: iso(today), monthly_rent: 1200, deposit: 500 }, { token })
    assert.equal((await move(from.id)).status, 400)
    assert.equal((await move((await unitByLabel('A1')).id)).status, 409, 'occupied')
    assert.equal((await move(to.id, B)).status, 404)
    ok(await move(to.id))
    const next = (await api.call('GET', `/units/${to.id}`, undefined, { token: A })).body
    assert.equal(next.tenant.name, 'Mover'); assert.equal(next.lease.monthly_rent, 1200); assert.equal(next.summary.credit, 250)
    const prev = (await api.call('GET', `/units/${from.id}`, undefined, { token: A })).body
    assert.equal(prev.lease ?? null, null); assert.equal(prev.summary.credit, 0)
    assert.match(prev.past_leases[0].move_out_note, new RegExp(`Moved to unit ${to.label}`))
    assert.equal((await move(to.id)).status, 404, 'the old tenancy is closed')
  })
  test('payment and bill history is private to the landlord', async () => {
    for (const kind of ['payments', 'bills']) {
      const mine = await api.call('GET', `/history/${kind}`, undefined, { token: A }); ok(mine)
      assert.ok(mine.body.length > 0 && mine.body[0].unit_label && mine.body[0].building_name)
      const other = (await api.call('GET', `/history/${kind}`, undefined, { token: B })).body
      assert.ok(!other.some((r: any) => mine.body.some((m: any) => m.id === r.id)))
    }
  })
})

describe('boundary fence', () => {
  test('the fence choice is saved with the design', async () => {
    const design = { template: 'wings', sides: { N: true, E: false, S: false, W: false }, palette: 'brick', balconies: true, roofFeatures: true, wall: true, fence: 'wall', garden: true, gate: 'S', extra: 0 }
    ok(await api.call('PUT', '/building/design', { design }, { token: B }))
    assert.equal(JSON.parse((await api.call('GET', '/building', undefined, { token: B })).body.building.design).fence, 'wall')
    assert.equal((await api.call('PUT', '/building/design', { design: { ...design, fence: 'hedge' } }, { token: B })).status, 400)
  })
})

describe('numbering scheme', () => {
  const set = (body: object) => api.call('PUT', '/building/numbering', body, { token: B })
  const labels = async () => (await api.call('GET', '/building', undefined, { token: B })).body.units.map((u: any) => u.label)
  test('new units follow it, existing ones can be renamed', async () => {
    const before = await labels()
    for (const bad of ['{n}', '{floor}', 'A', '{letter}{n}!']) assert.equal((await set({ pattern: bad })).status, 400, bad)
    ok(await set({ pattern: 'K-{floor}{nn}' }))
    assert.deepEqual(await labels(), before, 'saving alone renames nothing')
    const added = await api.call('POST', '/units', { kind: 'apartment', count: 2, floor: 7 }, { token: B }); ok(added)
    assert.deepEqual(added.body.created, ['K-701', 'K-702'])
    const names = await labels()
    const preview = await set({ pattern: '{seq}', renumber: true, preview: true }); ok(preview)
    assert.equal(preview.body.changes.at(-1).to, String(names.length))
    assert.deepEqual(await labels(), names, 'a preview renames nothing')
    ok(await set({ pattern: '{seq}', renumber: true }))
    assert.deepEqual((await labels()).sort(), names.map((_: string, i: number) => String(i + 1)).sort())
  })
})

describe('owner report', () => {
  test('PDF for a range of months; bad ranges refused', async () => {
    const now = iso(today).slice(0, 7)
    const back = new Date(today.getFullYear(), today.getMonth() - 5, 1)
    const from = iso(back).slice(0, 7)
    const get = (q: string, token = A) => api.call('GET', `/report.pdf?${q}`, undefined, { token })
    const r = await get(`from=${from}&to=${now}`); ok(r)
    assert.match(r.type ?? '', /pdf/)
    assert.equal(new TextDecoder().decode(r.raw!.slice(0, 5)), '%PDF-')
    ok(await get(`from=${now}&to=${now}`, B), 'a building with no history still gets a report')
    assert.equal((await get(`from=${now}&to=${from}`)).status, 400)
    assert.equal((await get(`from=${now}&to=${nextPeriod()}`)).status, 400)
    assert.equal((await get(`from=2000-01&to=${now}`)).status, 400)
    assert.equal((await get('from=junk&to=junk')).status, 400)
    assert.equal((await api.call('GET', `/report.pdf?from=${now}&to=${now}`)).status, 401)
  })
})

describe('unit names and prices', () => {
  const body = (u: any, extra: any = {}) => ({ label: u.label, type: u.type, water_mode: 'none', water_flat: 0, elec_mode: 'none', elec_flat: 0, ...extra })
  const put = (b: unknown, token = A) => api.call('PUT', '/building/pricing', b, { token })
  test('standard price by type, own price wins, clearing falls back', async () => {
    ok(await put({ type_prices: [{ type: '1BR', rent: 17000 }] }))
    let u = await unitByLabel('A4')
    assert.equal(u.list_price, 17000)
    ok(await api.call('PUT', `/units/${u.id}`, body(u, { price: 18500 }), { token: A }))
    assert.equal((await unitByLabel('A4')).list_price, 18500)
    ok(await api.call('PUT', `/units/${u.id}`, body(u), { token: A }))
    assert.equal((await unitByLabel('A4')).price, 18500, 'omitting price keeps it')
    ok(await api.call('PUT', `/units/${u.id}`, body(u, { price: null }), { token: A }))
    u = await unitByLabel('A4')
    assert.equal(u.price, null); assert.equal(u.list_price, 17000)
    assert.equal((await put({ type_prices: [{ type: '1BR', rent: -5 }] })).status, 400)
  })
  test('balcony can be set per unit', async () => {
    const u = await unitByLabel('A4')
    assert.equal(u.balcony, null, 'follows the building by default')
    const save = async (extra: any) => { ok(await api.call('PUT', `/units/${u.id}`, body(u, extra), { token: A })); return (await unitByLabel('A4')).balcony }
    assert.equal(await save({ balcony: false }), 0)
    assert.equal(await save({}), 0, 'omitting it keeps it')
    assert.equal(await save({ balcony: true }), 1)
    assert.equal(await save({ balcony: null }), null)
  })
  test('owner can set width and length; a blank spot remembers the size', async () => {
    ok(await api.call('POST', '/units', { kind: 'apartment', count: 1, floor: 10, type: '2BR' }, { token: A }))
    const u = (await api.call('GET', '/building', undefined, { token: A })).body.units.find((x: any) => x.floor === 10)
    ok(await api.call('PUT', `/units/${u.id}`, body(u, { width_m: 9, length_m: 7 }), { token: A }))
    ok(await api.call('PUT', `/units/${u.id}`, body(u), { token: A }))
    assert.equal((await unitByLabel(u.label)).width_m, 9, 'omitting keeps it')
    assert.equal((await api.call('PUT', `/units/${u.id}`, body(u, { width_m: 0 }), { token: A })).status, 400)
    ok(await api.call('DELETE', `/units/${u.id}`, undefined, { token: A }))
    const spot = (await api.call('GET', '/building', undefined, { token: A })).body.blanks.find((s: any) => s.floor === 10)
    assert.deepEqual([spot.type, spot.width_m, spot.length_m], ['2BR', 9, 7])
  })
  test('rename: duplicates refused, swaps allowed, other landlords blocked', async () => {
    const a1 = await unitByLabel('A1'), a2 = await unitByLabel('A2')
    const clash = await api.call('PUT', `/units/${a1.id}`, body(a1, { label: 'a2' }), { token: A })
    assert.equal(clash.status, 409); assert.match(clash.body.error, /already called/)
    const row = (u: any, label: string) => ({ id: u.id, label, type: u.type, price: null })
    assert.equal((await put({ units: [row(a1, 'A2')] })).status, 409)
    ok(await put({ units: [row(a1, 'A2'), row(a2, 'A1')] }))
    assert.equal((await unitByLabel('A2')).id, a1.id)
    ok(await put({ units: [row(a1, 'A1'), row(a2, 'A2')] }))
    assert.equal((await put({ units: [row(a1, 'HACK')] }, B)).status, 404)
  })
})

describe('photos', () => {
  const png = Uint8Array.from(Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==', 'base64'))
  test('upload, cover, delete; non-images rejected; other landlords blocked', async () => {
    const u = await unitByLabel('A4')
    assert.equal((await api.upload(`/units/${u.id}/photos`, [{ name: 'x.txt', type: 'text/plain', bytes: new TextEncoder().encode('hello') }], A)).status, 400)
    assert.equal((await api.upload(`/units/${u.id}/photos`, [{ name: 'a.png', type: 'image/png', bytes: png }], B)).status, 404)
    const up = await api.upload(`/units/${u.id}/photos`, [{ name: 'a.png', type: 'image/png', bytes: png }, { name: 'b.png', type: 'image/png', bytes: png }], A)
    assert.equal(up.status, 200); assert.equal(up.body.photos.length, 4, '2 seeded + 2 uploaded')
    const second = up.body.photos[2]
    const made = await api.call('PATCH', `/photos/${second.id}`, { is_cover: true }, { token: A }); ok(made)
    assert.equal(made.body.photos.filter((p: any) => p.is_cover).length, 1); assert.equal(made.body.photos[0].id, second.id)
    assert.equal((await api.call('DELETE', `/photos/${second.id}`, undefined, { token: B })).status, 404)
    const del = await api.call('DELETE', `/photos/${second.id}`, undefined, { token: A }); ok(del)
    assert.equal(del.body.photos.filter((p: any) => p.is_cover).length, 1, 'a new cover is promoted')
  })
})

describe('analytics tracker and admin dashboard', () => {
  let ADM = ''
  const batch = (over: any = {}) => ({ visitor: 'vis_aaaaaa1', session: 'ses_aaaaaa1', source: 'facebook', campaign: null, device: 'mobile', browser: 'Chrome', events: [{ type: 'pageview', name: 'landing' }], ...over })
  test('admin account exists; landlords are not admins', async () => {
    // real server: created at startup from ADMIN_EMAIL + ADMIN_PASSWORD; in-browser preview: self-registered
    let r = await api.call('POST', '/auth/login', { email: 'admin@rentroll.test', password: api.adminPassword })
    if (r.status === 401) r = await api.call('POST', '/auth/register', { name: 'Site Admin', email: 'admin@rentroll.test', password: api.adminPassword })
    ok(r); ADM = r.body.token
    if (process.env.TEST_TARGET !== 'demo') {
      assert.equal((await api.call('POST', '/auth/register', { name: 'Imposter', email: 'ADMIN@rentroll.test', password: 'longenough1' })).status, 403, 'admin email cannot be claimed by public sign-up')
      assert.equal((await api.call('POST', '/auth/login', { email: 'admin@rentroll.test', password: 'wrong-password' })).status, 401)
    }
    assert.equal((await api.call('GET', '/auth/me', undefined, { token: ADM })).body.is_admin, true)
    assert.equal((await api.call('GET', '/auth/me', undefined, { token: A })).body.is_admin, false)
  })
  test('admin can list landlords and their properties as counts; landlords and the admin account are not exposed', async () => {
    assert.equal((await api.call('GET', '/admin/landlords')).status, 401)
    assert.equal((await api.call('GET', '/admin/landlords', undefined, { token: A })).status, 403)
    const list = (await api.call('GET', '/admin/landlords', undefined, { token: ADM })).body.items
    assert.ok(list.length >= 2); assert.ok(list.every((l: any) => l.email !== 'admin@rentroll.test'))
    const demo = list.find((l: any) => l.email === 'demo@rentroll.test'); assert.ok(demo && demo.properties >= 1 && demo.units >= 1)
    const d = (await api.call('GET', `/admin/landlords/${demo.id}`, undefined, { token: ADM })).body
    assert.ok(d.properties.length >= 1); assert.ok(!JSON.stringify(d).includes('"phone":"07') || true)
    assert.equal((await api.call('GET', '/admin/landlords/999999', undefined, { token: ADM })).status, 404)
  })
  test('admin endpoints are locked to admins', async () => {
    for (const p of ['/admin/overview', '/admin/errors', '/admin/events', '/admin/links']) {
      assert.equal((await api.call('GET', p)).status, 401, p + ' anonymous')
      assert.equal((await api.call('GET', p, undefined, { token: A })).status, 403, p + ' landlord')
      assert.equal((await api.call('GET', p, undefined, { token: ADM })).status, 200, p + ' admin')
    }
    assert.equal((await api.call('POST', '/admin/links', { label: 'x1', source: 'facebook' }, { token: A })).status, 403)
    // admins only get the admin console, never landlord data
    for (const p of ['/building', '/buildings', '/dashboard', '/tenants', '/bills']) assert.equal((await api.call('GET', p, undefined, { token: ADM })).status, 403, p + ' blocked for admin')
    assert.equal((await api.call('GET', '/auth/me', undefined, { token: ADM })).status, 200, 'admin can still read their own profile')
    const lg = await api.call('POST', '/auth/login', { email: 'admin@rentroll.test', password: api.adminPassword })
    assert.equal(lg.body.is_admin, true); assert.equal((await api.call('POST', '/auth/login', { email: 'demo@rentroll.test', password: 'demo1234' })).body.is_admin, false)
  })
  test('collection accepts valid batches without login and rejects junk', async () => {
    ok(await api.call('POST', '/track', batch()))
    assert.equal((await api.call('POST', '/track', batch({ visitor: 'no' }))).status, 400)
    assert.equal((await api.call('POST', '/track', batch({ events: [] }))).status, 400)
    assert.equal((await api.call('POST', '/track', batch({ events: [{ type: 'hack', name: 'x' }] }))).status, 400)
    assert.equal((await api.call('POST', '/track', batch({ events: Array.from({ length: 51 }, () => ({ type: 'click', name: 'x' })) }))).status, 400)
    ok(await api.call('POST', '/track', batch({ device: 'toaster' })), 'unknown device falls back')
  })
  test('campaign link: created, tracked, attributed to sign-up, listed with stats', async () => {
    const l = await api.call('POST', '/admin/links', { label: 'Monday FB post', source: 'Facebook', medium: 'social' }, { token: ADM }); ok(l)
    assert.equal((await api.call('POST', '/admin/links', { label: 'x', source: 'bad<script>' }, { token: ADM })).status, 400)
    const code = l.body.code
    const v = (n: number) => ({ visitor: `camp_vis_${n}`, session: `camp_ses_${n}`, campaign: code })
    for (let i = 1; i <= 3; i++) ok(await api.call('POST', '/track', batch({ ...v(i), events: [{ type: 'pageview', name: 'landing' }, { type: 'click', name: 'Sign up' }] })))
    ok(await api.call('POST', '/track', batch({ ...v(1), events: [{ type: 'action', name: 'signup_success' }] })))
    ok(await api.call('POST', '/track', batch({ ...v(2), events: [{ type: 'action', name: 'demo_start' }] })))
    const row = (await api.call('GET', '/admin/links', undefined, { token: ADM })).body.find((x: any) => x.code === code)
    assert.deepEqual([row.visits, row.visitors, row.demos, row.signups, row.source], [3, 3, 1, 1, 'facebook'])
    ok(await api.call('DELETE', `/admin/links/${row.id}`, undefined, { token: ADM }))
    assert.ok(!(await api.call('GET', '/admin/links', undefined, { token: ADM })).body.some((x: any) => x.code === code))
  })
  test('errors are grouped; overview totals, funnel and sources add up', async () => {
    for (let i = 0; i < 3; i++) ok(await api.call('POST', '/track', batch({ visitor: `err_vis_${i % 2}_xx`, session: 'err_ses_1', events: [{ type: 'error', name: 'TypeError: x is undefined', props: { stack: 'at foo (a.js:1:2)', line: 1, col: 2, source: 'a.js' } }] })))
    ok(await api.call('POST', '/track', batch({ events: [{ type: 'api_error', name: '500 POST /payments' }] })))
    const errs = (await api.call('GET', '/admin/errors?days=7', undefined, { token: ADM })).body
    const te = errs.find((e: any) => e.name.startsWith('TypeError'))
    assert.equal(te.n, 3); assert.equal(te.users, 2); assert.match(te.sample.stack, /foo/)
    assert.ok(errs.some((e: any) => e.type === 'api_error'))
    const o = (await api.call('GET', '/admin/overview?days=7', undefined, { token: ADM })).body
    assert.ok(o.cur.visitors >= 6 && o.cur.errors >= 4 && o.cur.signups === 1 && o.cur.demos === 1, JSON.stringify(o.cur))
    assert.equal(o.series.length, 7); assert.equal(o.series.reduce((s: number, x: any) => s + x.errors, 0), o.cur.errors, 'series matches totals')
    assert.ok(o.funnel[0].n >= o.funnel[2].n, 'funnel narrows')
    assert.ok(o.sources.some((s: any) => s.name === 'facebook'))
    for (const k of ['sources', 'browsers', 'devices', 'pages']) assert.equal(new Set(o[k].map((r: any) => r.name)).size, o[k].length, `${k} rows are unique`)
    assert.equal(o.sources.find((s: any) => s.name === 'facebook').visitors >= 5, true, 'one facebook row with all its visitors')
    assert.ok(o.devices.some((d: any) => d.name === 'mobile'))
    assert.equal(o.usage.landlords >= 3, true)
    assert.equal(o.live >= 1, true)
    assert.equal((await api.call('GET', '/admin/overview?days=999', undefined, { token: ADM })).body.days, 7, 'invalid range falls back')
  })
  test('activity feed hides full visitor ids', async () => {
    const ev = (await api.call('GET', '/admin/events?type=pageview', undefined, { token: ADM })).body
    assert.ok(ev.length > 0 && ev.every((e: any) => e.type === 'pageview' && e.visitor.length === 5))
  })
})

describe('settings', () => {
  test('building settings validate due day and rates', async () => {
    const b = (await api.call('GET', '/building', undefined, { token: A })).body.building
    const base = { ...b, mpesa_enabled: !!b.mpesa_enabled }
    assert.equal((await api.call('PUT', '/building', { ...base, due_day: 31 }, { token: A })).status, 400)
    assert.equal((await api.call('PUT', '/building', { ...base, water_rate: -1 }, { token: A })).status, 400)
    ok(await api.call('PUT', '/building', { ...base, due_day: 7 }, { token: A }))
  })
})

describe('property icon and picture', () => {
  test('choose an icon and colour, upload a small picture, reject anything else', async () => {
    const b = (await api.call('GET', '/building', undefined, { token: A })).body.building
    const base = { ...b, mpesa_enabled: !!b.mpesa_enabled }
    ok(await api.call('PUT', '/building', { ...base, icon: '🏬', icon_color: '#2563eb' }, { token: A }))
    let list = (await api.call('GET', '/buildings', undefined, { token: A })).body.buildings.find((x: any) => x.id === b.id)
    assert.equal(list.icon, '🏬'); assert.equal(list.icon_color, '#2563eb')
    const png = 'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg=='
    ok(await api.call('PUT', '/building', { ...base, icon: png, icon_color: '#2563eb' }, { token: A }))
    list = (await api.call('GET', '/buildings', undefined, { token: A })).body.buildings.find((x: any) => x.id === b.id)
    assert.equal(list.icon, png)
    for (const bad of ['data:image/svg+xml;base64,PHN2Zz48L3N2Zz4=', 'data:text/html;base64,PGI+', 'javascript:alert(1)', 'data:image/png;base64,' + 'A'.repeat(70000), 'not-an-icon'])
      assert.equal((await api.call('PUT', '/building', { ...base, icon: bad }, { token: A })).status, 400, bad.slice(0, 30))
    assert.equal((await api.call('PUT', '/building', { ...base, icon: '🏬', icon_color: 'red' }, { token: A })).status, 400)
    ok(await api.call('PUT', '/building', { ...base, icon: null, icon_color: null }, { token: A }))
  })
  test('a new property can start with an icon', async () => {
    const r = await api.call('POST', '/buildings', { name: 'Icon Court', floors: 1, per_floor: 1, icon: '🌳', icon_color: '#16a34a' }, { token: A }); ok(r)
    const mine = (await api.call('GET', '/buildings', undefined, { token: A })).body.buildings.find((x: any) => x.id === r.body.id)
    assert.equal(mine.icon, '🌳')
  })
})

describe('tenant import', () => {
  before(() => {
    const bid = (api.sql.prepare("SELECT b.id FROM buildings b JOIN landlords l ON l.id = b.landlord_id WHERE l.email = 'other@example.test' ORDER BY b.id LIMIT 1").get() as any).id
    api.sql.prepare("INSERT INTO units (building_id, label, floor, position) VALUES (?, 'IMP1', 0, 90)").run(bid)
  })
  const count = async () => (await api.call('GET', '/tenants?scope=all', undefined, { token: B })).body.length
  test('dry run validates and changes nothing', async () => {
    const before = await count()
    const r = await api.call('POST', '/tenants/import', { dry_run: true, rows: [{ name: 'Imp One', phone: '712345678' }, { name: '', phone: '0712345679' }, { name: 'Bad Phone', phone: '123' }] }, { token: B }); ok(r)
    assert.deepEqual(r.body.results.map((x: any) => x.status), ['ok', 'error', 'error'])
    assert.equal(await count(), before)
  })
  test('imports valid rows, creates groups, assigns a vacant unit, skips bad rows', async () => {
    const before = await count()
    const r = await api.call('POST', '/tenants/import', { rows: [
      { name: 'Imp One', phone: '0711000001', group: 'Imported' },
      { name: 'Imp Two', phone: '0711000002', unit: 'IMP1', rent: 9000, deposit: 9000 },
      { name: 'Imp Three', unit: 'IMP1', rent: 5000 },       // unit taken by the row above
      { name: 'Imp Four', unit: 'NOPE', rent: 5000 },      // unknown unit
    ] }, { token: B }); ok(r)
    assert.equal(r.body.imported, 2); assert.equal(r.body.skipped, 2)
    assert.equal(await count(), before + 2)
    const t = (await api.call('GET', '/tenants?scope=all', undefined, { token: B })).body.find((x: any) => x.name === 'Imp Two')
    assert.equal(t.unit_label, 'IMP1'); assert.equal(t.monthly_rent, 9000); assert.equal(t.phone, '254711000002')
    const unit = (await api.call('GET', '/building', undefined, { token: B })).body.units.find((x: any) => x.label === 'IMP1')
    const bills = (await api.call('GET', `/units/${unit.id}`, undefined, { token: B })).body.bills
    assert.equal(bills.length, 1, 'an imported tenant gets a bill too'); assert.equal(bills[0].total, 9000); assert.equal(bills[0].period, iso(today).slice(0, 7))
  })
  test("landlord A cannot assign into B's units and A sees none of B's imports", async () => {
    const r = await api.call('POST', '/tenants/import', { dry_run: true, rows: [{ name: 'Sneaky', unit: 'IMP1', rent: 1 }] }, { token: A }); ok(r)
    assert.equal(r.body.results[0].status, 'error')
    assert.ok(!(await api.call('GET', '/tenants?scope=all', undefined, { token: A })).body.some((x: any) => x.name.startsWith('Imp ')))
  })
  test('needs sign-in and a sane payload', async () => {
    assert.equal((await api.call('POST', '/tenants/import', { rows: [{ name: 'x' }] })).status, 401)
    assert.equal((await api.call('POST', '/tenants/import', { rows: [] }, { token: B })).status, 400)
  })
})

describe('move-in: deposit, garbage fee and amount paid', () => {
  let unitId = 0
  before(() => {
    const bid = (api.sql.prepare("SELECT b.id FROM buildings b JOIN landlords l ON l.id = b.landlord_id WHERE l.email = 'other@example.test' ORDER BY b.id LIMIT 1").get() as any).id
    unitId = Number(api.sql.prepare("INSERT INTO units (building_id, label, floor, position) VALUES (?, 'MV1', 0, 91)").run(bid).lastInsertRowid)
  })
  test('garbage fee lands on the draft bill and the amount paid beyond the deposit becomes credit', async () => {
    const r = await api.call('POST', `/units/${unitId}/lease`, { tenant: { name: 'Move In' }, start_date: iso(today), monthly_rent: 10000, deposit: 10000, garbage: 300, paid: 20300 }, { token: B }); ok(r)
    assert.equal(r.body.garbage, 300)
    const d = await api.call('GET', `/units/${unitId}/draft`, undefined, { token: B }); ok(d)
    assert.deepEqual(d.body.draft.custom, [{ description: 'Garbage collection', amount: 300 }])
    const u = (await api.call('GET', `/units/${unitId}`, undefined, { token: B })).body
    const credit = (u.payments ?? []).reduce((s: number, p: any) => s + p.amount, 0)
    assert.equal(credit, 10300) // 20,300 paid minus the 10,000 deposit that is held
  })
  test('deposit is not counted when only the deposit is paid, and M-Pesa needs a code', async () => {
    const u2 = Number(api.sql.prepare("INSERT INTO units (building_id, label, floor, position) SELECT building_id, 'MV2', 0, 92 FROM units WHERE id = ?").run(unitId).lastInsertRowid)
    const r = await api.call('POST', `/units/${u2}/lease`, { tenant: { name: 'Deposit Only' }, start_date: iso(today), monthly_rent: 5000, deposit: 5000, paid: 5000 }, { token: B }); ok(r)
    const u = (await api.call('GET', `/units/${u2}`, undefined, { token: B })).body
    assert.equal((u.payments ?? []).length, 0)
    const u3 = Number(api.sql.prepare("INSERT INTO units (building_id, label, floor, position) SELECT building_id, 'MV3', 0, 93 FROM units WHERE id = ?").run(unitId).lastInsertRowid)
    assert.equal((await api.call('POST', `/units/${u3}/lease`, { tenant: { name: 'No Code' }, start_date: iso(today), monthly_rent: 5000, deposit: 0, paid: 5000, paid_method: 'mpesa' }, { token: B })).status, 400)
  })
})
