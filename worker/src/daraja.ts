// Safaricom Daraja client for tenant payments (flow B). Each landlord uses their own credentials; nothing here is shared.
// SANDBOX BY DEFAULT. Production needs the landlord's own approved Daraja app and is never switched on by this code on its own.
export interface DarajaCreds { env: 'sandbox' | 'production'; shortcode: string; consumerKey: string; consumerSecret: string; passkey: string }

// Replaceable in tests so no real network call is ever made from the test suite.
let fetchImpl: typeof fetch = (...a) => fetch(...a)
export const setDarajaFetch = (f: typeof fetch | null) => { fetchImpl = f ?? ((...a) => fetch(...a)) }

const base = (c: DarajaCreds) => (c.env === 'production' ? 'https://api.safaricom.co.ke' : 'https://sandbox.safaricom.co.ke')
const stamp = () => new Date().toISOString().replace(/[-:T.Z]/g, '').slice(0, 14)

async function token(c: DarajaCreds): Promise<string> {
  const r = await fetchImpl(`${base(c)}/oauth/v1/generate?grant_type=client_credentials`, { headers: { Authorization: `Basic ${btoa(`${c.consumerKey}:${c.consumerSecret}`)}` } })
  if (!r.ok) throw new Error(`M-Pesa sign-in failed (${r.status}). Check the consumer key and secret.`)
  return ((await r.json()) as any).access_token as string
}

export async function stkPush(c: DarajaCreds, o: { phone: string; amount: number; account: string; description: string; callbackUrl: string }) {
  const ts = stamp()
  const r = await fetchImpl(`${base(c)}/mpesa/stkpush/v1/processrequest`, {
    method: 'POST', headers: { Authorization: `Bearer ${await token(c)}`, 'Content-Type': 'application/json' },
    body: JSON.stringify({
      BusinessShortCode: c.shortcode, Password: btoa(c.shortcode + c.passkey + ts), Timestamp: ts, TransactionType: 'CustomerPayBillOnline',
      Amount: o.amount, PartyA: o.phone, PartyB: c.shortcode, PhoneNumber: o.phone, CallBackURL: o.callbackUrl,
      AccountReference: o.account.slice(0, 12), TransactionDesc: o.description.slice(0, 13),
    }),
  })
  const j: any = await r.json().catch(() => ({}))
  if (!r.ok || j.ResponseCode !== '0') throw new Error(j.errorMessage || j.ResponseDescription || `M-Pesa could not send the prompt (${r.status})`)
  return j.CheckoutRequestID as string
}

/** Asks Safaricom directly what happened to a prompt. Callbacks are not signed, so a payment is only trusted after this agrees. */
export async function stkQuery(c: DarajaCreds, checkoutRequestId: string): Promise<{ state: 'paid' | 'failed' | 'processing'; desc: string }> {
  const ts = stamp()
  const r = await fetchImpl(`${base(c)}/mpesa/stkpushquery/v1/query`, {
    method: 'POST', headers: { Authorization: `Bearer ${await token(c)}`, 'Content-Type': 'application/json' },
    body: JSON.stringify({ BusinessShortCode: c.shortcode, Password: btoa(c.shortcode + c.passkey + ts), Timestamp: ts, CheckoutRequestID: checkoutRequestId }),
  })
  const j: any = await r.json().catch(() => ({}))
  // 4999 / "still under processing" means wait; any other non-zero ResultCode is a final failure
  if (j.errorCode === '500.001.1001' || String(j.errorMessage ?? '').toLowerCase().includes('processing')) return { state: 'processing', desc: 'Still processing' }
  if (!r.ok || j.ResponseCode !== '0') throw new Error(j.errorMessage || `Status query failed (${r.status})`)
  if (String(j.ResultCode) === '0') return { state: 'paid', desc: String(j.ResultDesc ?? '') }
  return { state: 'failed', desc: String(j.ResultDesc ?? 'Not paid') }
}
