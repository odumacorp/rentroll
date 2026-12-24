// CSV and print helpers. Every cell is quoted, and cells that a spreadsheet could run as a formula (= + - @, tab, carriage return) are neutralised.
const safe = (v: unknown) => {
  const t = String(v ?? '')
  return /^[=+\-@\t\r]/.test(t) && !/^-?\d+(\.\d+)?$/.test(t) ? `'${t}` : t
}
export const toCsv = (lines: unknown[][]) => lines.map((l) => l.map((v) => `"${safe(v).replace(/"/g, '""')}"`).join(',')).join('\r\n')
export function downloadCsv(name: string, lines: unknown[][]) {
  const a = document.createElement('a')
  a.href = URL.createObjectURL(new Blob(['﻿' + toCsv(lines)], { type: 'text/csv;charset=utf-8' }))
  a.download = `${name}-${new Date().toISOString().slice(0, 10)}.csv`; a.click()
  setTimeout(() => URL.revokeObjectURL(a.href), 1000)
}
export const escapeHtml = (s: unknown) => String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]!))
/** Opens a clean page in a new tab and offers the browser's print dialog (which can save as PDF). */
export function printReport(title: string, bodyHtml: string) {
  const w = window.open('', '_blank')
  if (!w) return false
  w.document.write(`<!doctype html><meta charset="utf-8"><title>${escapeHtml(title)}</title><style>body{font:14px system-ui,sans-serif;margin:32px;color:#0f172a}h1{font-size:22px;margin:0 0 4px}h2{font-size:16px;margin:24px 0 6px}table{border-collapse:collapse;width:100%;margin:6px 0}th,td{border-bottom:1px solid #cbd5e1;padding:6px 8px;text-align:left;font-size:12px}th{background:#f1f5f9}.r{text-align:right}.m{color:#64748b;font-size:12px}@media print{button{display:none}}</style>${bodyHtml}<p><button onclick="print()">Print or save as PDF</button></p>`)
  w.document.close(); w.focus(); setTimeout(() => w.print(), 300)
  return true
}
