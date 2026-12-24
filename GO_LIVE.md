# GO_LIVE: what only you can do

Honest status as of this commit. Nothing here has been deployed, and nothing live has been paid for or enabled.

## What is built and tested (locally)
- Cloudflare Worker API, D1 control schema, one Durable Object database per landlord organisation, sign-up with email and phone verification, approval states, server-side status gate, admin sign-in with mandatory authenticator-app login, approvals, suspend and reactivate, audit log, first-admin bootstrap command. 43 automated tests in `worker/test`, all passing.
- The existing landlord features (3D view, billing, tenants, import, move-in) run unchanged inside each organisation database.

## What is NOT done yet
| Area | State |
|---|---|
| Landlord web app talking to the new API (new sign-up screens, verification step, status banners) | not started. The browser app still uses the old Express login. |
| `/admin` screens for approvals, accounts, suspend | API done, **screens not built**. This is why you cannot see approvals in the admin page yet. |
| Plans, subscriptions, trials, M-Pesa subscription payments, reminders | not started |
| Tenant portal, tenant M-Pesa payments, SMS and email sending, announcements | not started. Messages are queued as `not_sent` and never claim delivery. |
| Reversal entries instead of deleting payments | not started |
| Photos and logos (R2), signed links | not started. Photos do not persist in the Worker yet. |
| Bill PDFs inside the Worker | untested (pdfkit bundles, but has not been run on Cloudflare) |
| Landing "Get your app", pricing page, branded manifest, install flows, offline meter readings | not started |
| CI, error monitoring, uptime checks, backups documentation | not started |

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
| 7 | Safaricom paybill or till, Daraja sandbox keys, then production approval | not done |
| 8 | SMS provider (Africa's Talking) account and sender ID; email domain records (SPF, DKIM) | not done |
| 9 | Data Commissioner (ODPC) registration check; KRA and eTIMS advice; lawyer review of privacy policy, terms and data processing agreement | not done |
| 10 | First real KSh 1 payment test | not done |
