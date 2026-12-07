import type { BlueprintData, BlueprintRoom, Rect } from './design'

export interface BlueprintOptions { threshold: number | null; invert: boolean; close: number }
export const MAX_SIDE = 180

export interface Loaded { w: number; h: number; lum: Uint8Array; autoThreshold: number }

/** Decode an image file into a small greyscale grid. */
export async function loadBlueprint(source: File | HTMLCanvasElement): Promise<Loaded> {
  let img: CanvasImageSource, iw: number, ih: number
  if (source instanceof HTMLCanvasElement) { img = source; iw = source.width; ih = source.height }
  else {
    const bmp = await createImageBitmap(source)
    img = bmp; iw = bmp.width; ih = bmp.height
  }
  const k = Math.min(1, MAX_SIDE / Math.max(iw, ih))
  const w = Math.max(8, Math.round(iw * k)), h = Math.max(8, Math.round(ih * k))
  const c = document.createElement('canvas'); c.width = w; c.height = h
  const g = c.getContext('2d', { willReadFrequently: true })!
  g.fillStyle = '#fff'; g.fillRect(0, 0, w, h) // transparent PNGs become white paper
  g.drawImage(img, 0, 0, w, h)
  const px = g.getImageData(0, 0, w, h).data
  const lum = new Uint8Array(w * h)
  for (let i = 0; i < w * h; i++) lum[i] = Math.round(0.299 * px[i * 4] + 0.587 * px[i * 4 + 1] + 0.114 * px[i * 4 + 2])
  return { w, h, lum, autoThreshold: otsu(lum) }
}

function otsu(lum: Uint8Array): number {
  const hist = new Array(256).fill(0)
  lum.forEach((v) => hist[v]++)
  const total = lum.length
  let sum = 0; for (let i = 0; i < 256; i++) sum += i * hist[i]
  let sB = 0, wB = 0, best = 0, thr = 128
  for (let t = 0; t < 256; t++) {
    wB += hist[t]; if (!wB) continue
    const wF = total - wB; if (!wF) break
    sB += t * hist[t]
    const mB = sB / wB, mF = (sum - sB) / wF
    const v = wB * wF * (mB - mF) ** 2
    if (v > best) { best = v; thr = t }
  }
  return thr
}

function runsToRects(mask: Uint8Array, w: number, h: number): Rect[] {
  const done: Rect[] = []
  let active = new Map<string, Rect>()
  for (let y = 0; y <= h; y++) {
    const next = new Map<string, Rect>()
    if (y < h) {
      let x = 0
      while (x < w) {
        if (!mask[y * w + x]) { x++; continue }
        let e = x; while (e < w && mask[y * w + e]) e++
        const key = `${x},${e - x}`
        const prev = active.get(key)
        if (prev) { prev[3]++; next.set(key, prev); active.delete(key) } else next.set(key, [x, y, e - x, 1])
        x = e
      }
    }
    active.forEach((r) => done.push(r))
    active = next
  }
  return done
}

function dilate(mask: Uint8Array, w: number, h: number, r: number): Uint8Array {
  if (r <= 0) return mask
  let cur = mask
  for (let i = 0; i < r; i++) {
    const out = new Uint8Array(w * h)
    for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) {
      if (cur[y * w + x] || (x > 0 && cur[y * w + x - 1]) || (x < w - 1 && cur[y * w + x + 1]) || (y > 0 && cur[(y - 1) * w + x]) || (y < h - 1 && cur[(y + 1) * w + x])) out[y * w + x] = 1
    }
    cur = out
  }
  return cur
}

/** Trace walls and detect enclosed rooms. Rooms are found on a gap-closed copy so door openings don't merge them,
 *  while the original (thin) walls are what gets extruded. */
export function analyseBlueprint(l: Loaded, o: BlueprintOptions, prevSlots?: BlueprintData | null): { data: BlueprintData; wallCells: number } {
  const { w, h, lum } = l
  const thr = o.threshold ?? l.autoThreshold
  const wall = new Uint8Array(w * h)
  let wallCells = 0
  for (let i = 0; i < w * h; i++) { const dark = lum[i] <= thr; if (o.invert ? !dark : dark) { wall[i] = 1; wallCells++ } }
  // drop isolated specks
  for (let y = 1; y < h - 1; y++) for (let x = 1; x < w - 1; x++) {
    const i = y * w + x
    if (wall[i] && !wall[i - 1] && !wall[i + 1] && !wall[i - w] && !wall[i + w]) { wall[i] = 0; wallCells-- }
  }
  const rooms = detectRooms(wall, w, h, o.close)
  // unusually large rooms (corridors, halls) default to "common area"; the rest become unit slots in reading order
  const areas = rooms.map((r) => r.area).sort((a, b) => a - b)
  const median = areas[Math.floor(areas.length / 2)] ?? 0
  let n = 0
  const slotted = rooms.map((r, i) => ({ ...r, id: i, slot: prevSlots?.rooms[i] ? prevSlots.rooms[i].slot : r.area > median * 1.8 ? -1 : n++ }))
  return { data: { w, h, walls: runsToRects(wall, w, h), rooms: slotted, close: o.close }, wallCells }
}

/** Enclosed areas of a wall grid, in reading order. Slots are left for the caller to assign. */
function detectRooms(wall: Uint8Array, w: number, h: number, close: number): BlueprintRoom[] {
  const closed = dilate(wall, w, h, close)
  const label = new Int32Array(w * h).fill(-1)
  const comps: { cells: number[]; border: boolean }[] = []
  for (let s = 0; s < w * h; s++) {
    if (closed[s] || label[s] !== -1) continue
    const id = comps.length, cells: number[] = [], stack = [s]
    label[s] = id
    let border = false
    while (stack.length) {
      const c = stack.pop()!; cells.push(c)
      const x = c % w, y = (c / w) | 0
      if (x === 0 || y === 0 || x === w - 1 || y === h - 1) border = true
      if (x > 0 && !closed[c - 1] && label[c - 1] === -1) { label[c - 1] = id; stack.push(c - 1) }
      if (x < w - 1 && !closed[c + 1] && label[c + 1] === -1) { label[c + 1] = id; stack.push(c + 1) }
      if (y > 0 && !closed[c - w] && label[c - w] === -1) { label[c - w] = id; stack.push(c - w) }
      if (y < h - 1 && !closed[c + w] && label[c + w] === -1) { label[c + w] = id; stack.push(c + w) }
    }
    comps.push({ cells, border })
  }
  const minArea = Math.max(12, Math.round(w * h * 0.004))
  let rooms = comps.filter((c) => !c.border && c.cells.length >= minArea).map((c) => {
    const m = new Uint8Array(w * h)
    let sx = 0, sy = 0
    c.cells.forEach((i) => { m[i] = 1; sx += i % w; sy += (i / w) | 0 })
    return { id: 0, rects: runsToRects(m, w, h), cx: sx / c.cells.length, cy: sy / c.cells.length, area: c.cells.length, slot: 0 }
  })
  // reading order: bands of rows, then left to right
  const band = h / 10
  rooms.sort((a, b) => Math.round(a.cy / band) - Math.round(b.cy / band) || a.cx - b.cx)
  rooms = rooms.slice(0, 250)
  return rooms
}

// ---------------- manual wall editing ----------------

export const blankPlan = (): BlueprintData => ({ w: 180, h: 120, walls: [], rooms: [], close: 1 })

export type Point = [number, number]

export function wallMask(bp: BlueprintData): Uint8Array {
  const m = new Uint8Array(bp.w * bp.h)
  for (const [x, y, rw, rh] of bp.walls) for (let j = y; j < Math.min(bp.h, y + rh); j++) for (let i = x; i < Math.min(bp.w, x + rw); i++) m[j * bp.w + i] = 1
  return m
}

/** Stamp a square brush along a line: value 1 draws wall, 0 erases it. */
export function paintLine(mask: Uint8Array, w: number, h: number, a: Point, b: Point, size: number, value: 0 | 1) {
  const steps = Math.max(1, Math.ceil(Math.max(Math.abs(b[0] - a[0]), Math.abs(b[1] - a[1]))))
  for (let s = 0; s <= steps; s++) {
    const x0 = Math.round(a[0] + ((b[0] - a[0]) * s) / steps - size / 2), y0 = Math.round(a[1] + ((b[1] - a[1]) * s) / steps - size / 2)
    for (let y = Math.max(0, y0); y < Math.min(h, y0 + size); y++) for (let x = Math.max(0, x0); x < Math.min(w, x0 + size); x++) mask[y * w + x] = value
  }
}

/** Rebuild walls and rooms after an edit. Each room keeps the unit slot of the old room it overlaps most. */
export function withWalls(bp: BlueprintData, mask: Uint8Array): BlueprintData {
  const { w, h } = bp
  const close = bp.close ?? 3
  const owner = new Int32Array(w * h).fill(-1)
  bp.rooms.forEach((r, i) => r.rects.forEach(([x, y, rw, rh]) => { for (let j = y; j < y + rh; j++) owner.fill(i, j * w + x, j * w + x + rw) }))
  const found = detectRooms(mask, w, h, close)
  const matches = found.map((r) => {
    const hits = new Map<number, number>()
    r.rects.forEach(([x, y, rw, rh]) => { for (let j = y; j < y + rh; j++) for (let i = x; i < x + rw; i++) { const o = owner[j * w + i]; if (o >= 0) hits.set(o, (hits.get(o) ?? 0) + 1) } })
    const best = [...hits].sort((a, b) => b[1] - a[1])[0]
    return best ? { old: best[0], cells: best[1] } : null
  })
  // when a room is split, the bigger half keeps the old slot
  const slot: (number | undefined)[] = found.map(() => undefined)
  const claimed = new Set<number>()
  matches.map((m, i) => ({ m, i })).filter((x) => x.m).sort((a, b) => b.m!.cells - a.m!.cells).forEach(({ m, i }) => {
    if (!claimed.has(m!.old)) { claimed.add(m!.old); slot[i] = bp.rooms[m!.old].slot }
  })
  const used = new Set(slot)
  let n = 0
  const next = () => { while (used.has(n)) n++; used.add(n); return n }
  return { ...bp, close, walls: runsToRects(mask, w, h), rooms: found.map((r, i) => ({ ...r, id: i, slot: slot[i] ?? next() })) }
}

/** A tidy demo plan so the feature can be tried without a file. */
export function sampleBlueprintCanvas(): HTMLCanvasElement {
  const c = document.createElement('canvas'); c.width = 720; c.height = 480
  const g = c.getContext('2d')!
  g.fillStyle = '#fff'; g.fillRect(0, 0, 720, 480)
  g.strokeStyle = '#111'; g.lineWidth = 8; g.lineCap = 'square'
  const line = (x1: number, y1: number, x2: number, y2: number) => { g.beginPath(); g.moveTo(x1, y1); g.lineTo(x2, y2); g.stroke() }
  g.strokeRect(30, 30, 660, 420)
  // central corridor walls, with door gaps
  line(30, 190, 140, 190); line(160, 190, 320, 190); line(340, 190, 500, 190); line(520, 190, 690, 190)
  line(30, 290, 140, 290); line(160, 290, 320, 290); line(340, 290, 500, 290); line(520, 290, 690, 290)
  // partitions
  line(190, 30, 190, 190); line(360, 30, 360, 190); line(530, 30, 530, 190)
  line(190, 290, 190, 450); line(360, 290, 360, 450); line(530, 290, 530, 450)
  return c
}
