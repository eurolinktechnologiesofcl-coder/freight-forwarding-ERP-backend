ALTER TABLE "customers" ADD COLUMN IF NOT EXISTS "sales_person_id" UUID;
ALTER TABLE "customers" ADD COLUMN IF NOT EXISTS "sales_person_name" VARCHAR(150);
CREATE INDEX IF NOT EXISTS "customers_sales_person_id_idx" ON "customers"("sales_person_id");
DO $$
BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM pg_constraint WHERE conname = 'customers_sales_person_id_fkey'
  ) THEN
    ALTER TABLE "customers" ADD CONSTRAINT "customers_sales_person_id_fkey"
      FOREIGN KEY ("sales_person_id") REFERENCES "users"("id") ON DELETE SET NULL ON UPDATE CASCADE;
  END IF;
END $$;
