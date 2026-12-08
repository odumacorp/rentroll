// Unit naming schemes, shared by the server and the settings dialog.
export const SCHEMES = [
  { pattern: '{letter}{n}', name: 'Letter for each floor', example: 'G1, G2 · A1, A2 · B1' },
  { pattern: '{floor}{nn}', name: 'Floor number + door', example: 'G01 · 101, 102 · 201' },
  { pattern: '{seq}', name: 'One running number', example: '1, 2, 3 … across the building' },
]

const LETTERS = 'ABCDEFGHJKLMNPQRTUVWXYZ'

/** Returns what is wrong with a pattern, or null if it can be used. */
export function patternProblem(p: string): string | null {
  if (!/^(\{(floor|letter|n|nn|seq)\}|[A-Za-z0-9 ./#-])+$/.test(p)) return 'Use letters, numbers, - . / # and the codes {floor} {letter} {n} {nn} {seq}'
  if (p.includes('{seq}')) return null
  if (!/\{nn?\}/.test(p)) return 'Add {n}, {nn} or {seq} so that each unit gets its own number'
  if (!/\{(floor|letter)\}/.test(p)) return 'Add {floor} or {letter}, or use {seq}, so that floors do not repeat names'
  return null
}

export function unitName(pattern: string, floor: number, n: number): string {
  return pattern
    .replaceAll('{floor}', floor === 0 ? 'G' : String(floor))
    .replaceAll('{letter}', floor === 0 ? 'G' : LETTERS[(floor - 1) % LETTERS.length])
    .replaceAll('{nn}', String(n).padStart(2, '0'))
    .replaceAll('{n}', String(n))
    .replaceAll('{seq}', String(n))
}
