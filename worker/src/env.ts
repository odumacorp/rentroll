export interface Env {
  CONTROL: D1Database
  ORG: DurableObjectNamespace
  ENVIRONMENT: 'development' | 'staging' | 'production'
  TURNSTILE_SECRET?: string
  ENCRYPTION_KEY?: string   // wrangler secret; encrypts TOTP secrets and (later) Daraja credentials
}
