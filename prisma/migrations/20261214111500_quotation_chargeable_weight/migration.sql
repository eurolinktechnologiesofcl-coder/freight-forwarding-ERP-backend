-- AlterTable: add chargeable_weight to quotations
ALTER TABLE "quotations"
  ADD COLUMN IF NOT EXISTS "chargeable_weight" DECIMAL(18,3);
