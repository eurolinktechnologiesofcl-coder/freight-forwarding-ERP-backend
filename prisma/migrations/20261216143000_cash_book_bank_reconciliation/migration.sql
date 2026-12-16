-- CreateEnum
CREATE TYPE "CashBookEntryType" AS ENUM (
  'CASH_RECEIPT',
  'BANK_RECEIPT',
  'CASH_PAYMENT',
  'BANK_PAYMENT',
  'PDC_RECEIPT',
  'PDC_PAYMENT'
);

CREATE TYPE "CashBookStatus" AS ENUM (
  'DRAFT',
  'POSTED',
  'CONFIRMED',
  'CANCELLED',
  'REVERSED'
);

CREATE TYPE "BankReconciliationStatus" AS ENUM (
  'DRAFT',
  'COMPLETED'
);

-- CreateTable: cash_book_entries
CREATE TABLE "cash_book_entries" (
    "id" UUID NOT NULL DEFAULT gen_random_uuid(),
    "entry_number" VARCHAR(40) NOT NULL,
    "entry_type" "CashBookEntryType" NOT NULL,
    "status" "CashBookStatus" NOT NULL DEFAULT 'DRAFT',
    "entry_date" DATE NOT NULL,
    "value_date" DATE,
    "cheque_no" VARCHAR(80),
    "bank_name" VARCHAR(150),
    "cash_or_bank_gl_account_id" UUID NOT NULL,
    "offset_gl_account_id" UUID NOT NULL,
    "job_id" UUID,
    "requisition_ref" VARCHAR(100),
    "customer_id" UUID,
    "vendor_id" UUID,
    "currency_id" UUID NOT NULL,
    "base_currency_id" UUID NOT NULL,
    "exchange_rate" DECIMAL(18,6) NOT NULL DEFAULT 1,
    "amount" DECIMAL(20,6) NOT NULL,
    "amount_base" DECIMAL(20,6) NOT NULL,
    "reference_no" VARCHAR(100),
    "remarks" TEXT,
    "journal_entry_id" UUID,
    "reversal_journal_entry_id" UUID,
    "created_by_id" UUID,
    "posted_by_id" UUID,
    "posted_at" TIMESTAMP(3),
    "confirmed_by_id" UUID,
    "confirmed_at" TIMESTAMP(3),
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "cash_book_entries_pkey" PRIMARY KEY ("id")
);

CREATE UNIQUE INDEX "cash_book_entries_entry_number_key" ON "cash_book_entries"("entry_number");
CREATE INDEX "cash_book_entries_entry_type_status_idx" ON "cash_book_entries"("entry_type", "status");
CREATE INDEX "cash_book_entries_entry_date_idx" ON "cash_book_entries"("entry_date");
CREATE INDEX "cash_book_entries_job_id_idx" ON "cash_book_entries"("job_id");

ALTER TABLE "cash_book_entries"
  ADD CONSTRAINT "cash_book_entries_cash_or_bank_gl_account_id_fkey"
  FOREIGN KEY ("cash_or_bank_gl_account_id") REFERENCES "chart_of_accounts"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

ALTER TABLE "cash_book_entries"
  ADD CONSTRAINT "cash_book_entries_offset_gl_account_id_fkey"
  FOREIGN KEY ("offset_gl_account_id") REFERENCES "chart_of_accounts"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- CreateTable: bank_reconciliations
CREATE TABLE "bank_reconciliations" (
    "id" UUID NOT NULL DEFAULT gen_random_uuid(),
    "reconciliation_no" VARCHAR(40) NOT NULL,
    "bank_gl_account_id" UUID NOT NULL,
    "statement_date" DATE NOT NULL,
    "statement_closing_balance" DECIMAL(20,4) NOT NULL,
    "book_balance" DECIMAL(20,4) NOT NULL DEFAULT 0,
    "difference" DECIMAL(20,4) NOT NULL DEFAULT 0,
    "status" "BankReconciliationStatus" NOT NULL DEFAULT 'DRAFT',
    "notes" TEXT,
    "created_by_id" UUID,
    "completed_by_id" UUID,
    "completed_at" TIMESTAMP(3),
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "bank_reconciliations_pkey" PRIMARY KEY ("id")
);

CREATE UNIQUE INDEX "bank_reconciliations_reconciliation_no_key" ON "bank_reconciliations"("reconciliation_no");
CREATE INDEX "bank_reconciliations_bank_gl_account_id_status_idx" ON "bank_reconciliations"("bank_gl_account_id", "status");

ALTER TABLE "bank_reconciliations"
  ADD CONSTRAINT "bank_reconciliations_bank_gl_account_id_fkey"
  FOREIGN KEY ("bank_gl_account_id") REFERENCES "chart_of_accounts"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- CreateTable: bank_reconciliation_lines
CREATE TABLE "bank_reconciliation_lines" (
    "id" UUID NOT NULL DEFAULT gen_random_uuid(),
    "reconciliation_id" UUID NOT NULL,
    "journal_entry_line_id" UUID,
    "transaction_date" DATE NOT NULL,
    "reference_no" VARCHAR(100),
    "description" TEXT,
    "amount" DECIMAL(20,4) NOT NULL,
    "is_cleared" BOOLEAN NOT NULL DEFAULT false,
    "cleared_at" TIMESTAMP(3),
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "bank_reconciliation_lines_pkey" PRIMARY KEY ("id")
);

CREATE INDEX "bank_reconciliation_lines_reconciliation_id_idx" ON "bank_reconciliation_lines"("reconciliation_id");

ALTER TABLE "bank_reconciliation_lines"
  ADD CONSTRAINT "bank_reconciliation_lines_reconciliation_id_fkey"
  FOREIGN KEY ("reconciliation_id") REFERENCES "bank_reconciliations"("id") ON DELETE CASCADE ON UPDATE CASCADE;
