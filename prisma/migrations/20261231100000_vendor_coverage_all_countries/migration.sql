ALTER TABLE "vendor_coverages" ADD COLUMN IF NOT EXISTS "all_countries" BOOLEAN NOT NULL DEFAULT false;
ALTER TABLE "vendor_coverages" ALTER COLUMN "country_id" DROP NOT NULL;
CREATE INDEX IF NOT EXISTS "vendor_coverages_all_countries_is_active_idx" ON "vendor_coverages"("all_countries", "is_active");
