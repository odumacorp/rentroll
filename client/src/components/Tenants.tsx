import { useMemo, useRef, useState, type ReactElement } from 'react'
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import { api } from '../api'
import type { TenantGroup, TenantRow } from '../types'
import { fmtDate, money, parseNum, todayStr } from '../util'
import { NotifyModal } from './Notify'
import { TenantFields } from './UnitForms'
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

function TenantModal({ t, groups, onClose }: { t: Partial<TenantRow>; groups: TenantGroup[]; onClose: () => void }) {
  const qc = useQueryClient(), toast = useToast()
  const [f, setF] = useState({ name: t.name ?? '', phone: t.phone ?? '', email: t.email ?? '', national_id: t.national_id ?? '' })
  const [gid, setGid] = useState<string>(t.group_id ? String(t.group_id) : '')
  const save = useMutation({
    mutationFn: () => api(t.id ? `/tenants/${t.id}` : '/tenants', { method: t.id ? 'PUT' : 'POST', body: { ...f, email: f.email || null, group_id: gid ? Number(gid) : null } }),
    onSuccess: () => { qc.invalidateQueries(); toast('Tenant saved'); onClose() },
  })
  const del = useMutation({ mutationFn: () => api(`/tenants/${t.id}`, { method: 'DELETE' }), onSuccess: () => { qc.invalidateQueries(); toast('Tenant deleted'); onClose() } })
  return (
    <Modal title={t.id ? 'Edit tenant' : 'Add tenant'} onClose={onClose} footer={
      <>
        {t.id && !t.unit_id && <button className="btn ghost danger" style={{ marginRight: 'auto' }} onClick={() => confirm(`Delete ${t.name}?`) && del.mutate()}>Delete</button>}
        <button className="btn primary" disabled={!f.name.trim() || save.isPending} onClick={() => save.mutate()}>Save</button>
      </>
    }>
      <TenantFields v={f} set={(p) => setF({ ...f, ...p })} />
      <Field label="Group"><select value={gid} onChange={(e) => setGid(e.target.value)}><option value="">No group</option>{groups.map((g) => <option key={g.id} value={g.id}>{g.name}</option>)}</select></Field>
      <ErrorBox error={save.error ?? del.error} />
    </Modal>
  )
}

function exportCsv(rows: TenantRow[]) {
  const esc = (v: unknown) => `"${String(v ?? '').replace(/"/g, '""')}"`
  const head = ['Name', 'Phone', 'Email', 'National ID', 'Property', 'Unit', 'Group', 'Monthly rent', 'Balance', 'Days overdue', 'Lease start', 'Lease end']
  const lines = [head, ...rows.map((r) => [r.name, r.phone, r.email, r.national_id, r.building_name, r.unit_label, r.group_name, r.monthly_rent, r.balance, r.days_overdue, r.start_date, r.end_date])]
  const blob = new Blob([lines.map((l) => l.map(esc).join(',')).join('\n')], { type: 'text/csv' })
  const a = document.createElement('a')
  a.href = URL.createObjectURL(blob); a.download = `tenants-${todayStr()}.csv`; a.click()
  setTimeout(() => URL.revokeObjectURL(a.href), 1000)
}

export function TenantsPage({ onOpenUnit }: { onOpenUnit: (id: number) => void }) {
  const qc = useQueryClient(), toast = useToast()
  const [scope, setScope] = useState<'building' | 'all'>('building')
  const [search, setSearch] = useState('')
  const [groupFilter, setGroupFilter] = useState('')
  const [statusFilter, setStatusFilter] = useState('')
  const [groupBy, setGroupBy] = useState<GroupBy>('')
  const [sort, setSort] = useState<{ key: SortKey; dir: 1 | -1 }>({ key: 'unit', dir: 1 })
  const [sel, setSel] = useState<Set<number>>(new Set())
  const last = useRef<number | null>(null)
  const [modal, setModal] = useState<null | 'groups' | 'edit' | 'message' | { tenant: Partial<TenantRow> }>(null)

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
      if (statusFilter === 'ending' && !(t.unit_id && t.end_date && t.end_date <= soon)) return false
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
  }, [q.data, search, groupFilter, statusFilter, sort])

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
      <td>{t.phone ?? '—'}</td>
      <td className="num">{t.monthly_rent ? money(t.monthly_rent) : '—'}</td>
      <td className={'num' + (t.balance > 0 ? ' neg' : '')}>{t.unit_id ? money(t.balance) : '—'}{t.days_overdue > 0 && <small className="muted"> · {t.days_overdue}d</small>}</td>
      <td>{fmtDate(t.end_date)}</td>
    </tr>
  )

  return (
    <div className="page">
      <div className="page-head">
        <div><h1>Tenants</h1><p className="muted">{visible.length} tenant{visible.length === 1 ? '' : 's'}{scope === 'all' ? ' across all properties' : ''} · {money(owed)} outstanding</p></div>
        <div className="row"><button className="btn" onClick={() => setModal('groups')}>Groups</button><button className="btn primary" onClick={() => setModal({ tenant: {} })}>Add tenant</button></div>
      </div>

      <div className="toolbar">
        <input type="search" className="search" placeholder="Search name, phone, unit…" value={search} onChange={(e) => setSearch(e.target.value)} aria-label="Search tenants" />
        <select value={groupFilter} onChange={(e) => setGroupFilter(e.target.value)} aria-label="Filter by group"><option value="">All groups</option><option value="none">No group</option>{groups.map((g) => <option key={g.id} value={g.id}>{g.name}</option>)}</select>
        <select value={statusFilter} onChange={(e) => setStatusFilter(e.target.value)} aria-label="Filter by status">
          <option value="">Any status</option><option value="arrears">In arrears</option><option value="paid">Paid up</option><option value="ending">Lease ending soon</option><option value="unassigned">Unassigned</option>
        </select>
        <select value={groupBy} onChange={(e) => setGroupBy(e.target.value as GroupBy)} aria-label="Group list by">
          <option value="">No grouping</option><option value="group">Group by: group</option><option value="status">Group by: status</option><option value="type">Group by: unit type</option><option value="property">Group by: property</option>
        </select>
        <div className="seg small"><button className={scope === 'building' ? 'on' : ''} onClick={() => setScope('building')}>This property</button><button className={scope === 'all' ? 'on' : ''} onClick={() => setScope('all')}>All properties</button></div>
      </div>

      {sel.size > 0 && (
        <div className="selbar" role="region" aria-label="Selected tenants">
          <b>{sel.size} selected</b>
          <select value="" onChange={(e) => e.target.value && assign.mutate(e.target.value)} aria-label="Move to group">
            <option value="">Move to group…</option>{groups.map((g) => <option key={g.id} value={g.id}>{g.name}</option>)}<option value="none">Remove from group</option>
          </select>
          <button className="btn sm" onClick={() => setModal('edit')}>Edit leases…</button>
          <button className="btn sm" onClick={() => setModal('message')}>Message</button>
          <button className="btn sm" onClick={() => exportCsv(selectedRows)}>Export</button>
          <button className="btn sm ghost" onClick={() => setSel(new Set())}>Clear</button>
        </div>
      )}

      {q.isLoading ? <Spinner /> : visible.length === 0 ? <div className="card"><p className="muted">No tenants match these filters.</p></div> : (
        <div className="card table-card">
          <table className="table tenants">
            <thead><tr>
              <th className="chk"><input type="checkbox" aria-label="Select all" checked={allOn} ref={(el) => { if (el) el.indeterminate = !allOn && someOn }} onChange={() => setMany(visible.map((t) => t.id), !allOn)} /></th>
              <Th k="name">Name</Th><Th k="unit">Unit</Th>{scope === 'all' && <Th k="property">Property</Th>}<th>Phone</th><Th k="rent" num>Rent</Th><Th k="balance" num>Balance</Th><Th k="end">Lease ends</Th>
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

      {modal === 'groups' && <GroupsModal groups={groups} onClose={() => setModal(null)} />}
      {modal === 'edit' && <BulkEditModal rows={selectedRows} groups={groups} onClose={() => setModal(null)} onDone={() => setSel(new Set())} />}
      {modal === 'message' && <NotifyModal source={{ kind: 'tenants', tenantIds: selectedRows.map((t) => t.id) }} title={`Message ${selectedRows.length} tenant${selectedRows.length === 1 ? '' : 's'}`} onClose={() => setModal(null)} />}
      {modal && typeof modal === 'object' && <TenantModal t={modal.tenant} groups={groups} onClose={() => setModal(null)} />}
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
