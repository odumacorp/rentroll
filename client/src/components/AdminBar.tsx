import { adminUrl, hasAdminSession } from '../route'

/** Shown on the public site when the owner is also signed in to /admin, so they can always get back. */
export function AdminBar() {
  if (!hasAdminSession()) return null
  return (
    <a className="admin-bar" href={adminUrl} aria-label="Back to the admin dashboard">
      <span aria-hidden>←</span> Admin dashboard
    </a>
  )
}
