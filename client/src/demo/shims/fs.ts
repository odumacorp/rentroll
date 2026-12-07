// In-memory file system: just enough for uploaded photos.
export const files = new Map<string, string | Uint8Array>()
const key = (p: string) => p.split('/').pop()!
const fs = {
  mkdirSync() {},
  existsSync: (p: string) => files.has(key(p)),
  writeFileSync: (p: string, data: string | Uint8Array) => { files.set(key(p), data) },
  readFileSync: (p: string) => files.get(key(p)),
  rmSync: (p: string) => { files.delete(key(p)) },
}
export default fs
export const { mkdirSync, existsSync, writeFileSync, readFileSync, rmSync } = fs
