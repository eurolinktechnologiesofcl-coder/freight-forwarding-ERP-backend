-- CreateSequence
CREATE SEQUENCE "seq_journal_entry_number" START WITH 1 INCREMENT BY 1;

-- CreateEnum
CREATE TYPE "JournalEntryStatus" AS ENUM ('DRAFT', 'PENDING_APPROVAL', 'POSTED', 'REVERSED', 'VOIDED');

-- CreateEnum
CREATE TYPE "JournalSourceType" AS ENUM ('MANUAL', 'REVERSAL', 'AR_INVOICE', 'AR_RECEIPT', 'AP_BILL', 'AP_PAYMENT', 'ACCRUAL', 'ACCRUAL_REVERSAL', 'FX_REVALUATION', 'PERIOD_CLOSE');

-- CreateIndex (composite key for period-fiscal-year ownership FK)
CREATE UNIQUE INDEX "accounting_periods_id_fiscal_year_id_key" ON "accounting_periods"("id", "fiscal_year_id");

-- CreateTable
CREATE TABLE "journal_entries" (
    "id" UUID NOT NULL,
    "entry_number" VARCHAR(40),
    "entry_date" DATE NOT NULL,
    "posting_date" DATE,
    "fiscal_year_id" UUID NOT NULL,
    "accounting_period_id" UUID NOT NULL,
    "branch_id" UUID,
    "source_type" "JournalSourceType" NOT NULL DEFAULT 'MANUAL',
    "source_entity_id" UUID,
    "source_event_type" VARCHAR(50),
    "source_reference" VARCHAR(80),
    "idempotency_key" VARCHAR(120),
    "currency_id" UUID NOT NULL,
    "base_currency_id" UUID NOT NULL,
    "exchange_rate" DECIMAL(18,6) NOT NULL DEFAULT 1,
    "exchange_rate_id" UUID,
    "is_manual_rate_override" BOOLEAN NOT NULL DEFAULT false,
    "description" TEXT NOT NULL,
    "status" "JournalEntryStatus" NOT NULL DEFAULT 'DRAFT',
    "total_debit_base" DECIMAL(20,6) NOT NULL DEFAULT 0,
    "total_credit_base" DECIMAL(20,6) NOT NULL DEFAULT 0,
    "reversed_entry_id" UUID,
    "reversal_reason" TEXT,
    "created_by_id" UUID NOT NULL,
    "posted_by_id" UUID,
    "posted_at" TIMESTAMP(3),
    "voided_by_id" UUID,
    "voided_at" TIMESTAMP(3),
    "void_reason" TEXT,
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "journal_entries_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "journal_entry_lines" (
    "id" UUID NOT NULL,
    "journal_entry_id" UUID NOT NULL,
    "line_number" INTEGER NOT NULL,
    "account_id" UUID NOT NULL,
    "description" VARCHAR(300),
    "debit_amount" DECIMAL(20,6) NOT NULL DEFAULT 0,
    "credit_amount" DECIMAL(20,6) NOT NULL DEFAULT 0,
    "debit_base" DECIMAL(20,6) NOT NULL DEFAULT 0,
    "credit_base" DECIMAL(20,6) NOT NULL DEFAULT 0,
    "is_rounding_adjustment" BOOLEAN NOT NULL DEFAULT false,
    "job_id" UUID,
    "customer_id" UUID,
    "vendor_id" UUID,
    "tax_type_id" UUID,
    "charge_code_id" UUID,
    "reversed_line_id" UUID,
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "journal_entry_lines_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE UNIQUE INDEX "journal_entries_entry_number_key" ON "journal_entries"("entry_number");
CREATE INDEX "journal_entries_accounting_period_id_status_idx" ON "journal_entries"("accounting_period_id", "status");
CREATE INDEX "journal_entries_fiscal_year_id_status_idx" ON "journal_entries"("fiscal_year_id", "status");
CREATE INDEX "journal_entries_entry_date_status_idx" ON "journal_entries"("entry_date", "status");
CREATE INDEX "journal_entries_posting_date_status_idx" ON "journal_entries"("posting_date", "status");
CREATE INDEX "journal_entries_source_type_source_entity_id_idx" ON "journal_entries"("source_type", "source_entity_id");
CREATE INDEX "journal_entries_reversed_entry_id_idx" ON "journal_entries"("reversed_entry_id");

-- Partial Unique Indexes
CREATE UNIQUE INDEX "uq_je_source_event_active"
  ON "journal_entries"("source_type", "source_entity_id", "source_event_type")
  WHERE "source_entity_id" IS NOT NULL
    AND "source_event_type" IS NOT NULL
    AND "source_type" NOT IN ('MANUAL', 'REVERSAL')
    AND "status" <> 'VOIDED';

CREATE UNIQUE INDEX "uq_je_idempotency_key_active"
  ON "journal_entries"("idempotency_key")
  WHERE "idempotency_key" IS NOT NULL
    AND "status" <> 'VOIDED';

CREATE UNIQUE INDEX "uq_je_single_active_reversal"
  ON "journal_entries"("reversed_entry_id")
  WHERE "reversed_entry_id" IS NOT NULL
    AND "status" <> 'VOIDED';

-- CreateIndex (journal_entry_lines)
CREATE UNIQUE INDEX "journal_entry_lines_journal_entry_id_line_number_key" ON "journal_entry_lines"("journal_entry_id", "line_number");
CREATE UNIQUE INDEX "journal_entry_lines_journal_entry_id_reversed_line_id_key" ON "journal_entry_lines"("journal_entry_id", "reversed_line_id");
CREATE INDEX "journal_entry_lines_account_id_journal_entry_id_idx" ON "journal_entry_lines"("account_id", "journal_entry_id");
CREATE INDEX "journal_entry_lines_job_id_idx" ON "journal_entry_lines"("job_id");
CREATE INDEX "journal_entry_lines_customer_id_idx" ON "journal_entry_lines"("customer_id");
CREATE INDEX "journal_entry_lines_vendor_id_idx" ON "journal_entry_lines"("vendor_id");

-- AddForeignKey (journal_entries)
ALTER TABLE "journal_entries" ADD CONSTRAINT "journal_entries_fiscal_year_id_fkey" FOREIGN KEY ("fiscal_year_id") REFERENCES "fiscal_years"("id") ON DELETE RESTRICT ON UPDATE CASCADE;
ALTER TABLE "journal_entries" ADD CONSTRAINT "journal_entries_accounting_period_id_fiscal_year_id_fkey" FOREIGN KEY ("accounting_period_id", "fiscal_year_id") REFERENCES "accounting_periods"("id", "fiscal_year_id") ON DELETE RESTRICT ON UPDATE CASCADE;
ALTER TABLE "journal_entries" ADD CONSTRAINT "journal_entries_branch_id_fkey" FOREIGN KEY ("branch_id") REFERENCES "branches"("id") ON DELETE RESTRICT ON UPDATE CASCADE;
ALTER TABLE "journal_entries" ADD CONSTRAINT "journal_entries_currency_id_fkey" FOREIGN KEY ("currency_id") REFERENCES "currencies"("id") ON DELETE RESTRICT ON UPDATE CASCADE;
ALTER TABLE "journal_entries" ADD CONSTRAINT "journal_entries_base_currency_id_fkey" FOREIGN KEY ("base_currency_id") REFERENCES "currencies"("id") ON DELETE RESTRICT ON UPDATE CASCADE;
ALTER TABLE "journal_entries" ADD CONSTRAINT "journal_entries_exchange_rate_id_fkey" FOREIGN KEY ("exchange_rate_id") REFERENCES "exchange_rates"("id") ON DELETE RESTRICT ON UPDATE CASCADE;
ALTER TABLE "journal_entries" ADD CONSTRAINT "journal_entries_reversed_entry_id_fkey" FOREIGN KEY ("reversed_entry_id") REFERENCES "journal_entries"("id") ON DELETE RESTRICT ON UPDATE CASCADE;
ALTER TABLE "journal_entries" ADD CONSTRAINT "journal_entries_created_by_id_fkey" FOREIGN KEY ("created_by_id") REFERENCES "users"("id") ON DELETE RESTRICT ON UPDATE CASCADE;
ALTER TABLE "journal_entries" ADD CONSTRAINT "journal_entries_posted_by_id_fkey" FOREIGN KEY ("posted_by_id") REFERENCES "users"("id") ON DELETE RESTRICT ON UPDATE CASCADE;
ALTER TABLE "journal_entries" ADD CONSTRAINT "journal_entries_voided_by_id_fkey" FOREIGN KEY ("voided_by_id") REFERENCES "users"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey (journal_entry_lines)
ALTER TABLE "journal_entry_lines" ADD CONSTRAINT "journal_entry_lines_journal_entry_id_fkey" FOREIGN KEY ("journal_entry_id") REFERENCES "journal_entries"("id") ON DELETE RESTRICT ON UPDATE CASCADE;
ALTER TABLE "journal_entry_lines" ADD CONSTRAINT "journal_entry_lines_account_id_fkey" FOREIGN KEY ("account_id") REFERENCES "chart_of_accounts"("id") ON DELETE RESTRICT ON UPDATE CASCADE;
ALTER TABLE "journal_entry_lines" ADD CONSTRAINT "journal_entry_lines_job_id_fkey" FOREIGN KEY ("job_id") REFERENCES "jobs"("id") ON DELETE RESTRICT ON UPDATE CASCADE;
ALTER TABLE "journal_entry_lines" ADD CONSTRAINT "journal_entry_lines_customer_id_fkey" FOREIGN KEY ("customer_id") REFERENCES "customers"("id") ON DELETE RESTRICT ON UPDATE CASCADE;
ALTER TABLE "journal_entry_lines" ADD CONSTRAINT "journal_entry_lines_vendor_id_fkey" FOREIGN KEY ("vendor_id") REFERENCES "vendors"("id") ON DELETE RESTRICT ON UPDATE CASCADE;
ALTER TABLE "journal_entry_lines" ADD CONSTRAINT "journal_entry_lines_tax_type_id_fkey" FOREIGN KEY ("tax_type_id") REFERENCES "tax_types"("id") ON DELETE RESTRICT ON UPDATE CASCADE;
ALTER TABLE "journal_entry_lines" ADD CONSTRAINT "journal_entry_lines_charge_code_id_fkey" FOREIGN KEY ("charge_code_id") REFERENCES "charge_codes"("id") ON DELETE RESTRICT ON UPDATE CASCADE;
ALTER TABLE "journal_entry_lines" ADD CONSTRAINT "journal_entry_lines_reversed_line_id_fkey" FOREIGN KEY ("reversed_line_id") REFERENCES "journal_entry_lines"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- Row-Level CHECK Constraints (journal_entries)
ALTER TABLE "journal_entries"
  ADD CONSTRAINT "chk_je_fx_rate_positive"
  CHECK ("exchange_rate" > 0);

ALTER TABLE "journal_entries"
  ADD CONSTRAINT "chk_je_totals_non_negative"
  CHECK ("total_debit_base" >= 0 AND "total_credit_base" >= 0);

ALTER TABLE "journal_entries"
  ADD CONSTRAINT "chk_je_posted_required_fields"
  CHECK (
    "status" NOT IN ('POSTED', 'REVERSED')
    OR ("entry_number" IS NOT NULL AND "posting_date" IS NOT NULL AND "posted_by_id" IS NOT NULL AND "posted_at" IS NOT NULL)
  );

ALTER TABLE "journal_entries"
  ADD CONSTRAINT "chk_je_reversal_source_consistency"
  CHECK (
    ("source_type" = 'REVERSAL' AND "reversed_entry_id" IS NOT NULL)
    OR ("source_type" <> 'REVERSAL' AND "reversed_entry_id" IS NULL)
  );

ALTER TABLE "journal_entries"
  ADD CONSTRAINT "chk_je_reversal_reason_consistency"
  CHECK (
    ("source_type" = 'REVERSAL' AND "reversal_reason" IS NOT NULL AND btrim("reversal_reason") <> '')
    OR ("source_type" <> 'REVERSAL' AND "reversal_reason" IS NULL)
  );

ALTER TABLE "journal_entries"
  ADD CONSTRAINT "chk_je_no_self_reversal"
  CHECK ("reversed_entry_id" IS NULL OR "reversed_entry_id" <> "id");

ALTER TABLE "journal_entries"
  ADD CONSTRAINT "chk_je_void_fields_consistency"
  CHECK ("status" <> 'VOIDED' OR ("voided_by_id" IS NOT NULL AND "voided_at" IS NOT NULL));

-- Row-Level CHECK Constraints (journal_entry_lines)
ALTER TABLE "journal_entry_lines"
  ADD CONSTRAINT "chk_jel_line_number_positive"
  CHECK ("line_number" >= 1);

ALTER TABLE "journal_entry_lines"
  ADD CONSTRAINT "chk_jel_amounts_non_negative"
  CHECK ("debit_amount" >= 0 AND "credit_amount" >= 0 AND "debit_base" >= 0 AND "credit_base" >= 0);

ALTER TABLE "journal_entry_lines"
  ADD CONSTRAINT "chk_jel_no_self_reversed_line"
  CHECK ("reversed_line_id" IS NULL OR "reversed_line_id" <> "id");

ALTER TABLE "journal_entry_lines"
  ADD CONSTRAINT "chk_jel_single_side_and_rounding"
  CHECK (
    (
      "is_rounding_adjustment" = false
      AND (
        ("debit_amount" > 0 AND "credit_amount" = 0 AND "credit_base" = 0)
        OR ("credit_amount" > 0 AND "debit_amount" = 0 AND "debit_base" = 0)
      )
    )
    OR
    (
      "is_rounding_adjustment" = true
      AND "debit_amount" = 0 AND "credit_amount" = 0
      AND (
        ("debit_base" > 0 AND "credit_base" = 0)
        OR ("credit_base" > 0 AND "debit_base" = 0)
      )
    )
  );

-- Immutability Trigger: journal_entry_lines
CREATE OR REPLACE FUNCTION "fn_journal_entry_lines_immutability"()
RETURNS TRIGGER
LANGUAGE plpgsql
AS $$
DECLARE
  parent_status "JournalEntryStatus";
BEGIN
  SELECT "status" INTO parent_status
  FROM "journal_entries"
  WHERE "id" = OLD."journal_entry_id";

  IF parent_status IN ('POSTED', 'REVERSED') THEN
    RAISE EXCEPTION 'Cannot % lines of a % journal entry (%)', TG_OP, parent_status, OLD."journal_entry_id"
      USING ERRCODE = '23514';
  END IF;

  IF TG_OP = 'DELETE' THEN
    RETURN OLD;
  END IF;
  RETURN NEW;
END;
$$;

CREATE TRIGGER "trg_journal_entry_lines_immutability"
BEFORE UPDATE OR DELETE
ON "journal_entry_lines"
FOR EACH ROW
EXECUTE FUNCTION "fn_journal_entry_lines_immutability"();

-- Immutability Trigger: journal_entries
CREATE OR REPLACE FUNCTION "fn_journal_entries_immutability"()
RETURNS TRIGGER
LANGUAGE plpgsql
AS $$
BEGIN
  IF TG_OP = 'DELETE' THEN
    IF OLD."status" IN ('POSTED', 'REVERSED') THEN
      RAISE EXCEPTION 'Cannot delete % journal entry (%)', OLD."status", OLD."id"
        USING ERRCODE = '23514';
    END IF;
    RETURN OLD;
  END IF;

  IF OLD."status" IN ('REVERSED', 'VOIDED') THEN
    RAISE EXCEPTION 'Cannot modify terminal % journal entry (%)', OLD."status", OLD."id"
      USING ERRCODE = '23514';
  END IF;

  IF OLD."status" = 'POSTED' THEN
    IF OLD."source_type" = 'REVERSAL' THEN
      RAISE EXCEPTION 'Cannot modify or void POSTED reversal journal entry (%)', OLD."id"
        USING ERRCODE = '23514';
    END IF;

    IF NEW."status" <> 'REVERSED' THEN
      RAISE EXCEPTION 'POSTED journal entry (%) may only transition to REVERSED', OLD."id"
        USING ERRCODE = '23514';
    END IF;

    IF NEW."entry_number" IS DISTINCT FROM OLD."entry_number"
      OR NEW."entry_date" IS DISTINCT FROM OLD."entry_date"
      OR NEW."posting_date" IS DISTINCT FROM OLD."posting_date"
      OR NEW."fiscal_year_id" IS DISTINCT FROM OLD."fiscal_year_id"
      OR NEW."accounting_period_id" IS DISTINCT FROM OLD."accounting_period_id"
      OR NEW."branch_id" IS DISTINCT FROM OLD."branch_id"
      OR NEW."source_type" IS DISTINCT FROM OLD."source_type"
      OR NEW."source_entity_id" IS DISTINCT FROM OLD."source_entity_id"
      OR NEW."source_event_type" IS DISTINCT FROM OLD."source_event_type"
      OR NEW."source_reference" IS DISTINCT FROM OLD."source_reference"
      OR NEW."idempotency_key" IS DISTINCT FROM OLD."idempotency_key"
      OR NEW."currency_id" IS DISTINCT FROM OLD."currency_id"
      OR NEW."base_currency_id" IS DISTINCT FROM OLD."base_currency_id"
      OR NEW."exchange_rate" IS DISTINCT FROM OLD."exchange_rate"
      OR NEW."exchange_rate_id" IS DISTINCT FROM OLD."exchange_rate_id"
      OR NEW."is_manual_rate_override" IS DISTINCT FROM OLD."is_manual_rate_override"
      OR NEW."description" IS DISTINCT FROM OLD."description"
      OR NEW."total_debit_base" IS DISTINCT FROM OLD."total_debit_base"
      OR NEW."total_credit_base" IS DISTINCT FROM OLD."total_credit_base"
      OR NEW."reversed_entry_id" IS DISTINCT FROM OLD."reversed_entry_id"
      OR NEW."reversal_reason" IS DISTINCT FROM OLD."reversal_reason"
      OR NEW."created_by_id" IS DISTINCT FROM OLD."created_by_id"
      OR NEW."posted_by_id" IS DISTINCT FROM OLD."posted_by_id"
      OR NEW."posted_at" IS DISTINCT FROM OLD."posted_at"
      OR NEW."voided_by_id" IS DISTINCT FROM OLD."voided_by_id"
      OR NEW."voided_at" IS DISTINCT FROM OLD."voided_at"
      OR NEW."void_reason" IS DISTINCT FROM OLD."void_reason"
      OR NEW."created_at" IS DISTINCT FROM OLD."created_at"
    THEN
      RAISE EXCEPTION 'Cannot modify immutable fields of POSTED journal entry (%)', OLD."id"
        USING ERRCODE = '23514';
    END IF;
  END IF;

  RETURN NEW;
END;
$$;

CREATE TRIGGER "trg_journal_entries_immutability"
BEFORE UPDATE OR DELETE
ON "journal_entries"
FOR EACH ROW
EXECUTE FUNCTION "fn_journal_entries_immutability"();

-- Deferred Commit-Time Validation Helper & Constraint Triggers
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

  -- Rounding adjustment lines must use active AccountingConfig.fx_gain_loss_account_id
  IF EXISTS (
    SELECT 1 FROM "journal_entry_lines"
    WHERE "journal_entry_id" = je."id" AND "is_rounding_adjustment" = true
  ) THEN
    SELECT "fx_gain_loss_account_id" INTO active_cfg
    FROM "accounting_configs"
    WHERE "is_active" = true
    LIMIT 1;

    IF active_cfg."fx_gain_loss_account_id" IS NULL THEN
      RAISE EXCEPTION 'Rounding adjustment requires an active accounting configuration with fx_gain_loss_account_id'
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

CREATE CONSTRAINT TRIGGER "trg_journal_entries_validate_commit"
AFTER INSERT OR UPDATE
ON "journal_entries"
DEFERRABLE INITIALLY DEFERRED
FOR EACH ROW
EXECUTE FUNCTION "fn_journal_validate_at_commit"();

CREATE CONSTRAINT TRIGGER "trg_journal_entry_lines_validate_commit"
AFTER INSERT OR UPDATE OR DELETE
ON "journal_entry_lines"
DEFERRABLE INITIALLY DEFERRED
FOR EACH ROW
EXECUTE FUNCTION "fn_journal_validate_at_commit"();
