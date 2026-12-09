-- SAL-07 Slice 2A: explicit pending budget and credit-check statuses on Job,
-- and nullable budget totals until JOB-02 financial mapping rules are finalized.
CREATE TYPE "JobBudgetStatus" AS ENUM ('PENDING', 'FINALIZED');
CREATE TYPE "JobCreditCheckStatus" AS ENUM ('PENDING', 'CLEARED', 'ON_HOLD');

ALTER TABLE "jobs"
  ALTER COLUMN "budget_revenue_total" DROP NOT NULL,
  ALTER COLUMN "budget_cost_total" DROP NOT NULL,
  ADD COLUMN "budget_status" "JobBudgetStatus" NOT NULL DEFAULT 'PENDING',
  ADD COLUMN "credit_check_status" "JobCreditCheckStatus" NOT NULL DEFAULT 'PENDING';
