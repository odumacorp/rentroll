import { useState } from 'react'
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import { api } from '../api'
import { SCHEMES, patternProblem, unitName } from '../../../server/src/numbering'
import { ErrorBox, Field, Modal, useToast } from './ui'

interface Change { id: number; from: string; to: string }

/** The owner chooses how units are named, for new units and optionally for existing ones. */
export function NumberingModal({ current, onClose }: { current: string | null; onClose: () => void }) {
  const qc = useQueryClient(), toast = useToast()
  const [pattern, setPattern] = useState(current ?? SCHEMES[0].pattern)
  const [custom, setCustom] = useState(!SCHEMES.some((s) => s.pattern === (current ?? SCHEMES[0].pattern)))
  const [renumber, setRenumber] = useState(false)
  const problem = patternProblem(pattern)
  const preview = useQuery({ queryKey: ['numbering', pattern], enabled: renumber && !problem, gcTime: 0, queryFn: () => api<{ changes: Change[] }>('/building/numbering', { method: 'PUT', body: { pattern, renumber: true, preview: true } }) })
  const save = useMutation({
    mutationFn: () => api<{ changes: Change[] }>('/building/numbering', { method: 'PUT', body: { pattern, renumber } }),
    onSuccess: async (r) => { await qc.invalidateQueries(); toast(renumber ? `${r.changes.length} units renamed` : 'Numbering saved for new units'); onClose() },
  })
  const changes = preview.data?.changes
  return (
    <Modal title="Unit numbering" onClose={onClose} footer={<button className="btn primary" disabled={!!problem || save.isPending || (renumber && !changes)} onClick={() => save.mutate()}>{save.isPending ? 'Saving…' : renumber && changes?.length ? `Save and rename ${changes.length} units` : 'Save'}</button>}>
      {SCHEMES.map((s) => (
        <label className="check" key={s.pattern}>
          <input type="radio" name="scheme" checked={!custom && pattern === s.pattern} onChange={() => { setCustom(false); setPattern(s.pattern) }} /> {s.name} <span className="muted small">{s.example}</span>
        </label>
      ))}
      <label className="check"><input type="radio" name="scheme" checked={custom} onChange={() => setCustom(true)} /> My own pattern</label>
      {custom && (
        <Field label="Pattern" hint="{floor} floor number · {letter} floor letter · {n} door number · {nn} two digits · {seq} running number">
          <input value={pattern} maxLength={20} onChange={(e) => setPattern(e.target.value)} />
        </Field>
      )}
      {problem ? <div className="warn">{problem}</div> : <p className="small">Example, second floor, third door: <b>{unitName(pattern, 2, 3)}</b></p>}
      <label className="check"><input type="checkbox" checked={renumber} onChange={(e) => setRenumber(e.target.checked)} /> Also rename the units I already have</label>
      {renumber && !problem && changes && (
        changes.length
          ? <><p className="small">{changes.slice(0, 40).map((c) => `${c.from} → ${c.to}`).join(', ')}{changes.length > 40 ? ` and ${changes.length - 40} more` : ''}</p><p className="muted small">Past bills and history will show the new names too. Tell tenants who pay using their unit name.</p></>
          : <p className="muted small">Your units already follow this pattern.</p>
      )}
      <ErrorBox error={preview.error ?? save.error} />
    </Modal>
  )
}
