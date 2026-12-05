CREATE TABLE nexora_live_identity (id INTEGER PRIMARY KEY CHECK(id=1), marker TEXT NOT NULL);
INSERT INTO nexora_live_identity VALUES(1,'nexora-live-v1');
CREATE TABLE nexora_pilot_orders (
  invoice TEXT PRIMARY KEY,
  buyer TEXT NOT NULL,
  sku TEXT NOT NULL,
  title TEXT NOT NULL,
  terms_rev TEXT NOT NULL,
  amount_xtr INTEGER NOT NULL CHECK(amount_xtr > 0),
  state TEXT NOT NULL CHECK(state IN ('pending','prechecked','paid','fulfilled','refund_started','refunded','refund_review','expired')),
  created_ms INTEGER NOT NULL,
  expires_ms INTEGER NOT NULL,
  check_id TEXT UNIQUE,
  charge_id TEXT UNIQUE,
  paid_ms INTEGER,
  finished_ms INTEGER
);
CREATE UNIQUE INDEX nexora_one_open_pilot ON nexora_pilot_orders(buyer)
WHERE state IN ('pending','prechecked','paid','refund_started','refund_review');
CREATE UNIQUE INDEX nexora_one_pilot_unit ON nexora_pilot_orders(sku)
WHERE state NOT IN ('expired','refunded');
CREATE TABLE nexora_pilot_consents (
  buyer TEXT NOT NULL,
  revision TEXT NOT NULL,
  accepted_ms INTEGER NOT NULL,
  PRIMARY KEY (buyer,revision)
);
