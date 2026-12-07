import { isAdminRoute } from './route'

// admins and landlords keep separate sessions
const ADMIN = isAdminRoute()
const TOKEN_KEY = ADMIN ? 'rentroll.admin.token' : 'rentroll.token'
export const getToken = () => localStorage.getItem(TOKEN_KEY)
export const setToken = (t: string | null) => (t ? localStorage.setItem(TOKEN_KEY, t) : localStorage.removeItem(TOKEN_KEY))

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
  if (res.status === 401 && getToken()) { setToken(null); window.dispatchEvent(new Event('rentroll:logout')) }
  throw new ApiError(res.status, msg)
}

const headers = (json = true): HeadersInit => ({ ...(json ? { 'Content-Type': 'application/json' } : {}), ...(getToken() ? { Authorization: `Bearer ${getToken()}` } : {}), ...(!ADMIN && getBuildingId() ? { 'X-Building-Id': getBuildingId()! } : {}) })

export async function api<T = any>(path: string, opts: { method?: string; body?: unknown } = {}): Promise<T> {
  const method = opts.method ?? (opts.body ? 'POST' : 'GET')
  const res = await handle(await fetch('/api' + path, { method, headers: headers(), body: opts.body ? JSON.stringify(opts.body) : undefined }).catch((e) => { trackApi(method, path, 0); throw e }), method, path)
  return res.json()
}

export async function uploadPhotos(unitId: number, files: FileList | File[]) {
  const fd = new FormData()
  Array.from(files).forEach((f) => fd.append('photos', f))
  const res = await handle(await fetch(`/api/units/${unitId}/photos`, { method: 'POST', headers: headers(false), body: fd }), 'POST', `/units/${unitId}/photos`)
  return res.json()
}

/** Opens the bill PDF in a new tab (fetched with the auth header, shown as a blob). */
export async function openBillPdf(billId: number) {
  const win = window.open('', '_blank') // open synchronously so popup blockers allow it
  try {
    const res = await handle(await fetch(`/api/bills/${billId}/pdf`, { headers: headers(false) }))
    const url = URL.createObjectURL(await res.blob())
    if (win) win.location.href = url
    else window.location.href = url
  } catch (e) { win?.close(); throw e }
}
