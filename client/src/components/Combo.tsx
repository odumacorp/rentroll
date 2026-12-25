import { useId, useMemo, useRef, useState } from 'react'

/** A text box that suggests matches while you type, like a search dropdown. Typing something not in the list is allowed. */
export function Combo({ value, onChange, options, placeholder, id, required }: { value: string; onChange: (v: string) => void; options: string[]; placeholder?: string; id?: string; required?: boolean }) {
  const [open, setOpen] = useState(false)
  const [hi, setHi] = useState(0)
  const list = useId()
  const box = useRef<HTMLDivElement>(null)
  const shown = useMemo(() => {
    const q = value.trim().toLowerCase()
    const starts = options.filter((o) => o.toLowerCase().startsWith(q)), has = options.filter((o) => !o.toLowerCase().startsWith(q) && o.toLowerCase().includes(q))
    return (q ? [...starts, ...has] : options).slice(0, 8)
  }, [value, options])
  const pick = (v: string) => { onChange(v); setOpen(false) }
  return (
    <div className="combo" ref={box} onBlur={(e) => { if (!box.current?.contains(e.relatedTarget as Node)) setOpen(false) }}>
      <input
        id={id} value={value} placeholder={placeholder} required={required} autoComplete="off" role="combobox" aria-expanded={open} aria-controls={list} aria-autocomplete="list"
        onChange={(e) => { onChange(e.target.value); setOpen(true); setHi(0) }}
        onFocus={() => setOpen(true)}
        onKeyDown={(e) => {
          if (e.key === 'ArrowDown') { e.preventDefault(); setOpen(true); setHi((h) => Math.min(h + 1, shown.length - 1)) }
          else if (e.key === 'ArrowUp') { e.preventDefault(); setHi((h) => Math.max(h - 1, 0)) }
          else if (e.key === 'Enter' && open && shown[hi]) { e.preventDefault(); pick(shown[hi]) }
          else if (e.key === 'Escape') setOpen(false)
        }}
      />
      <button type="button" className="combo-caret" tabIndex={-1} aria-label="Show suggestions" onMouseDown={(e) => { e.preventDefault(); setOpen((o) => !o) }}>▾</button>
      {open && shown.length > 0 && !(shown.length === 1 && shown[0].toLowerCase() === value.trim().toLowerCase()) && (
        <ul className="combo-list" id={list} role="listbox">
          {shown.map((o, i) => <li key={o} role="option" aria-selected={i === hi} className={i === hi ? 'on' : ''} onMouseDown={(e) => { e.preventDefault(); pick(o) }} onMouseEnter={() => setHi(i)}>{o}</li>)}
        </ul>
      )}
    </div>
  )
}
