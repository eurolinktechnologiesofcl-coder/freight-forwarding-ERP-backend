-- AlterTable
ALTER TABLE "accounting_periods" ADD COLUMN "reopened_reason" TEXT;

-- Enforce accounting_periods containment within parent fiscal_years at the database level
CREATE OR REPLACE FUNCTION "fn_accounting_periods_check_fiscal_year_containment"()
RETURNS TRIGGER
LANGUAGE plpgsql
AS $$
DECLARE
  fy_row RECORD;
BEGIN
  IF TG_OP = 'UPDATE' AND OLD."fiscal_year_id" IS DISTINCT FROM NEW."fiscal_year_id" THEN
    IF OLD."fiscal_year_id" < NEW."fiscal_year_id" THEN
      PERFORM 1 FROM "fiscal_years" WHERE "id" = OLD."fiscal_year_id" FOR SHARE;
      SELECT "id", "start_date", "end_date" INTO fy_row FROM "fiscal_years" WHERE "id" = NEW."fiscal_year_id" FOR SHARE;
    ELSE
      SELECT "id", "start_date", "end_date" INTO fy_row FROM "fiscal_years" WHERE "id" = NEW."fiscal_year_id" FOR SHARE;
      PERFORM 1 FROM "fiscal_years" WHERE "id" = OLD."fiscal_year_id" FOR SHARE;
    END IF;
  ELSE
    SELECT "id", "start_date", "end_date" INTO fy_row FROM "fiscal_years" WHERE "id" = NEW."fiscal_year_id" FOR SHARE;
  END IF;

  IF fy_row."id" IS NULL THEN
    RAISE EXCEPTION 'Referenced fiscal year % does not exist', NEW."fiscal_year_id"
      USING ERRCODE = '23503';
  END IF;

  IF NEW."start_date" < fy_row."start_date" OR NEW."end_date" > fy_row."end_date" THEN
    RAISE EXCEPTION 'Accounting period dates (% to %) must be contained within fiscal year dates (% to %)',
      NEW."start_date", NEW."end_date", fy_row."start_date", fy_row."end_date"
      USING ERRCODE = '23514';
  END IF;

  RETURN NEW;
END;
$$;

CREATE TRIGGER "trg_accounting_periods_fiscal_year_containment"
BEFORE INSERT OR UPDATE OF "fiscal_year_id", "start_date", "end_date"
ON "accounting_periods"
FOR EACH ROW
EXECUTE FUNCTION "fn_accounting_periods_check_fiscal_year_containment"();

-- Prevent fiscal_years date updates from invalidating existing child accounting_periods
CREATE OR REPLACE FUNCTION "fn_fiscal_years_check_period_containment"()
RETURNS TRIGGER
LANGUAGE plpgsql
AS $$
BEGIN
  IF EXISTS (
    SELECT 1
    FROM "accounting_periods" p
    WHERE p."fiscal_year_id" = NEW."id"
      AND (p."start_date" < NEW."start_date" OR p."end_date" > NEW."end_date")
  ) THEN
    RAISE EXCEPTION 'Cannot update fiscal year dates (% to %): existing accounting periods would fall outside the fiscal year',
      NEW."start_date", NEW."end_date"
      USING ERRCODE = '23514';
  END IF;

  RETURN NEW;
END;
$$;

CREATE TRIGGER "trg_fiscal_years_period_containment"
BEFORE UPDATE OF "start_date", "end_date"
ON "fiscal_years"
FOR EACH ROW
EXECUTE FUNCTION "fn_fiscal_years_check_period_containment"();
