ALTER TABLE "ap_bills"
  ADD COLUMN IF NOT EXISTS "fx_rate_source" VARCHAR(30),
  ADD COLUMN IF NOT EXISTS "fx_original_master_rate" DECIMAL(18, 6),
  ADD COLUMN IF NOT EXISTS "fx_override_reason" VARCHAR(500),
  ADD COLUMN IF NOT EXISTS "fx_overridden_by_id" UUID,
  ADD COLUMN IF NOT EXISTS "fx_overridden_at" TIMESTAMP(3);
