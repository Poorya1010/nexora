CREATE TABLE IF NOT EXISTS sandbox_withdrawals (
  id TEXT PRIMARY KEY,
  telegram_id TEXT NOT NULL REFERENCES users(telegram_id),
  amount_minor INTEGER NOT NULL CHECK (amount_minor BETWEEN 1 AND 1000000),
  status TEXT NOT NULL DEFAULT 'pending' CHECK (status IN ('pending','approved','rejected')),
  payout_reference TEXT UNIQUE,
  reviewed_by TEXT,
  created_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now')),
  reviewed_at TEXT,
  CHECK ((status = 'approved' AND payout_reference IS NOT NULL) OR
    (status <> 'approved' AND payout_reference IS NULL))
);
CREATE INDEX IF NOT EXISTS idx_sandbox_withdrawals_owner ON sandbox_withdrawals(telegram_id, created_at DESC);
CREATE INDEX IF NOT EXISTS idx_sandbox_withdrawals_status ON sandbox_withdrawals(status, created_at);
