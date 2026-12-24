-- Site and app usage statistics (page views, clicks, actions, errors) and tracked campaign links.
-- Never holds names, emails, phone numbers or anything typed by a person: only page and button names, a random visitor id, device class and traffic source.
CREATE TABLE events (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  ts TEXT NOT NULL DEFAULT (datetime('now')),
  visitor TEXT NOT NULL, session TEXT NOT NULL,
  type TEXT NOT NULL CHECK (type IN ('pageview','click','action','error','api_error','perf')),
  name TEXT, path TEXT, campaign TEXT, source TEXT, device TEXT, browser TEXT, props TEXT
);
CREATE INDEX idx_events_ts ON events(ts);
CREATE INDEX idx_events_type_ts ON events(type, ts);
CREATE INDEX idx_events_campaign ON events(campaign);

CREATE TABLE campaign_links (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  code TEXT NOT NULL UNIQUE,
  label TEXT NOT NULL,
  source TEXT NOT NULL,
  medium TEXT,
  created_at TEXT NOT NULL DEFAULT (datetime('now'))
);
