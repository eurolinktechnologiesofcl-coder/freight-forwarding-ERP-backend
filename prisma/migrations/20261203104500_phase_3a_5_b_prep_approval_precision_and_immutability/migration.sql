BEGIN;

-- 1. Widen approval monetary columns from DECIMAL(18,4) to DECIMAL(20,6)
ALTER TABLE "approval_policies"
  ALTER COLUMN "min_amount" TYPE DECIMAL(20,6),
  ALTER COLUMN "max_amount" TYPE DECIMAL(20,6);

ALTER TABLE "approval_requests"
  ALTER COLUMN "amount" TYPE DECIMAL(20,6);

-- 2. ApprovalAction immutability (append-only)
CREATE OR REPLACE FUNCTION "fn_approval_actions_immutability"()
RETURNS TRIGGER
LANGUAGE plpgsql
AS $$
BEGIN
  RAISE EXCEPTION 'ApprovalAction (%) is append-only and cannot be %d', OLD."id", TG_OP
    USING ERRCODE = '23514';
END;
$$;

CREATE TRIGGER "trg_approval_actions_immutability"
BEFORE UPDATE OR DELETE
ON "approval_actions"
FOR EACH ROW
EXECUTE FUNCTION "fn_approval_actions_immutability"();

-- 3. ApprovalRequestStep immutability and state-transition protection
CREATE OR REPLACE FUNCTION "fn_approval_request_steps_immutability"()
RETURNS TRIGGER
LANGUAGE plpgsql
AS $$
BEGIN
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

  IF NEW."acted_by_id" IS NULL OR NEW."acted_at" IS NULL THEN
    RAISE EXCEPTION 'ApprovalRequestStep (%) transition to % requires non-null acted_by_id and acted_at',
      OLD."id", NEW."status"
      USING ERRCODE = '23514';
  END IF;

  RETURN NEW;
END;
$$;

CREATE TRIGGER "trg_approval_request_steps_immutability"
BEFORE UPDATE OR DELETE
ON "approval_request_steps"
FOR EACH ROW
EXECUTE FUNCTION "fn_approval_request_steps_immutability"();

-- 4. ApprovalRequest immutability and state-transition protection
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

CREATE TRIGGER "trg_approval_requests_immutability"
BEFORE UPDATE OR DELETE
ON "approval_requests"
FOR EACH ROW
EXECUTE FUNCTION "fn_approval_requests_immutability"();

-- 5. Deferred commit-time lifecycle consistency validation
CREATE OR REPLACE FUNCTION "fn_approval_request_validate_at_commit"()
RETURNS TRIGGER
LANGUAGE plpgsql
AS $$
DECLARE
  ar RECORD;
  step_stats RECORD;
  prev_step RECORD;
BEGIN
  SELECT * INTO ar FROM "approval_requests" WHERE "id" = NEW."id";
  IF ar."id" IS NULL THEN
    RETURN NULL;
  END IF;

  IF ar."status" = 'APPROVED' THEN
    SELECT
      COUNT(*) FILTER (WHERE "status" = 'PENDING') AS pending_count,
      COUNT(*) FILTER (WHERE "status" = 'APPROVED') AS approved_count,
      COUNT(*) FILTER (WHERE "is_required" = true AND "status" <> 'APPROVED') AS unapproved_required_count
    INTO step_stats
    FROM "approval_request_steps"
    WHERE "approval_request_id" = ar."id";

    IF COALESCE(step_stats.pending_count, 0) > 0 THEN
      RAISE EXCEPTION 'APPROVED ApprovalRequest (%) cannot have remaining PENDING steps (%)',
        ar."id", step_stats.pending_count
        USING ERRCODE = '23514';
    END IF;

    IF COALESCE(step_stats.approved_count, 0) < 1 THEN
      RAISE EXCEPTION 'APPROVED ApprovalRequest (%) must have at least one APPROVED step',
        ar."id"
        USING ERRCODE = '23514';
    END IF;

    IF COALESCE(step_stats.unapproved_required_count, 0) > 0 THEN
      RAISE EXCEPTION 'APPROVED ApprovalRequest (%) has % required step(s) not APPROVED',
        ar."id", step_stats.unapproved_required_count
        USING ERRCODE = '23514';
    END IF;
  ELSIF ar."status" IN ('REJECTED', 'CANCELLED') THEN
    SELECT
      COUNT(*) FILTER (WHERE "status" = 'PENDING') AS pending_count
    INTO step_stats
    FROM "approval_request_steps"
    WHERE "approval_request_id" = ar."id";

    IF COALESCE(step_stats.pending_count, 0) > 0 THEN
      RAISE EXCEPTION '% ApprovalRequest (%) cannot have remaining PENDING steps (%)',
        ar."status", ar."id", step_stats.pending_count
        USING ERRCODE = '23514';
    END IF;
  END IF;

  IF TG_OP = 'UPDATE'
    AND OLD."status" = 'PENDING'
    AND NEW."status" = 'PENDING'
    AND NEW."current_step" = OLD."current_step" + 1
  THEN
    SELECT "status", "acted_by_id", "acted_at"
    INTO prev_step
    FROM "approval_request_steps"
    WHERE "approval_request_id" = ar."id"
      AND "step_order" = OLD."current_step";

    IF prev_step IS NULL
      OR prev_step."status" NOT IN ('APPROVED', 'SKIPPED')
      OR prev_step."acted_by_id" IS NULL
      OR prev_step."acted_at" IS NULL
    THEN
      RAISE EXCEPTION 'ApprovalRequest (%) advanced past step % without completed APPROVED/SKIPPED step',
        ar."id", OLD."current_step"
        USING ERRCODE = '23514';
    END IF;
  END IF;

  RETURN NULL;
END;
$$;

CREATE CONSTRAINT TRIGGER "trg_approval_requests_validate_commit"
AFTER INSERT OR UPDATE
ON "approval_requests"
DEFERRABLE INITIALLY DEFERRED
FOR EACH ROW
EXECUTE FUNCTION "fn_approval_request_validate_at_commit"();

COMMIT;
