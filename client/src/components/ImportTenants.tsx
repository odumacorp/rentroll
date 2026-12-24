import { useMemo, useState } from 'react'
import { useQueryClient } from '@tanstack/react-query'
import { api } from '../api'
import { buildRows, guessMapping, IMPORT_FIELDS, looksLikeHeader, parseDelimited, readFileRows, templateCsv, type ImportField } from '../importTable'
import { ErrorBox, Field, Modal, Spinner, useToast } from './ui'

interface Result { row: number; status: 'ok' | 'warning' | 'error'; message: string }
interface Outcome { imported: number; skipped: number; results: Result[] }

export function ImportTenantsModal({ onClose }: { onClose: () => void }) {
  const qc = useQueryClient(), toast = useToast()
  const [data, setData] = useState<string[][] | null>(null)
  const [paste, setPaste] = useState('')
  const [hasHeader, setHasHeader] = useState(true)
  const [map, setMap] = useState<Record<ImportField, number> | null>(null)
  const [check, setCheck] = useState<Outcome | null>(null)
  const [busy, setBusy] = useState(false)
  const [err, setErr] = useState('')

  const load = (rows: string[][]) => {
    if (!rows.length) { setErr('No rows found. Make sure the first row has column names.'); return }
    const header = looksLikeHeader(rows[0])
    setErr(''); setCheck(null); setData(rows); setHasHeader(header)
    setMap(header ? guessMapping(rows[0]) : { name: 0, phone: 1, email: 2, national_id: -1, group: -1, unit: -1, rent: -1, deposit: -1, garbage: -1, paid: -1, start_date: -1 })
  }
  const onFile = async (f?: File) => { if (!f) return; try { load(await readFileRows(f)) } catch (e: any) { setErr(e.message || 'Could not read that file') } }

  const rows = useMemo(() => (data && map ? buildRows(data, map, hasHeader) : []), [data, map, hasHeader])
  const colNames = data ? (hasHeader ? data[0] : data[0].map((_, i) => `Column ${i + 1}`)) : []

  const run = async (dry: boolean) => {
    setBusy(true); setErr('')
    try {
      const r = await api<Outcome>('/tenants/import', { method: 'POST', body: { rows, dry_run: dry } })
      if (dry) setCheck(r)
      else { qc.invalidateQueries(); toast(`${r.imported} tenant${r.imported === 1 ? '' : 's'} imported${r.skipped ? `, ${r.skipped} skipped` : ''}`); onClose() }
    } catch (e: any) { setErr(e.message) } finally { setBusy(false) }
  }
  const download = () => {
    const a = document.createElement('a')
    a.href = URL.createObjectURL(new Blob([templateCsv()], { type: 'text/csv' })); a.download = 'tenants-template.csv'; a.click()
    setTimeout(() => URL.revokeObjectURL(a.href), 1000)
  }
  const ready = check ? check.results.filter((r) => r.status !== 'error').length : 0
  const problems = check?.results.filter((r) => r.status !== 'ok') ?? []

  return (
    <Modal title="Import tenants" wide onClose={onClose} footer={
      !data ? undefined : !check
        ? <><button className="btn" onClick={() => { setData(null); setMap(null) }}>Back</button><button className="btn primary" disabled={busy || !rows.length || !map || map.name < 0} onClick={() => run(true)}>Check {rows.length} row{rows.length === 1 ? '' : 's'}</button></>
        : <><button className="btn" onClick={() => setCheck(null)}>Back</button><button className="btn primary" disabled={busy || !ready} onClick={() => run(false)}>Import {ready} tenant{ready === 1 ? '' : 's'}</button></>
    }>
      {err && <ErrorBox error={err ? new Error(err) : null} />}
      {!data && (
        <>
          <p className="muted">Upload an Excel (.xlsx) or CSV file, or paste cells copied from Excel, Google Sheets or a table on a web page.</p>
          <Field label="File"><input type="file" accept=".xlsx,.csv,.tsv,.txt,text/csv" onChange={(e) => onFile(e.target.files?.[0])} /></Field>
          <Field label="Or paste your table here" hint="Include the column names in the first row.">
            <textarea rows={6} value={paste} placeholder={'Name\tPhone\tUnit\tRent\nJane Wanjiku\t0712345678\tA1\t15000'} onChange={(e) => setPaste(e.target.value)} onPaste={(e) => { const t = e.clipboardData.getData('text'); if (t.includes('\n')) { e.preventDefault(); setPaste(t); load(parseDelimited(t)) } }} />
          </Field>
          <div className="row">
            <button className="btn primary" disabled={!paste.trim()} onClick={() => load(parseDelimited(paste))}>Continue</button>
            <button className="btn ghost" onClick={download}>Download template</button>
          </div>
          <p className="muted small">Columns: Name (required), Phone, Email, National ID, Group, Unit, Rent, Deposit, Garbage fee (optional), Total paid (deposit + rent + garbage received, recorded as cash), Start date. If you fill Unit, the tenant is also moved into that vacant unit in the current property; Rent is needed unless the unit has a price. Existing tenants are never changed or deleted.</p>
        </>
      )}
      {data && map && !check && (
        <>
          <label className="row small"><input type="checkbox" checked={hasHeader} onChange={(e) => { setHasHeader(e.target.checked); setMap(e.target.checked ? guessMapping(data[0]) : map) }} /> First row contains column names</label>
          <div className="grid2" style={{ marginTop: 8 }}>
            {IMPORT_FIELDS.map((f) => (
              <Field key={f.key} label={f.label + (f.key === 'name' ? ' *' : '')}>
                <select value={map[f.key]} onChange={(e) => setMap({ ...map, [f.key]: Number(e.target.value) })}>
                  <option value={-1}>(skip)</option>
                  {colNames.map((c, i) => <option key={i} value={i}>{c || `Column ${i + 1}`}</option>)}
                </select>
              </Field>
            ))}
          </div>
          <h4>Preview (first 5 of {rows.length})</h4>
          <div style={{ overflowX: 'auto' }}>
            <table className="table"><thead><tr><th>Name</th><th>Phone</th><th>Unit</th><th>Rent</th><th>Group</th></tr></thead>
              <tbody>{rows.slice(0, 5).map((r, i) => <tr key={i}><td>{r.name}</td><td>{r.phone}</td><td>{r.unit}</td><td>{r.rent ?? ''}</td><td>{r.group}</td></tr>)}</tbody></table>
          </div>
        </>
      )}
      {check && (
        <>
          <p><b>{ready}</b> ready to import{check.skipped ? <>, <b>{check.skipped}</b> with errors (these will be skipped)</> : ''}.</p>
          {!!problems.length && (
            <ul className="plain">
              {problems.slice(0, 100).map((r) => <li key={r.row} style={{ color: r.status === 'error' ? 'var(--red)' : undefined }}>Row {r.row + (hasHeader ? 1 : 0)}: {r.message}</li>)}
            </ul>
          )}
        </>
      )}
      {busy && <Spinner />}
    </Modal>
  )
}
