BEGIN;

-- Fix PL/pgSQL record field resolution in shared deferred commit trigger:
-- 1. Never evaluate NEW on DELETE or OLD on INSERT.
-- 2. Move approval_requests-only current_step advancement check to its own trigger function
--    so approval_request_steps triggers never compile references to current_step.

CREATE OR REPLACE FUNCTION "fn_approval_request_validate_at_commit"()
RETURNS TRIGGER
LANGUAGE plpgsql
AS $$
DECLARE
  target_ar_id UUID;
  ar RECORD;
  step_stats RECORD;
BEGIN
  IF TG_TABLE_NAME = 'approval_requests' THEN
    target_ar_id := NEW."id";
  ELSIF TG_OP = 'DELETE' THEN
    target_ar_id := OLD."approval_request_id";
  ELSE
    target_ar_id := NEW."approval_request_id";
  END IF;

  SELECT * INTO ar FROM "approval_requests" WHERE "id" = target_ar_id;
  IF ar."id" IS NULL THEN
    RETURN NULL;
  END IF;

  SELECT
    COUNT(*) AS total_step_rows,
    COUNT(*) FILTER (WHERE "status" = 'PENDING') AS pending_count,
    COUNT(*) FILTER (WHERE "status" = 'APPROVED') AS approved_count,
    COUNT(*) FILTER (WHERE "status" = 'REJECTED') AS rejected_count,
    COUNT(*) FILTER (WHERE "is_required" = true AND "status" <> 'APPROVED') AS unapproved_required_count,
    COUNT(*) FILTER (WHERE "status" = 'PENDING' AND "step_order" < ar."current_step") AS prior_pending_count
  INTO step_stats
  FROM "approval_request_steps"
  WHERE "approval_request_id" = ar."id";

  IF ar."status" = 'APPROVED' THEN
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
    IF COALESCE(step_stats.pending_count, 0) > 0 THEN
      RAISE EXCEPTION '% ApprovalRequest (%) cannot have remaining PENDING steps (%)',
        ar."status", ar."id", step_stats.pending_count
        USING ERRCODE = '23514';
    END IF;
  ELSIF ar."status" = 'PENDING' AND COALESCE(step_stats.total_step_rows, 0) > 0 THEN
    IF COALESCE(step_stats.rejected_count, 0) > 0 THEN
      RAISE EXCEPTION 'PENDING ApprovalRequest (%) cannot contain REJECTED steps (%)',
        ar."id", step_stats.rejected_count
        USING ERRCODE = '23514';
    END IF;

    IF COALESCE(step_stats.prior_pending_count, 0) > 0 THEN
      RAISE EXCEPTION 'PENDING ApprovalRequest (%) has % PENDING step(s) prior to current_step (%)',
        ar."id", step_stats.prior_pending_count, ar."current_step"
        USING ERRCODE = '23514';
    END IF;
  END IF;

  RETURN NULL;
END;
$$;

CREATE OR REPLACE FUNCTION "fn_approval_request_advancement_validate_at_commit"()
RETURNS TRIGGER
LANGUAGE plpgsql
AS $$
DECLARE
  prev_step RECORD;
BEGIN
  IF OLD."status" = 'PENDING'
    AND NEW."status" = 'PENDING'
    AND NEW."current_step" = OLD."current_step" + 1
  THEN
    SELECT "status", "acted_by_id", "acted_at"
    INTO prev_step
    FROM "approval_request_steps"
    WHERE "approval_request_id" = NEW."id"
      AND "step_order" = OLD."current_step";

    IF prev_step IS NULL
      OR prev_step."status" NOT IN ('APPROVED', 'SKIPPED')
      OR prev_step."acted_by_id" IS NULL
      OR prev_step."acted_at" IS NULL
    THEN
      RAISE EXCEPTION 'ApprovalRequest (%) advanced past step % without completed APPROVED/SKIPPED step',
        NEW."id", OLD."current_step"
        USING ERRCODE = '23514';
    END IF;
  END IF;

  RETURN NULL;
END;
$$;

CREATE CONSTRAINT TRIGGER "trg_approval_requests_advancement_validate_commit"
AFTER UPDATE
ON "approval_requests"
DEFERRABLE INITIALLY DEFERRED
FOR EACH ROW
EXECUTE FUNCTION "fn_approval_request_advancement_validate_at_commit"();

COMMIT;
