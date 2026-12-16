-- CreateEnum
CREATE TYPE "OpeningBalanceType" AS ENUM ('CASHBOOK', 'AR', 'AP');
CREATE TYPE "OpeningBalanceStatus" AS ENUM ('DRAFT', 'POSTED', 'REVERSED');
CREATE TYPE "OpeningBalanceDirection" AS ENUM ('DEBIT', 'CREDIT');

-- CreateTable: opening_balances
CREATE TABLE "opening_balances" (
    "id" UUID NOT NULL DEFAULT gen_random_uuid(),
    "entry_number" VARCHAR(40) NOT NULL,
    "balance_type" "OpeningBalanceType" NOT NULL,
    "status" "OpeningBalanceStatus" NOT NULL DEFAULT 'DRAFT',
    "as_of_date" DATE NOT NULL,
    "due_date" DATE,
    "gl_account_id" UUID NOT NULL,
    "offset_account_id" UUID NOT NULL,
    "customer_id" UUID,
    "vendor_id" UUID,
    "reference_no" VARCHAR(100),
    "direction" "OpeningBalanceDirection" NOT NULL DEFAULT 'DEBIT',
    "currency_id" UUID NOT NULL,
    "base_currency_id" UUID NOT NULL,
    "exchange_rate" DECIMAL(18,6) NOT NULL DEFAULT 1,
    "amount" DECIMAL(20,6) NOT NULL,
    "amount_base" DECIMAL(20,6) NOT NULL,
    "notes" TEXT,
    "journal_entry_id" UUID,
    "reversal_journal_entry_id" UUID,
    "created_by_id" UUID,
    "posted_by_id" UUID,
    "posted_at" TIMESTAMP(3),
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "opening_balances_pkey" PRIMARY KEY ("id")
);

CREATE UNIQUE INDEX "opening_balances_entry_number_key" ON "opening_balances"("entry_number");
CREATE INDEX "opening_balances_balance_type_status_idx" ON "opening_balances"("balance_type", "status");
CREATE INDEX "opening_balances_as_of_date_idx" ON "opening_balances"("as_of_date");

ALTER TABLE "opening_balances"
  ADD CONSTRAINT "opening_balances_gl_account_id_fkey"
  FOREIGN KEY ("gl_account_id") REFERENCES "chart_of_accounts"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

ALTER TABLE "opening_balances"
  ADD CONSTRAINT "opening_balances_offset_account_id_fkey"
  FOREIGN KEY ("offset_account_id") REFERENCES "chart_of_accounts"("id") ON DELETE RESTRICT ON UPDATE CASCADE;
