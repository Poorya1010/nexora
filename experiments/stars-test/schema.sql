CREATE TABLE IF NOT EXISTS stars_test_invoices (
  id TEXT PRIMARY KEY, actor TEXT NOT NULL, xtr INTEGER NOT NULL CHECK(xtr>0),
  status TEXT NOT NULL CHECK(status IN ('pending','prechecked','fulfilled','refund_started','refunded','refund_review')),
  created_ms INTEGER NOT NULL, expires_ms INTEGER NOT NULL, checked_ms INTEGER,
  charge_id TEXT UNIQUE
);
CREATE INDEX IF NOT EXISTS stars_test_actor ON stars_test_invoices(actor,created_ms DESC);
