// Turns a spreadsheet file (.xlsx), a CSV/TSV file or pasted cells into tenant import rows.

export type ImportField = 'name' | 'phone' | 'email' | 'national_id' | 'group' | 'unit' | 'rent' | 'deposit' | 'garbage' | 'paid' | 'start_date'
export const IMPORT_FIELDS: { key: ImportField; label: string; words: string[] }[] = [
  { key: 'name', label: 'Name', words: ['name', 'full name', 'fullname', 'tenant', 'tenant name', 'names'] },
  { key: 'phone', label: 'Phone', words: ['phone', 'phone number', 'mobile', 'tel', 'telephone', 'contact', 'cell', 'msisdn', 'phone no'] },
  { key: 'email', label: 'Email', words: ['email', 'e-mail', 'email address', 'mail'] },
  { key: 'national_id', label: 'National ID', words: ['national id', 'id', 'id number', 'id no', 'national id number', 'idno'] },
  { key: 'group', label: 'Group', words: ['group', 'category', 'tag'] },
  { key: 'unit', label: 'Unit', words: ['unit', 'house', 'house no', 'unit no', 'room', 'apartment', 'flat', 'shop', 'unit number', 'house number'] },
  { key: 'rent', label: 'Rent', words: ['rent', 'monthly rent', 'amount', 'rent amount', 'price'] },
  { key: 'deposit', label: 'Deposit', words: ['deposit', 'security deposit'] },
  { key: 'garbage', label: 'Garbage fee', words: ['garbage', 'trash', 'garbage fee', 'trash fee', 'garbage collection'] },
  { key: 'paid', label: 'Total paid', words: ['paid', 'total paid', 'amount paid', 'paid at move in', 'received'] },
  { key: 'start_date', label: 'Start date', words: ['start date', 'start', 'move in', 'move-in', 'move in date', 'lease start', 'date'] },
]

/** Split delimited text (comma, tab or semicolon, with "quoted, fields") into rows of cells. */
export function parseDelimited(text: string): string[][] {
  text = text.replace(/^﻿/, '')
  const first = text.split(/\r?\n/, 1)[0] ?? ''
  const count = (c: string) => first.split(c).length - 1
  const delim = count('\t') > 0 ? '\t' : count(';') > count(',') ? ';' : ','
  const rows: string[][] = []
  let row: string[] = [], cell = '', q = false
  for (let i = 0; i < text.length; i++) {
    const c = text[i]
    if (q) {
      if (c === '"') { if (text[i + 1] === '"') { cell += '"'; i++ } else q = false } else cell += c
    } else if (c === '"' && cell === '') q = true
    else if (c === delim) { row.push(cell); cell = '' }
    else if (c === '\n' || c === '\r') { if (c === '\r' && text[i + 1] === '\n') i++; row.push(cell); rows.push(row); row = []; cell = '' }
    else cell += c
  }
  if (cell !== '' || row.length) { row.push(cell); rows.push(row) }
  return rows.filter((r) => r.some((x) => x.trim() !== ''))
}

export async function readFileRows(file: File): Promise<string[][]> {
  if (/\.xlsx$/i.test(file.name)) {
    const { default: readXlsx } = await import('read-excel-file/universal-single-thread')
    const sheets: any = await readXlsx(file)
    const data: any[][] = (Array.isArray(sheets) ? sheets[0]?.data : sheets) ?? []
    return data.map((r) => r.map((c) => (c == null ? '' : c instanceof Date ? c.toISOString().slice(0, 10) : String(c)))).filter((r) => r.some((x) => x.trim() !== ''))
  }
  if (/\.xls$/i.test(file.name)) throw new Error('Old .xls files are not supported. In Excel choose Save As → .xlsx or CSV.')
  return parseDelimited(await file.text())
}

const norm = (s: string) => s.toLowerCase().replace(/[^a-z0-9 ]/g, ' ').replace(/\s+/g, ' ').trim()

/** Guess which column is which from the header row. Returns column index per field (or -1). */
export function guessMapping(header: string[]): Record<ImportField, number> {
  const m = {} as Record<ImportField, number>
  const used = new Set<number>()
  for (const f of IMPORT_FIELDS) {
    m[f.key] = -1
    const i = header.findIndex((h, idx) => !used.has(idx) && f.words.includes(norm(h)))
    if (i >= 0) { m[f.key] = i; used.add(i) }
  }
  return m
}
export const looksLikeHeader = (row: string[]) => Object.values(guessMapping(row)).some((i) => i >= 0)

const num = (s: string): number | null => { const n = Number(s.replace(/[^\d.]/g, '')); return s.trim() && Number.isFinite(n) ? n : null }
/** Accepts 2026-01-31, 31/01/2026 and 31-01-26. */
function isoDate(s: string): string {
  s = s.trim()
  const m = s.match(/^(\d{1,2})[/.-](\d{1,2})[/.-](\d{2}|\d{4})$/)
  if (!m) return s
  const y = m[3].length === 2 ? '20' + m[3] : m[3]
  return `${y}-${m[2].padStart(2, '0')}-${m[1].padStart(2, '0')}`
}
const fixPhone = (s: string) => (/^[17]\d{8}$/.test(s.replace(/\D/g, '')) ? '0' + s.replace(/\D/g, '') : s) // Excel drops the leading 0

export function buildRows(data: string[][], map: Record<ImportField, number>, hasHeader: boolean) {
  const cell = (r: string[], k: ImportField) => (map[k] >= 0 ? (r[map[k]] ?? '').trim() : '')
  return (hasHeader ? data.slice(1) : data).map((r) => ({
    name: cell(r, 'name'), phone: fixPhone(cell(r, 'phone')), email: cell(r, 'email'), national_id: cell(r, 'national_id'),
    group: cell(r, 'group'), unit: cell(r, 'unit'), rent: num(cell(r, 'rent')), deposit: num(cell(r, 'deposit')), garbage: num(cell(r, 'garbage')), paid: num(cell(r, 'paid')), start_date: isoDate(cell(r, 'start_date')),
  }))
}

export function templateCsv() {
  return 'Name,Phone,Email,National ID,Group,Unit,Rent,Deposit,Garbage fee,Total paid,Start date\nJane Wanjiku,0712345678,jane@example.com,,Staff,A1,15000,15000,300,30300,2026-01-01\n'
}
