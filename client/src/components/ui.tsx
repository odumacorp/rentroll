import { createContext, useCallback, useContext, useEffect, useState, type ReactNode } from 'react'

export function Modal({ title, onClose, children, wide, xl, footer }: { title: string; onClose: () => void; children: ReactNode; wide?: boolean; xl?: boolean; footer?: ReactNode }) {
  useEffect(() => {
    const h = (e: KeyboardEvent) => e.key === 'Escape' && onClose()
    window.addEventListener('keydown', h)
    return () => window.removeEventListener('keydown', h)
  }, [onClose])
  return (
    <div className="overlay" onMouseDown={(e) => e.target === e.currentTarget && onClose()}>
      <div className={'modal' + (wide ? ' wide' : '') + (xl ? ' xl' : '')} role="dialog" aria-modal="true" aria-label={title}>
        <div className="modal-head"><h2>{title}</h2><button className="icon-btn" onClick={onClose} aria-label="Close">✕</button></div>
        <div className="modal-body">{children}</div>
        {footer && <div className="modal-foot">{footer}</div>}
      </div>
    </div>
  )
}

export function Field({ label, hint, children, className }: { label: string; hint?: string; children: ReactNode; className?: string }) {
  return (
    <label className={'field ' + (className ?? '')}>
      <span>{label}</span>
      {children}
      {hint && <small>{hint}</small>}
    </label>
  )
}

export const Chip = ({ color, children }: { color: string; children: ReactNode }) => (
  <span className="chip" style={{ ['--c' as any]: color }}>{children}</span>
)

export const Spinner = ({ label = 'Loading…' }: { label?: string }) => <div className="spinner">{label}</div>
export const ErrorBox = ({ error }: { error: unknown }) => (error ? <div className="error-box">{(error as Error).message}</div> : null)

// ---- toasts ----
const ToastCtx = createContext<(msg: string, kind?: 'ok' | 'err') => void>(() => {})
export const useToast = () => useContext(ToastCtx)
export function ToastProvider({ children }: { children: ReactNode }) {
  const [items, setItems] = useState<{ id: number; msg: string; kind: string }[]>([])
  const push = useCallback((msg: string, kind: 'ok' | 'err' = 'ok') => {
    const id = Math.random()
    setItems((x) => [...x, { id, msg, kind }])
    setTimeout(() => setItems((x) => x.filter((i) => i.id !== id)), 4500)
  }, [])
  return (
    <ToastCtx.Provider value={push}>
      {children}
      <div className="toasts" aria-live="polite">{items.map((i) => <div key={i.id} className={'toast ' + i.kind}>{i.msg}</div>)}</div>
    </ToastCtx.Provider>
  )
}
