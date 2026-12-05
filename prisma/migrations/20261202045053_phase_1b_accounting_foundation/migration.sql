-- CreateEnum
CREATE TYPE "AccountType" AS ENUM ('ASSET', 'LIABILITY', 'EQUITY', 'REVENUE', 'EXPENSE');

-- CreateEnum
CREATE TYPE "FiscalYearStatus" AS ENUM ('OPEN', 'CLOSED');

-- CreateEnum
CREATE TYPE "AccountingPeriodStatus" AS ENUM ('OPEN', 'CLOSED');

-- AlterTable
ALTER TABLE "charge_codes" ADD COLUMN     "cost_account_id" UUID,
ADD COLUMN     "revenue_account_id" UUID;

-- AlterTable
ALTER TABLE "tax_types" ADD COLUMN     "ledger_account_id" UUID;

-- CreateTable
CREATE TABLE "chart_of_accounts" (
    "id" UUID NOT NULL,
    "account_code" VARCHAR(30) NOT NULL,
    "name" VARCHAR(150) NOT NULL,
    "account_type" "AccountType" NOT NULL,
    "parent_id" UUID,
    "is_posting" BOOLEAN NOT NULL DEFAULT true,
    "is_active" BOOLEAN NOT NULL DEFAULT true,
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "chart_of_accounts_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "accounting_configs" (
    "id" UUID NOT NULL,
    "base_currency_id" UUID NOT NULL,
    "fiscal_year_start_month" INTEGER,
    "ar_control_account_id" UUID,
    "ap_control_account_id" UUID,
    "fx_gain_loss_account_id" UUID,
    "retained_earnings_account_id" UUID,
    "is_active" BOOLEAN NOT NULL DEFAULT true,
    "effective_from" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "effective_to" TIMESTAMP(3),
    "updated_by_id" UUID,
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "accounting_configs_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "fiscal_years" (
    "id" UUID NOT NULL,
    "code" VARCHAR(30) NOT NULL,
    "name" VARCHAR(120) NOT NULL,
    "start_date" DATE NOT NULL,
    "end_date" DATE NOT NULL,
    "status" "FiscalYearStatus" NOT NULL DEFAULT 'OPEN',
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "fiscal_years_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "accounting_periods" (
    "id" UUID NOT NULL,
    "fiscal_year_id" UUID NOT NULL,
    "period_code" VARCHAR(30) NOT NULL,
    "name" VARCHAR(120) NOT NULL,
    "start_date" DATE NOT NULL,
    "end_date" DATE NOT NULL,
    "status" "AccountingPeriodStatus" NOT NULL DEFAULT 'OPEN',
    "closed_by_id" UUID,
    "closed_at" TIMESTAMP(3),
    "reopened_by_id" UUID,
    "reopened_at" TIMESTAMP(3),
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "accounting_periods_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE UNIQUE INDEX "chart_of_accounts_account_code_key" ON "chart_of_accounts"("account_code");

-- CreateIndex
CREATE INDEX "chart_of_accounts_account_type_is_active_idx" ON "chart_of_accounts"("account_type", "is_active");

-- CreateIndex
CREATE INDEX "chart_of_accounts_parent_id_idx" ON "chart_of_accounts"("parent_id");

-- CreateIndex
CREATE INDEX "chart_of_accounts_is_posting_is_active_idx" ON "chart_of_accounts"("is_posting", "is_active");

-- CreateIndex
CREATE INDEX "accounting_configs_is_active_idx" ON "accounting_configs"("is_active");

-- CreateIndex
CREATE UNIQUE INDEX "fiscal_years_code_key" ON "fiscal_years"("code");

-- CreateIndex
CREATE INDEX "fiscal_years_status_idx" ON "fiscal_years"("status");

-- CreateIndex
CREATE INDEX "fiscal_years_start_date_end_date_idx" ON "fiscal_years"("start_date", "end_date");

-- CreateIndex
CREATE UNIQUE INDEX "accounting_periods_period_code_key" ON "accounting_periods"("period_code");

-- CreateIndex
CREATE INDEX "accounting_periods_fiscal_year_id_status_idx" ON "accounting_periods"("fiscal_year_id", "status");

-- CreateIndex
CREATE INDEX "accounting_periods_start_date_end_date_idx" ON "accounting_periods"("start_date", "end_date");

-- CreateIndex
CREATE UNIQUE INDEX "accounting_periods_fiscal_year_id_name_key" ON "accounting_periods"("fiscal_year_id", "name");

-- AddForeignKey
ALTER TABLE "tax_types" ADD CONSTRAINT "tax_types_ledger_account_id_fkey" FOREIGN KEY ("ledger_account_id") REFERENCES "chart_of_accounts"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "charge_codes" ADD CONSTRAINT "charge_codes_revenue_account_id_fkey" FOREIGN KEY ("revenue_account_id") REFERENCES "chart_of_accounts"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "charge_codes" ADD CONSTRAINT "charge_codes_cost_account_id_fkey" FOREIGN KEY ("cost_account_id") REFERENCES "chart_of_accounts"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "chart_of_accounts" ADD CONSTRAINT "chart_of_accounts_parent_id_fkey" FOREIGN KEY ("parent_id") REFERENCES "chart_of_accounts"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "accounting_configs" ADD CONSTRAINT "accounting_configs_base_currency_id_fkey" FOREIGN KEY ("base_currency_id") REFERENCES "currencies"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "accounting_configs" ADD CONSTRAINT "accounting_configs_ar_control_account_id_fkey" FOREIGN KEY ("ar_control_account_id") REFERENCES "chart_of_accounts"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "accounting_configs" ADD CONSTRAINT "accounting_configs_ap_control_account_id_fkey" FOREIGN KEY ("ap_control_account_id") REFERENCES "chart_of_accounts"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "accounting_configs" ADD CONSTRAINT "accounting_configs_fx_gain_loss_account_id_fkey" FOREIGN KEY ("fx_gain_loss_account_id") REFERENCES "chart_of_accounts"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "accounting_configs" ADD CONSTRAINT "accounting_configs_retained_earnings_account_id_fkey" FOREIGN KEY ("retained_earnings_account_id") REFERENCES "chart_of_accounts"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "accounting_configs" ADD CONSTRAINT "accounting_configs_updated_by_id_fkey" FOREIGN KEY ("updated_by_id") REFERENCES "users"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "accounting_periods" ADD CONSTRAINT "accounting_periods_fiscal_year_id_fkey" FOREIGN KEY ("fiscal_year_id") REFERENCES "fiscal_years"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "accounting_periods" ADD CONSTRAINT "accounting_periods_closed_by_id_fkey" FOREIGN KEY ("closed_by_id") REFERENCES "users"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "accounting_periods" ADD CONSTRAINT "accounting_periods_reopened_by_id_fkey" FOREIGN KEY ("reopened_by_id") REFERENCES "users"("id") ON DELETE SET NULL ON UPDATE CASCADE;


-- PostgreSQL-specific integrity constraints (not expressible in Prisma schema)
ALTER TABLE "chart_of_accounts"
  ADD CONSTRAINT "chk_chart_of_accounts_no_self_parent"
  CHECK ("parent_id" IS NULL OR "parent_id" <> "id");

CREATE UNIQUE INDEX "uq_accounting_configs_single_active"
  ON "accounting_configs"("is_active")
  WHERE "is_active" = true;

ALTER TABLE "accounting_configs"
  ADD CONSTRAINT "chk_accounting_configs_start_month"
  CHECK ("fiscal_year_start_month" IS NULL OR ("fiscal_year_start_month" >= 1 AND "fiscal_year_start_month" <= 12));

ALTER TABLE "accounting_configs"
  ADD CONSTRAINT "chk_accounting_configs_effective_range"
  CHECK ("effective_to" IS NULL OR "effective_to" > "effective_from");

ALTER TABLE "fiscal_years"
  ADD CONSTRAINT "chk_fiscal_years_date_range"
  CHECK ("end_date" > "start_date");

ALTER TABLE "fiscal_years"
  ADD CONSTRAINT "excl_fiscal_years_no_overlap"
  EXCLUDE USING gist (daterange("start_date", "end_date", '[]') WITH &&);

ALTER TABLE "accounting_periods"
  ADD CONSTRAINT "chk_accounting_periods_date_range"
  CHECK ("end_date" >= "start_date");

ALTER TABLE "accounting_periods"
  ADD CONSTRAINT "excl_accounting_periods_no_overlap"
  EXCLUDE USING gist (daterange("start_date", "end_date", '[]') WITH &&);
