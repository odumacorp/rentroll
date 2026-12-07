import PDFDocument from 'pdfkit'
import { billItems, periodLabel } from './domain.js'

const money = (n: number, cur: string) => `${cur} ${n.toLocaleString('en-KE', { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`

export function renderBillPdf(opts: { bill: any; building: any; unit: any; tenant: any; payments: any[] }): PDFKit.PDFDocument {
  const { bill, building, unit, tenant, payments } = opts
  const cur = building.currency
  const doc = new PDFDocument({ size: 'A4', margin: 48, info: { Title: `Bill ${unit.label} ${bill.period}` } })
  const W = doc.page.width - 96
  const ink = '#0f172a', muted = '#64748b', line = '#e2e8f0', accent = '#0f766e'

  // header
  doc.fillColor(accent).fontSize(22).font('Helvetica-Bold').text(building.landlord_display_name || building.name, 48, 48)
  doc.fillColor(muted).fontSize(9).font('Helvetica')
  if (building.address) doc.text(building.address)
  const contact = [building.landlord_phone, building.landlord_email].filter(Boolean).join('  ·  ')
  if (contact) doc.text(contact)
  doc.fillColor(ink).fontSize(26).font('Helvetica-Bold').text('BILL', 48, 48, { width: W, align: 'right' })
  doc.fillColor(muted).fontSize(9).font('Helvetica').text(`No. ${String(bill.id).padStart(5, '0')}`, 48, 78, { width: W, align: 'right' })

  // parties
  let y = 130
  doc.moveTo(48, y - 10).lineTo(48 + W, y - 10).strokeColor(line).stroke()
  const col = (x: number, title: string, lines: string[]) => {
    doc.fillColor(muted).fontSize(8).font('Helvetica-Bold').text(title.toUpperCase(), x, y)
    doc.fillColor(ink).fontSize(10).font('Helvetica')
    lines.filter(Boolean).forEach((l, i) => doc.text(l, x, y + 14 + i * 14, { width: W / 3 - 10 }))
  }
  col(48, 'Billed to', [tenant.name, tenant.phone, tenant.email])
  col(48 + W / 3, 'Unit', [`${unit.label} (${unit.type})`, (unit.floor === 0 ? "Ground floor" : `Floor ${unit.floor}`), periodLabel(bill.period)])
  col(48 + (2 * W) / 3, 'Dates', [`Issued: ${bill.issue_date}`, `Due: ${bill.due_date}`, `Status: ${bill.status.toUpperCase()}`])

  // items
  y = 215
  doc.rect(48, y, W, 22).fill('#f1f5f9')
  doc.fillColor(muted).fontSize(8).font('Helvetica-Bold')
  doc.text('DESCRIPTION', 56, y + 7); doc.text('DETAIL', 48 + W * 0.52, y + 7); doc.text('AMOUNT', 48, y + 7, { width: W - 8, align: 'right' })
  y += 30
  doc.font('Helvetica').fontSize(10)
  for (const it of billItems(bill.id)) {
    doc.fillColor(ink).text(it.description, 56, y, { width: W * 0.5 })
    const h = doc.heightOfString(it.description, { width: W * 0.5 })
    if (it.prev_reading != null) doc.fillColor(muted).fontSize(8.5).text(`Reading ${it.prev_reading} to ${it.curr_reading}`, 48 + W * 0.52, y + 1, { width: W * 0.25 }).fontSize(10)
    doc.fillColor(ink).text(money(it.amount, cur), 48, y, { width: W - 8, align: 'right' })
    y += Math.max(h, 14) + 8
    doc.moveTo(48, y - 4).lineTo(48 + W, y - 4).strokeColor(line).lineWidth(0.5).stroke()
  }

  // totals
  y += 6
  const row = (label: string, val: string, bold = false, color = ink) => {
    doc.fillColor(muted).font(bold ? 'Helvetica-Bold' : 'Helvetica').fontSize(bold ? 12 : 10).text(label, 48 + W * 0.5, y, { width: W * 0.25 })
    doc.fillColor(color).font(bold ? 'Helvetica-Bold' : 'Helvetica').text(val, 48, y, { width: W - 8, align: 'right' })
    y += bold ? 24 : 18
  }
  row('Total', money(bill.total, cur))
  row('Paid', money(bill.paid, cur))
  row('Balance due', money(bill.balance, cur), true, bill.balance > 0 ? '#b91c1c' : accent)

  if (payments.length) {
    y += 6
    doc.fillColor(muted).fontSize(8).font('Helvetica-Bold').text('PAYMENTS RECEIVED', 48, y); y += 14
    doc.font('Helvetica').fontSize(9)
    for (const p of payments) {
      doc.fillColor(ink).text(`${p.paid_at}  ·  ${p.method.toUpperCase()}${p.reference ? '  ' + String(p.reference).split('#')[0] : ''}`, 48, y)
      doc.text(money(p.amount, cur), 48, y, { width: W - 8, align: 'right' }); y += 14
    }
  }

  // payment instructions
  y = Math.max(y + 24, 600)
  doc.roundedRect(48, y, W, 96, 6).strokeColor(line).lineWidth(1).stroke()
  doc.fillColor(accent).fontSize(9).font('Helvetica-Bold').text('HOW TO PAY', 62, y + 12)
  doc.fillColor(ink).font('Helvetica').fontSize(10)
  const instr: string[] = []
  if (building.mpesa_enabled && building.mpesa_shortcode) instr.push(`M-Pesa Paybill/Till ${building.mpesa_shortcode}${building.mpesa_account_hint ? `, Account: ${unit.label}` : ''}`)
  if (building.payment_instructions) instr.push(building.payment_instructions)
  if (!instr.length) instr.push('Please contact your landlord for payment details.')
  doc.text(instr.join('\n'), 62, y + 28, { width: W - 28 })
  doc.fillColor(muted).fontSize(8).text('Thank you. Please quote your unit number when paying.', 48, 790 - 20, { width: W, align: 'center' })
  return doc
}
