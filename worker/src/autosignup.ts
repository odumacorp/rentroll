import type { Env } from './env'
import { audit, now, queueMessage } from './lib'
import { addDays } from './billing'
import { getSetting } from './subscription'

/** Temporary open sign-up (staging): off unless AUTO_APPROVE=1, and never honoured in production. */
export const autoApproveOn = (env: Env) => env.AUTO_APPROVE === '1' && env.ENVIRONMENT !== 'production'

/**
 * Lets a new landlord straight in on the Growth trial and tells the admin. The admin can still edit, suspend or reject the account afterwards.
 * Safe to call once the email step is done (or skipped): it only acts on accounts still waiting for approval.
 */
export async function autoApprove(env: Env, org: { id: string; name: string }, owner: { id: string; name: string; email: string; phone?: string | null }) {
  const days = Number((await getSetting(env, 'trial_days')) || 14)
  const r = await env.CONTROL.prepare("UPDATE orgs SET status = 'trial', plan_id = 'growth', approved_at = ?, trial_ends_at = ?, auto_approved = 1, info_requested = NULL WHERE id = ? AND status = 'pending_approval'").bind(now(), addDays(Date.now(), days), org.id).run()
  if (!(r.meta?.changes ?? 1)) return false
  await env.CONTROL.prepare("UPDATE applications SET status = 'approved', updated_at = ? WHERE org_id = ? AND status = 'draft'").bind(now(), org.id).run()
  await audit(env, { actor: owner.id, role: 'owner', org: org.id, action: 'org.auto_approved', detail: { mode: 'trial', days } })
  const to = await getSetting(env, 'notify_email')
  const link = `${env.APP_URL ?? ''}/admin`
  const text = `New RentRoll sign-up: ${org.name} (${owner.name}, ${owner.phone ?? 'no phone'}). Let in automatically on a ${days}-day trial. Review, edit or suspend it in the admin console (sign-in required): ${link}`
  if (to) await queueMessage(env, 'email', to, 'signup.new', text)
  else await env.CONTROL.prepare("INSERT INTO outbox (id, channel, recipient_masked, recipient, template, body, status, detail) VALUES (?, 'email', '(not set)', '', 'signup.new', ?, 'failed', 'No notification address is set. Add one in admin settings.')").bind(crypto.randomUUID().slice(0, 16), text).run()
  await queueMessage(env, 'email', owner.email, 'application.approved', `Welcome to RentRoll. ${org.name} is ready: your ${days}-day free trial has started.`)
  return true
}
