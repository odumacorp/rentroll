import { useEffect, useState } from 'react'
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import { api } from '../api'
import type { BuildingResponse, NotifyPreview, NotifyResult } from '../types'
import { ErrorBox, Field, Modal, Spinner } from './ui'

const CHIPS = ['name', 'first', 'unit', 'balance', 'due', 'days_overdue', 'building', 'pay']

type Source = { kind: 'bills'; billIds?: number[]; overdue?: boolean } | { kind: 'tenants'; tenantIds: number[] }

/** One dialog for every "send a message" action: bill notices, overdue reminders, and free-form tenant messages. */
export function NotifyModal({ source, title, onClose }: { source: Source; title: string; onClose: () => void }) {
  const qc = useQueryClient()
  const cfg = qc.getQueryData<BuildingResponse>(['building'])?.config
  const bills = source.kind === 'bills'
  const [kind, setKind] = useState<'bill' | 'reminder' | 'custom'>(bills ? (source.overdue ? 'reminder' : 'bill') : 'custom')
  const [channel, setChannel] = useState<'sms' | 'email' | 'both'>('sms')
  const [body, setBody] = useState(bills ? '' : 'Hello {first}, ')
  const [result, setResult] = useState<NotifyResult | null>(null)

  const [dBody, setDBody] = useState(body)
  useEffect(() => { const t = setTimeout(() => setDBody(body), 350); return () => clearTimeout(t) }, [body])
  const payload = (dry: boolean) => { const text = dry ? dBody : body; return source.kind === 'bills'
    ? { bill_ids: source.billIds, overdue: source.overdue, channel, kind, body: kind === 'custom' ? text : undefined, dry_run: dry }
    : { tenant_ids: source.tenantIds, channel, body: text, dry_run: dry } }
  const path = bills ? '/notify/bills' : '/notify/tenants'
  const needsText = kind === 'custom'
  const ready = !needsText || dBody.trim().length > 0

  const preview = useQuery({
    queryKey: ['notify-preview', JSON.stringify(source), kind, channel, needsText ? dBody : ''],
    queryFn: () => api<NotifyPreview>(path, { body: payload(true) }),
    enabled: ready, retry: false, placeholderData: (p) => p,
  })
  const send = useMutation({ mutationFn: () => api<NotifyResult>(path, { body: payload(false) }), onSuccess: (r) => { setResult(r); qc.invalidateQueries() } })

  const notConfigured = cfg && ((channel !== 'email' && !cfg.sms) || (channel !== 'sms' && !cfg.email))

  if (result) return (
    <Modal title="Messages processed" onClose={onClose} footer={<button className="btn primary" onClick={onClose}>Done</button>}>
      <div className="notify-summary">
        {result.sent > 0 && <span className="pill ok">{result.sent} sent</span>}
        {result.simulated > 0 && <span className="pill demo">{result.simulated} recorded (demo)</span>}
        {result.skipped > 0 && <span className="pill warn">{result.skipped} skipped</span>}
        {result.failed > 0 && <span className="pill bad">{result.failed} failed</span>}
      </div>
      {result.simulated > 0 && <p className="muted small">No SMS/email gateway is configured, so messages were logged instead of delivered. See the README to connect Africa's Talking or SMTP.</p>}
      <ul className="plain">
        {result.results.filter((r) => r.status !== 'sent' && r.status !== 'simulated').map((r, i) => <li key={i}>{r.label} · {r.channel}: <b>{r.status}</b> {r.detail ? `(${r.detail})` : ''}</li>)}
      </ul>
    </Modal>
  )

  return (
    <Modal title={title} onClose={onClose} footer={
      <button className="btn primary" disabled={!ready || !preview.data || preview.data.recipients === 0 || send.isPending} onClick={() => send.mutate()}>
        {send.isPending ? 'Sending…' : preview.data ? `Send to ${preview.data.recipients} tenant${preview.data.recipients === 1 ? '' : 's'}` : 'Send'}
      </button>
    }>
      {bills && (
        <div className="seg wide">
          {([['bill', 'Bill notice'], ['reminder', 'Overdue reminder'], ['custom', 'Custom message']] as const).map(([k, l]) => <button type="button" key={k} className={kind === k ? 'on' : ''} onClick={() => setKind(k)}>{l}</button>)}
        </div>
      )}
      <Field label="Send by">
        <select value={channel} onChange={(e) => setChannel(e.target.value as any)}><option value="sms">SMS</option><option value="email">Email</option><option value="both">SMS and email</option></select>
      </Field>
      {notConfigured && <div className="warn">This channel isn't connected yet, so messages will be recorded as <b>demo</b> and not delivered.</div>}
      {needsText && (
        <>
          <Field label="Message" hint={`${body.length}/600 characters`}>
            <textarea rows={4} maxLength={600} value={body} onChange={(e) => setBody(e.target.value)} placeholder="Hello {first}, …" />
          </Field>
          <div className="presets">{CHIPS.map((c) => <button type="button" key={c} className="link" onClick={() => setBody((b) => `${b}{${c}}`)}>{`{${c}}`}</button>)}</div>
        </>
      )}
      <h4>Preview</h4>
      {!ready ? <p className="muted">Write a message to preview it.</p> : preview.isLoading ? <Spinner label="Preparing…" /> : preview.data ? (
        <>
          <p className="small"><b>{preview.data.recipients}</b> recipient{preview.data.recipients === 1 ? '' : 's'} · {preview.data.sms} with a phone · {preview.data.email} with an email</p>
          {preview.data.samples.map((s, i) => (
            <div className="sms" key={i}><small>{s.label}</small><p>{s.text}</p></div>
          ))}
          {preview.data.recipients > preview.data.samples.length && <p className="muted small">…and {preview.data.recipients - preview.data.samples.length} more with their own details filled in.</p>}
        </>
      ) : null}
      <ErrorBox error={preview.error ?? send.error} />
    </Modal>
  )
}

export function MessageLogModal({ onClose }: { onClose: () => void }) {
  const q = useQuery({ queryKey: ['messages'], queryFn: () => api<{ id: number; channel: string; recipient: string; body: string; status: string; detail: string | null; created_at: string; tenant_name: string }[]>('/messages') })
  return (
    <Modal title="Sent messages" onClose={onClose} wide>
      {q.isLoading ? <Spinner /> : !q.data?.length ? <p className="muted">Nothing sent yet.</p> : (
        <ul className="msglog">
          {q.data.map((m) => (
            <li key={m.id}>
              <div className="row"><b>{m.tenant_name}</b><span className="muted small">{m.channel.toUpperCase()} · {m.recipient}</span><span className={'pill ' + (m.status === 'sent' ? 'ok' : m.status === 'simulated' ? 'demo' : 'bad')}>{m.status === 'simulated' ? 'demo' : m.status}</span><span className="muted small right-end">{new Date(m.created_at + 'Z').toLocaleString('en-GB')}</span></div>
              <p>{m.body}</p>
            </li>
          ))}
        </ul>
      )}
    </Modal>
  )
}
