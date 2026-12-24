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

## 2. Decision: how to reach the architecture you asked for

Your brief says: extend the existing backend if suitable, otherwise Supabase. Verdict: **the domain logic is worth keeping; the storage and auth layer is not suitable.** SQLite has no row level security, no concurrent writers across instances, and money is stored as floats. Isolation by hand-written `WHERE` clauses is the main structural risk.

**Recommended architecture (a hybrid, justified below):**

- **Supabase** for Postgres, Auth, RLS, Storage and `pg_cron`. Three projects: dev, staging, production.
- **Keep the Express/TypeScript API** and port it to Postgres, rather than rewriting about 2,500 lines of tested billing logic into Deno Edge Functions. It is deployed as a Node service (Fly.io, Railway or Render, your choice) with the same code for staging and production.
- The API connects with a **non-bypass database role** and sets the caller's identity in the transaction (`set_config('request.jwt.claims', …)`), so **RLS is the real guard** and the `WHERE` clauses are a second one. The Supabase service key lives only in the API and jobs, never in the browser.
- **Supabase Edge Functions** are used only where they fit: Daraja callbacks and webhooks (small, public, no shared state). If you prefer everything on Edge Functions, that is possible but costs roughly 2 extra weeks (port plus re-test).
- **Frontend**: the current Vite app, hosted on Cloudflare Pages (headers file for CSP and HSTS). The GitHub Pages demo stays as is, built with `--mode demo` and never given an API URL.

Alternative considered: Neon (Postgres plus auth plus functions). Rejected as the default because it is not what you specified and RLS tooling, Auth with phone OTP, and Storage are more mature on Supabase. Easy to revisit if you prefer it.

**Demo isolation:** the demo build keeps sql.js and sample data. It has no network path to the live API (no `VITE_API_URL`, CSP `connect-src` limited). A test fails the build if the demo bundle contains the live API URL.

## 3. Conventions
- Money: whole KES `bigint`/integer. Fractional rates (for example KSh 28.5 per kWh) are stored as a rate in milli-shillings and the **line total is rounded once per line** to a whole shilling (half up). Documented and unit-tested.
- Time: `timestamptz` in UTC; dates that mean "a calendar day" (due date, billing period) are `date` in Africa/Nairobi.
- Phones normalised to `2547XXXXXXXX` / `2541XXXXXXXX` at the API boundary (existing `normalisePhone` is reused, with a DB check constraint).
- Every table has `org_id`, RLS enabled, no policy means no access. Ledger tables are append-only (no UPDATE/DELETE grants).
- Existing local landlord data (`server/data/rentroll.db`) is **migrated, never dropped**. Tenant records and tenancy history are never deleted (your earlier instruction); "delete" becomes archive.

## 4. Database schema (summary)

Identity and tenancy
- `organisations` (id, name, slug unique, status, brand colour, logo path, property_type, language, modules jsonb, kra_pin, vat flag, trial_ends_at, approved_at/by, suspended_reason)
- `profiles` (user id, name, phone verified, email verified) linked to Supabase Auth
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

Status machine for `organisations.status`: `pending_verification → pending_approval → trial → active → past_due → read_only`, plus `rejected`, `suspended`, `closed`. Enforced by an RLS helper function `org_can_write(org_id)` and the same check in the API.

## 5. Phases, with what you will check

| Phase | Deliverable | You check |
|---|---|---|
| 1 | This plan, `SECURITY_REVIEW.md` | Approve or change section 7 questions |
| 2 | Supabase schema and RLS, Postgres port of the API, Auth, sessions, status enforcement, migration of local data, isolation test suite | Run tests; try to read B's data as A |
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
4. **Port risk.** Moving 47 passing tests' worth of behaviour from SQLite to Postgres can change edge cases (dates, rounding). Mitigation: run the existing suite against both backends during Phase 2.
5. **Demo drift.** The demo shares route code. Postgres-only code must not leak into the demo build. Mitigation: a data-access layer interface with two implementations (sql.js for demo, Postgres for live), or freeze the current demo code path as a separate package. Phase 2 spike decides; the plan assumes the interface.
6. **Offline sync conflicts** for meter readings need clear rules (last reading date wins, conflicts shown to the user).
7. **Legal.** Privacy policy, terms and DPA will be drafts. ODPC registration and KRA/eTIMS advice are yours. I will not claim compliance.
8. **Costs.** SMS, Supabase and hosting plans cost money. Nothing is purchased or enabled without asking.
9. **Scope.** The brief is very large. Phases 2 to 6 are the core of a safe launch; the landing and pricing page (phase 7) is the smallest risk and could ship earlier as static content if you want marketing sooner.

## 7. Questions I need answered before Phase 2
1. **Backend choice:** approve the hybrid (Supabase plus the existing Express API on a Node host)? Or all-in on Supabase Edge Functions (slower)?
2. **Node host** for the API: Fly.io, Railway or Render? (I suggest Fly.io.) And the frontend host: Cloudflare Pages?
3. **Existing data:** is there real data in `server/data/rentroll.db` on your machine to migrate, or is it all demo data?
4. **Pay per unit** is billed monthly in arrears on active units at the invoice date; correct?
5. **Prices and VAT:** do prices include VAT? (One admin setting, but I need the starting value.)
6. **Domain name** for staging and production, if you already have one.
7. **Admin identities:** who are the first super admin and any finance/support users? (Only emails; no passwords.)

Nothing is built, deployed or purchased until you approve this plan.
