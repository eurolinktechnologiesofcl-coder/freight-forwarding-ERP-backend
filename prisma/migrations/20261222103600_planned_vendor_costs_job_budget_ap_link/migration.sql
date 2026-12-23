-- AlterEnum
ALTER TYPE "JobBudgetLineSource" ADD VALUE IF NOT EXISTS 'COSTING';

-- AlterTable
ALTER TABLE "job_budget_lines"
  ADD COLUMN "vendor_id" UUID,
  ADD COLUMN "quantity" DECIMAL(18,4) NOT NULL DEFAULT 1,
  ADD COLUMN "unit_rate" DECIMAL(18,4) NOT NULL DEFAULT 0,
  ADD COLUMN "notes" VARCHAR(500);

-- CreateIndex
CREATE INDEX "job_budget_lines_job_id_vendor_id_idx"
  ON "job_budget_lines"("job_id", "vendor_id");

-- AddForeignKey
ALTER TABLE "job_budget_lines"
  ADD CONSTRAINT "job_budget_lines_vendor_id_fkey"
  FOREIGN KEY ("vendor_id") REFERENCES "vendors"("id")
  ON DELETE RESTRICT ON UPDATE CASCADE;

-- AlterTable
ALTER TABLE "ap_bill_lines"
  ADD COLUMN "job_budget_line_id" UUID;

-- CreateIndex
CREATE INDEX "ap_bill_lines_job_budget_line_id_idx"
  ON "ap_bill_lines"("job_budget_line_id");

-- AddForeignKey
ALTER TABLE "ap_bill_lines"
  ADD CONSTRAINT "ap_bill_lines_job_budget_line_id_fkey"
  FOREIGN KEY ("job_budget_line_id") REFERENCES "job_budget_lines"("id")
  ON DELETE RESTRICT ON UPDATE CASCADE;
