import { useRef, useState } from 'react'
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import { api, assetUrl, openBillPdf, uploadPhotos } from '../api'
import type { Bill, BillItem, BuildingResponse, Payment, UnitDetail } from '../types'
import { BILL_LABEL, STATUS_COLOR, STATUS_LABEL, fmtDate, floorName, money, periodLabel } from '../util'
import { IssueBillModal, PaymentModal } from './BillForms'
import { AssignTenantModal, EditTenancyModal, EditUnitModal, MoveOutModal, TransferModal } from './UnitForms'
import { Chip, ErrorBox, Field, Modal, Spinner, useToast } from './ui'

const BILL_COLOR = { paid: '#16a34a', partial: '#f59e0b', unpaid: '#eab308', overdue: '#dc2626' } as const
type ModalKind = null | 'bill' | 'payment' | 'assign' | 'moveout' | 'transfer' | 'edit-tenancy' | 'edit-unit'

function Gallery({ d }: { d: UnitDetail }) {
  const qc = useQueryClient(), toast = useToast()
  const input = useRef<HTMLInputElement>(null)
  const [idx, setIdx] = useState(0)
  const photos = d.photos
  const cur = photos[Math.min(idx, photos.length - 1)]
  const up = useMutation({ mutationFn: (files: FileList) => uploadPhotos(d.unit.id, files), onSuccess: () => { qc.invalidateQueries(); toast('Photos uploaded') } })
  const cover = useMutation({ mutationFn: (id: number) => api(`/photos/${id}`, { method: 'PATCH', body: { is_cover: true } }), onSuccess: () => { qc.invalidateQueries(); setIdx(0) } })
  const del = useMutation({ mutationFn: (id: number) => api(`/photos/${id}`, { method: 'DELETE' }), onSuccess: () => { qc.invalidateQueries(); setIdx(0) } })
  return (
    <div className="gallery">
      {cur ? (
        <a className="cover" href={assetUrl(cur.url) ?? ''} target="_blank" rel="noreferrer"><img src={assetUrl(cur.url) ?? ''} alt={cur.caption ?? `Unit ${d.unit.label}`} />{cur.is_cover ? <span className="cover-tag">Cover</span> : null}</a>
      ) : null}
      {!photos.length && (
        <button type="button" className="photo-slim" onClick={() => input.current?.click()} disabled={up.isPending}>
          <span aria-hidden>📷</span> {up.isPending ? 'Uploading…' : 'Add photos'} <small>optional</small>
        </button>
      )}
      <div className="thumbs" hidden={!photos.length}>
        {photos.map((p, i) => <button key={p.id} className={i === idx ? 'on' : ''} onClick={() => setIdx(i)} aria-label={p.caption ?? `Photo ${i + 1}`}><img src={p.url} alt="" loading="lazy" /></button>)}
        <button className="add-photo" onClick={() => input.current?.click()} disabled={up.isPending}>{up.isPending ? '…' : '+ Add'}</button>
      </div>
      <input ref={input} type="file" accept="image/*" multiple hidden onChange={(e) => { if (e.target.files?.length) up.mutate(e.target.files); e.target.value = '' }} />
      {cur && (
        <div className="photo-actions">
          {!cur.is_cover && <button className="link" onClick={() => cover.mutate(cur.id)}>Make cover</button>}
          <button className="link danger" onClick={() => confirm('Delete this photo?') && del.mutate(cur.id)}>Delete</button>
          {cur.caption && <span className="muted">{cur.caption}</span>}
        </div>
      )}
      <ErrorBox error={up.error ?? del.error} />
    </div>
  )
}

function BillRow({ b, payments, onPay, building }: { b: Bill & { items: BillItem[] }; payments: Payment[]; onPay: (id: number) => void; building: BuildingResponse | undefined }) {
  const qc = useQueryClient(), toast = useToast()
  const [open, setOpen] = useState(false)
  const del = useMutation({ mutationFn: () => api(`/bills/${b.id}`, { method: 'DELETE' }), onSuccess: () => { qc.invalidateQueries(); toast('Bill deleted') }, onError: (e: Error) => toast(e.message, 'err') })
  const send = useMutation({ mutationFn: (channel: string) => api<{ results: string[] }>(`/bills/${b.id}/send`, { body: { channel } }), onSuccess: (r) => { qc.invalidateQueries(); toast(r.results.join(' · ') || 'Nothing sent') }, onError: (e: Error) => toast(e.message, 'err') })
  const mine = payments.filter((p) => p.bill_id === b.id)
  const cfg = building?.config
  return (
    <li className="bill">
      <button className="bill-head" onClick={() => setOpen(!open)}>
        <span><b>{periodLabel(b.period)}</b><small>Due {fmtDate(b.due_date)}{b.days_overdue ? ` · ${b.days_overdue}d late` : ''}</small></span>
        <span className="right"><b>{money(b.total)}</b><Chip color={BILL_COLOR[b.status]}>{BILL_LABEL[b.status]}</Chip></span>
      </button>
      {open && (
        <div className="bill-body">
          <table className="items"><tbody>
            {b.items.map((i) => <tr key={i.id}><td>{i.description}{i.prev_reading != null && <small> ({i.prev_reading}→{i.curr_reading})</small>}</td><td>{money(i.amount)}</td></tr>)}
            <tr className="sum"><td>Paid</td><td>{money(b.paid)}</td></tr>
            <tr className="sum"><td><b>Balance</b></td><td><b>{money(b.balance)}</b></td></tr>
          </tbody></table>
          {mine.length > 0 && <p className="muted small">{mine.map((p) => `${fmtDate(p.paid_at)} ${p.method}${p.reference ? ' ' + p.reference.split('#')[0] : ''}`).join(' · ')}</p>}
          <div className="actions">
            <button className="btn sm" onClick={() => openBillPdf(b.id).catch((e) => toast(e.message, 'err'))}>PDF</button>
            {b.balance > 0 && <button className="btn sm" onClick={() => onPay(b.id)}>Pay</button>}
            <button className="btn sm" disabled={send.isPending} onClick={() => send.mutate('sms')}>SMS{cfg && !cfg.sms ? ' (demo)' : ''}</button>
            <button className="btn sm" disabled={send.isPending} onClick={() => send.mutate('email')}>Email{cfg && !cfg.email ? ' (demo)' : ''}</button>
            {b.paid === 0 && <button className="btn sm ghost danger" onClick={() => confirm('Delete this bill?') && del.mutate()}>Delete</button>}
          </div>
          {b.sent_at && <small className="muted">Last sent {new Date(b.sent_at).toLocaleString('en-GB')}</small>}
        </div>
      )}
    </li>
  )
}

export function UnitPanel({ unitId, onClose, onOpen }: { unitId: number; onClose: () => void; onOpen: (id: number) => void }) {
  const qc = useQueryClient(), toast = useToast()
  const building = qc.getQueryData<BuildingResponse>(['building'])
  const q = useQuery({ queryKey: ['unit', unitId], queryFn: () => api<UnitDetail>(`/units/${unitId}`) })
  const [modal, setModal] = useState<ModalKind>(null)
  const [payBill, setPayBill] = useState<number | null>(null)
  const [tab, setTab] = useState<'bills' | 'payments'>('bills')
  const [reversing, setReversing] = useState<number | null>(null)
  const [why, setWhy] = useState('')
  const reverse = useMutation({ mutationFn: (id: number) => api(`/payments/${id}/reverse`, { body: { reason: why } }), onSuccess: () => { qc.invalidateQueries(); setReversing(null); setWhy(''); toast('Payment reversed. The record is kept.') }, onError: (e: Error) => toast(e.message, 'err') })
  const delUnit = useMutation({
    mutationFn: () => api(`/units/${unitId}`, { method: 'DELETE' }),
    onSuccess: () => { toast('Unit deleted'); onClose(); qc.removeQueries({ queryKey: ['unit', unitId] }); qc.invalidateQueries() },
    onError: (e: Error) => toast(e.message, 'err'),
  })
  const d = q.data
  const cur = building?.building.currency ?? 'KES'
  const color = d ? STATUS_COLOR[d.summary.status] : '#94a3b8'

  return (
    <aside className="panel" aria-label="Unit details">
      <header className="panel-head" style={{ ['--c' as any]: color }}>
        <div>
          <h2>Unit {d?.unit.label ?? '…'}{d && !d.unit.removed_at && <button className="link rename" onClick={() => setModal('edit-unit')}>Rename</button>}</h2>
          {d && <p>{floorName(d.unit.floor)} · {d.unit.type}{d.unit.size_sqm ? ` · ${d.unit.size_sqm} m²` : ''}{d.list_price !== null ? ` · ${money(d.list_price, cur)}/month` : ''}</p>}
        </div>
        <div className="head-right">
          {d && <Chip color={color}>{STATUS_LABEL[d.summary.status]}</Chip>}
          <button className="icon-btn" onClick={onClose} aria-label="Close panel">✕</button>
        </div>
      </header>
      {q.isLoading && <Spinner />}
      <ErrorBox error={q.error} />
      {d && (
        <div className="panel-body">
          {!d.unit.removed_at && <Gallery d={d} />}

          <section className="card tight">
            <div className="balance">
              <div><small>Balance owed</small><b className={d.summary.balance > 0 ? 'neg' : ''}>{money(d.summary.balance, cur)}</b></div>
              {d.summary.overdue_amount > 0 && <div><small>Overdue</small><b className="neg">{money(d.summary.overdue_amount, cur)}<em> · {d.summary.oldest_days_overdue}d</em></b></div>}
              {d.summary.credit > 0 && <div><small>Credit</small><b className="pos">{money(d.summary.credit, cur)}</b></div>}
            </div>
            {d.unit.removed_at ? <p className="muted small">This unit was deleted. Its records are kept here.</p> : <div className="actions">
              {d.lease ? (
                <>
                  <button className="btn primary" onClick={() => setModal('bill')}>Issue bill</button>
                  <button className="btn" onClick={() => { setPayBill(null); setModal('payment') }}>Record payment</button>
                  <button className="btn ghost" onClick={() => setModal('transfer')}>Move to another unit</button>
                  <button className="btn ghost" onClick={() => setModal('moveout')}>Move out</button>
                </>
              ) : <button className="btn primary" onClick={() => setModal('assign')}>Assign new tenant</button>}
              <button className="btn ghost" onClick={() => setModal('edit-unit')}>Edit unit</button>
            </div>}
          </section>

          {d.lease && d.tenant ? (
            <section className="card">
              <div className="card-title"><h3>Tenant</h3><button className="link" onClick={() => setModal('edit-tenancy')}>Edit</button></div>
              <dl className="kv">
                <dt>Name</dt><dd>{d.tenant.name}</dd>
                <dt>Phone</dt><dd>{d.tenant.phone ? <a href={`tel:${d.tenant.phone}`}>{d.tenant.phone}</a> : '—'}</dd>
                <dt>Email</dt><dd>{d.tenant.email ?? '—'}</dd>
                <dt>National ID</dt><dd>{d.tenant.national_id ?? '—'}</dd>
                <dt>Lease</dt><dd>{fmtDate(d.lease.start_date)} → {fmtDate(d.lease.end_date)}</dd>
                <dt>Monthly rent</dt><dd>{money(d.lease.monthly_rent, cur)}</dd>
                <dt>Deposit held</dt><dd>{money(d.lease.deposit, cur)}</dd>
              </dl>
            </section>
          ) : (
            <section className="card"><h3>Vacant</h3><p className="muted">No tenant assigned. {d.past_leases[0] && `Last tenant: ${d.past_leases[0].tenant_name} (left ${fmtDate(d.past_leases[0].moved_out_on)}).`}</p></section>
          )}

          <section className="card">
            <div className="card-title">
              <div className="seg small"><button className={tab === 'bills' ? 'on' : ''} onClick={() => setTab('bills')}>Bills ({d.bills.length})</button><button className={tab === 'payments' ? 'on' : ''} onClick={() => setTab('payments')}>Payments ({d.payments.length})</button></div>
            </div>
            {tab === 'bills' ? (
              d.bills.length ? <ul className="bills">{d.bills.map((b) => <BillRow key={b.id} b={b} payments={d.payments} building={building} onPay={(id) => { setPayBill(id); setModal('payment') }} />)}</ul> : <p className="muted">No bills yet.</p>
            ) : d.payments.length ? (
              <ul className="pays">{d.payments.map((p) => (
                <li key={p.id}>
                  <span><b>{money(p.amount, cur)}</b><small>{fmtDate(p.paid_at)} · {p.method === 'mpesa' ? 'M-Pesa' : p.method === 'deposit' ? 'Deposit' : p.method}{p.reference ? ` · ${p.reference.split('#')[0]}` : ''}{p.period ? ` · ${periodLabel(p.period)}` : p.bill_id ? '' : ' · credit'}</small></span>
                  {p.reversal_of ? <small className="muted">Reversal</small> : d.payments.some((x) => x.reversal_of === p.id) ? <small className="muted">Reversed</small> : p.amount > 0 && <button className="link danger" onClick={() => { setWhy(''); setReversing(p.id) }}>Reverse</button>}
                </li>))}</ul>
            ) : <p className="muted">No payments yet.</p>}
          </section>

          {d.unit.removed_at ? null : d.lease || d.summary.balance > 0 ? (
            <p className="muted small">To delete this unit, {d.lease ? 'move the tenant out' : 'settle the balance'} first.</p>
          ) : (
            <button className="link danger" disabled={delUnit.isPending} onClick={() => confirm(`Delete unit ${d.unit.label}? Its spot stays blank. Tenant and billing records are kept. This cannot be undone.`) && delUnit.mutate()}>Delete this unit</button>
          )}

          {d.past_leases.length > 0 && (
            <section className="card"><h3>Previous tenants</h3>
              <ul className="plain">{d.past_leases.map((l) => <li key={l.id}>{l.tenant_name} <span className="muted">{fmtDate(l.start_date)} → {fmtDate(l.moved_out_on)} · deposit refunded {money(l.deposit_refunded, cur)}</span></li>)}</ul>
            </section>
          )}
        </div>
      )}
      {reversing !== null && (
        <Modal title="Reverse this payment" onClose={() => setReversing(null)} footer={<button className="btn primary" disabled={why.trim().length < 3 || reverse.isPending} onClick={() => reverse.mutate(reversing)}>{reverse.isPending ? 'Reversing…' : 'Reverse payment'}</button>}>
          <p className="muted small">The payment is not deleted. A matching negative entry is added to the record, the bill becomes unpaid again, and the totals update. Use this to correct a mistake.</p>
          <Field label="Why is it being reversed?"><input value={why} onChange={(e) => setWhy(e.target.value)} placeholder="e.g. entered on the wrong unit" autoFocus /></Field>
        </Modal>
      )}
      {d && modal === 'bill' && <IssueBillModal unitId={d.unit.id} unitLabel={d.unit.label} onClose={() => setModal(null)} />}
      {d && modal === 'payment' && <PaymentModal unitId={d.unit.id} unitLabel={d.unit.label} bills={d.bills} defaultBillId={payBill} tenantPhone={d.tenant?.phone ?? null} daraja={!!building?.config.daraja} onClose={() => setModal(null)} />}
      {d && modal === 'assign' && <AssignTenantModal unit={d.unit} listPrice={d.list_price} onClose={() => setModal(null)} />}
      {d && modal === 'transfer' && <TransferModal d={d} onClose={() => setModal(null)} onMoved={onOpen} />}
      {d && modal === 'moveout' && <MoveOutModal d={d} onClose={() => setModal(null)} />}
      {d && modal === 'edit-tenancy' && <EditTenancyModal d={d} onClose={() => setModal(null)} />}
      {d && modal === 'edit-unit' && <EditUnitModal d={d} onClose={() => setModal(null)} />}
    </aside>
  )
}
