import { useState } from 'react'
import { useMutation } from '@tanstack/react-query'
import { downloadTenantReport } from '../api'
import { todayStr } from '../util'
import { ErrorBox, Field, Modal, useToast } from './ui'

type Span = 'all' | 'year' | 'twelve' | 'custom'

/** A statement for the chosen tenants: everything they have ever been charged and paid, or just a date range. */
export function TenantReportModal({ tenants, onClose }: { tenants: { id: number; name: string }[]; onClose: () => void }) {
  const toast = useToast()
  const today = todayStr()
  const [span, setSpan] = useState<Span>('all')
  const [from, setFrom] = useState(`${today.slice(0, 4)}-01-01`)
  const [to, setTo] = useState(today)
  const range = (): { from?: string; to?: string } => {
    if (span === 'all') return {}
    if (span === 'year') return { from: `${today.slice(0, 4)}-01-01`, to: today }
    if (span === 'twelve') { const d = new Date(today + 'T00:00:00Z'); d.setUTCFullYear(d.getUTCFullYear() - 1); d.setUTCDate(d.getUTCDate() + 1); return { from: d.toISOString().slice(0, 10), to: today } }
    return { from, to }
  }
  const bad = span === 'custom' && (!from || !to || from > to)
  const label = tenants.length === 1 ? tenants[0].name : `${tenants.length} tenants`
  const get = useMutation({ mutationFn: () => { const r = range(); return downloadTenantReport(tenants.map((t) => t.id), r.from, r.to, label) }, onSuccess: () => { toast('Statement downloaded'); onClose() } })
  const SPANS: [Span, string][] = [['all', 'Whole history'], ['twelve', 'Last 12 months'], ['year', 'This year'], ['custom', 'Date range']]
  return (
    <Modal title={`Statement for ${label}`} onClose={onClose} footer={<button className="btn primary" disabled={bad || get.isPending} onClick={() => get.mutate()}>{get.isPending ? 'Preparing…' : 'Download PDF'}</button>}>
      <div className="seg wide" role="group" aria-label="Period">
        {SPANS.map(([k, name]) => <button key={k} type="button" className={span === k ? 'on' : ''} aria-pressed={span === k} onClick={() => setSpan(k)}>{name}</button>)}
      </div>
      {span === 'custom' && (
        <div className="grid2">
          <Field label="From"><input type="date" value={from} max={to} onChange={(e) => setFrom(e.target.value)} /></Field>
          <Field label="To"><input type="date" value={to} min={from} max={today} onChange={(e) => setTo(e.target.value)} /></Field>
        </div>
      )}
      <p className="muted small">
        {tenants.length > 1 ? 'One statement per tenant, each starting on its own page. ' : ''}
        Shows where they have lived, every bill and payment with a running balance{span === 'all' ? ' since they first moved in' : ', and the balance brought forward from before the period'}. The file contains tenant names and phone numbers.
      </p>
      <ErrorBox error={get.error} />
    </Modal>
  )
}
