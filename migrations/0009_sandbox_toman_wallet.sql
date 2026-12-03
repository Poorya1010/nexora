-- Toman-denominated sandbox-only ledger; never mix with TESTC/Stars/referrals.
CREATE TABLE IF NOT EXISTS sandbox_toman_wallet_entries (
  order_id TEXT NOT NULL REFERENCES sandbox_transfer_orders(id) ON DELETE RESTRICT,
  telegram_id TEXT NOT NULL REFERENCES users(telegram_id) ON DELETE RESTRICT,
  kind TEXT NOT NULL CHECK(kind IN ('topup_credit','checkout_debit','checkout_refund')),
  amount_toman INTEGER NOT NULL CHECK(typeof(amount_toman)='integer' AND amount_toman BETWEEN 1 AND 1000000000),
  created_at TEXT NOT NULL,
  PRIMARY KEY(order_id,kind)
);
CREATE INDEX IF NOT EXISTS sandbox_toman_wallet_by_user
  ON sandbox_toman_wallet_entries(telegram_id,created_at);

-- A balance credit and receipt approval either both succeed or both roll back.
CREATE TRIGGER IF NOT EXISTS sandbox_toman_credit_approved_topup
AFTER UPDATE OF status ON sandbox_transfer_reviews
WHEN NEW.status='approved' AND OLD.status<>'approved'
  AND EXISTS(SELECT 1 FROM sandbox_transfer_orders WHERE id=NEW.order_id AND product_id='NXW_TOPUP')
BEGIN
  INSERT INTO sandbox_toman_wallet_entries(order_id,telegram_id,kind,amount_toman,created_at)
    SELECT o.id,o.telegram_id,'topup_credit',o.total_toman,NEW.reviewed_at
    FROM sandbox_transfer_orders o
    WHERE o.id=NEW.order_id AND o.telegram_id=NEW.user_id AND o.status='awaiting_receipt'
      AND o.product_id='NXW_TOPUP' AND o.quantity=1
      AND json_extract(o.quote_json,'$.environment')='sandbox'
      AND json_extract(o.quote_json,'$.paymentMethod')='sandbox_toman_wallet_topup'
      AND json_extract(o.quote_json,'$.invoiceToman')=CAST(o.total_toman AS TEXT)
      AND OLD.status='received' AND NEW.exception_kind IS NULL AND NEW.confirmed_toman=o.total_toman
      AND NEW.synthetic_bank_ref IS NOT NULL AND substr(NEW.synthetic_bank_ref,1,5)='DEMO-'
      AND NEW.submitted_at>=o.created_at AND NEW.submitted_at<o.expires_at
      AND NEW.reviewer_id IS NOT NULL AND length(NEW.reviewer_id)>0 AND NEW.reviewed_at>=NEW.submitted_at
      AND ((NEW.file_kind='fixture' AND NEW.file_id IS NULL) OR
           (NEW.file_kind IN ('photo','document') AND NEW.file_id IS NOT NULL AND length(NEW.file_id)>0));
  SELECT CASE WHEN changes()<>1 THEN RAISE(ABORT,'NEXORA_TOPUP_PROOF_INVALID') END;
  UPDATE sandbox_transfer_orders SET status='fulfilled_mock',delivered_at=NEW.reviewed_at,
    quote_json=json_set(quote_json,'$.walletState','credited')
    WHERE id=NEW.order_id AND status='awaiting_receipt';
END;

-- Lock invoice and append a wallet debit in one database statement. A concurrent
-- checkout cannot spend the same pre-read balance or race a submitted receipt.
CREATE TRIGGER IF NOT EXISTS sandbox_toman_debit_invoice
AFTER UPDATE OF status ON sandbox_transfer_orders
WHEN OLD.status='awaiting_receipt'
  AND json_extract(NEW.quote_json,'$.paymentMethod')='sandbox_toman_wallet'
  AND json_extract(NEW.quote_json,'$.walletState')='debited'
BEGIN
  SELECT CASE WHEN NEW.status<>'needs_attention' OR NEW.product_id='NXW_TOPUP' OR
      NOT EXISTS(SELECT 1 FROM sandbox_transfer_reviews r WHERE r.order_id=NEW.id
        AND r.user_id=NEW.telegram_id AND r.status='awaiting' AND r.submitted_at IS NULL)
    THEN RAISE(ABORT,'NEXORA_WALLET_ORDER_UNAVAILABLE') END;
  INSERT INTO sandbox_toman_wallet_entries(order_id,telegram_id,kind,amount_toman,created_at)
    SELECT NEW.id,NEW.telegram_id,'checkout_debit',NEW.total_toman,json_extract(NEW.quote_json,'$.walletDebitedAt')
    WHERE NEW.total_toman<=(SELECT COALESCE(SUM(CASE kind WHEN 'checkout_debit' THEN -amount_toman ELSE amount_toman END),0)
      FROM sandbox_toman_wallet_entries WHERE telegram_id=NEW.telegram_id);
  SELECT CASE WHEN changes()<>1 THEN RAISE(ABORT,'NEXORA_WALLET_INSUFFICIENT') END;
END;

-- Compensation is available only for the same pending debit and uses its exact
-- recorded amount. A terminal order cannot append another credit.
CREATE TRIGGER IF NOT EXISTS sandbox_toman_refund_stockout
AFTER UPDATE OF quote_json ON sandbox_transfer_orders
WHEN json_extract(OLD.quote_json,'$.paymentMethod')='sandbox_toman_wallet'
  AND json_extract(OLD.quote_json,'$.walletState')='debited'
  AND json_extract(NEW.quote_json,'$.walletState')='refunded'
BEGIN
  INSERT INTO sandbox_toman_wallet_entries(order_id,telegram_id,kind,amount_toman,created_at)
    SELECT e.order_id,e.telegram_id,'checkout_refund',e.amount_toman,json_extract(NEW.quote_json,'$.walletSettledAt')
    FROM sandbox_toman_wallet_entries e WHERE e.order_id=NEW.id AND e.telegram_id=NEW.telegram_id
      AND e.kind='checkout_debit' AND e.amount_toman=NEW.total_toman;
  SELECT CASE WHEN changes()<>1 THEN RAISE(ABORT,'NEXORA_WALLET_DEBIT_MISSING') END;
END;
