import { isAdminRoute } from './route'

// admins and landlords keep separate sessions
const ADMIN = isAdminRoute()
const TOKEN_KEY = ADMIN ? 'rentroll.admin.token' : 'rentroll.token'
// A support session (staff helping a landlord) lives in this browser tab only, so it never replaces anyone's own sign-in.
const SUPPORT_KEY = 'rentroll.support.token'
if (!ADMIN && typeof location !== 'undefined') {
  const m = /[#&]support=([a-f0-9]{64})/.exec(location.hash)
  if (m) { sessionStorage.setItem(SUPPORT_KEY, m[1]); history.replaceState(null, '', location.pathname + location.search) }
}
export const inSupportMode = () => !ADMIN && !!sessionStorage.getItem(SUPPORT_KEY)
export const exitSupportMode = () => { sessionStorage.removeItem(SUPPORT_KEY); location.reload() }
export const getToken = () => (!ADMIN && sessionStorage.getItem(SUPPORT_KEY)) || localStorage.getItem(TOKEN_KEY)
export const setToken = (t: string | null) => {
  // a different account must never inherit the previous account's selected property
  if (!ADMIN) localStorage.removeItem('rentroll.building')
  if (!ADMIN && !t) sessionStorage.removeItem(SUPPORT_KEY)
  t ? localStorage.setItem(TOKEN_KEY, t) : localStorage.removeItem(TOKEN_KEY)
}

/** Set VITE_API_URL (e.g. https://api.example.com) to talk to a hosted server; empty = same origin / in-browser demo. */
export const API_URL = ((import.meta.env.VITE_API_URL as string | undefined) ?? '').replace(/\/$/, '')
export const assetUrl = (u: string | null | undefined) => (u && u.startsWith('/') ? API_URL + u : u ?? null)

const BUILDING_KEY = 'rentroll.building'
export const getBuildingId = () => localStorage.getItem(BUILDING_KEY)
export const setBuildingId = (id: number | string | null) => (id == null ? localStorage.removeItem(BUILDING_KEY) : localStorage.setItem(BUILDING_KEY, String(id)))

export class ApiError extends Error { constructor(public status: number, message: string) { super(message) } }

import { trackApi } from './track'

async function handle(res: Response, method = 'GET', path = '') {
  trackApi(method, path, res.status)
  if (res.ok) return res
  let msg = res.statusText
  try { msg = (await res.json()).error ?? msg } catch { /* not json */ }
  if (res.status === 401 && getToken()) {
    // an admin is only signed out if the server also rejects the session itself: one odd answer (an unknown page, an old server) is not a sign-out
    if (ADMIN && path !== '/admin/me') {
      const still = await fetch(API_URL + '/api/admin/me', { headers: headers(false) }).then((r) => r.ok).catch(() => false)
      if (still) throw new ApiError(res.status, msg)
    }
    setToken(null); window.dispatchEvent(new Event('rentroll:logout'))
  }
  throw new ApiError(res.status, msg)
}

const headers = (json = true): HeadersInit => ({ ...(json ? { 'Content-Type': 'application/json' } : {}), ...(getToken() ? { Authorization: `Bearer ${getToken()}` } : {}), ...(!ADMIN && getBuildingId() ? { 'X-Building-Id': getBuildingId()! } : {}) })

export async function api<T = any>(path: string, opts: { method?: string; body?: unknown } = {}): Promise<T> {
  try { return await call<T>(path, opts) } catch (e) {
    // the remembered property is not ours (old session, deleted property): forget it and retry once with the default
    if (e instanceof ApiError && e.status === 403 && getBuildingId()) { setBuildingId(null); return call<T>(path, opts) }
    throw e
  }
}

async function call<T>(path: string, opts: { method?: string; body?: unknown }): Promise<T> {
  const method = opts.method ?? (opts.body ? 'POST' : 'GET')
  const res = await handle(await fetch(API_URL + '/api' + path, { method, headers: headers(), body: opts.body ? JSON.stringify(opts.body) : undefined }).catch((e) => { trackApi(method, path, 0); throw e }), method, path)
  return res.json()
}

export async function uploadPhotos(unitId: number, files: FileList | File[]) {
  const fd = new FormData()
  Array.from(files).forEach((f) => fd.append('photos', f))
  const res = await handle(await fetch(`${API_URL}/api/units/${unitId}/photos`, { method: 'POST', headers: headers(false), body: fd }), 'POST', `/units/${unitId}/photos`)
  return res.json()
}

/** Opens the bill PDF in a new tab (fetched with the auth header, shown as a blob). */
export async function openBillPdf(billId: number) {
  const win = window.open('', '_blank') // open synchronously so popup blockers allow it
  try {
    const res = await handle(await fetch(`${API_URL}/api/bills/${billId}/pdf`, { headers: headers(false) }))
    const url = URL.createObjectURL(await res.blob())
    if (win) win.location.href = url
    else window.location.href = url
  } catch (e) { win?.close(); throw e }
}

export async function downloadReport(from: string, to: string, name: string) {
  const res = await handle(await fetch(`${API_URL}/api/report.pdf?from=${from}&to=${to}`, { headers: headers(false) }))
  const a = document.createElement('a')
  a.href = URL.createObjectURL(await res.blob())
  a.download = `${name.replace(/[^\w -]+/g, '').trim() || 'property'} report ${from} to ${to}.pdf`
  a.click()
  setTimeout(() => URL.revokeObjectURL(a.href), 1000)
}

/** A statement for chosen tenants: their whole history, or a date range. */
export async function downloadTenantReport(ids: number[], from: string | undefined, to: string | undefined, label: string) {
  const qs = new URLSearchParams({ ids: ids.join(',') })
  if (from) qs.set('from', from)
  if (to) qs.set('to', to)
  const res = await handle(await fetch(`${API_URL}/api/tenants/report.pdf?${qs}`, { headers: headers(false) }))
  const a = document.createElement('a')
  a.href = URL.createObjectURL(await res.blob())
  a.download = `${label.replace(/[^\w -]+/g, '').trim() || 'tenants'} statement${from || to ? ` ${from ?? ''} to ${to ?? ''}` : ''}.pdf`
  a.click()
  setTimeout(() => URL.revokeObjectURL(a.href), 1000)
}

/** An admin who signed in on the public site: move that session to the admin console and go there. */
export function adoptAdminSession(token: string) {
  localStorage.setItem('rentroll.admin.token', token)
  localStorage.removeItem('rentroll.token'); localStorage.removeItem('rentroll.building')
  location.replace(`${import.meta.env.BASE_URL}admin`)
}
