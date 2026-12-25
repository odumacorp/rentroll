import { useEffect, useMemo, useState, type ReactElement } from 'react'
import * as THREE from 'three'
import type { Side, UnitSummaryRow } from '../types'
import { type Design, type Palette, SIDE_NAME, activeSides, arrangeWings } from '../design'
import { STATUS_COLOR } from '../util'
import { FH, type WallMode, brickTexture, isDarkText, labelTexture, paverTexture, slatTexture, wireTexture } from './three-common'
import { AddSpot } from './AddSpot'
import { TypeTag } from './TypeTag'
import { drawnWidth } from '../sizes'

const BAY = 2.6, WD = 3.4, SLAB = 0.16, MARGIN = 2.8

type Wall = 'brick' | string
const PAL: Record<Palette, { a: Wall; b: Wall; gate: string }> = {
  brick: { a: 'brick', b: '#efece6', gate: '#efece6' },
  white: { a: '#f2f0eb', b: '#e3e0d8', gate: '#f2f0eb' },
  sand: { a: '#d8c19c', b: '#f3ece0', gate: '#f3ece0' },
  slate: { a: '#59636f', b: '#eceff3', gate: '#eceff3' },
}

function WallMat({ kind, w, h }: { kind: Wall; w: number; h: number }) {
  if (kind === 'brick') return <meshStandardMaterial map={brickTexture(Math.max(1, w / 1.2), Math.max(1, h / 0.9))} roughness={0.9} />
  return <meshStandardMaterial color={kind} roughness={0.85} />
}

interface WingInfo { side: Side; byFloor: Map<number, UnitSummaryRow[]>; minF: number; maxF: number; startF: number; L: number; pos: [number, number, number]; rotY: number }
interface Layout { wings: WingInfo[]; X: number; D: number; courtyard: { x0: number; x1: number; z0: number; z1: number }; topY: number }

/** Width of each column on a wall: the widest unit stacked in that column on any floor. */
function columnWidths(floors: UnitSummaryRow[][]): number[] {
  const cols: number[] = []
  for (const l of floors) l.forEach((u, j) => { cols[j] = Math.max(cols[j] ?? 0, drawnWidth(u)) })
  return cols
}

export function wingsLayout(units: UnitSummaryRow[], d: Design): Layout {
  const sides = activeSides(d)
  const arr = arrangeWings(units, sides)
  // the longest floor on a side, counted in standard bays
  const cnt = (s: Side) => columnWidths([...arr[s].values()]).reduce((n, x) => n + x, 0) / BAY
  const has = (s: Side) => d.sides[s]
  const extra = d.extra * BAY * 0.5
  const innerDepth = (has('E') || has('W') ? Math.max(cnt('E'), cnt('W'), 4) * BAY : 8) + extra
  const lenNS = Math.max(cnt('N'), cnt('S'), 4) * BAY
  const sideW = (has('E') ? WD : 0) + (has('W') ? WD : 0)
  const X = (has('N') || has('S') ? Math.max(lenNS, sideW + 5) : sideW + 8) + extra
  const D = innerDepth + (has('N') ? WD : 0) + (has('S') ? WD : 0)
  const z0 = -D / 2 + (has('N') ? WD : 0), z1 = D / 2 - (has('S') ? WD : 0)
  const x0 = -X / 2 + (has('W') ? WD : 0), x1 = X / 2 - (has('E') ? WD : 0)
  let topY = 0
  const wings: WingInfo[] = sides.map((side) => {
    const byFloor = arr[side]
    const keys = [...byFloor.keys()]
    const minF = keys.length ? Math.min(...keys) : 0, maxF = keys.length ? Math.max(...keys) : 0
    const L = side === 'N' || side === 'S' ? X : innerDepth
    topY = Math.max(topY, (maxF + 1) * FH)
    const zc = (z0 + z1) / 2
    const pos: [number, number, number] = side === 'N' ? [0, 0, -D / 2 + WD / 2] : side === 'S' ? [0, 0, D / 2 - WD / 2] : side === 'E' ? [X / 2 - WD / 2, 0, zc] : [-X / 2 + WD / 2, 0, zc]
    const rotY = side === 'N' ? Math.PI : side === 'S' ? 0 : side === 'E' ? Math.PI / 2 : -Math.PI / 2
    return { side, byFloor, minF, maxF, startF: Math.min(0, minF), L, pos, rotY }
  })
  return { wings, X, D, courtyard: { x0, x1, z0, z1 }, topY }
}

export function wingsExtent(units: UnitSummaryRow[], d: Design) {
  const l = wingsLayout(units, d)
  const px = l.X + MARGIN * 2, pz = l.D + MARGIN * 2
  return { radius: Math.hypot(px, pz) / 2, height: l.topY + 3 }
}

// ---------------- one apartment / shop bay ----------------
/** A bay with its walls cut down or removed: a status-coloured floor you can look into. */
function OpenBay({ u, x, bw, wall, walls, selected, onSelect }: { u: UnitSummaryRow; x: number; bw: number; wall: Wall; walls: WallMode; selected: boolean; onSelect: (id: number) => void }) {
  const color = STATUS_COLOR[u.status]
  const tex = useMemo(() => labelTexture(u.label, u.tenant_name?.split(' ')[0] ?? 'Vacant', isDarkText(u.status)), [u.label, u.tenant_name, u.status])
  useEffect(() => () => tex.dispose(), [tex])
  const lw = Math.min(bw * 0.85, 2.4), T = 0.12, H = 0.45
  const edges: [number, number, number, number][] = [[0, -WD / 2 + T / 2, bw, T], [0, WD / 2 - T / 2, bw, T], [-bw / 2 + T / 2, 0, T, WD], [bw / 2 - T / 2, 0, T, WD]]
  return (
    <group position={[x, SLAB, 0]} name={`unit-${u.id}`} userData={{ front: true }} onClick={(e) => { e.stopPropagation(); onSelect(u.id) }} onPointerOver={(e) => { e.stopPropagation(); document.body.style.cursor = 'pointer' }} onPointerOut={() => { document.body.style.cursor = '' }}>
      <mesh position={[0, 0.04, 0]}><boxGeometry args={[bw - 0.08, 0.08, WD - 0.08]} /><meshStandardMaterial color={color} emissive={color} emissiveIntensity={selected ? 0.5 : 0.12} /></mesh>
      <mesh position={[0, 0.095, 0]} rotation={[-Math.PI / 2, 0, 0]}><planeGeometry args={[lw, lw / 2]} /><meshBasicMaterial map={tex} transparent toneMapped={false} /></mesh>
      <TypeTag type={u.type} right={bw / 2 - 0.16} top={0.1} z={WD / 2 - 0.16} maxWidth={bw * 0.7} flat />
      {walls === 'low' && edges.map(([ex, ez, w, d], i) => <mesh key={i} position={[ex, H / 2, ez]}><boxGeometry args={[w, H, d]} /><WallMat kind={wall} w={Math.max(w, d)} h={H} /></mesh>)}
      {selected && walls === 'off' && <mesh position={[0, 0.02, 0]}><boxGeometry args={[bw + 0.14, 0.05, WD + 0.14]} /><meshBasicMaterial color="#0ea5e9" /></mesh>}
    </group>
  )
}

function Bay({ u, x, bw, wall, balcony, selected, onSelect }: { u: UnitSummaryRow; x: number; bw: number; wall: Wall; balcony: boolean; selected: boolean; onSelect: (id: number) => void }) {
  const [hover, setHover] = useState(false)
  const color = STATUS_COLOR[u.status]
  const shop = u.type.toLowerCase() === 'shop'
  const tex = useMemo(() => labelTexture(u.label, u.tenant_name?.split(' ')[0] ?? 'Vacant', isDarkText(u.status)), [u.label, u.tenant_name, u.status])
  useEffect(() => () => tex.dispose(), [tex])
  const winW = shop ? bw * 0.86 : bw * (bw < 2 ? 0.76 : 0.62), winH = shop ? FH * 0.66 : FH * 0.6
  const lw = Math.min(winW * 0.92, winH * 1.8), lh = lw / 2
  const wy = shop ? FH * 0.45 : FH * 0.52
  const em = hover ? 0.55 : selected ? 0.35 : 0.12
  const handlers = {
    onClick: (e: any) => { e.stopPropagation(); onSelect(u.id) },
    onPointerOver: (e: any) => { e.stopPropagation(); setHover(true); document.body.style.cursor = 'pointer' },
    onPointerOut: () => { setHover(false); document.body.style.cursor = '' },
  }
  const glass = <meshStandardMaterial color={color} emissive={color} emissiveIntensity={em} roughness={0.25} metalness={0.2} />
  return (
    <group position={[x, 0, 0]} name={`unit-${u.id}`} userData={{ front: true }} {...handlers}>
      {selected && (
        <mesh position={[0, FH / 2, 0]}>
          <boxGeometry args={[bw + 0.3, FH + 0.3, WD + 0.3]} />
          <meshBasicMaterial color="#0ea5e9" side={THREE.BackSide} />
        </mesh>
      )}
      <mesh position={[0, FH / 2, 0]}>
        <boxGeometry args={[bw, FH - SLAB, WD]} />
        <WallMat kind={wall} w={bw} h={FH} />
      </mesh>
      {/* outer window + frame + label */}
      <mesh position={[0, wy, WD / 2 + 0.03]}><boxGeometry args={[winW + 0.16, winH + 0.16, 0.06]} /><meshStandardMaterial color="#1f2937" /></mesh>
      <mesh position={[0, wy, WD / 2 + 0.075]}><boxGeometry args={[winW, winH, 0.04]} />{glass}</mesh>
      <mesh position={[0, wy, WD / 2 + 0.1]}><planeGeometry args={[lw, lh]} /><meshBasicMaterial map={tex} transparent toneMapped={false} /></mesh>
      <TypeTag type={u.type} right={winW / 2 - 0.03} top={wy + winH / 2 - 0.03} z={WD / 2 + 0.11} maxWidth={winW * 0.6} />
      {/* courtyard-side window */}
      <mesh position={[0, FH * 0.52, -WD / 2 - 0.06]}><boxGeometry args={[bw * 0.52, FH * 0.5, 0.08]} />{glass}</mesh>
      {balcony && !shop && (
        <group position={[0, 0, WD / 2]}>
          <mesh position={[0, 0.12, 0.5]}><boxGeometry args={[bw * 0.9, 0.1, 1]} /><meshStandardMaterial color="#f4f2ee" /></mesh>
          <mesh position={[0, 0.38, 0.96]}><boxGeometry args={[bw * 0.9, 0.42, 0.03]} /><meshStandardMaterial color="#222b35" transparent opacity={0.55} /></mesh>
          <mesh position={[0, 0.62, 0.96]}><boxGeometry args={[bw * 0.9, 0.06, 0.07]} /><meshStandardMaterial color={color} emissive={color} emissiveIntensity={0.3} /></mesh>
          {[-1, 1].map((s) => <mesh key={s} position={[s * bw * 0.45, 0.38, 0.5]}><boxGeometry args={[0.03, 0.42, 1]} /><meshStandardMaterial color="#222b35" transparent opacity={0.55} /></mesh>)}
        </group>
      )}
      {shop && (
        <group position={[0, 0, WD / 2]}>
          <mesh position={[0, FH * 0.86, 0.45]} rotation={[0.1, 0, 0]}><boxGeometry args={[bw * 0.94, 0.07, 0.95]} /><meshStandardMaterial color="#374151" /></mesh>
          <mesh position={[0, FH * 0.83, 0.9]}><boxGeometry args={[bw * 0.94, 0.14, 0.05]} /><meshStandardMaterial color={color} emissive={color} emissiveIntensity={0.3} /></mesh>
        </group>
      )}
    </group>
  )
}

function Filler({ x, w, wall }: { x: number; w: number; wall: Wall }) {
  if (w < 0.05) return null
  return (
    <group position={[x, 0, 0]}>
      <mesh position={[0, FH / 2, 0]}><boxGeometry args={[w, FH - SLAB, WD]} /><WallMat kind={wall} w={w} h={FH} /></mesh>
      {w > 0.9 && <mesh position={[0, FH * 0.55, WD / 2 + 0.03]}><boxGeometry args={[Math.min(0.5, w * 0.35), FH * 0.55, 0.05]} /><meshStandardMaterial color="#8aa0b4" /></mesh>}
    </group>
  )
}

function Pilotis({ L }: { L: number }) {
  const n = Math.max(2, Math.round(L / 3.2) + 1)
  return (
    <group>
      {Array.from({ length: n }, (_, i) => -L / 2 + 0.3 + (i * (L - 0.6)) / (n - 1)).flatMap((x) => [-1, 1].map((s) => (
        <mesh key={`${x}${s}`} position={[x, FH / 2, s * (WD / 2 - 0.35)]}><boxGeometry args={[0.32, FH, 0.32]} /><meshStandardMaterial color="#e8e5de" /></mesh>
      )))}
    </group>
  )
}

function Wing({ w, d, selectedId, onSelect, first, walls, maxFloor, minFloor = -Infinity, marked }: { w: WingInfo; d: Design; selectedId: number | null; onSelect: (id: number) => void; first: boolean; walls: WallMode; maxFloor: number; minFloor?: number; marked?: ReadonlySet<number> }) {
  const pal = PAL[d.palette]
  const floors: number[] = []
  const lo = Math.max(w.startF, minFloor)
  const base = Number.isFinite(minFloor) ? Math.max(minFloor, w.startF) : 0 // a single floor sits on the ground
  for (let f = lo; f <= Math.min(w.maxF, maxFloor); f++) floors.push(f)
  const roof = walls === 'full' && maxFloor >= w.maxF
  const roofY = (w.maxF + 1 - base) * FH
  // shared columns: unit types differ in width, but each column is as wide as its widest unit, so floors line up
  const cols = columnWidths([...w.byFloor.values()])
  const colTotal = cols.reduce((n, x) => n + x, 0)
  const grow = colTotal > 0 ? Math.min(w.L / colTotal, 1.5) : 1
  const colW = cols.map((x) => x * grow)
  const gridX0 = -(colW.reduce((n, x) => n + x, 0)) / 2 // the block of columns is centred, the same on every floor
  const colX = (j: number) => gridX0 + colW.slice(0, j).reduce((n, x) => n + x, 0) + colW[j] / 2
  return (
    <group name={`wing-${w.side}`} position={w.pos} rotation={[0, w.rotY, 0]}>
      {floors.map((f) => {
        const list = w.byFloor.get(f)
        const y = (f - base) * FH
        const slab = <mesh position={[0, y + SLAB / 2, 0]}><boxGeometry args={[w.L + 0.2, SLAB, WD + 0.2]} /><meshStandardMaterial color="#f6f4ef" /></mesh>
        if (!list) {
          return (
            <group key={f}>
              {slab}
              <group position={[0, y, 0]}>{f < w.minF ? <Pilotis L={w.L} /> : walls === 'full' && <Filler x={0} w={w.L} wall={pal.b} />}</group>
            </group>
          )
        }
        const widths = list.map((u, i) => Math.min(drawnWidth(u) * grow, colW[i]))
        const at = (i: number) => colX(i)
        const fillWall = pal.a === 'brick' ? 'brick' : pal.a
        // plain wall on both ends, and in the columns a shorter floor does not use
        const edgeL = gridX0 + w.L / 2, endX = gridX0 + colW.reduce((n, x) => n + x, 0), edgeR = w.L / 2 - endX
        const unusedFrom = colW.slice(0, list.length).reduce((n, x) => n + x, 0) + gridX0
        return (
          <group key={f}>
            {slab}
            <group position={[0, y, 0]}>
              {walls === 'full' && edgeL > 0.05 && <Filler x={-w.L / 2 + edgeL / 2} w={edgeL} wall={fillWall} />}
              {walls === 'full' && edgeR > 0.05 && <Filler x={endX + edgeR / 2} w={edgeR} wall={fillWall} />}
              {walls === 'full' && endX - unusedFrom > 0.05 && <Filler x={(unusedFrom + endX) / 2} w={endX - unusedFrom} wall={fillWall} />}
              {walls === 'full' && list.flatMap((u, i) => { const side = (colW[i] - widths[i]) / 2; return side > 0.05 ? [-1, 1].map((k) => <Filler key={`c${u.id}${k}`} x={at(i) + k * (widths[i] / 2 + side / 2)} w={side} wall={fillWall} />) : [] })}
              {list.map((u, i) => u.blank ? <AddSpot key={u.id} position={[at(i), FH / 2, 0]} size={[widths[i] - 0.2, FH - 0.3, WD - 0.2]} onAdd={() => onSelect(u.id)} /> : walls !== 'full' ? (
                <OpenBay key={u.id} u={u} x={at(i)} bw={widths[i]} wall={i % 2 === 0 ? pal.a : pal.b} walls={walls} selected={u.id === selectedId || !!marked?.has(u.id)} onSelect={onSelect} />
              ) : (
                <Bay key={u.id} u={u} x={at(i)} bw={widths[i]} wall={i % 2 === 0 ? pal.a : pal.b} balcony={u.balcony == null ? d.balconies : !!u.balcony} selected={u.id === selectedId || !!marked?.has(u.id)} onSelect={onSelect} />
              ))}
            </group>
          </group>
        )
      })}
      {roof && (
        <>
          {/* roof slab + parapet */}
          <mesh position={[0, roofY + SLAB / 2, 0]}><boxGeometry args={[w.L + 0.3, SLAB, WD + 0.3]} /><meshStandardMaterial color="#f6f4ef" /></mesh>
          {[-1, 1].map((s) => <mesh key={`p${s}`} position={[0, roofY + 0.33, s * (WD / 2 + 0.1)]}><boxGeometry args={[w.L + 0.3, 0.34, 0.12]} /><meshStandardMaterial color="#f1efe9" /></mesh>)}
          {[-1, 1].map((s) => <mesh key={`e${s}`} position={[s * (w.L / 2 + 0.1), roofY + 0.33, 0]}><boxGeometry args={[0.12, 0.34, WD + 0.3]} /><meshStandardMaterial color="#f1efe9" /></mesh>)}
        </>
      )}
      {roof && d.roofFeatures && first && (
        <group position={[0, roofY, 0]}>
          <mesh position={[-w.L / 2 + 1.5, FH * 0.5 + 0.1, 0]}><boxGeometry args={[2.3, FH, 2.2]} /><meshStandardMaterial color="#f1efe9" /></mesh>
          <mesh position={[-w.L / 2 + 1.5, FH + 0.18, 0]}><boxGeometry args={[2.6, 0.16, 2.5]} /><meshStandardMaterial color="#e6e2da" /></mesh>
          <group position={[w.L / 2 - 2.6, 0, 0]}>
            {[-1.9, 1.9].map((x) => <mesh key={x} position={[x, 1.1, 0]}><boxGeometry args={[0.3, 2.2, 0.3]} /><meshStandardMaterial color="#f4f2ee" /></mesh>)}
            <mesh position={[0, 2.2, 0]}><boxGeometry args={[4.1, 0.3, 0.3]} /><meshStandardMaterial color="#f4f2ee" /></mesh>
            <mesh position={[0, 1.2, 0]}><boxGeometry args={[3.8, 0.12, 0.12]} /><meshStandardMaterial color="#f4f2ee" /></mesh>
          </group>
        </group>
      )}
    </group>
  )
}

// ---------------- compound: paving, fence or wall, gate, garden ----------------
/** A stretch of chain-link with a rail along the top and bottom. */
function WirePanel({ w, h }: { w: number; h: number }) {
  return (
    <group>
      <mesh position={[0, h / 2 + 0.12, 0]}><planeGeometry args={[w, h]} /><meshBasicMaterial map={wireTexture(w / 0.45, h / 0.45)} transparent depthWrite={false} side={THREE.DoubleSide} toneMapped={false} /></mesh>
      {[0.12, h + 0.12].map((y) => <mesh key={y} position={[0, y, 0]}><boxGeometry args={[w, 0.05, 0.05]} /><meshStandardMaterial color="#6b7280" metalness={0.6} roughness={0.4} /></mesh>)}
    </group>
  )
}

function Compound({ l, d }: { l: Layout; d: Design }) {
  const px = l.X + MARGIN * 2, pz = l.D + MARGIN * 2
  const paver = paverTexture(px / 2.6, pz / 2.6)
  const c = l.courtyard
  const gw = c.x1 - c.x0 - 4.4, gd = c.z1 - c.z0 - 4.4
  const trees = useMemo(() => {
    if (!d.garden || gw < 3 || gd < 3) return []
    const n = Math.min(9, Math.max(2, Math.floor((gw * gd) / 18)))
    return Array.from({ length: n }, (_, i) => {
      const t = (i + 0.5) / n
      return [(c.x0 + c.x1) / 2 + (((i * 0.618) % 1) - 0.5) * gw * 0.85, (c.z0 + c.z1) / 2 + (t - 0.5) * gd * 0.85, 0.8 + ((i * 37) % 5) * 0.12] as [number, number, number]
    })
  }, [d.garden, gw, gd, c.x0, c.x1, c.z0, c.z1])

  const corners: [number, number][] = [[-px / 2, -pz / 2], [px / 2, -pz / 2], [px / 2, pz / 2], [-px / 2, pz / 2]]
  const gateEdge = { N: 0, E: 1, S: 2, W: 3 }[d.gate]
  const pieces: ReactElement[] = []
  const wire = d.fence !== 'wall'
  if (d.wall) {
    for (let e = 0; e < 4; e++) {
      const [ax, az] = corners[e], [bx, bz] = corners[(e + 1) % 4]
      const dx = bx - ax, dz = bz - az, T = Math.hypot(dx, dz), ux = dx / T, uz = dz / T
      const rot = Math.atan2(-uz, ux)
      const count = Math.max(2, Math.round(T / 2.8)), seg = T / count
      const gate = e === gateEdge ? { c: T / 2, w: 4.4 } : null
      const inGate = (t0: number, t1: number) => gate && t1 > gate.c - gate.w / 2 + 0.01 && t0 < gate.c + gate.w / 2 - 0.01
      for (let i = 0; i < count; i++) {
        const t0 = i * seg, t1 = t0 + seg
        if (inGate(t0, t1)) continue
        const mx = ax + ux * (t0 + seg / 2), mz = az + uz * (t0 + seg / 2)
        pieces.push(
          <group key={`s${e}-${i}`} position={[mx, 0, mz]} rotation={[0, rot, 0]}>
            {wire ? <WirePanel w={seg} h={1.35} /> : <>
            <mesh position={[0, 0.3, 0]}><boxGeometry args={[seg, 0.6, 0.28]} /><meshStandardMaterial color="#efece6" /></mesh>
            <mesh position={[0, 1.0, 0]}><boxGeometry args={[seg - 0.3, 0.8, 0.14]} /><meshStandardMaterial map={slatTexture(seg / 1.2, 1)} /></mesh>
            </>}
          </group>,
        )
      }
      const pillarAt = (t: number, big: boolean, key: string) => wire ? (
        <mesh key={key} position={[ax + ux * t, big ? 0.95 : 0.8, az + uz * t]}>
          <cylinderGeometry args={[big ? 0.12 : 0.06, big ? 0.12 : 0.06, big ? 1.9 : 1.6, 8]} /><meshStandardMaterial color="#6b7280" metalness={0.6} roughness={0.4} />
        </mesh>
      ) : (
        <mesh key={key} position={[ax + ux * t, big ? 1.05 : 0.8, az + uz * t]} rotation={[0, rot, 0]}>
          <boxGeometry args={big ? [0.9, 2.1, 0.9] : [0.36, 1.6, 0.36]} />
          {big ? <WallMat kind="brick" w={1} h={2} /> : <meshStandardMaterial color="#efece6" />}
        </mesh>
      )
      for (let i = 0; i <= count; i++) { const t = i * seg; if (gate && t > gate.c - gate.w / 2 + 0.2 && t < gate.c + gate.w / 2 - 0.2) continue; pieces.push(pillarAt(t, false, `p${e}-${i}`)) }
      if (gate) {
        pieces.push(pillarAt(gate.c - gate.w / 2, true, `g0${e}`), pillarAt(gate.c + gate.w / 2, true, `g1${e}`))
        for (const s of [-1, 1]) {
          const t = gate.c + s * (gate.w / 4 + 0.05)
          pieces.push(wire ? (
            <group key={`leaf${s}`} position={[ax + ux * t, 0, az + uz * t]} rotation={[0, rot, 0]}>
              <WirePanel w={gate.w / 2 - 0.5} h={1.5} />
              {[-1, 1].map((k) => <mesh key={k} position={[k * (gate.w / 4 - 0.25), 0.87, 0]}><boxGeometry args={[0.07, 1.55, 0.07]} /><meshStandardMaterial color="#374151" /></mesh>)}
            </group>
          ) : (
            <mesh key={`leaf${s}`} position={[ax + ux * t, 0.9, az + uz * t]} rotation={[0, rot, 0]}>
              <boxGeometry args={[gate.w / 2 - 0.5, 1.6, 0.12]} /><meshStandardMaterial map={slatTexture(2, 1.6)} />
            </mesh>
          ))
        }
        // gate-side brick lodge
        const tl = gate.c + gate.w / 2 + 1.5, nx = uz, nz = -ux
        pieces.push(<mesh key="lodge" position={[ax + ux * tl + nx * 0.9, 0.95, az + uz * tl + nz * 0.9]} rotation={[0, rot, 0]}><boxGeometry args={[1.5, 1.9, 1.5]} /><WallMat kind="brick" w={1.5} h={1.9} /></mesh>)
      }
    }
  }
  return (
    <group>
      <mesh position={[0, 0.02, 0]}><boxGeometry args={[px, 0.05, pz]} /><meshStandardMaterial map={paver} /></mesh>
      {d.garden && gw >= 3 && gd >= 3 && (
        <mesh position={[(c.x0 + c.x1) / 2, 0.07, (c.z0 + c.z1) / 2]}><boxGeometry args={[gw, 0.1, gd]} /><meshStandardMaterial color="#5fa05a" /></mesh>
      )}
      {trees.map(([x, z, s], i) => (
        <group key={i} position={[x, 0, z]} scale={s}>
          <mesh position={[0, 0.5, 0]}><cylinderGeometry args={[0.1, 0.14, 1, 8]} /><meshStandardMaterial color="#6b4a2f" /></mesh>
          <mesh position={[0, 1.5, 0]}><coneGeometry args={[0.8, 1.9, 10]} /><meshStandardMaterial color="#2f7d3b" /></mesh>
        </group>
      ))}
      {pieces}
    </group>
  )
}

/** Name plate floating over a wing, drawn in the scene at a constant screen size. */
function WingTag({ text, on, position }: { text: string; on: boolean; position: [number, number, number] }) {
  const tex = useMemo(() => {
    const c = document.createElement('canvas')
    c.width = 256; c.height = 88
    const g = c.getContext('2d')!
    g.fillStyle = on ? '#0f766e' : 'rgba(15,23,42,.82)'
    g.beginPath(); g.roundRect(4, 4, 248, 80, 20); g.fill()
    if (on) { g.strokeStyle = '#fff'; g.lineWidth = 7; g.stroke() }
    g.fillStyle = '#fff'; g.font = '700 46px system-ui, sans-serif'; g.textAlign = 'center'; g.textBaseline = 'middle'
    g.fillText(text, 128, 46)
    const t = new THREE.CanvasTexture(c)
    t.colorSpace = THREE.SRGBColorSpace
    return t
  }, [text, on])
  useEffect(() => () => tex.dispose(), [tex])
  return (
    <sprite position={position} scale={[0.11, 0.038, 1]} renderOrder={10} raycast={() => null}>
      <spriteMaterial map={tex} sizeAttenuation={false} depthTest={false} toneMapped={false} />
    </sprite>
  )
}

export function WingsScene({ units, design, selectedId, onSelect, walls, maxFloor, minFloor = -Infinity, tags, marked }: { units: UnitSummaryRow[]; design: Design; selectedId: number | null; onSelect: (id: number) => void; walls: WallMode; maxFloor: number; minFloor?: number; tags?: Side[]; marked?: ReadonlySet<number> }) {
  const l = useMemo(() => wingsLayout(units, design), [units, design])
  return (
    <group>
      <Compound l={l} d={walls === 'off' ? { ...design, wall: false } : design} />
      {l.wings.map((w, i) => <Wing key={w.side} w={w} d={design} selectedId={selectedId} onSelect={onSelect} first={i === 0} walls={walls} maxFloor={maxFloor} minFloor={minFloor} marked={marked} />)}
      {l.wings.map((w) => <WingTag key={w.side} text={SIDE_NAME[w.side]} on={!!tags?.includes(w.side)} position={[w.pos[0], (Math.min(w.maxF, maxFloor) + 1 - (Number.isFinite(minFloor) ? minFloor : 0)) * FH + 1.6, w.pos[2]]} />)}
    </group>
  )
}
