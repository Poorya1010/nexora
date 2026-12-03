-- Sandbox only: staged review records. There is intentionally no delivery job.
CREATE TABLE IF NOT EXISTS sandbox_announcement_staging (
  kind TEXT NOT NULL CHECK (kind IN ('delivery', 'stock', 'restock')),
  event_key TEXT NOT NULL,
  destination TEXT NOT NULL,
  preview_text TEXT NOT NULL,
  shop_url TEXT,
  created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP,
  PRIMARY KEY (kind, event_key)
);

-- One explicitly confirmed repeat attempt per synthetic order. A transport
-- timeout leaves it uncertain; never automatically retry.
CREATE TABLE IF NOT EXISTS sandbox_delivery_resend (
  order_id TEXT PRIMARY KEY,
  nonce TEXT NOT NULL UNIQUE,
  admin_telegram_id TEXT NOT NULL,
  status TEXT NOT NULL CHECK (status IN ('pending', 'sending', 'sent', 'uncertain')),
  expires_at INTEGER NOT NULL,
  updated_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP
);
