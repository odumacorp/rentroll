import { useRef, useState } from 'react'
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import { api } from '../api'
import type { BuildingResponse, Side } from '../types'
import { type BlueprintOptions, type Loaded, analyseBlueprint, blankPlan, loadBlueprint, sampleBlueprintCanvas } from '../blueprint'
import { type Design, type Palette, PRESETS, SIDES, SIDE_NAME, activeSides, arrangeWings, withBlanks } from '../design'
import { floorName } from '../util'
import { Building3D, webglAvailable } from './Building3D'
import { ErrorBox, Field, Modal, useToast } from './ui'
import { PlanEditor } from './PlanEditor'
import { UnitTypeSelect } from './UnitTypeSelect'
import { AddAtSpotModal } from './UnitForms'
import { DESIGN_STEPS, Tutorial } from './Tutorial'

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
  const perFloor = Math.max(0, ...Object.values(withBlanks(q.data?.units ?? [], q.data?.blanks).reduce<Record<number, number>>((a, u) => ({ ...a, [u.floor]: (a[u.floor] ?? 0) + 1 }), {})))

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

function AddUnits({ draft, picked, onToggleSide, marked, setMarked }: { draft: Design; picked: Side[]; onToggleSide: (s: Side) => void; marked: ReadonlySet<number>; setMarked: (m: ReadonlySet<number>) => void }) {
  const qc = useQueryClient(), toast = useToast()
  const q = useQuery({ queryKey: ['building'], queryFn: () => api<BuildingResponse>('/building') })
  const slots = withBlanks(q.data?.units ?? [], q.data?.blanks)
  const floors = [...new Set(slots.map((u) => u.floor))].sort((a, b) => a - b)
  const top = floors.length ? Math.max(...floors) : 0
  const [kind, setKind] = useState<'apartment' | 'shop'>('apartment')
  const [count, setCount] = useState('1')
  const [chosenFloors, setFloors] = useState<number[] | null>(null)
  const [type, setType] = useState('1BR')
  const [perSide, setPerSide] = useState<Partial<Record<Side, string>>>({})
  const onFloors = [...(chosenFloors ?? [kind === 'shop' ? 0 : top])].sort((a, b) => a - b)
  // existing floors, the ground floor, and one new floor above the highest picked so several can be stacked
  const options = [...new Set([0, ...floors, ...onFloors, Math.max(top, ...onFloors) + 1])].filter((f) => f <= 40).sort((a, b) => a - b)
  const toggleFloor = (f: number) => {
    if (!onFloors.includes(f)) setFloors([...onFloors, f])
    else if (onFloors.length > 1) setFloors(onFloors.filter((x) => x !== f)) // always keep one
  }
  const floorList = onFloors.map(floorName).join(', ')
  const wings = draft.template === 'wings'
  const chosen = wings ? SIDES.filter((s) => picked.includes(s)) : []
  const arranged = arrangeWings(slots, activeSides(draft))
  const num = (v: string) => Math.max(1, Math.min(30, Math.floor(Number(v)) || 1))
  const batches: { wing: Side | null; count: number }[] = chosen.length ? chosen.map((s) => ({ wing: s, count: num(perSide[s] ?? '1') })) : [{ wing: null, count: num(count) }]
  const total = batches.reduce((n, b) => n + b.count, 0) * onFloors.length
  const room = 300 - (q.data?.units.length ?? 0) // checked up front so a big add doesn't stop half way
  const [undoable, setUndoable] = useState<{ ids: number[]; noSpot: number[]; labels: string[] }[]>([]) // adds made while this dialog is open
  const add = useMutation({
    mutationFn: async () => {
      const created: string[] = []
      const step = { ids: [] as number[], noSpot: [] as number[], labels: created }
      try {
      for (const fl of onFloors) for (const b of batches) {
        // build into blank spots first: on the chosen side, or anywhere on the floor when automatic
        const here = b.wing ? arranged[b.wing].get(fl) ?? [] : slots.filter((u) => u.floor === fl)
        const fill = here.filter((u) => u.blank).slice(0, b.count).map((u) => -u.id)
        const r = await api<{ created: string[]; filled: string[]; units: { id: number; label: string }[] }>('/units', { body: { kind, floor: fl, type: kind === 'shop' ? 'Shop' : type.trim() || '1BR', fill, ...b } })
        for (const label of r.created) {
          const id = r.units.find((u) => u.label === label)!.id
          created.push(label); step.ids.push(id)
          if (!r.filled.includes(label)) step.noSpot.push(id)
        }
      }
      } finally { if (step.ids.length) setUndoable((h) => [...h, step]) } // a partial add can be undone too
      return created
    },
    onSuccess: (created) => toast(`Added ${created.join(', ')}`),
    onSettled: () => qc.invalidateQueries(), // a later side can fail after earlier ones were added
  })
  const report = (r: { deleted: string[]; kept: string[] }) => {
    if (r.deleted.length) toast(`Removed ${r.deleted.join(', ')}`)
    if (r.kept.length) toast(`Kept ${r.kept.join(', ')}: they have a tenant or a balance`, 'err')
  }
  const last = undoable[undoable.length - 1]
  const undo = useMutation({
    mutationFn: () => {
      const here = new Set(q.data?.units.map((u) => u.id)) // skip any already deleted another way
      const ids = last.ids.filter((id) => here.has(id))
      return ids.length ? api<{ deleted: string[]; kept: string[] }>('/units/delete', { body: { ids, no_spot: last.noSpot } }) : Promise.resolve({ deleted: [], kept: [] })
    },
    onSuccess: (r) => { setUndoable((h) => h.slice(0, -1)); report(r); qc.invalidateQueries() },
  })
  const onSelected = (q.data?.units ?? []).filter((u) => onFloors.includes(u.floor))
  const clearable = onSelected.filter((u) => u.status === 'vacant' && !(u.balance > 0))
  const blanksHere = (q.data?.blanks ?? []).filter((x) => onFloors.includes(x.floor)).length
  const reset = useMutation({
    mutationFn: () => api<{ deleted: string[]; kept: string[] }>('/floors/reset', { body: { floors: onFloors } }),
    onSuccess: (r) => { setUndoable([]); setFloors(onFloors); report(r); qc.invalidateQueries() },
  })
  // hand-picked units, from the list below or by tapping them in the preview
  const [leaveSpots, setLeaveSpots] = useState(true)
  const isFree = (u: { status: string; balance: number }) => u.status === 'vacant' && !(u.balance > 0)
  const chosenUnits = (q.data?.units ?? []).filter((u) => marked.has(u.id) && isFree(u))
  const listed = floors.filter((f) => onFloors.includes(f))
  const toggleUnit = (id: number) => { const next = new Set(marked); if (!next.delete(id)) next.add(id); setMarked(next) }
  const removePicked = useMutation({
    mutationFn: () => {
      const ids = chosenUnits.map((u) => u.id)
      return api<{ deleted: string[]; kept: string[] }>('/units/delete', { body: { ids, no_spot: leaveSpots ? [] : ids } })
    },
    onSuccess: (r) => { setMarked(new Set()); setUndoable([]); report(r); qc.invalidateQueries() },
  })
  const confirmPicked = () => {
    const n = chosenUnits.length
    if (confirm(`Delete ${n} unit${n === 1 ? '' : 's'} (${chosenUnits.map((u) => u.label).join(', ')})?\n\nTenant and billing records are kept. This cannot be undone.`)) removePicked.mutate()
  }
  const startAgain = () => {
    const keeping = onSelected.length - clearable.length
    const names = clearable.map((u) => u.label).join(', ')
    if (confirm(`Start again on ${floorList}?\n\n${clearable.length ? `Removes ${clearable.length} vacant unit${clearable.length === 1 ? '' : 's'} (${names}) with their details.` : 'Removes the blank spots.'}${keeping ? `\n${keeping} occupied or owing unit${keeping === 1 ? ' stays' : 's stay'}.` : ''}\nTenant and billing records are kept. This cannot be undone.`)) reset.mutate()
  }
  return (
    <div>
      <div className="seg wide">
        <button type="button" className={kind === 'apartment' ? 'on' : ''} onClick={() => { setKind('apartment'); setFloors(null) }}>Apartments</button>
        <button type="button" className={kind === 'shop' ? 'on' : ''} onClick={() => { setKind('shop'); setFloors(null) }}>Shops</button>
      </div>
      {wings && (
        <>
          <p className="small">Tap the side or sides to add to. The number is how many units that side has on {floorList}.</p>
          <div className="compass" role="group" aria-label="Wings to add units to">
            {SIDES.map((s) => (
              <button key={s} type="button" className={`side-${s}` + (picked.includes(s) ? ' on' : '')} aria-pressed={picked.includes(s)} onClick={() => onToggleSide(s)}>
                {SIDE_NAME[s]}<small>{draft.sides[s] ? `${onFloors.reduce((n, f) => n + (arranged[s].get(f)?.filter((u) => !u.blank).length ?? 0), 0)} here` : 'no building'}</small>
              </button>
            ))}
            <span className="compass-mid">✦</span>
          </div>
          <p className="muted small">{chosen.length ? 'Picking a side with no building adds that wing. Press “Save design” to keep it.' : 'No side picked: units are placed automatically.'}</p>
        </>
      )}
      <div className="floor-pick" role="group" aria-label="Floors to add to">
        <div className="floor-head">
          <b>Floors</b>
          {floors.length > 1 && <button type="button" className="link" onClick={() => setFloors(floors)}>Select all</button>}
          {onFloors.length > 1 && <button type="button" className="link" onClick={() => setFloors(null)}>Reset</button>}
        </div>
        {options.map((f) => (
          <button key={f} type="button" className={onFloors.includes(f) ? 'on' : ''} aria-pressed={onFloors.includes(f)} onClick={() => toggleFloor(f)}>
            {floorName(f)}{!floors.includes(f) && <small> new</small>}
          </button>
        ))}
      </div>
      <div className="grid2">
        {chosen.length ? chosen.map((s) => (
          <Field key={s} label={`How many · ${SIDE_NAME[s]}`}><input inputMode="numeric" value={perSide[s] ?? '1'} onChange={(e) => setPerSide({ ...perSide, [s]: e.target.value })} /></Field>
        )) : <Field label="How many"><input inputMode="numeric" value={count} onChange={(e) => setCount(e.target.value)} /></Field>}
        {kind === 'apartment' && <Field label="Type"><UnitTypeSelect value={type} onChange={setType} /></Field>}
      </div>
      {onFloors.length > 1 && <p className="small">The numbers are per floor: {total} units across {onFloors.length} floors.</p>}
      {total > room && <div className="warn">A building can have at most 300 units. There is room for {room} more.</div>}
      <button className="btn" disabled={add.isPending || total > room} onClick={() => add.mutate()}>{add.isPending ? 'Adding…' : `+ Add ${total} ${kind === 'shop' ? 'shop' : 'apartment'}${total > 1 ? 's' : ''}`}</button>
      <p className="muted small">New units appear straight away as vacant. Assign tenants from their panel.</p>
      <ErrorBox error={add.error ?? undo.error ?? reset.error ?? removePicked.error} />

      <h4>Fix a mistake</h4>
      <p className="small">Pick units to delete: tap them here or in the 3D preview. The list shows the floors selected above.</p>
      {listed.map((f) => {
        const here = (q.data?.units ?? []).filter((u) => u.floor === f).sort((a, b) => a.position - b.position)
        const free = here.filter(isFree)
        if (!here.length) return null
        return (
          <div key={f} className="floor-pick" role="group" aria-label={`Units on ${floorName(f)}`}>
            <div className="floor-head">
              <b>{floorName(f)}</b>
              {free.length > 0 && <button type="button" className="link" onClick={() => setMarked(new Set([...marked, ...free.map((u) => u.id)]))}>Select vacant</button>}
            </div>
            {here.map((u) => (
              <button key={u.id} type="button" className={marked.has(u.id) && isFree(u) ? 'on' : ''} aria-pressed={marked.has(u.id)} disabled={!isFree(u)} title={isFree(u) ? undefined : 'Has a tenant or a balance'} onClick={() => toggleUnit(u.id)}>{u.label}</button>
            ))}
          </div>
        )
      })}
      <label className="check"><input type="checkbox" checked={leaveSpots} onChange={(e) => setLeaveSpots(e.target.checked)} /> Leave an empty spot (+) where each unit was</label>
      <div className="row">
        <button type="button" className="btn ghost danger" disabled={!chosenUnits.length || removePicked.isPending} onClick={confirmPicked}>Delete selected{chosenUnits.length ? ` (${chosenUnits.length})` : ''}</button>
        {marked.size > 0 && <button type="button" className="btn ghost" onClick={() => setMarked(new Set())}>Clear selection</button>}
      </div>
      <div className="row">
        <button type="button" className="btn" disabled={!last || undo.isPending || add.isPending} onClick={() => undo.mutate()}>↶ Undo last add{last ? ` (${last.ids.length})` : ''}</button>
        <button type="button" className="btn ghost danger" disabled={(!clearable.length && !blanksHere) || reset.isPending || add.isPending} onClick={startAgain}>Start again on {onFloors.length === 1 ? floorName(onFloors[0]) : `${onFloors.length} floors`}</button>
      </div>
      <p className="muted small">{last ? `Last add: ${last.labels.join(', ')}. ` : ''}“Start again” clears the vacant units on the floors selected above ({clearable.length} now). Occupied units are never removed.</p>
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
  const [picked, setPicked] = useState<Side[]>([])
  const [marked, setMarked] = useState<ReadonlySet<number>>(new Set()) // units picked for deletion
  const [tour, setTour] = useState(false)
  const [spot, setSpot] = useState<{ id: number; floor: number } | null>(null) // blank spot being built into
  const tapUnit = (id: number) => {
    if (id < 0) return setSpot(q.data?.blanks.find((x) => x.id === -id) ?? null)
    const u = q.data?.units.find((x) => x.id === id)
    if (!u) return
    if (u.status !== 'vacant' || u.balance > 0) return toast(`${u.label} has a tenant or a balance, so it can't be deleted`, 'err')
    const next = new Set(marked)
    if (!next.delete(id)) next.add(id)
    setMarked(next)
  }
  const toggleSide = (s: Side) => {
    if (picked.includes(s)) return setPicked(picked.filter((x) => x !== s))
    setPicked([...picked, s])
    if (!draft.sides[s]) set({ sides: { ...draft.sides, [s]: true } })
  }
  const save = useMutation({
    mutationFn: () => api('/building/design', { method: 'PUT', body: { design: draft } }),
    onSuccess: () => { qc.invalidateQueries({ queryKey: ['building'] }); toast('Plot design saved'); onClose() },
  })
  const pick = (id: string) => {
    setPicked([])
    const p = PRESETS.find((x) => x.id === id)!.make()
    setDraft({ ...p, blueprint: p.template === 'blueprint' ? draft.blueprint ?? null : null, palette: p.template === 'stack' ? draft.palette : p.palette })
  }
  const ready = draft.template !== 'blueprint' || !!draft.blueprint?.rooms.length
  const units = withBlanks(q.data?.units ?? [], q.data?.blanks)

  return (
    <>
    <Modal title="Design your plot" onClose={spot ? () => {} : onClose} wide xl footer={
      <>
        <span className="muted small foot-note">Changes are previewed live. Nothing changes for tenants or bills.</span>
        <button className="btn" onClick={onClose}>Cancel</button>
        <button className="btn primary" data-tour="save" disabled={!ready || save.isPending} onClick={() => save.mutate()}>{save.isPending ? 'Saving…' : 'Save design'}</button>
      </>
    }>
      <div className="designer">
        <div className="designer-preview" data-tour="preview">
          {gl && !failed ? <Building3D key={draft.template} units={units} design={draft} selectedId={null} onSelect={tapUnit} marked={marked.size ? marked : undefined} wingTags={picked} onFail={(w) => setFailed(w ?? 'unknown error')} compact /> : <div className="card muted">3D preview couldn't start{failed ? ` (${failed})` : ''}. You can still choose a style and save it.</div>}
        </div>
        <div className="designer-controls">
          <div style={{ display: 'flex', justifyContent: 'flex-end' }}><button type="button" className="btn ghost sm" onClick={() => setTour(true)}>▶ Tutorial</button></div>
          <h4>1 · Choose a style</h4>
          <div className="presets-grid" data-tour="styles">
            {PRESETS.map((p) => (
              <button key={p.id} type="button" className={'preset' + (draft.preset === p.id ? ' on' : '')} onClick={() => pick(p.id)}>
                <Schematic id={p.id} /><b>{p.name}</b><small>{p.blurb}</small>
              </button>
            ))}
          </div>

          {draft.template === 'wings' && (
            <>
              <h4>2 · Shape the plot</h4>
              <div className="compass" role="group" aria-label="Sides with buildings" data-tour="plot">
                {SIDES.map((s) => (
                  <button key={s} type="button" className={`side-${s}` + (draft.sides[s] ? ' on' : '')} aria-pressed={draft.sides[s]} onClick={() => { set({ sides: { ...draft.sides, [s]: !draft.sides[s] } }); if (draft.sides[s]) setPicked(picked.filter((x) => x !== s)) }}>{SIDE_NAME[s]}</button>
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
                  <div className="swatches" data-tour="finish">
                    {PALETTES.map(([id, name, c]) => <button key={id} type="button" className={draft.palette === id ? 'on' : ''} onClick={() => set({ palette: id })}><i style={{ background: c }} />{name}</button>)}
                  </div>
                  <label className="check"><input type="checkbox" checked={draft.balconies} onChange={(e) => set({ balconies: e.target.checked })} /> Balconies <span className="muted small">(each unit can override this under Edit unit)</span></label>
                  <label className="check"><input type="checkbox" checked={draft.roofFeatures} onChange={(e) => set({ roofFeatures: e.target.checked })} /> Lift tower & roof frame</label>
                  <label className="check"><input type="checkbox" checked={draft.wall} onChange={(e) => set({ wall: e.target.checked })} /> Boundary fence & gate</label>
                  {draft.wall && <Field label="Boundary type"><select value={draft.fence ?? 'wire'} onChange={(e) => set({ fence: e.target.value as 'wire' | 'wall' })}><option value="wire">Wire fence</option><option value="wall">Masonry wall</option></select></Field>}
                  <label className="check"><input type="checkbox" checked={draft.garden} onChange={(e) => set({ garden: e.target.checked })} /> Garden courtyard</label>
                  <p className="muted small">Ground floors with no units become open parking (pilotis). Units of type “Shop” get a storefront and awning.</p>
                </>
              )}
              {draft.template === 'stack' && <p className="muted small">The classic view needs no extra settings.</p>}
            </>
          )}

          <div data-tour="add">
            <h4>Add apartments & shops</h4>
            <AddUnits draft={draft} picked={picked} onToggleSide={toggleSide} marked={marked} setMarked={setMarked} />
          </div>
        </div>
      </div>
      <ErrorBox error={save.error} />
    </Modal>
    {tour && <Tutorial steps={DESIGN_STEPS} onClose={() => setTour(false)} />}
    {spot && <AddAtSpotModal spot={spot} onClose={() => setSpot(null)} onAdded={() => {}} />}
    </>
  )
}
