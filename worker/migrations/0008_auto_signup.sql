-- Accounts that were let in automatically at sign-up, and whether an admin has looked at them yet.
ALTER TABLE orgs ADD COLUMN auto_approved INTEGER NOT NULL DEFAULT 0;
ALTER TABLE orgs ADD COLUMN admin_reviewed_at TEXT;
