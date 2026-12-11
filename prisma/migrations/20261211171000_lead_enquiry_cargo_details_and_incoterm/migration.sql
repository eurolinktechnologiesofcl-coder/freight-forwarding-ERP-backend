-- AlterTable: add incoterm_id, commodity_description, weight, package_count, package_dimensions to leads
ALTER TABLE "leads"
  ADD COLUMN IF NOT EXISTS "incoterm_id" UUID,
  ADD COLUMN IF NOT EXISTS "commodity_description" TEXT,
  ADD COLUMN IF NOT EXISTS "weight" DECIMAL(18,3),
  ADD COLUMN IF NOT EXISTS "package_count" INTEGER,
  ADD COLUMN IF NOT EXISTS "package_dimensions" JSONB;

-- AddForeignKey
ALTER TABLE "leads"
  ADD CONSTRAINT "leads_incoterm_id_fkey"
  FOREIGN KEY ("incoterm_id") REFERENCES "incoterms"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AlterTable: add commodity_description, weight, package_count, package_dimensions to sales_enquiries
ALTER TABLE "sales_enquiries"
  ADD COLUMN IF NOT EXISTS "commodity_description" TEXT,
  ADD COLUMN IF NOT EXISTS "weight" DECIMAL(18,3),
  ADD COLUMN IF NOT EXISTS "package_count" INTEGER,
  ADD COLUMN IF NOT EXISTS "package_dimensions" JSONB;
