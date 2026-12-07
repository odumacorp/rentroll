import { Component, useEffect, useMemo, useRef, useState, type ReactNode } from 'react'
import { Canvas, useFrame, useThree } from '@react-three/fiber'
import { Html, OrbitControls } from '@react-three/drei'
import * as THREE from 'three'
import type { UnitSummaryRow } from '../types'
import { type Design, PRESETS } from '../design'
import { STATUS_COLOR, floorName } from '../util'
import { type WallMode, WALL_MODES, labelTexture } from './three-common'
import { WingsScene, wingsExtent } from './Wings3D'
import { BlueprintScene, blueprintExtent } from './Blueprint3D'

const W = 2.2, D = 2.2, H = 1.3, GAP = 0.18, FLOOR_H = 1.75, SLAB = 0.14

function gridFor(n: number) {
  const cols = n <= 6 ? n : Math.ceil(n / 2)
  return { cols, rows: Math.ceil(n / cols) }
}

function UnitBlock({ u, pos, h, selected, onSelect }: { u: UnitSummaryRow; pos: [number, number, number]; h: number; selected: boolean; onSelect: (id: number) => void }) {
  const [hover, setHover] = useState(false)
  const color = STATUS_COLOR[u.status]
  const dark = u.status === 'occupied_billed' || u.status === 'vacant'
  const tex = useMemo(() => labelTexture(u.label, u.tenant_name?.split(' ')[0] ?? 'Vacant', dark), [u.label, u.tenant_name, dark])
  useEffect(() => () => tex.dispose(), [tex])
  return (
    <group position={pos}>
      {selected && (
        <mesh scale={[1.07, 1.1, 1.07]}>
          <boxGeometry args={[W, h, D]} />
          <meshBasicMaterial color="#0ea5e9" side={THREE.BackSide} />
        </mesh>
      )}
      <mesh
        onClick={(e) => { e.stopPropagation(); onSelect(u.id) }}
        onPointerOver={(e) => { e.stopPropagation(); setHover(true); document.body.style.cursor = 'pointer' }}
        onPointerOut={() => { setHover(false); document.body.style.cursor = '' }}
      >
        <boxGeometry args={[W, h, D]} />
        <meshStandardMaterial color={color} emissive={color} emissiveIntensity={hover ? 0.45 : selected ? 0.25 : 0.05} roughness={0.55} />
      </mesh>
      {h === H && (
        <mesh position={[0, 0, D / 2 + 0.012]}>
          <planeGeometry args={[W * 0.86, (W * 0.86) / 2]} />
          <meshBasicMaterial map={tex} transparent toneMapped={false} />
        </mesh>
      )}
      <mesh position={[0, h / 2 + 0.012, 0]} rotation={[-Math.PI / 2, 0, 0]}>
        <planeGeometry args={[W * 0.8, (W * 0.8) / 2]} />
        <meshBasicMaterial map={tex} transparent toneMapped={false} />
      </mesh>
    </group>
  )
}

function stackLayout(units: UnitSummaryRow[]) {
  const m = new Map<number, UnitSummaryRow[]>()
  units.forEach((u) => m.set(u.floor, [...(m.get(u.floor) ?? []), u]))
  const floors = [...m.entries()].sort((a, b) => a[0] - b[0]).map(([f, us]) => ({ floor: f, units: us.sort((a, b) => a.position - b.position) }))
  const maxCols = Math.max(1, ...floors.map((f) => gridFor(f.units.length).cols))
  const maxRows = Math.max(1, ...floors.map((f) => gridFor(f.units.length).rows))
  return { floors, bw: maxCols * (W + GAP) + 0.3, bd: maxRows * (D + GAP) + 0.3 }
}

function StackScene({ units, selectedId, onSelect, walls, maxFloor }: { units: UnitSummaryRow[]; selectedId: number | null; onSelect: (id: number) => void; walls: WallMode; maxFloor: number }) {
  const h = walls === 'full' ? H : walls === 'low' ? 0.4 : 0.1
  const { floors, bw, bd } = useMemo(() => stackLayout(units), [units])
  return (
    <group>
      {floors.filter((f) => f.floor <= maxFloor).map((f, fi) => {
        const { cols, rows } = gridFor(f.units.length)
        return (
          <group key={f.floor} position={[0, fi * FLOOR_H, 0]}>
            <mesh position={[0, -SLAB / 2, 0]}><boxGeometry args={[bw, SLAB, bd]} /><meshStandardMaterial color="#475569" /></mesh>
            {f.units.map((u, i) => {
              const c = i % cols, r = Math.floor(i / cols)
              return <UnitBlock key={u.id} u={u} h={h} pos={[(c - (cols - 1) / 2) * (W + GAP), h / 2, (r - (rows - 1) / 2) * (D + GAP)]} selected={u.id === selectedId} onSelect={onSelect} />
            })}
            <Html position={[-bw / 2 - 0.3, 0.4, bd / 2]} zIndexRange={[5, 0]} style={{ pointerEvents: 'none' }}><div className="floor-tag">{floorName(f.floor)}</div></Html>
          </group>
        )
      })}
    </group>
  )
}

function extentFor(units: UnitSummaryRow[], design: Design) {
  if (design.template === 'wings') return wingsExtent(units, design)
  if (design.template === 'blueprint') return blueprintExtent(design, units)
  const { floors, bw, bd } = stackLayout(units)
  return { radius: Math.hypot(bw, bd) / 2 + 1, height: floors.length * FLOOR_H + 0.5 }
}

type ViewCmd = { view: 'front' | 'right' | 'back' | 'left' | 'top'; n: number }

function Rig({ target, ext, autoRotate, onInteract, cmd }: { target: [number, number, number]; ext: { radius: number; height: number }; autoRotate: boolean; onInteract: () => void; cmd: ViewCmd | null }) {
  const controls = useRef<any>(null)
  const { camera } = useThree()
  const goal = useRef<{ theta: number; phi: number } | null>(null)
  useEffect(() => {
    if (!cmd) return
    const theta = { front: 0, right: Math.PI / 2, back: Math.PI, left: -Math.PI / 2, top: NaN }[cmd.view]
    const cur = new THREE.Spherical().setFromVector3(camera.position.clone().sub(new THREE.Vector3(...target)))
    goal.current = { theta: Number.isNaN(theta) ? cur.theta : theta, phi: cmd.view === 'top' ? 0.12 : 1.12 }
  }, [cmd, camera, target])
  useFrame((_, dt) => {
    const g = goal.current
    if (!g) return
    const t = new THREE.Vector3(...target)
    const sph = new THREE.Spherical().setFromVector3(camera.position.clone().sub(t))
    let dth = g.theta - sph.theta
    dth = Math.atan2(Math.sin(dth), Math.cos(dth))
    const k = Math.min(1, dt * 6)
    sph.theta += dth * k; sph.phi += (g.phi - sph.phi) * k
    camera.position.copy(t.add(new THREE.Vector3().setFromSpherical(sph)))
    camera.lookAt(...target)
    controls.current?.update()
    if (Math.abs(dth) < 0.004 && Math.abs(g.phi - sph.phi) < 0.004) goal.current = null
  })
  return (
    <OrbitControls
      ref={controls} makeDefault enableDamping dampingFactor={0.12} maxPolarAngle={Math.PI / 2.02}
      autoRotate={autoRotate} autoRotateSpeed={1.1} onStart={onInteract}
      minDistance={ext.radius * 0.7} maxDistance={ext.radius * 7} target={target}
    />
  )
}

class Boundary extends Component<{ onFail: (why?: string) => void; children: ReactNode }, { failed: boolean }> {
  state = { failed: false }
  static getDerivedStateFromError() { return { failed: true } }
  componentDidCatch(e: Error) { console.error('3D failed:', e); this.props.onFail(e?.message) }
  render() { return this.state.failed ? null : this.props.children }
}

export function Building3D({ units, design, selectedId, onSelect, onFail, compact }: {
  units: UnitSummaryRow[]; design: Design; selectedId: number | null; onSelect: (id: number) => void; onFail: (why?: string) => void; compact?: boolean
}) {
  const reduce = typeof matchMedia !== 'undefined' && matchMedia('(prefers-reduced-motion: reduce)').matches
  const [auto, setAuto] = useState(!reduce && selectedId === null)
  const [cmd, setCmd] = useState<ViewCmd | null>(null)
  const [walls, setWalls] = useState<WallMode>('full')
  const [floorPick, setFloorPick] = useState<number | null>(null)
  const floors = useMemo(() => [...new Set(units.map((u) => u.floor))].sort((a, b) => a - b), [units])
  const maxFloor = floorPick !== null && floors.includes(floorPick) ? floorPick : Infinity
  const view = { walls, maxFloor }
  const ext = useMemo(() => extentFor(units, design), [units, design])
  const target = useMemo<[number, number, number]>(() => [0, ext.height * 0.38, 0], [ext.height])
  const R = Math.max(ext.radius * 2.5, ext.height * 2.1, 14)
  const sig = `${design.template}|${JSON.stringify(design.sides)}|${design.extra}|${design.blueprint?.w ?? 0}|${units.length}`
  const select = (id: number) => { setAuto(false); onSelect(id) }
  const go = (view: ViewCmd['view']) => { setAuto(false); setCmd({ view, n: Math.random() }) }
  const ground = ext.radius * 3.2

  return (
    <div className={'canvas-wrap' + (compact ? ' compact' : '')} aria-label="3D model of the building. Drag to orbit, scroll to zoom, tap a unit to open it.">
      <Boundary onFail={onFail}>
        <Canvas
          key={sig}
          dpr={[1, 1.75]}
          camera={{ fov: 40, near: 0.1, far: 600, position: [target[0] + R * Math.sin(1.1) * Math.sin(0.6), target[1] + R * Math.cos(1.1), target[2] + R * Math.sin(1.1) * Math.cos(0.6)] }}
          gl={{ antialias: true, powerPreference: 'default' }}
          onCreated={({ gl }) => {
            const el = gl.domElement
            let lost = false
            el.addEventListener('webglcontextlost', (e) => {
              e.preventDefault(); lost = true
              // a canvas being torn down (React dev double-mount, style switch) is not a failure; a live one that never recovers is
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
          {design.template === 'wings' ? <WingsScene units={units} design={design} selectedId={selectedId} onSelect={select} {...view} />
            : design.template === 'blueprint' ? <BlueprintScene units={units} design={design} selectedId={selectedId} onSelect={select} {...view} />
            : <StackScene units={units} selectedId={selectedId} onSelect={select} {...view} />}
          <Rig target={target} ext={ext} autoRotate={auto} onInteract={() => setAuto(false)} cmd={cmd} />
        </Canvas>
      </Boundary>
      <div className="cam-bar" role="group" aria-label="Camera">
        <button className={auto ? 'on' : ''} aria-pressed={auto} onClick={() => setAuto(!auto)} title="Rotate automatically">⟳ Rotate</button>
        {(['front', 'right', 'back', 'left', 'top'] as const).map((v) => <button key={v} onClick={() => go(v)}>{v[0].toUpperCase() + v.slice(1)}</button>)}
        <button className={walls !== 'full' ? 'on' : ''} onClick={() => setWalls(WALL_MODES[(WALL_MODES.indexOf(walls) + 1) % WALL_MODES.length])} title="Hide walls to see inside">Walls: {walls === 'full' ? 'shown' : walls === 'low' ? 'low' : 'hidden'}</button>
        {floors.length > 1 && (
          <select aria-label="Floors shown" value={maxFloor === Infinity ? '' : maxFloor} onChange={(e) => setFloorPick(e.target.value === '' ? null : Number(e.target.value))}>
            <option value="">All floors</option>
            {floors.map((f) => <option key={f} value={f}>Up to {floorName(f)}</option>)}
          </select>
        )}
      </div>
      <div className="canvas-hint">Drag to rotate · pinch/scroll to zoom · tap a unit</div>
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
