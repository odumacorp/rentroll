ALTER TABLE orgs ADD COLUMN suspended_from TEXT;          -- status to restore on reactivation
ALTER TABLE orgs ADD COLUMN info_requested TEXT;          -- what the admin asked the landlord to provide
CREATE TABLE org_notes (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  org_id TEXT NOT NULL REFERENCES orgs(id),
  admin_user_id TEXT NOT NULL,
  note TEXT NOT NULL,
  created_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now'))
);
CREATE INDEX org_notes_org ON org_notes(org_id);
