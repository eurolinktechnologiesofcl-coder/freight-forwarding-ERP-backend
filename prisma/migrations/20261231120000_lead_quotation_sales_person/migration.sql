ALTER TABLE "leads" ADD COLUMN IF NOT EXISTS "sales_person_id" UUID;
ALTER TABLE "leads" ADD COLUMN IF NOT EXISTS "sales_person_name" VARCHAR(150);
CREATE INDEX IF NOT EXISTS "leads_sales_person_id_idx" ON "leads"("sales_person_id");
DO $$
BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM pg_constraint WHERE conname = 'leads_sales_person_id_fkey'
  ) THEN
    ALTER TABLE "leads" ADD CONSTRAINT "leads_sales_person_id_fkey"
      FOREIGN KEY ("sales_person_id") REFERENCES "users"("id") ON DELETE SET NULL ON UPDATE CASCADE;
  END IF;
END $$;

ALTER TABLE "quotations" ADD COLUMN IF NOT EXISTS "sales_person_id" UUID;
ALTER TABLE "quotations" ADD COLUMN IF NOT EXISTS "sales_person_name" VARCHAR(150);
CREATE INDEX IF NOT EXISTS "quotations_sales_person_id_idx" ON "quotations"("sales_person_id");
DO $$
BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM pg_constraint WHERE conname = 'quotations_sales_person_id_fkey'
  ) THEN
    ALTER TABLE "quotations" ADD CONSTRAINT "quotations_sales_person_id_fkey"
      FOREIGN KEY ("sales_person_id") REFERENCES "users"("id") ON DELETE SET NULL ON UPDATE CASCADE;
  END IF;
END $$;
