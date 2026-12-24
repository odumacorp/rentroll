export interface Env {
  CONTROL: D1Database
  ORG: DurableObjectNamespace
  ENVIRONMENT: 'development' | 'staging' | 'production'
  TURNSTILE_SECRET?: string
}
