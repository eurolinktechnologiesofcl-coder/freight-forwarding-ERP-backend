-- AlterTable: add company_name and notes to vendors
ALTER TABLE "vendors"
  ADD COLUMN IF NOT EXISTS "company_name" VARCHAR(200),
  ADD COLUMN IF NOT EXISTS "notes" TEXT;

-- CreateTable: vendor_emails
CREATE TABLE IF NOT EXISTS "vendor_emails" (
  "id" UUID NOT NULL,
  "vendor_id" UUID NOT NULL,
  "email" VARCHAR(255) NOT NULL,
  "is_primary" BOOLEAN NOT NULL DEFAULT false,
  "is_active" BOOLEAN NOT NULL DEFAULT true,
  "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "updated_at" TIMESTAMP(3) NOT NULL,

  CONSTRAINT "vendor_emails_pkey" PRIMARY KEY ("id")
);

-- CreateTable: vendor_coverages
CREATE TABLE IF NOT EXISTS "vendor_coverages" (
  "id" UUID NOT NULL,
  "vendor_id" UUID NOT NULL,
  "country_id" UUID NOT NULL,
  "state_id" UUID,
  "city_id" UUID,
  "is_active" BOOLEAN NOT NULL DEFAULT true,
  "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "updated_at" TIMESTAMP(3) NOT NULL,

  CONSTRAINT "vendor_coverages_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE UNIQUE INDEX IF NOT EXISTS "vendor_emails_vendor_id_email_key" ON "vendor_emails"("vendor_id", "email");
CREATE INDEX IF NOT EXISTS "vendor_emails_vendor_id_is_active_idx" ON "vendor_emails"("vendor_id", "is_active");
CREATE INDEX IF NOT EXISTS "vendor_coverages_country_id_state_id_city_id_is_active_idx" ON "vendor_coverages"("country_id", "state_id", "city_id", "is_active");
CREATE INDEX IF NOT EXISTS "vendor_coverages_vendor_id_is_active_idx" ON "vendor_coverages"("vendor_id", "is_active");

-- AddForeignKey
ALTER TABLE "vendor_emails"
  ADD CONSTRAINT "vendor_emails_vendor_id_fkey"
  FOREIGN KEY ("vendor_id") REFERENCES "vendors"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

ALTER TABLE "vendor_coverages"
  ADD CONSTRAINT "vendor_coverages_vendor_id_fkey"
  FOREIGN KEY ("vendor_id") REFERENCES "vendors"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

ALTER TABLE "vendor_coverages"
  ADD CONSTRAINT "vendor_coverages_country_id_fkey"
  FOREIGN KEY ("country_id") REFERENCES "countries"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

ALTER TABLE "vendor_coverages"
  ADD CONSTRAINT "vendor_coverages_state_id_fkey"
  FOREIGN KEY ("state_id") REFERENCES "states"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

ALTER TABLE "vendor_coverages"
  ADD CONSTRAINT "vendor_coverages_city_id_fkey"
  FOREIGN KEY ("city_id") REFERENCES "cities"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AlterTable: add vendor_id to lead_email_logs
ALTER TABLE "lead_email_logs"
  ADD COLUMN IF NOT EXISTS "vendor_id" UUID;

CREATE INDEX IF NOT EXISTS "lead_email_logs_vendor_id_idx" ON "lead_email_logs"("vendor_id");

ALTER TABLE "lead_email_logs"
  ADD CONSTRAINT "lead_email_logs_vendor_id_fkey"
  FOREIGN KEY ("vendor_id") REFERENCES "vendors"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- Migrate existing agents into vendors (preserving IDs so all references remap cleanly)
INSERT INTO "vendors" (
  "id",
  "code",
  "name",
  "company_name",
  "vendor_type",
  "contact_person",
  "email",
  "phone",
  "notes",
  "is_active",
  "created_by_id",
  "created_at",
  "updated_at"
)
SELECT
  a."id",
  CASE
    WHEN EXISTS (SELECT 1 FROM "vendors" v WHERE v."code" = a."code" AND v."id" <> a."id")
      THEN 'AGT-' || LEFT(a."id"::text, 26)
    ELSE a."code"
  END,
  a."name",
  a."company_name",
  'AGENT'::"VendorType",
  a."contact_person",
  (
    SELECT ae."email"
    FROM "agent_emails" ae
    WHERE ae."agent_id" = a."id" AND ae."is_active" = true
    ORDER BY ae."is_primary" DESC, ae."created_at" ASC
    LIMIT 1
  ),
  a."phone",
  a."notes",
  a."is_active",
  a."created_by_id",
  a."created_at",
  a."updated_at"
FROM "agents" a
WHERE NOT EXISTS (SELECT 1 FROM "vendors" v WHERE v."id" = a."id");

-- Migrate agent_emails into vendor_emails
INSERT INTO "vendor_emails" (
  "id",
  "vendor_id",
  "email",
  "is_primary",
  "is_active",
  "created_at",
  "updated_at"
)
SELECT
  ae."id",
  ae."agent_id",
  ae."email",
  ae."is_primary",
  ae."is_active",
  ae."created_at",
  ae."updated_at"
FROM "agent_emails" ae
ON CONFLICT ("vendor_id", "email") DO NOTHING;

-- Migrate agent_coverages into vendor_coverages
INSERT INTO "vendor_coverages" (
  "id",
  "vendor_id",
  "country_id",
  "state_id",
  "city_id",
  "is_active",
  "created_at",
  "updated_at"
)
SELECT
  ac."id",
  ac."agent_id",
  ac."country_id",
  ac."state_id",
  ac."city_id",
  ac."is_active",
  ac."created_at",
  ac."updated_at"
FROM "agent_coverages" ac
ON CONFLICT ("id") DO NOTHING;

-- Remap agent_id -> vendor_id on lead_email_logs and rate request tables
UPDATE "lead_email_logs"
SET "vendor_id" = "agent_id"
WHERE "agent_id" IS NOT NULL AND "vendor_id" IS NULL;

UPDATE "vendor_rate_request_recipients"
SET "vendor_id" = "agent_id"
WHERE "agent_id" IS NOT NULL AND "vendor_id" IS NULL;

UPDATE "vendor_rate_request_email_logs"
SET "vendor_id" = "agent_id"
WHERE "agent_id" IS NOT NULL AND "vendor_id" IS NULL;

-- Drop legacy agent_id foreign keys, indexes, and columns
ALTER TABLE "lead_email_logs" DROP CONSTRAINT IF EXISTS "lead_email_logs_agent_id_fkey";
DROP INDEX IF EXISTS "lead_email_logs_agent_id_idx";
ALTER TABLE "lead_email_logs" DROP COLUMN IF EXISTS "agent_id";

ALTER TABLE "vendor_rate_request_recipients" DROP CONSTRAINT IF EXISTS "vendor_rate_request_recipients_agent_id_fkey";
DROP INDEX IF EXISTS "vendor_rate_request_recipients_agent_id_idx";
ALTER TABLE "vendor_rate_request_recipients" DROP COLUMN IF EXISTS "agent_id";

ALTER TABLE "vendor_rate_request_email_logs" DROP CONSTRAINT IF EXISTS "vendor_rate_request_email_logs_agent_id_fkey";
DROP INDEX IF EXISTS "vendor_rate_request_email_logs_agent_id_idx";
ALTER TABLE "vendor_rate_request_email_logs" DROP COLUMN IF EXISTS "agent_id";

-- Drop legacy agent tables
DROP TABLE IF EXISTS "agent_coverages";
DROP TABLE IF EXISTS "agent_emails";
DROP TABLE IF EXISTS "agents";
