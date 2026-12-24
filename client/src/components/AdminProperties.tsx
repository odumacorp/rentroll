import { useMemo, useState } from 'react'
import { useQuery } from '@tanstack/react-query'
import { api } from '../api'
import { fmtDate } from '../util'
import { ErrorBox, Modal, Spinner } from './ui'

export interface PropRow {
  key: string; org_id: string; org_name: string; org_status: string; plan: string | null; county: string | null; org_created_at: string
  owner_name: string | null; owner_email: string | null; owner_phone: string | null
  source: 'workspace' | 'application'; name: string; location: string | null; address: string | null; currency: string | null
  floors: number | null; units: number; occupied: number | null; types: { type: string; count: number }[]
}
type Sort = 'newest' | 'name' | 'units' | 'occupancy' | 'owner'
const occ = (p: PropRow) => (p.occupied === null || !p.units ? null : p.occupied / p.units)
const pct = (p: PropRow) => (occ(p) === null ? '–' : `${Math.round(occ(p)! * 100)}%`)
const waLink = (phone: string) => `https://wa.me/${phone.replace(/\D/g, '')}`

/** Every property across every landlord: filter, search, and open the owner. Counts only; tenant details stay private. */
export function AdminProperties({ statusLabel, onOpenAccount }: { statusLabel: Record<string, string>; onOpenAccount: (orgId: string) => void }) {
  const q = useQuery({ queryKey: ['a-properties'], queryFn: () => api<{ items: PropRow[] }>('/admin/properties') })
  const [text, setText] = useState(''), [status, setStatus] = useState(''), [source, setSource] = useState(''), [county, setCounty] = useState('')
  const [plan, setPlan] = useState(''), [vacancy, setVacancy] = useState(''), [type, setType] = useState(''), [sort, setSort] = useState<Sort>('newest')
  const [open, setOpen] = useState<PropRow | null>(null)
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
  }, [all, text, status, source, county, plan, type, vacancy, sort])
  const filtered = !!(text || status || source || county || plan || type || vacancy)
  const clear = () => { setText(''); setStatus(''); setSource(''); setCounty(''); setPlan(''); setType(''); setVacancy('') }
  const totalUnits = rows.reduce((n, p) => n + p.units, 0), live = rows.filter((p) => p.occupied !== null)
  const occupied = live.reduce((n, p) => n + (p.occupied ?? 0), 0), liveUnits = live.reduce((n, p) => n + p.units, 0)
  return (
    <>
      <div className="toolbar" style={{ flexWrap: 'wrap' }}>
        <input type="search" className="search" placeholder="Search property, location, owner, email or phone…" value={text} onChange={(e) => setText(e.target.value)} aria-label="Search properties" />
        <select value={status} onChange={(e) => setStatus(e.target.value)} aria-label="Account status"><option value="">Any account status</option>{Object.entries(statusLabel).map(([k, v]) => <option key={k} value={k}>{v}</option>)}</select>
        <select value={source} onChange={(e) => setSource(e.target.value)} aria-label="Source"><option value="">Live and applied for</option><option value="workspace">Live properties</option><option value="application">Applied for (not yet live)</option></select>
        {counties.length > 1 && <select value={county} onChange={(e) => setCounty(e.target.value)} aria-label="County"><option value="">Any county</option>{counties.map((x) => <option key={x}>{x}</option>)}</select>}
        {plans.length > 1 && <select value={plan} onChange={(e) => setPlan(e.target.value)} aria-label="Plan"><option value="">Any plan</option>{plans.map((x) => <option key={x}>{x}</option>)}</select>}
        {types.length > 1 && <select value={type} onChange={(e) => setType(e.target.value)} aria-label="Unit type"><option value="">Any unit type</option>{types.map((x) => <option key={x}>{x}</option>)}</select>}
        <select value={vacancy} onChange={(e) => setVacancy(e.target.value)} aria-label="Occupancy"><option value="">Any occupancy</option><option value="vacant">Has vacant units</option><option value="full">Fully occupied</option><option value="empty">No tenants yet</option></select>
        <select value={sort} onChange={(e) => setSort(e.target.value as Sort)} aria-label="Sort by"><option value="newest">Newest accounts first</option><option value="name">Property name</option><option value="owner">Owner name</option><option value="units">Most units</option><option value="occupancy">Lowest occupancy</option></select>
        {filtered && <button className="btn" onClick={clear}>Clear filters</button>}
      </div>
      <ErrorBox error={q.error} />
      {q.isLoading ? <Spinner /> : (
        <>
          <p className="muted small" role="status" style={{ margin: '2px 2px 8px' }}>
            Showing {rows.length} of {all.length} propert{all.length === 1 ? 'y' : 'ies'}{filtered ? ' (filtered)' : ''} · {totalUnits} units{liveUnits ? ` · ${Math.round((occupied / liveUnits) * 100)}% of live units occupied` : ''}
          </p>
          <div className="card" style={{ overflowX: 'auto' }}>
            <table className="table"><thead><tr><th>Property</th><th>Owner</th><th>Account</th><th>Units</th><th>Occupied</th></tr></thead>
              <tbody>{rows.map((p) => (
                <tr key={p.key} className="clickable" onClick={() => setOpen(p)}>
                  <td><b>{p.name}</b><div className="muted small">{[p.location, p.address].filter(Boolean).join(' · ') || p.county || ''}</div></td>
                  <td>{p.owner_name ?? '–'}<div className="muted small">{p.org_name}</div></td>
                  <td>{statusLabel[p.org_status] ?? p.org_status}<div className="muted small">{p.plan ?? 'No plan yet'}{p.source === 'application' ? ' · applied for' : ''}</div></td>
                  <td>{p.units}<div className="muted small">{p.types.slice(0, 3).map((t) => `${t.count} ${t.type}`).join(', ')}{p.types.length > 3 ? '…' : ''}</div></td>
                  <td>{p.occupied === null ? <span className="muted">Not live</span> : <>{p.occupied} / {p.units}<div className="muted small">{pct(p)}</div></>}</td>
                </tr>))}</tbody></table>
            {!rows.length && <p className="muted">{all.length ? 'No properties match these filters.' : 'No properties yet.'}</p>}
          </div>
        </>
      )}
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
          <p className="muted small">Tenant names, phone numbers and amounts are not shown here. Open the account to see billing, logs and support options.</p>
        </Modal>
      )}
    </>
  )
}
