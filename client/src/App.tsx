import { useEffect, useState } from 'react'
import { useQuery, useQueryClient } from '@tanstack/react-query'
import { adoptAdminSession, api, getBuildingId, getToken, setBuildingId } from './api'
import type { BuildingResponse, PropertyRow } from './types'
import { Home } from './components/Home'
import { Landing } from './components/Landing'
import { pageview } from './track'
import { BillsPage, SettingsPage, signOut } from './components/Pages'
import { PropertiesPage } from './components/Properties'
import { TenantsPage } from './components/Tenants'
import { UnitPanel } from './components/UnitPanel'

type Tab = 'home' | 'bills' | 'tenants' | 'properties' | 'settings'
const TABS: [Tab, string, string][] = [['home', 'Building', '▦'], ['bills', 'Bills', '🧾'], ['tenants', 'Tenants', '👥'], ['properties', 'Properties', '🏢'], ['settings', 'Settings', '⚙']]

export default function App() {
  const qc = useQueryClient()
  const [authed, setAuthed] = useState(!!getToken())
  const [tab, setTab] = useState<Tab>('home')
  const [unitId, setUnitId] = useState<number | null>(null)
  const [bid, setBid] = useState<string | null>(getBuildingId())

  useEffect(() => {
    const h = () => { qc.clear(); setAuthed(false); setUnitId(null) }
    window.addEventListener('rentroll:logout', h)
    return () => window.removeEventListener('rentroll:logout', h)
  }, [qc])

  // an admin account never uses the landlord app: send it to the admin console
  const me = useQuery({ queryKey: ['me'], queryFn: () => api<{ is_admin: boolean }>('/auth/me'), enabled: authed, staleTime: 5 * 60_000 })
  useEffect(() => { if (me.data?.is_admin) adoptAdminSession(getToken()!) }, [me.data])
  const props = useQuery({ queryKey: ['buildings'], queryFn: () => api<{ current: number; buildings: PropertyRow[] }>('/buildings'), enabled: authed && me.data?.is_admin === false })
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
  const b = useQuery({ queryKey: ['building'], queryFn: () => api<BuildingResponse>('/building'), enabled: authed && me.data?.is_admin === false })
  useEffect(() => { if (authed) pageview(tab) }, [tab, authed])
  useEffect(() => { document.body.classList.toggle('panel-open', unitId !== null) }, [unitId])

  if (!authed) return <Landing onDone={() => setAuthed(true)} />
  if (!me.data || me.data.is_admin) return <div className="spinner">Loading…</div>
  const openUnit = (id: number | null) => setUnitId(id)
  const goTab = (t: Tab) => { setUnitId(null); setTab(t) } // the unit panel belongs to the page it was opened from

  return (
    <div className={'app' + (unitId ? ' with-panel' : '')}>
      <header className="topbar">
        <div className="brand"><button className="logo-btn" aria-label="Go to the building view" onClick={() => { setTab('home'); setUnitId(null); window.scrollTo({ top: 0, behavior: 'smooth' }) }}><span className="logo">▦</span></button>
          <div className="switcher">
            <select aria-label="Property" value={bid ?? props.data?.current ?? ''} onChange={(e) => e.target.value === 'add' ? goTab('properties') : switchTo(Number(e.target.value))}>
              {(props.data?.buildings ?? []).map((p) => <option key={p.id} value={p.id}>{p.name}{p.location ? ` · ${p.location}` : ''}</option>)}
              <option value="add">⊕ All properties / add…</option>
            </select>
          </div>
        </div>
        <nav className="tabs" aria-label="Main">
          {TABS.map(([t, label, icon]) => <button key={t} className={tab === t ? 'on' : ''} onClick={() => goTab(t)}><span aria-hidden>{icon}</span>{label}</button>)}
        </nav>
      </header>
      <main className="main" key={bid ?? 'default'}>
        {tab === 'home' && <Home selectedId={unitId} onSelect={openUnit} />}
        {tab === 'bills' && <BillsPage onOpenUnit={openUnit} />}
        {tab === 'tenants' && <TenantsPage onOpenUnit={openUnit} />}
        {tab === 'properties' && <PropertiesPage onSwitch={switchTo} />}
        {tab === 'settings' && <SettingsPage onLogout={signOut} onPropertyDeleted={() => { const other = props.data?.buildings.find((x) => String(x.id) !== bid); qc.invalidateQueries({ queryKey: ['buildings'] }); if (other) switchTo(other.id) }} />}
      </main>
      {unitId !== null && (
        <>
          <div className="scrim" onClick={() => setUnitId(null)} />
          <UnitPanel key={unitId} unitId={unitId} onClose={() => setUnitId(null)} onOpen={setUnitId} />
        </>
      )}
    </div>
  )
}
