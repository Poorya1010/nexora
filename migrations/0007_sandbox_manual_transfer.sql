PRAGMA foreign_keys=ON;
CREATE TABLE sandbox_transfer_registration (
  telegram_id TEXT PRIMARY KEY NOT NULL,
  step TEXT NOT NULL CHECK(step IN ('phone','email','complete')),
  expires_at INTEGER NOT NULL,
  updated_at INTEGER NOT NULL
);
CREATE TABLE sandbox_transfer_orders (
  id TEXT PRIMARY KEY NOT NULL,
  telegram_id TEXT NOT NULL REFERENCES users(telegram_id),
  product_id TEXT NOT NULL,
  product_name TEXT NOT NULL,
  quantity INTEGER NOT NULL CHECK(quantity BETWEEN 1 AND 10),
  total_toman INTEGER NOT NULL CHECK(total_toman BETWEEN 1 AND 1000000000),
  quote_json TEXT NOT NULL CHECK(json_valid(quote_json)),
  idempotency_key TEXT NOT NULL UNIQUE,
  status TEXT NOT NULL DEFAULT 'awaiting_receipt'
    CHECK(status IN ('awaiting_receipt','fulfilled_mock','needs_attention')),
  created_at TEXT NOT NULL,
  expires_at TEXT NOT NULL,
  delivered_at TEXT,
  delivery_notified_at TEXT
);
CREATE INDEX sandbox_transfer_orders_by_user ON sandbox_transfer_orders(telegram_id,created_at);
CREATE TABLE sandbox_transfer_reviews (
  order_id TEXT PRIMARY KEY NOT NULL REFERENCES sandbox_transfer_orders(id) ON DELETE CASCADE,
  user_id TEXT NOT NULL REFERENCES users(telegram_id),
  status TEXT NOT NULL DEFAULT 'awaiting'
    CHECK(status IN ('awaiting','received','approved','rejected')),
  file_kind TEXT CHECK(file_kind IS NULL OR file_kind IN ('fixture','photo','document')),
  file_id TEXT,
  submitted_at TEXT,
  reviewer_id TEXT,
  reviewed_at TEXT,
  reason TEXT,
  user_reply TEXT,
  replied_at TEXT
);
CREATE INDEX sandbox_transfer_reviews_queue ON sandbox_transfer_reviews(status,submitted_at);
