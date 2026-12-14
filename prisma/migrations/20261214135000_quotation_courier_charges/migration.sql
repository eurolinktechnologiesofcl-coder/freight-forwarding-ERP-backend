-- Add optional courier_charges column to quotations
ALTER TABLE "quotations" ADD COLUMN "courier_charges" DECIMAL(18,4);
