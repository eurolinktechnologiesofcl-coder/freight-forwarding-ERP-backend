-- CreateTable
CREATE TABLE "vendor_currencies" (
    "id" UUID NOT NULL,
    "vendor_id" UUID NOT NULL,
    "currency_id" UUID NOT NULL,
    "is_default" BOOLEAN NOT NULL DEFAULT false,
    "is_active" BOOLEAN NOT NULL DEFAULT true,
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "vendor_currencies_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE INDEX "vendor_currencies_vendor_id_is_active_idx" ON "vendor_currencies"("vendor_id", "is_active");

-- CreateIndex
CREATE INDEX "vendor_currencies_currency_id_idx" ON "vendor_currencies"("currency_id");

-- CreateIndex
CREATE UNIQUE INDEX "vendor_currencies_vendor_id_currency_id_key" ON "vendor_currencies"("vendor_id", "currency_id");

-- AddForeignKey
ALTER TABLE "vendor_currencies" ADD CONSTRAINT "vendor_currencies_vendor_id_fkey" FOREIGN KEY ("vendor_id") REFERENCES "vendors"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "vendor_currencies" ADD CONSTRAINT "vendor_currencies_currency_id_fkey" FOREIGN KEY ("currency_id") REFERENCES "currencies"("id") ON DELETE RESTRICT ON UPDATE CASCADE;


-- PostgreSQL-specific integrity constraints (not expressible in Prisma schema)
CREATE UNIQUE INDEX "uq_vendor_currencies_single_default"
  ON "vendor_currencies"("vendor_id")
  WHERE "is_default" = true AND "is_active" = true;

ALTER TABLE "customers"
  ADD CONSTRAINT "chk_customers_state_requires_country"
  CHECK ("state_id" IS NULL OR "country_id" IS NOT NULL);

ALTER TABLE "vendors"
  ADD CONSTRAINT "chk_vendors_state_requires_country"
  CHECK ("state_id" IS NULL OR "country_id" IS NOT NULL);

CREATE UNIQUE INDEX "uq_agent_emails_agent_lower_email"
  ON "agent_emails"("agent_id", LOWER("email"));
