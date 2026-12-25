export interface Env {
  CONTROL: D1Database
  ORG: DurableObjectNamespace
  ENVIRONMENT: 'development' | 'staging' | 'production'
  TURNSTILE_SECRET?: string
  PUBLIC_API_URL?: string   // public address of this Worker, used to build the M-Pesa callback URL
  APP_URL?: string          // public address of the web app, used in links inside admin emails
  PAYMENT_PROVIDER?: string // 'manual' (default). Others are not built yet
  EMAIL?: { send(m: { from: string | { email: string; name: string }; to: string; subject: string; text: string }): Promise<{ messageId: string }> } // Cloudflare Email Sending binding (needs a domain)
  EMAIL_FROM?: string       // sender address on the onboarded domain, e.g. no-reply@yourdomain.com
  SKIP_EMAIL_VERIFICATION?: string // '1' lets new accounts in without an email code (no email provider yet). Ignored in production.
  AUTO_APPROVE?: string     // '1' lets new accounts straight in on a trial and notifies the admin. Ignored in production.
  RESTORE_TOKEN?: string    // TEMPORARY secret that switches on the one-time database copy route. Never set in production.
  ENCRYPTION_KEY?: string   // wrangler secret; encrypts TOTP secrets and (later) Daraja credentials
}
