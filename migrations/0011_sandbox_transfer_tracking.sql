-- Display numbers only. Internal payment and callback identifiers never change.
CREATE TABLE sandbox_transfer_tracking (
  number INTEGER PRIMARY KEY AUTOINCREMENT,
  order_id TEXT NOT NULL UNIQUE REFERENCES sandbox_transfer_orders(id) ON DELETE CASCADE
);

-- If a sandbox already has orders, retain them in a deterministic order.
-- Wallet top-ups are not purchases and never consume order numbers.
INSERT INTO sandbox_transfer_tracking(order_id)
SELECT id FROM sandbox_transfer_orders
WHERE product_id <> 'NXW_TOPUP'
ORDER BY created_at, id;

CREATE TRIGGER sandbox_transfer_tracking_after_insert
AFTER INSERT ON sandbox_transfer_orders
WHEN NEW.product_id <> 'NXW_TOPUP'
BEGIN
  INSERT INTO sandbox_transfer_tracking(order_id) VALUES(NEW.id);
END;
