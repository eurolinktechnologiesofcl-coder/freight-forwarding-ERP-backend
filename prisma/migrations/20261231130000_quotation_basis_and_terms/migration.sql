ALTER TABLE "quotation_versions" ADD COLUMN IF NOT EXISTS "terms_and_conditions" TEXT;
ALTER TABLE "quotation_lines" ADD COLUMN IF NOT EXISTS "basis" VARCHAR(40);
