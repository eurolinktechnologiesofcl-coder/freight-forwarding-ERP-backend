-- Additive migration: snapshot tax percentage on AP bill lines (TAX-05)
-- Existing historical rows retain NULL where the original rate cannot be reliably established.
ALTER TABLE "ap_bill_lines"
  ADD COLUMN "tax_percentage_snapshot" DECIMAL(6,3);

ALTER TABLE "ap_bill_lines"
  ADD CONSTRAINT "chk_ap_bill_lines_tax_percentage_snapshot_range"
  CHECK (
    "tax_percentage_snapshot" IS NULL
    OR ("tax_percentage_snapshot" >= 0 AND "tax_percentage_snapshot" <= 100)
  );
