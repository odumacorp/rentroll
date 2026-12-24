# RentRoll runbook

Who this is for: whoever runs the live service. Staging is the private test copy; production does not exist yet.

## Environments
| | Address | Database | Purpose |
|---|---|---|---|
| Local | http://localhost:5173 (`npm run dev:live`) | `worker/.dev-data` | development, sample data |
| Demo | https://odumacorp.github.io/rentroll/ | in the visitor's browser | public demo, no real data |
| Staging | https://rentroll-api-staging.rentroll-6b0.workers.dev | `rentroll-control-staging` | testing before production |
| Production | not created | `rentroll-control` | real landlords |

Cloudflare account: "RentRoll" (id in `worker/wrangler.toml`). Always pass `CLOUDFLARE_ACCOUNT_ID` because the login can see two accounts.

## Deploy (staging)
1. `cd client && VITE_LIVE=1 VITE_TURNSTILE_SITE_KEY=<site key> npm run build`
2. `cd worker && npx wrangler d1 migrations apply rentroll-control-staging --env staging --remote`
3. `npx wrangler deploy --env staging`
4. Check `/api/health` answers `{"ok":true,"environment":"staging"}`.

## First production deploy (needs the owner's go-ahead for each step)
1. Domain on Cloudflare; onboard it to Email Sending (`npx wrangler email sending enable your-domain`).
2. `npx wrangler d1 create rentroll-control`, put the id in `[env.production]`; fill the REPLACE_ values; uncomment the `send_email` block.
3. Secrets: `ENCRYPTION_KEY`, `TURNSTILE_SECRET` (real Turnstile site, not the test key).
4. Build the client with `VITE_LIVE=1` and the real `VITE_TURNSTILE_SITE_KEY`.
5. Apply migrations to production, deploy with `--env production`, create the first admin with `scripts/create-admin.mjs --remote --db rentroll-control --env production`.
6. Sign in at /admin, set up the authenticator, enter the subscription payment details (Admin > Settings).
7. Do the KSh 1 payment test, then invite the first landlord by hand.

## Rolling back
- Worker code: `npx wrangler rollback --env production` (or pick a version in the dashboard under Deployments).
- Database changes are additive migrations; do not edit an applied migration, add a new one.

## Backups and restore
- D1 (control database) has Time Travel point-in-time restore: `npx wrangler d1 time-travel info rentroll-control --env production`, then `npx wrangler d1 time-travel restore rentroll-control --timestamp=<ISO time> --env production`.
- Each landlord's Durable Object SQLite database also has 30 days of point-in-time recovery (Cloudflare feature, per object).
- Extra copy you control: `npx wrangler d1 export rentroll-control --remote --env production --output backup-$(date +%F).sql` weekly, stored somewhere private. It contains personal data (names, emails, phone numbers): encrypt it and keep it access-controlled.
- Restore drills: restore staging from a time-travel point once before launch and write down how long it took.

## Monitoring
- Observability is on for staging and production (Cloudflare dashboard > Workers > rentroll-api > Observability). Logs record requests and errors; the code never logs passwords, codes, tokens or full phone numbers.
- Live tail: `npx wrangler tail --env production --format pretty`.
- Admin console > Applications shows messages that failed to send (count on the dashboard). Failed email rows carry only the Cloudflare error code.
- Set up an uptime check on `/api/health` (Cloudflare Health Checks or any uptime service) before launch.

## Everyday admin tasks
- Approve or reject an application, confirm or reject a reported subscription payment: Admin console.
- A landlord paid by phone: Admin > Payments (API `/admin/invoices/:id/manual-payment`).
- Suspend or reactivate an account: Admin > Accounts > account > status. Nothing is ever deleted; tenants and tenancy history are kept.
- A payment was recorded in error: the landlord reverses it from the unit panel (a linked negative entry; nothing is deleted).
- Support access to a landlord's data needs a time-limited grant from the landlord.

## Secrets and keys
- Rotate `ENCRYPTION_KEY` only with a re-encryption step (admin TOTP secrets and Daraja credentials are sealed with it). Do not change it casually.
- Lost admin authenticator: another super admin resets it; if none, use `scripts/create-admin.mjs` is refused while a super admin exists, so reset in D1 directly and write down why.

## Incident checklist
1. Is `/api/health` up? 2. `wrangler tail` for errors. 3. Recent deploy? Roll back. 4. Data problem? Time Travel restore (note the exact time first). 5. Write down what happened and what changed.
