import { useEffect, useState } from 'react'
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import { api } from '../api'
import { LOGO } from '../route'
import { signOut } from './Pages'
import { ErrorBox, Field, Spinner, useToast } from './ui'
import { kes, usePlans } from './Pricing'
import { Combo } from './Combo'
import { COLLECTION, COUNTIES, TOWNS } from '../kenya'

export const UNIT_KINDS: [string, string][] = [['single_room', 'Single room'], ['bedsitter', 'Bedsitter'], ['studio', 'Studio'], ['br1', '1 bedroom'], ['br2', '2 bedroom'], ['br3', '3 bedroom'], ['br4plus', '4+ bedroom'], ['shop', 'Shop'], ['office', 'Office'], ['other', 'Other']]
const MODULES: [string, string][] = [['water', 'Water'], ['electricity', 'Electricity'], ['garbage', 'Garbage'], ['service_charge', 'Service charge'], ['parking', 'Parking'], ['maintenance', 'Maintenance']]
const ROLES: [string, string][] = [['landlord', 'Landlord'], ['manager', 'Property manager'], ['agent', 'Agent']]

interface Property { name: string; area: string; units: Record<string, number> }
interface Details { business: string; county: string; town: string; role: string; properties: Property[] }
interface Needs { plan?: string; period: 'monthly' | 'yearly'; modules: string[]; collection: string; note: string }
interface Application {
  id: string; ref: string | null; status: 'draft' | 'submitted' | 'info_requested' | 'approved' | 'rejected'
  details: Partial<Details>; needs: Partial<Needs>; total_units: number; info_requested: string | null
  recommendation: { plan: string; amount: number; period: string; note: string } | null
}
const total = (ps: Property[]) => ps.reduce((n, p) => n + Object.values(p.units).reduce((a, b) => a + (b || 0), 0), 0)
const blank = (): Property => ({ name: '', area: '', units: {} })

/** Shown after the email is verified and until the account is approved: fill in, review, submit, then watch the status. */
export function ApplyScreen({ name }: { name: string }) {
  const qc = useQueryClient(), toast = useToast()
  const q = useQuery({ queryKey: ['application'], queryFn: () => api<{ application: Application }>('/application') })
  const plans = usePlans()
  const [step, setStep] = useState(0)
  const [editing, setEditing] = useState(false)
  const [d, setD] = useState<Details>({ business: '', county: '', town: '', role: 'landlord', properties: [blank()] })
  const [n, setN] = useState<Needs>({ period: 'monthly', modules: [], collection: '', note: '' })
  const [reply, setReply] = useState('')
  const a = q.data?.application
  useEffect(() => {
    if (!a) return
    if (a.details.properties?.length) setD({ business: a.details.business ?? '', county: a.details.county ?? '', town: a.details.town ?? '', role: a.details.role ?? 'landlord', properties: a.details.properties })
    else setD((x) => ({ ...x, business: a.details.business ?? x.business }))
    setN((x) => ({ ...x, ...a.needs, modules: a.needs.modules ?? x.modules } as Needs))
  }, [a?.id, a?.status]) // eslint-disable-line react-hooks/exhaustive-deps

  const save = useMutation({
    mutationFn: (body: object) => api<{ application: Application }>('/application', { method: 'PUT', body }),
    onSuccess: (r) => qc.setQueryData(['application'], r),
  })
  const submit = useMutation({ mutationFn: () => api<{ application: Application }>('/application/submit', { body: {} }), onSuccess: (r) => { qc.setQueryData(['application'], r); setEditing(false); toast('Application sent') } })
  const respond = useMutation({ mutationFn: () => api('/application/respond', { body: { message: reply } }), onSuccess: () => { setReply(''); qc.invalidateQueries({ queryKey: ['application'] }); toast('Sent') } })

  if (q.isLoading) return <div className="spinner">Loading…</div>
  if (!a) return <div className="login"><div className="login-card"><ErrorBox error={q.error} /></div></div>

  const shell = (children: React.ReactNode) => (
    <div className="login"><div className="login-card" style={{ maxWidth: 620, textAlign: 'left' }}>
      <img className="oduma-big" src={LOGO} alt="Oduma Corp" width="56" height="56" />
      {children}
      <button className="btn ghost block" onClick={signOut}>Sign out</button>
    </div></div>
  )

  // ---- status view (submitted and waiting, or more information wanted) ----
  if (a.status !== 'draft' && !editing) {
    return shell(
      <>
        <h1>{a.status === 'info_requested' ? 'We need a little more information' : 'Application received'}</h1>
        <p>Reference <b>{a.ref}</b> · {a.total_units} unit{a.total_units === 1 ? '' : 's'}. We will email you the decision, and you can check back here.</p>
        {a.recommendation && <p className="muted">Estimated plan: <b>{a.recommendation.plan}</b>, {kes(a.recommendation.amount)} {a.recommendation.period === 'yearly' ? 'a year' : 'a month'}. {a.recommendation.note}.</p>}
        {a.status === 'info_requested' && a.info_requested && (
          <div className="card tight"><p><b>Our question:</b> {a.info_requested}</p>
            <Field label="Your answer"><textarea rows={3} value={reply} onChange={(e) => setReply(e.target.value)} /></Field>
            <button className="btn primary" disabled={reply.trim().length < 2 || respond.isPending} onClick={() => respond.mutate()}>Send answer</button>
            <ErrorBox error={respond.error} />
          </div>
        )}
        <button className="btn" onClick={() => { setStep(0); setEditing(true) }}>Edit my application</button>
        <p className="muted small">You can change your details while you wait. We review the latest version.</p>
      </>,
    )
  }

  const setProp = (i: number, p: Partial<Property>) => setD({ ...d, properties: d.properties.map((x, j) => (j === i ? { ...x, ...p } : x)) })
  const detailsOk = d.business.trim().length >= 2 && d.county.trim().length >= 2 && d.town.trim().length >= 2 && d.properties.every((p) => p.name.trim()) && total(d.properties) >= 1
  const clean = (): Details => ({ ...d, properties: d.properties.map((p) => ({ ...p, units: Object.fromEntries(Object.entries(p.units).filter(([, v]) => v > 0)) })) })
  const labels = ['Your properties', 'What you need', 'Review and send']
  return shell(
    <>
      <h1>Apply for your RentRoll app</h1>
      <p className="muted">Hello {name}. Your account is created. Step {step + 1} of 3: {labels[step]}.</p>
      <div className="seg" style={{ marginBottom: 12 }}>{labels.map((l, i) => <button key={l} className={step === i ? 'on' : ''} disabled={i > step} onClick={() => setStep(i)}>{i + 1}. {l}</button>)}</div>

      {step === 0 && (
        <>
          <Field label="Business or landlord name"><input value={d.business} onChange={(e) => setD({ ...d, business: e.target.value })} /></Field>
          <div className="row">
            <Field label="County"><Combo value={d.county} onChange={(v) => setD({ ...d, county: v })} options={COUNTIES} placeholder="Start typing, e.g. Nakuru" /></Field>
            <Field label="Town"><Combo value={d.town} onChange={(v) => setD({ ...d, town: v })} options={TOWNS} placeholder="Start typing, e.g. Naivasha" /></Field>
          </div>
          <Field label="You are a"><select value={d.role} onChange={(e) => setD({ ...d, role: e.target.value })}>{ROLES.map(([k, v]) => <option key={k} value={k}>{v}</option>)}</select></Field>
          {d.properties.map((p, i) => (
            <div className="card tight" key={i}>
              <div className="row"><b>Property {i + 1}</b>{d.properties.length > 1 && <button className="btn ghost" onClick={() => setD({ ...d, properties: d.properties.filter((_, j) => j !== i) })}>Remove</button>}</div>
              <div className="row">
                <Field label="Name"><input value={p.name} onChange={(e) => setProp(i, { name: e.target.value })} /></Field>
                <Field label="Area"><Combo value={p.area} onChange={(v) => setProp(i, { area: v })} options={TOWNS} placeholder="Town or estate" /></Field>
              </div>
              <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit,minmax(120px,1fr))', gap: 8 }}>
                {UNIT_KINDS.map(([k, label]) => (
                  <Field key={k} label={label}><input type="number" min={0} inputMode="numeric" value={p.units[k] ?? ''} onChange={(e) => setProp(i, { units: { ...p.units, [k]: Math.max(0, Math.floor(Number(e.target.value) || 0)) } })} /></Field>
                ))}
              </div>
              <p className="muted small">Units in this property: <b>{total([p])}</b></p>
            </div>
          ))}
          {d.properties.length < 50 && <button className="btn" onClick={() => setD({ ...d, properties: [...d.properties, blank()] })}>+ Add another property</button>}
          <p><b>Total units: {total(d.properties)}</b></p>
          <ErrorBox error={save.error} />
          <button className="btn primary block" disabled={!detailsOk || save.isPending} onClick={() => save.mutate({ details: clean() }, { onSuccess: () => setStep(1) })}>Save and continue</button>
        </>
      )}

      {step === 1 && (
        <>
          <Field label="Plan you prefer" hint="A suggestion only. We confirm the plan and price when we approve you.">
            <select value={n.plan ?? ''} onChange={(e) => setN({ ...n, plan: e.target.value || undefined })}>
              <option value="">Not sure, recommend one</option>
              {(plans.data?.plans ?? []).map((p) => <option key={p.id} value={p.id}>{p.name}</option>)}
            </select>
          </Field>
          <Field label="Billing"><select value={n.period} onChange={(e) => setN({ ...n, period: e.target.value as Needs['period'] })}><option value="monthly">Monthly</option><option value="yearly">Yearly</option></select></Field>
          <h4>What do you bill tenants for?</h4>
          <div className="row" style={{ flexWrap: 'wrap' }}>{MODULES.map(([k, label]) => (
            <label key={k} className="check"><input type="checkbox" checked={n.modules.includes(k)} onChange={(e) => setN({ ...n, modules: e.target.checked ? [...n.modules, k] : n.modules.filter((x) => x !== k) })} /> {label}</label>
          ))}</div>
          <Field label="How do you collect rent today?">
            <select value={COLLECTION.includes(n.collection) ? n.collection : n.collection ? 'other' : ''} onChange={(e) => setN({ ...n, collection: e.target.value === 'other' ? ' ' : e.target.value })}>
              <option value="">Choose one</option>
              {COLLECTION.map((c) => <option key={c} value={c}>{c}</option>)}
              <option value="other">Something else</option>
            </select>
          </Field>
          {n.collection && !COLLECTION.includes(n.collection) && <Field label="Tell us how"><input autoFocus value={n.collection.trimStart()} onChange={(e) => setN({ ...n, collection: e.target.value || ' ' })} placeholder="e.g. standing order, agent collects" /></Field>}
          <Field label="Anything else we should know? (optional)"><textarea rows={3} value={n.note} onChange={(e) => setN({ ...n, note: e.target.value })} /></Field>
          <ErrorBox error={save.error} />
          <div className="row"><button className="btn" onClick={() => setStep(0)}>Back</button><button className="btn primary" disabled={save.isPending} onClick={() => save.mutate({ needs: n }, { onSuccess: () => setStep(2) })}>Save and continue</button></div>
        </>
      )}

      {step === 2 && (
        <>
          <div className="card tight">
            <p><b>{d.business}</b> · {d.town}, {d.county} · {ROLES.find(([k]) => k === d.role)?.[1]}</p>
            <ul className="plain small">{d.properties.map((p, i) => <li key={i}>{p.name}{p.area ? ` (${p.area})` : ''}: {total([p])} units</li>)}</ul>
            <p><b>{total(d.properties)} units</b> · {n.period} · {n.modules.length ? n.modules.join(', ') : 'no extra charges chosen'}</p>
          </div>
          {a.recommendation
            ? <p>Estimated plan: <b>{a.recommendation.plan}</b>, about <b>{kes(a.recommendation.amount)}</b> {a.recommendation.period === 'yearly' ? 'a year' : 'a month'}. <span className="muted">{a.recommendation.note}.</span></p>
            : <p className="muted">We will recommend a plan when we review your application.</p>}
          <p className="muted small">After you send this we review it, then email you. If you owe a subscription payment you will pay by M-Pesa and we confirm it.</p>
          <ErrorBox error={submit.error} />
          <div className="row">
            <button className="btn" onClick={() => setStep(1)}>Back</button>
            {a.status === 'draft'
              ? <button className="btn primary" disabled={submit.isPending} onClick={() => submit.mutate()}>Send my application</button>
              : <button className="btn primary" onClick={() => { setEditing(false); toast('Saved') }}>Done</button>}
          </div>
        </>
      )}
    </>,
  )
}
