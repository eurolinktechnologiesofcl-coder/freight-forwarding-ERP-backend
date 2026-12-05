-- Phase 3B.2-E3: Corrective migration for:
-- 1) fn_journal_validate_at_commit: check active_cfg.fx_gain_loss_account_id only when
--    je.source_type <> 'REVERSAL' AND je.status = 'POSTED' (so transitioning a historical
--    AP_PAYMENT journal to REVERSED after config changes succeeds).
-- 2) fn_approval_request_steps_immutability: allow SKIPPED on required steps ONLY when
--    the parent ApprovalRequest is in CANCELLED or REJECTED status.
BEGIN;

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

  -- Only newly POSTED non-REVERSAL journals must match current active_cfg.fx_gain_loss_account_id
  IF je."source_type" <> 'REVERSAL' AND je."status" = 'POSTED' AND EXISTS (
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

CREATE OR REPLACE FUNCTION "fn_approval_request_steps_immutability"()
RETURNS TRIGGER
LANGUAGE plpgsql
AS $$
DECLARE
  parent_status "ApprovalRequestStatus";
BEGIN
  IF TG_OP = 'INSERT' THEN
    SELECT "status" INTO parent_status
    FROM "approval_requests"
    WHERE "id" = NEW."approval_request_id"
    FOR SHARE;

    IF NOT FOUND THEN
      RAISE EXCEPTION 'Cannot INSERT ApprovalRequestStep: parent ApprovalRequest (%) does not exist',
        NEW."approval_request_id"
        USING ERRCODE = '23514';
    END IF;

    IF parent_status <> 'PENDING' THEN
      RAISE EXCEPTION 'Cannot INSERT ApprovalRequestStep into % ApprovalRequest (%)',
        parent_status, NEW."approval_request_id"
        USING ERRCODE = '23514';
    END IF;

    IF NEW."status" <> 'PENDING' THEN
      RAISE EXCEPTION 'Initial ApprovalRequestStep for ApprovalRequest (%) must have PENDING status (got %)',
        NEW."approval_request_id", NEW."status"
        USING ERRCODE = '23514';
    END IF;

    IF NEW."acted_by_id" IS NOT NULL OR NEW."acted_at" IS NOT NULL THEN
      RAISE EXCEPTION 'Initial PENDING ApprovalRequestStep for ApprovalRequest (%) must have null acted_by_id and acted_at',
        NEW."approval_request_id"
        USING ERRCODE = '23514';
    END IF;

    RETURN NEW;
  END IF;

  IF TG_OP = 'DELETE' THEN
    RAISE EXCEPTION 'Cannot delete ApprovalRequestStep (%)', OLD."id"
      USING ERRCODE = '23514';
  END IF;

  IF OLD."status" <> 'PENDING' THEN
    RAISE EXCEPTION 'Cannot modify completed % ApprovalRequestStep (%)', OLD."status", OLD."id"
      USING ERRCODE = '23514';
  END IF;

  IF NEW."approval_request_id" IS DISTINCT FROM OLD."approval_request_id"
    OR NEW."step_order" IS DISTINCT FROM OLD."step_order"
    OR NEW."required_role_id" IS DISTINCT FROM OLD."required_role_id"
    OR NEW."is_required" IS DISTINCT FROM OLD."is_required"
  THEN
    RAISE EXCEPTION 'Cannot modify immutable fields of ApprovalRequestStep (%)', OLD."id"
      USING ERRCODE = '23514';
  END IF;

  IF NEW."status" NOT IN ('APPROVED', 'REJECTED', 'SKIPPED') THEN
    RAISE EXCEPTION 'Invalid ApprovalRequestStep (%) status transition: % -> %',
      OLD."id", OLD."status", NEW."status"
      USING ERRCODE = '23514';
  END IF;

  IF NEW."status" = 'SKIPPED' AND OLD."is_required" = true THEN
    SELECT "status" INTO parent_status
    FROM "approval_requests"
    WHERE "id" = OLD."approval_request_id";

    IF parent_status NOT IN ('CANCELLED', 'REJECTED') THEN
      RAISE EXCEPTION 'Cannot SKIP required ApprovalRequestStep (%)', OLD."id"
        USING ERRCODE = '23514';
    END IF;
  END IF;

  IF NEW."acted_by_id" IS NULL OR NEW."acted_at" IS NULL THEN
    RAISE EXCEPTION 'ApprovalRequestStep (%) transition to % requires non-null acted_by_id and acted_at',
      OLD."id", NEW."status"
      USING ERRCODE = '23514';
  END IF;

  RETURN NEW;
END;
$$;

COMMIT;
