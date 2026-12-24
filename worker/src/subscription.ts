// Subscription invoices and manual payment confirmation (flow A). Tenants' rent is a separate flow and never touches this.
import type { Env } from './env'
import { addDays, addPeriod, kes, nextNumber, priceFor, loadPlans, type Period, type Plan } from './billing'
import { audit, now, queueMessage } from './lib'
import { randomHex } from './crypto'

export interface PaymentDetails { mpesa_number: string; till_or_paybill: string; registered_name: string; instructions: string }
export const getSetting = async (env: Env, key: string) => (await env.CONTROL.prepare('SELECT value FROM settings WHERE key = ?').bind(key).first<{ value: string }>())?.value ?? ''
export const getPaymentDetails = async (env: Env): Promise<PaymentDetails> => JSON.parse((await getSetting(env, 'payment_details')) || '{}')

/** The text a landlord gets (email, app) and the admin can send on WhatsApp. Details come from settings, never from code. */
export function paymentRequestText(org: { name: string }, inv: { number: string; amount_due: number; due_date: string }, d: PaymentDetails) {
  const to = [d.mpesa_number && `M-Pesa number ${d.mpesa_number}`, d.till_or_paybill && `Till/Paybill ${d.till_or_paybill}`].filter(Boolean).join(' · ')
  return `RentRoll invoice ${inv.number} for ${org.name}: pay exactly ${kes(inv.amount_due)} by ${inv.due_date.slice(0, 10)}.\n` +
    `${to}${d.registered_name ? ` (registered name: ${d.registered_name})` : ''}. Use ${inv.number} as the reference.\n` +
    `${d.instructions ? d.instructions + '\n' : ''}After paying, open RentRoll > Subscription > "I have paid" and enter the M-Pesa code.`
}

/** Creates an invoice. The amount is calculated here from the plans table; `override` is an admin-agreed price, recorded with a reason. */
export async function createInvoice(env: Env, o: { orgId: string; planId: string; units: number; period: Period; kind: 'signup' | 'renewal' | 'upgrade'; by: string | null; override?: { amount: number; reason: string } }) {
  const plans = await loadPlans(env)
  const plan = plans.find((p) => p.id === o.planId)
  if (!plan) return { error: 'Unknown plan' as const }
  const priced = o.override ? { amount: o.override.amount } : priceFor(plan, o.units, o.period)
  if ('error' in priced) return { error: priced.error }
  const org = await env.CONTROL.prepare('SELECT credit_balance, period_end FROM orgs WHERE id = ?').bind(o.orgId).first<any>()
  const credit = Math.min(org?.credit_balance ?? 0, priced.amount)
  const days = Number((await getSetting(env, 'invoice_due_days')) || 7)
  const id = randomHex(12), number = await nextNumber(env, 'INV')
  const start = o.kind === 'renewal' && org?.period_end && org.period_end > now() ? org.period_end : now()
  const stmts = [
    env.CONTROL.prepare('INSERT INTO invoices (id, number, org_id, plan_id, period, units, list_amount, credit_applied, amount_due, override_reason, status, period_start, period_end, due_date, kind, created_by) VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)')
      .bind(id, number, o.orgId, o.planId, o.period, o.units, priced.amount, credit, priced.amount - credit, o.override?.reason ?? null, priced.amount - credit === 0 ? 'paid' : 'unpaid', start, addPeriod(start, o.period), o.kind === 'renewal' && org?.period_end ? org.period_end : addDays(Date.now(), days), o.kind, o.by),
  ]
  if (credit > 0) {
    stmts.push(env.CONTROL.prepare('UPDATE orgs SET credit_balance = credit_balance - ? WHERE id = ?').bind(credit, o.orgId))
    stmts.push(env.CONTROL.prepare('INSERT INTO credit_ledger (org_id, amount, reason, invoice_id) VALUES (?,?,?,?)').bind(o.orgId, -credit, `Applied to ${number}`, id))
  }
  await env.CONTROL.batch(stmts)
  return { id, number, amount_due: priced.amount - credit, list_amount: priced.amount, credit_applied: credit, plan }
}

/**
 * The ONLY place a subscription payment becomes real. Called when an admin confirms a submission (and, later, by a verified
 * Paystack or Daraja confirmation). Idempotent per submission: a payment is applied once.
 */
export async function applyConfirmedPayment(env: Env, paymentId: string, by: { id: string; role: string }, amount?: number, note?: string) {
  const p = await env.CONTROL.prepare('SELECT * FROM invoice_payments WHERE id = ?').bind(paymentId).first<any>()
  if (!p) return { error: 'Payment not found', status: 404 }
  if (p.status !== 'submitted') return { error: `This payment was already ${p.status}.`, status: 409 }
  const inv = await env.CONTROL.prepare('SELECT * FROM invoices WHERE id = ?').bind(p.invoice_id).first<any>()
  if (!inv || inv.status === 'void') return { error: 'The invoice is not payable', status: 409 }
  const confirmed = amount ?? p.amount_claimed
  if (!Number.isInteger(confirmed) || confirmed <= 0) return { error: 'Enter the amount you found on the statement', status: 400 }
  const owed = inv.amount_due - inv.paid_amount
  const applied = Math.min(confirmed, Math.max(owed, 0))
  const surplus = confirmed - applied
  const receiptNo = await nextNumber(env, 'RCPT')
  const stmts = [
    // the unique receipt per payment makes a second, simultaneous confirmation fail and roll the whole batch back
    env.CONTROL.prepare('INSERT INTO receipts (id, number, org_id, invoice_id, payment_id, amount) VALUES (?,?,?,?,?,?)').bind(randomHex(12), receiptNo, inv.org_id, inv.id, paymentId, confirmed),
    env.CONTROL.prepare("UPDATE invoice_payments SET status = 'confirmed', amount_confirmed = ?, reviewed_by = ?, reviewed_at = ?, note = ? WHERE id = ? AND status = 'submitted'").bind(confirmed, by.id, now(), note ?? null, paymentId),
    env.CONTROL.prepare("UPDATE invoices SET paid_amount = paid_amount + ?, status = CASE WHEN paid_amount + ? >= amount_due THEN 'paid' ELSE 'part_paid' END WHERE id = ?").bind(applied, applied, inv.id),
    // activate only if that update left the invoice fully paid; this also restores read-only and past-due accounts
    env.CONTROL.prepare("UPDATE orgs SET status = CASE WHEN status IN ('awaiting_payment','past_due','read_only','trial','pending_approval') THEN 'active' ELSE status END, plan_id = ?, billing_period = ?, period_end = ?, status_reason = NULL WHERE id = ? AND EXISTS (SELECT 1 FROM invoices WHERE id = ? AND status = 'paid')").bind(inv.plan_id, inv.period, inv.period_end, inv.org_id, inv.id),
  ]
  if (surplus > 0) {
    stmts.push(env.CONTROL.prepare('UPDATE orgs SET credit_balance = credit_balance + ? WHERE id = ?').bind(surplus, inv.org_id))
    stmts.push(env.CONTROL.prepare('INSERT INTO credit_ledger (org_id, amount, reason, invoice_id, payment_id) VALUES (?,?,?,?,?)').bind(inv.org_id, surplus, `Overpayment on ${inv.number}`, inv.id, paymentId))
  }
  try { await env.CONTROL.batch(stmts) } catch { return { error: 'This payment was already reviewed.', status: 409 } }
  const full = (await env.CONTROL.prepare('SELECT status FROM invoices WHERE id = ?').bind(inv.id).first<any>()).status === 'paid'
  const paidTotal = inv.paid_amount + applied
  await audit(env, { actor: by.id, role: by.role, org: inv.org_id, action: 'payment.confirmed', detail: { invoice: inv.number, code: p.mpesa_code, claimed: p.amount_claimed, confirmed, applied, surplus, invoice_paid: full, note } })
  const owner = await env.CONTROL.prepare("SELECT u.email FROM memberships m JOIN users u ON u.id = m.user_id WHERE m.org_id = ? AND m.role = 'owner'").bind(inv.org_id).first<any>()
  if (owner) await queueMessage(env, 'email', owner.email, 'payment.confirmed', `Payment received: ${kes(confirmed)} for invoice ${inv.number} (receipt ${receiptNo}). ${full ? 'Your plan is active.' : `Balance still to pay: ${kes(inv.amount_due - paidTotal)}.`}${surplus ? ` ${kes(surplus)} extra is kept as credit on your account.` : ''}`)
  return { ok: true as const, receipt: receiptNo, invoice_paid: full, applied, surplus }
}
