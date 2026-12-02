PRAGMA foreign_keys = ON;

CREATE TABLE IF NOT EXISTS users (
  telegram_id TEXT PRIMARY KEY,
  username TEXT,
  first_name TEXT,
  last_name TEXT,
  status TEXT NOT NULL DEFAULT 'active',
  created_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now')),
  updated_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now'))
);

CREATE TABLE IF NOT EXISTS products (
  service_id TEXT PRIMARY KEY,
  name TEXT NOT NULL,
  available_stock INTEGER,
  requires_shein_verification INTEGER NOT NULL DEFAULT 0,
  supplier_prices_json TEXT,
  raw_json TEXT,
  visible INTEGER NOT NULL DEFAULT 1,
  stock_fresh INTEGER NOT NULL DEFAULT 0,
  last_synced_at TEXT,
  environment TEXT NOT NULL DEFAULT 'live' CHECK (environment IN ('sandbox','live')),
  created_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now')),
  updated_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now'))
);

CREATE INDEX IF NOT EXISTS idx_products_visible_stock
  ON products(visible, available_stock);

CREATE TABLE IF NOT EXISTS price_snapshots (
  id TEXT PRIMARY KEY,
  order_id TEXT,
  total_cost_minor INTEGER NOT NULL,
  sale_price_minor INTEGER NOT NULL,
  currency TEXT NOT NULL,
  margin_bps INTEGER NOT NULL,
  fx_rate TEXT,
  formula_version TEXT NOT NULL DEFAULT 'gross-margin-v1',
  details_json TEXT NOT NULL,
  created_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now'))
);

CREATE TABLE IF NOT EXISTS orders (
  id TEXT PRIMARY KEY,
  telegram_id TEXT NOT NULL,
  service_id TEXT NOT NULL,
  quantity INTEGER NOT NULL CHECK (quantity > 0),
  supplier_order_id TEXT UNIQUE,
  currency TEXT NOT NULL,
  cost_minor INTEGER,
  sale_price_minor INTEGER,
  margin_bps INTEGER,
  price_snapshot_json TEXT,
  idempotency_key TEXT NOT NULL UNIQUE,
  status TEXT NOT NULL,
  environment TEXT NOT NULL CHECK (environment IN ('sandbox','live')),
  delivered_products_json TEXT,
  created_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now')),
  updated_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now')),
  FOREIGN KEY (telegram_id) REFERENCES users(telegram_id)
);

CREATE INDEX IF NOT EXISTS idx_orders_user_created
  ON orders(telegram_id, created_at DESC);

CREATE INDEX IF NOT EXISTS idx_orders_status
  ON orders(status, created_at DESC);

CREATE TABLE IF NOT EXISTS payments (
  id TEXT PRIMARY KEY,
  order_id TEXT NOT NULL,
  expected_amount_minor INTEGER NOT NULL,
  currency TEXT NOT NULL,
  receipt_file_id TEXT,
  status TEXT NOT NULL DEFAULT 'awaiting_receipt',
  reviewed_by TEXT,
  review_note TEXT,
  reviewed_at TEXT,
  environment TEXT NOT NULL CHECK (environment IN ('sandbox','live')),
  created_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now')),
  FOREIGN KEY (order_id) REFERENCES orders(id)
);

CREATE INDEX IF NOT EXISTS idx_payments_status
  ON payments(status, created_at DESC);

CREATE TABLE IF NOT EXISTS wallet_ledger (
  id TEXT PRIMARY KEY,
  telegram_id TEXT NOT NULL,
  entry_type TEXT NOT NULL CHECK (entry_type IN ('credit','debit','adjustment')),
  amount_minor INTEGER NOT NULL CHECK (amount_minor > 0),
  currency TEXT NOT NULL,
  reference_id TEXT NOT NULL UNIQUE,
  description TEXT,
  environment TEXT NOT NULL CHECK (environment IN ('sandbox','live')),
  created_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now')),
  FOREIGN KEY (telegram_id) REFERENCES users(telegram_id)
);

CREATE INDEX IF NOT EXISTS idx_wallet_user_created
  ON wallet_ledger(telegram_id, created_at DESC);

CREATE TABLE IF NOT EXISTS tickets (
  id TEXT PRIMARY KEY,
  telegram_id TEXT NOT NULL,
  subject TEXT NOT NULL DEFAULT 'درخواست پشتیبانی',
  status TEXT NOT NULL DEFAULT 'open' CHECK (status IN ('open','waiting_admin','waiting_user','closed')),
  environment TEXT NOT NULL CHECK (environment IN ('sandbox','live')),
  created_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now')),
  updated_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now')),
  FOREIGN KEY (telegram_id) REFERENCES users(telegram_id)
);

CREATE TABLE IF NOT EXISTS ticket_messages (
  id TEXT PRIMARY KEY,
  ticket_id TEXT NOT NULL,
  sender_telegram_id TEXT NOT NULL,
  message_text TEXT,
  telegram_file_id TEXT,
  created_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now')),
  FOREIGN KEY (ticket_id) REFERENCES tickets(id)
);

CREATE INDEX IF NOT EXISTS idx_ticket_user_status
  ON tickets(telegram_id, status, updated_at DESC);

CREATE TABLE IF NOT EXISTS referrals (
  id TEXT PRIMARY KEY,
  referrer_telegram_id TEXT NOT NULL,
  referred_telegram_id TEXT NOT NULL UNIQUE,
  referral_code TEXT NOT NULL,
  reward_status TEXT NOT NULL DEFAULT 'pending',
  reward_amount_minor INTEGER,
  currency TEXT,
  environment TEXT NOT NULL CHECK (environment IN ('sandbox','live')),
  created_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now'))
);

CREATE TABLE IF NOT EXISTS webhook_updates (
  update_id INTEGER PRIMARY KEY,
  status TEXT NOT NULL DEFAULT 'processing' CHECK (status IN ('processing','done','failed')),
  received_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now')),
  processed_at TEXT,
  last_error_code TEXT
);

CREATE TABLE IF NOT EXISTS admin_audit_logs (
  id TEXT PRIMARY KEY,
  admin_telegram_id TEXT NOT NULL,
  action TEXT NOT NULL,
  target_type TEXT,
  target_id TEXT,
  details_json TEXT,
  created_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now'))
);

CREATE TABLE IF NOT EXISTS app_settings (
  setting_key TEXT PRIMARY KEY,
  setting_value TEXT NOT NULL,
  updated_by TEXT,
  updated_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now'))
);

CREATE TABLE IF NOT EXISTS supplier_rate_limit (
  bucket TEXT PRIMARY KEY,
  next_allowed_at INTEGER NOT NULL DEFAULT 0
);

INSERT OR IGNORE INTO app_settings(setting_key, setting_value)
VALUES ('margin_bps', '2000');

INSERT OR IGNORE INTO app_settings(setting_key, setting_value)
VALUES ('maintenance_mode', 'false');
