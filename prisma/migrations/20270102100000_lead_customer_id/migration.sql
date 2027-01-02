-- 1. Add nullable customer_id FK and index on leads
ALTER TABLE "leads" ADD COLUMN IF NOT EXISTS "customer_id" UUID;
CREATE INDEX IF NOT EXISTS "leads_customer_id_idx" ON "leads"("customer_id");

DO $$
BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM pg_constraint WHERE conname = 'leads_customer_id_fkey'
  ) THEN
    ALTER TABLE "leads" ADD CONSTRAINT "leads_customer_id_fkey"
      FOREIGN KEY ("customer_id") REFERENCES "customers"("id")
      ON DELETE RESTRICT ON UPDATE CASCADE;
  END IF;
END $$;

-- 2. Backfill from SalesEnquiry.customer_id using SalesEnquiry.lead_id (never overwrite non-null)
UPDATE "leads" l
SET "customer_id" = se."customer_id"
FROM "sales_enquiries" se
WHERE se."lead_id" = l."id"
  AND se."customer_id" IS NOT NULL
  AND l."customer_id" IS NULL;

-- 3. Backfill remaining NULL leads by exact normalized name ONLY when exactly 1 Customer matches
WITH unique_customers AS (
  SELECT
    LOWER(TRIM("name")) AS norm_name,
    (ARRAY_AGG("id"))[1] AS customer_id
  FROM "customers"
  GROUP BY LOWER(TRIM("name"))
  HAVING COUNT(*) = 1
)
UPDATE "leads" l
SET "customer_id" = uc."customer_id"
FROM unique_customers uc
WHERE l."customer_id" IS NULL
  AND LOWER(TRIM(l."customer_name")) = uc."norm_name";
