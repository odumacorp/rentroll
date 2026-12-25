import PDFDocument from 'pdfkit'
import { db } from './db.js'
import { decorateBill, periodLabel, round2, todayStr } from './domain.js'

const ink = '#0f172a', muted = '#64748b', line = '#e2e8f0', accent = '#0f766e', red = '#b91c1c'

/**
 * A statement for one or more tenants: who they are, where they have lived, and a running ledger of every
 * charge and payment, either for their whole history (no dates) or for a date range (with the balance brought forward).
 * Only tenants of this landlord are included.
 */
export function renderTenantReportPdf(landlordId: number, tenantIds: number[], from?: string, to?: string): PDFKit.PDFDocument {
  const landlord = db.prepare('SELECT * FROM landlords WHERE id = ?').get(landlordId) as any
  const cur = 'KES'
  const money = (n: number) => Math.round(n).toLocaleString('en-KE')
  const doc = new PDFDocument({ size: 'A4', margin: 40, bufferPages: true, info: { Title: 'Tenant statement' } })
  const W = doc.page.width - 80, bottom = doc.page.height - 56
  let y = 40
  const room = (h: number) => { if (y + h > bottom) { doc.addPage(); y = 40; return true } return false }
  const heading = (t: string) => { room(60); y += 8; doc.font('Helvetica-Bold').fontSize(11).fillColor(accent).text(t, 40, y); y += 18 }
  const table = (cols: [string, number, boolean?][], rows: { cells: string[]; bold?: boolean; color?: string }[]) => {
    const draw = (cells: string[], head: boolean, bold: boolean, color?: string) => {
      let x = 40
      if (head) doc.rect(40, y - 3, W, 15).fill('#f1f5f9')
      doc.font(head || bold ? 'Helvetica-Bold' : 'Helvetica').fontSize(head ? 7.5 : 8.5).fillColor(head ? muted : color ?? ink)
      cols.forEach(([, share, right], i) => { doc.text(cells[i] ?? '', x + 3, y, { width: share * W - 6, height: 10, ellipsis: true, lineBreak: false, align: right ? 'right' : 'left' }); x += share * W })
      y += 15
      if (!head) doc.moveTo(40, y - 4).lineTo(40 + W, y - 4).lineWidth(0.5).strokeColor(line).stroke()
    }
    const head = () => draw(cols.map((c) => c[0].toUpperCase()), true, false)
    room(45); head()
    rows.forEach((r) => { if (room(15)) head(); draw(r.cells, false, !!r.bold, r.color) })
    y += 4
  }

  const range = from || to ? `${from ?? 'the start'} to ${to ?? todayStr()}` : 'Whole history'
  let first = true
  for (const id of tenantIds) {
    const t = db.prepare('SELECT * FROM tenants WHERE id = ? AND landlord_id = ?').get(id, landlordId) as any
    if (!t) continue
    if (!first) { doc.addPage(); y = 40 }
    first = false

    const leases = db.prepare(`SELECT l.*, u.label, u.type, b.name AS building FROM leases l JOIN units u ON u.id = l.unit_id JOIN buildings b ON b.id = u.building_id WHERE l.tenant_id = ? ORDER BY l.start_date`).all(t.id) as any[]
    const leaseIds = leases.map((l) => l.id)
    const inList = leaseIds.length ? leaseIds.join(',') : '0'
    const bills = (db.prepare(`SELECT b.*, COALESCE((SELECT SUM(p.amount) FROM payments p WHERE p.bill_id = b.id), 0) AS paid, u.label AS unit_label FROM bills b JOIN units u ON u.id = b.unit_id WHERE b.lease_id IN (${inList}) ORDER BY b.issue_date, b.id`).all() as any[]).map((r) => ({ ...decorateBill(r), unit_label: r.unit_label }))
    // payments made on their leases (or unallocated ones on their unit while they lived there); rent deposits are listed apart from the running balance
    const payments = db.prepare(`SELECT p.*, u.label AS unit_label FROM payments p JOIN units u ON u.id = p.unit_id
      WHERE p.lease_id IN (${inList}) OR (p.lease_id IS NULL AND EXISTS (SELECT 1 FROM leases l WHERE l.tenant_id = ? AND l.unit_id = p.unit_id AND l.start_date <= substr(p.paid_at,1,10) AND (l.moved_out_on IS NULL OR l.moved_out_on >= substr(p.paid_at,1,10))))
      ORDER BY p.paid_at, p.id`).all(t.id) as any[]
    const rentPays = payments.filter((p) => p.method !== 'deposit')
    const depositPaid = round2(payments.filter((p) => p.method === 'deposit').reduce((s, p) => s + p.amount, 0))

    const inRange = (date: string) => (!from || date.slice(0, 10) >= from) && (!to || date.slice(0, 10) <= to)
    const before = (date: string) => !!from && date.slice(0, 10) < from
    const brought = round2(bills.filter((b) => before(b.issue_date)).reduce((s, b) => s + b.total, 0) - rentPays.filter((p) => before(p.paid_at)).reduce((s, p) => s + p.amount, 0))
    const entries = [
      ...bills.filter((b) => inRange(b.issue_date)).map((b) => ({ date: b.issue_date.slice(0, 10), what: `${periodLabel(b.period)} bill · unit ${b.unit_label}`, charge: b.total, paid: 0 })),
      ...rentPays.filter((p) => inRange(p.paid_at)).map((p) => ({ date: p.paid_at.slice(0, 10), what: `Payment · ${p.method}${p.reference ? ` ${p.reference}` : ''} · unit ${p.unit_label}`, charge: 0, paid: p.amount })),
    ].sort((a, b) => a.date.localeCompare(b.date) || a.charge - b.charge)
    const charged = round2(entries.reduce((s, e) => s + e.charge, 0)), received = round2(entries.reduce((s, e) => s + e.paid, 0))
    const closing = round2(brought + charged - received)
    const overdueNow = round2(bills.filter((b) => b.status === 'overdue').reduce((s, b) => s + b.balance, 0))

    // ---- title ----
    doc.font('Helvetica-Bold').fontSize(18).fillColor(accent).text(t.name, 40, y, { width: W }); y = doc.y + 2
    doc.font('Helvetica').fontSize(9).fillColor(muted).text([t.phone, t.email].filter(Boolean).join('  ·  ') || 'No contact details', 40, y, { width: W }); y = doc.y + 2
    doc.text(`Tenant statement  ·  ${range}  ·  Prepared ${todayStr()}  ·  Amounts in ${cur}${landlord?.name ? `  ·  ${landlord.name}` : ''}`, 40, y, { width: W }); y = doc.y + 12

    const stats: [string, string, string?][] = [
      ['Brought forward', money(brought)], ['Charged', money(charged)], ['Paid', money(received)],
      ['Balance', money(closing), closing > 0 ? red : undefined], ['Deposit paid', money(depositPaid)],
    ]
    stats.forEach(([k, v, c], i) => {
      const w = W / stats.length, x = 40 + i * w
      doc.roundedRect(x + 2, y, w - 4, 40, 5).lineWidth(0.8).strokeColor(line).stroke()
      doc.font('Helvetica').fontSize(7.5).fillColor(muted).text(k.toUpperCase(), x + 9, y + 8, { width: w - 16 })
      doc.font('Helvetica-Bold').fontSize(12).fillColor(c ?? ink).text(v, x + 9, y + 21, { width: w - 16, lineBreak: false })
    })
    y += 52
    if (overdueNow > 0) { doc.font('Helvetica').fontSize(8.5).fillColor(red).text(`${cur} ${money(overdueNow)} of the balance is past its due date today.`, 40, y, { width: W }); y = doc.y + 4 }

    // ---- homes ----
    heading('Where they have lived')
    if (!leases.length) { doc.font('Helvetica').fontSize(8.5).fillColor(muted).text('No lease on record.', 40, y); y += 16 }
    else table([['Property', 0.24], ['Unit', 0.09], ['Type', 0.11], ['From', 0.14], ['To', 0.14], ['Rent', 0.14, true], ['Deposit', 0.14, true]],
      leases.map((l) => ({ cells: [l.building, l.label, l.type, l.start_date, l.active ? (l.end_date ? `ends ${l.end_date}` : 'current') : (l.moved_out_on ?? '-'), money(l.monthly_rent), money(l.deposit)] })))

    // ---- ledger ----
    heading('Charges and payments')
    let run = brought
    const rows: { cells: string[]; bold?: boolean; color?: string }[] = []
    if (from) rows.push({ cells: [from, 'Balance brought forward', '', '', money(brought)], bold: true })
    for (const e of entries) { run = round2(run + e.charge - e.paid); rows.push({ cells: [e.date, e.what, e.charge ? money(e.charge) : '', e.paid ? money(e.paid) : '', money(run)] }) }
    if (!entries.length) rows.push({ cells: ['', from || to ? 'Nothing in this period' : 'No bills or payments yet', '', '', money(closing)] })
    rows.push({ cells: ['', 'Balance', money(charged), money(received), money(closing)], bold: true, color: closing > 0 ? red : ink })
    table([['Date', 0.13], ['Details', 0.47], ['Charged', 0.13, true], ['Paid', 0.13, true], ['Balance', 0.14, true]], rows)
  }
  if (first) { doc.font('Helvetica').fontSize(10).fillColor(muted).text('No matching tenants.', 40, y) }

  const pages = doc.bufferedPageRange()
  for (let i = 0; i < pages.count; i++) {
    doc.switchToPage(i)
    doc.page.margins.bottom = 0
    doc.font('Helvetica').fontSize(8).fillColor(muted).text(`Contains tenant details. Keep it private.   ·   Page ${i + 1} of ${pages.count}`, 40, doc.page.height - 32, { width: W, align: 'center', lineBreak: false })
  }
  return doc
}
