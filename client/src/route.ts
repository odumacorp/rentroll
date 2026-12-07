/** The admin console lives at <site>/admin, with its own sign-in and session. */
export const BASE = import.meta.env.BASE_URL
export const isAdminRoute = () => {
  const path = location.pathname.startsWith(BASE) ? location.pathname.slice(BASE.length - 1) : location.pathname
  return /^\/admin\/?$/.test(path)
}
export const adminUrl = `${BASE}admin`
export const hasAdminSession = () => !!localStorage.getItem('rentroll.admin.token')
export const LOGO = `${BASE}oduma-logo.png`
