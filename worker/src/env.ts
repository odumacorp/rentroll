export interface Env {
  CONTROL: D1Database
  ORG: DurableObjectNamespace
  ENVIRONMENT: 'development' | 'staging' | 'production'
  TURNSTILE_SECRET?: string
  APP_URL?: string          // public address of the web app, used in links inside admin emails
  PAYMENT_PROVIDER?: string // 'manual' (default). Others are not built yet
  ENCRYPTION_KEY?: string   // wrangler secret; encrypts TOTP secrets and (later) Daraja credentials
}
