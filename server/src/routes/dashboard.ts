import { Router } from 'express'
import { db } from '../db.js'
import { activeLease, wrap } from '../http.js'
import { billsForUnit, round2, todayStr } from '../domain.js'

export const dashboardRouter = Router()

function monthsBack(n: number, from = new Date()): string[] {
  const out: string[] = []
  for (let i = n - 1; i >= 0; i--) {
    const d = new Date(from.getFullYear(), from.getMonth() - i, 1)
    out.push(`${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}`)
  }
  return out
}

dashboardRouter.get('/dashboard', wrap((req, res) => {
  const bid = req.auth.buildingId
  const today = todayStr()
  const period = today.slice(0, 7)
  const units = db.prepare('SELECT * FROM units WHERE building_id = ? AND removed_at IS NULL').all(bid) as any[]

  let occupied = 0, expectedRent = 0, outstanding = 0
  const overdue: any[] = []
  for (const u of units) {
    const lease = activeLease(u.id)
    if (lease) { occupied++; expectedRent += lease.monthly_rent }
    const open = billsForUnit(u.id).filter((b) => b.balance > 0)
    outstanding += open.reduce((s, b) => s + b.balance, 0)
    const od = open.filter((b) => b.status === 'overdue')
    if (od.length) {
      const t = db.prepare('SELECT t.name, t.phone FROM tenants t JOIN leases l ON l.tenant_id = t.id WHERE l.id = ?').get(od[0].lease_id) as any
      overdue.push({
        unit_id: u.id, label: u.label, tenant_name: t?.name, phone: t?.phone, former: !lease,
        amount: round2(od.reduce((s, b) => s + b.balance, 0)), days_overdue: Math.max(...od.map((b) => b.days_overdue)), bills: od.length,
      })
    }
  }
  overdue.sort((a, b) => b.amount - a.amount)

  const sumBilled = db.prepare('SELECT COALESCE(SUM(b.total),0) s FROM bills b JOIN units u ON u.id=b.unit_id WHERE u.building_id=? AND b.period=?')
  const sumPaid = db.prepare("SELECT COALESCE(SUM(p.amount),0) s FROM payments p JOIN units u ON u.id=p.unit_id WHERE u.building_id=? AND substr(p.paid_at,1,7)=? AND p.method != 'deposit'")
  const trend = monthsBack(6).map((p) => ({ period: p, billed: round2((sumBilled.get(bid, p) as any).s), collected: round2((sumPaid.get(bid, p) as any).s) }))

  res.json({
    period,
    occupancy: { total: units.length, occupied, vacant: units.length - occupied, rate: units.length ? occupied / units.length : 0 },
    expected_rent: round2(expectedRent),
    billed: trend[trend.length - 1].billed,
    collected: trend[trend.length - 1].collected,
    outstanding: round2(outstanding),
    arrears_units: overdue.length,
    overdue,
    trend,
  })
}))
