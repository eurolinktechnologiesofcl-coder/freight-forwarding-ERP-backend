-- AlterTable: add Sea/Air job sheet and BL/AWB details to carrier_bookings
ALTER TABLE "carrier_bookings"
  ADD COLUMN "trade_direction" VARCHAR(20),
  ADD COLUMN "load_type" VARCHAR(20),
  ADD COLUMN "file_number" VARCHAR(80),
  ADD COLUMN "mrn_no" VARCHAR(80),
  ADD COLUMN "vessel_operator" VARCHAR(150),
  ADD COLUMN "freight_term" VARCHAR(20),
  ADD COLUMN "notify_party" VARCHAR(250),
  ADD COLUMN "bill_of_entry_no" VARCHAR(80),
  ADD COLUMN "bl_awb_details" JSONB;
