-- Phase 3B.2-E2: Accounts Payable (AP) Schema, Constraints, FX-Line & Approval Integration
BEGIN;

-- =============================================================================
-- 1. New AP Enums
-- =============================================================================
CREATE TYPE "ApBillStatus" AS ENUM (
  'DRAFT',
  'PENDING_APPROVAL',
  'APPROVED',
  'POSTED',
  'VOIDED',
  'REVERSED'
);

CREATE TYPE "ApBillMatchStatus" AS ENUM (
  'UNMATCHED',
  'MATCHED',
  'MISMATCHED',
  'OVERRIDDEN'
);

CREATE TYPE "ApPaymentStatus" AS ENUM (
  'DRAFT',
  'PENDING_APPROVAL',
  'APPROVED',
  'POSTED',
  'VOIDED',
  'REVERSED'
);

CREATE TYPE "ApPaymentMethod" AS ENUM (
  'BANK_TRANSFER',
  'WIRE',
  'CHEQUE',
  'CASH',
  'OTHER'
);

CREATE TYPE "ApAllocationStatus" AS ENUM (
  'ACTIVE',
  'CANCELLED',
  'REVERSED'
);

CREATE TYPE "ApPaymentBatchStatus" AS ENUM (
  'DRAFT',
  'PENDING_APPROVAL',
  'APPROVED',
  'PROCESSING',
  'AWAITING_APPROVAL',
  'COMPLETED',
  'PARTIALLY_FAILED',
  'FAILED',
  'CANCELLED'
);

CREATE TYPE "ApPaymentBatchItemStatus" AS ENUM (
  'PENDING',
  'GENERATED',
  'PENDING_APPROVAL',
  'APPROVED',
  'POSTED',
  'FAILED'
);

-- =============================================================================
-- 2. Journal Entry Lines: is_fx_settlement_line + Constraints + Triggers
-- =============================================================================
ALTER TABLE "journal_entry_lines"
  ADD COLUMN "is_fx_settlement_line" BOOLEAN NOT NULL DEFAULT false;

ALTER TABLE "journal_entry_lines"
  DROP CONSTRAINT "chk_jel_single_side_and_rounding";

ALTER TABLE "journal_entry_lines"
  ADD CONSTRAINT "chk_jel_single_side_and_rounding"
  CHECK (
    (
      "is_rounding_adjustment" = false
      AND "is_fx_settlement_line" = false
      AND (
        ("debit_amount" > 0 AND "credit_amount" = 0 AND "credit_base" = 0)
        OR ("credit_amount" > 0 AND "debit_amount" = 0 AND "debit_base" = 0)
      )
    )
    OR
    (
      "is_rounding_adjustment" = true
      AND "is_fx_settlement_line" = false
      AND "debit_amount" = 0 AND "credit_amount" = 0
      AND (
        ("debit_base" > 0 AND "credit_base" = 0)
        OR ("credit_base" > 0 AND "debit_base" = 0)
      )
    )
    OR
    (
      "is_fx_settlement_line" = true
      AND "is_rounding_adjustment" = false
      AND "debit_amount" = 0 AND "credit_amount" = 0
      AND (
        ("debit_base" > 0 AND "credit_base" = 0)
        OR ("credit_base" > 0 AND "debit_base" = 0)
      )
    )
  );

-- Update fn_validate_reversal_pair to preserve is_fx_settlement_line
CREATE OR REPLACE FUNCTION "fn_validate_reversal_pair"(rev_id UUID, orig_id UUID)
RETURNS VOID
LANGUAGE plpgsql
AS $$
DECLARE
  rev_je RECORD;
  orig_je RECORD;
  rev_count INTEGER;
  orig_count INTEGER;
  null_ref_count INTEGER;
  mismatch_count INTEGER;
BEGIN
  SELECT * INTO rev_je FROM "journal_entries" WHERE "id" = rev_id;
  SELECT * INTO orig_je FROM "journal_entries" WHERE "id" = orig_id;

  IF rev_je."id" IS NULL OR orig_je."id" IS NULL THEN
    RAISE EXCEPTION 'Reversal pair references missing journal entry'
      USING ERRCODE = '23514';
  END IF;

  IF orig_je."source_type" = 'REVERSAL' THEN
    RAISE EXCEPTION 'Cannot reverse a reversal journal entry (%). Reversal chains are prohibited', orig_id
      USING ERRCODE = '23514';
  END IF;

  IF rev_je."source_type" <> 'REVERSAL' OR rev_je."status" <> 'POSTED' THEN
    RAISE EXCEPTION 'Reversal journal (%) must have source_type=REVERSAL and status=POSTED', rev_id
      USING ERRCODE = '23514';
  END IF;

  IF orig_je."status" <> 'REVERSED' THEN
    RAISE EXCEPTION 'Original journal (%) must have status=REVERSED when reversal (%) is POSTED', orig_id, rev_id
      USING ERRCODE = '23514';
  END IF;

  IF rev_je."currency_id" <> orig_je."currency_id"
    OR rev_je."base_currency_id" <> orig_je."base_currency_id"
    OR rev_je."exchange_rate" <> orig_je."exchange_rate"
  THEN
    RAISE EXCEPTION 'Reversal (%) currency or exchange_rate snapshot does not match original (%)', rev_id, orig_id
      USING ERRCODE = '23514';
  END IF;

  SELECT COUNT(*), COUNT(*) FILTER (WHERE "reversed_line_id" IS NULL)
    INTO rev_count, null_ref_count
  FROM "journal_entry_lines"
  WHERE "journal_entry_id" = rev_id;

  SELECT COUNT(*) INTO orig_count
  FROM "journal_entry_lines"
  WHERE "journal_entry_id" = orig_id;

  IF null_ref_count > 0 THEN
    RAISE EXCEPTION 'All lines of reversal journal (%) must reference reversed_line_id', rev_id
      USING ERRCODE = '23514';
  END IF;

  IF rev_count <> orig_count THEN
    RAISE EXCEPTION 'Reversal (%) line count (%) does not match original (%) line count (%)', rev_id, rev_count, orig_id, orig_count
      USING ERRCODE = '23514';
  END IF;

  SELECT COUNT(*) INTO mismatch_count
  FROM "journal_entry_lines" rl
  LEFT JOIN "journal_entry_lines" ol
    ON ol."id" = rl."reversed_line_id"
   AND ol."journal_entry_id" = orig_id
  WHERE rl."journal_entry_id" = rev_id
    AND (
      ol."id" IS NULL
      OR rl."account_id" <> ol."account_id"
      OR rl."debit_amount" <> ol."credit_amount"
      OR rl."credit_amount" <> ol."debit_amount"
      OR rl."debit_base" <> ol."credit_base"
      OR rl."credit_base" <> ol."debit_base"
      OR rl."is_rounding_adjustment" <> ol."is_rounding_adjustment"
      OR rl."is_fx_settlement_line" <> ol."is_fx_settlement_line"
      OR rl."job_id" IS DISTINCT FROM ol."job_id"
      OR rl."customer_id" IS DISTINCT FROM ol."customer_id"
      OR rl."vendor_id" IS DISTINCT FROM ol."vendor_id"
      OR rl."tax_type_id" IS DISTINCT FROM ol."tax_type_id"
      OR rl."charge_code_id" IS DISTINCT FROM ol."charge_code_id"
    );

  IF mismatch_count > 0 THEN
    RAISE EXCEPTION 'Reversal (%) lines do not exactly mirror original (%) lines', rev_id, orig_id
      USING ERRCODE = '23514';
  END IF;
END;
$$;

-- Update fn_journal_validate_at_commit:
-- 1) Exempt REVERSAL journals from matching current active_cfg.fx_gain_loss_account_id
--    (historical account mirroring is enforced by fn_validate_reversal_pair).
-- 2) Enforce source_type restriction and active fx_gain_loss_account_id for is_fx_settlement_line.
CREATE OR REPLACE FUNCTION "fn_journal_validate_at_commit"()
RETURNS TRIGGER
LANGUAGE plpgsql
AS $$
DECLARE
  target_je_id UUID;
  je RECORD;
  fy RECORD;
  ap RECORD;
  agg RECORD;
  active_cfg RECORD;
  invalid_acct_count INTEGER;
  invalid_rounding_count INTEGER;
  invalid_fx_count INTEGER;
  non_rev_ref_count INTEGER;
  rev_match RECORD;
  rev_post_count INTEGER;
BEGIN
  IF TG_TABLE_NAME = 'journal_entries' THEN
    target_je_id := NEW."id";
  ELSE
    target_je_id := COALESCE(NEW."journal_entry_id", OLD."journal_entry_id");
  END IF;

  SELECT * INTO je FROM "journal_entries" WHERE "id" = target_je_id;
  IF je."id" IS NULL OR je."status" NOT IN ('POSTED', 'REVERSED') THEN
    RETURN NULL;
  END IF;

  -- Fiscal year & accounting period validation
  SELECT "id", "status" INTO fy FROM "fiscal_years" WHERE "id" = je."fiscal_year_id";
  SELECT "id", "fiscal_year_id", "start_date", "end_date", "status" INTO ap
  FROM "accounting_periods"
  WHERE "id" = je."accounting_period_id";

  IF ap."id" IS NULL OR fy."id" IS NULL OR ap."fiscal_year_id" <> je."fiscal_year_id" THEN
    RAISE EXCEPTION 'Journal (%) references invalid fiscal year or accounting period', je."id"
      USING ERRCODE = '23514';
  END IF;

  IF je."posting_date" < ap."start_date" OR je."posting_date" > ap."end_date" THEN
    RAISE EXCEPTION 'Journal (%) posting_date (%) is outside accounting period (% to %)',
      je."id", je."posting_date", ap."start_date", ap."end_date"
      USING ERRCODE = '23514';
  END IF;

  IF je."status" = 'POSTED' AND (fy."status" <> 'OPEN' OR ap."status" <> 'OPEN') THEN
    RAISE EXCEPTION 'Cannot post journal (%) into closed fiscal year or accounting period', je."id"
      USING ERRCODE = '23514';
  END IF;

  -- Line aggregates & balance checks
  SELECT
    COUNT(*) AS line_count,
    COALESCE(SUM("debit_amount"), 0) AS sum_debit_amt,
    COALESCE(SUM("credit_amount"), 0) AS sum_credit_amt,
    COALESCE(SUM("debit_base"), 0) AS sum_debit_base,
    COALESCE(SUM("credit_base"), 0) AS sum_credit_base
  INTO agg
  FROM "journal_entry_lines"
  WHERE "journal_entry_id" = je."id";

  IF agg.line_count < 2 THEN
    RAISE EXCEPTION 'Posted journal (%) must contain at least 2 lines (found %)', je."id", agg.line_count
      USING ERRCODE = '23514';
  END IF;

  IF agg.sum_debit_amt <= 0 OR agg.sum_debit_amt <> agg.sum_credit_amt THEN
    RAISE EXCEPTION 'Journal (%) transaction currency debits (%) must be positive and equal credits (%)',
      je."id", agg.sum_debit_amt, agg.sum_credit_amt
      USING ERRCODE = '23514';
  END IF;

  IF agg.sum_debit_base < 0 OR agg.sum_debit_base <> agg.sum_credit_base THEN
    RAISE EXCEPTION 'Journal (%) base currency debits (%) must equal credits (%)',
      je."id", agg.sum_debit_base, agg.sum_credit_base
      USING ERRCODE = '23514';
  END IF;

  IF je."total_debit_base" <> agg.sum_debit_base OR je."total_credit_base" <> agg.sum_credit_base THEN
    RAISE EXCEPTION 'Journal (%) header base totals (%, %) do not match line totals (%, %)',
      je."id", je."total_debit_base", je."total_credit_base", agg.sum_debit_base, agg.sum_credit_base
      USING ERRCODE = '23514';
  END IF;

  -- Non-reversal lines cannot carry reversed_line_id
  IF je."source_type" <> 'REVERSAL' THEN
    SELECT COUNT(*) INTO non_rev_ref_count
    FROM "journal_entry_lines"
    WHERE "journal_entry_id" = je."id" AND "reversed_line_id" IS NOT NULL;

    IF non_rev_ref_count > 0 THEN
      RAISE EXCEPTION 'Non-reversal journal (%) lines cannot reference reversed_line_id', je."id"
        USING ERRCODE = '23514';
    END IF;
  END IF;

  -- FX settlement lines are restricted to permitted system journal sources
  IF EXISTS (
    SELECT 1 FROM "journal_entry_lines"
    WHERE "journal_entry_id" = je."id" AND "is_fx_settlement_line" = true
  ) THEN
    IF je."source_type" NOT IN ('AP_PAYMENT', 'AR_RECEIPT', 'REVERSAL') THEN
      RAISE EXCEPTION 'FX settlement lines on journal (%) are only permitted for AP_PAYMENT, AR_RECEIPT, or REVERSAL source types (found %)',
        je."id", je."source_type"
        USING ERRCODE = '23514';
    END IF;
  END IF;

  -- Original (non-REVERSAL) rounding and FX settlement lines must use active AccountingConfig.fx_gain_loss_account_id
  IF je."source_type" <> 'REVERSAL' AND EXISTS (
    SELECT 1 FROM "journal_entry_lines"
    WHERE "journal_entry_id" = je."id"
      AND ("is_rounding_adjustment" = true OR "is_fx_settlement_line" = true)
  ) THEN
    SELECT "fx_gain_loss_account_id" INTO active_cfg
    FROM "accounting_configs"
    WHERE "is_active" = true
    LIMIT 1;

    IF active_cfg."fx_gain_loss_account_id" IS NULL THEN
      RAISE EXCEPTION 'Rounding or FX settlement adjustment requires an active accounting configuration with fx_gain_loss_account_id'
        USING ERRCODE = '23514';
    END IF;

    SELECT COUNT(*) INTO invalid_rounding_count
    FROM "journal_entry_lines"
    WHERE "journal_entry_id" = je."id"
      AND "is_rounding_adjustment" = true
      AND "account_id" <> active_cfg."fx_gain_loss_account_id";

    IF invalid_rounding_count > 0 THEN
      RAISE EXCEPTION 'Rounding adjustment lines on journal (%) must post to fx_gain_loss_account_id', je."id"
        USING ERRCODE = '23514';
    END IF;

    SELECT COUNT(*) INTO invalid_fx_count
    FROM "journal_entry_lines"
    WHERE "journal_entry_id" = je."id"
      AND "is_fx_settlement_line" = true
      AND "account_id" <> active_cfg."fx_gain_loss_account_id";

    IF invalid_fx_count > 0 THEN
      RAISE EXCEPTION 'FX settlement lines on journal (%) must post to fx_gain_loss_account_id', je."id"
        USING ERRCODE = '23514';
    END IF;
  END IF;

  -- Account posting & active checks
  IF je."source_type" <> 'REVERSAL' AND je."status" = 'POSTED' THEN
    SELECT COUNT(*) INTO invalid_acct_count
    FROM "journal_entry_lines" l
    JOIN "chart_of_accounts" coa ON coa."id" = l."account_id"
    WHERE l."journal_entry_id" = je."id"
      AND (coa."is_posting" = false OR coa."is_active" = false);

    IF invalid_acct_count > 0 THEN
      RAISE EXCEPTION 'Posted journal (%) references inactive or non-posting ledger account', je."id"
        USING ERRCODE = '23514';
    END IF;
  ELSE
    SELECT COUNT(*) INTO invalid_acct_count
    FROM "journal_entry_lines" l
    JOIN "chart_of_accounts" coa ON coa."id" = l."account_id"
    WHERE l."journal_entry_id" = je."id"
      AND coa."is_posting" = false;

    IF invalid_acct_count > 0 THEN
      RAISE EXCEPTION 'Journal (%) references non-posting ledger account', je."id"
        USING ERRCODE = '23514';
    END IF;
  END IF;

  -- Bidirectional reversal integrity
  IF je."source_type" = 'REVERSAL' AND je."status" = 'POSTED' THEN
    PERFORM "fn_validate_reversal_pair"(je."id", je."reversed_entry_id");
  END IF;

  IF je."status" = 'REVERSED' THEN
    IF je."source_type" = 'REVERSAL' THEN
      RAISE EXCEPTION 'A reversal journal (%) cannot be marked REVERSED', je."id"
        USING ERRCODE = '23514';
    END IF;

    SELECT COUNT(*) INTO rev_post_count
    FROM "journal_entries"
    WHERE "reversed_entry_id" = je."id"
      AND "source_type" = 'REVERSAL'
      AND "status" = 'POSTED';

    IF rev_post_count <> 1 THEN
      RAISE EXCEPTION 'Reversed journal (%) must have exactly one POSTED reversal (found %)', je."id", rev_post_count
        USING ERRCODE = '23514';
    END IF;

    SELECT "id" INTO rev_match
    FROM "journal_entries"
    WHERE "reversed_entry_id" = je."id"
      AND "source_type" = 'REVERSAL'
      AND "status" = 'POSTED'
    LIMIT 1;

    PERFORM "fn_validate_reversal_pair"(rev_match."id", je."id");
  END IF;

  RETURN NULL;
END;
$$;

-- =============================================================================
-- 3. AP Tables, Foreign Keys, Composite FKs, Indexes & Check Constraints
-- =============================================================================
CREATE TABLE "ap_bills" (
  "id" UUID NOT NULL DEFAULT gen_random_uuid(),
  "bill_number" VARCHAR(40),
  "vendor_id" UUID NOT NULL,
  "vendor_invoice_number" VARCHAR(80) NOT NULL,
  "normalized_invoice_key" VARCHAR(80) NOT NULL,
  "invoice_date" DATE NOT NULL,
  "due_date" DATE,
  "posting_date" DATE,
  "currency_id" UUID NOT NULL,
  "base_currency_id" UUID NOT NULL,
  "exchange_rate" DECIMAL(18, 6) NOT NULL,
  "job_id" UUID,
  "subtotal_amount" DECIMAL(20, 6) NOT NULL,
  "tax_amount" DECIMAL(20, 6) NOT NULL DEFAULT 0,
  "total_amount" DECIMAL(20, 6) NOT NULL,
  "subtotal_base" DECIMAL(20, 6) NOT NULL,
  "tax_base" DECIMAL(20, 6) NOT NULL DEFAULT 0,
  "rounding_base" DECIMAL(20, 6) NOT NULL DEFAULT 0,
  "total_base" DECIMAL(20, 6) NOT NULL,
  "status" "ApBillStatus" NOT NULL DEFAULT 'DRAFT',
  "match_status" "ApBillMatchStatus" NOT NULL DEFAULT 'UNMATCHED',
  "match_notes" TEXT,
  "journal_entry_id" UUID,
  "reversal_journal_entry_id" UUID,
  "submitted_by_id" UUID,
  "submitted_at" TIMESTAMP(3),
  "approved_by_id" UUID,
  "approved_at" TIMESTAMP(3),
  "posted_by_id" UUID,
  "posted_at" TIMESTAMP(3),
  "reversed_by_id" UUID,
  "reversed_at" TIMESTAMP(3),
  "reversal_reason" TEXT,
  "notes" TEXT,
  "created_by_id" UUID NOT NULL,
  "updated_by_id" UUID,
  "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "updated_at" TIMESTAMP(3) NOT NULL,

  CONSTRAINT "ap_bills_pkey" PRIMARY KEY ("id"),
  CONSTRAINT "ap_bills_vendor_id_fkey" FOREIGN KEY ("vendor_id") REFERENCES "vendors"("id") ON DELETE RESTRICT ON UPDATE CASCADE,
  CONSTRAINT "ap_bills_currency_id_fkey" FOREIGN KEY ("currency_id") REFERENCES "currencies"("id") ON DELETE RESTRICT ON UPDATE CASCADE,
  CONSTRAINT "ap_bills_base_currency_id_fkey" FOREIGN KEY ("base_currency_id") REFERENCES "currencies"("id") ON DELETE RESTRICT ON UPDATE CASCADE,
  CONSTRAINT "ap_bills_job_id_fkey" FOREIGN KEY ("job_id") REFERENCES "jobs"("id") ON DELETE RESTRICT ON UPDATE CASCADE,
  CONSTRAINT "ap_bills_journal_entry_id_fkey" FOREIGN KEY ("journal_entry_id") REFERENCES "journal_entries"("id") ON DELETE RESTRICT ON UPDATE CASCADE,
  CONSTRAINT "ap_bills_reversal_journal_entry_id_fkey" FOREIGN KEY ("reversal_journal_entry_id") REFERENCES "journal_entries"("id") ON DELETE RESTRICT ON UPDATE CASCADE,
  CONSTRAINT "ap_bills_created_by_id_fkey" FOREIGN KEY ("created_by_id") REFERENCES "users"("id") ON DELETE RESTRICT ON UPDATE CASCADE,
  CONSTRAINT "ap_bills_updated_by_id_fkey" FOREIGN KEY ("updated_by_id") REFERENCES "users"("id") ON DELETE RESTRICT ON UPDATE CASCADE,
  CONSTRAINT "ap_bills_submitted_by_id_fkey" FOREIGN KEY ("submitted_by_id") REFERENCES "users"("id") ON DELETE RESTRICT ON UPDATE CASCADE,
  CONSTRAINT "ap_bills_approved_by_id_fkey" FOREIGN KEY ("approved_by_id") REFERENCES "users"("id") ON DELETE RESTRICT ON UPDATE CASCADE,
  CONSTRAINT "ap_bills_posted_by_id_fkey" FOREIGN KEY ("posted_by_id") REFERENCES "users"("id") ON DELETE RESTRICT ON UPDATE CASCADE,
  CONSTRAINT "ap_bills_reversed_by_id_fkey" FOREIGN KEY ("reversed_by_id") REFERENCES "users"("id") ON DELETE RESTRICT ON UPDATE CASCADE,
  CONSTRAINT "chk_ap_bills_amounts_positive" CHECK (
    "exchange_rate" > 0
    AND "subtotal_amount" > 0
    AND "tax_amount" >= 0
    AND "total_amount" > 0
    AND "total_amount" = "subtotal_amount" + "tax_amount"
    AND "subtotal_base" >= 0
    AND "tax_base" >= 0
    AND "total_base" > 0
    AND "total_base" = "subtotal_base" + "tax_base" + "rounding_base"
  ),
  CONSTRAINT "chk_ap_bills_dates" CHECK ("due_date" IS NULL OR "due_date" >= "invoice_date"),
  CONSTRAINT "chk_ap_bills_distinct_journals" CHECK (
    "journal_entry_id" IS NULL
    OR "reversal_journal_entry_id" IS NULL
    OR "journal_entry_id" <> "reversal_journal_entry_id"
  )
);

CREATE UNIQUE INDEX "ap_bills_bill_number_key" ON "ap_bills"("bill_number");
CREATE UNIQUE INDEX "ap_bills_journal_entry_id_key" ON "ap_bills"("journal_entry_id");
CREATE UNIQUE INDEX "ap_bills_reversal_journal_entry_id_key" ON "ap_bills"("reversal_journal_entry_id");
CREATE UNIQUE INDEX "ap_bills_id_vendor_id_currency_id_key" ON "ap_bills"("id", "vendor_id", "currency_id");
-- Interim duplicate-control policy: reserve invoice numbers for active & REVERSED bills; allow reuse only after VOIDED
CREATE UNIQUE INDEX "uq_ap_bills_vendor_invoice_active"
  ON "ap_bills"("vendor_id", "normalized_invoice_key")
  WHERE "status" <> 'VOIDED';
CREATE INDEX "ap_bills_vendor_id_status_idx" ON "ap_bills"("vendor_id", "status");
CREATE INDEX "ap_bills_vendor_id_normalized_invoice_key_idx" ON "ap_bills"("vendor_id", "normalized_invoice_key");
CREATE INDEX "ap_bills_status_due_date_idx" ON "ap_bills"("status", "due_date");
CREATE INDEX "ap_bills_job_id_idx" ON "ap_bills"("job_id");

CREATE TABLE "ap_bill_lines" (
  "id" UUID NOT NULL DEFAULT gen_random_uuid(),
  "bill_id" UUID NOT NULL,
  "line_number" INTEGER NOT NULL,
  "charge_code_id" UUID,
  "expense_account_id" UUID NOT NULL,
  "job_id" UUID,
  "description" VARCHAR(500) NOT NULL,
  "quantity" DECIMAL(18, 4) NOT NULL,
  "unit_price" DECIMAL(20, 6) NOT NULL,
  "line_amount" DECIMAL(20, 6) NOT NULL,
  "line_base" DECIMAL(20, 6) NOT NULL,
  "tax_type_id" UUID,
  "tax_account_id" UUID,
  "tax_amount" DECIMAL(20, 6) NOT NULL DEFAULT 0,
  "tax_base" DECIMAL(20, 6) NOT NULL DEFAULT 0,
  "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "updated_at" TIMESTAMP(3) NOT NULL,

  CONSTRAINT "ap_bill_lines_pkey" PRIMARY KEY ("id"),
  CONSTRAINT "ap_bill_lines_bill_id_fkey" FOREIGN KEY ("bill_id") REFERENCES "ap_bills"("id") ON DELETE CASCADE ON UPDATE CASCADE,
  CONSTRAINT "ap_bill_lines_charge_code_id_fkey" FOREIGN KEY ("charge_code_id") REFERENCES "charge_codes"("id") ON DELETE RESTRICT ON UPDATE CASCADE,
  CONSTRAINT "ap_bill_lines_expense_account_id_fkey" FOREIGN KEY ("expense_account_id") REFERENCES "chart_of_accounts"("id") ON DELETE RESTRICT ON UPDATE CASCADE,
  CONSTRAINT "ap_bill_lines_job_id_fkey" FOREIGN KEY ("job_id") REFERENCES "jobs"("id") ON DELETE RESTRICT ON UPDATE CASCADE,
  CONSTRAINT "ap_bill_lines_tax_type_id_fkey" FOREIGN KEY ("tax_type_id") REFERENCES "tax_types"("id") ON DELETE RESTRICT ON UPDATE CASCADE,
  CONSTRAINT "ap_bill_lines_tax_account_id_fkey" FOREIGN KEY ("tax_account_id") REFERENCES "chart_of_accounts"("id") ON DELETE RESTRICT ON UPDATE CASCADE,
  CONSTRAINT "chk_ap_bill_lines_amounts" CHECK (
    "line_number" >= 1
    AND "quantity" > 0
    AND "unit_price" >= 0
    AND "line_amount" > 0
    AND "line_base" >= 0
    AND "tax_amount" >= 0
    AND "tax_base" >= 0
    AND ("tax_amount" = 0 OR "tax_account_id" IS NOT NULL)
  )
);

CREATE UNIQUE INDEX "ap_bill_lines_bill_id_line_number_key" ON "ap_bill_lines"("bill_id", "line_number");
CREATE INDEX "ap_bill_lines_bill_id_idx" ON "ap_bill_lines"("bill_id");
CREATE INDEX "ap_bill_lines_job_id_idx" ON "ap_bill_lines"("job_id");

CREATE TABLE "ap_payment_batches" (
  "id" UUID NOT NULL DEFAULT gen_random_uuid(),
  "batch_number" VARCHAR(40) NOT NULL,
  "payment_date" DATE NOT NULL,
  "payment_method" "ApPaymentMethod" NOT NULL,
  "status" "ApPaymentBatchStatus" NOT NULL DEFAULT 'DRAFT',
  "notes" TEXT,
  "created_by_id" UUID NOT NULL,
  "approved_by_id" UUID,
  "approved_at" TIMESTAMP(3),
  "executed_by_id" UUID,
  "executed_at" TIMESTAMP(3),
  "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "updated_at" TIMESTAMP(3) NOT NULL,

  CONSTRAINT "ap_payment_batches_pkey" PRIMARY KEY ("id"),
  CONSTRAINT "ap_payment_batches_created_by_id_fkey" FOREIGN KEY ("created_by_id") REFERENCES "users"("id") ON DELETE RESTRICT ON UPDATE CASCADE,
  CONSTRAINT "ap_payment_batches_approved_by_id_fkey" FOREIGN KEY ("approved_by_id") REFERENCES "users"("id") ON DELETE RESTRICT ON UPDATE CASCADE,
  CONSTRAINT "ap_payment_batches_executed_by_id_fkey" FOREIGN KEY ("executed_by_id") REFERENCES "users"("id") ON DELETE RESTRICT ON UPDATE CASCADE
);

CREATE UNIQUE INDEX "ap_payment_batches_batch_number_key" ON "ap_payment_batches"("batch_number");
CREATE INDEX "ap_payment_batches_status_payment_date_idx" ON "ap_payment_batches"("status", "payment_date");

CREATE TABLE "ap_payments" (
  "id" UUID NOT NULL DEFAULT gen_random_uuid(),
  "payment_number" VARCHAR(40),
  "vendor_id" UUID NOT NULL,
  "currency_id" UUID NOT NULL,
  "base_currency_id" UUID NOT NULL,
  "exchange_rate" DECIMAL(18, 6) NOT NULL,
  "payment_date" DATE NOT NULL,
  "amount" DECIMAL(20, 6) NOT NULL,
  "amount_base" DECIMAL(20, 6) NOT NULL,
  "payment_method" "ApPaymentMethod" NOT NULL,
  "reference_no" VARCHAR(100),
  "bank_gl_account_id" UUID NOT NULL,
  "batch_id" UUID,
  "status" "ApPaymentStatus" NOT NULL DEFAULT 'DRAFT',
  "journal_entry_id" UUID,
  "reversal_journal_entry_id" UUID,
  "submitted_by_id" UUID,
  "submitted_at" TIMESTAMP(3),
  "approved_by_id" UUID,
  "approved_at" TIMESTAMP(3),
  "posted_by_id" UUID,
  "posted_at" TIMESTAMP(3),
  "reversed_by_id" UUID,
  "reversed_at" TIMESTAMP(3),
  "reversal_reason" TEXT,
  "notes" TEXT,
  "created_by_id" UUID NOT NULL,
  "updated_by_id" UUID,
  "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "updated_at" TIMESTAMP(3) NOT NULL,

  CONSTRAINT "ap_payments_pkey" PRIMARY KEY ("id"),
  CONSTRAINT "ap_payments_vendor_id_fkey" FOREIGN KEY ("vendor_id") REFERENCES "vendors"("id") ON DELETE RESTRICT ON UPDATE CASCADE,
  CONSTRAINT "ap_payments_currency_id_fkey" FOREIGN KEY ("currency_id") REFERENCES "currencies"("id") ON DELETE RESTRICT ON UPDATE CASCADE,
  CONSTRAINT "ap_payments_base_currency_id_fkey" FOREIGN KEY ("base_currency_id") REFERENCES "currencies"("id") ON DELETE RESTRICT ON UPDATE CASCADE,
  CONSTRAINT "ap_payments_bank_gl_account_id_fkey" FOREIGN KEY ("bank_gl_account_id") REFERENCES "chart_of_accounts"("id") ON DELETE RESTRICT ON UPDATE CASCADE,
  CONSTRAINT "ap_payments_batch_id_fkey" FOREIGN KEY ("batch_id") REFERENCES "ap_payment_batches"("id") ON DELETE RESTRICT ON UPDATE CASCADE,
  CONSTRAINT "ap_payments_journal_entry_id_fkey" FOREIGN KEY ("journal_entry_id") REFERENCES "journal_entries"("id") ON DELETE RESTRICT ON UPDATE CASCADE,
  CONSTRAINT "ap_payments_reversal_journal_entry_id_fkey" FOREIGN KEY ("reversal_journal_entry_id") REFERENCES "journal_entries"("id") ON DELETE RESTRICT ON UPDATE CASCADE,
  CONSTRAINT "ap_payments_created_by_id_fkey" FOREIGN KEY ("created_by_id") REFERENCES "users"("id") ON DELETE RESTRICT ON UPDATE CASCADE,
  CONSTRAINT "ap_payments_updated_by_id_fkey" FOREIGN KEY ("updated_by_id") REFERENCES "users"("id") ON DELETE RESTRICT ON UPDATE CASCADE,
  CONSTRAINT "ap_payments_submitted_by_id_fkey" FOREIGN KEY ("submitted_by_id") REFERENCES "users"("id") ON DELETE RESTRICT ON UPDATE CASCADE,
  CONSTRAINT "ap_payments_approved_by_id_fkey" FOREIGN KEY ("approved_by_id") REFERENCES "users"("id") ON DELETE RESTRICT ON UPDATE CASCADE,
  CONSTRAINT "ap_payments_posted_by_id_fkey" FOREIGN KEY ("posted_by_id") REFERENCES "users"("id") ON DELETE RESTRICT ON UPDATE CASCADE,
  CONSTRAINT "ap_payments_reversed_by_id_fkey" FOREIGN KEY ("reversed_by_id") REFERENCES "users"("id") ON DELETE RESTRICT ON UPDATE CASCADE,
  CONSTRAINT "chk_ap_payments_amounts_positive" CHECK (
    "exchange_rate" > 0
    AND "amount" > 0
    AND "amount_base" > 0
  ),
  CONSTRAINT "chk_ap_payments_distinct_journals" CHECK (
    "journal_entry_id" IS NULL
    OR "reversal_journal_entry_id" IS NULL
    OR "journal_entry_id" <> "reversal_journal_entry_id"
  )
);

CREATE UNIQUE INDEX "ap_payments_payment_number_key" ON "ap_payments"("payment_number");
CREATE UNIQUE INDEX "ap_payments_journal_entry_id_key" ON "ap_payments"("journal_entry_id");
CREATE UNIQUE INDEX "ap_payments_reversal_journal_entry_id_key" ON "ap_payments"("reversal_journal_entry_id");
CREATE UNIQUE INDEX "ap_payments_id_batch_vendor_curr_bank_method_key"
  ON "ap_payments"("id", "batch_id", "vendor_id", "currency_id", "bank_gl_account_id", "payment_method");
CREATE INDEX "ap_payments_vendor_id_status_idx" ON "ap_payments"("vendor_id", "status");
CREATE INDEX "ap_payments_batch_id_idx" ON "ap_payments"("batch_id");
CREATE INDEX "ap_payments_payment_date_idx" ON "ap_payments"("payment_date");

CREATE TABLE "ap_payment_allocations" (
  "id" UUID NOT NULL DEFAULT gen_random_uuid(),
  "payment_id" UUID NOT NULL,
  "bill_id" UUID NOT NULL,
  "allocated_amount" DECIMAL(20, 6) NOT NULL,
  "allocated_bill_base" DECIMAL(20, 6),
  "allocated_payment_base" DECIMAL(20, 6),
  "rate_fx_base" DECIMAL(20, 6),
  "allocation_residual_base" DECIMAL(20, 6),
  "fx_gain_loss_base" DECIMAL(20, 6),
  "status" "ApAllocationStatus" NOT NULL DEFAULT 'ACTIVE',
  "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "updated_at" TIMESTAMP(3) NOT NULL,

  CONSTRAINT "ap_payment_allocations_pkey" PRIMARY KEY ("id"),
  CONSTRAINT "ap_payment_allocations_payment_id_fkey" FOREIGN KEY ("payment_id") REFERENCES "ap_payments"("id") ON DELETE CASCADE ON UPDATE CASCADE,
  CONSTRAINT "ap_payment_allocations_bill_id_fkey" FOREIGN KEY ("bill_id") REFERENCES "ap_bills"("id") ON DELETE RESTRICT ON UPDATE CASCADE,
  CONSTRAINT "chk_ap_payment_allocations_positive" CHECK (
    "allocated_amount" > 0
    AND ("allocated_bill_base" IS NULL OR "allocated_bill_base" > 0)
    AND ("allocated_payment_base" IS NULL OR "allocated_payment_base" > 0)
  ),
  CONSTRAINT "chk_ap_payment_allocations_fx_identity" CHECK (
    (
      "allocated_bill_base" IS NULL
      AND "allocated_payment_base" IS NULL
      AND "rate_fx_base" IS NULL
      AND "allocation_residual_base" IS NULL
      AND "fx_gain_loss_base" IS NULL
    )
    OR
    (
      "allocated_bill_base" IS NOT NULL
      AND "allocated_payment_base" IS NOT NULL
      AND "rate_fx_base" IS NOT NULL
      AND "allocation_residual_base" IS NOT NULL
      AND "fx_gain_loss_base" IS NOT NULL
      AND "fx_gain_loss_base" = "rate_fx_base" + "allocation_residual_base"
      AND "allocated_bill_base" - "allocated_payment_base" = "fx_gain_loss_base"
    )
  )
);

CREATE UNIQUE INDEX "uq_ap_payment_allocations_active_pair"
  ON "ap_payment_allocations"("payment_id", "bill_id")
  WHERE "status" = 'ACTIVE';
CREATE INDEX "ap_payment_allocations_payment_id_status_idx" ON "ap_payment_allocations"("payment_id", "status");
CREATE INDEX "ap_payment_allocations_bill_id_status_idx" ON "ap_payment_allocations"("bill_id", "status");

CREATE TABLE "ap_payment_batch_items" (
  "id" UUID NOT NULL DEFAULT gen_random_uuid(),
  "batch_id" UUID NOT NULL,
  "bill_id" UUID NOT NULL,
  "vendor_id" UUID NOT NULL,
  "currency_id" UUID NOT NULL,
  "bank_gl_account_id" UUID NOT NULL,
  "payment_method" "ApPaymentMethod" NOT NULL,
  "scheduled_amount" DECIMAL(20, 6) NOT NULL,
  "generated_payment_id" UUID,
  "item_status" "ApPaymentBatchItemStatus" NOT NULL DEFAULT 'PENDING',
  "error_message" TEXT,
  "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "updated_at" TIMESTAMP(3) NOT NULL,

  CONSTRAINT "ap_payment_batch_items_pkey" PRIMARY KEY ("id"),
  CONSTRAINT "ap_payment_batch_items_batch_id_fkey" FOREIGN KEY ("batch_id") REFERENCES "ap_payment_batches"("id") ON DELETE CASCADE ON UPDATE CASCADE,
  CONSTRAINT "ap_payment_batch_items_bill_vendor_currency_fkey" FOREIGN KEY ("bill_id", "vendor_id", "currency_id") REFERENCES "ap_bills"("id", "vendor_id", "currency_id") ON DELETE RESTRICT ON UPDATE CASCADE,
  CONSTRAINT "ap_payment_batch_items_vendor_id_fkey" FOREIGN KEY ("vendor_id") REFERENCES "vendors"("id") ON DELETE RESTRICT ON UPDATE CASCADE,
  CONSTRAINT "ap_payment_batch_items_currency_id_fkey" FOREIGN KEY ("currency_id") REFERENCES "currencies"("id") ON DELETE RESTRICT ON UPDATE CASCADE,
  CONSTRAINT "ap_payment_batch_items_bank_gl_account_id_fkey" FOREIGN KEY ("bank_gl_account_id") REFERENCES "chart_of_accounts"("id") ON DELETE RESTRICT ON UPDATE CASCADE,
  CONSTRAINT "ap_payment_batch_items_generated_payment_composite_fkey"
    FOREIGN KEY ("generated_payment_id", "batch_id", "vendor_id", "currency_id", "bank_gl_account_id", "payment_method")
    REFERENCES "ap_payments"("id", "batch_id", "vendor_id", "currency_id", "bank_gl_account_id", "payment_method")
    ON DELETE RESTRICT ON UPDATE CASCADE,
  CONSTRAINT "chk_ap_payment_batch_items_amount_positive" CHECK ("scheduled_amount" > 0)
);

CREATE UNIQUE INDEX "ap_payment_batch_items_batch_id_bill_id_key" ON "ap_payment_batch_items"("batch_id", "bill_id");
CREATE INDEX "ap_payment_batch_items_batch_id_item_status_idx" ON "ap_payment_batch_items"("batch_id", "item_status");
CREATE INDEX "ap_payment_batch_items_generated_payment_id_idx" ON "ap_payment_batch_items"("generated_payment_id");

-- =============================================================================
-- 4. ApprovalRequest Typed Targets + Partial Unique Indexes + Immutability Update
-- =============================================================================
ALTER TABLE "approval_requests"
  ADD COLUMN "ap_bill_id" UUID,
  ADD COLUMN "ap_payment_id" UUID,
  ADD COLUMN "ap_payment_batch_id" UUID;

ALTER TABLE "approval_requests"
  ADD CONSTRAINT "approval_requests_ap_bill_id_fkey"
    FOREIGN KEY ("ap_bill_id") REFERENCES "ap_bills"("id") ON DELETE RESTRICT ON UPDATE CASCADE,
  ADD CONSTRAINT "approval_requests_ap_payment_id_fkey"
    FOREIGN KEY ("ap_payment_id") REFERENCES "ap_payments"("id") ON DELETE RESTRICT ON UPDATE CASCADE,
  ADD CONSTRAINT "approval_requests_ap_payment_batch_id_fkey"
    FOREIGN KEY ("ap_payment_batch_id") REFERENCES "ap_payment_batches"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

CREATE INDEX "approval_requests_ap_bill_id_idx" ON "approval_requests"("ap_bill_id");
CREATE INDEX "approval_requests_ap_payment_id_idx" ON "approval_requests"("ap_payment_id");
CREATE INDEX "approval_requests_ap_payment_batch_id_idx" ON "approval_requests"("ap_payment_batch_id");

CREATE UNIQUE INDEX "uq_approval_requests_pending_ap_bill"
  ON "approval_requests"("ap_bill_id")
  WHERE "ap_bill_id" IS NOT NULL AND "status" = 'PENDING';

CREATE UNIQUE INDEX "uq_approval_requests_pending_ap_payment"
  ON "approval_requests"("ap_payment_id")
  WHERE "ap_payment_id" IS NOT NULL AND "status" = 'PENDING';

CREATE UNIQUE INDEX "uq_approval_requests_pending_ap_payment_batch"
  ON "approval_requests"("ap_payment_batch_id")
  WHERE "ap_payment_batch_id" IS NOT NULL AND "status" = 'PENDING';

ALTER TABLE "approval_requests"
  DROP CONSTRAINT "chk_approval_requests_typed_target";

ALTER TABLE "approval_requests"
  ADD CONSTRAINT "chk_approval_requests_typed_target"
    CHECK (
      (
        ("costing_version_id" IS NOT NULL)::int +
        ("quotation_version_id" IS NOT NULL)::int +
        ("job_id" IS NOT NULL)::int +
        ("journal_entry_id" IS NOT NULL)::int +
        ("ap_bill_id" IS NOT NULL)::int +
        ("ap_payment_id" IS NOT NULL)::int +
        ("ap_payment_batch_id" IS NOT NULL)::int
      ) = 1
      AND (
        ("entity_type" = 'COSTING_VERSION' AND "costing_version_id" IS NOT NULL)
        OR ("entity_type" = 'QUOTATION_VERSION' AND "quotation_version_id" IS NOT NULL)
        OR ("entity_type" IN ('JOB_CREDIT_HOLD', 'JOB_REOPEN') AND "job_id" IS NOT NULL)
        OR ("entity_type" = 'JOURNAL_ENTRY' AND "journal_entry_id" IS NOT NULL)
        OR ("entity_type" = 'AP_BILL' AND "ap_bill_id" IS NOT NULL)
        OR ("entity_type" = 'AP_PAYMENT' AND "ap_payment_id" IS NOT NULL)
        OR ("entity_type" = 'AP_PAYMENT_BATCH' AND "ap_payment_batch_id" IS NOT NULL)
      )
    );

CREATE OR REPLACE FUNCTION "fn_approval_requests_immutability"()
RETURNS TRIGGER
LANGUAGE plpgsql
AS $$
BEGIN
  IF TG_OP = 'DELETE' THEN
    RAISE EXCEPTION 'Cannot delete ApprovalRequest (%)', OLD."id"
      USING ERRCODE = '23514';
  END IF;

  IF OLD."status" IN ('APPROVED', 'REJECTED', 'CANCELLED') THEN
    RAISE EXCEPTION 'Cannot modify terminal % ApprovalRequest (%)', OLD."status", OLD."id"
      USING ERRCODE = '23514';
  END IF;

  IF NEW."id" IS DISTINCT FROM OLD."id"
    OR NEW."entity_type" IS DISTINCT FROM OLD."entity_type"
    OR NEW."policy_id" IS DISTINCT FROM OLD."policy_id"
    OR NEW."policy_code_snapshot" IS DISTINCT FROM OLD."policy_code_snapshot"
    OR NEW."policy_name_snapshot" IS DISTINCT FROM OLD."policy_name_snapshot"
    OR NEW."min_amount_snapshot" IS DISTINCT FROM OLD."min_amount_snapshot"
    OR NEW."max_amount_snapshot" IS DISTINCT FROM OLD."max_amount_snapshot"
    OR NEW."min_margin_percent_snapshot" IS DISTINCT FROM OLD."min_margin_percent_snapshot"
    OR NEW."currency_id_snapshot" IS DISTINCT FROM OLD."currency_id_snapshot"
    OR NEW."workflow_policy_snapshot" IS DISTINCT FROM OLD."workflow_policy_snapshot"
    OR NEW."requested_by_id" IS DISTINCT FROM OLD."requested_by_id"
    OR NEW."amount" IS DISTINCT FROM OLD."amount"
    OR NEW."currency_id" IS DISTINCT FROM OLD."currency_id"
    OR NEW."total_steps" IS DISTINCT FROM OLD."total_steps"
    OR NEW."costing_version_id" IS DISTINCT FROM OLD."costing_version_id"
    OR NEW."quotation_version_id" IS DISTINCT FROM OLD."quotation_version_id"
    OR NEW."job_id" IS DISTINCT FROM OLD."job_id"
    OR NEW."journal_entry_id" IS DISTINCT FROM OLD."journal_entry_id"
    OR NEW."ap_bill_id" IS DISTINCT FROM OLD."ap_bill_id"
    OR NEW."ap_payment_id" IS DISTINCT FROM OLD."ap_payment_id"
    OR NEW."ap_payment_batch_id" IS DISTINCT FROM OLD."ap_payment_batch_id"
    OR NEW."created_at" IS DISTINCT FROM OLD."created_at"
  THEN
    RAISE EXCEPTION 'Cannot modify immutable fields of ApprovalRequest (%)', OLD."id"
      USING ERRCODE = '23514';
  END IF;

  IF NEW."status" = 'PENDING' THEN
    IF NEW."current_step" <> OLD."current_step" + 1 OR NEW."current_step" > OLD."total_steps" THEN
      RAISE EXCEPTION 'Invalid PENDING ApprovalRequest (%) step advancement: % -> % (total_steps=%)',
        OLD."id", OLD."current_step", NEW."current_step", OLD."total_steps"
        USING ERRCODE = '23514';
    END IF;
  ELSIF NEW."status" = 'APPROVED' THEN
    IF NEW."current_step" <> OLD."current_step" OR OLD."current_step" <> OLD."total_steps" THEN
      RAISE EXCEPTION 'ApprovalRequest (%) cannot transition to APPROVED at step % of %',
        OLD."id", OLD."current_step", OLD."total_steps"
        USING ERRCODE = '23514';
    END IF;
  ELSIF NEW."status" IN ('REJECTED', 'CANCELLED') THEN
    IF NEW."current_step" <> OLD."current_step" THEN
      RAISE EXCEPTION 'ApprovalRequest (%) transition to % cannot change current_step (% -> %)',
        OLD."id", NEW."status", OLD."current_step", NEW."current_step"
        USING ERRCODE = '23514';
    END IF;
  ELSE
    RAISE EXCEPTION 'Invalid ApprovalRequest (%) status transition: % -> %',
      OLD."id", OLD."status", NEW."status"
      USING ERRCODE = '23514';
  END IF;

  RETURN NEW;
END;
$$;

-- =============================================================================
-- 5. Immediate Immutability Triggers (ap_bills, ap_bill_lines, ap_payments, ap_payment_allocations, ap_payment_batch_items)
-- =============================================================================

-- 5a. ap_bills immutability
CREATE OR REPLACE FUNCTION "fn_ap_bills_immutability"()
RETURNS TRIGGER
LANGUAGE plpgsql
AS $$
BEGIN
  IF TG_OP = 'DELETE' THEN
    IF OLD."status" <> 'DRAFT' THEN
      RAISE EXCEPTION 'Cannot delete % ApBill (%)', OLD."status", OLD."id"
        USING ERRCODE = '23514';
    END IF;
    RETURN OLD;
  END IF;

  IF OLD."status" IN ('VOIDED', 'REVERSED') THEN
    RAISE EXCEPTION 'Cannot modify terminal % ApBill (%)', OLD."status", OLD."id"
      USING ERRCODE = '23514';
  END IF;

  IF OLD."status" <> 'DRAFT' THEN
    IF NEW."vendor_id" IS DISTINCT FROM OLD."vendor_id"
      OR NEW."vendor_invoice_number" IS DISTINCT FROM OLD."vendor_invoice_number"
      OR NEW."normalized_invoice_key" IS DISTINCT FROM OLD."normalized_invoice_key"
      OR NEW."invoice_date" IS DISTINCT FROM OLD."invoice_date"
      OR NEW."due_date" IS DISTINCT FROM OLD."due_date"
      OR NEW."currency_id" IS DISTINCT FROM OLD."currency_id"
      OR NEW."base_currency_id" IS DISTINCT FROM OLD."base_currency_id"
      OR NEW."exchange_rate" IS DISTINCT FROM OLD."exchange_rate"
      OR NEW."job_id" IS DISTINCT FROM OLD."job_id"
      OR NEW."subtotal_amount" IS DISTINCT FROM OLD."subtotal_amount"
      OR NEW."tax_amount" IS DISTINCT FROM OLD."tax_amount"
      OR NEW."total_amount" IS DISTINCT FROM OLD."total_amount"
      OR NEW."subtotal_base" IS DISTINCT FROM OLD."subtotal_base"
      OR NEW."tax_base" IS DISTINCT FROM OLD."tax_base"
      OR NEW."rounding_base" IS DISTINCT FROM OLD."rounding_base"
      OR NEW."total_base" IS DISTINCT FROM OLD."total_base"
      OR NEW."created_by_id" IS DISTINCT FROM OLD."created_by_id"
      OR NEW."created_at" IS DISTINCT FROM OLD."created_at"
    THEN
      RAISE EXCEPTION 'Cannot modify immutable business fields of % ApBill (%)', OLD."status", OLD."id"
        USING ERRCODE = '23514';
    END IF;
  END IF;

  IF OLD."status" = 'POSTED' AND NEW."status" <> 'REVERSED' THEN
    RAISE EXCEPTION 'POSTED ApBill (%) may only transition to REVERSED', OLD."id"
      USING ERRCODE = '23514';
  END IF;

  IF OLD."status" = 'DRAFT' AND NEW."status" NOT IN ('DRAFT', 'PENDING_APPROVAL', 'VOIDED') THEN
    RAISE EXCEPTION 'Invalid ApBill (%) status transition: DRAFT -> %', OLD."id", NEW."status"
      USING ERRCODE = '23514';
  ELSIF OLD."status" = 'PENDING_APPROVAL' AND NEW."status" NOT IN ('PENDING_APPROVAL', 'APPROVED', 'DRAFT', 'VOIDED') THEN
    RAISE EXCEPTION 'Invalid ApBill (%) status transition: PENDING_APPROVAL -> %', OLD."id", NEW."status"
      USING ERRCODE = '23514';
  ELSIF OLD."status" = 'APPROVED' AND NEW."status" NOT IN ('APPROVED', 'POSTED', 'DRAFT', 'VOIDED') THEN
    RAISE EXCEPTION 'Invalid ApBill (%) status transition: APPROVED -> %', OLD."id", NEW."status"
      USING ERRCODE = '23514';
  END IF;

  RETURN NEW;
END;
$$;

CREATE TRIGGER "trg_ap_bills_immutability"
BEFORE UPDATE OR DELETE
ON "ap_bills"
FOR EACH ROW
EXECUTE FUNCTION "fn_ap_bills_immutability"();

-- 5b. ap_bill_lines immutability
CREATE OR REPLACE FUNCTION "fn_ap_bill_lines_immutability"()
RETURNS TRIGGER
LANGUAGE plpgsql
AS $$
DECLARE
  parent_status "ApBillStatus";
  target_bill_id UUID;
BEGIN
  target_bill_id := COALESCE(NEW."bill_id", OLD."bill_id");
  SELECT "status" INTO parent_status FROM "ap_bills" WHERE "id" = target_bill_id;

  IF parent_status IS NULL THEN
    RAISE EXCEPTION 'ApBillLine references missing ApBill (%)', target_bill_id
      USING ERRCODE = '23514';
  END IF;

  IF parent_status <> 'DRAFT' THEN
    RAISE EXCEPTION 'Cannot % lines of % ApBill (%)', TG_OP, parent_status, target_bill_id
      USING ERRCODE = '23514';
  END IF;

  IF TG_OP = 'DELETE' THEN
    RETURN OLD;
  END IF;
  RETURN NEW;
END;
$$;

CREATE TRIGGER "trg_ap_bill_lines_immutability"
BEFORE INSERT OR UPDATE OR DELETE
ON "ap_bill_lines"
FOR EACH ROW
EXECUTE FUNCTION "fn_ap_bill_lines_immutability"();

-- 5c. ap_payments immutability
CREATE OR REPLACE FUNCTION "fn_ap_payments_immutability"()
RETURNS TRIGGER
LANGUAGE plpgsql
AS $$
BEGIN
  IF TG_OP = 'DELETE' THEN
    IF OLD."status" <> 'DRAFT' THEN
      RAISE EXCEPTION 'Cannot delete % ApPayment (%)', OLD."status", OLD."id"
        USING ERRCODE = '23514';
    END IF;
    RETURN OLD;
  END IF;

  IF OLD."status" IN ('VOIDED', 'REVERSED') THEN
    RAISE EXCEPTION 'Cannot modify terminal % ApPayment (%)', OLD."status", OLD."id"
      USING ERRCODE = '23514';
  END IF;

  IF OLD."status" <> 'DRAFT' THEN
    IF NEW."vendor_id" IS DISTINCT FROM OLD."vendor_id"
      OR NEW."currency_id" IS DISTINCT FROM OLD."currency_id"
      OR NEW."base_currency_id" IS DISTINCT FROM OLD."base_currency_id"
      OR NEW."exchange_rate" IS DISTINCT FROM OLD."exchange_rate"
      OR NEW."payment_date" IS DISTINCT FROM OLD."payment_date"
      OR NEW."amount" IS DISTINCT FROM OLD."amount"
      OR NEW."amount_base" IS DISTINCT FROM OLD."amount_base"
      OR NEW."payment_method" IS DISTINCT FROM OLD."payment_method"
      OR NEW."reference_no" IS DISTINCT FROM OLD."reference_no"
      OR NEW."bank_gl_account_id" IS DISTINCT FROM OLD."bank_gl_account_id"
      OR NEW."batch_id" IS DISTINCT FROM OLD."batch_id"
      OR NEW."created_by_id" IS DISTINCT FROM OLD."created_by_id"
      OR NEW."created_at" IS DISTINCT FROM OLD."created_at"
    THEN
      RAISE EXCEPTION 'Cannot modify immutable business fields of % ApPayment (%)', OLD."status", OLD."id"
        USING ERRCODE = '23514';
    END IF;
  END IF;

  IF OLD."status" = 'POSTED' AND NEW."status" <> 'REVERSED' THEN
    RAISE EXCEPTION 'POSTED ApPayment (%) may only transition to REVERSED', OLD."id"
      USING ERRCODE = '23514';
  END IF;

  IF OLD."status" = 'DRAFT' AND NEW."status" NOT IN ('DRAFT', 'PENDING_APPROVAL', 'VOIDED') THEN
    RAISE EXCEPTION 'Invalid ApPayment (%) status transition: DRAFT -> %', OLD."id", NEW."status"
      USING ERRCODE = '23514';
  ELSIF OLD."status" = 'PENDING_APPROVAL' AND NEW."status" NOT IN ('PENDING_APPROVAL', 'APPROVED', 'DRAFT', 'VOIDED') THEN
    RAISE EXCEPTION 'Invalid ApPayment (%) status transition: PENDING_APPROVAL -> %', OLD."id", NEW."status"
      USING ERRCODE = '23514';
  ELSIF OLD."status" = 'APPROVED' AND NEW."status" NOT IN ('APPROVED', 'POSTED', 'DRAFT', 'VOIDED') THEN
    RAISE EXCEPTION 'Invalid ApPayment (%) status transition: APPROVED -> %', OLD."id", NEW."status"
      USING ERRCODE = '23514';
  END IF;

  RETURN NEW;
END;
$$;

CREATE TRIGGER "trg_ap_payments_immutability"
BEFORE UPDATE OR DELETE
ON "ap_payments"
FOR EACH ROW
EXECUTE FUNCTION "fn_ap_payments_immutability"();

-- 5d. ap_payment_allocations immutability
CREATE OR REPLACE FUNCTION "fn_ap_payment_allocations_immutability"()
RETURNS TRIGGER
LANGUAGE plpgsql
AS $$
DECLARE
  parent_status "ApPaymentStatus";
  target_payment_id UUID;
BEGIN
  target_payment_id := COALESCE(NEW."payment_id", OLD."payment_id");
  SELECT "status" INTO parent_status FROM "ap_payments" WHERE "id" = target_payment_id;

  IF parent_status IS NULL THEN
    RAISE EXCEPTION 'ApPaymentAllocation references missing ApPayment (%)', target_payment_id
      USING ERRCODE = '23514';
  END IF;

  IF TG_OP IN ('INSERT', 'DELETE') THEN
    IF parent_status <> 'DRAFT' THEN
      RAISE EXCEPTION 'Cannot % allocations of % ApPayment (%)', TG_OP, parent_status, target_payment_id
        USING ERRCODE = '23514';
    END IF;
    RETURN COALESCE(NEW, OLD);
  END IF;

  -- TG_OP = 'UPDATE'
  IF parent_status = 'DRAFT' THEN
    RETURN NEW;
  END IF;

  -- Non-DRAFT parent: payment_id, bill_id, allocated_amount are strictly immutable
  IF NEW."payment_id" IS DISTINCT FROM OLD."payment_id"
    OR NEW."bill_id" IS DISTINCT FROM OLD."bill_id"
    OR NEW."allocated_amount" IS DISTINCT FROM OLD."allocated_amount"
  THEN
    RAISE EXCEPTION 'Cannot modify bill or allocated_amount on % ApPayment (%)', parent_status, target_payment_id
      USING ERRCODE = '23514';
  END IF;

  -- Base/FX columns may only be populated once (NULL -> non-NULL) when parent is APPROVED or transitioning to POSTED
  IF (
    NEW."allocated_bill_base" IS DISTINCT FROM OLD."allocated_bill_base"
    OR NEW."allocated_payment_base" IS DISTINCT FROM OLD."allocated_payment_base"
    OR NEW."rate_fx_base" IS DISTINCT FROM OLD."rate_fx_base"
    OR NEW."allocation_residual_base" IS DISTINCT FROM OLD."allocation_residual_base"
    OR NEW."fx_gain_loss_base" IS DISTINCT FROM OLD."fx_gain_loss_base"
  ) THEN
    IF parent_status NOT IN ('APPROVED', 'POSTED') OR OLD."allocated_bill_base" IS NOT NULL THEN
      RAISE EXCEPTION 'Allocation base/FX values on ApPayment (%) cannot be modified in status %', target_payment_id, parent_status
        USING ERRCODE = '23514';
    END IF;
  END IF;

  -- Status transitions on allocations
  IF NEW."status" IS DISTINCT FROM OLD."status" THEN
    IF OLD."status" <> 'ACTIVE' THEN
      RAISE EXCEPTION 'Terminal ApPaymentAllocation (%) status % cannot transition to %', OLD."id", OLD."status", NEW."status"
        USING ERRCODE = '23514';
    END IF;
    IF NEW."status" NOT IN ('CANCELLED', 'REVERSED') THEN
      RAISE EXCEPTION 'Invalid ApPaymentAllocation (%) status transition: % -> %', OLD."id", OLD."status", NEW."status"
        USING ERRCODE = '23514';
    END IF;
  END IF;

  RETURN NEW;
END;
$$;

CREATE TRIGGER "trg_ap_payment_allocations_immutability"
BEFORE INSERT OR UPDATE OR DELETE
ON "ap_payment_allocations"
FOR EACH ROW
EXECUTE FUNCTION "fn_ap_payment_allocations_immutability"();

-- 5e. ap_payment_batch_items reassignment protection
CREATE OR REPLACE FUNCTION "fn_ap_payment_batch_items_immutability"()
RETURNS TRIGGER
LANGUAGE plpgsql
AS $$
BEGIN
  IF OLD."generated_payment_id" IS NOT NULL
    AND NEW."generated_payment_id" IS DISTINCT FROM OLD."generated_payment_id"
  THEN
    RAISE EXCEPTION 'Cannot reassign ApPaymentBatchItem (%) generated_payment_id (% -> %)',
      OLD."id", OLD."generated_payment_id", NEW."generated_payment_id"
      USING ERRCODE = '23514';
  END IF;
  RETURN NEW;
END;
$$;

CREATE TRIGGER "trg_ap_payment_batch_items_immutability"
BEFORE UPDATE
ON "ap_payment_batch_items"
FOR EACH ROW
EXECUTE FUNCTION "fn_ap_payment_batch_items_immutability"();

-- =============================================================================
-- 6. Deferred Commit-Time Validation Triggers
-- =============================================================================

-- 6a. ApBill commit-time validation
CREATE OR REPLACE FUNCTION "fn_ap_bill_validate_at_commit"()
RETURNS TRIGGER
LANGUAGE plpgsql
AS $$
DECLARE
  target_bill_id UUID;
  bill RECORD;
  line_agg RECORD;
  invalid_acct_count INTEGER;
  invalid_job_count INTEGER;
  je RECORD;
  rev_je RECORD;
BEGIN
  IF TG_TABLE_NAME = 'ap_bills' THEN
    target_bill_id := NEW."id";
  ELSE
    target_bill_id := COALESCE(NEW."bill_id", OLD."bill_id");
  END IF;

  SELECT * INTO bill FROM "ap_bills" WHERE "id" = target_bill_id;
  IF bill."id" IS NULL THEN
    RETURN NULL;
  END IF;

  IF bill."status" IN ('PENDING_APPROVAL', 'APPROVED', 'POSTED') THEN
    SELECT
      COUNT(*) AS line_count,
      COALESCE(SUM("line_amount"), 0) AS sum_line_amt,
      COALESCE(SUM("tax_amount"), 0) AS sum_tax_amt,
      COALESCE(SUM("line_base"), 0) AS sum_line_base,
      COALESCE(SUM("tax_base"), 0) AS sum_tax_base
    INTO line_agg
    FROM "ap_bill_lines"
    WHERE "bill_id" = bill."id";

    IF line_agg.line_count < 1 THEN
      RAISE EXCEPTION 'ApBill (%) in status % must have at least 1 line', bill."id", bill."status"
        USING ERRCODE = '23514';
    END IF;

    IF line_agg.sum_line_amt <> bill."subtotal_amount"
      OR line_agg.sum_tax_amt <> bill."tax_amount"
      OR line_agg.sum_line_base <> bill."subtotal_base"
      OR line_agg.sum_tax_base <> bill."tax_base"
    THEN
      RAISE EXCEPTION 'ApBill (%) header totals do not match line aggregates', bill."id"
        USING ERRCODE = '23514';
    END IF;

    IF bill."job_id" IS NOT NULL THEN
      SELECT COUNT(*) INTO invalid_job_count
      FROM "ap_bill_lines"
      WHERE "bill_id" = bill."id"
        AND "job_id" IS NOT NULL
        AND "job_id" <> bill."job_id";

      IF invalid_job_count > 0 THEN
        RAISE EXCEPTION 'ApBill (%) line job_id must match header job_id when header job_id is set', bill."id"
          USING ERRCODE = '23514';
      END IF;
    END IF;

    SELECT COUNT(*) INTO invalid_acct_count
    FROM "ap_bill_lines" l
    JOIN "chart_of_accounts" exp ON exp."id" = l."expense_account_id"
    LEFT JOIN "chart_of_accounts" tax ON tax."id" = l."tax_account_id"
    WHERE l."bill_id" = bill."id"
      AND (
        exp."is_posting" = false
        OR exp."is_active" = false
        OR exp."account_type" NOT IN ('EXPENSE', 'ASSET')
        OR (
          l."tax_amount" > 0
          AND (
            tax."id" IS NULL
            OR tax."is_posting" = false
            OR tax."is_active" = false
            OR tax."account_type" NOT IN ('ASSET', 'EXPENSE')
          )
        )
      );

    IF invalid_acct_count > 0 THEN
      RAISE EXCEPTION 'ApBill (%) references invalid expense or input-tax ledger account', bill."id"
        USING ERRCODE = '23514';
    END IF;
  END IF;

  IF bill."status" = 'POSTED' THEN
    IF bill."journal_entry_id" IS NULL THEN
      RAISE EXCEPTION 'POSTED ApBill (%) must reference journal_entry_id', bill."id"
        USING ERRCODE = '23514';
    END IF;
    SELECT * INTO je FROM "journal_entries" WHERE "id" = bill."journal_entry_id";
    IF je."id" IS NULL OR je."source_type" <> 'AP_BILL' OR je."status" <> 'POSTED' THEN
      RAISE EXCEPTION 'POSTED ApBill (%) journal_entry_id (%) must be a POSTED AP_BILL journal',
        bill."id", bill."journal_entry_id"
        USING ERRCODE = '23514';
    END IF;
  ELSIF bill."status" = 'REVERSED' THEN
    IF bill."journal_entry_id" IS NULL OR bill."reversal_journal_entry_id" IS NULL THEN
      RAISE EXCEPTION 'REVERSED ApBill (%) must reference both original and reversal journals', bill."id"
        USING ERRCODE = '23514';
    END IF;
    SELECT * INTO je FROM "journal_entries" WHERE "id" = bill."journal_entry_id";
    SELECT * INTO rev_je FROM "journal_entries" WHERE "id" = bill."reversal_journal_entry_id";
    IF je."status" <> 'REVERSED' OR rev_je."source_type" <> 'REVERSAL' OR rev_je."status" <> 'POSTED' THEN
      RAISE EXCEPTION 'REVERSED ApBill (%) journal states are inconsistent', bill."id"
        USING ERRCODE = '23514';
    END IF;
  END IF;

  RETURN NULL;
END;
$$;

CREATE CONSTRAINT TRIGGER "trg_ap_bills_validate_commit"
AFTER INSERT OR UPDATE
ON "ap_bills"
DEFERRABLE INITIALLY DEFERRED
FOR EACH ROW
EXECUTE FUNCTION "fn_ap_bill_validate_at_commit"();

CREATE CONSTRAINT TRIGGER "trg_ap_bill_lines_validate_commit"
AFTER INSERT OR UPDATE OR DELETE
ON "ap_bill_lines"
DEFERRABLE INITIALLY DEFERRED
FOR EACH ROW
EXECUTE FUNCTION "fn_ap_bill_validate_at_commit"();

-- 6b. ApPayment & ApPaymentAllocation & Batch Allocation commit-time validation
CREATE OR REPLACE FUNCTION "fn_ap_payment_validate_at_commit"()
RETURNS TRIGGER
LANGUAGE plpgsql
AS $$
DECLARE
  target_payment_id UUID;
  pay RECORD;
  alloc_agg RECORD;
  invalid_bill_count INTEGER;
  over_alloc_count INTEGER;
  invalid_batch_alloc_count INTEGER;
  je RECORD;
  rev_je RECORD;
BEGIN
  IF TG_TABLE_NAME = 'ap_payments' THEN
    target_payment_id := NEW."id";
  ELSIF TG_TABLE_NAME = 'ap_payment_allocations' THEN
    target_payment_id := COALESCE(NEW."payment_id", OLD."payment_id");
  ELSE
    target_payment_id := COALESCE(NEW."generated_payment_id", OLD."generated_payment_id");
  END IF;

  IF target_payment_id IS NULL THEN
    RETURN NULL;
  END IF;

  SELECT * INTO pay FROM "ap_payments" WHERE "id" = target_payment_id;
  IF pay."id" IS NULL THEN
    RETURN NULL;
  END IF;

  SELECT
    COUNT(*) FILTER (WHERE "status" = 'ACTIVE') AS active_count,
    COUNT(*) FILTER (WHERE "status" <> 'ACTIVE') AS non_active_count,
    COUNT(*) FILTER (WHERE "status" = 'CANCELLED') AS cancelled_count,
    COUNT(*) FILTER (WHERE "status" = 'REVERSED') AS reversed_count,
    COUNT(*) FILTER (
      WHERE "status" = 'ACTIVE'
        AND (
          "allocated_bill_base" IS NULL
          OR "allocated_payment_base" IS NULL
          OR "rate_fx_base" IS NULL
          OR "allocation_residual_base" IS NULL
          OR "fx_gain_loss_base" IS NULL
        )
    ) AS missing_base_count,
    COALESCE(SUM("allocated_amount") FILTER (WHERE "status" = 'ACTIVE'), 0) AS sum_active_amt,
    COALESCE(SUM("allocated_payment_base") FILTER (WHERE "status" = 'ACTIVE'), 0) AS sum_active_pay_base
  INTO alloc_agg
  FROM "ap_payment_allocations"
  WHERE "payment_id" = pay."id";

  IF pay."status" = 'DRAFT' THEN
    IF alloc_agg.sum_active_amt > pay."amount" THEN
      RAISE EXCEPTION 'DRAFT ApPayment (%) active allocation sum (%) exceeds amount (%)',
        pay."id", alloc_agg.sum_active_amt, pay."amount"
        USING ERRCODE = '23514';
    END IF;
  ELSIF pay."status" IN ('PENDING_APPROVAL', 'APPROVED', 'POSTED') THEN
    IF alloc_agg.active_count < 1 OR alloc_agg.non_active_count > 0 THEN
      RAISE EXCEPTION '% ApPayment (%) must have >= 1 ACTIVE allocation and 0 non-ACTIVE allocations',
        pay."status", pay."id"
        USING ERRCODE = '23514';
    END IF;

    IF alloc_agg.sum_active_amt <> pay."amount" THEN
      RAISE EXCEPTION '% ApPayment (%) active allocation sum (%) must equal payment amount (%)',
        pay."status", pay."id", alloc_agg.sum_active_amt, pay."amount"
        USING ERRCODE = '23514';
    END IF;

    -- Same-currency, same-vendor, and POSTED bill enforcement
    SELECT COUNT(*) INTO invalid_bill_count
    FROM "ap_payment_allocations" a
    JOIN "ap_bills" b ON b."id" = a."bill_id"
    WHERE a."payment_id" = pay."id"
      AND a."status" = 'ACTIVE'
      AND (
        b."status" <> 'POSTED'
        OR b."currency_id" <> pay."currency_id"
        OR b."vendor_id" <> pay."vendor_id"
      );

    IF invalid_bill_count > 0 THEN
      RAISE EXCEPTION 'ApPayment (%) allocations must reference POSTED bills with matching vendor and currency', pay."id"
        USING ERRCODE = '23514';
    END IF;

    -- Strict batch allocation referential integrity (no IS NULL escape hatch)
    IF pay."batch_id" IS NOT NULL THEN
      SELECT COUNT(*) INTO invalid_batch_alloc_count
      FROM "ap_payment_allocations" a
      WHERE a."payment_id" = pay."id"
        AND a."status" = 'ACTIVE'
        AND NOT EXISTS (
          SELECT 1
          FROM "ap_payment_batch_items" i
          WHERE i."batch_id" = pay."batch_id"
            AND i."bill_id" = a."bill_id"
            AND i."generated_payment_id" = pay."id"
        );

      IF invalid_batch_alloc_count > 0 THEN
        RAISE EXCEPTION 'Batch-linked ApPayment (%) has allocations missing matching batch item assignment', pay."id"
          USING ERRCODE = '23514';
      END IF;
    END IF;
  END IF;

  IF pay."status" = 'POSTED' THEN
    IF alloc_agg.missing_base_count > 0 THEN
      RAISE EXCEPTION 'POSTED ApPayment (%) allocations must have populated base and FX fields', pay."id"
        USING ERRCODE = '23514';
    END IF;

    IF alloc_agg.sum_active_pay_base <> pay."amount_base" THEN
      RAISE EXCEPTION 'POSTED ApPayment (%) allocation payment_base sum (%) must equal amount_base (%)',
        pay."id", alloc_agg.sum_active_pay_base, pay."amount_base"
        USING ERRCODE = '23514';
    END IF;

    -- Verify no allocated bill is over-settled across POSTED payments
    SELECT COUNT(*) INTO over_alloc_count
    FROM (
      SELECT
        b."id",
        b."total_amount",
        b."total_base",
        COALESCE(SUM(all_a."allocated_amount"), 0) AS settled_amt,
        COALESCE(SUM(all_a."allocated_bill_base"), 0) AS settled_base
      FROM "ap_payment_allocations" this_a
      JOIN "ap_bills" b ON b."id" = this_a."bill_id"
      JOIN "ap_payment_allocations" all_a ON all_a."bill_id" = b."id" AND all_a."status" = 'ACTIVE'
      JOIN "ap_payments" all_p ON all_p."id" = all_a."payment_id" AND all_p."status" = 'POSTED'
      WHERE this_a."payment_id" = pay."id"
        AND this_a."status" = 'ACTIVE'
      GROUP BY b."id", b."total_amount", b."total_base"
      HAVING COALESCE(SUM(all_a."allocated_amount"), 0) > b."total_amount"
          OR COALESCE(SUM(all_a."allocated_bill_base"), 0) > b."total_base"
    ) sub;

    IF over_alloc_count > 0 THEN
      RAISE EXCEPTION 'POSTED ApPayment (%) over-allocates one or more vendor bills', pay."id"
        USING ERRCODE = '23514';
    END IF;

    IF pay."journal_entry_id" IS NULL THEN
      RAISE EXCEPTION 'POSTED ApPayment (%) must reference journal_entry_id', pay."id"
        USING ERRCODE = '23514';
    END IF;
    SELECT * INTO je FROM "journal_entries" WHERE "id" = pay."journal_entry_id";
    IF je."id" IS NULL OR je."source_type" <> 'AP_PAYMENT' OR je."status" <> 'POSTED' THEN
      RAISE EXCEPTION 'POSTED ApPayment (%) journal_entry_id (%) must be a POSTED AP_PAYMENT journal',
        pay."id", pay."journal_entry_id"
        USING ERRCODE = '23514';
    END IF;
  ELSIF pay."status" = 'VOIDED' THEN
    IF alloc_agg.active_count > 0 OR alloc_agg.reversed_count > 0 THEN
      RAISE EXCEPTION 'VOIDED ApPayment (%) cannot retain ACTIVE or REVERSED allocations', pay."id"
        USING ERRCODE = '23514';
    END IF;
  ELSIF pay."status" = 'REVERSED' THEN
    IF alloc_agg.active_count > 0 OR alloc_agg.cancelled_count > 0 THEN
      RAISE EXCEPTION 'REVERSED ApPayment (%) cannot retain ACTIVE or CANCELLED allocations', pay."id"
        USING ERRCODE = '23514';
    END IF;
    IF pay."journal_entry_id" IS NULL OR pay."reversal_journal_entry_id" IS NULL THEN
      RAISE EXCEPTION 'REVERSED ApPayment (%) must reference both original and reversal journals', pay."id"
        USING ERRCODE = '23514';
    END IF;
    SELECT * INTO je FROM "journal_entries" WHERE "id" = pay."journal_entry_id";
    SELECT * INTO rev_je FROM "journal_entries" WHERE "id" = pay."reversal_journal_entry_id";
    IF je."status" <> 'REVERSED' OR rev_je."source_type" <> 'REVERSAL' OR rev_je."status" <> 'POSTED' THEN
      RAISE EXCEPTION 'REVERSED ApPayment (%) journal states are inconsistent', pay."id"
        USING ERRCODE = '23514';
    END IF;
  END IF;

  RETURN NULL;
END;
$$;

CREATE CONSTRAINT TRIGGER "trg_ap_payments_validate_commit"
AFTER INSERT OR UPDATE
ON "ap_payments"
DEFERRABLE INITIALLY DEFERRED
FOR EACH ROW
EXECUTE FUNCTION "fn_ap_payment_validate_at_commit"();

CREATE CONSTRAINT TRIGGER "trg_ap_payment_allocations_validate_commit"
AFTER INSERT OR UPDATE OR DELETE
ON "ap_payment_allocations"
DEFERRABLE INITIALLY DEFERRED
FOR EACH ROW
EXECUTE FUNCTION "fn_ap_payment_validate_at_commit"();

CREATE CONSTRAINT TRIGGER "trg_ap_payment_batch_items_validate_commit"
AFTER INSERT OR UPDATE OR DELETE
ON "ap_payment_batch_items"
DEFERRABLE INITIALLY DEFERRED
FOR EACH ROW
EXECUTE FUNCTION "fn_ap_payment_validate_at_commit"();

COMMIT;
