-- Flow B: tenants paying landlords. Each landlord uses THEIR OWN Daraja credentials; they are stored sealed (AES-GCM) and never returned.
CREATE TABLE daraja_credentials (
  org_id TEXT PRIMARY KEY REFERENCES orgs(id),
  env TEXT NOT NULL DEFAULT 'sandbox' CHECK (env IN ('sandbox','production')),
  shortcode TEXT NOT NULL,
  consumer_key_enc TEXT NOT NULL,
  consumer_secret_enc TEXT NOT NULL,
  passkey_enc TEXT NOT NULL,
  callback_token TEXT NOT NULL UNIQUE,            -- unguessable part of the callback URL
  updated_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now'))
);

CREATE TABLE mpesa_requests (
  id TEXT PRIMARY KEY,
  org_id TEXT NOT NULL REFERENCES orgs(id),
  bill_id INTEGER NOT NULL,
  unit_id INTEGER NOT NULL,
  phone TEXT NOT NULL,
  amount INTEGER NOT NULL,                         -- whole KES
  checkout_request_id TEXT NOT NULL UNIQUE,
  initiated_by TEXT NOT NULL CHECK (initiated_by IN ('landlord','tenant')),
  status TEXT NOT NULL DEFAULT 'pending' CHECK (status IN ('pending','paid','failed','needs_review')),
  receipt TEXT,
  result_desc TEXT,
  created_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now')),
  updated_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now'))
);
-- a receipt can only ever be applied once
CREATE UNIQUE INDEX mpesa_requests_receipt ON mpesa_requests(org_id, receipt) WHERE receipt IS NOT NULL;
CREATE INDEX mpesa_requests_pending ON mpesa_requests(status, created_at);

-- callbacks we could not match or trust, for the landlord to review. The phone number is masked.
CREATE TABLE mpesa_unmatched (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  org_id TEXT NOT NULL REFERENCES orgs(id),
  checkout_request_id TEXT,
  receipt TEXT, amount INTEGER,
  reason TEXT NOT NULL,
  resolved_at TEXT, resolved_note TEXT,
  created_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now'))
);

-- Tenant portal: sign in with a code sent to the phone number the landlord has on file
CREATE TABLE portal_codes (
  id TEXT PRIMARY KEY,
  org_id TEXT NOT NULL, phone TEXT NOT NULL,
  code_hash TEXT NOT NULL, attempts INTEGER NOT NULL DEFAULT 0,
  expires_at TEXT NOT NULL, used_at TEXT
);
CREATE TABLE portal_sessions (
  id TEXT PRIMARY KEY,                             -- sha256 of the token
  org_id TEXT NOT NULL, phone TEXT NOT NULL,
  expires_at TEXT NOT NULL, revoked_at TEXT
);

-- production M-Pesa stays off until a super admin turns this on, after the landlord's own Daraja app is approved
INSERT INTO settings (key, value) VALUES ('allow_production_mpesa', 'false');
