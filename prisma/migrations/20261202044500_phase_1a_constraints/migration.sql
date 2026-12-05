-- 1. Currency decimal places range check
ALTER TABLE "currencies"
  ADD CONSTRAINT "chk_currencies_decimal_places"
  CHECK ("decimal_places" >= 0 AND "decimal_places" <= 6);

-- 2. Exchange-rate effective range check
ALTER TABLE "exchange_rates"
  ADD CONSTRAINT "chk_exchange_rates_effective_range"
  CHECK ("effective_to" IS NULL OR "effective_to" > "effective_from");

-- 3. Exchange-rate non-overlapping half-open intervals [effective_from, effective_to) per currency pair
CREATE EXTENSION IF NOT EXISTS "btree_gist";

ALTER TABLE "exchange_rates"
  ADD CONSTRAINT "excl_exchange_rates_no_overlap"
  EXCLUDE USING gist (
    "from_currency_id" WITH =,
    "to_currency_id" WITH =,
    tsrange("effective_from", "effective_to", '[)') WITH &&
  );
