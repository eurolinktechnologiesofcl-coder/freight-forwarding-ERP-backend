BEGIN;

ALTER TABLE "approval_requests"
  ADD COLUMN "journal_entry_id" UUID,
  ADD COLUMN "workflow_policy_snapshot" JSONB;

ALTER TABLE "approval_requests"
  ADD CONSTRAINT "approval_requests_journal_entry_id_fkey"
    FOREIGN KEY ("journal_entry_id")
    REFERENCES "journal_entries"("id")
    ON DELETE RESTRICT
    ON UPDATE CASCADE;

CREATE INDEX "approval_requests_journal_entry_id_idx"
  ON "approval_requests"("journal_entry_id");

CREATE UNIQUE INDEX "uq_approval_requests_pending_journal"
  ON "approval_requests"("journal_entry_id")
  WHERE "journal_entry_id" IS NOT NULL AND "status" = 'PENDING';

ALTER TABLE "approval_requests"
  DROP CONSTRAINT "chk_approval_requests_typed_target";

ALTER TABLE "approval_requests"
  ADD CONSTRAINT "chk_approval_requests_typed_target"
    CHECK (
      (
        ("costing_version_id" IS NOT NULL)::int +
        ("quotation_version_id" IS NOT NULL)::int +
        ("job_id" IS NOT NULL)::int +
        ("journal_entry_id" IS NOT NULL)::int
      ) = 1
      AND (
        ("entity_type" = 'COSTING_VERSION' AND "costing_version_id" IS NOT NULL)
        OR ("entity_type" = 'QUOTATION_VERSION' AND "quotation_version_id" IS NOT NULL)
        OR ("entity_type" IN ('JOB_CREDIT_HOLD', 'JOB_REOPEN') AND "job_id" IS NOT NULL)
        OR ("entity_type" = 'JOURNAL_ENTRY' AND "journal_entry_id" IS NOT NULL)
      )
    );

COMMIT;
