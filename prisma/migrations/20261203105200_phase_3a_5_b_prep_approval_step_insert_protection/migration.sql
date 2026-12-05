BEGIN;

-- 1. Extend ApprovalRequestStep immutability trigger function to protect INSERT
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

  IF NEW."acted_by_id" IS NULL OR NEW."acted_at" IS NULL THEN
    RAISE EXCEPTION 'ApprovalRequestStep (%) transition to % requires non-null acted_by_id and acted_at',
      OLD."id", NEW."status"
      USING ERRCODE = '23514';
  END IF;

  RETURN NEW;
END;
$$;

DROP TRIGGER IF EXISTS "trg_approval_request_steps_immutability" ON "approval_request_steps";

CREATE TRIGGER "trg_approval_request_steps_immutability"
BEFORE INSERT OR UPDATE OR DELETE
ON "approval_request_steps"
FOR EACH ROW
EXECUTE FUNCTION "fn_approval_request_steps_immutability"();

-- 2. Extend deferred commit-time validation to cover both approval_requests and approval_request_steps
CREATE OR REPLACE FUNCTION "fn_approval_request_validate_at_commit"()
RETURNS TRIGGER
LANGUAGE plpgsql
AS $$
DECLARE
  target_ar_id UUID;
  ar RECORD;
  step_stats RECORD;
  prev_step RECORD;
BEGIN
  IF TG_TABLE_NAME = 'approval_requests' THEN
    target_ar_id := NEW."id";
  ELSE
    target_ar_id := COALESCE(NEW."approval_request_id", OLD."approval_request_id");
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

  IF TG_TABLE_NAME = 'approval_requests'
    AND TG_OP = 'UPDATE'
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

CREATE CONSTRAINT TRIGGER "trg_approval_request_steps_validate_commit"
AFTER INSERT OR UPDATE OR DELETE
ON "approval_request_steps"
DEFERRABLE INITIALLY DEFERRED
FOR EACH ROW
EXECUTE FUNCTION "fn_approval_request_validate_at_commit"();

COMMIT;
