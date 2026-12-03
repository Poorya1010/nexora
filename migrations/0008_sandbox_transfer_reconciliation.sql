-- Store only fixture references, never real financial identifiers.
ALTER TABLE sandbox_transfer_reviews ADD COLUMN synthetic_bank_ref TEXT
  CHECK(synthetic_bank_ref IS NULL OR (
    length(synthetic_bank_ref) BETWEEN 9 AND 37
    AND substr(synthetic_bank_ref,1,5)='DEMO-'
    AND synthetic_bank_ref NOT GLOB '*[^A-Z0-9-]*'
  ));
ALTER TABLE sandbox_transfer_reviews ADD COLUMN confirmed_toman INTEGER
  CHECK(confirmed_toman IS NULL OR confirmed_toman BETWEEN 1 AND 1000000000);
ALTER TABLE sandbox_transfer_reviews ADD COLUMN exception_kind TEXT
  CHECK(exception_kind IS NULL OR exception_kind IN ('late_receipt','amount_mismatch','duplicate_ref'));
CREATE UNIQUE INDEX sandbox_transfer_review_unique_fixture_ref
  ON sandbox_transfer_reviews(synthetic_bank_ref) WHERE synthetic_bank_ref IS NOT NULL;
