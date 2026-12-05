-- CreateEnum
CREATE TYPE "VendorType" AS ENUM ('CARRIER', 'TRANSPORTER', 'CUSTOMS_BROKER', 'WAREHOUSE', 'SHIPPING_LINE', 'AIRLINE', 'AGENT', 'OTHER');

-- CreateEnum
CREATE TYPE "TransportMode" AS ENUM ('SEA', 'AIR', 'ROAD', 'RAIL', 'MULTIMODAL');

-- CreateEnum
CREATE TYPE "NotificationChannel" AS ENUM ('EMAIL');

-- CreateTable
CREATE TABLE "customers" (
    "id" UUID NOT NULL,
    "code" VARCHAR(30) NOT NULL,
    "name" VARCHAR(200) NOT NULL,
    "contact_person" VARCHAR(150),
    "email" VARCHAR(255),
    "phone" VARCHAR(50),
    "billing_address" TEXT,
    "country_id" UUID,
    "state_id" UUID,
    "city_id" UUID,
    "tax_registration_no" VARCHAR(100),
    "default_currency_id" UUID,
    "payment_terms_days" INTEGER,
    "is_active" BOOLEAN NOT NULL DEFAULT true,
    "created_by_id" UUID,
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "customers_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "customer_credit_profiles" (
    "id" UUID NOT NULL,
    "customer_id" UUID NOT NULL,
    "currency_id" UUID NOT NULL,
    "credit_limit" DECIMAL(18,4) NOT NULL DEFAULT 0,
    "payment_terms_days" INTEGER,
    "is_on_hold" BOOLEAN NOT NULL DEFAULT false,
    "hold_reason" TEXT,
    "hold_at" TIMESTAMP(3),
    "hold_by_id" UUID,
    "released_at" TIMESTAMP(3),
    "released_by_id" UUID,
    "updated_by_id" UUID,
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "customer_credit_profiles_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "vendors" (
    "id" UUID NOT NULL,
    "code" VARCHAR(30) NOT NULL,
    "name" VARCHAR(200) NOT NULL,
    "vendor_type" "VendorType" NOT NULL DEFAULT 'OTHER',
    "contact_person" VARCHAR(150),
    "email" VARCHAR(255),
    "phone" VARCHAR(50),
    "address" TEXT,
    "country_id" UUID,
    "state_id" UUID,
    "city_id" UUID,
    "tax_registration_no" VARCHAR(100),
    "default_currency_id" UUID,
    "payment_terms_days" INTEGER,
    "is_active" BOOLEAN NOT NULL DEFAULT true,
    "created_by_id" UUID,
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "vendors_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "vendor_rate_cards" (
    "id" UUID NOT NULL,
    "vendor_id" UUID NOT NULL,
    "charge_code_id" UUID NOT NULL,
    "currency_id" UUID NOT NULL,
    "origin_port_id" UUID,
    "destination_port_id" UUID,
    "mode" "TransportMode",
    "container_type_id" UUID,
    "rate" DECIMAL(18,4) NOT NULL,
    "valid_from" DATE NOT NULL,
    "valid_to" DATE,
    "notes" TEXT,
    "is_active" BOOLEAN NOT NULL DEFAULT true,
    "created_by_id" UUID,
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "vendor_rate_cards_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "agents" (
    "id" UUID NOT NULL,
    "code" VARCHAR(30) NOT NULL,
    "name" VARCHAR(200) NOT NULL,
    "company_name" VARCHAR(200),
    "contact_person" VARCHAR(150),
    "phone" VARCHAR(50),
    "notes" TEXT,
    "is_active" BOOLEAN NOT NULL DEFAULT true,
    "created_by_id" UUID,
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "agents_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "agent_emails" (
    "id" UUID NOT NULL,
    "agent_id" UUID NOT NULL,
    "email" VARCHAR(255) NOT NULL,
    "is_primary" BOOLEAN NOT NULL DEFAULT false,
    "is_active" BOOLEAN NOT NULL DEFAULT true,
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "agent_emails_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "agent_coverages" (
    "id" UUID NOT NULL,
    "agent_id" UUID NOT NULL,
    "country_id" UUID NOT NULL,
    "state_id" UUID,
    "city_id" UUID,
    "is_active" BOOLEAN NOT NULL DEFAULT true,
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "agent_coverages_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "document_templates" (
    "id" UUID NOT NULL,
    "code" VARCHAR(50) NOT NULL,
    "name" VARCHAR(150) NOT NULL,
    "document_type" VARCHAR(80) NOT NULL,
    "template_content" TEXT NOT NULL,
    "is_active" BOOLEAN NOT NULL DEFAULT true,
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "document_templates_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "notification_templates" (
    "id" UUID NOT NULL,
    "code" VARCHAR(50) NOT NULL,
    "event_type" VARCHAR(80) NOT NULL,
    "channel" "NotificationChannel" NOT NULL DEFAULT 'EMAIL',
    "subject_template" VARCHAR(500) NOT NULL,
    "body_template" TEXT NOT NULL,
    "is_active" BOOLEAN NOT NULL DEFAULT true,
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "notification_templates_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE UNIQUE INDEX "customers_code_key" ON "customers"("code");

-- CreateIndex
CREATE INDEX "customers_name_idx" ON "customers"("name");

-- CreateIndex
CREATE INDEX "customers_is_active_idx" ON "customers"("is_active");

-- CreateIndex
CREATE INDEX "customers_country_id_idx" ON "customers"("country_id");

-- CreateIndex
CREATE UNIQUE INDEX "customer_credit_profiles_customer_id_key" ON "customer_credit_profiles"("customer_id");

-- CreateIndex
CREATE INDEX "customer_credit_profiles_is_on_hold_idx" ON "customer_credit_profiles"("is_on_hold");

-- CreateIndex
CREATE UNIQUE INDEX "vendors_code_key" ON "vendors"("code");

-- CreateIndex
CREATE INDEX "vendors_name_idx" ON "vendors"("name");

-- CreateIndex
CREATE INDEX "vendors_vendor_type_is_active_idx" ON "vendors"("vendor_type", "is_active");

-- CreateIndex
CREATE INDEX "vendor_rate_cards_vendor_id_charge_code_id_is_active_idx" ON "vendor_rate_cards"("vendor_id", "charge_code_id", "is_active");

-- CreateIndex
CREATE INDEX "vendor_rate_cards_origin_port_id_destination_port_id_idx" ON "vendor_rate_cards"("origin_port_id", "destination_port_id");

-- CreateIndex
CREATE INDEX "vendor_rate_cards_valid_from_valid_to_idx" ON "vendor_rate_cards"("valid_from", "valid_to");

-- CreateIndex
CREATE UNIQUE INDEX "agents_code_key" ON "agents"("code");

-- CreateIndex
CREATE INDEX "agents_is_active_idx" ON "agents"("is_active");

-- CreateIndex
CREATE INDEX "agents_name_idx" ON "agents"("name");

-- CreateIndex
CREATE INDEX "agent_emails_agent_id_is_active_idx" ON "agent_emails"("agent_id", "is_active");

-- CreateIndex
CREATE UNIQUE INDEX "agent_emails_agent_id_email_key" ON "agent_emails"("agent_id", "email");

-- CreateIndex
CREATE INDEX "agent_coverages_country_id_state_id_city_id_is_active_idx" ON "agent_coverages"("country_id", "state_id", "city_id", "is_active");

-- CreateIndex
CREATE INDEX "agent_coverages_agent_id_is_active_idx" ON "agent_coverages"("agent_id", "is_active");

-- CreateIndex
CREATE UNIQUE INDEX "document_templates_code_key" ON "document_templates"("code");

-- CreateIndex
CREATE INDEX "document_templates_document_type_is_active_idx" ON "document_templates"("document_type", "is_active");

-- CreateIndex
CREATE UNIQUE INDEX "notification_templates_code_key" ON "notification_templates"("code");

-- CreateIndex
CREATE INDEX "notification_templates_event_type_is_active_idx" ON "notification_templates"("event_type", "is_active");

-- AddForeignKey
ALTER TABLE "customers" ADD CONSTRAINT "customers_country_id_fkey" FOREIGN KEY ("country_id") REFERENCES "countries"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "customers" ADD CONSTRAINT "customers_state_id_fkey" FOREIGN KEY ("state_id") REFERENCES "states"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "customers" ADD CONSTRAINT "customers_city_id_fkey" FOREIGN KEY ("city_id") REFERENCES "cities"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "customers" ADD CONSTRAINT "customers_default_currency_id_fkey" FOREIGN KEY ("default_currency_id") REFERENCES "currencies"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "customers" ADD CONSTRAINT "customers_created_by_id_fkey" FOREIGN KEY ("created_by_id") REFERENCES "users"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "customer_credit_profiles" ADD CONSTRAINT "customer_credit_profiles_customer_id_fkey" FOREIGN KEY ("customer_id") REFERENCES "customers"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "customer_credit_profiles" ADD CONSTRAINT "customer_credit_profiles_currency_id_fkey" FOREIGN KEY ("currency_id") REFERENCES "currencies"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "customer_credit_profiles" ADD CONSTRAINT "customer_credit_profiles_hold_by_id_fkey" FOREIGN KEY ("hold_by_id") REFERENCES "users"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "customer_credit_profiles" ADD CONSTRAINT "customer_credit_profiles_released_by_id_fkey" FOREIGN KEY ("released_by_id") REFERENCES "users"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "customer_credit_profiles" ADD CONSTRAINT "customer_credit_profiles_updated_by_id_fkey" FOREIGN KEY ("updated_by_id") REFERENCES "users"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "vendors" ADD CONSTRAINT "vendors_country_id_fkey" FOREIGN KEY ("country_id") REFERENCES "countries"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "vendors" ADD CONSTRAINT "vendors_state_id_fkey" FOREIGN KEY ("state_id") REFERENCES "states"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "vendors" ADD CONSTRAINT "vendors_city_id_fkey" FOREIGN KEY ("city_id") REFERENCES "cities"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "vendors" ADD CONSTRAINT "vendors_default_currency_id_fkey" FOREIGN KEY ("default_currency_id") REFERENCES "currencies"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "vendors" ADD CONSTRAINT "vendors_created_by_id_fkey" FOREIGN KEY ("created_by_id") REFERENCES "users"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "vendor_rate_cards" ADD CONSTRAINT "vendor_rate_cards_vendor_id_fkey" FOREIGN KEY ("vendor_id") REFERENCES "vendors"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "vendor_rate_cards" ADD CONSTRAINT "vendor_rate_cards_charge_code_id_fkey" FOREIGN KEY ("charge_code_id") REFERENCES "charge_codes"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "vendor_rate_cards" ADD CONSTRAINT "vendor_rate_cards_currency_id_fkey" FOREIGN KEY ("currency_id") REFERENCES "currencies"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "vendor_rate_cards" ADD CONSTRAINT "vendor_rate_cards_origin_port_id_fkey" FOREIGN KEY ("origin_port_id") REFERENCES "ports"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "vendor_rate_cards" ADD CONSTRAINT "vendor_rate_cards_destination_port_id_fkey" FOREIGN KEY ("destination_port_id") REFERENCES "ports"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "vendor_rate_cards" ADD CONSTRAINT "vendor_rate_cards_container_type_id_fkey" FOREIGN KEY ("container_type_id") REFERENCES "container_types"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "vendor_rate_cards" ADD CONSTRAINT "vendor_rate_cards_created_by_id_fkey" FOREIGN KEY ("created_by_id") REFERENCES "users"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "agents" ADD CONSTRAINT "agents_created_by_id_fkey" FOREIGN KEY ("created_by_id") REFERENCES "users"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "agent_emails" ADD CONSTRAINT "agent_emails_agent_id_fkey" FOREIGN KEY ("agent_id") REFERENCES "agents"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "agent_coverages" ADD CONSTRAINT "agent_coverages_agent_id_fkey" FOREIGN KEY ("agent_id") REFERENCES "agents"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "agent_coverages" ADD CONSTRAINT "agent_coverages_country_id_fkey" FOREIGN KEY ("country_id") REFERENCES "countries"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "agent_coverages" ADD CONSTRAINT "agent_coverages_state_id_fkey" FOREIGN KEY ("state_id") REFERENCES "states"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "agent_coverages" ADD CONSTRAINT "agent_coverages_city_id_fkey" FOREIGN KEY ("city_id") REFERENCES "cities"("id") ON DELETE RESTRICT ON UPDATE CASCADE;


-- PostgreSQL-specific integrity constraints (not expressible in Prisma schema)
ALTER TABLE "customers"
  ADD CONSTRAINT "chk_customers_payment_terms_non_negative"
  CHECK ("payment_terms_days" IS NULL OR "payment_terms_days" >= 0);

ALTER TABLE "customers"
  ADD CONSTRAINT "chk_customers_city_requires_state"
  CHECK ("city_id" IS NULL OR "state_id" IS NOT NULL);

ALTER TABLE "customer_credit_profiles"
  ADD CONSTRAINT "chk_customer_credit_profiles_limit_non_negative"
  CHECK ("credit_limit" >= 0);

ALTER TABLE "customer_credit_profiles"
  ADD CONSTRAINT "chk_customer_credit_profiles_payment_terms_non_negative"
  CHECK ("payment_terms_days" IS NULL OR "payment_terms_days" >= 0);

ALTER TABLE "vendors"
  ADD CONSTRAINT "chk_vendors_payment_terms_non_negative"
  CHECK ("payment_terms_days" IS NULL OR "payment_terms_days" >= 0);

ALTER TABLE "vendors"
  ADD CONSTRAINT "chk_vendors_city_requires_state"
  CHECK ("city_id" IS NULL OR "state_id" IS NOT NULL);

ALTER TABLE "vendor_rate_cards"
  ADD CONSTRAINT "chk_vendor_rate_cards_rate_non_negative"
  CHECK ("rate" >= 0);

ALTER TABLE "vendor_rate_cards"
  ADD CONSTRAINT "chk_vendor_rate_cards_valid_range"
  CHECK ("valid_to" IS NULL OR "valid_to" >= "valid_from");

CREATE UNIQUE INDEX "uq_agent_emails_single_primary"
  ON "agent_emails"("agent_id")
  WHERE "is_primary" = true AND "is_active" = true;

ALTER TABLE "agent_coverages"
  ADD CONSTRAINT "chk_agent_coverages_city_requires_state"
  CHECK ("city_id" IS NULL OR "state_id" IS NOT NULL);

CREATE UNIQUE INDEX "uq_agent_coverages_location"
  ON "agent_coverages"("agent_id", "country_id", "state_id", "city_id")
  NULLS NOT DISTINCT;
