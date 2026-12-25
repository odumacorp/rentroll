import { useState } from 'react'
import { useMutation, useQueryClient } from '@tanstack/react-query'
import { api } from '../api'
import type { BuildingResponse } from '../types'
import { floorName, money, parseNum } from '../util'
import { BASE_TYPES, UnitTypeSelect } from './UnitTypeSelect'
import { ErrorBox, useToast } from './ui'

const bad = (s: string) => s.trim() !== '' && (parseNum(s) === null || parseNum(s)! < 0)
const price = (s: string) => (s.trim() === '' ? null : parseNum(s))

/** Standard rent per unit type, plus each unit's name, type and own price. */
export function PricingEditor({ data }: { data: BuildingResponse }) {
  const qc = useQueryClient(), toast = useToast()
  const cur = data.building.currency
  // every type this property actually has (read straight from its units, never from a cache), plus any the owner adds here
  const [extra, setExtra] = useState<string[]>([]), [adding, setAdding] = useState(false), [newType, setNewType] = useState('1BR')
  const seen = [...data.units.map((u) => u.type), ...data.type_prices.map((p) => p.type), ...extra].map((t) => t.trim()).filter(Boolean)
  const uniq = seen.filter((t, i) => seen.findIndex((x) => x.toLowerCase() === t.toLowerCase()) === i)
  const order = (t: string) => { const i = BASE_TYPES.findIndex((b) => b.toLowerCase() === t.toLowerCase()); return i < 0 ? 99 : i }
  const inUse = [...uniq].sort((a, b) => order(a) - order(b) || a.localeCompare(b))
  const countOf = (t: string) => data.units.filter((u) => u.type.toLowerCase() === t.toLowerCase()).length
  // only what the owner has touched is held here; everything else follows the server
  const [std, setStd] = useState<Record<string, string>>({})
  const [edits, setEdits] = useState<Record<number, { label?: string; type?: string; price?: string }>>({})

  const saved = (t: string) => data.type_prices.find((p) => p.type.toLowerCase() === t.toLowerCase())?.rent
  const stdText = (t: string) => std[t] ?? String(saved(t) ?? '')
  const standardFor = (t: string) => { const k = inUse.find((x) => x.toLowerCase() === t.toLowerCase()); return k ? price(stdText(k)) : saved(t) ?? null }
  const units = [...data.units].sort((a, b) => a.floor - b.floor || a.position - b.position)
  const row = (u: BuildingResponse['units'][number]) => ({ label: u.label, type: u.type, price: String(u.price ?? ''), ...edits[u.id] })
  const edit = (id: number, p: { label?: string; type?: string; price?: string }) => setEdits((e) => ({ ...e, [id]: { ...e[id], ...p } }))

  const invalid = Object.values(std).some(bad) || units.some((u) => { const r = row(u); return !r.label.trim() || !r.type.trim() || bad(r.price) })
  const dirty = Object.keys(std).length > 0 || Object.keys(edits).length > 0
  const save = useMutation({
    mutationFn: () => api('/building/pricing', { method: 'PUT', body: {
      type_prices: Object.keys(std).map((type) => ({ type, rent: price(std[type]) })),
      units: units.filter((u) => edits[u.id]).map((u) => { const r = row(u); return { id: u.id, label: r.label, type: r.type, price: price(r.price) } }),
    } }),
    onSuccess: async () => { await qc.invalidateQueries(); setStd({}); setEdits({}); toast('Units and prices saved') },
  })

  return (
    <div>
      <h4>Standard monthly price by type</h4>
      <p className="muted small">Set the rent for each kind of unit once. Every unit of that type is charged this amount unless you give it its own price below.</p>
      <div className="price-types">
        {inUse.map((t) => (
          <label key={t}><span>{t} <small className="muted">· {countOf(t)} {countOf(t) === 1 ? 'unit' : 'units'}</small></span><input inputMode="decimal" placeholder={`${cur} —`} aria-invalid={bad(stdText(t))} value={stdText(t)} onChange={(e) => setStd({ ...std, [t]: e.target.value })} /></label>
        ))}
      </div>
      {adding
        ? <div className="row" style={{ marginBottom: 8 }}><UnitTypeSelect label="Type to price" value={newType} onChange={setNewType} /><button type="button" className="btn" disabled={!newType.trim()} onClick={() => { setExtra([...extra, newType.trim()]); setAdding(false) }}>Add</button><button type="button" className="btn ghost" onClick={() => setAdding(false)}>Cancel</button></div>
        : <button type="button" className="btn ghost" onClick={() => setAdding(true)}>+ Price another type</button>}
      <h4>Units</h4>
      <p className="muted small">Rename a unit by typing over its name. Leave “Own price” empty to use the standard price for its type.</p>
      <div className="table-card price-units">
        <table className="table">
          <thead><tr><th>Name</th><th>Type</th><th>Own price ({cur})</th><th className="num">Charged at</th></tr></thead>
          <tbody>
            {units.map((u) => {
              const r = row(u)
              const effective = price(r.price) ?? standardFor(r.type)
              return (
                <tr key={u.id}>
                  <td><input aria-label={`Name of ${u.label}`} maxLength={12} value={r.label} onChange={(e) => edit(u.id, { label: e.target.value })} /><small className="muted">{floorName(u.floor)}</small></td>
                  <td><UnitTypeSelect label={`Type of ${u.label}`} value={r.type} onChange={(type) => edit(u.id, { type })} /></td>
                  <td><input aria-label={`Own price of ${u.label}`} inputMode="decimal" aria-invalid={bad(r.price)} placeholder="Standard" value={r.price} onChange={(e) => edit(u.id, { price: e.target.value })} /></td>
                  <td className="num">{effective === null ? '—' : money(effective, cur)}{u.rent !== null && u.rent !== effective && <small className="muted">tenant pays {money(u.rent, cur)}</small>}</td>
                </tr>
              )
            })}
          </tbody>
        </table>
      </div>
      <p className="muted small">New prices are offered when you assign a tenant. Current leases keep their agreed rent until you change it.</p>
      <ErrorBox error={save.error} />
      <div className="actions"><button className="btn primary" disabled={!dirty || invalid || save.isPending} onClick={() => save.mutate()}>{save.isPending ? 'Saving…' : 'Save units & prices'}</button></div>
    </div>
  )
}
