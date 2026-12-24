# RentRoll — by Oduma Corp

**Live demo:** https://odumacorp.github.io/rentroll/ (runs in your browser with made-up data; sign in with `demo@rentroll.test` / `demo1234`).

RentRoll — landlord building manager

A visual rent manager for a multi-unit building. The home screen is an interactive **3D model** (or flat floor plan) of the building where every unit is colour-coded; next to it is the **arrears list**.

| Colour | Meaning |
|---|---|
| Green | occupied, fully paid |
| Yellow | occupied, bill issued, not yet due |
| Red | occupied, overdue balance |
| Grey | vacant |

## Run it

```bash
npm install
npm run dev          # API on :4000, web app on http://localhost:5173
```

The first start creates a SQLite database in `server/data/` and loads **demo data** (16 units, 4 floors, a mix of paid / billed / overdue / vacant units, sample photos).

Sign in with **`demo@rentroll.test` / `demo1234`** (change it under Settings → Change password).

Production-style run (one process, serves the built app): `npm start` → http://localhost:4000.
Reset the demo data any time with `npm run seed` (this wipes the database).

## What's in it

- **Building view** — 3D (react-three-fiber: orbit / zoom / click) with a 2D floor-plan toggle. 3D is skipped automatically on devices without WebGL, and defaults to floor plans on phones.
- **Plot designer** (Building → *Design plot*) — pick a 3D style for the same units: *Classic blocks* (the original), *Courtyard · 4 sides* (brick-and-white wings, balconies, shop fronts, open parking, lift tower and roof frame, compound wall with gate, garden), U-shape, L-shape, twin blocks, single block. Choose which sides of the plot have buildings, the gate side, palette and finishes. The model auto-rotates and has Front/Right/Back/Left/Top buttons.
- **Blueprint upload** — upload a floor-plan image (dark walls on light paper; PNG/JPG). The browser traces the walls, extrudes them in 3D, detects enclosed rooms and maps them to units (tap a room to reassign it or mark it a common area). The plan repeats on every floor. Not supported: PDF/CAD files.
- **Add apartments & shops** — in the designer: add one or many to any floor (or a new floor), optionally pinned to a wing. Empty units can be deleted from their Edit screen.
- **Walls** — the 3D view has a *Walls: shown / low / hidden* button and a floor selector to look inside. In the blueprint style you can draw walls and rooms by hand, erase traced walls, undo, or start from an empty plan (*Draw it myself*).
- **Units & prices** (Settings) — rename units, pick their type, set a standard monthly price per type and override it for particular units. The price is offered when assigning a tenant; existing leases keep their agreed rent.
- **Multiple properties** — add as many as you like (each with its own location, address, currency, rates, due day, payment instructions, M-Pesa details, layout and 3D style). Switch from the selector in the top bar; the **Properties** tab shows every property side by side (units, occupancy, outstanding, arrears). The demo has two: Nairobi and Mombasa.
- **Notifications** — send a bill notice, an overdue reminder or a custom message (with `{first}`, `{unit}`, `{balance}`, `{due}`… placeholders) to selected bills, to everyone overdue in one tap (*Send reminders* on the arrears list), or to selected tenants. Always previewed first; per-recipient results; full *Sent messages* log. Reminders for several overdue bills go out as one message per tenant.
- **Tenant management** — search, filter (group, status, lease ending), sort any column, group the list (by group, status, unit type, property), shift-click multi-select, bulk move to a group, bulk edit lease end / rent (set or ±%), bulk message, CSV export, and custom colour-coded **tenant groups**.
- **Unit panel** — status, cover photo + gallery uploads (interiors, meters), tenant, lease, deposit, balance, bill & payment history; quick actions: issue bill, record payment, move out / mark vacant, assign tenant.
- **Billing** — rent + water + electricity + custom lines. Water/electricity from meter readings × rate (previous reading is prefilled from the last bill), a flat amount, or a prepaid-token top-up. *Generate bills for all occupied units* shows an editable preview first. PDF per bill, SMS/email send.
- **Payments** — cash, bank, and M-Pesa (transaction code required, duplicates rejected). Payments go to a chosen bill or the oldest bills first; overpayments are kept as credit and absorbed by the next bill.
- **Move-out** — ends the lease, records deposit deductions/refund, optionally applies deductions to unpaid bills, and marks the unit vacant.
- **Dashboard** — occupancy, expected rent, collected, outstanding, units in arrears, overdue list (sorted by amount, with days overdue), 6-month billed vs collected.
- **Settings** — landlord details and payment instructions (printed on bills), due day, utility rates, M-Pesa shortcode, **building layout** (floors, units per floor, unit labels), password.

## Optional integrations (all off by default)

See `.env.example`. The server reads plain environment variables.

| Feature | Variables |
|---|---|
| M-Pesa STK push + automatic reconciliation (Daraja) | `DARAJA_ENV`, `DARAJA_CONSUMER_KEY`, `DARAJA_CONSUMER_SECRET`, `DARAJA_SHORTCODE`, `DARAJA_PASSKEY`, `PUBLIC_URL`, `DARAJA_CALLBACK_SECRET` |
| SMS (Africa's Talking) | `AT_USERNAME`, `AT_API_KEY`, `AT_SENDER` |
| Email (SMTP) | `SMTP_HOST`, `SMTP_PORT`, `SMTP_USER`, `SMTP_PASS`, `SMTP_FROM` |

Without credentials, "Send SMS/Email" is **simulated** (logged in the `messages` table, labelled "demo" in the UI) and manual M-Pesa codes still work. Daraja needs a public HTTPS `PUBLIC_URL` so Safaricom can call `POST /api/mpesa/callback/<secret>`.

Also: `JWT_SECRET` (otherwise generated once into `server/data/.jwt-secret`), `PORT`, `DATA_DIR`, `UPLOAD_DIR`.

## Stack & design notes

- **Client:** React 19, Vite, TypeScript, react-three-fiber + drei, TanStack Query. Plain CSS, mobile-first (bottom tab bar and bottom-sheet unit panel on phones).
- **Server:** Express + TypeScript, `better-sqlite3`, JWT login (bcrypt, login throttling), zod validation, pdfkit for bills, multer for photos.
- **Database:** SQLite for a zero-setup demo. The schema (`server/src/db.ts`) is plain SQL and every record hangs off `landlords → buildings → units`, so more buildings / landlords are just more rows — every API query is already scoped by the signed-in landlord's building (`X-Building-Id` is checked for ownership). Moving to Postgres means swapping the driver in `db.ts`; the queries are standard SQL apart from `datetime('now')` defaults and `INSERT … lastInsertRowid`.
- **Status is derived, never stored:** a unit's colour and every balance are computed from bills and payments, so recording a payment updates the colour everywhere immediately.
- **Photos** are stored on disk in `server/uploads` under random filenames (served without auth so `<img>` works). For production put them in S3-style storage.

## Layout

```
server/src  db.ts (schema) · domain.ts (billing + status logic) · routes/* · pdf.ts · mpesa.ts · notify.ts · seed.ts
client/src  App.tsx · components/{Building3D,FloorPlan2D,Home,UnitPanel,BillForms,UnitForms,Pages}.tsx
```

`npm run typecheck` checks both packages.

## Tests and the online demo

- `npx tsx --test test/mvp.test.ts` runs 47 end-to-end checks against the real API (sign-in, landlord isolation, billing maths, payments, move-out, groups, notifications, properties, plot designer, photos).
- `node test/build-demo-harness.mjs && TEST_TARGET=demo npx tsx --test test/mvp.test.ts` runs the same checks against the in-browser demo backend.
- `npm run build:demo -w client` builds the GitHub Pages demo: the same Express routes and SQL run in the page on sql.js (SQLite as WebAssembly). Pushing to `main` redeploys it via `.github/workflows/pages.yml`.

© Oduma Corp

## Analytics, campaign links and the admin dashboard

RentRoll ships with a privacy-friendly tracker and an **Admin** tab (shown only to admins).

- **Tracked:** screen views, button/link labels, key actions (sign-up, demo start, bills generated, payments recorded, messages sent…), JavaScript and server errors, load time, device, browser and traffic source. A random visitor id is stored in the browser. Typed values, names and emails are never sent. Browsers with Do Not Track are skipped.
- **Dashboard:** visitors, page views, clicks, sign-ups and errors with change vs the previous period, daily traffic chart, visitor journey funnel, top screens and clicks, sources, devices, browsers, platform usage, grouped bug list with stack traces, and a live activity feed.
- **Campaign links:** Admin → Campaign links creates one link per post, ad or flyer (`/?c=CODE&utm_source=…`). Visits, demo starts and sign-ups are credited to the link.
- **Who is an admin:** set `ADMIN_EMAIL` (comma-separated) on the server, then register or sign in with that email. Data older than 180 days is pruned automatically.
- **Online preview:** the GitHub Pages demo has no shared database, so its analytics are only stored in the visitor's own browser. To try the dashboard there, use the footer link "Owner dashboard": it opens sign-up with the email `admin@rentroll.test`; choose any password and you get the Admin tab for your own browser-only copy. No admin password is stored in the code. To collect real traffic from the live site, deploy the server and build the site with `VITE_TRACK_URL=https://your-server/api/track`.

### Admin sign-in (`/admin`)

The admin console has its own page and session, separate from landlords: open `/admin` and sign in. On a real or local server the account is created at startup from `ADMIN_EMAIL` and `ADMIN_PASSWORD` (put them in a git-ignored `.env`, see `.env.example`; the server loads it automatically). That email cannot be claimed through public sign-up. In the online preview, `/rentroll/admin` offers a one-time "Create the admin account" step for your own browser-only copy.

## Mobile apps (Android + iOS)

The web app is wrapped with [Capacitor](https://capacitorjs.com) (`client/android`, `client/ios`), so phones run the same code. The app bundles the in-browser demo backend, so it works offline with made-up data until you point it at a hosted server (build with `VITE_API_URL=https://your-server`).

- **Android APK:** `cd client && npm run app:sync`, then `cd android && JAVA_HOME=<JDK 21> ./gradlew assembleRelease`. Output: `app/build/outputs/apk/release/app-release.apk`. It is signed with the key in `.keys/` (git-ignored). **Back up `.keys/` somewhere safe**: Android only accepts updates signed with the same key, and Google Play needs it (or Play App Signing) for uploads. Download link on the site: GitHub release asset `RentRoll.apk`.
- **iOS:** the Xcode project is in `client/ios` (Swift Package Manager, no CocoaPods). It needs a Mac with current Xcode and an Apple Developer account ($99/year) to run on devices, TestFlight or the App Store: `cd client && npm run app:sync && npx cap open ios`. Until then, iPhone users install the web app from Safari (Share → Add to Home Screen).
- **Web install (PWA):** the site ships a manifest and service worker, so Chrome/Edge/Safari can install it too.

### Viewing on iPhone with Expo Go

`mobile/` is an Expo app that opens the live RentRoll site in a full-screen native web view. On a Mac: `cd mobile && npx expo start`, then scan the QR code with the iPhone camera (Expo Go installed, same Wi-Fi). To point it at your own server, start with `EXPO_PUBLIC_APP_URL=https://your-server npx expo start`.

## Live version (Cloudflare) — work in progress

The live product runs on Cloudflare (Workers, D1, one Durable Object database per landlord organisation). See `PLAN.md`, `SECURITY_REVIEW.md` and `GO_LIVE.md`. Nothing is deployed yet.

```bash
npm run dev:live      # local Worker (Node, SQLite files in worker/.dev-data) on :4001 + the web app on :5173 in live mode
npm run test:worker   # 43 tests: sign-up, verification, approvals, status gate, isolation, admin sign-in, audit log
```

`dev:live` creates a local admin (`dev@oduma.test` / `dev-admin-passphrase`, override with `DEV_ADMIN_EMAIL` and `DEV_ADMIN_PASSWORD`). Sign in at http://localhost:5173/admin; the first sign-in shows a key to add to an authenticator app. While running locally, verification codes are shown on screen because no SMS or email is sent yet. The demo site and `npm run dev` (old Express server) are unchanged.
