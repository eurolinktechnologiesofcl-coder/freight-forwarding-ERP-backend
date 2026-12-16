-- AlterTable: extended customer classification, help desk, and address fields
ALTER TABLE "customers"
  ADD COLUMN "contact_group" VARCHAR(80),
  ADD COLUMN "classification" VARCHAR(80),
  ADD COLUMN "company_type" VARCHAR(80),
  ADD COLUMN "business_type" VARCHAR(100),
  ADD COLUMN "area" VARCHAR(100),
  ADD COLUMN "potential" VARCHAR(50),
  ADD COLUMN "handled_by" VARCHAR(100),
  ADD COLUMN "sales_coordinator" VARCHAR(100),
  ADD COLUMN "import_help_desk" VARCHAR(100),
  ADD COLUMN "export_help_desk" VARCHAR(100),
  ADD COLUMN "po_box" VARCHAR(50),
  ADD COLUMN "zip_code" VARCHAR(30),
  ADD COLUMN "notes" TEXT;

-- CreateTable: customer_contacts
CREATE TABLE "customer_contacts" (
    "id" UUID NOT NULL DEFAULT gen_random_uuid(),
    "customer_id" UUID NOT NULL,
    "contact_name" VARCHAR(150) NOT NULL,
    "designation" VARCHAR(100),
    "email" VARCHAR(255),
    "phone" VARCHAR(50),
    "status" VARCHAR(30) NOT NULL DEFAULT 'Active',
    "sex" VARCHAR(20),
    "marriage_status" VARCHAR(30),
    "nationality" VARCHAR(80),
    "is_primary" BOOLEAN NOT NULL DEFAULT false,
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "customer_contacts_pkey" PRIMARY KEY ("id")
);

CREATE INDEX "customer_contacts_customer_id_idx" ON "customer_contacts"("customer_id");

ALTER TABLE "customer_contacts"
  ADD CONSTRAINT "customer_contacts_customer_id_fkey"
  FOREIGN KEY ("customer_id") REFERENCES "customers"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- CreateTable: customer_activities
CREATE TABLE "customer_activities" (
    "id" UUID NOT NULL DEFAULT gen_random_uuid(),
    "customer_id" UUID NOT NULL,
    "activity_code" VARCHAR(50) NOT NULL,
    "executive" VARCHAR(150),
    "status" VARCHAR(40) NOT NULL DEFAULT 'Open',
    "notes" TEXT,
    "activity_date" DATE,
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "customer_activities_pkey" PRIMARY KEY ("id")
);

CREATE INDEX "customer_activities_customer_id_idx" ON "customer_activities"("customer_id");

ALTER TABLE "customer_activities"
  ADD CONSTRAINT "customer_activities_customer_id_fkey"
  FOREIGN KEY ("customer_id") REFERENCES "customers"("id") ON DELETE CASCADE ON UPDATE CASCADE;
