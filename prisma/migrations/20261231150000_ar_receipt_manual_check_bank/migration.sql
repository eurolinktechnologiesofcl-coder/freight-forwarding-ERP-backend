ALTER TABLE "ar_receipts" ADD COLUMN IF NOT EXISTS "manual_receipt_no" VARCHAR(60);
ALTER TABLE "ar_receipts" ADD COLUMN IF NOT EXISTS "check_number" VARCHAR(60);
ALTER TABLE "ar_receipts" ADD COLUMN IF NOT EXISTS "bank_name" VARCHAR(120);
