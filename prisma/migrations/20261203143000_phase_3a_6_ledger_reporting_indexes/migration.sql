-- Phase 3A.6-A: General Ledger Reporting Partial Indexes
-- Note: Prisma 6 schema syntax does not support partial WHERE predicates on @@index,
-- so these selective reporting indexes are managed directly in SQL.

-- 1. Partial composite index for chronological General Ledger & Trial Balance scans
--    covering only posted financial entries (POSTED and REVERSED).
CREATE INDEX IF NOT EXISTS "idx_je_posted_reporting_order"
  ON "journal_entries" ("posting_date", "posted_at", "entry_number", "id")
  WHERE "status" IN ('POSTED'::"JournalEntryStatus", 'REVERSED'::"JournalEntryStatus");

-- 2. Partial index for branch-filtered General Ledger, Trial Balance, and Account Activity queries.
CREATE INDEX IF NOT EXISTS "idx_je_branch_posted_posting_date"
  ON "journal_entries" ("branch_id", "posting_date")
  WHERE "branch_id" IS NOT NULL
    AND "status" IN ('POSTED'::"JournalEntryStatus", 'REVERSED'::"JournalEntryStatus");

-- 3. Partial dimension indexes on journal_entry_lines for taxTypeId and chargeCodeId filtering
--    (job_id, customer_id, and vendor_id already have indexes).
CREATE INDEX IF NOT EXISTS "idx_jel_tax_type_id"
  ON "journal_entry_lines" ("tax_type_id")
  WHERE "tax_type_id" IS NOT NULL;

CREATE INDEX IF NOT EXISTS "idx_jel_charge_code_id"
  ON "journal_entry_lines" ("charge_code_id")
  WHERE "charge_code_id" IS NOT NULL;
