import { useRef, useState } from 'react'
import { type Point, paintLine, wallMask, withWalls } from '../blueprint'
import type { BlueprintData } from '../design'

type Tool = 'select' | 'wall' | 'box' | 'erase'
const TOOLS: [Tool, string, string][] = [
  ['select', 'Select', 'Tap a room to change which unit it is.'],
  ['wall', 'Draw wall', 'Drag to draw a straight wall. It snaps to level, upright and nearby walls.'],
  ['box', 'Draw room', 'Drag from one corner to the other to draw four walls.'],
  ['erase', 'Erase', 'Tap or drag over walls to remove them.'],
]
const WALL = 2
const hue = (slot: number) => (slot < 0 ? '#e5e7eb' : `hsl(${(slot * 47) % 360} 65% 78%)`)

/** The traced (or blank) plan: pick rooms, draw walls by hand, rub them out. */
export function PlanEditor({ bp, selected, onSelect, onWalls }: {
  bp: BlueprintData; selected: number | null; onSelect: (id: number) => void; onWalls: (next: BlueprintData) => void
}) {
  const svg = useRef<SVGSVGElement>(null)
  const [tool, setTool] = useState<Tool>(bp.walls.length ? 'select' : 'box')
  const [brush, setBrush] = useState(6)
  const [drag, setDrag] = useState<Point[] | null>(null)
  const [history, setHistory] = useState<BlueprintData[]>([])

  const point = (e: React.PointerEvent): Point => {
    const p = new DOMPoint(e.clientX, e.clientY).matrixTransform(svg.current!.getScreenCTM()!.inverse())
    return [Math.max(0, Math.min(bp.w, p.x)), Math.max(0, Math.min(bp.h, p.y))]
  }
  /** Pull a point onto a wall that is close by, so corners actually meet. */
  const snap = ([px, py]: Point): Point => {
    let best: Point = [px, py], dist = 4
    for (const [x, y, w, h] of bp.walls) {
      const q: Point = [w <= WALL + 1 ? x + w / 2 : Math.max(x, Math.min(x + w, px)), h <= WALL + 1 ? y + h / 2 : Math.max(y, Math.min(y + h, py))]
      const d = Math.hypot(q[0] - px, q[1] - py)
      if (d < dist) { best = q; dist = d }
    }
    return best
  }
  const straighten = (a: Point, b: Point): Point => {
    const dx = Math.abs(b[0] - a[0]), dy = Math.abs(b[1] - a[1])
    return dy <= dx * 0.18 ? [b[0], a[1]] : dx <= dy * 0.18 ? [a[0], b[1]] : b
  }

  const commit = (mask: Uint8Array) => {
    setHistory((h) => [...h.slice(-29), bp])
    onWalls(withWalls(bp, mask))
  }
  const finish = (pts: Point[]) => {
    const mask = wallMask(bp)
    const a = pts[0], b = pts[pts.length - 1]
    if (tool === 'erase') pts.forEach((p, i) => paintLine(mask, bp.w, bp.h, pts[Math.max(0, i - 1)], p, brush, 0))
    else {
      if (Math.hypot(b[0] - a[0], b[1] - a[1]) < 3) return // a stray tap, not a wall
      const corners: Point[] = tool === 'box' ? [a, [b[0], a[1]], b, [a[0], b[1]], a] : [a, b]
      corners.slice(1).forEach((p, i) => paintLine(mask, bp.w, bp.h, corners[i], p, WALL, 1))
    }
    commit(mask)
  }

  const down = (e: React.PointerEvent) => {
    if (tool === 'select') return
    e.preventDefault()
    e.currentTarget.setPointerCapture(e.pointerId)
    const p = point(e)
    setDrag([tool === 'erase' ? p : snap(p)])
  }
  const move = (e: React.PointerEvent) => {
    if (!drag) return
    const p = point(e)
    setDrag(tool === 'erase' ? [...drag, p] : [drag[0], tool === 'box' ? snap(p) : snap(straighten(drag[0], p))])
  }
  const up = () => { if (drag) finish(drag); setDrag(null) }

  const a = drag?.[0], b = drag?.[drag.length - 1]
  const preview = { fill: 'none', stroke: '#0ea5e9', strokeWidth: WALL, pointerEvents: 'none' as const }

  return (
    <div>
      <div className="seg wide" role="group" aria-label="Wall tools">
        {TOOLS.map(([id, name]) => <button key={id} type="button" className={tool === id ? 'on' : ''} aria-pressed={tool === id} onClick={() => setTool(id)}>{name}</button>)}
      </div>
      <p className="muted small">{TOOLS.find((t) => t[0] === tool)![2]}</p>
      <div className={'bp-stage' + (tool === 'select' ? '' : ' drawing')}>
        <svg ref={svg} viewBox={`0 0 ${bp.w} ${bp.h}`} shapeRendering="crispEdges" role="img" aria-label="Floor plan walls and rooms"
          onPointerDown={down} onPointerMove={move} onPointerUp={up} onPointerCancel={() => setDrag(null)}>
          <rect width={bp.w} height={bp.h} fill="#fff" />
          {bp.rooms.map((r) => r.rects.map((x, i) => (
            <rect key={`${r.id}-${i}`} x={x[0]} y={x[1]} width={x[2]} height={x[3]} fill={r.id === selected ? '#7dd3fc' : hue(r.slot)} onClick={() => tool === 'select' && onSelect(r.id)} style={tool === 'select' ? { cursor: 'pointer' } : undefined} />
          )))}
          {bp.walls.map((x, i) => <rect key={i} x={x[0]} y={x[1]} width={x[2]} height={x[3]} fill="#1f2937" pointerEvents="none" />)}
          {bp.rooms.map((r) => <text key={`t${r.id}`} x={r.cx} y={r.cy} fontSize={bp.h / 16} textAnchor="middle" dominantBaseline="middle" fill="#0f172a" fontWeight="700" pointerEvents="none">{r.slot < 0 ? '–' : r.slot + 1}</text>)}
          {a && b && tool === 'wall' && <line x1={a[0]} y1={a[1]} x2={b[0]} y2={b[1]} {...preview} />}
          {a && b && tool === 'box' && <rect x={Math.min(a[0], b[0])} y={Math.min(a[1], b[1])} width={Math.abs(b[0] - a[0])} height={Math.abs(b[1] - a[1])} {...preview} />}
          {drag && tool === 'erase' && <polyline points={drag.map((p) => p.join(',')).join(' ') + ` ${b![0]},${b![1]}`} fill="none" stroke="rgba(220,38,38,.45)" strokeWidth={brush} strokeLinecap="square" strokeLinejoin="round" pointerEvents="none" />}
        </svg>
      </div>
      <div className="row">
        <button type="button" className="btn sm" disabled={!history.length} onClick={() => { onWalls(history[history.length - 1]); setHistory(history.slice(0, -1)) }}>↶ Undo</button>
        <button type="button" className="btn sm ghost danger" disabled={!bp.walls.length} onClick={() => commit(new Uint8Array(bp.w * bp.h))}>Remove all walls</button>
        {tool === 'erase' && <label className="brush small">Eraser size <input type="range" min={3} max={20} value={brush} onChange={(e) => setBrush(Number(e.target.value))} /></label>}
      </div>
    </div>
  )
}
