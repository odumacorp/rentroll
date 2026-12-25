import { useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react'
import * as THREE from 'three'
import type { UnitSummaryRow } from '../types'
import type { BlueprintRoom, Design } from '../design'
import { STATUS_COLOR } from '../util'
import { type WallMode, isDarkText, labelTexture } from './three-common'
import { AddSpot } from './AddSpot'

const WORLD = 26, WALL_H = 1.5, ROOM_H = 1.0, FLOOR_STEP = 1.75

export function blueprintExtent(design: Design, units: UnitSummaryRow[]) {
  const bp = design.blueprint
  const floors = new Set(units.map((u) => u.floor)).size || 1
  const k = bp ? WORLD / Math.max(bp.w, bp.h) : 1
  const w = bp ? bp.w * k : 10, h = bp ? bp.h * k : 10
  return { radius: Math.hypot(w, h) / 2 + 2, height: floors * FLOOR_STEP + 1 }
}

function RoomBlock({ room, unit, height, floorY, k, bp, selected, onSelect }: { height: number; room: BlueprintRoom; unit?: UnitSummaryRow; floorY: number; k: number; bp: { w: number; h: number }; selected: boolean; onSelect: (id: number) => void }) {
  const [hover, setHover] = useState(false)
  const common = room.slot < 0
  const color = unit ? STATUS_COLOR[unit.status] : common ? '#e5e7eb' : '#f1f5f9'
  const biggest = room.rects.reduce((a, r) => (r[2] * r[3] > a[2] * a[3] ? r : a), room.rects[0])
  const tex = useMemo(() => (unit ? labelTexture(unit.label, unit.tenant_name?.split(' ')[0] ?? 'Vacant', isDarkText(unit.status)) : null), [unit?.label, unit?.tenant_name, unit?.status]) // eslint-disable-line react-hooks/exhaustive-deps
  useEffect(() => () => tex?.dispose(), [tex])
  const cx = (biggest[0] + biggest[2] / 2 - bp.w / 2) * k, cz = (biggest[1] + biggest[3] / 2 - bp.h / 2) * k
  const lw = Math.min(2.4, biggest[2] * k * 0.9, biggest[3] * k * 1.8)
  const handlers = unit ? {
    onClick: (e: any) => { e.stopPropagation(); onSelect(unit.id) },
    onPointerOver: (e: any) => { e.stopPropagation(); setHover(true); document.body.style.cursor = 'pointer' },
    onPointerOut: () => { setHover(false); document.body.style.cursor = '' },
  } : {}
  return (
    <group name={unit ? `unit-${unit.id}` : undefined} {...handlers}>
      {room.rects.map((r, i) => {
        const w = r[2] * k, d = r[3] * k
        const x = (r[0] + r[2] / 2 - bp.w / 2) * k, z = (r[1] + r[3] / 2 - bp.h / 2) * k
        return (
          <group key={i} position={[x, floorY + height / 2, z]}>
            {selected && <mesh scale={[1.05, 1.08, 1.05]}><boxGeometry args={[w, height, d]} /><meshBasicMaterial color="#0ea5e9" side={THREE.BackSide} /></mesh>}
            <mesh>
              <boxGeometry args={[w, height, d]} />
              <meshStandardMaterial color={color} emissive={color} emissiveIntensity={unit ? (hover ? 0.5 : selected ? 0.3 : 0.08) : 0} roughness={0.6} transparent={!unit} opacity={unit ? 1 : 0.7} />
            </mesh>
          </group>
        )
      })}
      {tex && lw > 0.4 && (
        <mesh position={[cx, floorY + height + 0.015, cz]} rotation={[-Math.PI / 2, 0, 0]}>
          <planeGeometry args={[lw, lw / 2]} /><meshBasicMaterial map={tex} transparent toneMapped={false} />
        </mesh>
      )}
    </group>
  )
}

function Walls({ rects, floors, height, k, bp, glass }: { glass?: boolean; height: number; rects: [number, number, number, number][]; floors: number[]; k: number; bp: { w: number; h: number } }) {
  const ref = useRef<THREE.InstancedMesh>(null)
  const count = rects.length * floors.length
  useLayoutEffect(() => {
    const m = ref.current
    if (!m) return
    const o = new THREE.Object3D()
    let n = 0
    floors.forEach((fi) => rects.forEach((r) => {
      o.position.set((r[0] + r[2] / 2 - bp.w / 2) * k, fi * FLOOR_STEP + height / 2, (r[1] + r[3] / 2 - bp.h / 2) * k)
      o.scale.set(r[2] * k, height, r[3] * k)
      o.updateMatrix(); m.setMatrixAt(n++, o.matrix)
    }))
    m.instanceMatrix.needsUpdate = true
  }, [rects, floors, height, k, bp.w, bp.h])
  if (!count) return null
  return (
    <instancedMesh ref={ref} args={[undefined, undefined, count]} key={count}>
      <boxGeometry args={[1, 1, 1]} />
      <meshStandardMaterial color="#f3f1ec" roughness={0.9} transparent={!!glass} opacity={glass ? 0.14 : 1} depthWrite={!glass} />
    </instancedMesh>
  )
}

export function BlueprintScene({ units, design, selectedId, onSelect, walls, maxFloor, minFloor = -Infinity, glass, marked }: { glass?: boolean; units: UnitSummaryRow[]; design: Design; selectedId: number | null; onSelect: (id: number) => void; walls: WallMode; maxFloor: number; minFloor?: number; marked?: ReadonlySet<number> }) {
  const bp = design.blueprint
  const floorList = useMemo(() => [...new Set(units.map((u) => u.floor))].sort((a, b) => a - b), [units])
  const byFloor = useMemo(() => {
    const m = new Map<number, UnitSummaryRow[]>()
    floorList.forEach((f) => m.set(f, units.filter((u) => u.floor === f).sort((a, b) => a.position - b.position)))
    return m
  }, [units, floorList])
  if (!bp) return <mesh position={[0, 0.5, 0]}><boxGeometry args={[4, 1, 4]} /><meshStandardMaterial color="#cbd5e1" /></mesh>
  const k = WORLD / Math.max(bp.w, bp.h)
  const shown = floorList.filter((f) => f <= maxFloor && f >= minFloor)
  const fIdx = shown.map((_, i) => i)
  return (
    <group>
      <mesh position={[0, -0.04, 0]}><boxGeometry args={[bp.w * k + 4, 0.08, bp.h * k + 4]} /><meshStandardMaterial color="#c9c4b8" /></mesh>
      {shown.map((f, i) => (
        <group key={f}>
          <mesh position={[0, i * FLOOR_STEP - 0.07 + 0.01, 0]}><boxGeometry args={[bp.w * k + 0.5, 0.14, bp.h * k + 0.5]} /><meshStandardMaterial color="#8d97a5" /></mesh>
          {bp.rooms.map((r) => {
            const spot = r.slot >= 0 ? byFloor.get(f)?.[r.slot] : undefined
            const unit = spot?.blank ? undefined : spot
            const height = walls === 'full' ? ROOM_H : 0.1
            return (
              <group key={r.id}>
                <RoomBlock height={height} room={r} unit={unit} floorY={i * FLOOR_STEP} k={k} bp={bp} selected={!!unit && (unit.id === selectedId || !!marked?.has(unit.id))} onSelect={onSelect} />
                {spot?.blank && <AddSpot position={[(r.cx - bp.w / 2) * k, i * FLOOR_STEP + height + 0.6, (r.cy - bp.h / 2) * k]} onAdd={() => onSelect(spot.id)} />}
              </group>
            )
          })}
        </group>
      ))}
      {walls !== 'off' && !glass && <Walls height={walls === 'full' ? WALL_H : 0.4} rects={bp.walls} floors={fIdx} k={k} bp={bp} glass={glass} />}
    </group>
  )
}
