# RentRoll live product: plan (for approval)

Status: **draft, waiting for approval. No product code has been changed.**

## 1. What exists today

| Area | Reality |
|---|---|
| Stack | npm workspaces. `client`: React 19, Vite, TypeScript, react-three-fiber, TanStack Query, plain CSS. `server`: Express 4, TypeScript (run with tsx), `better-sqlite3`, zod, bcryptjs, JWT, pdfkit, multer, nodemailer. About 7,100 lines. |
| Real server | Yes. A working API covers auth, buildings, units, tenants, leases, bills, payments, move-out, notifications, PDFs, photos, analytics and an admin console. Local run: `npm run dev`. |
| The public demo | The GitHub Pages demo is **the same Express routes running in the browser** on sql.js (WebAssembly SQLite), via shims in `client/src/demo/shims`. Data lives in the visitor's browser only. |
| Tests | 47 end-to-end tests (`test/mvp.test.ts`) against the real API and again against the in-browser backend. All pass today. |
| Works for real | Billing maths, meter readings, bills and PDFs, payments (cash, bank, manual M-Pesa code, duplicate code rejected), credits, move-out and deposits, multiple buildings per landlord, tenant groups, 3D/2D views, blueprint upload, analytics. |
| Simulated | SMS and email are **simulated** (logged as "simulated") unless Africa's Talking or SMTP env vars are set. STK push and callback exist but are untested against Safaricom and are unsafe (see `SECURITY_REVIEW.md` P1, P2). The Android APK and iOS project wrap the demo build and run on browser-only sample data. |
| Not present | Email/phone verification, approval, plans and subscriptions, staff roles, tenant portal, per-landlord Daraja credentials, reversal entries, offline sync, branded manifests, 2FA, backups, CI gates. |
| Data storage | SQLite file `server/data/rentroll.db`; photos on disk in `server/uploads`. Both git-ignored. |
| Secrets / personal data | None committed, none in history. Sample data is made up. Local-only secrets: `.env` (admin email and password), `.keys/` (Android keystore). One serious runtime issue: an empty server database seeds a public demo login (A1). Details in `SECURITY_REVIEW.md`. |

## 2. Decision: Cloudflare (replaces the Supabase proposal)

You chose Cloudflare. That changes the isolation design, so it is recorded here.

**What Cloudflare gives us:** Workers (API, cron triggers), D1 (SQLite database), Durable Objects with SQLite storage, R2 (files, private, signed links), Pages (frontend, with a `_headers` file for CSP/HSTS), Queues (message and callback retries), Turnstile (bot protection).

**Two things D1 does not have, and how this plan handles them**

1. **No row-level security.** Postgres RLS was the plan's main guard against one landlord seeing another's data. Instead each landlord organisation gets **its own database**: a Durable Object with SQLite storage, addressed only by the organisation id taken from the verified session. A request physically cannot query another organisation's data, which is stronger than a policy. The tests still try to prove it.
2. **No interactive transactions in D1** (only batches). The billing and payment code reads, decides and writes in one step, and needs real transactions. Durable Object SQLite has synchronous `transactionSync`, so the existing billing code runs almost unchanged.

**Resulting layout**

| Store | Holds |
|---|---|
| **D1 `control`** (one per environment) | Accounts and logins, sessions, organisations and their status, memberships, plans, prices, coupons, subscriptions, subscription invoices and payments (flow A), SMS credit, announcements, support tickets, feature flags, settings, jobs, **audit log**, admin users, the phone-to-organisation index for tenant sign-in, usage counters for the admin dashboard |
| **Durable Object `OrgDO`** (one SQLite database per organisation) | Properties, units, tenants, leases, bills, ledger, payments (flow B), readings, expenses, maintenance, messages, photos metadata, the organisation's encrypted Daraja credentials |
| **R2** | Logos, unit photos, exports. Private; short-lived signed URLs |
| **Workers** | `api` (Hono router, auth, admin, tenant portal), `OrgDO` class, cron handlers, Daraja callback endpoints |

The admin console reads only D1 (counters the organisation DOs push after each change), so it never needs to open every organisation. Support staff can read an organisation's data only through a time-limited grant, checked in the Worker.

**Code reuse:** the existing billing logic is synchronous `better-sqlite3` code. A thin adapter exposes the same `prepare().get/all/run` and `transaction` calls over the Durable Object SQL API, so `domain.ts` and the route logic port with small changes. The same adapter runs on `better-sqlite3` for fast local tests. The Pages demo keeps its own sql.js build and never talks to the API.

**Auth (self-built, because Cloudflare has no auth product):** passwords hashed with scrypt/PBKDF2 via WebCrypto, breached-password check (HIBP k-anonymity), server-side sessions in D1 (revocable, device list), TOTP two-step (mandatory for admins), email and SMS one-time codes through the provider interface, Turnstile on sign-up and login.

**Costs and what I will not do alone:** Durable Objects and D1 need the Workers Paid plan for production (about USD 5 per month at the time of writing; check current pricing). I will build and test everything locally with `wrangler`. I will not create Cloudflare resources, log in, deploy or spend money without your explicit go-ahead.

**Demo isolation:** the demo build keeps sql.js and sample data. It has no API URL and its CSP forbids connecting to the live API. A test fails the build if the demo bundle contains the live API host.

## 3. Conventions
- Money: whole KES `bigint`/integer. Fractional rates (for example KSh 28.5 per kWh) are stored as a rate in milli-shillings and the **line total is rounded once per line** to a whole shilling (half up). Documented and unit-tested.
- Time: `timestamptz` in UTC; dates that mean "a calendar day" (due date, billing period) are `date` in Africa/Nairobi.
- Phones normalised to `2547XXXXXXXX` / `2541XXXXXXXX` at the API boundary (existing `normalisePhone` is reused, with a DB check constraint).
- Control tables carry `org_id` and are only reached through scoped query helpers. Organisation data lives in that organisation's own database. Ledger tables are append-only (reversal entries only; the current `DELETE /payments/:id` is removed).
- Existing local landlord data (`server/data/rentroll.db`) is **migrated, never dropped**. Tenant records and tenancy history are never deleted (your earlier instruction); "delete" becomes archive.

## 4. Database schema (summary)

Identity and tenancy
- `organisations` (id, name, slug unique, status, brand colour, logo path, property_type, language, modules jsonb, kra_pin, vat flag, trial_ends_at, approved_at/by, suspended_reason)
- `profiles` (user id, name, phone verified, email verified) (login identity lives in D1 `users`)
- `memberships` (org_id, user_id, role: owner | manager | caretaker | accountant)
- `admin_users` (user id, role: super_admin | finance | support, totp required) and `support_grants` (org_id, admin_id, expires_at, granted_by)
- `tenant_users` (phone login to a tenant record, read-only portal)

Property data (all with `org_id`)
- `properties`, `units` (status active/archived, wing, floor, type, price), `tenants` (national_id encrypted, nullable, off by default), `leases` (history kept), `deposits`, `meter_readings`, `rates`
- `invoices`, `invoice_lines`, `ledger_entries` (append-only: charge, payment, credit, reversal, late fee), `payments` (unique `(org_id, mpesa_receipt)`), `payment_allocations`
- `expenses`, `maintenance_requests`, `photos`, `tenant_groups`

Money-in flows (kept separate)
- A: `plans`, `plan_prices` (versioned, price changes apply to new periods), `subscriptions`, `subscription_invoices`, `subscription_payments`, `coupons`, `sms_bundles`, `sms_credit_ledger`
- B: `org_mpesa_config` (shortcode, encrypted Daraja keys, never returned to the browser), `tenant_payment_requests`, `tenant_payments`
- Shared: `mpesa_callbacks_raw` (every callback stored first), `unmatched_payments` (review queue)

Messaging and ops
- `message_templates` (en/sw), `messages` (masked recipient, status, cost), `announcements`, `announcement_deliveries`, `consents` (marketing opt in/out)
- `jobs`, `job_runs`, `feature_flags`, `settings` (VAT, reminder timings, auto-approve), `support_tickets`, `audit_log` (append-only, trigger blocks update/delete), `data_requests`

Status machine for `organisations.status`: `pending_verification → pending_approval → trial → active → past_due → read_only`, plus `rejected`, `suspended`, `closed`. Enforced in one Worker middleware (`orgCanWrite`) that every mutating route passes through, and re-checked inside `OrgDO` before any write, so a bug in one route cannot bypass it.

## 5. Phases, with what you will check

| Phase | Deliverable | You check |
|---|---|---|
| 1 | This plan, `SECURITY_REVIEW.md` | Approve or change section 7 questions |
| 2 | Worker API (Hono), D1 control schema, `OrgDO` with the SQLite adapter, self-built auth and sessions, status enforcement, migration of local data, isolation test suite | Run tests; try to read B's data as A |
| 3 | Onboarding wizard, branding, bulk units, CSV import, ledger and reversals, roles, exports, privacy basics | Sign up on a phone and set up a building |
| 4 | `/admin`: approvals, accounts, suspend/reactivate, audit log, admin 2FA, bootstrap command | Approve and suspend from your phone |
| 5 | Plans, trial on approval, subscription billing, Daraja sandbox (STK, callbacks, status query, reconciliation job), renewals and reminders | Sandbox payment end to end |
| 6 | Tenant portal, tenant payments (flow B), messaging, announcements, templates (en/sw) | Tenant pays in sandbox |
| 7 | Landing "Get your app" and pricing, branded manifests, install flows, offline meter readings, `MOBILE_RELEASE.md` | Install on Android and iPhone |
| 8 | Security review closed out, Lighthouse, full E2E at mobile size, CI, monitoring, staging deploy | Review findings and staging |
| 9 | Walkthrough of staging and `GO_LIVE.md`; production only when you say so | Go/no-go |

Each phase is one branch, tests run before commit, no merge to `main` without your say.

## 6. Risks
1. **Daraja approvals.** Production STK push needs a Safaricom paybill/till and Go-Live approval, which takes time and is outside my control. Everything is built against the sandbox and flagged "not live" in `GO_LIVE.md`. Ratiba stays behind a flag.
2. **Per-landlord Daraja credentials** require each landlord to own a paybill/till and Daraja app. Many small landlords will not. Their path is manual recording or statement upload matching, so that must work well, not be an afterthought.
3. **App store rules.** Selling subscriptions inside a store app may require Google Play Billing or Apple in-app purchase. The PWA is unaffected. I will re-check the current rules before any store build, and badges stay hidden until published.
4. **Port risk (Cloudflare).** The existing logic is already SQLite, so semantic drift is small. Main risk is async and Worker limits (CPU time, DO single-threading). Mitigation: run the existing suite against `better-sqlite3`, the Durable Object adapter and the demo backend.
5. **Demo drift.** The demo shares route code. Worker-only code must not leak into the demo build. Mitigation: shared domain code depends only on the small `prepare/get/all/run/transaction` interface, with three implementations (Durable Object, better-sqlite3 for tests, sql.js for the demo).
6. **Offline sync conflicts** for meter readings need clear rules (last reading date wins, conflicts shown to the user).
7. **Legal.** Privacy policy, terms and DPA will be drafts. ODPC registration and KRA/eTIMS advice are yours. I will not claim compliance.
8. **Costs.** SMS and the Cloudflare Workers Paid plan cost money. Nothing is purchased or enabled without asking.
9. **Scope.** The brief is very large. Phases 2 to 6 are the core of a safe launch; the landing and pricing page (phase 7) is the smallest risk and could ship earlier as static content if you want marketing sooner.

## 7. Open items (defaults chosen, change any time)
- Frontend on Cloudflare Pages; API on Workers. Pay-per-unit billed monthly in arrears on active units on the invoice date. Prices include VAT (admin setting).
- Needed from you later, not now: Cloudflare login (`wrangler login`), domain, first admin emails, Safaricom credentials, SMS sender ID.

Nothing is deployed or purchased until you say so.

## 8. Revision 2 (brief updated): what changed and how it maps

| Change in the brief | Effect |
|---|---|
| Sign-up becomes an **in-app application** (account, property details with units by kind, needs, review) with reference `RR-YYYY-NNNN` | New `applications` table and endpoints; saved per step; editable while waiting; admin and applicant emails |
| Email is verified by code; the **phone is confirmed by the admin** during review | Phone OTP removed from sign-up; admin "confirm phone" action |
| New status `awaiting_payment` | Added to the status check and the server gate (setup allowed, messaging and collections locked) |
| Approval has three modes: request payment, 14-day Growth trial, activate Free | One approve endpoint with a `mode`; Free refused above 3 units |
| Subscription payments are **manual at launch** (flow A) | Invoices, "I have paid" submissions, admin confirm or reject, receipts, account credit. Daraja or Paystack stay a documented stub behind a provider interface and a flag |
| Payment details come from admin settings; only a super admin may change them, after re-entering two-step login | `payment_details` setting, TOTP re-check, audit log, alert email |
| Admin screens: Applications, Payments to confirm, Payment details | Built after the API |
| Flow B (tenants paying landlords through Daraja) stays in Phase 6 | unchanged |
| Backend is Cloudflare, not Supabase | already decided in section 2 |

Prices are always calculated on the server from the `plans` table. Money is whole KES. A submitted M-Pesa code never activates an account; only an admin confirmation does, and each code can be confirmed once.
