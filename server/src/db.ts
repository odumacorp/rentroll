import Database from 'better-sqlite3'
import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'

const here = import.meta.url ? path.dirname(fileURLToPath(import.meta.url)) : '/'
export const DATA_DIR = process.env.DATA_DIR ?? path.resolve(here, '../data')
export const UPLOAD_DIR = process.env.UPLOAD_DIR ?? path.resolve(here, '../uploads')
// The Cloudflare Worker defers schema creation until a Durable Object's own storage is attached.
const DEFER = !!(globalThis as any).__RENTROLL_DEFER_SCHEMA
if (!DEFER) { fs.mkdirSync(DATA_DIR, { recursive: true }); fs.mkdirSync(UPLOAD_DIR, { recursive: true }) }

export const db = new Database(path.join(DATA_DIR, 'rentroll.db'))
if (!DEFER) { db.pragma('journal_mode = WAL'); db.pragma('foreign_keys = ON') }

export function initSchema() {
// Schema is plain, portable SQL. Every row hangs off landlords -> buildings so that
// extra buildings / landlords are just more rows (no schema change needed).
db.exec(`
CREATE TABLE IF NOT EXISTS landlords (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  name TEXT NOT NULL,
  email TEXT NOT NULL UNIQUE,
  phone TEXT,
  password_hash TEXT NOT NULL,
  created_at TEXT NOT NULL DEFAULT (datetime('now'))
);

CREATE TABLE IF NOT EXISTS buildings (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  landlord_id INTEGER NOT NULL REFERENCES landlords(id) ON DELETE CASCADE,
  name TEXT NOT NULL,
  address TEXT,
  landlord_display_name TEXT,
  landlord_phone TEXT,
  landlord_email TEXT,
  payment_instructions TEXT,
  currency TEXT NOT NULL DEFAULT 'KES',
  due_day INTEGER NOT NULL DEFAULT 5,
  water_rate REAL NOT NULL DEFAULT 0,
  electricity_rate REAL NOT NULL DEFAULT 0,
  mpesa_enabled INTEGER NOT NULL DEFAULT 1,
  mpesa_shortcode TEXT,
  mpesa_account_hint TEXT
);

CREATE TABLE IF NOT EXISTS units (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  building_id INTEGER NOT NULL REFERENCES buildings(id) ON DELETE CASCADE,
  label TEXT NOT NULL,
  floor INTEGER NOT NULL,
  position INTEGER NOT NULL,
  type TEXT NOT NULL DEFAULT '1BR',
  size_sqm REAL,
  notes TEXT,
  water_mode TEXT NOT NULL DEFAULT 'metered',      -- metered | flat | none
  water_flat REAL NOT NULL DEFAULT 0,
  elec_mode TEXT NOT NULL DEFAULT 'metered',       -- metered | flat | token | none
  elec_flat REAL NOT NULL DEFAULT 0,
  UNIQUE (building_id, label)
);

CREATE TABLE IF NOT EXISTS tenants (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  landlord_id INTEGER NOT NULL REFERENCES landlords(id) ON DELETE CASCADE,
  name TEXT NOT NULL,
  phone TEXT,
  email TEXT,
  national_id TEXT,
  created_at TEXT NOT NULL DEFAULT (datetime('now'))
);

CREATE TABLE IF NOT EXISTS leases (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  unit_id INTEGER NOT NULL REFERENCES units(id) ON DELETE CASCADE,
  tenant_id INTEGER NOT NULL REFERENCES tenants(id),
  start_date TEXT NOT NULL,
  end_date TEXT,
  monthly_rent REAL NOT NULL,
  deposit REAL NOT NULL DEFAULT 0,
  active INTEGER NOT NULL DEFAULT 1,
  moved_out_on TEXT,
  deposit_refunded REAL NOT NULL DEFAULT 0,
  deposit_deductions REAL NOT NULL DEFAULT 0,
  move_out_note TEXT
);
CREATE UNIQUE INDEX IF NOT EXISTS one_active_lease_per_unit ON leases(unit_id) WHERE active = 1;

CREATE TABLE IF NOT EXISTS bills (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  unit_id INTEGER NOT NULL REFERENCES units(id) ON DELETE CASCADE,
  lease_id INTEGER NOT NULL REFERENCES leases(id),
  period TEXT NOT NULL,                 -- YYYY-MM
  issue_date TEXT NOT NULL,
  due_date TEXT NOT NULL,
  total REAL NOT NULL,
  note TEXT,
  sent_at TEXT,
  created_at TEXT NOT NULL DEFAULT (datetime('now'))
);
CREATE INDEX IF NOT EXISTS bills_unit ON bills(unit_id);
CREATE INDEX IF NOT EXISTS bills_period ON bills(period);

CREATE TABLE IF NOT EXISTS bill_items (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  bill_id INTEGER NOT NULL REFERENCES bills(id) ON DELETE CASCADE,
  kind TEXT NOT NULL,                   -- rent | water | electricity | custom
  description TEXT NOT NULL,
  quantity REAL,
  unit_price REAL,
  prev_reading REAL,
  curr_reading REAL,
  amount REAL NOT NULL
);

CREATE TABLE IF NOT EXISTS payments (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  unit_id INTEGER NOT NULL REFERENCES units(id) ON DELETE CASCADE,
  lease_id INTEGER REFERENCES leases(id),
  bill_id INTEGER REFERENCES bills(id) ON DELETE SET NULL,   -- NULL = unallocated credit
  amount REAL NOT NULL,
  method TEXT NOT NULL,                 -- mpesa | cash | bank
  reference TEXT,
  paid_at TEXT NOT NULL,
  note TEXT,
  created_at TEXT NOT NULL DEFAULT (datetime('now'))
);
CREATE INDEX IF NOT EXISTS payments_unit ON payments(unit_id);
CREATE INDEX IF NOT EXISTS payments_bill ON payments(bill_id);

CREATE TABLE IF NOT EXISTS photos (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  unit_id INTEGER NOT NULL REFERENCES units(id) ON DELETE CASCADE,
  filename TEXT NOT NULL,
  caption TEXT,
  is_cover INTEGER NOT NULL DEFAULT 0,
  created_at TEXT NOT NULL DEFAULT (datetime('now'))
);

CREATE TABLE IF NOT EXISTS messages (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  bill_id INTEGER REFERENCES bills(id) ON DELETE CASCADE,
  channel TEXT NOT NULL,                -- sms | email
  recipient TEXT,
  body TEXT NOT NULL,
  status TEXT NOT NULL,                 -- sent | simulated | failed
  detail TEXT,
  created_at TEXT NOT NULL DEFAULT (datetime('now'))
);

CREATE TABLE IF NOT EXISTS mpesa_requests (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  bill_id INTEGER NOT NULL REFERENCES bills(id) ON DELETE CASCADE,
  unit_id INTEGER NOT NULL REFERENCES units(id) ON DELETE CASCADE,
  phone TEXT NOT NULL,
  amount REAL NOT NULL,
  checkout_request_id TEXT UNIQUE,
  status TEXT NOT NULL DEFAULT 'pending',   -- pending | paid | failed
  result_desc TEXT,
  created_at TEXT NOT NULL DEFAULT (datetime('now'))
);

-- an M-Pesa transaction code can only be recorded once
CREATE UNIQUE INDEX IF NOT EXISTS payments_mpesa_ref ON payments(reference) WHERE method = 'mpesa' AND reference IS NOT NULL;
`)

db.exec(`CREATE TABLE IF NOT EXISTS tenant_groups (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  landlord_id INTEGER NOT NULL REFERENCES landlords(id) ON DELETE CASCADE,
  name TEXT NOT NULL,
  color TEXT NOT NULL DEFAULT '#64748b'
)`)

// product analytics (privacy-light: random visitor ids, no names, emails or typed values)
db.exec(`
CREATE TABLE IF NOT EXISTS events (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  ts TEXT NOT NULL DEFAULT (datetime('now')),
  visitor TEXT NOT NULL, session TEXT NOT NULL,
  type TEXT NOT NULL,            -- pageview | click | action | error | api_error | perf
  name TEXT, path TEXT, campaign TEXT, source TEXT, device TEXT, browser TEXT, props TEXT
);
CREATE INDEX IF NOT EXISTS idx_events_ts ON events(ts);
CREATE INDEX IF NOT EXISTS idx_events_type_ts ON events(type, ts);
CREATE TABLE IF NOT EXISTS campaign_links (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  code TEXT NOT NULL UNIQUE, label TEXT NOT NULL, source TEXT NOT NULL, medium TEXT,
  created_at TEXT NOT NULL DEFAULT (datetime('now'))
);`)

// light migrations for databases created before these columns existed
const cols = (t: string) => (db.prepare(`PRAGMA table_info(${t})`).all() as any[]).map((c) => c.name)
if (!cols('buildings').includes('design')) db.exec('ALTER TABLE buildings ADD COLUMN design TEXT')
if (!cols('payments').includes('reversal_of')) db.exec('ALTER TABLE payments ADD COLUMN reversal_of INTEGER REFERENCES payments(id)')
db.exec('CREATE UNIQUE INDEX IF NOT EXISTS payments_one_reversal ON payments(reversal_of) WHERE reversal_of IS NOT NULL') // a payment can be reversed once
if (!cols('buildings').includes('icon')) db.exec('ALTER TABLE buildings ADD COLUMN icon TEXT')
if (!cols('buildings').includes('icon_color')) db.exec('ALTER TABLE buildings ADD COLUMN icon_color TEXT')
if (!cols('buildings').includes('location')) db.exec('ALTER TABLE buildings ADD COLUMN location TEXT')
if (!cols('tenants').includes('group_id')) db.exec('ALTER TABLE tenants ADD COLUMN group_id INTEGER')
if (!cols('messages').includes('tenant_id')) db.exec('ALTER TABLE messages ADD COLUMN tenant_id INTEGER')
if (!cols('units').includes('wing')) db.exec('ALTER TABLE units ADD COLUMN wing TEXT')

if (!cols('units').includes('price')) db.exec('ALTER TABLE units ADD COLUMN price REAL') // NULL = use the standard price for its type
db.exec(`CREATE TABLE IF NOT EXISTS type_prices (
  building_id INTEGER NOT NULL REFERENCES buildings(id) ON DELETE CASCADE,
  type TEXT NOT NULL COLLATE NOCASE,
  rent REAL NOT NULL,
  PRIMARY KEY (building_id, type)
)`)

// where a deleted unit used to be: the plot keeps that spot empty until a new unit fills it
db.exec(`CREATE TABLE IF NOT EXISTS blank_units (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  building_id INTEGER NOT NULL REFERENCES buildings(id) ON DELETE CASCADE,
  floor INTEGER NOT NULL,
  position INTEGER NOT NULL,
  wing TEXT
)`)

// a deleted unit that has tenant or billing history is hidden, not erased, so those records survive
if (!cols('leases').includes('garbage')) db.exec('ALTER TABLE leases ADD COLUMN garbage REAL NOT NULL DEFAULT 0') // optional monthly garbage fee, added to every bill
if (!cols('units').includes('removed_at')) db.exec('ALTER TABLE units ADD COLUMN removed_at TEXT')

if (!cols('units').includes('balcony')) db.exec('ALTER TABLE units ADD COLUMN balcony INTEGER') // NULL = follow the building design

// measurements; a blank spot remembers the deleted unit's size so its neighbours stay where they were
for (const c of ['width_m', 'length_m']) if (!cols('units').includes(c)) db.exec(`ALTER TABLE units ADD COLUMN ${c} REAL`)
for (const c of ['type TEXT', 'size_sqm REAL', 'width_m REAL', 'length_m REAL']) if (!cols('blank_units').includes(c.split(' ')[0])) db.exec(`ALTER TABLE blank_units ADD COLUMN ${c}`)

if (!cols('buildings').includes('numbering')) db.exec('ALTER TABLE buildings ADD COLUMN numbering TEXT') // NULL = letter per floor

}
if (!DEFER) initSchema()

export function tx<T>(fn: () => T): T {
  return db.transaction(fn)()
}
