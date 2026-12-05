BEGIN;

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
    COUNT(*) FILTER (WHERE "step_order" BETWEEN 1 AND ar."total_steps") AS in_range_step_rows,
    COUNT(*) FILTER (WHERE "status" = 'PENDING') AS pending_count,
    COUNT(*) FILTER (WHERE "status" = 'APPROVED') AS approved_count,
    COUNT(*) FILTER (WHERE "status" = 'REJECTED') AS rejected_count,
    COUNT(*) FILTER (WHERE "is_required" = true AND "status" <> 'APPROVED') AS unapproved_required_count,
    COUNT(*) FILTER (WHERE "status" = 'PENDING' AND "step_order" < ar."current_step") AS prior_pending_count,
    COUNT(*) FILTER (WHERE "step_order" >= ar."current_step" AND "status" <> 'PENDING') AS current_or_future_non_pending_count,
    COUNT(*) FILTER (WHERE "step_order" = ar."current_step") AS current_step_row_count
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
  ELSIF ar."status" = 'PENDING' THEN
    IF ar."total_steps" < 1 THEN
      RAISE EXCEPTION 'PENDING ApprovalRequest (%) must have total_steps >= 1 (got %)',
        ar."id", ar."total_steps"
        USING ERRCODE = '23514';
    END IF;

    IF COALESCE(step_stats.total_step_rows, 0) <> ar."total_steps" THEN
      RAISE EXCEPTION 'PENDING ApprovalRequest (%) has % step row(s) but total_steps is %',
        ar."id", COALESCE(step_stats.total_step_rows, 0), ar."total_steps"
        USING ERRCODE = '23514';
    END IF;

    IF COALESCE(step_stats.in_range_step_rows, 0) <> ar."total_steps" THEN
      RAISE EXCEPTION 'PENDING ApprovalRequest (%) must have contiguous steps 1..% (found % in range)',
        ar."id", ar."total_steps", COALESCE(step_stats.in_range_step_rows, 0)
        USING ERRCODE = '23514';
    END IF;

    IF COALESCE(step_stats.current_step_row_count, 0) <> 1 THEN
      RAISE EXCEPTION 'PENDING ApprovalRequest (%) is missing step row for current_step (%)',
        ar."id", ar."current_step"
        USING ERRCODE = '23514';
    END IF;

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

    IF COALESCE(step_stats.current_or_future_non_pending_count, 0) > 0 THEN
      RAISE EXCEPTION 'PENDING ApprovalRequest (%) has % non-PENDING step(s) at or after current_step (%)',
        ar."id", step_stats.current_or_future_non_pending_count, ar."current_step"
        USING ERRCODE = '23514';
    END IF;
  END IF;

  RETURN NULL;
END;
$$;

COMMIT;
