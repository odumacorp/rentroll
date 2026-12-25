import { Component, useEffect, useMemo, useRef, useState, type ReactNode } from 'react'
import { Canvas, useFrame, useThree } from '@react-three/fiber'
import { Html, OrbitControls, RoundedBox } from '@react-three/drei'
import * as THREE from 'three'
import type { Side, UnitSummaryRow } from '../types'
import { type Design, PRESETS, SIDES, SIDE_NAME } from '../design'
import { STATUS_COLOR, floorName } from '../util'
import { type WallMode, WALL_MODES, labelTexture } from './three-common'
import { AddSpot } from './AddSpot'
import { TypeTag } from './TypeTag'
import { drawnWidth } from '../sizes'
import { WingsScene, wingsExtent } from './Wings3D'
import { BlueprintScene, blueprintExtent } from './Blueprint3D'

const D = 2.2, H = 1.3, GAP = 0.18, FLOOR_H = 1.75, SLAB = 0.14

function gridFor(n: number) {
  const cols = n <= 6 ? n : Math.ceil(n / 2)
  return { cols, rows: Math.ceil(n / cols) }
}

/** Block width for a unit: a one-bedroom is the standard 2.2. */
const blockWidth = (u: UnitSummaryRow) => drawnWidth(u) * 0.85

function UnitBlock({ u, pos, h, selected, onSelect }: { u: UnitSummaryRow; pos: [number, number, number]; h: number; selected: boolean; onSelect: (id: number) => void }) {
  const [hover, setHover] = useState(false)
  const color = STATUS_COLOR[u.status]
  const W = blockWidth(u), lw = Math.min(W * 0.86, 2)
  const dark = u.status === 'occupied_billed' || u.status === 'vacant'
  const tex = useMemo(() => labelTexture(u.label, u.tenant_name?.split(' ')[0] ?? 'Vacant', dark), [u.label, u.tenant_name, dark])
  useEffect(() => () => tex.dispose(), [tex])
  return (
    <group position={pos} name={`unit-${u.id}`}>
      {selected && (
        <mesh scale={[1.07, 1.1, 1.07]}>
          <boxGeometry args={[W, h, D]} />
          <meshBasicMaterial color="#0ea5e9" side={THREE.BackSide} />
        </mesh>
      )}
      <RoundedBox
        args={[W, h, D]} radius={Math.min(0.09, h / 3)} smoothness={3}
        onClick={(e) => { e.stopPropagation(); onSelect(u.id) }}
        onPointerOver={(e) => { e.stopPropagation(); setHover(true); document.body.style.cursor = 'pointer' }}
        onPointerOut={() => { setHover(false); document.body.style.cursor = '' }}
      >
        <meshStandardMaterial color={color} emissive={color} emissiveIntensity={hover ? 0.45 : selected ? 0.25 : 0.05} roughness={0.5} />
      </RoundedBox>
      {h === H && <TypeTag type={u.type} right={W / 2 - 0.07} top={h / 2 - 0.07} z={D / 2 + 0.02} maxWidth={W * 0.6} />}
      <TypeTag type={u.type} right={W / 2 - 0.08} top={h / 2 + 0.02} z={D / 2 - 0.08} maxWidth={W * 0.7} flat />
      {h === H && (
        <mesh position={[0, 0, D / 2 + 0.012]}>
          <planeGeometry args={[lw, lw / 2]} />
          <meshBasicMaterial map={tex} transparent toneMapped={false} />
        </mesh>
      )}
      <mesh position={[0, h / 2 + 0.012, 0]} rotation={[-Math.PI / 2, 0, 0]}>
        <planeGeometry args={[lw * 0.93, (lw * 0.93) / 2]} />
        <meshBasicMaterial map={tex} transparent toneMapped={false} />
      </mesh>
    </group>
  )
}

function stackLayout(units: UnitSummaryRow[]) {
  const m = new Map<number, UnitSummaryRow[]>()
  units.forEach((u) => m.set(u.floor, [...(m.get(u.floor) ?? []), u]))
  const floors = [...m.entries()].sort((a, b) => a[0] - b[0]).map(([f, us]) => ({ floor: f, units: us.sort((a, b) => a.position - b.position) }))
  // shared columns: column j is as wide as the widest unit that sits in column j on any floor, so every floor lines up
  const colCount = Math.max(1, ...floors.map((f) => gridFor(f.units.length).cols))
  const cols: number[] = Array.from({ length: colCount }, () => 0)
  floors.forEach((f) => { const { cols: c } = gridFor(f.units.length); f.units.forEach((u, i) => { cols[i % c] = Math.max(cols[i % c], blockWidth(u)) }) })
  const colW = cols.map((x) => Math.max(x, 1.6) + GAP)
  const total = colW.reduce((n, x) => n + x, 0)
  const maxRows = Math.max(1, ...floors.map((f) => gridFor(f.units.length).rows))
  return { floors, colW, total, bw: total + 0.4, bd: maxRows * (D + GAP) + 0.4 }
}

function StackScene({ units, selectedId, onSelect, walls, maxFloor, minFloor = -Infinity, marked }: { units: UnitSummaryRow[]; selectedId: number | null; onSelect: (id: number) => void; walls: WallMode; maxFloor: number; minFloor?: number; marked?: ReadonlySet<number> }) {
  const h = walls === 'full' ? H : walls === 'low' ? 0.4 : 0.1
  const { floors, colW, total, bw, bd } = useMemo(() => stackLayout(units), [units])
  const shown = floors.filter((f) => f.floor <= maxFloor && f.floor >= minFloor)
  const roofY = Math.max(0, shown.length - 1) * FLOOR_H + H + 0.04 // underside of the roof slab, just above the top floor's blocks
  const top = roofY + SLAB
  const colX = (j: number) => -total / 2 + colW.slice(0, j).reduce((n, x) => n + x, 0) + colW[j] / 2
  return (
    <group>
      {/* plinth the building stands on */}
      <mesh position={[0, -SLAB - 0.06, 0]}><boxGeometry args={[bw + 0.7, 0.12, bd + 0.7]} /><meshStandardMaterial color="#94a3b8" roughness={0.9} /></mesh>
      {/* corner pillars so the floors read as one building */}
      {[-1, 1].flatMap((sx) => [-1, 1].map((sz) => (
        <mesh key={`${sx}${sz}`} position={[sx * (bw / 2 - 0.07), (top - SLAB) / 2, sz * (bd / 2 - 0.07)]}><boxGeometry args={[0.14, top + SLAB, 0.14]} /><meshStandardMaterial color="#cbd5e1" roughness={0.8} /></mesh>
      )))}
      {shown.map((f, fi) => {
        const { cols, rows } = gridFor(f.units.length)
        return (
          <group key={f.floor} position={[0, fi * FLOOR_H, 0]}>
            <mesh position={[0, -SLAB / 2, 0]}><boxGeometry args={[bw, SLAB, bd]} /><meshStandardMaterial color="#e2e8f0" roughness={0.85} /></mesh>
            <mesh position={[0, -SLAB / 2, bd / 2 + 0.005]}><boxGeometry args={[bw, SLAB * 0.55, 0.03]} /><meshStandardMaterial color="#64748b" /></mesh>
            {f.units.map((u, i) => {
              const r = Math.floor(i / cols)
              const x = colX(i % cols)
              const z = (r - (rows - 1) / 2) * (D + GAP)
              if (u.blank) return <AddSpot key={u.id} position={[x, H / 2, z]} size={[blockWidth(u), H, D]} onAdd={() => onSelect(u.id)} />
              return <UnitBlock key={u.id} u={u} h={h} pos={[x, h / 2, z]} selected={u.id === selectedId || !!marked?.has(u.id)} onSelect={onSelect} />
            })}
            <Html position={[-bw / 2 - 0.3, 0.4, bd / 2]} zIndexRange={[5, 0]} style={{ pointerEvents: 'none' }}><div className="floor-tag">{floorName(f.floor)}</div></Html>
          </group>
        )
      })}
      {walls === 'full' && maxFloor >= (floors.at(-1)?.floor ?? 0) && <mesh position={[0, roofY + SLAB / 2, 0]}><boxGeometry args={[bw + 0.2, SLAB, bd + 0.2]} /><meshStandardMaterial color="#cbd5e1" roughness={0.85} /></mesh>}
    </group>
  )
}

function extentFor(units: UnitSummaryRow[], design: Design) {
  if (design.template === 'wings') return wingsExtent(units, design)
  if (design.template === 'blueprint') return blueprintExtent(design, units)
  const { floors, bw, bd } = stackLayout(units)
  return { radius: Math.hypot(bw, bd) / 2 + 1, height: floors.length * FLOOR_H + 0.9 }
}

type Nudge = 'turnL' | 'turnR' | 'tiltUp' | 'tiltDown' | 'in' | 'out' | 'panL' | 'panR' | 'panUp' | 'panDown' | 'fit'
type Action = { view: 'front' | 'right' | 'back' | 'left' | 'top' | 'side' } | { side: Side } | { nudge: Nudge }
type ViewCmd = Action & { n: number }

/** Camera heading that looks at each side of the plot from outside. */
const SIDE_THETA: Record<Side, number> = { N: Math.PI, E: Math.PI / 2, S: 0, W: -Math.PI / 2 }
const MAX_PHI = Math.PI / 2.02

type Goal = { theta: number; phi: number; radius: number; target: THREE.Vector3 }

/** Camera controls. Glides to views, wings and button steps, and zooms in on the unit being viewed. */
function Rig({ home, homeRadius, ext, autoRotate, onInteract, cmd, focusId, topDown }: { home: [number, number, number]; homeRadius: number; ext: { radius: number; height: number }; autoRotate: boolean; onInteract: () => void; cmd: ViewCmd | null; focusId: number | null; topDown: boolean }) {
  const controls = useRef<any>(null)
  const { camera, scene, size } = useThree()
  const goal = useRef<Goal | null>(null)
  const pending = useRef<number | null>(null) // unit to zoom to, once it is in the scene
  const focused = useRef(false)
  const done = useRef(cmd?.n) // a button press is applied once
  const minD = Math.min(4, ext.radius * 0.7), maxD = ext.radius * 7
  /** Where the camera is heading, or where it is now. */
  const current = (): Goal => {
    if (goal.current) return { ...goal.current, target: goal.current.target.clone() }
    const s = new THREE.Spherical().setFromVector3(camera.position.clone().sub(controls.current.target))
    return { theta: s.theta, phi: s.phi, radius: s.radius, target: controls.current.target.clone() }
  }
  const overview = (): Goal => ({ ...current(), phi: 1.1, radius: homeRadius, target: new THREE.Vector3(...home) })

  useEffect(() => { controls.current?.target.set(...home); controls.current?.update() }, []) // eslint-disable-line react-hooks/exhaustive-deps
  useEffect(() => {
    if (!cmd || !controls.current || done.current === cmd.n) return
    done.current = cmd.n
    pending.current = null
    let g = current()
    if ('view' in cmd) {
      if (cmd.view === 'top') g.phi = 0.12
      else if (cmd.view === 'side') g = { ...g, theta: Math.round(g.theta / (Math.PI / 2)) * (Math.PI / 2), phi: MAX_PHI, radius: homeRadius * 1.05, target: new THREE.Vector3(...home) } // level with the floors: every storey in a row, nothing hiding the ones below
      else g = { ...g, theta: { front: 0, right: Math.PI / 2, back: Math.PI, left: -Math.PI / 2 }[cmd.view], phi: 1.12 }
    } else if ('side' in cmd) {
      g = { ...overview(), theta: SIDE_THETA[cmd.side] }
      const wing = scene.getObjectByName(`wing-${cmd.side}`)
      if (wing) {
        const box = new THREE.Box3().setFromObject(wing)
        const dim = box.getSize(new THREE.Vector3())
        const wide = cmd.side === 'N' || cmd.side === 'S' ? dim.x : dim.z
        const half = Math.tan(THREE.MathUtils.degToRad((camera as THREE.PerspectiveCamera).fov / 2))
        g.target = box.getCenter(new THREE.Vector3())
        g.radius = THREE.MathUtils.clamp(Math.max(wide / (size.width / size.height), dim.y) / (2 * half) * 1.2 + Math.min(dim.x, dim.z) / 2, 8, maxD)
        g.phi = topDown ? 0.7 : 1.15
      }
    } else {
      const step = g.radius * 0.12
      const right = new THREE.Vector3(Math.cos(g.theta), 0, -Math.sin(g.theta))
      const up = new THREE.Vector3(-Math.cos(g.phi) * Math.sin(g.theta), Math.sin(g.phi), -Math.cos(g.phi) * Math.cos(g.theta))
      switch (cmd.nudge) {
        case 'turnL': g.theta -= Math.PI / 8; break
        case 'turnR': g.theta += Math.PI / 8; break
        case 'tiltUp': g.phi = Math.max(0.12, g.phi - 0.2); break
        case 'tiltDown': g.phi = Math.min(MAX_PHI, g.phi + 0.2); break
        case 'in': g.radius = Math.max(minD, g.radius * 0.75); break
        case 'out': g.radius = Math.min(maxD, g.radius / 0.75); break
        case 'panL': g.target.addScaledVector(right, -step); break
        case 'panR': g.target.addScaledVector(right, step); break
        case 'panUp': g.target.addScaledVector(up, step); break
        case 'panDown': g.target.addScaledVector(up, -step); break
        case 'fit': g = overview(); break
      }
    }
    goal.current = g
  }, [cmd]) // eslint-disable-line react-hooks/exhaustive-deps
  useEffect(() => {
    pending.current = focusId
    if (focusId === null && focused.current && controls.current) {
      focused.current = false
      goal.current = overview()
    }
  }, [focusId, topDown]) // eslint-disable-line react-hooks/exhaustive-deps

  useFrame((_, dt) => {
    const c = controls.current
    if (!c) return
    const obj = pending.current === null ? null : scene.getObjectByName(`unit-${pending.current}`)
    if (obj) {
      obj.updateWorldMatrix(true, true)
      const box = new THREE.Box3().setFromObject(obj)
      const dim = box.getSize(new THREE.Vector3())
      // wing units have a front: stand outside it. Elsewhere keep the current heading and look down.
      const front = obj.userData.front ? new THREE.Vector3(0, 0, 1).applyQuaternion(obj.getWorldQuaternion(new THREE.Quaternion())) : null
      goal.current = {
        theta: front ? Math.atan2(front.x, front.z) + 0.25 : current().theta,
        phi: topDown || !front ? 0.7 : 1.15,
        radius: THREE.MathUtils.clamp(Math.max(dim.x, dim.y, dim.z) * 2.6, 6, 14),
        target: box.getCenter(new THREE.Vector3()),
      }
      pending.current = null
      focused.current = true
    }
    const g = goal.current
    if (!g) return
    const sph = new THREE.Spherical().setFromVector3(camera.position.clone().sub(c.target))
    let dth = g.theta - sph.theta
    dth = Math.atan2(Math.sin(dth), Math.cos(dth))
    const k = Math.min(1, dt * 6)
    sph.theta += dth * k; sph.phi += (g.phi - sph.phi) * k
    sph.radius += (g.radius - sph.radius) * k
    c.target.lerp(g.target, k)
    camera.position.copy(c.target).add(new THREE.Vector3().setFromSpherical(sph))
    c.update()
    const arrived = Math.abs(dth) < 0.004 && Math.abs(g.phi - sph.phi) < 0.004 && Math.abs(g.radius - sph.radius) < 0.05 && c.target.distanceTo(g.target) < 0.05
    if (arrived) goal.current = null
  })
  return (
    <OrbitControls
      ref={controls} makeDefault enableDamping dampingFactor={0.12} maxPolarAngle={MAX_PHI}
      autoRotate={autoRotate} autoRotateSpeed={1.1} onStart={() => { goal.current = null; pending.current = null; onInteract() }}
      minDistance={minD} maxDistance={maxD}
    />
  )
}

/** Turns the on-screen compass so its letters point the same way as the wings in the view. */
function Heading({ target, rose }: { target: [number, number, number]; rose: { current: HTMLDivElement | null } }) {
  useFrame(({ camera, controls }) => {
    const t = (controls as any)?.target ?? { x: target[0], z: target[2] }
    rose.current?.style.setProperty('--heading', `${Math.atan2(camera.position.x - t.x, camera.position.z - t.z)}rad`)
  })
  return null
}

class Boundary extends Component<{ onFail: (why?: string) => void; children: ReactNode }, { failed: boolean }> {
  state = { failed: false }
  static getDerivedStateFromError() { return { failed: true } }
  componentDidCatch(e: Error) { console.error('3D failed:', e); this.props.onFail(e?.message) }
  render() { return this.state.failed ? null : this.props.children }
}

export function Building3D({ units, design, selectedId, onSelect, onFail, compact, wingTags, marked }: {
  units: UnitSummaryRow[]; design: Design; selectedId: number | null; onSelect: (id: number) => void; onFail: (why?: string) => void; compact?: boolean; wingTags?: Side[]; marked?: ReadonlySet<number>
}) {
  const reduce = typeof matchMedia !== 'undefined' && matchMedia('(prefers-reduced-motion: reduce)').matches
  const [auto, setAuto] = useState(!reduce && selectedId === null)
  const [cmd, setCmd] = useState<ViewCmd | null>(null)
  const [walls, setWalls] = useState<WallMode>('full')
  const [floorPick, setFloorPick] = useState<number | null>(null)
  const [glass, setGlass] = useState(false) // side view: see through the outer walls to the units on every floor
  const [only, setOnly] = useState(false) // show just the picked floor instead of everything up to it
  const floors = useMemo(() => [...new Set(units.map((u) => u.floor))].sort((a, b) => a - b), [units])
  const pickedFloor = floorPick !== null && floors.includes(floorPick) ? floorPick : Infinity
  const focus = selectedId === null ? undefined : units.find((u) => u.id === selectedId)
  // the viewed unit must be visible: wings show it from outside, the other styles lift off the floors above it
  const maxFloor = !focus ? pickedFloor : design.template === 'wings' ? Math.max(pickedFloor, focus.floor) : focus.floor
  const minFloor = !focus && only && pickedFloor !== Infinity ? pickedFloor : -Infinity
  const view = { walls, maxFloor, minFloor, marked, glass }
  useEffect(() => { if (selectedId !== null) setAuto(false) }, [selectedId])
  const ext = useMemo(() => extentFor(units, design), [units, design])
  const target = useMemo<[number, number, number]>(() => [0, ext.height * 0.38, 0], [ext.height])
  const narrow = typeof window !== 'undefined' && window.innerWidth < 700 // portrait phones see less sideways: stand further back
  const R = Math.max(ext.radius * 2.5, ext.height * 2.1, 14) * (narrow ? 1.3 : 1)
  const select = (id: number) => { setAuto(false); onSelect(id) }
  const go = (action: Action) => { setAuto(false); if (!('nudge' in action)) setGlass('view' in action && action.view === 'side'); setCmd({ ...action, n: Math.random() }) }
  const [morePad, setMorePad] = useState(false)
  const pad = (nudge: Nudge, icon: string, label: string, cls = '') => <button type="button" className={cls} aria-label={label} title={label} onClick={() => go({ nudge })}>{icon}</button>
  const ground = ext.radius * 3.2
  const rose = useRef<HTMLDivElement>(null)

  return (
    <div className={'canvas-wrap' + (compact ? ' compact' : '')} aria-label="3D model of the building. Drag to orbit, scroll to zoom, tap a unit to open it.">
      <Boundary onFail={onFail}>
        <Canvas
          dpr={[1, 1.75]}
          camera={{ fov: 40, near: 0.1, far: 600, position: [target[0] + R * Math.sin(1.1) * Math.sin(0.6), target[1] + R * Math.cos(1.1), target[2] + R * Math.sin(1.1) * Math.cos(0.6)] }}
          gl={{ antialias: true, powerPreference: 'default' }}
          onCreated={({ gl }) => {
            const el = gl.domElement
            let lost = false
            el.addEventListener('webglcontextlost', (e) => {
              e.preventDefault(); lost = true
              // a canvas being torn down (React dev double-mount, leaving the page) is not a failure; a live one that never recovers is
              setTimeout(() => { if (lost && el.isConnected) onFail('The graphics context was lost') }, 2500)
            })
            el.addEventListener('webglcontextrestored', () => { lost = false })
          }}
        >
          <ambientLight intensity={1.25} />
          <directionalLight position={[ext.radius * 1.5, ext.radius * 2.4 + 8, ext.radius * 1.8]} intensity={1.7} />
          <directionalLight position={[-ext.radius * 1.5, ext.radius, -ext.radius]} intensity={0.55} />
          <mesh rotation={[-Math.PI / 2, 0, 0]} position={[0, -0.05, 0]}>
            <circleGeometry args={[ground, 64]} />
            <meshStandardMaterial color={design.template === 'stack' ? '#e2e8f0' : '#9db38f'} />
          </mesh>
          {design.template === 'wings' ? <WingsScene units={units} design={design} selectedId={selectedId} onSelect={select} tags={wingTags} {...view} />
            : design.template === 'blueprint' ? <BlueprintScene units={units} design={design} selectedId={selectedId} onSelect={select} {...view} />
            : <StackScene units={units} selectedId={selectedId} onSelect={select} {...view} />}
          <Rig home={target} homeRadius={R} ext={ext} autoRotate={auto} onInteract={() => setAuto(false)} cmd={cmd} focusId={focus?.id ?? null} topDown={walls !== 'full'} />
          <Heading target={target} rose={rose} />
        </Canvas>
      </Boundary>
      <div className="cam-bar" role="group" aria-label="Camera">
        <button className={auto ? 'on' : ''} aria-pressed={auto} onClick={() => setAuto(!auto)} title="Rotate automatically">⟳ Auto-rotate</button>
        {(['front', 'right', 'back', 'left', 'side', 'top'] as const).map((v) => <button key={v} onClick={() => go({ view: v })} title={v === 'side' ? 'Look straight at the building from the side, level with the floors' : undefined}>{v === 'side' ? 'Side view' : v[0].toUpperCase() + v.slice(1)}</button>)}
        <button className={walls !== 'full' ? 'on' : ''} onClick={() => { setGlass(false); setWalls(WALL_MODES[(WALL_MODES.indexOf(walls) + 1) % WALL_MODES.length]) }} title="Hide walls to see inside">Walls: {walls === 'full' ? 'shown' : walls === 'low' ? 'low' : 'hidden'}</button>
        {floors.length > 1 && (
          <select aria-label="Floors shown" value={pickedFloor === Infinity ? '' : `${only ? 'o' : 'u'}${pickedFloor}`} onChange={(e) => { const v = e.target.value; if (!v) { setFloorPick(null); setOnly(false) } else { setOnly(v[0] === 'o'); setFloorPick(Number(v.slice(1))) } }}>
            <option value="">All floors</option>
            <optgroup label="Just one floor">{floors.map((f) => <option key={`o${f}`} value={`o${f}`}>{floorName(f)} only</option>)}</optgroup>
            <optgroup label="From the ground up">{floors.map((f) => <option key={`u${f}`} value={`u${f}`}>Up to {floorName(f)}</option>)}</optgroup>
          </select>
        )}
      </div>
      <div className="rose" ref={rose} role="group" aria-label="Compass: view a side">
        {SIDES.map((s) => <button type="button" key={s} className={`rose-${s}` + (wingTags?.includes(s) ? ' on' : '')} title={`View the ${SIDE_NAME[s]} side`} aria-label={`View the ${SIDE_NAME[s]} side`} onClick={() => go({ side: s })}><b>{s}</b></button>)}
        <i />
      </div>
      <div className={'cam-pad' + (morePad ? ' open' : '')} role="group" aria-label="Move the camera">
        <button type="button" className="pad-more" aria-expanded={morePad} aria-label="Pan, rotate and tilt buttons" onClick={() => setMorePad(!morePad)}>{morePad ? '×' : '✥'}</button>
        <div className="pad-move" role="group" aria-label="Pan">
          {pad('panUp', '↑', 'Pan up', 'up')}{pad('panL', '←', 'Pan left', 'left')}{pad('fit', '⤢', 'Zoom out to the whole building', 'mid')}{pad('panR', '→', 'Pan right', 'right')}{pad('panDown', '↓', 'Pan down', 'down')}
        </div>
        <div className="pad-col">{pad('in', '+', 'Zoom in')}{pad('out', '−', 'Zoom out')}</div>
        <div className="pad-col pad-extra">{pad('turnL', '↺', 'Rotate left')}{pad('turnR', '↻', 'Rotate right')}</div>
        <div className="pad-col pad-extra">{pad('tiltUp', '⤒', 'Tilt to look from above')}{pad('tiltDown', '⤓', 'Tilt to look from the side')}</div>
      </div>
      <div className="canvas-hint">Drag to rotate · right-drag to pan · scroll to zoom</div>
    </div>
  )
}

let glSupport: boolean | null = null
/** Checked once: every probe allocates a WebGL context, and browsers cap how many can exist. */
export function webglAvailable(): boolean {
  if (glSupport !== null) return glSupport
  try {
    const c = document.createElement('canvas')
    const ctx = (c.getContext('webgl2') || c.getContext('webgl')) as WebGLRenderingContext | null
    glSupport = !!ctx
    ctx?.getExtension('WEBGL_lose_context')?.loseContext()
  } catch { glSupport = false }
  return glSupport
}

export const presetName = (d: Design) => PRESETS.find((p) => p.id === d.preset)?.name ?? 'Custom'
