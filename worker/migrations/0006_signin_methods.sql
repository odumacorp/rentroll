-- Passkeys (WebAuthn) and their one-time challenges. Sign-in codes reuse otp_codes (purposes login_email / login_sms).
CREATE TABLE passkeys (
  id TEXT PRIMARY KEY,                 -- credential id, base64url
  user_id TEXT NOT NULL REFERENCES users(id),
  public_key TEXT NOT NULL,            -- JWK (EC P-256), public half only
  sign_count INTEGER NOT NULL DEFAULT 0,
  name TEXT NOT NULL,
  created_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now')),
  last_used_at TEXT
);
CREATE INDEX passkeys_user ON passkeys(user_id);

CREATE TABLE webauthn_challenges (
  id TEXT PRIMARY KEY,
  challenge TEXT NOT NULL,             -- base64url
  purpose TEXT NOT NULL CHECK (purpose IN ('register','login')),
  user_id TEXT,
  expires_at TEXT NOT NULL
);
