-- Add optional operations_details JSONB column on leads for Section A & Section B pre-fill
ALTER TABLE "leads" ADD COLUMN "operations_details" JSONB;
