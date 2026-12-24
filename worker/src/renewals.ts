// Scheduled job (hourly): trial expiry, renewal invoices, reminders, past-due and read-only. Timings come from admin settings.
import type { Env } from './env'
import { addDays, kes, type Period } from './billing'
import { audit, now, queueMessage } from './lib'
import { reconcileMpesa } from './mpesa'
import { createInvoice, getPaymentDetails, getSetting, paymentRequestText } from './subscription'

const DAY = 864e5
export async function unitCount(env: Env, orgId: string): Promise<number | null> {
  try {
    const r = await env.ORG.get(env.ORG.idFromName(orgId)).fetch(new Request('http://org/__internal/stats', { headers: { 'x-rr-internal': '1' } }))
    return r.ok ? ((await r.json()) as any).units : null
  } catch { return null }
}
const ownerEmail = async (env: Env, orgId: string) => (await env.CONTROL.prepare("SELECT u.email FROM memberships m JOIN users u ON u.id = m.user_id WHERE m.org_id = ? AND m.role = 'owner'").bind(orgId).first<any>())?.email as string | undefined

export async function runRenewals(env: Env, nowMs = Date.now()) {
  const t = JSON.parse((await getSetting(env, 'renewal_timings')) || '{}') as { invoice_days_before: number; reminders_before: number[]; reminders_after: number[]; read_only_after_days: number }
  const nowIso = new Date(nowMs).toISOString()
  const out = { invoices: 0, reminders: 0, past_due: 0, read_only: 0, trials_ended: 0 }

  // 1. trials that ended: nothing is deleted, the account becomes read-only until a plan is chosen
  for (const o of (await env.CONTROL.prepare("SELECT id, name FROM orgs WHERE status = 'trial' AND trial_ends_at IS NOT NULL AND trial_ends_at < ?").bind(nowIso).all<any>()).results) {
    await env.CONTROL.prepare("UPDATE orgs SET status = 'read_only', status_reason = 'Your free trial has ended. Choose a plan to continue.' WHERE id = ? AND status = 'trial'").bind(o.id).run()
    await audit(env, { role: 'system', org: o.id, action: 'org.trial_ended', detail: { before: 'trial', after: 'read_only' } })
    const e = await ownerEmail(env, o.id); if (e) await queueMessage(env, 'email', e, 'trial.ended', `Your RentRoll free trial for ${o.name} has ended. Your data is safe. Open Subscription to choose a plan, or the Free plan if you have 3 units or fewer.`)
    out.trials_ended++
  }

  // 2. renewal invoices, created invoice_days_before the period ends
  const due = (await env.CONTROL.prepare("SELECT * FROM orgs WHERE status IN ('active','past_due') AND plan_id IS NOT NULL AND plan_id != 'free' AND period_end IS NOT NULL AND period_end < ?").bind(new Date(nowMs + t.invoice_days_before * DAY).toISOString()).all<any>()).results
  for (const o of due) {
    const open = await env.CONTROL.prepare("SELECT 1 FROM invoices WHERE org_id = ? AND kind = 'renewal' AND status IN ('unpaid','part_paid') AND period_start >= ?").bind(o.id, addDays(Date.parse(o.period_end), -1)).first()
    const already = await env.CONTROL.prepare("SELECT 1 FROM invoices WHERE org_id = ? AND kind = 'renewal' AND period_start = ?").bind(o.id, o.period_end).first()
    if (open || already) continue
    const planId = o.next_plan_id ?? o.plan_id, period = (o.next_period ?? o.billing_period ?? 'monthly') as Period
    const units = (await unitCount(env, o.id)) ?? 0 // billable units: active units on the invoice date
    const inv = await createInvoice(env, { orgId: o.id, planId, units, period, kind: 'renewal', by: null })
    if ('error' in inv) { await audit(env, { role: 'system', org: o.id, action: 'renewal.invoice_failed', detail: { error: inv.error, plan: planId, units } }); continue }
    if (o.next_plan_id) await env.CONTROL.prepare('UPDATE orgs SET next_plan_id = NULL, next_period = NULL WHERE id = ?').bind(o.id).run()
    const row = await env.CONTROL.prepare('SELECT number, amount_due, due_date FROM invoices WHERE id = ?').bind(inv.id).first<any>()
    const e = await ownerEmail(env, o.id)
    if (e) await queueMessage(env, 'email', e, 'invoice.renewal', paymentRequestText(o, row, await getPaymentDetails(env)))
    await audit(env, { role: 'system', org: o.id, action: 'renewal.invoice_created', detail: { invoice: row.number, units, amount: row.amount_due } })
    out.invoices++
  }

  // 3. reminders and overdue handling for every open invoice
  const open = (await env.CONTROL.prepare("SELECT i.*, o.name org_name, o.status org_status FROM invoices i JOIN orgs o ON o.id = i.org_id WHERE i.status IN ('unpaid','part_paid') AND i.kind != 'signup'").all<any>()).results
  for (const i of open) {
    const dueMs = Date.parse(i.due_date)
    const daysTo = Math.ceil((dueMs - nowMs) / DAY)
    const overdue = Math.floor((nowMs - dueMs) / DAY)
    const kinds: { kind: string; rank: number }[] = []
    for (const d of t.reminders_before) if (daysTo <= d) kinds.push({ kind: `before_${d}`, rank: d })
    for (const d of t.reminders_after) if (overdue >= d) kinds.push({ kind: `after_${d}`, rank: -d })
    // several may be due after downtime; send only the most urgent and mark the rest as handled
    kinds.sort((a, b) => a.rank - b.rank)
    const fresh: string[] = []
    for (const k of kinds) if (!(await env.CONTROL.prepare('SELECT 1 FROM reminders_sent WHERE invoice_id = ? AND kind = ?').bind(i.id, k.kind).first())) fresh.push(k.kind)
    if (fresh.length) {
      for (const k of fresh) await env.CONTROL.prepare('INSERT OR IGNORE INTO reminders_sent (invoice_id, kind) VALUES (?,?)').bind(i.id, k).run()
      const e = await ownerEmail(env, i.org_id)
      const text = daysTo > 0 ? `Reminder: invoice ${i.number} (${kes(i.amount_due - i.paid_amount)}) is due in ${daysTo} day${daysTo === 1 ? '' : 's'}.` : daysTo === 0 ? `Invoice ${i.number} (${kes(i.amount_due - i.paid_amount)}) is due today.` : `Invoice ${i.number} (${kes(i.amount_due - i.paid_amount)}) is ${overdue} day${overdue === 1 ? '' : 's'} overdue.`
      if (e) await queueMessage(env, 'email', e, 'invoice.reminder', `${text}\n${paymentRequestText({ name: i.org_name }, { number: i.number, amount_due: i.amount_due - i.paid_amount, due_date: i.due_date }, await getPaymentDetails(env))}`)
      out.reminders++
    }
    if (i.kind === 'renewal' && overdue > t.read_only_after_days && ['active', 'past_due'].includes(i.org_status)) {
      await env.CONTROL.prepare("UPDATE orgs SET status = 'read_only', status_reason = 'Subscription unpaid. Pay the invoice to restore full access.' WHERE id = ?").bind(i.org_id).run()
      await audit(env, { role: 'system', org: i.org_id, action: 'org.read_only', detail: { invoice: i.number, overdue_days: overdue, before: i.org_status, after: 'read_only' } })
      out.read_only++
    } else if (i.kind === 'renewal' && overdue > 0 && i.org_status === 'active') {
      await env.CONTROL.prepare("UPDATE orgs SET status = 'past_due' WHERE id = ?").bind(i.org_id).run()
      await audit(env, { role: 'system', org: i.org_id, action: 'org.past_due', detail: { invoice: i.number, overdue_days: overdue, before: 'active', after: 'past_due' } })
      out.past_due++
    }
  }
  await reconcileMpesa(env).catch(() => {})
  return out
}
