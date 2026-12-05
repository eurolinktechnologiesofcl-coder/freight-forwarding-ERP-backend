-- Acquire FOR SHARE on parent journal_entries during BEFORE INSERT on journal_entry_lines
-- to serialize concurrent line insertions against concurrent journal posting.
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
    WHERE "id" = NEW."journal_entry_id"
    FOR SHARE;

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
