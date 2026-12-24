import { useMemo, useState } from 'react'
import { useQuery } from '@tanstack/react-query'
import { api } from '../api'
import { fmtDate, money } from '../util'
import { downloadCsv, escapeHtml, printReport } from '../csv'
import { ErrorBox, Modal, Spinner } from './ui'

export interface Billing {
  state: 'paid' | 'due' | 'overdue' | 'suspended' | 'trial' | 'free' | 'pending' | 'closed'
  outstanding: number; due_date: string | null; invoice_number: string | null; invoice_kind: string | null
  last_paid_amount: number | null; last_paid_on: string | null; next_payment_date: string | null; next_payment_amount: number | null; period: string | null; credit: number
}
export interface PropRow {
  billing: Billing; org_units: number
  key: string; org_id: string; org_name: string; org_status: string; plan: string | null; county: string | null; org_created_at: string
  owner_name: string | null; owner_email: string | null; owner_phone: string | null
  source: 'workspace' | 'application'; name: string; location: string | null; address: string | null; currency: string | null
  floors: number | null; units: number; occupied: number | null; types: { type: string; count: number }[]
}
type Sort = 'newest' | 'name' | 'units' | 'occupancy' | 'owner'
const occ = (p: PropRow) => (p.occupied === null || !p.units ? null : p.occupied / p.units)
const pct = (p: PropRow) => (occ(p) === null ? '–' : `${Math.round(occ(p)! * 100)}%`)
const PAY: Record<Billing['state'], { label: string; color: string }> = {
  paid: { label: 'Paid', color: '#16a34a' }, due: { label: 'Due', color: '#d97706' }, overdue: { label: 'Overdue', color: '#dc2626' }, suspended: { label: 'Suspended', color: '#7c3aed' },
  trial: { label: 'On trial', color: '#0ea5e9' }, free: { label: 'Free plan', color: '#64748b' }, pending: { label: 'Not billed yet', color: '#94a3b8' }, closed: { label: 'Closed', color: '#94a3b8' },
}
const ORDER: Billing['state'][] = ['overdue', 'due', 'suspended', 'paid', 'trial', 'free', 'pending', 'closed']
const Pay = ({ b }: { b: Billing }) => <span className="tchip" style={{ ['--c' as any]: PAY[b.state].color }}>{PAY[b.state].label}</span>
const day = (s: string | null) => (s ? fmtDate(s.slice(0, 10)) : '–')
const within = (s: string | null, days: number) => !!s && s.slice(0, 10) <= new Date(Date.now() + days * 864e5).toISOString().slice(0, 10)
const NO_BILLING: Billing = { state: 'pending', outstanding: 0, due_date: null, invoice_number: null, invoice_kind: null, last_paid_amount: null, last_paid_on: null, next_payment_date: null, next_payment_amount: null, period: null, credit: 0 }
const waLink = (phone: string) => `https://wa.me/${phone.replace(/\D/g, '')}`

/** Every property across every landlord: filter, search, and open the owner. Counts only; tenant details stay private. */
export function AdminProperties({ statusLabel, onOpenAccount }: { statusLabel: Record<string, string>; onOpenAccount: (orgId: string) => void }) {
  const q = useQuery({ queryKey: ['a-properties'], queryFn: async () => {
    const r = await api<{ items: PropRow[] }>('/admin/properties')
    // an older server sends no payment details: show the list anyway
    return { items: r.items.map((p) => ({ ...p, org_units: p.org_units ?? p.units, billing: p.billing ?? NO_BILLING })) }
  } })
  const [text, setText] = useState(''), [status, setStatus] = useState(''), [source, setSource] = useState(''), [county, setCounty] = useState('')
  const [pay, setPay] = useState(''), [plan, setPlan] = useState(''), [vacancy, setVacancy] = useState(''), [type, setType] = useState(''), [sort, setSort] = useState<Sort>('newest')
  const [open, setOpen] = useState<PropRow | null>(null)
  const [report, setReport] = useState(false)
  const all = q.data?.items ?? []
  const counties = useMemo(() => [...new Set(all.map((p) => p.county).filter(Boolean) as string[])].sort(), [all])
  const plans = useMemo(() => [...new Set(all.map((p) => p.plan).filter(Boolean) as string[])].sort(), [all])
  const types = useMemo(() => [...new Set(all.flatMap((p) => p.types.map((t) => t.type)))].sort(), [all])
  const rows = useMemo(() => {
    const s = text.trim().toLowerCase()
    const r = all.filter((p) => {
      if (s && ![p.name, p.location, p.address, p.org_name, p.owner_name, p.owner_email, p.owner_phone, p.county].some((v) => v?.toLowerCase().includes(s))) return false
      if (status && p.org_status !== status) return false
      if (source && p.source !== source) return false
      if (county && p.county !== county) return false
      if (plan && p.plan !== plan) return false
      if (pay && p.billing.state !== pay) return false
      if (type && !p.types.some((t) => t.type === type)) return false
      if (vacancy === 'vacant' && !(p.occupied !== null && p.occupied < p.units)) return false
      if (vacancy === 'full' && !(p.occupied !== null && p.units > 0 && p.occupied === p.units)) return false
      if (vacancy === 'empty' && !(p.occupied === 0)) return false
      return true
    })
    const cmp: Record<Sort, (a: PropRow, b: PropRow) => number> = {
      newest: (a, b) => b.org_created_at.localeCompare(a.org_created_at), name: (a, b) => a.name.localeCompare(b.name),
      units: (a, b) => b.units - a.units, occupancy: (a, b) => (occ(a) ?? -1) - (occ(b) ?? -1), owner: (a, b) => (a.owner_name ?? '').localeCompare(b.owner_name ?? ''),
    }
    return [...r].sort(cmp[sort])
  }, [all, text, status, source, county, plan, pay, type, vacancy, sort])
  const filtered = !!(text || status || source || county || plan || pay || type || vacancy)
  const clear = () => { setText(''); setStatus(''); setSource(''); setCounty(''); setPlan(''); setPay(''); setType(''); setVacancy('') }
  const totalUnits = rows.reduce((n, p) => n + p.units, 0), live = rows.filter((p) => p.occupied !== null)
  const occupied = live.reduce((n, p) => n + (p.occupied ?? 0), 0), liveUnits = live.reduce((n, p) => n + p.units, 0)
  return (
    <>
      <div className="toolbar" style={{ flexWrap: 'wrap' }}>
        <input type="search" className="search" placeholder="Search property, location, owner, email or phone…" value={text} onChange={(e) => setText(e.target.value)} aria-label="Search properties" />
        <select value={status} onChange={(e) => setStatus(e.target.value)} aria-label="Account status"><option value="">Any account status</option>{Object.entries(statusLabel).map(([k, v]) => <option key={k} value={k}>{v}</option>)}</select>
        <select value={source} onChange={(e) => setSource(e.target.value)} aria-label="Source"><option value="">Live and applied for</option><option value="workspace">Live properties</option><option value="application">Applied for (not yet live)</option></select>
        <select value={pay} onChange={(e) => setPay(e.target.value)} aria-label="Payment status"><option value="">Any payment status</option>{ORDER.map((k) => <option key={k} value={k}>{PAY[k].label}</option>)}</select>
        {counties.length > 1 && <select value={county} onChange={(e) => setCounty(e.target.value)} aria-label="County"><option value="">Any county</option>{counties.map((x) => <option key={x}>{x}</option>)}</select>}
        {plans.length > 1 && <select value={plan} onChange={(e) => setPlan(e.target.value)} aria-label="Plan"><option value="">Any plan</option>{plans.map((x) => <option key={x}>{x}</option>)}</select>}
        {types.length > 1 && <select value={type} onChange={(e) => setType(e.target.value)} aria-label="Unit type"><option value="">Any unit type</option>{types.map((x) => <option key={x}>{x}</option>)}</select>}
        <select value={vacancy} onChange={(e) => setVacancy(e.target.value)} aria-label="Occupancy"><option value="">Any occupancy</option><option value="vacant">Has vacant units</option><option value="full">Fully occupied</option><option value="empty">No tenants yet</option></select>
        <select value={sort} onChange={(e) => setSort(e.target.value as Sort)} aria-label="Sort by"><option value="newest">Newest accounts first</option><option value="name">Property name</option><option value="owner">Owner name</option><option value="units">Most units</option><option value="occupancy">Lowest occupancy</option></select>
        {filtered && <button className="btn" onClick={clear}>Clear filters</button>}
        <button className="btn primary" onClick={() => setReport(true)} disabled={!rows.length}>Reports</button>
      </div>
      <ErrorBox error={q.error} />
      {q.isLoading ? <Spinner /> : (
        <>
          <p className="muted small" role="status" style={{ margin: '2px 2px 8px' }}>
            Showing {rows.length} of {all.length} propert{all.length === 1 ? 'y' : 'ies'}{filtered ? ' (filtered)' : ''} · {totalUnits} units{liveUnits ? ` · ${Math.round((occupied / liveUnits) * 100)}% of live units occupied` : ''}
          </p>
          <div className="card" style={{ overflowX: 'auto' }}>
            <table className="table"><thead><tr><th>Property</th><th>Owner</th><th>Account</th><th>Payment</th><th>Units</th><th>Occupied</th></tr></thead>
              <tbody>{rows.map((p) => (
                <tr key={p.key} className="clickable" onClick={() => setOpen(p)}>
                  <td><b>{p.name}</b><div className="muted small">{[p.location, p.address].filter(Boolean).join(' · ') || p.county || ''}</div></td>
                  <td>{p.owner_name ?? '–'}<div className="muted small">{p.org_name}</div></td>
                  <td>{statusLabel[p.org_status] ?? p.org_status}<div className="muted small">{p.plan ?? 'No plan yet'}{p.source === 'application' ? ' · applied for' : ''}</div></td>
                  <td><Pay b={p.billing} />{p.billing.outstanding > 0 ? <div className="small" style={{ color: '#b91c1c' }}><b>{money(p.billing.outstanding)}</b> owed{p.billing.due_date ? ` · due ${day(p.billing.due_date)}` : ''}</div> : p.billing.next_payment_date && ['paid', 'trial'].includes(p.billing.state) ? <div className="muted small">{p.billing.state === 'trial' ? 'Trial ends' : 'Next'} {day(p.billing.next_payment_date)}{p.billing.next_payment_amount ? ` · ${money(p.billing.next_payment_amount)}` : ''}</div> : null}</td>
                  <td>{p.units}<div className="muted small">{p.types.slice(0, 3).map((t) => `${t.count} ${t.type}`).join(', ')}{p.types.length > 3 ? '…' : ''}</div></td>
                  <td>{p.occupied === null ? <span className="muted">Not live</span> : <>{p.occupied} / {p.units}<div className="muted small">{pct(p)}</div></>}</td>
                </tr>))}</tbody></table>
            {!rows.length && <p className="muted">{all.length ? 'No properties match these filters.' : 'No properties yet.'}</p>}
          </div>
        </>
      )}
      {report && <ReportModal rows={rows} statusLabel={statusLabel} filtered={filtered} onClose={() => setReport(false)} />}
      {open && (
        <Modal title={open.name} wide onClose={() => setOpen(null)} footer={<button className="btn primary" onClick={() => { const id = open.org_id; setOpen(null); onOpenAccount(id) }}>Open the owner's account</button>}>
          <div className="tstats">
            <div><span>Units</span><b>{open.units}</b></div>
            <div><span>Occupied</span><b>{open.occupied === null ? 'Not live yet' : `${open.occupied} (${pct(open)})`}</b></div>
            <div><span>Floors</span><b>{open.floors ?? '–'}</b></div>
            <div><span>Currency</span><b>{open.currency ?? 'KES'}</b></div>
          </div>
          <h4>Property</h4>
          <dl className="kv">
            <dt>Name</dt><dd>{open.name}</dd>
            <dt>Location</dt><dd>{open.location ?? '–'}</dd>
            <dt>Address</dt><dd>{open.address ?? '–'}</dd>
            <dt>Status</dt><dd>{open.source === 'workspace' ? 'Live in the owner\'s workspace' : 'Listed on the application; not live until approved'}</dd>
          </dl>
          {!!open.types.length && <><h4>Unit mix</h4><div className="chips">{open.types.map((t) => <span key={t.type} className="tchip">{t.count} × {t.type}</span>)}</div></>}
          <h4>Owner</h4>
          <dl className="kv">
            <dt>Name</dt><dd>{open.owner_name ?? '–'}</dd>
            <dt>Business</dt><dd>{open.org_name}</dd>
            <dt>Email</dt><dd>{open.owner_email ? <a href={`mailto:${open.owner_email}`}>{open.owner_email}</a> : '–'}</dd>
            <dt>Phone</dt><dd>{open.owner_phone ? <><a href={`tel:${open.owner_phone}`}>{open.owner_phone}</a> · <a href={waLink(open.owner_phone)} target="_blank" rel="noreferrer">WhatsApp</a></> : '–'}</dd>
            <dt>County</dt><dd>{open.county ?? '–'}</dd>
          </dl>
          <h4>Account</h4>
          <dl className="kv">
            <dt>Status</dt><dd>{statusLabel[open.org_status] ?? open.org_status}</dd>
            <dt>Plan</dt><dd>{open.plan ?? 'None yet'}</dd>
            <dt>Signed up</dt><dd>{fmtDate(open.org_created_at)}</dd>
          </dl>
          <h4>Payment to RentRoll</h4>
          <dl className="kv">
            <dt>Standing</dt><dd><Pay b={open.billing} /></dd>
            <dt>Plan</dt><dd>{open.plan ?? 'None yet'}{open.billing.period ? ` · billed ${open.billing.period}` : ''} · {open.org_units} unit{open.org_units === 1 ? '' : 's'} on the account</dd>
            {open.billing.outstanding > 0 && <><dt>Owes</dt><dd><b style={{ color: '#b91c1c' }}>{money(open.billing.outstanding)}</b>{open.billing.invoice_number ? ` on ${open.billing.invoice_number}` : ''}{open.billing.due_date ? `, due ${day(open.billing.due_date)}` : ''}</dd></>}
            <dt>Next payment</dt><dd>{open.billing.next_payment_date || open.billing.next_payment_amount != null ? `${day(open.billing.next_payment_date)}${open.billing.next_payment_amount != null ? ` · ${money(open.billing.next_payment_amount)}` : ''}` : 'Nothing scheduled'}</dd>
            <dt>Last payment</dt><dd>{open.billing.last_paid_amount != null ? `${money(open.billing.last_paid_amount)} on ${day(open.billing.last_paid_on)}` : 'None confirmed yet'}</dd>
            {open.billing.credit > 0 && <><dt>Credit</dt><dd>{money(open.billing.credit)}</dd></>}
          </dl>
          <p className="muted small">Tenant names, phone numbers and amounts are not shown here. Open the account to see billing, logs and support options.</p>
        </Modal>
      )}
    </>
  )
}

/** One row per landlord account, taken from the filtered properties. */
function accountsOf(rows: PropRow[]) {
  const m = new Map<string, { row: PropRow; properties: number; units: number }>()
  for (const r of rows) { const a = m.get(r.org_id) ?? { row: r, properties: 0, units: 0 }; a.properties++; a.units += r.units; m.set(r.org_id, a) }
  return [...m.values()]
}

function ReportModal({ rows, statusLabel, filtered, onClose }: { rows: PropRow[]; statusLabel: Record<string, string>; filtered: boolean; onClose: () => void }) {
  const accounts = accountsOf(rows)
  const by = ORDER.map((k) => { const a = accounts.filter((x) => x.row.billing.state === k); return { k, n: a.length, owed: a.reduce((t, x) => t + x.row.billing.outstanding, 0), units: a.reduce((t, x) => t + x.units, 0) } }).filter((x) => x.n)
  const owed = accounts.reduce((t, x) => t + x.row.billing.outstanding, 0)
  const expected30 = accounts.reduce((t, x) => { const b = x.row.billing; return t + (b.outstanding > 0 ? b.outstanding : within(b.next_payment_date, 30) && ['paid', 'trial'].includes(b.state) ? b.next_payment_amount ?? 0 : 0) }, 0)
  const scope = filtered ? 'the filtered list' : 'all properties'
  const propertyCsv = () => downloadCsv('properties', [
    ['Property', 'Location', 'Address', 'Units', 'Occupied', 'Occupancy %', 'Owner', 'Business', 'Owner email', 'Owner phone', 'County', 'Account status', 'Payment status', 'Plan', 'Billing period', 'Amount owed (KES)', 'Due date', 'Invoice', 'Next payment date', 'Next payment amount (KES)', 'Last payment date', 'Last payment (KES)', 'Signed up'],
    ...rows.map((p) => [p.name, p.location, p.address, p.units, p.occupied ?? 'not live', occ(p) === null ? '' : Math.round(occ(p)! * 100), p.owner_name, p.org_name, p.owner_email, p.owner_phone, p.county, statusLabel[p.org_status] ?? p.org_status, PAY[p.billing.state].label, p.plan, p.billing.period, p.billing.outstanding, p.billing.due_date, p.billing.invoice_number, p.billing.next_payment_date?.slice(0, 10), p.billing.next_payment_amount, p.billing.last_paid_on?.slice(0, 10), p.billing.last_paid_amount, p.org_created_at.slice(0, 10)]),
  ])
  const accountCsv = () => downloadCsv('landlord-accounts', [
    ['Business', 'Owner', 'Email', 'Phone', 'County', 'Account status', 'Payment status', 'Plan', 'Billing period', 'Properties', 'Units', 'Amount owed (KES)', 'Due date', 'Invoice', 'Next payment date', 'Next payment amount (KES)', 'Last payment date', 'Last payment (KES)', 'Credit (KES)'],
    ...accounts.map(({ row: r, properties, units }) => [r.org_name, r.owner_name, r.owner_email, r.owner_phone, r.county, statusLabel[r.org_status] ?? r.org_status, PAY[r.billing.state].label, r.plan, r.billing.period, properties, units, r.billing.outstanding, r.billing.due_date, r.billing.invoice_number, r.billing.next_payment_date?.slice(0, 10), r.billing.next_payment_amount, r.billing.last_paid_on?.slice(0, 10), r.billing.last_paid_amount, r.billing.credit]),
  ])
  const print = () => {
    const table = (head: string[], body: unknown[][]) => `<table><tr>${head.map((h) => `<th>${escapeHtml(h)}</th>`).join('')}</tr>${body.map((r) => `<tr>${r.map((c) => `<td>${escapeHtml(c)}</td>`).join('')}</tr>`).join('')}</table>`
    const html = `<h1>RentRoll: landlord payments and properties</h1><div class="m">Generated ${escapeHtml(new Date().toLocaleString('en-KE', { timeZone: 'Africa/Nairobi' }))} (Nairobi time) · ${escapeHtml(scope)} · ${accounts.length} account${accounts.length === 1 ? '' : 's'}, ${rows.length} propert${rows.length === 1 ? 'y' : 'ies'}</div>
      <h2>Summary</h2>${table(['Payment status', 'Accounts', 'Units', 'Owed (KES)'], by.map((x) => [PAY[x.k].label, x.n, x.units, x.owed.toLocaleString('en-KE')]))}
      <p><b>Total owed:</b> KES ${owed.toLocaleString('en-KE')} · <b>Expected in the next 30 days:</b> KES ${expected30.toLocaleString('en-KE')}</p>
      <h2>Accounts</h2>${table(['Business', 'Owner', 'Account', 'Payment', 'Plan', 'Owed (KES)', 'Due', 'Next payment', 'Last payment'], accounts.map(({ row: r }) => [r.org_name, r.owner_name ?? '', statusLabel[r.org_status] ?? r.org_status, PAY[r.billing.state].label, r.plan ?? '', r.billing.outstanding.toLocaleString('en-KE'), day(r.billing.due_date), `${day(r.billing.next_payment_date)}${r.billing.next_payment_amount != null ? ' · ' + r.billing.next_payment_amount.toLocaleString('en-KE') : ''}`, r.billing.last_paid_amount != null ? `${r.billing.last_paid_amount.toLocaleString('en-KE')} on ${day(r.billing.last_paid_on)}` : '']))}
      <h2>Properties</h2>${table(['Property', 'Location', 'Owner', 'Units', 'Occupied', 'Payment'], rows.map((p) => [p.name, p.location ?? '', p.owner_name ?? '', p.units, p.occupied === null ? 'not live' : `${p.occupied} (${pct(p)})`, PAY[p.billing.state].label]))}
      <p class="m">Counts and amounts only. No tenant names or phone numbers are included.</p>`
    if (!printReport('RentRoll landlord payments', html)) alert('Allow pop-ups for this page to print the report.')
  }
  return (
    <Modal title="Reports" wide onClose={onClose} footer={<button className="btn" onClick={onClose}>Close</button>}>
      <p className="muted small">Covers {scope}: {accounts.length} landlord account{accounts.length === 1 ? '' : 's'}, {rows.length} propert{rows.length === 1 ? 'y' : 'ies'}.{filtered ? ' Clear the filters to report on everything.' : ''}</p>
      <div className="tstats">
        <div><span>Total owed</span><b style={{ color: owed ? '#b91c1c' : undefined }}>{money(owed)}</b></div>
        <div><span>Expected in 30 days</span><b>{money(expected30)}</b></div>
        <div><span>Accounts</span><b>{accounts.length}</b></div>
      </div>
      <h4>By payment status</h4>
      <div style={{ overflowX: 'auto' }}><table className="table"><thead><tr><th>Status</th><th>Accounts</th><th>Units</th><th>Owed</th></tr></thead>
        <tbody>{by.map((x) => <tr key={x.k}><td><span className="tchip" style={{ ['--c' as any]: PAY[x.k].color }}>{PAY[x.k].label}</span></td><td>{x.n}</td><td>{x.units}</td><td>{x.owed ? money(x.owed) : '–'}</td></tr>)}</tbody></table></div>
      <h4>Download or print</h4>
      <div className="row" style={{ flexWrap: 'wrap' }}>
        <button className="btn" onClick={propertyCsv}>Properties (CSV)</button>
        <button className="btn" onClick={accountCsv}>Landlord accounts (CSV)</button>
        <button className="btn primary" onClick={print}>Print or save as PDF</button>
      </div>
      <p className="muted small">Counts and amounts only. No tenant names or phone numbers are included. CSV files open in Excel or Google Sheets.</p>
    </Modal>
  )
}
