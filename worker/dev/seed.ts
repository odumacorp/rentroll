// LOCAL DEVELOPMENT ONLY. Creates made-up landlords so the admin screens have something to show. Never run against real data.
import app from '../src/index'
import { createInvoice } from '../src/subscription'

export async function seedDemo(env: any) {
  if (await env.CONTROL.prepare("SELECT 1 FROM users WHERE email = 'sample1@example.test'").first()) return false // already seeded
  let ip = 0
  const call = async (method: string, path: string, body?: unknown, token?: string) => {
    const r = await app.fetch(new Request('http://localhost/api' + path, { method, headers: { 'cf-connecting-ip': `198.18.0.${++ip % 250}`, ...(body ? { 'content-type': 'application/json' } : {}), ...(token ? { authorization: `Bearer ${token}` } : {}) }, body: body ? JSON.stringify(body) : undefined }), env)
    const j: any = await r.json().catch(() => null)
    if (!r.ok) throw new Error(`seed ${method} ${path}: ${r.status} ${JSON.stringify(j)}`)
    return j
  }
  const signup = async (n: number, name: string, business: string, county: string, units: number) => {
    const r = await call('POST', '/auth/register', { name, business, phone: `07220000${String(n).padStart(2, '0')}`, email: `sample${n}@example.test`, password: 'sample-password-1', county, units, accept_terms: true })
    await call('POST', '/auth/verify', { channel: 'email', code: r.dev_codes.email }, r.token)
    const org = await env.CONTROL.prepare('SELECT o.id FROM orgs o JOIN memberships m ON m.org_id = o.id JOIN users u ON u.id = m.user_id WHERE u.email = ?').bind(`sample${n}@example.test`).first()
    return { t: r.token as string, orgId: org.id as string }
  }
  const apply = async (t: string, business: string, county: string, town: string, props: { name: string; area: string; units: Record<string, number> }[], plan: string) => {
    await call('PUT', '/application', { details: { business, county, town, role: 'landlord', properties: props } }, t)
    await call('PUT', '/application', { needs: { plan, period: 'monthly', modules: ['water', 'garbage'], collection: 'M-Pesa till and cash', note: 'Sample application' } }, t)
    return (await call('POST', '/application/submit', {}, t)).application
  }
  const fill = async (t: string, count: number, tenants: number, names: string[]) => {
    await call('POST', '/units', { kind: 'apartment', count, floor: 0 }, t)
    const units = (await call('GET', '/building', undefined, t)).units.slice(0, tenants)
    for (const [i, u] of units.entries()) {
      await call('POST', `/units/${u.id}/lease`, { tenant: { name: names[i % names.length], phone: `07110${String(10000 + i * 37).slice(0, 5)}` }, start_date: '2026-01-01', monthly_rent: 8000 + (i % 3) * 1500, deposit: 8000 }, t)
      await call('POST', `/units/${u.id}/bills`, { period: '2026-12', issue_date: '2026-12-01', due_date: '2026-12-05', draft: { unit_id: u.id, rent: 8000 + (i % 3) * 1500, water: { mode: 'flat', flat: 300 }, electricity: { mode: 'none' }, custom: [] } }, t)
      if (i % 2 === 0) await call('POST', '/payments', { unit_id: u.id, amount: 8300 + (i % 3) * 1500, method: 'cash', paid_at: '2026-12-03' }, t)
    }
  }
  const setStatus = (orgId: string, status: string, extra = '') => env.CONTROL.prepare(`UPDATE orgs SET status = ?${extra} WHERE id = ?`).bind(status, orgId).run()
  const day = 864e5

  // 1. an active paying landlord with two properties
  const a = await signup(1, 'Grace Wanjiru', 'Mwangi Heights', 'Nakuru', 14)
  await fill(a.t, 8, 6, ['Peter Otieno', 'Mary Njeri', 'John Kamau', 'Aisha Hassan', 'David Mutua', 'Lucy Akinyi'])
  await call('POST', '/buildings', { name: 'Milimani Court', location: 'Milimani, Nakuru', floors: 2, per_floor: 3 }, a.t)
  await env.CONTROL.prepare("UPDATE applications SET status = 'approved', ref = 'RR-2025-0001', submitted_at = ? WHERE org_id = ?").bind(new Date(Date.now() - 30 * day).toISOString(), a.orgId).run()
  await setStatus(a.orgId, 'active', ", plan_id = 'starter', billing_period = 'monthly', period_end = '" + new Date(Date.now() + 20 * day).toISOString() + "'")

  // 2. a landlord on a free trial
  const b = await signup(2, 'Samuel Kiptoo', 'Kilimani Rentals', 'Nairobi', 6)
  await fill(b.t, 6, 3, ['Esther Wambui', 'Brian Odhiambo', 'Faith Chebet'])
  await env.CONTROL.prepare("UPDATE applications SET status = 'approved', ref = 'RR-2025-0002' WHERE org_id = ?").bind(b.orgId).run()
  await setStatus(b.orgId, 'trial', ", plan_id = 'growth', trial_ends_at = '" + new Date(Date.now() + 9 * day).toISOString() + "'")

  // 3. a new application waiting for review
  const c = await signup(3, 'Halima Said', 'Baraka Apartments', 'Mombasa', 22)
  await apply(c.t, 'Baraka Apartments', 'Mombasa', 'Nyali', [{ name: 'Baraka Block A', area: 'Nyali', units: { bedsitter: 8, br1: 6 } }, { name: 'Baraka Block B', area: 'Bamburi', units: { br2: 5, shop: 3 } }], 'growth')

  // 4. approved, waiting for payment, with a payment the admin has to confirm
  const d = await signup(4, 'Kevin Mutiso', 'Zawadi Properties', 'Kisumu', 12)
  await apply(d.t, 'Zawadi Properties', 'Kisumu', 'Milimani', [{ name: 'Zawadi Plaza', area: 'Milimani', units: { single_room: 6, br1: 6 } }], 'starter')
  await env.CONTROL.prepare("UPDATE settings SET value = ? WHERE key = 'payment_details' AND value LIKE '%\"mpesa_number\":\"\"%'").bind(JSON.stringify({ mpesa_number: '0700000000', till_or_paybill: '', registered_name: 'SAMPLE: replace in Settings', instructions: '' })).run()
  const inv: any = await createInvoice(env, { orgId: d.orgId, planId: 'starter', units: 12, period: 'monthly', kind: 'signup', by: null })
  await env.CONTROL.prepare("UPDATE applications SET status = 'approved' WHERE org_id = ?").bind(d.orgId).run()
  await setStatus(d.orgId, 'awaiting_payment', ", plan_id = 'starter', billing_period = 'monthly'")
  await call('POST', `/invoices/${inv.id}/paid`, { code: 'SAMPLE12AB', amount: 1000, phone: '0722000004', paid_on: '2026-12-24' }, d.t)
  return true
}
