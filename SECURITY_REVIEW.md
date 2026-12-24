# RentRoll security review (Phase 1 baseline)

Audit of the current repo (commit 36eef3c). Status values: **open**, **planned (phase N)**. Nothing is fixed yet; this is the baseline that Phase 8 closes out.

## Secrets and personal data
| # | Finding | Severity | Fix | Status |
|---|---|---|---|---|
| S1 | No secrets in git or git history. `.env`, `.keys/` (Android keystore), `release/RentRoll.apk`, `server/data/*.db` exist locally but are git-ignored and were never committed. | Info | Keep ignored; add gitleaks in CI | planned (8) |
| S2 | `.keys/rentroll-release.jks` has no backup in the repo (by design). Losing it blocks Android updates. | Medium | You back it up offline; see `MOBILE_RELEASE.md` | planned (7) |
| S3 | All sample people, phones, IDs and emails in `seed.ts` are made up (`0700 000 xxx`, `example.com`). No real personal data found. | Info | none | n/a |

## Authentication and accounts
| # | Finding | Severity | Fix | Status |
|---|---|---|---|---|
| A1 | If the DB is empty, the server seeds `demo@rentroll.test` / `demo1234` (published in README). On a real server this is a known-password account. | **High** | Never seed outside demo mode; demo lives only in the browser build | **fixed in the Worker** (no seeding; demo data exists only in the browser build). The legacy Express server still seeds. Do not deploy it. |
| A2 | Admins are landlord rows whose email is in `ADMIN_EMAIL`. `ADMIN_PASSWORD` is re-synced from env on every start. No 2FA. Admin and tenant users share one table. | **High** | Separate `admin_users` with roles, mandatory TOTP, one-time bootstrap command | **fixed** (separate `admin_users`, mandatory TOTP, one-time bootstrap command). Tests in `worker/test/admin.test.ts` |
| A3 | Sign-up has no email/phone verification, no approval state, no bot protection, no breached-password check. 8-char minimum only. | High | Verification, status machine, Turnstile/hCaptcha, HIBP k-anonymity | partly fixed: verification, approval states, breached-password check done. Turnstile is wired but needs your site key (GO_LIVE.md) |
| A4 | JWT lasts 14 days, is stored in `localStorage`, cannot be revoked, no device list. | Medium | Short-lived access token + rotating refresh token, httpOnly cookie, session table | **fixed**: random opaque tokens, hashed server-side, revocable, 14-day expiry, other devices signed out on password change. Token is sent as a Bearer header (works for the installed app); httpOnly cookies are not used |
| A5 | Login throttle is in process memory (lost on restart, not shared across instances). `/register` counts every sign-up as a failure, so one shared NAT/office IP is blocked after 8. | Medium | Postgres/Redis-backed limiter, per IP and per account | **fixed**: limiter in D1, per IP and per account |
| A6 | Login and `/me` do not check account status (there is none). | High | Status enforced in API and by RLS policies | **fixed**: status enforced in one Worker gate |

## Tenant isolation
| # | Finding | Severity | Fix | Status |
|---|---|---|---|---|
| T1 | Isolation relies only on hand-written `WHERE building_id = ?` in every query. Good coverage and 47 passing tests including a second landlord, but no database-level enforcement. One missed clause leaks data. | **High** (structural) | Postgres RLS on every table, API connects as a non-bypass role with org id set per request, A/B isolation test suite over every endpoint | **fixed by design**: one Durable Object database per organisation, id taken only from the session. Tests prove isolation, including interleaved requests |
| T2 | Tenants belong to a `landlord`, units to a `building`. No organisation, staff roles or per-user permissions. | High | `organisations`, `memberships`, role checks | **fixed**: organisations, memberships and roles (owner, manager, accountant, caretaker; caretaker/accountant limits will be extended in Phase 3) |
| T3 | Photos are served from `/uploads` with random UUID names and no auth. Unguessable, but links never expire and survive tenant move-out. | Medium | Private bucket, short-lived signed URLs | planned (2) |

## Payments
| # | Finding | Severity | Fix | Status |
|---|---|---|---|---|
| P1 | `/api/mpesa/callback/:secret?` only checks the secret `if (expected)`. With `DARAJA_CALLBACK_SECRET` unset the callback is open to anyone. | **High** | Mandatory random per-request callback token, stored hashed | open (Phase 5) |
| P2 | The callback credits the `Amount` it is told. It does not verify shortcode, amount against the request, or confirm via the Transaction Status query. | **High** | Match pending request, compare amount and shortcode, confirm by status query before crediting | planned (5) |
| P3 | Single global Daraja account in env. No per-landlord credentials, so flow B (tenant pays landlord directly) and flow A (landlord pays Oduma) cannot coexist. | High (design) | Two separate integrations; per-org credentials encrypted with an app key | planned (5, 6) |
| P4 | Money is stored as `REAL` (floating point) and rounded with `round2`. Rates such as water 150 per unit make cents possible. | Medium | Whole KES integers (see PLAN.md for how fractional rates are rounded) | planned (2) |
| P5 | Payments can be deleted, and there is no reversal mechanism for correcting a wrong one Correction after reading `billing.ts`: `DELETE /payments/:id` exists, so a payment can be deleted outright. This must become a reversal entry (Phase 3).. | Low | Append-only ledger with reversals | planned (3) |
| P6 | No job to resolve payments stuck `pending`. | Medium | Scheduled reconcile job | planned (5) |

## Input, output, transport
| # | Finding | Severity | Fix | Status |
|---|---|---|---|---|
| I1 | No CSP, HSTS, frame protection or Referrer-Policy. Only `nosniff` and `x-powered-by` off. | Medium | Headers at the host and API | planned (8) |
| I2 | CORS is `origin: true` (reflects any origin) unless `CORS_ORIGIN` is set. | Medium | Explicit allow-list | planned (2) |
| I3 | CSV export quotes fields but does not neutralise leading `= + - @` (formula injection). Same for tenant history export. | Medium | Prefix with `'` for risky leading characters | planned (3) |
| I4 | Uploads are checked by MIME type via multer (client-supplied) and a size cap. No content sniffing. SVG is not accepted (good). | Medium | Magic-byte check, re-encode images, private storage | planned (2) |
| I5 | Server-side input validation uses zod everywhere and queries are parameterised. Dynamic SQL exists only in `analytics.ts` via `inList` over constant arrays (safe today). | Low | Keep; lint rule against string-built SQL | planned (8) |
| I6 | `/api/track` is public and unauthenticated (rate-limited in memory, 50 events per request). | Low | Keep; move limiter to shared store | planned (2) |
| I7 | Request body limit 6 MB JSON. | Low | Lower per-route | planned (8) |
| I8 | No SSRF surface found: the server only calls fixed Daraja and Africa's Talking hosts. | Info | Keep it that way | n/a |

## Privacy (Kenya Data Protection Act)
| # | Finding | Severity | Fix | Status |
|---|---|---|---|---|
| D1 | National ID numbers are stored in plaintext, collected by default and included in exports. | High | Off by default, per-org switch, field-level encryption, masked display | planned (3) |
| D2 | No privacy policy, terms, data export or deletion flow, retention rules or consent records. | High | Draft documents (marked for lawyer review), export and deletion endpoints | planned (3, 8) |
| D3 | `messages` stores full phone numbers and message bodies. | Medium | Mask in logs, retention window | planned (6) |
| D4 | Analytics are privacy-light (random visitor id, honours Do Not Track). Fine. | Info | none | n/a |

## Supply chain and operations
| # | Finding | Severity | Fix | Status |
|---|---|---|---|---|
| O1 | `npm audit --omit=dev`: 0 vulnerabilities today. Lockfile present. No CI audit step. | Low | Add audit and secret scan to CI | planned (8) |
| O2 | CI only deploys the demo to GitHub Pages. No lint, no typecheck gate, no test gate on pull requests (tests run only on `main` push). | Medium | PR workflow | planned (8) |
| O3 | No backups, monitoring, health endpoint or error tracking for the real server. | Medium | Managed backups, tested restore, health check, Sentry-style alerts | planned (8) |
| O4 | `nodemailer` is pinned at `^10.6.4` while `@types/nodemailer` is `^8`. Version mismatch between library and types; check on upgrade. | Low | Verify | planned (2) |
