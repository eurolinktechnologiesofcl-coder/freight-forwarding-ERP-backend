-- Extend line immutability trigger to block INSERT into POSTED, REVERSED, or VOIDED journals
DROP TRIGGER IF EXISTS "trg_journal_entry_lines_immutability" ON "journal_entry_lines";

CREATE OR REPLACE FUNCTION "fn_journal_entry_lines_immutability"()
RETURNS TRIGGER
LANGUAGE plpgsql
AS $$
DECLARE
  parent_status "JournalEntryStatus";
BEGIN
  IF TG_OP = 'INSERT' THEN
    SELECT "status" INTO parent_status
    FROM "journal_entries"
    WHERE "id" = NEW."journal_entry_id";

    IF parent_status IN ('POSTED', 'REVERSED', 'VOIDED') THEN
      RAISE EXCEPTION 'Cannot INSERT lines into a % journal entry (%)', parent_status, NEW."journal_entry_id"
        USING ERRCODE = '23514';
    END IF;

    RETURN NEW;
  END IF;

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
BEFORE INSERT OR UPDATE OR DELETE
ON "journal_entry_lines"
FOR EACH ROW
EXECUTE FUNCTION "fn_journal_entry_lines_immutability"();
