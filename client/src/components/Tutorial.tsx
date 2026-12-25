import { useCallback, useEffect, useLayoutEffect, useRef, useState } from 'react'

export type TourTab = 'home' | 'bills' | 'tenants' | 'properties' | 'plans' | 'settings'
export interface Step { title: string; text: string; tab?: TourTab; target?: string; nav?: string }

/** `nav` finds a top-bar tab by its label; `target` is a CSS selector. A step whose target is not on screen (for example on a phone) shows as a plain card. */
export const MAIN_STEPS: Step[] = [
  { title: 'Welcome to RentRoll', text: 'A one-minute tour of the main places. You can leave at any time, and restart it from the trial bar or the More menu.' },
  { title: 'Your properties', tab: 'home', target: '.switcher', text: 'This is the property you are looking at. Use it to switch between properties or add another.' },
  { title: 'Your building in 3D', tab: 'home', target: '.canvas-wrap', text: 'Every unit is a box. Green is paid up, amber is billed but not due, red is overdue and grey is vacant. Click a unit to add a tenant, issue a bill or record a payment.' },
  { title: 'Bills', tab: 'bills', nav: 'Bills', text: 'See who has paid and who owes. Issue the month’s bills for everyone at once, then record payments as they come in. Money you record shows up under Collected on the Building page.' },
  { title: 'Tenants', tab: 'tenants', nav: 'Tenants', text: 'Add tenants one after another, import a list from Excel, group them, or message several at once. Click a tenant to see their history.' },
  { title: 'Properties', tab: 'properties', nav: 'Properties', text: 'Add more buildings here, give each its own icon or picture, and see them all in one place.' },
  { title: 'Plans and payments', tab: 'plans', nav: 'Plans', text: 'See your subscription, set up M-Pesa so tenants can pay by prompt, and decide whether RentRoll support may help you. Support never gets in without your yes.' },
  { title: 'Settings and prices', tab: 'settings', nav: 'Settings', text: 'Set the rent for each type of unit, rename units, change the property icon and set billing details. New prices apply when you assign a tenant.' },
  { title: 'You are ready', tab: 'home', text: 'Start by pressing a unit in the 3D view, or open Tenants and add your first tenant. You can replay this tour any time.' },
]

export const DESIGN_STEPS: Step[] = [
  { title: 'Design your plot', text: 'Here you shape how your property looks in the 3D model. Nothing you do here changes tenants or bills, and nothing is kept until you press Save design.' },
  { title: 'Live preview', target: '[data-tour="preview"]', text: 'This is your building. Every change you make on the right shows up here straight away. Drag to turn it, scroll to zoom.' },
  { title: '1 · Pick a style', target: '[data-tour="styles"]', text: 'Start with the layout closest to your plot: a simple stack, buildings around a courtyard, or trace your own blueprint. You can switch any time.' },
  { title: '2 · Shape the plot', target: '[data-tour="plot"]', text: 'Tap the sides of the plot that have buildings, and choose where the gate is. Units spread across those sides floor by floor.' },
  { title: '3 · Look and finish', target: '[data-tour="finish"]', text: 'Choose a colour, balconies, a lift tower, a fence and a garden. Shops automatically get a storefront and awning.' },
  { title: 'Add apartments and shops', target: '[data-tour="add"]', text: 'Choose the floors and how many units to add on each side, then press Add. Made a mistake? Undo the last add, or pick units to delete. Units with a tenant are protected.' },
  { title: 'Save your design', target: '[data-tour="save"]', text: 'Happy with the preview? Press Save design. Cancel throws the changes away.' },
]

const find = (s: Step): HTMLElement | null => {
  if (s.nav) return ([...document.querySelectorAll('.tabs > button')] as HTMLElement[]).find((b) => b.offsetParent !== null && b.textContent?.includes(s.nav!)) ?? null
  return s.target ? (document.querySelector(s.target) as HTMLElement | null) : null
}

export function Tutorial({ steps = MAIN_STEPS, go, onClose }: { steps?: Step[]; go?: (t: TourTab) => void; onClose: () => void }) {
  const [i, setI] = useState(0)
  const [rect, setRect] = useState<DOMRect | null>(null)
  const card = useRef<HTMLDivElement>(null)
  const [pos, setPos] = useState<{ top: number; left: number } | null>(null)
  const STEPS = steps
  const s = STEPS[i]
  const last = i === STEPS.length - 1

  useEffect(() => { if (s.tab && go) go(s.tab) }, [i]) // eslint-disable-line react-hooks/exhaustive-deps

  const measure = useCallback(() => {
    const el = find(s)
    if (!el) { setRect(null); return }
    const r = el.getBoundingClientRect()
    if (r.top < 70 || r.bottom > window.innerHeight - 20) el.scrollIntoView({ block: 'center', behavior: 'auto' })
    setRect(el.getBoundingClientRect())
  }, [s])
  // the page needs a moment to show the new tab before the target exists
  useEffect(() => {
    measure()
    const t = [80, 300, 800].map((ms) => window.setTimeout(measure, ms))
    window.addEventListener('resize', measure); window.addEventListener('scroll', measure, { passive: true })
    return () => { t.forEach(clearTimeout); window.removeEventListener('resize', measure); window.removeEventListener('scroll', measure) }
  }, [measure])

  useLayoutEffect(() => {
    const c = card.current; if (!c) return
    const w = c.offsetWidth, h = c.offsetHeight, vw = window.innerWidth, vh = window.innerHeight
    if (!rect) { setPos({ top: Math.max(16, (vh - h) / 2), left: Math.max(16, (vw - w) / 2) }); return }
    const below = rect.bottom + 14 + h <= vh - 12
    const top = below ? rect.bottom + 14 : Math.max(12, rect.top - h - 14)
    setPos({ top: Math.min(top, vh - h - 12), left: Math.min(Math.max(12, rect.left + rect.width / 2 - w / 2), vw - w - 12) })
  }, [rect, i])

  useEffect(() => {
    const k = (e: KeyboardEvent) => { if (e.key === 'Escape') { e.stopPropagation(); onClose() } else if (e.key === 'ArrowRight' && !last) setI((n) => n + 1); else if (e.key === 'ArrowLeft' && i > 0) setI((n) => n - 1) }
    window.addEventListener('keydown', k, true); return () => window.removeEventListener('keydown', k, true)
  }, [i, last, onClose])

  const pad = 6
  return (
    <div className="tour" role="dialog" aria-modal="true" aria-label="Tutorial">
      {rect ? <div className="tour-hole" style={{ top: rect.top - pad, left: rect.left - pad, width: rect.width + pad * 2, height: rect.height + pad * 2 }} /> : <div className="tour-dim" />}
      <div className="tour-card" ref={card} style={pos ? { top: pos.top, left: pos.left } : { visibility: 'hidden' }}>
        <div className="tour-step">Step {i + 1} of {STEPS.length}</div>
        <h3>{s.title}</h3>
        <p>{s.text}</p>
        <div className="tour-actions">
          <button type="button" className="btn ghost sm" onClick={onClose}>{last ? 'Close' : 'Skip'}</button>
          <span style={{ flex: 1 }} />
          {i > 0 && <button type="button" className="btn sm" onClick={() => setI(i - 1)}>Back</button>}
          <button type="button" className="btn primary sm" onClick={() => (last ? onClose() : setI(i + 1))}>{last ? 'Finish' : i === 0 ? 'Start' : 'Next'}</button>
        </div>
        <div className="tour-dots" aria-hidden>{STEPS.map((_, n) => <i key={n} className={n === i ? 'on' : ''} />)}</div>
      </div>
    </div>
  )
}
