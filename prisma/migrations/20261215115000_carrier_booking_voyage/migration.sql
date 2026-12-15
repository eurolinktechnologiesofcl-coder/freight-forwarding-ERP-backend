-- Add optional voyage column to carrier_bookings
ALTER TABLE "carrier_bookings" ADD COLUMN "voyage" VARCHAR(100);
