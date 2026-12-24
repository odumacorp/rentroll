import { useState } from 'react'
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import { api } from '../api'
import { LIVE } from '../live'
import { ErrorBox, Spinner, useToast } from './ui'

// in live mode the same screens read from the Worker's stats endpoints
const B = LIVE ? '/admin/stats' : '/admin'

interface Totals { visitors: number; sessions: number; pageviews: number; clicks: number; errors: number; signups: number; demos: number; actions: number }
interface Overview {
  days: number; live: number; cur: Totals; prev: Totals
  series: { day: string; visitors: number; pageviews: number; clicks: number; errors: number }[]
  funnel: { label: string; n: number }[]
  usage: Record<string, number>
  pages: { name: string; views: number; visitors: number }[]; clicks: { name: string; n: number; visitors: number }[]; actions: { name: string; n: number }[]
  sources: { name: string; visitors: number; signups: number }[]; devices: { name: string; n: number }[]; browsers: { name: string; n: number }[]
}
type Sub = 'overview' | 'landlords' | 'campaigns' | 'errors' | 'activity'
interface Focus { type?: string; text?: string }
type Go = (sub: Sub, focus?: Focus) => void
const RANGES: [number, string][] = [[1, '24h'], [7, '7 days'], [30, '30 days'], [90, '90 days']]
const nf = (n: number) => n.toLocaleString('en-KE')
const label = (s: string) => s.replace(/_/g, ' ').replace(/^\w/, (c) => c.toUpperCase())
const ago = (ts: string) => { const m = Math.round((Date.now() - new Date(ts.replace(' ', 'T') + 'Z').getTime()) / 60000); return m < 1 ? 'just now' : m < 60 ? `${m}m ago` : m < 1440 ? `${Math.round(m / 60)}h ago` : `${Math.round(m / 1440)}d ago` }

function Delta({ cur, prev, invert }: { cur: number; prev: number; invert?: boolean }) {
  if (!prev && !cur) return <span className="delta flat">–</span>
  if (!prev) return <span className="delta up">new</span>
  const p = Math.round(((cur - prev) / prev) * 100)
  const good = invert ? p <= 0 : p >= 0
  return <span className={'delta ' + (p === 0 ? 'flat' : good ? 'up' : 'down')}>{p > 0 ? '▲' : p < 0 ? '▼' : ''} {Math.abs(p)}%</span>
}

function Spark({ values, color }: { values: number[]; color: string }) {
  const max = Math.max(1, ...values), w = 100, h = 28
  const pts = values.map((v, i) => `${(i / Math.max(1, values.length - 1)) * w},${h - (v / max) * (h - 3) - 1}`)
  return <svg className="spark" viewBox={`0 0 ${w} ${h}`} preserveAspectRatio="none"><polygon points={`0,${h} ${pts.join(' ')} ${w},${h}`} fill={color} opacity=".15" /><polyline points={pts.join(' ')} fill="none" stroke={color} strokeWidth="1.8" vectorEffect="non-scaling-stroke" /></svg>
}

function Kpi({ title, value, sub, cur, prev, series, color, invert, onOpen }: { onOpen: () => void; title: string; value: string; sub?: string; cur: number; prev: number; series: number[]; color: string; invert?: boolean }) {
  return (
    <button type="button" className="a-kpi a-click" onClick={onOpen} title={`See the ${title.toLowerCase()} in detail`}><small>{title}</small><div className="a-kpi-v"><b>{value}</b><Delta cur={cur} prev={prev} invert={invert} /></div><Spark values={series} color={color} />{sub && <span className="muted small">{sub}</span>}</button>
  )
}

function TrafficChart({ series }: { series: Overview['series'] }) {
  const [hover, setHover] = useState<number | null>(null)
  const W = 720, H = 230, P = { l: 36, r: 10, t: 12, b: 26 }
  const max = Math.max(5, ...series.flatMap((s) => [s.pageviews, s.visitors]))
  const top = Math.ceil(max / 5) * 5
  const x = (i: number) => P.l + (i / Math.max(1, series.length - 1)) * (W - P.l - P.r)
  const y = (v: number) => P.t + (1 - v / top) * (H - P.t - P.b)
  const line = (k: 'visitors' | 'pageviews') => series.map((s, i) => `${i ? 'L' : 'M'}${x(i).toFixed(1)},${y(s[k]).toFixed(1)}`).join(' ')
  const hv = hover !== null ? series[hover] : null
  return (
    <div className="a-chart">
      <svg viewBox={`0 0 ${W} ${H}`} role="img" aria-label="Visitors and page views per day" onMouseLeave={() => setHover(null)}>
        <defs><linearGradient id="av" x1="0" y1="0" x2="0" y2="1"><stop offset="0" stopColor="#0d9488" stopOpacity=".35" /><stop offset="1" stopColor="#0d9488" stopOpacity="0" /></linearGradient></defs>
        {[0, 1, 2, 3, 4].map((i) => { const v = (top / 4) * i; return <g key={i}><line x1={P.l} x2={W - P.r} y1={y(v)} y2={y(v)} stroke="#e2e8f0" /><text x={P.l - 6} y={y(v) + 4} textAnchor="end" fontSize="10" fill="#94a3b8">{Math.round(v)}</text></g> })}
        <path d={`${line('visitors')} L${x(series.length - 1)},${y(0)} L${x(0)},${y(0)} Z`} fill="url(#av)" />
        <path d={line('pageviews')} fill="none" stroke="#6366f1" strokeWidth="2" strokeDasharray="5 4" />
        <path d={line('visitors')} fill="none" stroke="#0d9488" strokeWidth="2.5" />
        {series.map((s, i) => (
          <g key={s.day}>
            {(series.length <= 14 || i % Math.ceil(series.length / 10) === 0) && <text x={x(i)} y={H - 8} textAnchor={i === series.length - 1 ? 'end' : i === 0 ? 'start' : 'middle'} fontSize="10" fill="#94a3b8">{s.day.slice(5)}</text>}
            <rect x={x(i) - 14} y={P.t} width="28" height={H - P.t - P.b} fill="transparent" onMouseEnter={() => setHover(i)} onTouchStart={() => setHover(i)} />
            {hover === i && <><line x1={x(i)} x2={x(i)} y1={P.t} y2={H - P.b} stroke="#94a3b8" strokeDasharray="3 3" /><circle cx={x(i)} cy={y(s.visitors)} r="4.5" fill="#0d9488" stroke="#fff" strokeWidth="2" /><circle cx={x(i)} cy={y(s.pageviews)} r="4.5" fill="#6366f1" stroke="#fff" strokeWidth="2" /></>}
          </g>
        ))}
      </svg>
      <div className="a-legend"><span><i style={{ background: '#0d9488' }} />Visitors</span><span><i style={{ background: '#6366f1' }} />Page views</span>{hv && <b className="a-tip">{hv.day}: {hv.visitors} visitors · {hv.pageviews} views · {hv.clicks} clicks{hv.errors ? ` · ${hv.errors} errors` : ''}</b>}</div>
    </div>
  )
}

function Bars({ rows, a, b, empty = 'No data yet', color = '#0d9488', onPick }: { onPick?: (name: string) => void; rows: { name: string; [k: string]: any }[]; a: string; b?: string; empty?: string; color?: string }) {
  const max = Math.max(1, ...rows.map((r) => r[a]))
  if (!rows.length) return <p className="muted small">{empty}</p>
  return <ul className="a-bars">{rows.map((r) => <li key={r.name}><button type="button" className="a-row" disabled={!onPick} onClick={() => onPick?.(String(r.name))} title={onPick ? 'Show these events' : undefined}><div className="a-bar-top"><span title={r.name}>{label(String(r.name))}</span><b>{nf(r[a])}{b ? <small> · {nf(r[b])} {b}</small> : null}</b></div><div className="a-bar"><i style={{ width: `${(r[a] / max) * 100}%`, background: color }} /></div></button></li>)}</ul>
}

function Donut({ rows, onPick }: { rows: { name: string; n: number }[]; onPick: (name: string) => void }) {
  const total = rows.reduce((s, r) => s + r.n, 0)
  const colors = ['#0d9488', '#6366f1', '#f59e0b', '#ef4444', '#64748b']
  let acc = 0
  if (!total) return <p className="muted small">No data yet</p>
  return (
    <div className="a-donut">
      <svg viewBox="0 0 42 42" width="110" height="110" role="img" aria-label="Device split">
        <circle cx="21" cy="21" r="15.9" fill="none" stroke="#f1f5f9" strokeWidth="6" />
        {rows.map((r, i) => { const pct = (r.n / total) * 100; const el = <circle key={r.name} cx="21" cy="21" r="15.9" fill="none" stroke={colors[i % 5]} strokeWidth="6" strokeDasharray={`${pct} ${100 - pct}`} strokeDashoffset={25 - acc} />; acc += pct; return el })}
        <text x="21" y="23" textAnchor="middle" fontSize="7" fontWeight="700" fill="#0f172a">{total}</text>
      </svg>
      <ul>{rows.map((r, i) => <li key={r.name}><button type="button" className="a-row" onClick={() => onPick(r.name)} title="Show these events"><i style={{ background: colors[i % 5] }} />{label(r.name)} <b>{Math.round((r.n / total) * 100)}%</b></button></li>)}</ul>
    </div>
  )
}

function OverviewTab({ days, go }: { days: number; go: Go }) {
  const q = useQuery({ queryKey: ['admin', 'overview', days], queryFn: () => api<Overview>(`${B}/overview?days=${days}`), refetchInterval: 15_000 })
  if (q.isLoading) return <Spinner />
  if (q.error) return <ErrorBox error={q.error} />
  const d = q.data!, s = d.series
  const spark = (k: 'visitors' | 'pageviews' | 'clicks' | 'errors') => s.map((x) => x[k])
  const top = d.funnel[0]?.n || 1
  const u = d.usage
  return (
    <>
      <div className="a-kpis">
        <Kpi onOpen={() => go('activity', { type: 'pageview' })} title="Visitors" value={nf(d.cur.visitors)} sub={`${nf(d.cur.sessions)} sessions`} cur={d.cur.visitors} prev={d.prev.visitors} series={spark('visitors')} color="#0d9488" />
        <Kpi onOpen={() => go('activity', { type: 'pageview' })} title="Page views" value={nf(d.cur.pageviews)} sub={d.cur.visitors ? `${(d.cur.pageviews / d.cur.visitors).toFixed(1)} per visitor` : ''} cur={d.cur.pageviews} prev={d.prev.pageviews} series={spark('pageviews')} color="#6366f1" />
        <Kpi onOpen={() => go('activity', { type: 'click' })} title="Clicks" value={nf(d.cur.clicks)} cur={d.cur.clicks} prev={d.prev.clicks} series={spark('clicks')} color="#f59e0b" />
        <Kpi onOpen={() => go('activity', { type: 'action', text: 'signup' })} title="Sign-ups" value={nf(d.cur.signups)} sub={`${nf(d.cur.demos)} demo starts`} cur={d.cur.signups} prev={d.prev.signups} series={spark('visitors')} color="#16a34a" />
        <Kpi onOpen={() => go('activity', { type: 'action' })} title="Key actions" value={nf(d.cur.actions)} sub="bills, payments, messages…" cur={d.cur.actions} prev={d.prev.actions} series={spark('clicks')} color="#0ea5e9" />
        <Kpi onOpen={() => go('errors')} title="Errors / bugs" value={nf(d.cur.errors)} cur={d.cur.errors} prev={d.prev.errors} series={spark('errors')} color="#ef4444" invert />
      </div>

      <div className="a-grid two">
        <section className="card"><div className="card-title"><h3>Traffic</h3><span className="muted small">Kenyan time (EAT)</span></div><TrafficChart series={s} /></section>
        <section className="card">
          <div className="card-title"><h3>Visitor journey</h3></div>
          <ol className="a-funnel">{d.funnel.map((f, i) => (
            <li key={f.label}><button type="button" className="a-row" onClick={() => go('activity', { type: ['pageview', 'action', 'action', 'pageview', 'action'][i] })} title="Show these events"><div className="a-bar-top"><span>{f.label}</span><b>{nf(f.n)}{i > 0 && d.funnel[i - 1].n ? <small> · {Math.round((f.n / d.funnel[i - 1].n) * 100)}%</small> : null}</b></div><div className="a-bar big"><i style={{ width: `${Math.max(2, (f.n / top) * 100)}%`, opacity: 1 - i * 0.14 }} /></div></button></li>
          ))}</ol>
        </section>
      </div>

      <div className="a-grid three">
        <section className="card"><div className="card-title"><h3>Top screens</h3></div><Bars rows={d.pages} a="views" b="visitors" onPick={(n) => go('activity', { type: 'pageview', text: n })} /></section>
        <section className="card"><div className="card-title"><h3>Most clicked</h3></div><Bars rows={d.clicks} a="n" color="#f59e0b" onPick={(n) => go('activity', { type: 'click', text: n })} /></section>
        <section className="card"><div className="card-title"><h3>Where visitors come from</h3></div><Bars rows={d.sources} a="visitors" b="signups" color="#6366f1" onPick={(n) => go('activity', { text: n })} /></section>
        <section className="card"><div className="card-title"><h3>Features used</h3></div><Bars rows={d.actions.filter((a) => !['signup_open', 'login_open'].includes(a.name))} a="n" color="#16a34a" onPick={(n) => go('activity', { type: 'action', text: n })} /></section>
        <section className="card"><div className="card-title"><h3>Devices</h3></div><Donut rows={d.devices} onPick={(n) => go('activity', { text: n })} /></section>
        <section className="card"><div className="card-title"><h3>Browsers</h3></div><Bars rows={d.browsers} a="n" color="#64748b" onPick={(n) => go('activity', { text: n })} /></section>
      </div>

      <section className="card">
        <div className="card-title"><h3>Platform usage</h3><span className="muted small">All time, across every landlord</span></div>
        <div className="a-usage">{[['Landlords', u.landlords, `+${u.new_landlords} in range`], ['Properties', u.buildings, ''], ['Units', u.units, ''], ['Active tenants', u.tenants, ''], ['Bills issued', u.bills, ''], ['Payments', u.payments, ''], ['Messages sent', u.messages, '']].map(([t, v, sub]) => <div key={String(t)}><b>{nf(Number(v))}</b><span>{t}</span>{sub ? <small>{sub}</small> : null}</div>)}</div>
      </section>
    </>
  )
}

const SOURCES = ['facebook', 'instagram', 'whatsapp', 'x', 'linkedin', 'tiktok', 'youtube', 'email', 'sms', 'flyer-qr', 'other']
function CampaignsTab() {
  const qc = useQueryClient(), toast = useToast()
  const q = useQuery({ queryKey: ['admin', 'links'], queryFn: () => api<any[]>(`${B}/links`), refetchInterval: 20_000 })
  const [f, setF] = useState({ label: '', source: 'facebook', medium: 'social' })
  const create = useMutation({ mutationFn: () => api(`${B}/links`, { body: f }), onSuccess: () => { setF({ ...f, label: '' }); qc.invalidateQueries({ queryKey: ['admin', 'links'] }); toast('Tracked link created') } })
  const del = useMutation({ mutationFn: (id: number) => api(`${B}/links/${id}`, { method: 'DELETE' }), onSuccess: () => qc.invalidateQueries({ queryKey: ['admin', 'links'] }) })
  const url = (l: any) => `${location.origin}${import.meta.env.BASE_URL}?c=${l.code}&utm_source=${encodeURIComponent(l.source)}${l.medium ? `&utm_medium=${encodeURIComponent(l.medium)}` : ''}`
  const copy = async (l: any) => { try { await navigator.clipboard.writeText(url(l)); toast('Link copied') } catch { prompt('Copy this link', url(l)) } }
  return (
    <>
      <section className="card">
        <div className="card-title"><h3>Create a tracked link</h3></div>
        <p className="muted small">Make one link per post, ad or flyer. Anyone who opens it is counted against that link, and sign-ups are credited back to it.</p>
        <form className="a-linkform" onSubmit={(e) => { e.preventDefault(); create.mutate() }}>
          <input value={f.label} onChange={(e) => setF({ ...f, label: e.target.value })} placeholder="Name, e.g. Monday Facebook post" required minLength={2} />
          <select value={f.source} onChange={(e) => setF({ ...f, source: e.target.value })} aria-label="Source">{SOURCES.map((s) => <option key={s}>{s}</option>)}</select>
          <select value={f.medium} onChange={(e) => setF({ ...f, medium: e.target.value })} aria-label="Medium">{['social', 'paid', 'email', 'sms', 'print', 'referral'].map((s) => <option key={s}>{s}</option>)}</select>
          <button className="btn primary" disabled={create.isPending}>Create link</button>
        </form>
        <ErrorBox error={create.error} />
      </section>
      <section className="card">
        <div className="card-title"><h3>Your links</h3></div>
        {q.isLoading ? <Spinner /> : !q.data?.length ? <p className="muted">No tracked links yet. Create one above and paste it into your posts.</p> : (
          <div className="table-wrap"><table className="table a-table">
            <thead><tr><th>Link</th><th className="num">Visits</th><th className="num">Visitors</th><th className="num">Demos</th><th className="num">Sign-ups</th><th className="num">Conv.</th><th>Last seen</th><th /></tr></thead>
            <tbody>{q.data.map((l) => (
              <tr key={l.id}>
                <td><b>{l.label}</b><br /><span className="pillish">{l.source}{l.medium ? ` · ${l.medium}` : ''}</span> <code className="a-code">?c={l.code}</code></td>
                <td className="num">{nf(l.visits)}</td><td className="num">{nf(l.visitors)}</td><td className="num">{nf(l.demos)}</td><td className="num">{nf(l.signups)}</td>
                <td className="num">{l.visitors ? `${Math.round(((l.signups + l.demos) / l.visitors) * 100)}%` : '–'}</td>
                <td className="muted small">{l.last_seen ? ago(l.last_seen) : 'never'}</td>
                <td className="num"><button className="btn sm" onClick={() => copy(l)}>Copy link</button> <button className="btn sm ghost danger" onClick={() => confirm(`Delete "${l.label}"? Past clicks stay in your totals.`) && del.mutate(l.id)}>Delete</button></td>
              </tr>))}</tbody>
          </table></div>
        )}
      </section>
    </>
  )
}

function ErrorsTab({ days }: { days: number }) {
  const q = useQuery({ queryKey: ['admin', 'errors', days], queryFn: () => api<any[]>(`${B}/errors?days=${days}`), refetchInterval: 20_000 })
  const [open, setOpen] = useState<string | null>(null)
  if (q.isLoading) return <Spinner />
  return (
    <section className="card">
      <div className="card-title"><h3>Bugs and errors</h3><span className="muted small">{q.data?.length ?? 0} distinct</span></div>
      {!q.data?.length ? <p className="muted">🎉 No errors recorded in this period.</p> : (
        <ul className="a-errors">{q.data.map((e) => {
          const k = e.type + e.name
          return (
            <li key={k}>
              <button onClick={() => setOpen(open === k ? null : k)}>
                <span className={'tag ' + (e.type === 'api_error' ? 'api' : 'js')}>{e.type === 'api_error' ? 'Server' : 'Script'}</span>
                <span className="a-err-name">{e.name}</span>
                <span className="muted small">{e.n}× · {e.users} user{e.users === 1 ? '' : 's'} · {ago(e.last_seen)}</span>
              </button>
              {open === k && <pre className="a-stack">{[`First seen: ${e.first_seen} UTC`, `Last seen: ${e.last_seen} UTC`, `Page: ${e.path ?? '-'}`, e.sample?.source ? `At: ${e.sample.source}:${e.sample.line}:${e.sample.col}` : '', e.sample?.stack ?? ''].filter(Boolean).join('\n')}</pre>}
            </li>
          )
        })}</ul>
      )}
    </section>
  )
}

function ActivityTab({ focus, clear }: { focus: Focus; clear: () => void }) {
  const [type, setType] = useState(focus.type ?? '')
  const [text, setText] = useState(focus.text ?? '')
  const q = useQuery({ queryKey: ['admin', 'events', type], queryFn: () => api<any[]>(`${B}/events?type=${type}`), refetchInterval: 5_000 })
  const needle = text.trim().toLowerCase()
  const rows = (q.data ?? []).filter((e) => !needle || [e.name, e.source, e.campaign, e.device, e.browser, e.path].some((v) => String(v ?? '').toLowerCase().includes(needle)))
  return (
    <section className="card">
      <div className="card-title"><h3>Live activity <span className="live-dot" /></h3>
        <select value={type} onChange={(e) => setType(e.target.value)} style={{ width: 'auto' }} aria-label="Filter"><option value="">All events</option>{['pageview', 'click', 'action', 'error', 'api_error', 'perf'].map((t) => <option key={t} value={t}>{label(t)}</option>)}</select></div>
      <div className="row" style={{ marginBottom: 10 }}>
        <input type="search" className="search" style={{ flex: 1 }} placeholder="Filter by name, source, device, browser…" aria-label="Filter events" value={text} onChange={(e) => setText(e.target.value)} />
        {(type || text) && <button className="btn" onClick={() => { setType(''); setText(''); clear() }}>Clear filters</button>}
      </div>
      {q.isLoading ? <Spinner /> : !rows.length ? <p className="muted">No events match.</p> : (
        <div className="table-wrap"><table className="table a-table"><thead><tr><th>When</th><th>Type</th><th>Name</th><th>Visitor</th><th>Source</th><th>Device</th></tr></thead>
          <tbody>{rows.map((e) => <tr key={e.id}><td className="muted small">{ago(e.ts)}</td><td><span className={'tag t-' + e.type}>{label(e.type)}</span></td><td>{e.name ?? '–'}</td><td><code className="a-code">{e.visitor}</code></td><td>{e.campaign ? <>{e.source} <code className="a-code">{e.campaign}</code></> : e.source}</td><td className="muted small">{e.device} · {e.browser}</td></tr>)}</tbody></table></div>
      )}
    </section>
  )
}

interface LRow { id: number; name: string; email: string; phone: string | null; created_at: string; properties: number; units: number; occupied: number; tenants: number; last_payment: string | null }
function LandlordsTab() {
  const [text, setText] = useState('')
  const [open, setOpen] = useState<number | null>(null)
  const q = useQuery({ queryKey: ['admin', 'landlords', text], queryFn: () => api<{ items: LRow[] }>(`/admin/landlords?q=${encodeURIComponent(text)}`) })
  const d = useQuery({ queryKey: ['admin', 'landlord', open], enabled: open !== null, queryFn: () => api<{ landlord: LRow; properties: { id: number; name: string; location: string | null; units: number; occupied: number; bills: number; payments: number }[] }>(`/admin/landlords/${open}`) })
  return (
    <section className="card">
      <div className="card-title"><h3>Landlords and their properties</h3><span className="muted small">{q.data?.items.length ?? 0} landlords</span></div>
      <input type="search" className="search" style={{ width: '100%', marginBottom: 10 }} placeholder="Search name, email or phone…" aria-label="Search landlords" value={text} onChange={(e) => setText(e.target.value)} />
      {q.isLoading ? <Spinner /> : !q.data?.items.length ? <p className="muted">No landlords yet.</p> : (
        <div className="table-wrap"><table className="table a-table"><thead><tr><th>Landlord</th><th>Properties</th><th>Units</th><th>Occupied</th><th>Tenants</th><th>Joined</th></tr></thead>
          <tbody>{q.data.items.map((l) => (
            <tr key={l.id} className="clickable" onClick={() => setOpen(open === l.id ? null : l.id)} style={{ cursor: 'pointer' }}>
              <td><b>{l.name}</b><div className="muted small">{l.email}{l.phone ? ` · ${l.phone}` : ''}</div></td>
              <td>{l.properties}</td><td>{l.units}</td><td>{l.occupied}</td><td>{l.tenants}</td><td className="muted small">{l.created_at.slice(0, 10)}</td>
            </tr>))}</tbody></table></div>
      )}
      {open !== null && (
        <div className="card tight" style={{ marginTop: 12 }}>
          {!d.data ? <Spinner /> : (
            <>
              <h4>{d.data.landlord.name}: properties</h4>
              <table className="table"><thead><tr><th>Property</th><th>Units</th><th>Occupied</th><th>Bills</th><th>Payments</th></tr></thead>
                <tbody>{d.data.properties.map((p) => <tr key={p.id}><td>{p.name}<div className="muted small">{p.location}</div></td><td>{p.units}</td><td>{p.occupied}</td><td>{p.bills}</td><td>{p.payments}</td></tr>)}</tbody></table>
              <p className="muted small">Counts only. Tenant names, phone numbers and amounts are not shown here. Billing landlords, their logs and support access are in the live admin console.</p>
              <button className="btn" onClick={() => setOpen(null)}>Close</button>
            </>
          )}
        </div>
      )}
    </section>
  )
}

export function AdminPage({ embedded = false }: { embedded?: boolean } = {}) {
  const [sub, setSub] = useState<Sub>('overview')
  const [days, setDays] = useState(7)
  const [focus, setFocus] = useState<Focus>({})
  const go: Go = (to, f) => { setFocus(f ?? {}); setSub(to); window.scrollTo({ top: 0, behavior: 'smooth' }) }
  const qc = useQueryClient()
  const live = useQuery({ queryKey: ['admin', 'overview', days], queryFn: () => api<Overview>(`${B}/overview?days=${days}`), refetchInterval: 15_000 })
  return (
    <div className={embedded ? 'admin stats-embedded' : 'page admin'}>
      <div className="page-head">
        <div>{embedded ? <h2 style={{ margin: 0 }}>Usage statistics</h2> : <h1>Admin dashboard</h1>}<p className="muted">Visitors, sign-ups, campaigns and bugs for RentRoll · Oduma Corp. Every admin sees the same numbers.</p></div>
        <div className="row"><span className="live-pill"><i className="live-dot" />{live.data?.live ?? 0} live now</span>
          <div className="seg" role="group" aria-label="Date range">{RANGES.map(([d, l]) => <button key={d} className={days === d ? 'on' : ''} onClick={() => setDays(d)}>{l}</button>)}</div>
          <button className="btn" onClick={() => qc.invalidateQueries({ queryKey: ['admin'] })}>Refresh</button></div>
      </div>
      <nav className={embedded ? 'seg wide' : 'a-tabs a-bottom'} aria-label="Statistics sections">{([['overview', 'Overview'], ...(embedded ? [] : [['landlords', 'Landlords & properties']]), ['campaigns', 'Campaign links'], ['errors', `Bugs${live.data?.cur.errors ? ` (${live.data.cur.errors})` : ''}`], ['activity', 'Live activity']] as [Sub, string][]).map(([k, l]) => <button key={k} className={sub === k ? 'on' : ''} onClick={() => go(k)}>{l}</button>)}</nav>
      {sub === 'overview' && <OverviewTab days={days} go={go} />}
      {sub === 'landlords' && <LandlordsTab />}
      {sub === 'campaigns' && <CampaignsTab />}
      {sub === 'errors' && <ErrorsTab days={days} />}
      {sub === 'activity' && <ActivityTab key={JSON.stringify(focus)} focus={focus} clear={() => setFocus({})} />}
    </div>
  )
}
