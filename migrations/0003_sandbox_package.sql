-- Optional sandbox package: additive, no production data writes.
CREATE TABLE IF NOT EXISTS sandbox_notice_events (
  kind TEXT NOT NULL, event_key TEXT NOT NULL,
  created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP,
  PRIMARY KEY(kind, event_key)
);
CREATE TABLE IF NOT EXISTS sandbox_action_limits (
  actor_id TEXT NOT NULL, action TEXT NOT NULL, bucket_start INTEGER NOT NULL,
  attempts INTEGER NOT NULL DEFAULT 1,
  PRIMARY KEY(actor_id, action, bucket_start)
);
CREATE INDEX IF NOT EXISTS sandbox_action_limits_bucket_idx ON sandbox_action_limits(bucket_start);
CREATE UNIQUE INDEX IF NOT EXISTS payments_sandbox_mock_charge ON payments(order_id)
  WHERE environment = 'sandbox' AND id GLOB 'mock_*';
