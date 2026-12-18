-- CreateEnum
CREATE TYPE "JobBudgetLineSource" AS ENUM ('QUOTATION', 'MANUAL');

-- CreateEnum
CREATE TYPE "JobBudgetLineApprovalStatus" AS ENUM ('DRAFT', 'APPROVED');

-- AlterTable
ALTER TABLE "job_budget_lines" ADD COLUMN     "approval_status" "JobBudgetLineApprovalStatus" NOT NULL DEFAULT 'APPROVED',
ADD COLUMN     "approved_at" TIMESTAMP(3),
ADD COLUMN     "approved_by_id" UUID,
ADD COLUMN     "created_by_id" UUID,
ADD COLUMN     "deleted_at" TIMESTAMP(3),
ADD COLUMN     "deleted_by_id" UUID,
ADD COLUMN     "source" "JobBudgetLineSource" NOT NULL DEFAULT 'QUOTATION',
ADD COLUMN     "updated_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
ADD COLUMN     "updated_by_id" UUID;

-- CreateIndex
CREATE INDEX "job_budget_lines_job_id_deleted_at_idx" ON "job_budget_lines"("job_id", "deleted_at");

-- AddForeignKey
ALTER TABLE "job_budget_lines" ADD CONSTRAINT "job_budget_lines_created_by_id_fkey" FOREIGN KEY ("created_by_id") REFERENCES "users"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "job_budget_lines" ADD CONSTRAINT "job_budget_lines_updated_by_id_fkey" FOREIGN KEY ("updated_by_id") REFERENCES "users"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "job_budget_lines" ADD CONSTRAINT "job_budget_lines_approved_by_id_fkey" FOREIGN KEY ("approved_by_id") REFERENCES "users"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "job_budget_lines" ADD CONSTRAINT "job_budget_lines_deleted_by_id_fkey" FOREIGN KEY ("deleted_by_id") REFERENCES "users"("id") ON DELETE SET NULL ON UPDATE CASCADE;
