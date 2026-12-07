// Optional Safaricom Daraja integration (STK push + callback). Off unless env is set:
//   DARAJA_ENV=sandbox|production  DARAJA_CONSUMER_KEY  DARAJA_CONSUMER_SECRET
//   DARAJA_SHORTCODE  DARAJA_PASSKEY  PUBLIC_URL (https URL Safaricom can reach for the callback)
export const darajaConfigured = () =>
  !!(process.env.DARAJA_CONSUMER_KEY && process.env.DARAJA_CONSUMER_SECRET && process.env.DARAJA_SHORTCODE && process.env.DARAJA_PASSKEY && process.env.PUBLIC_URL)

const base = () => (process.env.DARAJA_ENV === 'production' ? 'https://api.safaricom.co.ke' : 'https://sandbox.safaricom.co.ke')

let cached: { token: string; exp: number } | null = null
async function token(): Promise<string> {
  if (cached && cached.exp > Date.now()) return cached.token
  const auth = Buffer.from(`${process.env.DARAJA_CONSUMER_KEY}:${process.env.DARAJA_CONSUMER_SECRET}`).toString('base64')
  const r = await fetch(`${base()}/oauth/v1/generate?grant_type=client_credentials`, { headers: { Authorization: `Basic ${auth}` } })
  if (!r.ok) throw new Error(`Daraja auth failed (${r.status})`)
  const j: any = await r.json()
  cached = { token: j.access_token, exp: Date.now() + (Number(j.expires_in) - 60) * 1000 }
  return cached.token
}

/** Normalise Kenyan numbers to 2547XXXXXXXX / 2541XXXXXXXX */
export function normalisePhone(p: string): string {
  const d = p.replace(/[^\d]/g, '')
  if (/^0[17]\d{8}$/.test(d)) return '254' + d.slice(1)
  if (/^254[17]\d{8}$/.test(d)) return d
  if (/^[17]\d{8}$/.test(d)) return '254' + d
  throw new Error('Enter a valid Kenyan phone number (e.g. 0712345678)')
}

export async function stkPush(opts: { phone: string; amount: number; account: string; description: string }): Promise<string> {
  const ts = new Date().toISOString().replace(/[-:T.Z]/g, '').slice(0, 14)
  const shortcode = process.env.DARAJA_SHORTCODE!
  const password = Buffer.from(shortcode + process.env.DARAJA_PASSKEY + ts).toString('base64')
  const phone = normalisePhone(opts.phone)
  const r = await fetch(`${base()}/mpesa/stkpush/v1/processrequest`, {
    method: 'POST',
    headers: { Authorization: `Bearer ${await token()}`, 'Content-Type': 'application/json' },
    body: JSON.stringify({
      BusinessShortCode: shortcode, Password: password, Timestamp: ts,
      TransactionType: process.env.DARAJA_TXN_TYPE ?? 'CustomerPayBillOnline',
      Amount: Math.ceil(opts.amount), PartyA: phone, PartyB: shortcode, PhoneNumber: phone,
      CallBackURL: `${process.env.PUBLIC_URL}/api/mpesa/callback/${process.env.DARAJA_CALLBACK_SECRET ?? ''}`,
      AccountReference: opts.account.slice(0, 12), TransactionDesc: opts.description.slice(0, 13),
    }),
  })
  const j: any = await r.json().catch(() => ({}))
  if (!r.ok || j.ResponseCode !== '0') throw new Error(j.errorMessage || j.ResponseDescription || `STK push failed (${r.status})`)
  return j.CheckoutRequestID as string
}
