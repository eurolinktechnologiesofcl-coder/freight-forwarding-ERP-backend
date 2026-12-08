-- Set Booking defaults for unconfirmed bookings, update active-booking partial unique index,
-- and create concurrency-safe booking_no_seq sequence (SAL-07 Slice 1).
ALTER TABLE "bookings"
  ALTER COLUMN "status" SET DEFAULT 'PENDING_CONFIRMATION',
  ALTER COLUMN "confirmed_at" DROP NOT NULL,
  ALTER COLUMN "confirmed_at" DROP DEFAULT;

DROP INDEX IF EXISTS "uq_bookings_active_quotation_version";
CREATE UNIQUE INDEX "uq_bookings_active_quotation_version"
  ON "bookings"("quotation_version_id")
  WHERE "status" IN ('PENDING_CONFIRMATION', 'CONFIRMED');

CREATE SEQUENCE IF NOT EXISTS "booking_no_seq" START WITH 1 INCREMENT BY 1;
