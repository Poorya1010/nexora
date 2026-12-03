-- Only the isolated sandbox Stars package attaches coupons to quotes.
CREATE TABLE IF NOT EXISTS sandbox_coupons (
  code TEXT PRIMARY KEY NOT NULL,
  product_id TEXT NOT NULL,
  target_telegram_id TEXT,
  discount_stars INTEGER NOT NULL CHECK(discount_stars BETWEEN 1 AND 999999),
  expires_at TEXT NOT NULL,
  created_by TEXT NOT NULL,
  created_at TEXT NOT NULL,
  reserved_order_id TEXT UNIQUE,
  outbound_status TEXT NOT NULL DEFAULT 'none' CHECK(outbound_status IN ('none','claimed','sent','unconfirmed')),
  FOREIGN KEY(target_telegram_id) REFERENCES users(telegram_id)
);
CREATE TABLE IF NOT EXISTS sandbox_coupon_selections (
  telegram_id TEXT PRIMARY KEY NOT NULL,
  code TEXT NOT NULL,
  FOREIGN KEY(telegram_id) REFERENCES users(telegram_id),
  FOREIGN KEY(code) REFERENCES sandbox_coupons(code)
);

-- AFTER INSERT intentionally skips ON CONFLICT idempotency replays. RAISE(ABORT)
-- rolls back the invoice and reservation together if the quote was stale.
CREATE TRIGGER IF NOT EXISTS sandbox_coupon_reserve_invoice
AFTER INSERT ON orders
WHEN NEW.environment='sandbox' AND NEW.id GLOB 'stars_*'
  AND CASE WHEN json_valid(NEW.price_snapshot_json) THEN json_type(NEW.price_snapshot_json,'$.quote.coupon')='object' ELSE 0 END
BEGIN
  UPDATE sandbox_coupons SET reserved_order_id=NEW.id
   WHERE code=json_extract(NEW.price_snapshot_json,'$.quote.coupon.code')
     AND product_id=NEW.service_id AND (target_telegram_id IS NULL OR target_telegram_id=NEW.telegram_id)
     AND expires_at > strftime('%Y-%m-%dT%H:%M:%fZ','now')
     AND NEW.status='sandbox_stars_pending' AND NEW.currency='XTR'
     AND EXISTS(SELECT 1 FROM sandbox_coupon_selections WHERE telegram_id=NEW.telegram_id AND code=sandbox_coupons.code)
     AND json_type(NEW.price_snapshot_json,'$.quote.coupon.baseStars')='integer'
     AND json_type(NEW.price_snapshot_json,'$.quote.coupon.discountStars')='integer'
     AND discount_stars=json_extract(NEW.price_snapshot_json,'$.quote.coupon.discountStars')
     AND NEW.sale_price_minor=json_extract(NEW.price_snapshot_json,'$.quote.coupon.baseStars')-discount_stars
     AND NEW.sale_price_minor>=1 AND json_extract(NEW.price_snapshot_json,'$.quote.coupon.baseStars')<=1000000
     AND (reserved_order_id IS NULL OR EXISTS(
       SELECT 1 FROM orders old WHERE old.id=sandbox_coupons.reserved_order_id AND old.environment='sandbox' AND
         (old.status IN ('sandbox_stars_failed','sandbox_stars_expired','cancelled') OR
          (old.status='sandbox_stars_pending' AND old.created_at<=strftime('%Y-%m-%dT%H:%M:%fZ','now','-15 minutes')))
     ));
  SELECT CASE WHEN changes()<>1 THEN RAISE(ABORT,'NEXORA_COUPON_UNAVAILABLE') END;
END;

-- Prevent a delayed settlement from redeeming a coupon after another invoice
-- reserves it, even if settlement computed its expiry threshold earlier.
CREATE TRIGGER IF NOT EXISTS sandbox_coupon_check_before_delivery
BEFORE UPDATE OF status ON orders
WHEN OLD.environment='sandbox' AND OLD.id GLOB 'stars_*' AND NEW.status IN ('delivered','sandbox_stars_stockout_credited')
  AND CASE WHEN json_valid(OLD.price_snapshot_json) THEN json_type(OLD.price_snapshot_json,'$.quote.coupon')='object' ELSE 0 END
BEGIN
  SELECT CASE WHEN NOT EXISTS(
    SELECT 1 FROM sandbox_coupons WHERE reserved_order_id=OLD.id
      AND code=json_extract(OLD.price_snapshot_json,'$.quote.coupon.code')
  ) THEN RAISE(ABORT,'NEXORA_COUPON_UNAVAILABLE') END;
END;

-- User sees the frozen amount on the consumed invoice; clear only the same
-- still-selected code, leaving any later choice intact.
CREATE TRIGGER IF NOT EXISTS sandbox_coupon_clear_after_redemption
AFTER UPDATE OF status ON orders
WHEN OLD.environment='sandbox' AND OLD.id GLOB 'stars_*'
  AND NEW.status IN ('delivered','sandbox_stars_stockout_credited')
  AND CASE WHEN json_valid(OLD.price_snapshot_json) THEN json_type(OLD.price_snapshot_json,'$.quote.coupon')='object' ELSE 0 END
BEGIN
  DELETE FROM sandbox_coupon_selections
   WHERE telegram_id=OLD.telegram_id AND code=json_extract(OLD.price_snapshot_json,'$.quote.coupon.code');
END;
