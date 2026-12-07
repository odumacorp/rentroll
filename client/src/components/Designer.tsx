import { useRef, useState } from 'react'
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import { api } from '../api'
import type { BuildingResponse, Side } from '../types'
import { type BlueprintOptions, type Loaded, analyseBlueprint, blankPlan, loadBlueprint, sampleBlueprintCanvas } from '../blueprint'
import { type Design, type Palette, PRESETS, SIDES, SIDE_NAME } from '../design'
import { floorName } from '../util'
import { Building3D, webglAvailable } from './Building3D'
import { ErrorBox, Field, Modal, useToast } from './ui'
import { PlanEditor } from './PlanEditor'
import { UnitTypeSelect } from './UnitTypeSelect'

const PALETTES: [Palette, string, string][] = [['brick', 'Brick & white', '#a9482f'], ['white', 'All white', '#f2f0eb'], ['sand', 'Sandstone', '#d8c19c'], ['slate', 'Slate grey', '#59636f']]

function Schematic({ id }: { id: string }) {
  const f = '#94a3b8', a = '#0f766e'
  const r = (x: number, y: number, w: number, h: number, c = f) => <rect x={x} y={y} width={w} height={h} rx={2} fill={c} />
  return (
    <svg viewBox="0 0 56 44" width="56" height="44" aria-hidden>
      {id === 'courtyard' && <>{r(4, 4, 48, 8, a)}{r(4, 32, 48, 8, a)}{r(4, 12, 8, 20, a)}{r(44, 12, 8, 20, a)}</>}
      {id === 'u' && <>{r(4, 4, 48, 8, a)}{r(4, 12, 8, 28, a)}{r(44, 12, 8, 28, a)}</>}
      {id === 'l' && <>{r(4, 4, 48, 8, a)}{r(44, 12, 8, 28, a)}</>}
      {id === 'twin' && <>{r(4, 6, 48, 9, a)}{r(4, 29, 48, 9, a)}</>}
      {id === 'single' && <>{r(4, 6, 48, 11, a)}{r(4, 27, 48, 11, '#e2e8f0')}</>}
      {id === 'stack' && <>{[0, 1, 2].map((i) => [0, 1, 2, 3].map((j) => r(6 + j * 12, 6 + i * 12, 10, 9, a)))}</>}
      {id === 'blueprint' && <><rect x="5" y="5" width="46" height="34" fill="none" stroke={a} strokeWidth="3" /><path d="M5 20H44M24 5V20M24 28V39M38 28V39" stroke={a} strokeWidth="2.5" fill="none" /></>}
    </svg>
  )
}

function BlueprintEditor({ draft, setDraft }: { draft: Design; setDraft: (d: Design) => void }) {
  const toast = useToast()
  const q = useQuery({ queryKey: ['building'], queryFn: () => api<BuildingResponse>('/building') })
  const loaded = useRef<Loaded | null>(null)
  const edited = useRef(false)
  const [opts, setOpts] = useState<BlueprintOptions>({ threshold: null, invert: false, close: 3 })
  const [sel, setSel] = useState<number | null>(null)
  const [busy, setBusy] = useState(false)
  const [drawn, setDrawn] = useState(false) // walls changed by hand since the last trace
  const [plan, setPlan] = useState(0) // bumps for a new plan, so the editor drops its undo history
  const bp = draft.blueprint
  const perFloor = Math.max(0, ...Object.values((q.data?.units ?? []).reduce<Record<number, number>>((a, u) => ({ ...a, [u.floor]: (a[u.floor] ?? 0) + 1 }), {})))

  const run = (o: BlueprintOptions) => {
    if (!loaded.current) return
    const { data } = analyseBlueprint(loaded.current, o, edited.current ? bp : null)
    setDraft({ ...draft, blueprint: data })
  }
  const take = async (src: File | HTMLCanvasElement) => {
    setBusy(true)
    try { loaded.current = await loadBlueprint(src); edited.current = false; setDrawn(false); setPlan((n) => n + 1); setSel(null); run(opts) } catch { toast('Could not read that image. Use a PNG or JPG.', 'err') } finally { setBusy(false) }
  }
  const change = (p: Partial<BlueprintOptions>) => { const o = { ...opts, ...p }; setOpts(o); run(o) }
  const setSlot = (id: number, slot: number) => {
    if (!bp) return
    edited.current = true
    setDraft({ ...draft, blueprint: { ...bp, rooms: bp.rooms.map((r) => (r.id === id ? { ...r, slot } : r)) } })
  }
  const room = bp?.rooms.find((r) => r.id === sel)
  const slots = Math.max(perFloor, bp?.rooms.length ?? 0, ...(bp?.rooms.map((r) => r.slot + 1) ?? []))
  const startBlank = () => {
    if (bp?.walls.length && !confirm('Replace the current plan with an empty one?')) return
    loaded.current = null; edited.current = false; setDrawn(false); setPlan((n) => n + 1); setSel(null)
    setDraft({ ...draft, blueprint: blankPlan() })
  }
  const retrace = () => { setDrawn(false); setPlan((n) => n + 1); setSel(null); edited.current = false; run(opts) }

  return (
    <div className="bp-editor">
      <p className="muted small">Upload a floor-plan image (PNG/JPG, dark walls on a light background work best). The app traces the walls, builds them in 3D and turns each enclosed room into a unit. You can also draw the walls yourself, or fix the traced ones. The same plan is repeated on every floor.</p>
      <div className="row">
        <label className="btn">{busy ? 'Reading…' : 'Upload blueprint'}<input type="file" accept="image/*" hidden onChange={(e) => { const f = e.target.files?.[0]; if (f) take(f); e.target.value = '' }} /></label>
        <button className="btn ghost" type="button" onClick={() => take(sampleBlueprintCanvas())}>Try a sample plan</button>
        <button className="btn ghost" type="button" onClick={startBlank}>Draw it myself</button>
      </div>
      {bp && (
        <>
          <PlanEditor key={plan} bp={bp} selected={sel} onSelect={setSel} onWalls={(next) => { edited.current = true; setDrawn(true); setSel(null); setDraft({ ...draft, blueprint: next }) }} />
          <p className="small"><b>{bp.rooms.filter((r) => r.slot >= 0).length}</b> unit rooms found{bp.rooms.some((r) => r.slot < 0) ? `, ${bp.rooms.filter((r) => r.slot < 0).length} common area` : ''}. Floors have up to <b>{perFloor}</b> units; room number N is used for the Nth unit on each floor.</p>
          {room ? (
            <Field label={`Selected room → unit slot`}>
              <select value={room.slot} onChange={(e) => setSlot(room.id, Number(e.target.value))}>
                <option value={-1}>Common area (corridor, stairs)</option>
                {Array.from({ length: slots }, (_, i) => <option key={i} value={i}>Unit #{i + 1}</option>)}
              </select>
            </Field>
          ) : <p className="muted small">Tap a room on the plan to change which unit it is.</p>}
          {drawn && loaded.current ? <button type="button" className="link" onClick={retrace}>Discard my wall edits and trace the image again</button> : loaded.current ? (
            <div className="grid2">
              <Field label={`Wall darkness cut-off ${opts.threshold ?? 'auto'}`}><input type="range" min={20} max={235} value={opts.threshold ?? loaded.current.autoThreshold} onChange={(e) => change({ threshold: Number(e.target.value) })} /></Field>
              <Field label={`Close door gaps: ${opts.close}`}><input type="range" min={0} max={8} value={opts.close} onChange={(e) => change({ close: Number(e.target.value) })} /></Field>
              <label className="check"><input type="checkbox" checked={opts.invert} onChange={(e) => change({ invert: e.target.checked })} /> Light lines on dark background</label>
            </div>
          ) : null}
          {bp.rooms.length === 0 && <div className="warn">No closed rooms yet. Draw walls that meet to enclose a space, or adjust the tracing settings.</div>}
        </>
      )}
    </div>
  )
}

function AddUnits() {
  const qc = useQueryClient(), toast = useToast()
  const q = useQuery({ queryKey: ['building'], queryFn: () => api<BuildingResponse>('/building') })
  const floors = [...new Set((q.data?.units ?? []).map((u) => u.floor))].sort((a, b) => a - b)
  const top = floors.length ? Math.max(...floors) : 0
  const [kind, setKind] = useState<'apartment' | 'shop'>('apartment')
  const [count, setCount] = useState('1')
  const [floor, setFloor] = useState<number | null>(null)
  const [type, setType] = useState('1BR')
  const [wing, setWing] = useState<'' | Side>('')
  const fl = floor ?? (kind === 'shop' ? 0 : top)
  const add = useMutation({
    mutationFn: () => api<{ created: string[] }>('/units', { body: { kind, count: Math.max(1, Math.min(30, Number(count) || 1)), floor: fl, type: kind === 'shop' ? 'Shop' : type.trim() || '1BR', wing: wing || null } }),
    onSuccess: (r) => { qc.invalidateQueries(); toast(`Added ${r.created.join(', ')}`) },
  })
  return (
    <div>
      <div className="seg wide">
        <button type="button" className={kind === 'apartment' ? 'on' : ''} onClick={() => { setKind('apartment'); setFloor(null) }}>Apartments</button>
        <button type="button" className={kind === 'shop' ? 'on' : ''} onClick={() => { setKind('shop'); setFloor(null) }}>Shops</button>
      </div>
      <div className="grid2">
        <Field label="How many"><input inputMode="numeric" value={count} onChange={(e) => setCount(e.target.value)} /></Field>
        <Field label="Floor">
          <select value={fl} onChange={(e) => setFloor(Number(e.target.value))}>
            {floors.map((f) => <option key={f} value={f}>{floorName(f)}</option>)}
            {!floors.includes(top + 1) && <option value={top + 1}>New floor on top ({floorName(top + 1)})</option>}
            {!floors.includes(0) && <option value={0}>Ground floor (new)</option>}
          </select>
        </Field>
        {kind === 'apartment' && <Field label="Type"><UnitTypeSelect value={type} onChange={setType} /></Field>}
        <Field label="Wing" hint="For multi-side styles"><select value={wing} onChange={(e) => setWing(e.target.value as any)}><option value="">Automatic</option>{SIDES.map((s) => <option key={s} value={s}>{SIDE_NAME[s]}</option>)}</select></Field>
      </div>
      <button className="btn" disabled={add.isPending} onClick={() => add.mutate()}>{add.isPending ? 'Adding…' : `+ Add ${kind === 'shop' ? 'shop' : 'apartment'}${Number(count) > 1 ? 's' : ''}`}</button>
      <p className="muted small">New units appear straight away as vacant. Assign tenants from their panel.</p>
      <ErrorBox error={add.error} />
    </div>
  )
}

export function Designer({ initial, onClose }: { initial: Design; onClose: () => void }) {
  const qc = useQueryClient(), toast = useToast()
  const q = useQuery({ queryKey: ['building'], queryFn: () => api<BuildingResponse>('/building') })
  const [draft, setDraft] = useState<Design>(initial)
  const gl = webglAvailable()
  const [failed, setFailed] = useState<string | false>(false)
  const set = (p: Partial<Design>) => setDraft({ ...draft, ...p })
  const save = useMutation({
    mutationFn: () => api('/building/design', { method: 'PUT', body: { design: draft } }),
    onSuccess: () => { qc.invalidateQueries({ queryKey: ['building'] }); toast('Plot design saved'); onClose() },
  })
  const pick = (id: string) => {
    const p = PRESETS.find((x) => x.id === id)!.make()
    setDraft({ ...p, blueprint: p.template === 'blueprint' ? draft.blueprint ?? null : null, palette: p.template === 'stack' ? draft.palette : p.palette })
  }
  const ready = draft.template !== 'blueprint' || !!draft.blueprint?.rooms.length
  const units = q.data?.units ?? []

  return (
    <Modal title="Design your plot" onClose={onClose} wide xl footer={
      <>
        <span className="muted small foot-note">Changes are previewed live. Nothing changes for tenants or bills.</span>
        <button className="btn" onClick={onClose}>Cancel</button>
        <button className="btn primary" disabled={!ready || save.isPending} onClick={() => save.mutate()}>{save.isPending ? 'Saving…' : 'Save design'}</button>
      </>
    }>
      <div className="designer">
        <div className="designer-preview">
          {gl && !failed ? <Building3D key={draft.template} units={units} design={draft} selectedId={null} onSelect={() => {}} onFail={(w) => setFailed(w ?? 'unknown error')} compact /> : <div className="card muted">3D preview couldn't start{failed ? ` (${failed})` : ''}. You can still choose a style and save it.</div>}
        </div>
        <div className="designer-controls">
          <h4>1 · Choose a style</h4>
          <div className="presets-grid">
            {PRESETS.map((p) => (
              <button key={p.id} type="button" className={'preset' + (draft.preset === p.id ? ' on' : '')} onClick={() => pick(p.id)}>
                <Schematic id={p.id} /><b>{p.name}</b><small>{p.blurb}</small>
              </button>
            ))}
          </div>

          {draft.template === 'wings' && (
            <>
              <h4>2 · Shape the plot</h4>
              <div className="compass" role="group" aria-label="Sides with buildings">
                {SIDES.map((s) => (
                  <button key={s} type="button" className={`side-${s}` + (draft.sides[s] ? ' on' : '')} aria-pressed={draft.sides[s]} onClick={() => set({ sides: { ...draft.sides, [s]: !draft.sides[s] } })}>{SIDE_NAME[s]}</button>
                ))}
                <span className="compass-mid">plot</span>
              </div>
              <p className="muted small">Pick which sides of the plot have buildings. Units are spread across the wings floor by floor. Pin a unit to a wing from its Edit screen.</p>
              <div className="grid2">
                <Field label="Gate on"><select value={draft.gate} onChange={(e) => set({ gate: e.target.value as Side })}>{SIDES.map((s) => <option key={s} value={s}>{SIDE_NAME[s]} side</option>)}</select></Field>
                <Field label="Courtyard size"><input type="range" min={0} max={10} value={draft.extra} onChange={(e) => set({ extra: Number(e.target.value) })} /></Field>
              </div>
            </>
          )}

          {draft.template === 'blueprint' && (<><h4>2 · Blueprint</h4><BlueprintEditor draft={draft} setDraft={setDraft} /></>)}

          {draft.template !== 'blueprint' && (
            <>
              <h4>{draft.template === 'wings' ? '3 · Look & finish' : '2 · Look & finish'}</h4>
              {draft.template === 'wings' && (
                <>
                  <div className="swatches">
                    {PALETTES.map(([id, name, c]) => <button key={id} type="button" className={draft.palette === id ? 'on' : ''} onClick={() => set({ palette: id })}><i style={{ background: c }} />{name}</button>)}
                  </div>
                  <label className="check"><input type="checkbox" checked={draft.balconies} onChange={(e) => set({ balconies: e.target.checked })} /> Balconies</label>
                  <label className="check"><input type="checkbox" checked={draft.roofFeatures} onChange={(e) => set({ roofFeatures: e.target.checked })} /> Lift tower & roof frame</label>
                  <label className="check"><input type="checkbox" checked={draft.wall} onChange={(e) => set({ wall: e.target.checked })} /> Compound wall & gate</label>
                  <label className="check"><input type="checkbox" checked={draft.garden} onChange={(e) => set({ garden: e.target.checked })} /> Garden courtyard</label>
                  <p className="muted small">Ground floors with no units become open parking (pilotis). Units of type “Shop” get a storefront and awning.</p>
                </>
              )}
              {draft.template === 'stack' && <p className="muted small">The classic view needs no extra settings.</p>}
            </>
          )}

          <h4>Add apartments & shops</h4>
          <AddUnits />
        </div>
      </div>
      <ErrorBox error={save.error} />
    </Modal>
  )
}
