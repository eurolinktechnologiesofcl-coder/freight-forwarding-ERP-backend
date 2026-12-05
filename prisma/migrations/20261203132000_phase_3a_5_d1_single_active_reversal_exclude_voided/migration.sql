BEGIN;

DROP INDEX IF EXISTS "uq_je_single_active_reversal";

CREATE UNIQUE INDEX "uq_je_single_active_reversal"
  ON "journal_entries"("reversed_entry_id")
  WHERE "reversed_entry_id" IS NOT NULL
    AND "status" <> 'VOIDED';

COMMIT;
