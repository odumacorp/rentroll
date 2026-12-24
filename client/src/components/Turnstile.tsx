import { useEffect, useRef } from 'react'

export const TURNSTILE_SITE_KEY = (import.meta.env.VITE_TURNSTILE_SITE_KEY as string | undefined) ?? ''

declare global { interface Window { turnstile?: { render: (el: HTMLElement, o: Record<string, unknown>) => string; remove: (id: string) => void } } }

let loading: Promise<void> | null = null
const load = () => (loading ??= new Promise<void>((ok, bad) => {
  if (window.turnstile) return ok()
  const s = document.createElement('script')
  s.src = 'https://challenges.cloudflare.com/turnstile/v0/api.js?render=explicit'
  s.async = true; s.onload = () => ok(); s.onerror = () => { loading = null; bad(new Error('Could not load the human check')) }
  document.head.appendChild(s)
}))

/** Cloudflare's "are you human" check. Renders nothing when no site key is configured (local development). */
export function Turnstile({ onToken }: { onToken: (t: string) => void }) {
  const box = useRef<HTMLDivElement>(null)
  useEffect(() => {
    if (!TURNSTILE_SITE_KEY) return
    let id: string | undefined, dead = false
    load().then(() => {
      if (dead || !box.current || !window.turnstile) return
      id = window.turnstile.render(box.current, { sitekey: TURNSTILE_SITE_KEY, callback: (t: string) => onToken(t), 'expired-callback': () => onToken(''), 'error-callback': () => onToken('') })
    }).catch(() => onToken(''))
    return () => { dead = true; if (id && window.turnstile) window.turnstile.remove(id) }
  }, [onToken])
  return TURNSTILE_SITE_KEY ? <div ref={box} style={{ margin: '8px 0' }} /> : null
}
