-- Add PENDING_CONFIRMATION status to BookingStatus for two-step booking workflow (SAL-07 Slice 1)
-- PostgreSQL requires ALTER TYPE ... ADD VALUE to commit before referencing the new value in DDL/indexes.
ALTER TYPE "BookingStatus" ADD VALUE IF NOT EXISTS 'PENDING_CONFIRMATION';
