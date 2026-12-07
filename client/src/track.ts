// Lightweight, privacy-friendly usage tracking. Sends: page/screen names, button labels, action names,
// errors, a random visitor id, device class and traffic source. Never sends typed values, names or emails.
type EventType = 'pageview' | 'click' | 'action' | 'error' | 'api_error' | 'perf'
interface Ev { type: EventType; name?: string; path?: string; props?: Record<string, unknown> }

const ENDPOINT = (import.meta.env.VITE_TRACK_URL as string | undefined) ?? '/api/track'
const rand = () => crypto.getRandomValues(new Uint8Array(9)).reduce((s, b) => s + b.toString(36).padStart(2, '0'), '').slice(0, 14)

const dnt = typeof navigator !== 'undefined' && (navigator.doNotTrack === '1' || (window as any).doNotTrack === '1')
import { isAdminRoute } from './route'
// the site owner browsing their own site (admin session present) should not skew the numbers
let enabled = !dnt && !isAdminRoute() && !localStorage.getItem('rentroll.admin.token')
let queue: Ev[] = []
let timer: number | undefined

function visitor(): string {
  let v = localStorage.getItem('rr.v'); if (!v) { v = rand(); localStorage.setItem('rr.v', v) }
  return v
}
function session(): string {
  const now = Date.now()
  const raw = sessionStorage.getItem('rr.s'); const [id, last] = raw ? raw.split('|') : ['', '0']
  const s = id && now - Number(last) < 30 * 60_000 ? id : rand()
  sessionStorage.setItem('rr.s', `${s}|${now}`)
  return s
}

const q = new URLSearchParams(location.search)
const campaign = q.get('c') ?? sessionStorage.getItem('rr.c') ?? null
if (q.get('c')) sessionStorage.setItem('rr.c', q.get('c')!)
const source = (() => {
  const saved = sessionStorage.getItem('rr.src'); if (saved) return saved
  let s = q.get('utm_source')
  if (!s && document.referrer) { try { const h = new URL(document.referrer).hostname.replace(/^www\./, ''); if (h && h !== location.hostname) s = h } catch { /* ignore */ } }
  s = (s ?? 'direct').toLowerCase().slice(0, 60); sessionStorage.setItem('rr.src', s); return s
})()

const ua = navigator.userAgent
const device = /iPad|Tablet/i.test(ua) ? 'tablet' : /Mobi|Android|iPhone/i.test(ua) ? 'mobile' : 'desktop'
const browser = /Edg\//.test(ua) ? 'Edge' : /OPR\/|Opera/.test(ua) ? 'Opera' : /Chrome\//.test(ua) ? 'Chrome' : /Firefox\//.test(ua) ? 'Firefox' : /Safari\//.test(ua) ? 'Safari' : 'Other'

export function flush() {
  if (!queue.length) return
  const events = queue.splice(0, 50)
  try {
    fetch(ENDPOINT, { method: 'POST', keepalive: true, headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ visitor: visitor(), session: session(), source, campaign, device, browser, events }) }).catch(() => {})
  } catch { /* tracking must never break the app */ }
  if (queue.length) flush()
}

let paused = false
/** Pause tracking (e.g. while the site owner browses their own admin dashboard). */
export const pauseTracking = (p: boolean) => { paused = p }

export function track(type: EventType, name?: string, props?: Record<string, unknown>) {
  if (!enabled || paused) return
  queue.push({ type, name: name?.slice(0, 200), path: location.pathname.slice(0, 200), props })
  if (queue.length >= 20) return flush()
  window.clearTimeout(timer); timer = window.setTimeout(flush, 3000)
}
export const pageview = (name: string) => track('pageview', name)
export const action = (name: string, props?: Record<string, unknown>) => track('action', name, props)

/** Map API calls that matter to product-usage actions. */
const ACTIONS: [string, RegExp, string][] = [
  ['POST', /^\/billing\/generate$/, 'bills_generated'], ['POST', /^\/units\/\d+\/bills$/, 'bills_generated'], ['POST', /^\/payments$/, 'payment_recorded'],
  ['POST', /^\/notify\//, 'notification_sent'], ['POST', /^\/bills\/\d+\/send$/, 'notification_sent'], ['POST', /^\/buildings$/, 'property_created'],
  ['POST', /^\/units\/\d+\/lease$/, 'tenant_added'], ['PUT', /^\/building\/design$/, 'design_saved'], ['POST', /^\/units\/\d+\/photos$/, 'photo_uploaded'],
]
export function trackApi(method: string, path: string, status: number) {
  if (path.startsWith('/track') || path.startsWith('/admin')) return
  if (status >= 500 || status === 0) track('api_error', `${status} ${method} ${path.replace(/\d+/g, ':id').split('?')[0]}`)
  else if (status < 300) ACTIONS.find(([m, re]) => m === method && re.test(path)) && action(ACTIONS.find(([m, re]) => m === method && re.test(path))![2])
}

export function initTracking() {
  if (!enabled) return
  // first load timing
  window.addEventListener('load', () => setTimeout(() => {
    const nav = performance.getEntriesByType('navigation')[0] as PerformanceNavigationTiming | undefined
    if (nav) track('perf', 'page_load', { load_ms: Math.round(nav.loadEventEnd), dom_ms: Math.round(nav.domContentLoadedEventEnd) })
  }, 0))
  // clicks on buttons and links: label only, never form values
  document.addEventListener('click', (e) => {
    const el = (e.target as HTMLElement | null)?.closest?.('button, a, [role=button], [data-track]') as HTMLElement | null
    if (!el) return
    const label = el.dataset.track ?? el.getAttribute('aria-label') ?? el.textContent?.replace(/\s+/g, ' ').trim()
    if (label) track('click', label.slice(0, 60))
  }, true)
  window.addEventListener('error', (e) => track('error', (e.message || 'Script error').slice(0, 200), { source: String(e.filename ?? '').split('/').pop(), line: e.lineno, col: e.colno, stack: String((e.error as Error | undefined)?.stack ?? '').slice(0, 800) }))
  window.addEventListener('unhandledrejection', (e) => { const r: any = e.reason; track('error', `Unhandled: ${String(r?.message ?? r).slice(0, 180)}`, { stack: String(r?.stack ?? '').slice(0, 800) }) })
  document.addEventListener('visibilitychange', () => document.visibilityState === 'hidden' && flush())
  window.addEventListener('pagehide', flush)
}
