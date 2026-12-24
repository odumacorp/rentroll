-- Control plane (one D1 database per environment). Landlord data lives in per-organisation Durable Objects.
CREATE TABLE users (
  id TEXT PRIMARY KEY,
  email TEXT NOT NULL UNIQUE,
  phone TEXT,
  name TEXT NOT NULL,
  password_hash TEXT NOT NULL,
  email_verified_at TEXT,
  phone_verified_at TEXT,
  totp_secret TEXT,                 -- encrypted
  totp_enabled INTEGER NOT NULL DEFAULT 0,
  created_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now'))
);

CREATE TABLE orgs (
  id TEXT PRIMARY KEY,
  name TEXT NOT NULL,
  slug TEXT NOT NULL UNIQUE,
  status TEXT NOT NULL DEFAULT 'pending_verification'
    CHECK (status IN ('pending_verification','pending_approval','awaiting_payment','trial','active','past_due','read_only','rejected','suspended','closed')),
  status_reason TEXT,
  county TEXT,
  approx_units INTEGER,
  brand_color TEXT NOT NULL DEFAULT '#0f766e',
  logo_key TEXT,
  property_type TEXT NOT NULL DEFAULT 'apartments',
  language TEXT NOT NULL DEFAULT 'en',
  modules TEXT NOT NULL DEFAULT '{"water":true,"electricity":true,"garbage":true,"service_charge":false,"parking":false,"maintenance":false}',
  terms_accepted_at TEXT,
  approved_at TEXT, approved_by TEXT,
  trial_ends_at TEXT,
  created_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now'))
);

CREATE TABLE memberships (
  org_id TEXT NOT NULL REFERENCES orgs(id),
  user_id TEXT NOT NULL REFERENCES users(id),
  role TEXT NOT NULL CHECK (role IN ('owner','manager','caretaker','accountant')),
  PRIMARY KEY (org_id, user_id)
);

CREATE TABLE admin_users (
  user_id TEXT PRIMARY KEY REFERENCES users(id),
  role TEXT NOT NULL CHECK (role IN ('super_admin','finance','support'))
);

-- Server-side sessions: the cookie holds a random token, only its hash is stored. Revocable.
CREATE TABLE sessions (
  id TEXT PRIMARY KEY,              -- sha-256 of the token
  user_id TEXT NOT NULL REFERENCES users(id),
  kind TEXT NOT NULL DEFAULT 'landlord' CHECK (kind IN ('landlord','admin')),
  created_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now')),
  last_seen_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now')),
  expires_at TEXT NOT NULL,
  mfa_done INTEGER NOT NULL DEFAULT 0,
  ip_masked TEXT, user_agent TEXT,
  revoked_at TEXT
);
CREATE INDEX sessions_user ON sessions(user_id);

-- One-time codes (email / phone). Only a hash is stored.
CREATE TABLE otp_codes (
  id TEXT PRIMARY KEY,
  user_id TEXT NOT NULL REFERENCES users(id),
  purpose TEXT NOT NULL,            -- verify_email | verify_phone | reset_password
  target TEXT NOT NULL,
  code_hash TEXT NOT NULL,
  attempts INTEGER NOT NULL DEFAULT 0,
  expires_at TEXT NOT NULL,
  used_at TEXT
);

-- Messages waiting to go out. Until a provider is configured they stay 'not_sent' (never pretend).
CREATE TABLE outbox (
  id TEXT PRIMARY KEY,
  channel TEXT NOT NULL CHECK (channel IN ('sms','email')),
  recipient_masked TEXT NOT NULL,
  recipient TEXT NOT NULL,
  template TEXT NOT NULL,
  body TEXT NOT NULL,
  status TEXT NOT NULL DEFAULT 'not_sent',   -- not_sent | sent | failed
  detail TEXT,
  created_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now'))
);

CREATE TABLE rate_limits (
  key TEXT NOT NULL,
  window_start INTEGER NOT NULL,
  count INTEGER NOT NULL,
  PRIMARY KEY (key, window_start)
);

CREATE TABLE settings (key TEXT PRIMARY KEY, value TEXT NOT NULL);
INSERT INTO settings (key, value) VALUES ('auto_approve', 'false'), ('prices_include_vat', 'true'), ('trial_days', '14');

-- Append-only audit log: updates and deletes are refused by triggers.
CREATE TABLE audit_log (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now')),
  actor_user_id TEXT, actor_role TEXT,
  org_id TEXT,
  action TEXT NOT NULL,
  detail TEXT                       -- JSON: reason, before, after
);
CREATE TRIGGER audit_no_update BEFORE UPDATE ON audit_log BEGIN SELECT RAISE(ABORT, 'audit_log is append-only'); END;
CREATE TRIGGER audit_no_delete BEFORE DELETE ON audit_log BEGIN SELECT RAISE(ABORT, 'audit_log is append-only'); END;
