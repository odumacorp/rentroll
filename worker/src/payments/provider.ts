// Subscription payments (flow A) go through this interface so the way money is collected can change without touching
// invoices, activation or receipts.
//
// TODAY: only `manual` is real. The landlord pays the M-Pesa number shown in the app, submits the code, and an admin
// confirms it against the M-Pesa or bank statement. A submitted code never activates anything on its own.
//
// LATER (not built; do not enable without credentials and approval, see GO_LIVE.md):
//   - paystack: create a checkout for an invoice, then confirm the payment from Paystack's signed webhook AND by
//     re-fetching the transaction from Paystack before calling `applyConfirmedPayment`.
//   - daraja:   STK push to the landlord's phone for an invoice, then confirm through the transaction status query
//     (callbacks are unsigned and untrusted) before calling `applyConfirmedPayment`.
// Both must end in the same `applyConfirmedPayment` (src/subscription.ts) so receipts, credit and activation are identical,
// and manual confirmation stays available as a backup.
export interface PaymentProvider {
  readonly id: 'manual' | 'paystack' | 'daraja'
  readonly automatic: boolean
  /** Instructions to show the payer for an invoice. */
  describe(invoice: { number: string; amount_due: number; due_date: string }): Promise<Record<string, unknown>>
}

export const manualProvider: PaymentProvider = {
  id: 'manual',
  automatic: false,
  async describe(invoice) { return { provider: 'manual', reference: invoice.number, amount: invoice.amount_due, due_date: invoice.due_date } },
}

/** Feature flag: which provider is switched on. Anything but "manual" is refused until it is built. */
export function activeProvider(flag: string | undefined): PaymentProvider {
  if (!flag || flag === 'manual') return manualProvider
  throw new Error(`Payment provider "${flag}" is not available yet`)
}
