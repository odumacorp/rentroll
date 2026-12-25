import { BuildingIcon } from './components/BuildingIcon'
import { useEffect, useState } from 'react'
import { useQuery, useQueryClient } from '@tanstack/react-query'
import { adoptAdminSession, api, exitSupportMode, getBuildingId, getToken, inSupportMode, setBuildingId } from './api'
import type { BuildingResponse, PropertyRow } from './types'
import { Home } from './components/Home'
import { Landing } from './components/Landing'
import { pageview } from './track'
import { BillsPage, SettingsPage, signOut } from './components/Pages'
import { PropertiesPage } from './components/Properties'
import { PlansPage } from './components/Plans'
import { TenantsPage } from './components/Tenants'
import { UnitPanel } from './components/UnitPanel'
import { BlockedScreen, StatusBanner, SupportRequestBanner, VerifyScreen, type LiveMe } from './components/LiveStatus'
import { ApplyScreen } from './components/Apply'
import { Icon, type IconName } from './components/Icon'
import { Tutorial } from './components/Tutorial'
import { LIVE } from './live'

type Tab = 'home' | 'bills' | 'tenants' | 'properties' | 'plans' | 'settings'
const SECONDARY: Tab[] = ['plans', 'settings'] // on phones these live under "More"
const TABS: [Tab, string, IconName][] = [['home', 'Building', 'grid'], ['bills', 'Bills', 'receipt'], ['tenants', 'Tenants', 'users'], ['properties', 'Properties', 'building'], ['plans', 'Plans', 'card'], ['settings', 'Settings', 'sliders']]

export default function App() {
  const qc = useQueryClient()
  const [authed, setAuthed] = useState(!!getToken())
  const [tab, setTab] = useState<Tab>('home')
  const [unitId, setUnitId] = useState<number | null>(null)
  const [tour, setTour] = useState(false)
  const [bid, setBid] = useState<string | null>(getBuildingId())
  const [more, setMore] = useState(false)

  useEffect(() => {
    const h = () => { qc.clear(); setAuthed(false); setUnitId(null) }
    window.addEventListener('rentroll:logout', h)
    return () => window.removeEventListener('rentroll:logout', h)
  }, [qc])

  // an admin account never uses the landlord app: send it to the admin console
  const me = useQuery({ queryKey: ['me'], queryFn: async () => (LIVE ? { is_admin: false, ...(await api<LiveMe>('/auth/me')) } as { is_admin: boolean } & Partial<LiveMe> : api<{ is_admin: boolean }>('/auth/me')), enabled: authed, staleTime: LIVE ? 30_000 : 5 * 60_000, refetchInterval: (q) => (LIVE && ['pending_approval', 'pending_verification'].includes((q.state.data as Partial<LiveMe> | undefined)?.org?.status ?? '') ? 30_000 : false) })
  const status = (me.data as Partial<LiveMe> | undefined)?.org?.status
  const open = !LIVE || (!!status && !['pending_verification', 'pending_approval', 'suspended', 'rejected', 'closed'].includes(status)) // the data endpoints answer 403 otherwise
  useEffect(() => { if (me.data?.is_admin) adoptAdminSession(getToken()!) }, [me.data])
  // the side panel starts right under the top bar, wherever banners above it push the bar to
  useEffect(() => {
    if (!unitId) return
    const set = () => {
      const bar = document.querySelector('.topbar')
      const bottom = bar ? Math.max(0, Math.round(bar.getBoundingClientRect().bottom)) : 58
      document.documentElement.style.setProperty('--panel-top', `${bottom}px`)
    }
    set()
    window.addEventListener('scroll', set, { passive: true }); window.addEventListener('resize', set)
    const t = window.setInterval(set, 1000) // banners can appear or disappear while it is open
    return () => { window.removeEventListener('scroll', set); window.removeEventListener('resize', set); window.clearInterval(t); document.documentElement.style.removeProperty('--panel-top') }
  }, [unitId])
  const props = useQuery({ queryKey: ['buildings'], queryFn: () => api<{ current: number; buildings: PropertyRow[] }>('/buildings'), enabled: authed && me.data?.is_admin === false && open })
  const switchTo = (id: number) => {
    setBuildingId(id)
    qc.removeQueries({ predicate: (q) => q.queryKey[0] !== 'buildings' })
    qc.invalidateQueries({ queryKey: ['buildings'] })
    setBid(String(id)); setUnitId(null); setTab('home')
  }
  // if the remembered property no longer exists, fall back to the server's default
  useEffect(() => {
    const d = props.data
    if (d && !d.buildings.some((x) => String(x.id) === bid)) { setBuildingId(d.current); setBid(String(d.current)); qc.removeQueries({ predicate: (q) => q.queryKey[0] !== 'buildings' }) }
  }, [props.data, bid, qc])
  const b = useQuery({ queryKey: ['building'], queryFn: () => api<BuildingResponse>('/building'), enabled: authed && me.data?.is_admin === false && open })
  useEffect(() => { if (authed) pageview(tab) }, [tab, authed])
  useEffect(() => { document.body.classList.toggle('panel-open', unitId !== null) }, [unitId])

  if (!authed) return <Landing onDone={() => setAuthed(true)} />
  if (!me.data || me.data.is_admin) return <div className="spinner">Loading…</div>
  if (LIVE && status === 'pending_verification') return <VerifyScreen me={me.data as LiveMe} />
  if (LIVE && status === 'pending_approval') return <ApplyScreen name={(me.data as LiveMe).user.name} />
  if (LIVE && status && ['suspended', 'rejected', 'closed'].includes(status)) return <BlockedScreen me={me.data as LiveMe} />
  const openUnit = (id: number | null) => setUnitId(id)
  const goTab = (t: Tab) => { setUnitId(null); setTab(t) } // the unit panel belongs to the page it was opened from

  return (
    <div className={'app' + (unitId ? ' with-panel' : '')}>
      {inSupportMode() && <div role="status" style={{ background: '#7c2d12', color: '#fff', padding: '8px 16px', fontSize: 14, textAlign: 'center' }}>Support mode: you are working inside {(me.data as LiveMe).org?.name} with their permission. Every change is logged. <button className="btn sm" style={{ marginLeft: 8 }} onClick={exitSupportMode}>Exit support mode</button></div>}
      {LIVE && !inSupportMode() && <SupportRequestBanner me={me.data as LiveMe} />}
      {LIVE && <StatusBanner me={me.data as LiveMe} onTour={() => { setUnitId(null); setTour(true) }} />}
      <header className="topbar">
        <div className="brand"><button className="logo-btn" aria-label="Go to the building view" onClick={() => { setTab('home'); setUnitId(null); window.scrollTo({ top: 0, behavior: 'smooth' }) }}>{(() => { const cur = props.data?.buildings.find((p) => String(p.id) === String(bid ?? props.data?.current)); return cur ? <BuildingIcon name={cur.name} icon={cur.icon} color={cur.icon_color} size={36} /> : <span className="logo">▦</span> })()}</button>
          <div className="switcher">
            <select aria-label="Property" value={bid ?? props.data?.current ?? ''} onChange={(e) => e.target.value === 'add' ? goTab('properties') : switchTo(Number(e.target.value))}>
              {(props.data?.buildings ?? []).map((p) => <option key={p.id} value={p.id}>{p.icon && p.icon !== 'initials' && !p.icon.startsWith('data:') ? p.icon + ' ' : ''}{p.name}{p.location ? ` · ${p.location}` : ''}</option>)}
              <option value="add">⊕ All properties / add…</option>
            </select>
          </div>
        </div>
        <nav className="tabs" aria-label="Main">
          {TABS.map(([t, label, icon]) => <button key={t} className={(tab === t ? 'on' : '') + (SECONDARY.includes(t) ? ' secondary' : '')} onClick={() => goTab(t)}><Icon name={icon} />{label}</button>)}
          <button className={'more-btn' + (SECONDARY.includes(tab) ? ' on' : '')} aria-haspopup="dialog" aria-expanded={more} onClick={() => setMore(true)}><Icon name="more" />More</button>
        </nav>
      </header>
      <main className="main" key={bid ?? 'default'}>
        {tab === 'home' && <Home selectedId={unitId} onSelect={openUnit} />}
        {tab === 'bills' && <BillsPage onOpenUnit={openUnit} />}
        {tab === 'tenants' && <TenantsPage onOpenUnit={openUnit} />}
        {tab === 'properties' && <PropertiesPage onSwitch={switchTo} />}
        {tab === 'plans' && <PlansPage />}
        {tab === 'settings' && <SettingsPage onLogout={signOut} onPropertyDeleted={() => { const other = props.data?.buildings.find((x) => String(x.id) !== bid); qc.invalidateQueries({ queryKey: ['buildings'] }); if (other) switchTo(other.id) }} />}
      </main>
      {more && (
        <div className="sheet-scrim" onMouseDown={(e) => e.target === e.currentTarget && setMore(false)}>
          <div className="sheet" role="dialog" aria-label="More">
            <b>Menu</b>
            {TABS.filter(([t]) => SECONDARY.includes(t)).map(([t, label, icon]) => <button key={t} className={tab === t ? 'on' : ''} onClick={() => { setMore(false); goTab(t) }}><Icon name={icon} />{label}</button>)}
            <button onClick={() => { setMore(false); setUnitId(null); setTour(true) }}><Icon name="play" />Take the tutorial</button>
            <button onClick={() => { setMore(false); signOut() }}><Icon name="signout" />Sign out</button>
            <button className="ghost" onClick={() => setMore(false)}>Close</button>
          </div>
        </div>
      )}
      {tour && <Tutorial go={(t) => { setUnitId(null); setTab(t) }} onClose={() => setTour(false)} />}
      {unitId !== null && (
        <>
          <div className="scrim" onClick={() => setUnitId(null)} />
          <UnitPanel key={unitId} unitId={unitId} onClose={() => setUnitId(null)} onOpen={setUnitId} />
        </>
      )}
    </div>
  )
}
