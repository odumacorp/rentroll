import type { Side, UnitSummaryRow } from './types'

export type Rect = [number, number, number, number]
export interface BlueprintRoom { id: number; rects: Rect[]; cx: number; cy: number; area: number; slot: number }
export interface BlueprintData { w: number; h: number; walls: Rect[]; rooms: BlueprintRoom[]; close?: number }
export type Palette = 'brick' | 'white' | 'sand' | 'slate'

export interface Design {
  template: 'stack' | 'wings' | 'blueprint'
  preset?: string
  sides: Record<Side, boolean>
  palette: Palette
  balconies: boolean
  roofFeatures: boolean
  wall: boolean
  garden: boolean
  gate: Side
  extra: number
  blueprint?: BlueprintData | null
}

export const SIDES: Side[] = ['N', 'E', 'S', 'W']
export const SIDE_NAME: Record<Side, string> = { N: 'North', E: 'East', S: 'South', W: 'West' }

const base: Omit<Design, 'template' | 'sides' | 'preset'> = { palette: 'brick', balconies: true, roofFeatures: true, wall: true, garden: true, gate: 'S', extra: 0 }
const sides = (s: string): Record<Side, boolean> => ({ N: s.includes('N'), E: s.includes('E'), S: s.includes('S'), W: s.includes('W') })

export const PRESETS: { id: string; name: string; blurb: string; make: () => Design }[] = [
  { id: 'stack', name: 'Classic blocks', blurb: 'Stacked floors of colour blocks. Simple and clear.', make: () => ({ ...base, template: 'stack', preset: 'stack', sides: sides('N') }) },
  { id: 'courtyard', name: 'Courtyard · 4 sides', blurb: 'Apartments on all four sides of the plot, gated compound.', make: () => ({ ...base, template: 'wings', preset: 'courtyard', sides: sides('NESW') }) },
  { id: 'u', name: 'U-shape', blurb: 'Three wings around an open courtyard.', make: () => ({ ...base, template: 'wings', preset: 'u', sides: sides('NEW'), gate: 'S' }) },
  { id: 'l', name: 'L-shape', blurb: 'Two wings meeting at a corner.', make: () => ({ ...base, template: 'wings', preset: 'l', sides: sides('NE'), gate: 'S' }) },
  { id: 'twin', name: 'Twin blocks', blurb: 'Two parallel blocks facing each other.', make: () => ({ ...base, template: 'wings', preset: 'twin', sides: sides('NS'), gate: 'E', palette: 'white' }) },
  { id: 'single', name: 'Single block', blurb: 'One tall block with a front yard.', make: () => ({ ...base, template: 'wings', preset: 'single', sides: sides('N'), gate: 'S', palette: 'sand' }) },
  { id: 'blueprint', name: 'From blueprint', blurb: 'Upload a floor plan and the app builds it.', make: () => ({ ...base, template: 'blueprint', preset: 'blueprint', sides: sides('N'), blueprint: null }) },
]

export function parseDesign(raw: string | null | undefined): Design {
  if (raw) { try { const d = JSON.parse(raw); if (d?.template) return d as Design } catch { /* fall through */ } }
  return PRESETS[0].make()
}

export const activeSides = (d: Design): Side[] => SIDES.filter((s) => d.sides[s])

/** Spread units across the enabled wings, floor by floor. Units pinned to a wing stay there. */
export function arrangeWings(units: UnitSummaryRow[], wings: Side[]): Record<Side, Map<number, UnitSummaryRow[]>> {
  const out = { N: new Map(), E: new Map(), S: new Map(), W: new Map() } as Record<Side, Map<number, UnitSummaryRow[]>>
  const floors = [...new Set(units.map((u) => u.floor))]
  for (const f of floors) {
    const here = units.filter((u) => u.floor === f).sort((a, b) => a.position - b.position)
    const lists: Record<string, UnitSummaryRow[]> = {}
    wings.forEach((w) => (lists[w] = []))
    const rest: UnitSummaryRow[] = []
    here.forEach((u) => (u.wing && lists[u.wing] ? lists[u.wing].push(u) : rest.push(u)))
    const target = Math.floor(here.length / wings.length), extra = here.length % wings.length
    wings.forEach((w, i) => { const want = target + (i < extra ? 1 : 0); while (lists[w].length < want && rest.length) lists[w].push(rest.shift()!) })
    while (rest.length) { const w = wings.reduce((a, b) => (lists[b].length < lists[a].length ? b : a)); lists[w].push(rest.shift()!) }
    wings.forEach((w) => lists[w].length && out[w].set(f, lists[w]))
  }
  return out
}
