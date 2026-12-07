import { useState } from 'react'
import { useQueryClient } from '@tanstack/react-query'
import type { BuildingResponse } from '../types'

export const BASE_TYPES = ['Bedsitter', 'Studio', '1BR', '2BR', '3BR', '4BR', 'Shop', 'Office', 'Store']
const CUSTOM = '__custom'

/** The standard types plus any already used or priced in this building. */
export function useUnitTypes(): string[] {
  const data = useQueryClient().getQueryData<BuildingResponse>(['building'])
  const all = [...BASE_TYPES, ...(data?.units ?? []).map((u) => u.type), ...(data?.type_prices ?? []).map((p) => p.type)]
  return all.filter((t, i) => all.findIndex((x) => x.toLowerCase() === t.toLowerCase()) === i)
}

export function UnitTypeSelect({ value, onChange, label }: { value: string; onChange: (v: string) => void; label?: string }) {
  const types = useUnitTypes()
  const [custom, setCustom] = useState(false)
  if (custom) {
    return (
      <div className="row tight type-custom">
        <input autoFocus aria-label={label ?? 'Custom type'} placeholder="e.g. Penthouse" maxLength={30} value={value} onChange={(e) => onChange(e.target.value)} />
        <button type="button" className="icon-btn" aria-label="Back to the list" onClick={() => { setCustom(false); if (!value.trim()) onChange('1BR') }}>▾</button>
      </div>
    )
  }
  const current = types.find((t) => t.toLowerCase() === value.toLowerCase()) ?? value
  return (
    <select aria-label={label} value={current} onChange={(e) => { if (e.target.value === CUSTOM) { setCustom(true); onChange('') } else onChange(e.target.value) }}>
      {!types.includes(current) && <option value={current}>{current}</option>}
      {types.map((t) => <option key={t} value={t}>{t}</option>)}
      <option value={CUSTOM}>Other (type your own)…</option>
    </select>
  )
}
