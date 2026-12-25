import { useMemo, useRef, useState, type ReactElement } from 'react'
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import { api } from '../api'
import type { TenantGroup, TenantRow } from '../types'
import { fmtDate, money, parseNum, todayStr } from '../util'
import { ImportTenantsModal } from './ImportTenants'
import { NotifyModal } from './Notify'
import { TenantFields } from './UnitForms'
import { downloadCsv } from '../csv'
import { QuickAddTenant } from './QuickAddTenant'
import { TenantReportModal } from './TenantReport'
import { ErrorBox, Field, Modal, Spinner, useToast } from './ui'

const COLORS = ['#0ea5e9', '#16a34a', '#eab308', '#f97316', '#dc2626', '#8b5cf6', '#ec4899', '#64748b']
type SortKey = 'name' | 'unit' | 'property' | 'group' | 'rent' | 'balance' | 'end'
type GroupBy = '' | 'group' | 'property' | 'status' | 'type'

const statusOf = (t: TenantRow) => (!t.unit_id ? 'Unassigned' : t.overdue_amount > 0 ? 'In arrears' : t.balance > 0 ? 'Billed, not due' : 'Paid up')
const addDaysStr = (n: number) => { const d = new Date(); d.setDate(d.getDate() + n); return todayStr(d) }

function GroupChip({ name, color }: { name: string | null; color: string | null }) {
  if (!name) return null
  return <span className="tchip" style={{ ['--c' as any]: color ?? '#64748b' }}>{name}</span>
}

function GroupsModal({ groups, onClose }: { groups: TenantGroup[]; onClose: () => void }) {
  const qc = useQueryClient(), toast = useToast()
  const [name, setName] = useState('')
  const [color, setColor] = useState(COLORS[0])
  const inv = () => qc.invalidateQueries()
  const add = useMutation({ mutationFn: () => api('/tenant-groups', { body: { name, color } }), onSuccess: () => { setName(''); inv() } })
  const upd = useMutation({ mutationFn: (g: TenantGroup) => api(`/tenant-groups/${g.id}`, { method: 'PUT', body: { name: g.name, color: g.color } }), onSuccess: inv, onError: (e: Error) => toast(e.message, 'err') })
  const del = useMutation({ mutationFn: (id: number) => api(`/tenant-groups/${id}`, { method: 'DELETE' }), onSuccess: () => { inv(); toast('Group removed. Its tenants are now ungrouped.') } })
  const Swatches = ({ value, onPick }: { value: string; onPick: (c: string) => void }) => (
    <span className="swatch-row">{COLORS.map((c) => <button key={c} type="button" aria-label={c} className={c === value ? 'on' : ''} style={{ background: c }} onClick={() => onPick(c)} />)}</span>
  )
  return (
    <Modal title="Tenant groups" onClose={onClose}>
      <p className="muted small">Groups are labels you create (for example “Shops”, “Watch list”, “Student block”). A tenant belongs to one group; use them to filter, group the list and message people together.</p>
      {groups.map((g) => (
        <div className="group-edit" key={g.id}>
          <Swatches value={g.color} onPick={(c) => upd.mutate({ ...g, color: c })} />
          <input defaultValue={g.name} aria-label="Group name" onBlur={(e) => e.target.value.trim() && e.target.value !== g.name && upd.mutate({ ...g, name: e.target.value.trim() })} />
          <span className="muted small">{g.count ?? 0}</span>
          <button className="link danger" onClick={() => confirm(`Delete group “${g.name}”? Tenants stay, they just lose this label.`) && del.mutate(g.id)}>Delete</button>
        </div>
      ))}
      <h4>New group</h4>
      <div className="group-edit">
        <Swatches value={color} onPick={setColor} />
        <input value={name} placeholder="Group name" onChange={(e) => setName(e.target.value)} onKeyDown={(e) => e.key === 'Enter' && name.trim() && add.mutate()} />
        <button className="btn sm primary" disabled={!name.trim() || add.isPending} onClick={() => add.mutate()}>Add</button>
      </div>
      <ErrorBox error={add.error} />
    </Modal>
  )
}

function BulkEditModal({ rows, groups, onClose, onDone }: { rows: TenantRow[]; groups: TenantGroup[]; onClose: () => void; onDone: () => void }) {
  const qc = useQueryClient(), toast = useToast()
  const [group, setGroup] = useState<'keep' | 'none' | string>('keep')
  const [endOn, setEndOn] = useState(false)
  const [end, setEnd] = useState(addDaysStr(365))
  const [rentMode, setRentMode] = useState<'keep' | 'set' | 'percent'>('keep')
  const [rentVal, setRentVal] = useState('')
  const occupied = rows.filter((r) => r.unit_id)
  const rv = parseNum(rentVal)
  const changed = group !== 'keep' || endOn || (rentMode !== 'keep' && rv !== null)
  const save = useMutation({
    mutationFn: () => api<{ tenants: number; leases: number }>('/tenants/bulk', { method: 'PUT', body: {
      ids: rows.map((r) => r.id),
      ...(group !== 'keep' ? { set_group: true, group_id: group === 'none' ? null : Number(group) } : {}),
      ...(endOn ? { lease_end: end } : {}),
      ...(rentMode !== 'keep' && rv !== null ? { rent: { mode: rentMode, value: rv } } : {}),
    } }),
    onSuccess: (r) => { qc.invalidateQueries(); toast(`Updated ${r.tenants} tenant${r.tenants === 1 ? '' : 's'}${r.leases ? `, ${r.leases} lease${r.leases === 1 ? '' : 's'}` : ''}`); onDone(); onClose() },
  })
  const sample = occupied.find((r) => r.monthly_rent)
  const preview = sample && rentMode !== 'keep' && rv !== null ? (rentMode === 'set' ? rv : Math.round(sample.monthly_rent! * (1 + rv / 100) * 100) / 100) : null
  return (
    <Modal title={`Edit ${rows.length} tenant${rows.length === 1 ? '' : 's'}`} onClose={onClose} footer={<button className="btn primary" disabled={!changed || save.isPending} onClick={() => save.mutate()}>{save.isPending ? 'Saving…' : 'Apply changes'}</button>}>
      <Field label="Group">
        <select value={group} onChange={(e) => setGroup(e.target.value)}>
          <option value="keep">Leave unchanged</option><option value="none">Remove from any group</option>
          {groups.map((g) => <option key={g.id} value={g.id}>{g.name}</option>)}
        </select>
      </Field>
      <h4>Leases {occupied.length < rows.length && <span className="muted">({occupied.length} of {rows.length} are in a unit)</span>}</h4>
      <label className="check"><input type="checkbox" checked={endOn} onChange={(e) => setEndOn(e.target.checked)} /> Set lease end date</label>
      {endOn && <Field label="New lease end"><input type="date" value={end} onChange={(e) => setEnd(e.target.value)} /></Field>}
      <div className="grid2">
        <Field label="Monthly rent">
          <select value={rentMode} onChange={(e) => setRentMode(e.target.value as any)}><option value="keep">Leave unchanged</option><option value="set">Set to an amount</option><option value="percent">Change by a percentage</option></select>
        </Field>
        {rentMode !== 'keep' && <Field label={rentMode === 'set' ? 'New rent (KES)' : 'Change (%)'} hint={preview !== null ? `e.g. ${sample!.unit_label}: ${money(sample!.monthly_rent)} → ${money(preview)}` : rentMode === 'percent' ? 'Use a negative number to reduce' : undefined}><input inputMode="decimal" value={rentVal} onChange={(e) => setRentVal(e.target.value)} /></Field>}
      </div>
      {rentMode !== 'keep' && <p className="muted small">New rent applies to bills issued from now on. Bills already issued keep their amounts.</p>}
      <ErrorBox error={save.error} />
    </Modal>
  )
}

interface Tenancy { id: number; active: number; unit_label: string; building_name: string; start_date: string; moved_out_on: string | null; monthly_rent: number; deposit: number; deposit_refunded: number; deposit_deductions: number; move_out_note: string | null }

function TenantModal({ t, groups, onClose }: { t: Partial<TenantRow>; groups: TenantGroup[]; onClose: () => void }) {
  const qc = useQueryClient(), toast = useToast()
  const [f, setF] = useState({ name: t.name ?? '', phone: t.phone ?? '', email: t.email ?? '', national_id: t.national_id ?? '' })
  const [gid, setGid] = useState<string>(t.group_id ? String(t.group_id) : '')
  const [statement, setStatement] = useState(false)
  const [lease, setLease] = useState({ rent: String(t.monthly_rent ?? ''), deposit: String(t.deposit ?? ''), start: t.start_date ?? '', end: t.end_date ?? '' })
  const leaseChanged = !!t.lease_id && (lease.rent !== String(t.monthly_rent ?? '') || lease.deposit !== String(t.deposit ?? '') || lease.start !== (t.start_date ?? '') || lease.end !== (t.end_date ?? ''))
  const leaseBad = leaseChanged && (!(Number(lease.rent) >= 0) || lease.rent === '' || !(Number(lease.deposit) >= 0) || lease.deposit === '' || !lease.start || (!!lease.end && lease.end < lease.start))
  const save = useMutation({
    mutationFn: async () => {
      await api(t.id ? `/tenants/${t.id}` : '/tenants', { method: t.id ? 'PUT' : 'POST', body: { ...f, email: f.email || null, group_id: gid ? Number(gid) : null } })
      if (leaseChanged) await api(`/leases/${t.lease_id}`, { method: 'PUT', body: { start_date: lease.start, end_date: lease.end || null, monthly_rent: Number(lease.rent), deposit: Number(lease.deposit) } })
    },
    onSuccess: () => { qc.invalidateQueries(); toast('Saved'); onClose() },
  })
  const history = useQuery({ queryKey: ['tenant-history', t.id], queryFn: () => api<Tenancy[]>(`/tenants/${t.id}/history`), enabled: !!t.id })
  const activity = useQuery({ queryKey: ['tenant-activity', t.id], queryFn: () => api<{ bills: { id: number; period: string; due_date: string; total: number; paid: number; unit_label: string }[]; payments: { id: number; paid_at: string; amount: number; method: string; reference: string | null; unit_label: string }[] }>(`/tenants/${t.id}/activity`), enabled: !!t.id })
  const status = t.id ? statusOf(t as TenantRow) : null
  return (
    <Modal title={t.id ? t.name ?? 'Tenant' : 'Add tenant'} wide onClose={onClose} footer={<>
      {t.id && <button className="btn" onClick={() => setStatement(true)}>Statement</button>}
      <button className="btn primary" disabled={!f.name.trim() || leaseBad || save.isPending} onClick={() => save.mutate()}>{save.isPending ? 'Saving…' : 'Save changes'}</button>
    </>}>
      {t.id && (
        <div className="tstats">
          <div><span>Status</span><b>{status}</b></div>
          <div><span>Unit</span><b>{t.unit_label ? `${t.unit_label}${t.building_name ? ' · ' + t.building_name : ''}` : 'Unassigned'}</b></div>
          <div><span>Balance</span><b>{t.unit_id ? money(t.balance ?? 0) : '–'}</b></div>
          <div><span>Overdue</span><b style={{ color: (t.overdue_amount ?? 0) > 0 ? '#b91c1c' : undefined }}>{t.unit_id ? money(t.overdue_amount ?? 0) : '–'}{(t.days_overdue ?? 0) > 0 ? ` · ${t.days_overdue}d` : ''}</b></div>
        </div>
      )}
      <h4>Contact</h4>
      <TenantFields v={f} set={(p) => setF({ ...f, ...p })} />
      <Field label="Group"><select value={gid} onChange={(e) => setGid(e.target.value)}><option value="">No group</option>{groups.map((g) => <option key={g.id} value={g.id}>{g.name}</option>)}</select></Field>
      {t.id && !!t.lease_id && (
        <>
          <h4>Current tenancy</h4>
          <div className="grid2">
            <Field label="Monthly rent (KSh)"><input inputMode="decimal" value={lease.rent} onChange={(e) => setLease({ ...lease, rent: e.target.value })} /></Field>
            <Field label="Deposit (KSh)"><input inputMode="decimal" value={lease.deposit} onChange={(e) => setLease({ ...lease, deposit: e.target.value })} /></Field>
            <Field label="Moved in / lease start"><input type="date" value={lease.start} onChange={(e) => setLease({ ...lease, start: e.target.value })} /></Field>
            <Field label="Lease ends (optional)"><input type="date" value={lease.end} onChange={(e) => setLease({ ...lease, end: e.target.value })} /></Field>
          </div>
          {leaseBad && <p className="muted small" style={{ color: '#b91c1c' }}>Check the rent, deposit and dates: amounts can't be negative and the end can't be before the start.</p>}
          {leaseChanged && !leaseBad && <p className="muted small">Rent changes apply to bills you generate from now on. Bills already issued keep their amounts.</p>}
        </>
      )}
      {t.id && (
        <>
          <h4>Recent payments</h4>
          {activity.isLoading ? <Spinner /> : !activity.data?.payments.length ? <p className="muted small">No payments recorded yet.</p> : (
            <div style={{ overflowX: 'auto' }}><table className="table"><thead><tr><th>Date</th><th>Amount</th><th>Method</th><th>Reference</th></tr></thead>
              <tbody>{activity.data.payments.map((p) => <tr key={p.id}><td>{fmtDate(p.paid_at)}</td><td>{money(p.amount)}</td><td>{p.method}</td><td>{p.reference ?? ''}</td></tr>)}</tbody></table></div>
          )}
          <h4>Recent bills</h4>
          {activity.isLoading ? <Spinner /> : !activity.data?.bills.length ? <p className="muted small">No bills yet.</p> : (
            <div style={{ overflowX: 'auto' }}><table className="table"><thead><tr><th>Period</th><th>Unit</th><th>Billed</th><th>Paid</th><th>Due</th></tr></thead>
              <tbody>{activity.data.bills.map((b) => <tr key={b.id}><td>{b.period}</td><td>{b.unit_label}</td><td>{money(b.total)}</td><td>{money(b.paid)}</td><td>{fmtDate(b.due_date)}</td></tr>)}</tbody></table></div>
          )}
        </>
      )}
      {!!history.data?.length && (
        <>
          <h4>Tenancy history</h4>
          <ul className="plain">
            {history.data.map((l) => (
              <li key={l.id}>
                <b>{l.unit_label}</b> · {l.building_name}
                <div className="muted small">{fmtDate(l.start_date)} → {l.active ? 'current' : fmtDate(l.moved_out_on)} · rent {money(l.monthly_rent)} · deposit {money(l.deposit)}{l.active ? '' : ` · refunded ${money(l.deposit_refunded)}, deducted ${money(l.deposit_deductions)}`}</div>
              </li>
            ))}
          </ul>
        </>
      )}
      <ErrorBox error={save.error ?? history.error ?? activity.error} />
      {statement && t.id && <TenantReportModal tenants={[{ id: t.id, name: t.name ?? 'Tenant' }]} onClose={() => setStatement(false)} />}
    </Modal>
  )
}

type HistoryRow = Tenancy & { tenant_id: number; name: string; phone: string | null; email: string | null; national_id: string | null }

const saveCsv = (name: string, lines: unknown[][]) => downloadCsv(name, lines)

function TenancyHistory() {
  const [search, setSearch] = useState('')
  const [status, setStatus] = useState<'' | 'past' | 'current'>('')
  const [property, setProperty] = useState('')
  const [from, setFrom] = useState('')
  const [to, setTo] = useState('')
  const [order, setOrder] = useState<'recent' | 'oldest' | 'name' | 'unit'>('recent')
  const [size, setSize] = useState(50)
  const [page, setPage] = useState(0)
  const q = useQuery({ queryKey: ['tenancies'], queryFn: () => api<HistoryRow[]>('/tenancies') })
  const s = search.trim().toLowerCase()
  const properties = [...new Set((q.data ?? []).map((r) => r.building_name))].sort()
  const text = (a: string, b: string) => a.localeCompare(b, undefined, { numeric: true, sensitivity: 'base' })
  const rows = (q.data ?? []).filter((r) => {
    if (s && ![r.name, r.phone, r.email, r.national_id, r.unit_label, r.building_name].some((v) => v?.toLowerCase().includes(s))) return false
    if (status && (status === 'current') !== !!r.active) return false
    if (property && r.building_name !== property) return false
    // lived there at some point inside the chosen dates
    if (from && !r.active && (r.moved_out_on ?? '') < from) return false
    if (to && r.start_date > to) return false
    return true
  })
  if (order === 'oldest') rows.sort((a, b) => text(a.start_date, b.start_date))
  if (order === 'name') rows.sort((a, b) => text(a.name, b.name))
  if (order === 'unit') rows.sort((a, b) => text(a.building_name, b.building_name) || text(a.unit_label, b.unit_label))
  const pages = Math.max(1, Math.ceil(rows.length / size))
  const at = Math.min(page, pages - 1)
  const shown = rows.slice(at * size, (at + 1) * size)
  const filtered = !!(search || status || property || from || to)
  const set = <V,>(fn: (v: V) => void) => (v: V) => { fn(v); setPage(0) } // a new filter starts at the first page
  const clear = () => { setSearch(''); setStatus(''); setProperty(''); setFrom(''); setTo(''); setPage(0) }
  const exportAll = () => saveCsv('tenant-history', [
    ['Name', 'Phone', 'Email', 'National ID', 'Property', 'Unit', 'Moved in', 'Moved out', 'Monthly rent', 'Deposit', 'Refunded', 'Deducted', 'Note'],
    ...rows.map((r) => [r.name, r.phone, r.email, r.national_id, r.building_name, r.unit_label, r.start_date, r.moved_out_on, r.monthly_rent, r.deposit, r.deposit_refunded, r.deposit_deductions, r.move_out_note]),
  ])
  return (
    <>
      <div className="toolbar">
        <input type="search" className="search" placeholder="Search name, phone, ID, unit…" value={search} onChange={(e) => set(setSearch)(e.target.value)} aria-label="Search tenant history" />
        <select value={status} onChange={(e) => set(setStatus)(e.target.value as typeof status)} aria-label="Filter by status"><option value="">Past and current</option><option value="past">Moved out</option><option value="current">Still living there</option></select>
        <select value={property} onChange={(e) => set(setProperty)(e.target.value)} aria-label="Filter by property"><option value="">All properties</option>{properties.map((p) => <option key={p} value={p}>{p}</option>)}</select>
        <label className="date-filter">From <input type="date" value={from} max={to || undefined} onChange={(e) => set(setFrom)(e.target.value)} /></label>
        <label className="date-filter">To <input type="date" value={to} min={from || undefined} onChange={(e) => set(setTo)(e.target.value)} /></label>
        <select value={order} onChange={(e) => set(setOrder)(e.target.value as typeof order)} aria-label="Sort by"><option value="recent">Past tenants first</option><option value="oldest">Oldest move-in first</option><option value="name">Name A–Z</option><option value="unit">Property and unit</option></select>
        {filtered && <button className="btn sm ghost" onClick={clear}>Clear filters</button>}
        <button className="btn sm" disabled={!rows.length} onClick={exportAll}>Export {rows.length || ''}</button>
      </div>
      <ErrorBox error={q.error} />
      {q.isLoading ? <Spinner /> : !rows.length ? <div className="card"><p className="muted">No tenancies found.</p></div> : (
        <div className="card table-card">
          <table className="table">
            <thead><tr><th>Name</th><th>Phone</th><th>National ID</th><th>Unit</th><th>Property</th><th>Moved in</th><th>Moved out</th><th className="num">Rent</th><th className="num">Deposit refunded</th></tr></thead>
            <tbody>
              {shown.map((r) => (
                <tr key={r.id}>
                  <td><b>{r.name}</b>{r.move_out_note && <div className="muted small">{r.move_out_note}</div>}</td>
                  <td>{r.phone ?? '—'}</td>
                  <td>{r.national_id ?? '—'}</td>
                  <td>{r.unit_label}</td>
                  <td>{r.building_name}</td>
                  <td>{fmtDate(r.start_date)}</td>
                  <td>{r.active ? <span className="muted">Still living there</span> : fmtDate(r.moved_out_on)}</td>
                  <td className="num">{money(r.monthly_rent)}</td>
                  <td className="num">{r.active ? '—' : money(r.deposit_refunded)}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
      {rows.length > 0 && (
        <div className="pager">
          <span className="muted small">{at * size + 1}–{at * size + shown.length} of {rows.length}{filtered ? ` (filtered from ${q.data?.length})` : ''}</span>
          <select value={size} onChange={(e) => set(setSize)(Number(e.target.value))} aria-label="Rows per page">{[25, 50, 100, 250].map((n) => <option key={n} value={n}>{n} per page</option>)}</select>
          <button className="btn sm" disabled={at === 0} onClick={() => setPage(at - 1)}>Previous</button>
          <span className="small">Page {at + 1} of {pages}</span>
          <button className="btn sm" disabled={at >= pages - 1} onClick={() => setPage(at + 1)}>Next</button>
        </div>
      )}
    </>
  )
}

interface Entry { id: number; name: string | null; unit_label: string; building_name: string; period: string | null; paid_at: string; method: string; reference: string | null; amount: number; issue_date: string; due_date: string; total: number; paid: number }
interface Column { title: string; value: (r: Entry) => string | number; num?: boolean }

const WHO: Column[] = [{ title: 'Tenant', value: (r) => r.name ?? '—' }, { title: 'Unit', value: (r) => r.unit_label }, { title: 'Property', value: (r) => r.building_name }]
const RECORDS = {
  payments: {
    date: (r: Entry) => r.paid_at,
    columns: [
      { title: 'Paid on', value: (r) => r.paid_at }, ...WHO,
      { title: 'Method', value: (r) => r.method }, { title: 'Reference', value: (r) => r.reference?.split('#')[0] ?? '' }, { title: 'For month', value: (r) => r.period ?? 'credit' },
      { title: 'Amount', value: (r) => r.amount, num: true },
    ] as Column[],
  },
  bills: {
    date: (r: Entry) => `${r.period}-01`,
    columns: [
      { title: 'Month', value: (r) => r.period ?? '' }, ...WHO,
      { title: 'Issued', value: (r) => r.issue_date }, { title: 'Due', value: (r) => r.due_date },
      { title: 'Billed', value: (r) => r.total, num: true }, { title: 'Paid', value: (r) => r.paid, num: true }, { title: 'Balance', value: (r) => Math.round((r.total - r.paid) * 100) / 100, num: true },
    ] as Column[],
  },
}

function RecordHistory({ kind }: { kind: keyof typeof RECORDS }) {
  const { columns, date } = RECORDS[kind]
  const [search, setSearch] = useState('')
  const [property, setProperty] = useState('')
  const [from, setFrom] = useState('')
  const [to, setTo] = useState('')
  const [page, setPage] = useState(0)
  const q = useQuery({ queryKey: ['history', kind], queryFn: () => api<Entry[]>(`/history/${kind}`) })
  const s = search.trim().toLowerCase()
  const properties = [...new Set((q.data ?? []).map((r) => r.building_name))].sort()
  // bills are dated by month, so any day in a month includes that month's bill
  const lower = kind === 'bills' && from ? `${from.slice(0, 7)}-01` : from
  const rows = (q.data ?? []).filter((r) => (!s || columns.some((c) => String(c.value(r)).toLowerCase().includes(s))) && (!property || r.building_name === property) && (!lower || date(r) >= lower) && (!to || date(r) <= to))
  const size = 50
  const pages = Math.max(1, Math.ceil(rows.length / size))
  const at = Math.min(page, pages - 1)
  const set = (fn: (v: string) => void) => (v: string) => { fn(v); setPage(0) }
  const totals = columns.map((c) => (c.num ? rows.reduce((n, r) => n + Number(c.value(r)), 0) : null))
  return (
    <>
      <div className="toolbar">
        <input type="search" className="search" placeholder={`Search ${kind}…`} value={search} onChange={(e) => set(setSearch)(e.target.value)} aria-label={`Search ${kind}`} />
        <select value={property} onChange={(e) => set(setProperty)(e.target.value)} aria-label="Filter by property"><option value="">All properties</option>{properties.map((p) => <option key={p} value={p}>{p}</option>)}</select>
        <label className="date-filter">From <input type="date" value={from} onChange={(e) => set(setFrom)(e.target.value)} /></label>
        <label className="date-filter">To <input type="date" value={to} onChange={(e) => set(setTo)(e.target.value)} /></label>
        <button className="btn sm" disabled={!rows.length} onClick={() => saveCsv(`${kind}-history`, [columns.map((c) => c.title), ...rows.map((r) => columns.map((c) => c.value(r)))])}>Export {rows.length || ''}</button>
      </div>
      <ErrorBox error={q.error} />
      {q.isLoading ? <Spinner /> : !rows.length ? <div className="card"><p className="muted">No {kind} found.</p></div> : (
        <div className="card table-card">
          <table className="table">
            <thead><tr>{columns.map((c) => <th key={c.title} className={c.num ? 'num' : ''}>{c.title}</th>)}</tr></thead>
            <tbody>
              {rows.slice(at * size, (at + 1) * size).map((r) => <tr key={r.id}>{columns.map((c) => <td key={c.title} className={c.num ? 'num' : ''}>{c.num ? money(Number(c.value(r))) : c.value(r)}</td>)}</tr>)}
              <tr>{columns.map((c, i) => <td key={c.title} className={c.num ? 'num' : ''}><b>{totals[i] !== null ? money(totals[i]!) : i === 0 ? 'Total' : ''}</b></td>)}</tr>
            </tbody>
          </table>
        </div>
      )}
      {pages > 1 && (
        <div className="pager">
          <span className="muted small">{rows.length} records; totals cover all of them</span>
          <button className="btn sm" disabled={at === 0} onClick={() => setPage(at - 1)}>Previous</button>
          <span className="small">Page {at + 1} of {pages}</span>
          <button className="btn sm" disabled={at >= pages - 1} onClick={() => setPage(at + 1)}>Next</button>
        </div>
      )}
    </>
  )
}

function History() {
  const [kind, setKind] = useState<'tenancies' | 'payments' | 'bills'>('tenancies')
  return (
    <>
      <div className="seg" role="group" aria-label="Records" style={{ marginBottom: 12 }}>
        {(['tenancies', 'payments', 'bills'] as const).map((k) => <button key={k} type="button" className={kind === k ? 'on' : ''} onClick={() => setKind(k)}>{k[0].toUpperCase() + k.slice(1)}</button>)}
      </div>
      {kind === 'tenancies' ? <TenancyHistory /> : <RecordHistory key={kind} kind={kind} />}
    </>
  )
}

function exportCsv(rows: TenantRow[]) {
  const head = ['Name', 'Phone', 'Email', 'National ID', 'Property', 'Unit', 'Group', 'Monthly rent', 'Balance', 'Days overdue', 'Lease start', 'Lease end']
  downloadCsv('tenants', [head, ...rows.map((r) => [r.name, r.phone, r.email, r.national_id, r.building_name, r.unit_label, r.group_name, r.monthly_rent, r.balance, r.days_overdue, r.start_date, r.end_date])])
}

export function TenantsPage({ onOpenUnit }: { onOpenUnit: (id: number) => void }) {
  const [view, setView] = useState<'list' | 'history'>('list')
  const qc = useQueryClient(), toast = useToast()
  const [scope, setScope] = useState<'building' | 'all'>('building')
  const [search, setSearch] = useState('')
  const [groupFilter, setGroupFilter] = useState('')
  const [statusFilter, setStatusFilter] = useState('')
  const [propertyFilter, setPropertyFilter] = useState('')
  const [typeFilter, setTypeFilter] = useState('')
  const [groupBy, setGroupBy] = useState<GroupBy>('')
  const [sort, setSort] = useState<{ key: SortKey; dir: 1 | -1 }>({ key: 'unit', dir: 1 })
  const [sel, setSel] = useState<Set<number>>(new Set())
  const last = useRef<number | null>(null)
  const [modal, setModal] = useState<null | 'groups' | 'edit' | 'message' | 'import' | 'report' | { tenant: Partial<TenantRow> }>(null)

  const q = useQuery({ queryKey: ['tenants', scope], queryFn: () => api<TenantRow[]>(`/tenants?scope=${scope}`) })
  const gq = useQuery({ queryKey: ['tenant-groups'], queryFn: () => api<TenantGroup[]>('/tenant-groups') })
  const groups = gq.data ?? []

  const rows = useMemo(() => {
    const s = search.trim().toLowerCase()
    const soon = addDaysStr(60)
    let r = (q.data ?? []).filter((t) => {
      if (s && ![t.name, t.phone, t.email, t.national_id, t.unit_label, t.building_name, t.group_name].some((v) => v?.toLowerCase().includes(s))) return false
      if (groupFilter === 'none' ? t.group_id : groupFilter && String(t.group_id) !== groupFilter) return false
      if (statusFilter === 'arrears' && !(t.overdue_amount > 0)) return false
      if (statusFilter === 'paid' && !(t.unit_id && t.balance === 0)) return false
      if (statusFilter === 'unassigned' && t.unit_id) return false
      if (statusFilter === 'ending' && !(t.unit_id && t.end_date && t.end_date >= todayStr() && t.end_date <= soon)) return false
      if (statusFilter === 'expired' && !(t.unit_id && t.end_date && t.end_date < todayStr())) return false
      if (statusFilter === 'nophone' && (t.phone || '').trim()) return false
      if (propertyFilter && t.building_name !== propertyFilter) return false
      if (typeFilter && t.unit_type !== typeFilter) return false
      return true
    })
    const cmpText = (a?: string | null, b?: string | null) => (a ?? '').localeCompare(b ?? '', undefined, { numeric: true, sensitivity: 'base' })
    const val = (t: TenantRow): number | string | null => ({ name: t.name, unit: t.unit_label, property: t.building_name, group: t.group_name, rent: t.monthly_rent, balance: t.unit_id ? t.balance : null, end: t.end_date }[sort.key])
    r = [...r].sort((a, b) => {
      const x = val(a), y = val(b)
      if (x == null && y == null) return cmpText(a.name, b.name)
      if (x == null) return 1
      if (y == null) return -1 // empty values always sort last
      return (typeof x === 'number' && typeof y === 'number' ? x - y : cmpText(String(x), String(y))) * sort.dir
    })
    return r
  }, [q.data, search, groupFilter, statusFilter, propertyFilter, typeFilter, sort])
  const properties = useMemo(() => [...new Set((q.data ?? []).map((t) => t.building_name).filter(Boolean) as string[])].sort(), [q.data])
  const types = useMemo(() => [...new Set((q.data ?? []).map((t) => t.unit_type).filter(Boolean) as string[])].sort(), [q.data])
  const filtered = !!(search || groupFilter || statusFilter || propertyFilter || typeFilter)
  const clearFilters = () => { setSearch(''); setGroupFilter(''); setStatusFilter(''); setPropertyFilter(''); setTypeFilter('') }

  const sections = useMemo(() => {
    if (!groupBy) return [{ key: '', label: '', color: null as string | null, rows }]
    const keyOf = (t: TenantRow): [string, string | null] =>
      groupBy === 'group' ? [t.group_name ?? 'No group', t.group_color] : groupBy === 'property' ? [t.building_name ?? 'Unassigned', null] : groupBy === 'type' ? [t.unit_type ?? 'Unassigned', null] : [statusOf(t), null]
    const m = new Map<string, { label: string; color: string | null; rows: TenantRow[] }>()
    rows.forEach((t) => { const [k, c] = keyOf(t); if (!m.has(k)) m.set(k, { label: k, color: c, rows: [] }); m.get(k)!.rows.push(t) })
    return [...m.entries()].sort((a, b) => a[0].localeCompare(b[0])).map(([key, v]) => ({ key, ...v }))
  }, [rows, groupBy])

  const visible = useMemo(() => sections.flatMap((s) => s.rows), [sections])
  const selectedRows = visible.filter((t) => sel.has(t.id))
  const allOn = visible.length > 0 && visible.every((t) => sel.has(t.id))
  const someOn = visible.some((t) => sel.has(t.id))

  const toggle = (id: number, shift: boolean) => {
    const idx = visible.findIndex((t) => t.id === id)
    const next = new Set(sel)
    if (shift && last.current !== null) {
      const [a, b] = [Math.min(last.current, idx), Math.max(last.current, idx)]
      const on = !sel.has(id)
      visible.slice(a, b + 1).forEach((t) => (on ? next.add(t.id) : next.delete(t.id)))
    } else if (next.has(id)) next.delete(id); else next.add(id)
    last.current = idx
    setSel(next)
  }
  const setMany = (ids: number[], on: boolean) => { const n = new Set(sel); ids.forEach((i) => (on ? n.add(i) : n.delete(i))); setSel(n) }
  const sortBy = (key: SortKey) => setSort((s) => (s.key === key ? { key, dir: (s.dir * -1) as 1 | -1 } : { key, dir: 1 }))
  const Th = ({ k, children, num }: { k: SortKey; children: string; num?: boolean }) => (
    <th className={num ? 'num' : ''} aria-sort={sort.key === k ? (sort.dir === 1 ? 'ascending' : 'descending') : 'none'}>
      <button className="th-btn" onClick={() => sortBy(k)}>{children}<i>{sort.key === k ? (sort.dir === 1 ? '▲' : '▼') : ''}</i></button>
    </th>
  )

  const assign = useMutation({
    mutationFn: (v: string) => api('/tenants/bulk', { method: 'PUT', body: { ids: [...sel], set_group: true, group_id: v === 'none' ? null : Number(v) } }),
    onSuccess: () => { qc.invalidateQueries(); toast('Group updated') }, onError: (e: Error) => toast(e.message, 'err'),
  })
  const owed = visible.reduce((s, t) => s + (t.unit_id ? t.balance : 0), 0)
  const cols = 6 + (scope === 'all' ? 1 : 0)

  const Row = (t: TenantRow) => (
    <tr key={t.id} className={'clickable' + (sel.has(t.id) ? ' picked' : '')} onClick={() => setModal({ tenant: t })}>
      <td className="chk" onClick={(e) => e.stopPropagation()}><input type="checkbox" checked={sel.has(t.id)} aria-label={`Select ${t.name}`} onChange={() => {}} onClick={(e) => toggle(t.id, e.shiftKey)} /></td>
      <td><b>{t.name}</b>{t.group_name && <div><GroupChip name={t.group_name} color={t.group_color} /></div>}</td>
      <td>{t.unit_id ? <button className="link strong" onClick={(e) => { e.stopPropagation(); onOpenUnit(t.unit_id!) }}>{t.unit_label}</button> : <span className="muted">Unassigned</span>}</td>
      {scope === 'all' && <td>{t.building_name ?? '—'}</td>}
      <td className="opt">{t.phone ?? '—'}</td>
      <td className="num">{t.monthly_rent ? money(t.monthly_rent) : '—'}</td>
      <td className={'num' + (t.balance > 0 ? ' neg' : '')}>{t.unit_id ? money(t.balance) : '—'}{t.days_overdue > 0 && <small className="muted"> · {t.days_overdue}d</small>}</td>
      <td>{fmtDate(t.end_date)}</td>
    </tr>
  )

  const tabs = (
    <div className="seg wide" role="group" aria-label="Tenant view">
      <button type="button" className={view === 'list' ? 'on' : ''} onClick={() => setView('list')}>Tenants</button>
      <button type="button" className={view === 'history' ? 'on' : ''} onClick={() => setView('history')}>History</button>
    </div>
  )
  if (view === 'history') {
    return (
      <div className="page">
        <div className="page-head"><div><h1>History</h1><p className="muted">Tenancies, payments and bills across all your properties</p></div></div>
        {tabs}
        <History />
      </div>
    )
  }

  return (
    <div className="page">
      <div className="page-head">
        <div><h1>Tenants</h1><p className="muted">{visible.length} tenant{visible.length === 1 ? '' : 's'}{scope === 'all' ? ' across all properties' : ''} · {money(owed)} outstanding</p></div>
        <div className="row"><button className="btn" onClick={() => setModal('import')}>Import</button><button className="btn" onClick={() => setModal('groups')}>Groups</button><button className="btn primary" onClick={() => setModal({ tenant: {} })}>Add tenant</button></div>
      </div>

      {tabs}

      <div className="toolbar">
        <input type="search" className="search" placeholder="Search name, phone, unit…" value={search} onChange={(e) => setSearch(e.target.value)} aria-label="Search tenants" />
        <select value={groupFilter} onChange={(e) => setGroupFilter(e.target.value)} aria-label="Filter by group"><option value="">All groups</option><option value="none">No group</option>{groups.map((g) => <option key={g.id} value={g.id}>{g.name}</option>)}</select>
        <select value={statusFilter} onChange={(e) => setStatusFilter(e.target.value)} aria-label="Filter by status">
          <option value="">Any status</option><option value="arrears">In arrears</option><option value="paid">Paid up</option><option value="ending">Lease ending in 60 days</option><option value="expired">Lease past its end date</option><option value="nophone">No phone number</option><option value="unassigned">Unassigned</option>
        </select>
        {properties.length > 1 && <select value={propertyFilter} onChange={(e) => setPropertyFilter(e.target.value)} aria-label="Filter by property"><option value="">All properties</option>{properties.map((p) => <option key={p} value={p}>{p}</option>)}</select>}
        {types.length > 1 && <select value={typeFilter} onChange={(e) => setTypeFilter(e.target.value)} aria-label="Filter by unit type"><option value="">Any unit type</option>{types.map((x) => <option key={x} value={x}>{x.replace(/_/g, ' ')}</option>)}</select>}
        {filtered && <button className="btn" onClick={clearFilters}>Clear filters</button>}
        <select value={groupBy} onChange={(e) => setGroupBy(e.target.value as GroupBy)} aria-label="Group list by">
          <option value="">No grouping</option><option value="group">Group by: group</option><option value="status">Group by: status</option><option value="type">Group by: unit type</option><option value="property">Group by: property</option>
        </select>
        <div className="seg small"><button className={scope === 'building' ? 'on' : ''} onClick={() => setScope('building')}>This property</button><button className={scope === 'all' ? 'on' : ''} onClick={() => setScope('all')}>All properties</button></div>
      </div>
      <p className="muted small" role="status" style={{ margin: '4px 2px 8px' }}>{q.data ? `Showing ${visible.length} of ${q.data.length} tenant${q.data.length === 1 ? '' : 's'}${filtered ? ' (filtered)' : ''}` : ''}</p>

      {sel.size > 0 && (
        <div className="selbar" role="region" aria-label="Selected tenants">
          <b>{sel.size} selected</b>
          <select value="" onChange={(e) => e.target.value && assign.mutate(e.target.value)} aria-label="Move to group">
            <option value="">Move to group…</option>{groups.map((g) => <option key={g.id} value={g.id}>{g.name}</option>)}<option value="none">Remove from group</option>
          </select>
          <button className="btn sm" onClick={() => setModal('edit')}>Edit leases…</button>
          <button className="btn sm" onClick={() => setModal('message')}>Message</button>
          <button className="btn sm" onClick={() => setModal('report')}>Statement</button>
          <button className="btn sm" onClick={() => exportCsv(selectedRows)}>Export</button>
          <button className="btn sm ghost" onClick={() => setSel(new Set())}>Clear</button>
        </div>
      )}

      {q.isLoading ? <Spinner /> : visible.length === 0 ? <div className="card"><p className="muted">No tenants match these filters.</p></div> : (
        <div className="card table-card">
          <table className="table tenants">
            <thead><tr>
              <th className="chk"><input type="checkbox" aria-label="Select all" checked={allOn} ref={(el) => { if (el) el.indeterminate = !allOn && someOn }} onChange={() => setMany(visible.map((t) => t.id), !allOn)} /></th>
              <Th k="name">Name</Th><Th k="unit">Unit</Th>{scope === 'all' && <Th k="property">Property</Th>}<th className="opt">Phone</th><Th k="rent" num>Rent</Th><Th k="balance" num>Balance</Th><Th k="end">Lease ends</Th>
            </tr></thead>
            <tbody>
              {sections.map((s) => (
                <SectionRows key={s.key} section={s} cols={cols} show={!!groupBy} sel={sel} setMany={setMany} row={Row} />
              ))}
            </tbody>
          </table>
        </div>
      )}
      <p className="muted small center">Tip: hold Shift to select a range. Click a column heading to sort.</p>

      {modal === 'report' && <TenantReportModal tenants={selectedRows.map((t) => ({ id: t.id, name: t.name }))} onClose={() => setModal(null)} />}
      {modal === 'import' && <ImportTenantsModal onClose={() => setModal(null)} />}
      {modal === 'groups' && <GroupsModal groups={groups} onClose={() => setModal(null)} />}
      {modal === 'edit' && <BulkEditModal rows={selectedRows} groups={groups} onClose={() => setModal(null)} onDone={() => setSel(new Set())} />}
      {modal === 'message' && <NotifyModal source={{ kind: 'tenants', tenantIds: selectedRows.map((t) => t.id) }} title={`Message ${selectedRows.length} tenant${selectedRows.length === 1 ? '' : 's'}`} onClose={() => setModal(null)} />}
      {modal && typeof modal === 'object' && (modal.tenant.id ? <TenantModal t={modal.tenant} groups={groups} onClose={() => setModal(null)} /> : <QuickAddTenant groups={groups} existing={q.data ?? []} onClose={() => setModal(null)} />)}
    </div>
  )
}

function SectionRows({ section, cols, show, sel, setMany, row }: { section: { label: string; color: string | null; rows: TenantRow[] }; cols: number; show: boolean; sel: Set<number>; setMany: (ids: number[], on: boolean) => void; row: (t: TenantRow) => ReactElement }) {
  const ids = section.rows.map((t) => t.id)
  const all = ids.every((i) => sel.has(i))
  const owed = section.rows.reduce((s, t) => s + (t.unit_id ? t.balance : 0), 0)
  return (
    <>
      {show && (
        <tr className="section-row">
          <td className="chk"><input type="checkbox" aria-label={`Select group ${section.label}`} checked={all} onChange={() => setMany(ids, !all)} /></td>
          <td colSpan={cols}><span className="tchip" style={{ ['--c' as any]: section.color ?? '#64748b' }}>{section.label}</span> <span className="muted small">{ids.length} · {money(owed)} outstanding</span></td>
        </tr>
      )}
      {section.rows.map(row)}
    </>
  )
}
