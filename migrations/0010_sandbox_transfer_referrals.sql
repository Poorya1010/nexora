CREATE TABLE sandbox_transfer_referral_milestones (
  referral_id TEXT PRIMARY KEY REFERENCES referrals(id),
  order_id TEXT NOT NULL UNIQUE REFERENCES sandbox_transfer_orders(id),
  reward_amount_minor INTEGER NOT NULL DEFAULT 0 CHECK(reward_amount_minor BETWEEN 0 AND 9999999),
  created_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now'))
);
