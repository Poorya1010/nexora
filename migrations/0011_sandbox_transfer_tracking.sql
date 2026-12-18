-- Display numbers only. Internal payment and callback identifiers never change.
CREATE TABLE sandbox_transfer_tracking (
  number INTEGER PRIMARY KEY AUTOINCREMENT,
  order_id TEXT NOT NULL UNIQUE REFERENCES sandbox_transfer_orders(id) ON DELETE CASCADE
);

-- Existing invoices keep the previous identifier. The trigger assigns
-- numbers only to new purchases; wallet top-ups do not consume them.
CREATE TRIGGER sandbox_transfer_tracking_after_insert
AFTER INSERT ON sandbox_transfer_orders
WHEN NEW.product_id <> 'NXW_TOPUP'
BEGIN
  INSERT INTO sandbox_transfer_tracking(order_id) VALUES(NEW.id);
END;
