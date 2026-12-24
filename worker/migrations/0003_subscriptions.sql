-- Plans live in the database so prices, limits and features are editable in the admin console. Amounts are whole KES.
CREATE TABLE plans (
  id TEXT PRIMARY KEY,
  name TEXT NOT NULL,
  kind TEXT NOT NULL CHECK (kind IN ('free','per_unit','fixed','custom')),
  monthly_price INTEGER,           -- fixed plans
  yearly_price INTEGER,
  per_unit_price INTEGER,          -- per_unit plan
  min_monthly INTEGER,
  unit_limit INTEGER,              -- NULL = no cap
  sms_included INTEGER NOT NULL DEFAULT 0,
  sort INTEGER NOT NULL DEFAULT 0,
  active INTEGER NOT NULL DEFAULT 1
);
INSERT INTO plans (id, name, kind, monthly_price, yearly_price, per_unit_price, min_monthly, unit_limit, sms_included, sort) VALUES
  ('free', 'Free', 'free', 0, 0, NULL, NULL, 3, 0, 1),
  ('per_unit', 'Pay per unit', 'per_unit', NULL, NULL, 50, 500, NULL, 0, 2),
  ('starter', 'Starter', 'fixed', 1200, 12000, NULL, NULL, 30, 150, 3),
  ('growth', 'Growth', 'fixed', 2900, 29000, NULL, NULL, 100, 500, 4),
  ('business', 'Business', 'fixed', 6900, 69000, NULL, NULL, 300, 1500, 5),
  ('enterprise', 'Enterprise', 'custom', NULL, NULL, NULL, NULL, NULL, 0, 6);

ALTER TABLE orgs ADD COLUMN plan_id TEXT REFERENCES plans(id);
ALTER TABLE orgs ADD COLUMN billing_period TEXT;          -- monthly | yearly
ALTER TABLE orgs ADD COLUMN period_end TEXT;
ALTER TABLE orgs ADD COLUMN credit_balance INTEGER NOT NULL DEFAULT 0;
ALTER TABLE orgs ADD COLUMN next_plan_id TEXT;            -- a downgrade that starts at the end of the paid period
ALTER TABLE orgs ADD COLUMN next_period TEXT;

CREATE TABLE counters (name TEXT PRIMARY KEY, value INTEGER NOT NULL);

CREATE TABLE applications (
  id TEXT PRIMARY KEY,
  ref TEXT UNIQUE,                                       -- RR-2026-0001, assigned on submit
  org_id TEXT NOT NULL UNIQUE REFERENCES orgs(id),
  user_id TEXT NOT NULL REFERENCES users(id),
  status TEXT NOT NULL DEFAULT 'draft' CHECK (status IN ('draft','submitted','info_requested','approved','rejected')),
  details TEXT NOT NULL DEFAULT '{}',                    -- business, county, town, role, properties with units by kind
  needs TEXT NOT NULL DEFAULT '{}',                      -- preferred plan, period, modules, how rent is collected, note
  total_units INTEGER NOT NULL DEFAULT 0,
  info_requested TEXT,
  applicant_reply TEXT,
  submitted_at TEXT,
  updated_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now')),
  created_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now'))
);

CREATE TABLE invoices (
  id TEXT PRIMARY KEY,
  number TEXT NOT NULL UNIQUE,                           -- INV-2026-0001, also the M-Pesa reference
  org_id TEXT NOT NULL REFERENCES orgs(id),
  plan_id TEXT NOT NULL REFERENCES plans(id),
  period TEXT NOT NULL,                                  -- monthly | yearly
  units INTEGER NOT NULL,
  list_amount INTEGER NOT NULL,                          -- what the server calculated
  credit_applied INTEGER NOT NULL DEFAULT 0,
  amount_due INTEGER NOT NULL,                           -- list_amount - credit_applied (or the admin's agreed override)
  override_reason TEXT,
  paid_amount INTEGER NOT NULL DEFAULT 0,
  status TEXT NOT NULL DEFAULT 'unpaid' CHECK (status IN ('unpaid','part_paid','paid','void')),
  period_start TEXT, period_end TEXT,
  due_date TEXT NOT NULL,
  kind TEXT NOT NULL DEFAULT 'signup' CHECK (kind IN ('signup','renewal','upgrade')),
  created_by TEXT,
  created_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now'))
);
CREATE INDEX invoices_org ON invoices(org_id);

-- "I have paid" submissions. A submission is NOT a payment until an admin confirms it.
CREATE TABLE invoice_payments (
  id TEXT PRIMARY KEY,
  invoice_id TEXT NOT NULL REFERENCES invoices(id),
  org_id TEXT NOT NULL REFERENCES orgs(id),
  mpesa_code TEXT NOT NULL,
  amount_claimed INTEGER NOT NULL,
  payer_phone TEXT NOT NULL,
  paid_on TEXT NOT NULL,
  status TEXT NOT NULL DEFAULT 'submitted' CHECK (status IN ('submitted','confirmed','rejected')),
  amount_confirmed INTEGER,
  reviewed_by TEXT, reviewed_at TEXT, reject_reason TEXT, note TEXT,
  submitted_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now'))
);
-- each code can be used once: only a rejected submission frees its code
CREATE UNIQUE INDEX invoice_payments_code ON invoice_payments(mpesa_code) WHERE status != 'rejected';

CREATE TABLE receipts (
  id TEXT PRIMARY KEY,
  number TEXT NOT NULL UNIQUE,
  org_id TEXT NOT NULL REFERENCES orgs(id),
  invoice_id TEXT NOT NULL REFERENCES invoices(id),
  payment_id TEXT NOT NULL REFERENCES invoice_payments(id),
  amount INTEGER NOT NULL,
  issued_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now'))
);
-- one receipt per payment: this makes a double confirmation fail as a whole
CREATE UNIQUE INDEX receipts_payment ON receipts(payment_id);

-- every credit or debit of the account credit, so the balance can always be explained
CREATE TABLE credit_ledger (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  org_id TEXT NOT NULL REFERENCES orgs(id),
  amount INTEGER NOT NULL,                               -- positive adds credit, negative uses it
  reason TEXT NOT NULL,
  invoice_id TEXT, payment_id TEXT,
  at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now'))
);

CREATE TABLE reminders_sent (invoice_id TEXT NOT NULL, kind TEXT NOT NULL, at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now')), PRIMARY KEY (invoice_id, kind));

INSERT INTO settings (key, value) VALUES
  ('payment_details', '{"mpesa_number":"","till_or_paybill":"","registered_name":"","instructions":""}'),
  ('notify_email', ''),
  ('invoice_due_days', '7'),
  ('renewal_timings', '{"invoice_days_before":7,"reminders_before":[7,3,1,0],"reminders_after":[3],"read_only_after_days":7}');
-- phone numbers are confirmed by an admin during review, so sign-up no longer needs a phone code
DELETE FROM settings WHERE key = 'auto_approve';
