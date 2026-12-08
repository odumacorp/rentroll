import PDFDocument from 'pdfkit'
import { db } from './db.js'
import { billsForUnit, periodLabel, round2, summariseUnit, todayStr } from './domain.js'
import { arrangeWings, type Side } from './wings.js'

const SIDE_NAME: Record<Side, string> = { N: 'North', E: 'East', S: 'South', W: 'West' }
const ink = '#0f172a', muted = '#64748b', line = '#e2e8f0', accent = '#0f766e'
const floorName = (f: number) => (f === 0 ? 'Ground' : `Floor ${f}`)

/** Every month from `from` to `to` inclusive, as YYYY-MM. */
export function monthRange(from: string, to: string): string[] {
  const out: string[] = []
  let [y, m] = from.split('-').map(Number)
  for (let p = from; p <= to && out.length < 25; p = `${y}-${String(m).padStart(2, '0')}`) {
    out.push(p)
    if (++m > 12) { m = 1; y++ }
  }
  return out
}
const monthEnd = (p: string) => { const [y, m] = p.split('-').map(Number); return `${p}-${String(new Date(y, m, 0).getDate()).padStart(2, '0')}` }

function collect(buildingId: number, months: string[]) {
  const building = db.prepare('SELECT * FROM buildings WHERE id = ?').get(buildingId) as any
  const allUnits = db.prepare('SELECT * FROM units WHERE building_id = ? ORDER BY floor, position').all(buildingId) as any[]
  const leases = db.prepare(`SELECT l.*, t.name, t.phone, u.label FROM leases l JOIN tenants t ON t.id = l.tenant_id JOIN units u ON u.id = l.unit_id WHERE u.building_id = ?`).all(buildingId) as any[]
  const payments = db.prepare("SELECT p.unit_id, p.amount, substr(p.paid_at,1,7) month FROM payments p JOIN units u ON u.id = p.unit_id WHERE u.building_id = ? AND p.method != 'deposit'").all(buildingId) as any[]
  const bills = allUnits.flatMap((u) => billsForUnit(u.id))
  const inRange = new Set(months)
  const sum = <T>(list: T[], f: (x: T) => number) => round2(list.reduce((s, x) => s + f(x), 0))
  const today = todayStr()

  const units = allUnits.filter((u) => !u.removed_at).map((u) => {
    const lease = leases.find((l) => l.unit_id === u.id && l.active)
    return {
      ...u, lease, ...summariseUnit(u.id, !!lease),
      billed: sum(bills.filter((b) => b.unit_id === u.id && inRange.has(b.period)), (b) => b.total),
      collected: sum(payments.filter((p) => p.unit_id === u.id && inRange.has(p.month)), (p) => p.amount),
      monthsOccupied: months.filter((m) => leases.some((l) => l.unit_id === u.id && l.start_date <= monthEnd(m) && (l.active || (l.moved_out_on ?? '') >= `${m}-01`))).length,
    }
  })

  const monthly = months.map((m) => {
    const at = monthEnd(m) < today ? monthEnd(m) : today
    const total = allUnits.filter((u) => !u.removed_at || u.removed_at.slice(0, 10) > at).length
    const occupied = leases.filter((l) => l.start_date <= at && (l.active || (l.moved_out_on ?? '') > at)).length
    const monthBills = bills.filter((b) => b.period === m)
    return {
      month: m, total, occupied,
      movedIn: leases.filter((l) => l.start_date.startsWith(m)).length,
      movedOut: leases.filter((l) => !l.active && l.moved_out_on?.startsWith(m)).length,
      billed: sum(monthBills, (b) => b.total),
      collected: sum(payments.filter((p) => p.month === m), (p) => p.amount),
      unpaid: sum(monthBills, (b) => Math.max(0, b.balance)),
    }
  })

  const moves = leases.flatMap((l) => [
    ...(inRange.has(l.start_date.slice(0, 7)) ? [{ date: l.start_date, what: 'Moved in', l }] : []),
    ...(!l.active && l.moved_out_on && inRange.has(l.moved_out_on.slice(0, 7)) ? [{ date: l.moved_out_on, what: 'Moved out', l }] : []),
  ]).sort((a, b) => a.date.localeCompare(b.date))

  // the same wing placement the 3D view shows (blank spots take part so nothing shifts)
  let design: any = null
  try { design = JSON.parse(building.design) } catch { /* classic view */ }
  const sides = design?.template === 'wings' ? (['N', 'E', 'S', 'W'] as Side[]).filter((s) => design.sides?.[s]) : []
  const wingOf = new Map<number, Side>()
  if (sides.length) {
    const blanks = (db.prepare('SELECT id, floor, position, wing FROM blank_units WHERE building_id = ?').all(buildingId) as any[]).map((b) => ({ ...b, id: -b.id }))
    const arranged = arrangeWings([...units, ...blanks], sides)
    for (const s of sides) for (const list of arranged[s].values()) for (const u of list) wingOf.set(u.id, s)
  }
  const groups = (sides.length ? sides.map((s) => ({ side: s as Side | null, name: `${SIDE_NAME[s]} wing`, units: units.filter((u) => wingOf.get(u.id) === s) })) : [{ side: null as Side | null, name: 'Whole building', units }])
  return { building, units, groups, sides, monthly, moves }
}

export function renderReportPdf(buildingId: number, months: string[]): PDFKit.PDFDocument {
  const d = collect(buildingId, months)
  const cur = d.building.currency
  const money = (n: number) => Math.round(n).toLocaleString('en-KE')
  const pct = (a: number, b: number) => (b ? `${Math.round((a / b) * 100)}%` : '0%')
  const range = months.length > 1 ? `${periodLabel(months[0])} to ${periodLabel(months[months.length - 1])}` : periodLabel(months[0])
  const doc = new PDFDocument({ size: 'A4', margin: 40, bufferPages: true, info: { Title: `${d.building.name} report` } })
  const W = doc.page.width - 80, bottom = doc.page.height - 56
  let y = 40

  const room = (h: number) => { if (y + h > bottom) { doc.addPage(); y = 40; return true } return false }
  const heading = (t: string) => { room(70); y += 10; doc.font('Helvetica-Bold').fontSize(12).fillColor(accent).text(t, 40, y); y += 20 }
  const note = (t: string) => { room(16); doc.font('Helvetica').fontSize(8).fillColor(muted).text(t, 40, y, { width: W }); y = doc.y + 6 }
  /** Columns are [title, width as a share of the page, right-aligned?]. The header repeats on each new page. */
  const table = (cols: [string, number, boolean?][], rows: string[][], boldLast = false) => {
    const draw = (cells: string[], head: boolean, bold: boolean) => {
      let x = 40
      if (head) doc.rect(40, y - 3, W, 15).fill('#f1f5f9')
      doc.font(head || bold ? 'Helvetica-Bold' : 'Helvetica').fontSize(head ? 7.5 : 8.5).fillColor(head ? muted : ink)
      cols.forEach(([, share, right], i) => {
        doc.text(cells[i], x + 3, y, { width: share * W - 6, height: 10, ellipsis: true, lineBreak: false, align: right ? 'right' : 'left' })
        x += share * W
      })
      y += 15
      if (!head) doc.moveTo(40, y - 4).lineTo(40 + W, y - 4).lineWidth(0.5).strokeColor(line).stroke()
    }
    const head = () => draw(cols.map((c) => c[0].toUpperCase()), true, false)
    room(45); head()
    rows.forEach((r, i) => { if (room(15)) head(); draw(r, false, boldLast && i === rows.length - 1) })
    y += 4
  }

  // ---- title and where things stand today ----
  doc.font('Helvetica-Bold').fontSize(20).fillColor(accent).text(d.building.name, 40, y, { width: W })
  y = doc.y + 2
  doc.font('Helvetica').fontSize(9).fillColor(muted).text([d.building.location, d.building.address, d.building.landlord_display_name].filter(Boolean).join('  ·  '), 40, y, { width: W })
  y = doc.y + 2
  doc.text(`Property report: ${range}  ·  Prepared ${todayStr()}  ·  Amounts in ${cur}`, 40, y, { width: W })
  y = doc.y + 12

  const occupied = d.units.filter((u) => u.lease).length
  const stats: [string, string][] = [
    ['Units', String(d.units.length)], ['Occupied', `${occupied} (${pct(occupied, d.units.length)})`], ['Vacant', String(d.units.length - occupied)],
    ['Monthly rent', money(d.units.reduce((s, u) => s + (u.lease?.monthly_rent ?? 0), 0))], ['Owed now', money(d.units.reduce((s, u) => s + u.balance, 0))],
  ]
  stats.forEach(([k, v], i) => {
    const w = W / stats.length, x = 40 + i * w
    doc.roundedRect(x + 2, y, w - 4, 40, 5).lineWidth(0.8).strokeColor(line).stroke()
    doc.font('Helvetica').fontSize(7.5).fillColor(muted).text(k.toUpperCase(), x + 9, y + 8, { width: w - 16 })
    doc.font('Helvetica-Bold').fontSize(12).fillColor(ink).text(v, x + 9, y + 21, { width: w - 16, lineBreak: false })
  })
  y += 52

  // ---- wings: a plan of the plot, then totals per wing ----
  heading(d.sides.length ? 'Wings and occupation today' : 'Occupation today')
  if (d.sides.length) {
    const px = 40 + W / 2 - 130, py = y, S = 260, H = 170, T = 38
    doc.rect(px, py, S, H).lineWidth(1).dash(3, { space: 3 }).strokeColor('#94a3b8').stroke().undash()
    const box: Record<Side, [number, number, number, number]> = {
      N: [px + T + 6, py + 5, S - 2 * T - 12, T], S: [px + T + 6, py + H - T - 5, S - 2 * T - 12, T],
      W: [px + 5, py + 5, T, H - 10], E: [px + S - T - 5, py + 5, T, H - 10],
    }
    for (const g of d.groups) {
      const [x, by, w, h] = box[g.side!]
      const occ = g.units.filter((u) => u.lease).length
      const rate = g.units.length ? occ / g.units.length : 0
      const color = !g.units.length ? '#e2e8f0' : rate >= 0.8 ? '#bbf7d0' : rate >= 0.5 ? '#fde68a' : '#fecaca'
      doc.rect(x, by, w, h).fill(color)
      doc.font('Helvetica-Bold').fontSize(8).fillColor(ink)
      const mid = by + h / 2 - 10
      doc.text(g.side === 'E' || g.side === 'W' ? g.side : SIDE_NAME[g.side!], x, mid, { width: w, align: 'center' })
      doc.font('Helvetica').text(`${occ}/${g.units.length}`, x, mid + 11, { width: w, align: 'center' })
    }
    doc.font('Helvetica').fontSize(8).fillColor(muted).text('North is at the top\noccupied / units', px + T + 6, py + H / 2 - 9, { width: S - 2 * T - 12, align: 'center' })
    y += H + 6
    note('Green: 80% or more occupied. Amber: 50% to 79%. Red: under 50%. Grey: no units.')
  }
  const wingRow = (name: string, us: typeof d.units) => {
    const occ = us.filter((u) => u.lease).length
    return [name, String(us.length), String(occ), String(us.length - occ), pct(occ, us.length), money(us.reduce((s, u) => s + (u.lease?.monthly_rent ?? 0), 0)), money(us.reduce((s, u) => s + u.balance, 0))]
  }
  table([['Wing', 0.28], ['Units', 0.09, true], ['Occupied', 0.11, true], ['Vacant', 0.1, true], ['Rate', 0.1, true], ['Monthly rent', 0.17, true], ['Owed', 0.15, true]],
    [...d.groups.map((g) => wingRow(g.name, g.units)), ...(d.sides.length ? [wingRow('Total', d.units)] : [])], !!d.sides.length)

  // ---- month by month ----
  heading('Month by month')
  const total = (f: (m: (typeof d.monthly)[number]) => number) => d.monthly.reduce((s, m) => s + f(m), 0)
  table([['Month', 0.2], ['Occupied', 0.11, true], ['Rate', 0.08, true], ['In', 0.07, true], ['Out', 0.07, true], ['Billed', 0.16, true], ['Collected', 0.16, true], ['Still unpaid', 0.15, true]],
    [...d.monthly.map((m) => [periodLabel(m.month), `${m.occupied}/${m.total}`, pct(m.occupied, m.total), String(m.movedIn), String(m.movedOut), money(m.billed), money(m.collected), money(m.unpaid)]),
      ['Total', '', '', String(total((m) => m.movedIn)), String(total((m) => m.movedOut)), money(total((m) => m.billed)), money(total((m) => m.collected)), money(total((m) => m.unpaid))]], true)
  note('Occupied is counted at each month end (today for the current month). Collected is money received in that month, deposits excluded. Still unpaid is what remains on that month\'s bills.')

  // ---- every unit, wing by wing ----
  for (const g of d.groups) {
    if (!g.units.length) continue
    heading(`Units: ${g.name}`)
    table([['Unit', 0.07], ['Floor', 0.09], ['Type', 0.09], ['Tenant', 0.2], ['Phone', 0.14], ['Rent', 0.09, true], ['Mths let', 0.09, true], ['Billed', 0.08, true], ['Paid', 0.08, true], ['Owes', 0.07, true]],
      g.units.map((u) => [u.label, floorName(u.floor), u.type, u.lease?.name ?? 'Vacant', u.lease?.phone ?? '-', u.lease ? money(u.lease.monthly_rent) : '-', `${u.monthsOccupied}/${months.length}`, money(u.billed), money(u.collected), money(u.balance)]))
  }

  heading('Move-ins and move-outs in this period')
  if (!d.moves.length) note('None.')
  else table([['Date', 0.16], ['Event', 0.14], ['Unit', 0.1], ['Tenant', 0.35], ['Phone', 0.25]], d.moves.map((m) => [m.date, m.what, m.l.label, m.l.name, m.l.phone ?? '-']))

  // page numbers; the bottom margin is lifted so the footer doesn't start a new page
  const pages = doc.bufferedPageRange()
  for (let i = 0; i < pages.count; i++) {
    doc.switchToPage(i)
    doc.page.margins.bottom = 0
    doc.font('Helvetica').fontSize(8).fillColor(muted).text(`Contains tenant details. Keep it private.   ·   Page ${i + 1} of ${pages.count}`, 40, doc.page.height - 32, { width: W, align: 'center', lineBreak: false })
  }
  return doc
}
