-- Support access: a landlord lets RentRoll staff into their workspace for a limited time. Nothing is visible without an active grant.
CREATE TABLE support_grants (
  id TEXT PRIMARY KEY,
  org_id TEXT NOT NULL REFERENCES orgs(id),
  granted_by TEXT NOT NULL REFERENCES users(id),
  expires_at TEXT NOT NULL,
  revoked_at TEXT,
  created_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now'))
);
CREATE INDEX support_grants_org ON support_grants(org_id, expires_at);
-- a support session is a landlord session opened by a named staff member; it dies with the grant
ALTER TABLE sessions ADD COLUMN support_admin_id TEXT;
