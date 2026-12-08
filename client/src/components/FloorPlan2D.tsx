import type { UnitSummaryRow } from '../types'
import { STATUS_COLOR, STATUS_LABEL, floorName, money, shortMoney } from '../util'

export function FloorPlan2D({ units, selectedId, onSelect, marked }: { units: UnitSummaryRow[]; selectedId: number | null; onSelect: (id: number) => void; marked?: ReadonlySet<number> }) {
  const floors = [...new Set(units.map((u) => u.floor))].sort((a, b) => b - a)
  return (
    <div className="plan">
      {floors.map((f) => (
        <section key={f} className="plan-floor">
          <h3>{floorName(f)}</h3>
          <div className="plan-grid">
            {units.filter((u) => u.floor === f).sort((a, b) => a.position - b.position).map((u) => u.blank ? <button key={u.id} type="button" className="tile-blank" disabled={!!marked} onClick={() => onSelect(u.id)} aria-label="Add a unit in this empty spot" title="Add a unit here">+</button> : (
              <button
                key={u.id}
                className={'tile' + (u.id === selectedId || marked?.has(u.id) ? ' selected' : '')}
                aria-pressed={marked ? marked.has(u.id) : undefined}
                style={{ ['--c' as any]: STATUS_COLOR[u.status] }}
                onClick={() => onSelect(u.id)}
                aria-label={`Unit ${u.label}, ${STATUS_LABEL[u.status]}${u.balance ? ', owes ' + money(u.balance) : ''}`}
              >
                <b>{u.label}</b>
                <span className="tile-sub">{u.tenant_name ?? 'Vacant'}</span>
                <span className="tile-meta">{u.balance > 0 ? `KES ${shortMoney(u.balance)}` : u.status === 'vacant' && u.list_price !== null ? `${u.type} · ${shortMoney(u.list_price)}` : u.type}</span>
              </button>
            ))}
          </div>
        </section>
      ))}
    </div>
  )
}

export function Legend({ units }: { units: UnitSummaryRow[] }) {
  const count = (s: string) => units.filter((u) => u.status === s).length
  return (
    <div className="legend">
      {(['occupied_paid', 'occupied_billed', 'occupied_overdue', 'vacant'] as const).map((s) => (
        <span key={s}><i style={{ background: STATUS_COLOR[s] }} />{STATUS_LABEL[s]} <b>{count(s)}</b></span>
      ))}
    </div>
  )
}
