# GO_LIVE: what only you can do

Honest status as of this commit. Nothing here has been deployed, and nothing live has been paid for or enabled.

## What is built and tested (locally)
- Cloudflare Worker API, D1 control schema, one Durable Object database per landlord organisation, sign-up with email verification, status gate, admin sign-in with mandatory authenticator-app login, audit log, first-admin bootstrap command.
- **In-app application** (properties with units by kind, needs, review, reference `RR-YYYY-NNNN`), applicant status page, edit while waiting, answer requests for information.
- **Approval** with three outcomes (request payment, 14-day Growth trial, Free for 3 units or fewer), message preview, WhatsApp text, `awaiting_payment` status.
- **Manual subscription payments:** server-priced invoices, "I have paid" submissions (never activate on their own), admin confirm or reject against your M-Pesa statement, one use per M-Pesa code, part and over-payments (credit), receipts, payment details editable only by a super admin after re-entering their authenticator code (with an alert email).
- **Hourly job:** renewal invoices, reminders, past due, read-only after the grace period, ended trials (nothing is deleted).
- **Screens:** landing page with pricing and the four steps, Plans tab, application wizard, admin Applications, Payments to confirm, Accounts, Settings (payment details, notification email, plan prices), Audit.
- Sign in with email, phone number or business name.
- **Support tools:** per-landlord properties (counts only), invoices, logs (audit, masked message log, M-Pesa prompts, payments to review), billing a landlord, requesting access. Opening a landlord's workspace needs the landlord to switch on support access (1 hour to 3 days, revocable); the session lasts 2 hours, dies with the grant, and every change is audited. Support cannot change passwords, M-Pesa keys or grants.
- **Tenant portal:** phone-code sign-in, own bills only, M-Pesa prompt to the phone that signed in. Callbacks are checked against our own request, the amount, and a Safaricom status query before anything reaches the books; mismatches go to a review queue.
- 74 Worker tests, 53 legacy API tests, all passing.

## What is NOT done yet
| Area | State |
|---|---|
| Tenant portal and tenant M-Pesa payments | **built, sandbox only**. Never run against Safaricom: tests use a fake Safaricom. Real use needs the landlord's own Daraja app, the callback address registered with Safaricom, `PUBLIC_API_URL` set, a super admin switching on `allow_production_mpesa`, and a KSh 1 test. Tenant sign-in codes are queued as `not_sent` until an SMS provider is connected |
| SMS and email **sending** | messages are queued as `not_sent` and never claim delivery. No provider connected. |
| Automatic subscription payments (Paystack or Daraja) | documented stub only (`worker/src/payments/provider.ts`). Manual confirmation is the only live path. |
| Reversal entries instead of deleting payments | not started |
| Photos and logos (R2), signed links | not started. Photos do not persist in the Worker yet. |
| Bill PDFs inside the Worker | untested on Cloudflare |
| Branded manifest, offline meter readings, store builds | not started |
| CI, error monitoring, uptime checks, backups documentation | not started |
| Admin screen for entering a payment a landlord reported by phone | API exists (`/admin/invoices/:id/manual-payment`), no screen |

## Limits of testing so far
- `workerd` (Cloudflare's runtime) cannot run on this Mac (macOS 12). The Worker code is tested in Node with D1 and Durable Object storage emulated over SQLite. It bundles correctly (`wrangler deploy --dry-run`), but it has **never run on Cloudflare itself**. First run on Linux CI or staging may surface runtime differences.

## Steps for you (in order)
| # | Step | Status |
|---|---|---|
| 1 | Create a Cloudflare account, upgrade to the Workers Paid plan (Durable Objects, D1 at production scale) | not done |
| 2 | `npx wrangler login`, then create D1 databases `rentroll-control` for staging and production, put the ids in `worker/wrangler.toml` environments | not done |
| 3 | Set secrets: `npx wrangler secret put ENCRYPTION_KEY` (a long random value, keep a copy in a password manager), `TURNSTILE_SECRET` | not done |
| 4 | Create a Turnstile site and put the site key into the sign-up page | not done |
| 5 | Create the first admin: `ADMIN_EMAIL=... ADMIN_NAME=... ADMIN_PASSWORD=... CONFIRM_REMOTE=yes node worker/scripts/create-admin.mjs --remote` | not done |
| 6 | Domain and DNS on Cloudflare | not done |
| 7a | **Decide the M-Pesa number or till/paybill landlords pay for subscriptions**, then enter it in Admin > Settings > Payment details (needs your authenticator code). Also set the notification email there. Until you do, "request payment" is refused | not done |
| 7b | Later: Paystack account approval (or Safaricom Daraja production approval) to automate subscription payments. Tenant rent payments use each landlord's own Daraja credentials | not done |
| 8 | SMS provider (Africa's Talking) account and sender ID; email domain records (SPF, DKIM) | not done |
| 9 | Data Commissioner (ODPC) registration check; KRA and eTIMS advice; lawyer review of privacy policy, terms and data processing agreement | not done |
| 10 | First real KSh 1 payment test | not done |


## Sign-in methods (email code, SMS code, passkeys)
- **Passkeys are built** and need no outside service: set `APP_URL` to the exact public address of the web app (for example `https://app.yourdomain.co.ke`). Passkeys are tied to that address; changing the domain later makes existing passkeys stop working. Only ES256 (the default on phones, laptops and security keys) is supported; tested with a software authenticator, **not yet with a real phone or laptop on a real domain**.
- **Email and SMS sign-in codes are built but switched off in production.** They only work in development, where the code is shown on screen. They turn on when an email provider and an SMS provider are connected (Phase 6); until then nothing is delivered, so the options stay hidden. SMS sign-in also needs the landlord's phone number to be confirmed by RentRoll first.
- Administrators are excluded from all three: they always sign in at `/admin` with a password and an authenticator code.

## Staging (deployed, private test copy)
- Address: https://rentroll-api-staging.rentroll-6b0.workers.dev (the web app and the API are served from the same Worker). Cloudflare account "RentRoll", D1 `rentroll-control-staging`, secrets `ENCRYPTION_KEY` and `TURNSTILE_SECRET` set. Not production: no real data, no real messages, no real M-Pesa.
- Turnstile on staging uses Cloudflare's published always-pass **test** secret, so it gives no bot protection. Production needs a real site key and secret (step 3 and 4 above).
- Staging has no email or SMS provider, so verification codes are never delivered. Test accounts are marked verified directly in the staging database.
- Deploy: `cd client && VITE_LIVE=1 VITE_TURNSTILE_SITE_KEY=1x00000000000000000000AA npm run build && cd ../worker && CLOUDFLARE_ACCOUNT_ID=<id> npx wrangler deploy --env staging`. That site key is Cloudflare's published always-pass TEST key; it pairs with the test secret on staging. Replace both with real ones before launch. Migrations: `npx wrangler d1 migrations apply rentroll-control-staging --env staging --remote`.
- First staging admin: `ADMIN_EMAIL=... ADMIN_NAME=... ADMIN_PASSWORD=... CONFIRM_REMOTE=yes node scripts/create-admin.mjs --remote --db rentroll-control-staging --env staging`.
- Checked on real Cloudflare (workerd): health, plans, sign-up, sign-in, per-landlord Durable Object database, adding a property with a layout, assigning a tenant with a move-in bill and payment, dashboard figures, property icons.
