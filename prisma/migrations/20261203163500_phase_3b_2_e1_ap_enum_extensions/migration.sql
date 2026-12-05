-- Phase 3B.2-E1: Extend ApprovalEntityType and ApprovalActionType enums
-- Note: PostgreSQL requires ALTER TYPE ... ADD VALUE outside a transaction
-- block when newly added values are referenced in subsequent DDL/CHECK constraints.

ALTER TYPE "ApprovalEntityType" ADD VALUE IF NOT EXISTS 'AP_BILL';
ALTER TYPE "ApprovalEntityType" ADD VALUE IF NOT EXISTS 'AP_PAYMENT';
ALTER TYPE "ApprovalEntityType" ADD VALUE IF NOT EXISTS 'AP_PAYMENT_BATCH';

ALTER TYPE "ApprovalActionType" ADD VALUE IF NOT EXISTS 'CANCELLED';
