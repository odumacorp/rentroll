import nodemailer from 'nodemailer'
import { db } from './db.js'

export const fmtMoney = (n: number, cur: string) => `${cur} ${n.toLocaleString('en-KE', { minimumFractionDigits: 0, maximumFractionDigits: 2 })}`

export interface Ctx {
  name: string; first: string; unit: string; building: string; currency: string
  balance: number; total: number; due: string; period: string; days_overdue: number; pay: string
}
export type Kind = 'bill' | 'reminder' | 'custom'

export const PLACEHOLDERS = ['name', 'first', 'unit', 'building', 'balance', 'total', 'due', 'period', 'days_overdue', 'pay']

/** Render a message. `custom` supports {name} {first} {unit} {building} {balance} {total} {due} {period} {days_overdue} {pay}. */
export function render(kind: Kind, c: Ctx, custom?: string): string {
  const pay = c.pay ? ` ${c.pay}` : ''
  if (kind === 'bill') {
    return `Hello ${c.first}, your ${c.period} bill for unit ${c.unit} is ${fmtMoney(c.total, c.currency)}` +
      (c.balance !== c.total ? ` (balance ${fmtMoney(c.balance, c.currency)})` : '') + `, due ${c.due}.${pay} – ${c.building}`
  }
  if (kind === 'reminder') {
    return `Hello ${c.first}, a friendly reminder: ${fmtMoney(c.balance, c.currency)} for unit ${c.unit} ` +
      (c.days_overdue > 0 ? `is ${c.days_overdue} day${c.days_overdue === 1 ? '' : 's'} overdue (due ${c.due})` : `is due on ${c.due}`) +
      `.${pay} Please pay as soon as you can. – ${c.building}`
  }
  const vals: Record<string, string> = {
    name: c.name, first: c.first, unit: c.unit, building: c.building, balance: fmtMoney(c.balance, c.currency), total: fmtMoney(c.total, c.currency),
    due: c.due, period: c.period, days_overdue: String(c.days_overdue), pay: c.pay,
  }
  return (custom ?? '').replace(/\{(\w+)\}/g, (m, k) => (k in vals ? vals[k] : m))
}

const smsConfigured = () => !!(process.env.AT_API_KEY && process.env.AT_USERNAME)
const smtpConfigured = () => !!process.env.SMTP_HOST
export const channelsAvailable = () => ({ sms: smsConfigured(), email: smtpConfigured() })

/** Sends via Africa's Talking (SMS) or SMTP (email) when configured; otherwise records a
 *  'simulated' message so the flow can be demoed without credentials. */
export async function sendMessage(opts: { billId?: number | null; tenantId?: number | null; channel: 'sms' | 'email'; to: string; subject: string; body: string }) {
  const log = (status: string, detail?: string) =>
    db.prepare('INSERT INTO messages (bill_id, tenant_id, channel, recipient, body, status, detail) VALUES (?,?,?,?,?,?,?)')
      .run(opts.billId ?? null, opts.tenantId ?? null, opts.channel, opts.to, opts.body, status, detail ?? null)
  try {
    if (opts.channel === 'sms') {
      if (!smsConfigured()) { log('simulated', 'SMS gateway not configured (set AT_USERNAME / AT_API_KEY)'); return 'simulated' }
      const base = process.env.AT_USERNAME === 'sandbox' ? 'https://api.sandbox.africastalking.com' : 'https://api.africastalking.com'
      const res = await fetch(`${base}/version1/messaging`, {
        method: 'POST',
        headers: { apiKey: process.env.AT_API_KEY!, 'Content-Type': 'application/x-www-form-urlencoded', Accept: 'application/json' },
        body: new URLSearchParams({ username: process.env.AT_USERNAME!, to: opts.to, message: opts.body, ...(process.env.AT_SENDER ? { from: process.env.AT_SENDER } : {}) }),
      })
      if (!res.ok) throw new Error(`SMS gateway ${res.status}`)
      log('sent'); return 'sent'
    }
    if (!smtpConfigured()) { log('simulated', 'SMTP not configured (set SMTP_HOST / SMTP_USER / SMTP_PASS)'); return 'simulated' }
    const t = nodemailer.createTransport({ host: process.env.SMTP_HOST, port: Number(process.env.SMTP_PORT ?? 587), auth: process.env.SMTP_USER ? { user: process.env.SMTP_USER, pass: process.env.SMTP_PASS } : undefined })
    await t.sendMail({ from: process.env.SMTP_FROM ?? process.env.SMTP_USER, to: opts.to, subject: opts.subject, text: opts.body })
    log('sent'); return 'sent'
  } catch (e: any) {
    log('failed', e.message)
    throw new Error(`Could not send ${opts.channel}: ${e.message}`)
  }
}
