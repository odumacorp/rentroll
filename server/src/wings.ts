// Shared by the 3D view (client) and the PDF report (server), so both put each unit on the same wing.
export type Side = 'N' | 'E' | 'S' | 'W'

/** Spread units across the enabled wings, floor by floor. Units pinned to a wing stay there. */
export function arrangeWings<U extends { floor: number; position: number; wing: Side | null }>(units: U[], wings: Side[]): Record<Side, Map<number, U[]>> {
  const out = { N: new Map(), E: new Map(), S: new Map(), W: new Map() } as Record<Side, Map<number, U[]>>
  const floors = [...new Set(units.map((u) => u.floor))]
  for (const f of floors) {
    const here = units.filter((u) => u.floor === f).sort((a, b) => a.position - b.position)
    const lists: Record<string, U[]> = {}
    wings.forEach((w) => (lists[w] = []))
    const rest: U[] = []
    here.forEach((u) => (u.wing && lists[u.wing] ? lists[u.wing].push(u) : rest.push(u)))
    const target = Math.floor(here.length / wings.length), extra = here.length % wings.length
    wings.forEach((w, i) => { const want = target + (i < extra ? 1 : 0); while (lists[w].length < want && rest.length) lists[w].push(rest.shift()!) })
    while (rest.length) { const w = wings.reduce((a, b) => (lists[b].length < lists[a].length ? b : a)); lists[w].push(rest.shift()!) }
    wings.forEach((w) => lists[w].length && out[w].set(f, lists[w]))
  }
  return out
}
