const bytes = (n: number) => crypto.getRandomValues(new Uint8Array(n))
export const randomBytes = (n: number) => { const b = bytes(n); return { toString: () => [...b].map((x) => x.toString(16).padStart(2, '0')).join('') } }
export const randomUUID = () => crypto.randomUUID()
export default { randomBytes, randomUUID }
