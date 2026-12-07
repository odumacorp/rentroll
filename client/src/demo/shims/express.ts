// A tiny Express look-alike so the real route files run unchanged in the browser.
type Next = (err?: any) => void
type Handler = (req: any, res: any, next: Next) => any

class Emitter {
  private l: Record<string, Function[]> = {}
  on(e: string, f: Function) { (this.l[e] ??= []).push(f); return this }
  once(e: string, f: Function) { const w = (...a: any[]) => { this.off(e, w); f(...a) }; return this.on(e, w) }
  off(e: string, f: Function) { this.l[e] = (this.l[e] ?? []).filter((x) => x !== f); return this }
  removeListener = this.off
  emit(e: string, ...a: any[]) { (this.l[e] ?? []).slice().forEach((f) => f(...a)); return true }
  listenerCount(e: string) { return (this.l[e] ?? []).length }
}

export class Res extends Emitter {
  code = 200
  headers: Record<string, string> = {}
  chunks: Uint8Array[] = []
  done: Promise<Response>
  private finish!: (r: Response) => void
  constructor() { super(); this.done = new Promise((r) => (this.finish = r)) }
  status(n: number) { this.code = n; return this }
  setHeader(k: string, v: string) { this.headers[k.toLowerCase()] = v }
  json(o: unknown) { this.headers['content-type'] = 'application/json'; this.finish(new Response(JSON.stringify(o), { status: this.code, headers: this.headers })); return this }
  send(s: string) { this.finish(new Response(s, { status: this.code, headers: this.headers })); return this }
  sendFile() { return this.send('') }
  write(c: any) { this.chunks.push(typeof c === 'string' ? new TextEncoder().encode(c) : new Uint8Array(c)); return true }
  end(c?: any) { if (c) this.write(c); this.finish(new Response(new Blob(this.chunks as BlobPart[]), { status: this.code, headers: this.headers })); this.emit('finish') }
}

interface Route { method: string; re: RegExp; keys: string[]; handlers: Handler[] }

export class RouterImpl {
  routes: Route[] = []
  private add(method: string, path: string, handlers: Handler[]) {
    const keys: string[] = []
    const re = new RegExp('^' + path.replace(/:([A-Za-z_]+)/g, (_m, k) => { keys.push(k); return '([^/]+)' }) + '/?$')
    this.routes.push({ method, re, keys, handlers: handlers.flat() as Handler[] })
  }
  get(p: string, ...h: Handler[]) { this.add('GET', p, h) }
  post(p: string, ...h: Handler[]) { this.add('POST', p, h) }
  put(p: string, ...h: Handler[]) { this.add('PUT', p, h) }
  patch(p: string, ...h: Handler[]) { this.add('PATCH', p, h) }
  delete(p: string, ...h: Handler[]) { this.add('DELETE', p, h) }
  /** Run as middleware: finds the first matching route, runs its handlers, otherwise calls next(). */
  handle = (req: any, res: any, next: Next) => {
    for (const r of this.routes) {
      if (r.method !== req.method) continue
      const m = r.re.exec(req.path)
      if (!m) continue
      req.params = Object.fromEntries(r.keys.map((k, i) => [k, decodeURIComponent(m[i + 1])]))
      return runChain(r.handlers, req, res, next)
    }
    next()
  }
}

export function runChain(handlers: (Handler | RouterImpl)[], req: any, res: any, done: Next) {
  let i = 0
  const step: Next = (err) => {
    if (err) return done(err)
    const h = handlers[i++]
    if (!h) return done()
    const fn = h instanceof RouterImpl ? h.handle : h
    try {
      const r = fn(req, res, step)
      if (r && typeof r.then === 'function') r.catch(done)
    } catch (e) { done(e) }
  }
  step()
}

export const Router = () => new RouterImpl()
export default { Router }
