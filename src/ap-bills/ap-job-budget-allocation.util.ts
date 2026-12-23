import {
  ConflictException,
  UnprocessableEntityException,
} from '@nestjs/common';
import { ApBillStatus, Prisma } from '@prisma/client';

export interface JobBudgetAllocationLineInput {
  jobBudgetLineId: string | null;
  jobId: string | null;
  lineAmount: Prisma.Decimal;
}

/**
 * Locks referenced JobBudgetLine rows in deterministic UUID order (FOR UPDATE)
 * and validates vendor, currency, job, status, and remaining planned cost
 * within the caller's active database transaction.
 */
export async function lockAndValidateJobBudgetAllocations(
  tx: Prisma.TransactionClient,
  params: {
    vendorId: string;
    currencyId: string;
    headerJobId: string | null;
    lines: JobBudgetAllocationLineInput[];
    excludeBillId?: string;
  },
): Promise<void> {
  const requestedByLineId = new Map<string, Prisma.Decimal>();
  const requestedJobByLineId = new Map<string, Set<string | null>>();

  for (const line of params.lines) {
    if (!line.jobBudgetLineId) continue;
    const prev =
      requestedByLineId.get(line.jobBudgetLineId) ?? new Prisma.Decimal(0);
    requestedByLineId.set(
      line.jobBudgetLineId,
      prev.add(new Prisma.Decimal(line.lineAmount)),
    );
    const effectiveJobId = line.jobId ?? params.headerJobId ?? null;
    const jobSet = requestedJobByLineId.get(line.jobBudgetLineId) ?? new Set();
    jobSet.add(effectiveJobId);
    requestedJobByLineId.set(line.jobBudgetLineId, jobSet);
  }

  if (requestedByLineId.size === 0) {
    return;
  }

  const sortedIds = Array.from(requestedByLineId.keys()).sort((a, b) =>
    a.localeCompare(b),
  );

  const lockedRows = await tx.$queryRaw<
    Array<{
      id: string;
      job_id: string;
      charge_code_id: string;
      vendor_id: string | null;
      currency_id: string;
      budget_cost: Prisma.Decimal | string;
      approval_status: string;
      deleted_at: Date | null;
    }>
  >`
    SELECT
      id,
      job_id,
      charge_code_id,
      vendor_id,
      currency_id,
      budget_cost,
      approval_status::text AS approval_status,
      deleted_at
    FROM job_budget_lines
    WHERE id = ANY(${sortedIds}::uuid[])
    ORDER BY id ASC
    FOR UPDATE
  `;

  const byId = new Map(lockedRows.map((r) => [r.id, r]));

  for (const budgetLineId of sortedIds) {
    const budgetLine = byId.get(budgetLineId);
    if (!budgetLine || budgetLine.deleted_at !== null) {
      throw new UnprocessableEntityException(
        `Job budget line ${budgetLineId} not found or deleted`,
      );
    }
    if (budgetLine.approval_status !== 'APPROVED') {
      throw new UnprocessableEntityException(
        `Job budget line ${budgetLineId} must be APPROVED before AP import`,
      );
    }
    if (!budgetLine.vendor_id || budgetLine.vendor_id !== params.vendorId) {
      throw new UnprocessableEntityException(
        `Job budget line ${budgetLineId} vendor does not match AP bill vendor`,
      );
    }
    if (budgetLine.currency_id !== params.currencyId) {
      throw new UnprocessableEntityException(
        `Job budget line ${budgetLineId} currency does not match AP bill currency`,
      );
    }
    const lineJobs = requestedJobByLineId.get(budgetLineId) ?? new Set();
    for (const lineJobId of lineJobs) {
      if (!lineJobId || lineJobId !== budgetLine.job_id) {
        throw new UnprocessableEntityException(
          `Job budget line ${budgetLineId} does not belong to the selected Job`,
        );
      }
    }
  }

  const existingBillLines =
    typeof tx.apBillLine?.findMany === 'function'
      ? await tx.apBillLine.findMany({
          where: {
            jobBudgetLineId: { in: sortedIds },
            ...(params.excludeBillId
              ? { billId: { not: params.excludeBillId } }
              : {}),
          },
          select: {
            jobBudgetLineId: true,
            lineAmount: true,
            bill: { select: { status: true } },
          },
        })
      : [];

  const allocatedByLineId = new Map<string, Prisma.Decimal>();
  for (const abl of existingBillLines) {
    if (!abl.jobBudgetLineId) continue;
    if (
      abl.bill.status !== ApBillStatus.DRAFT &&
      abl.bill.status !== ApBillStatus.PENDING_APPROVAL &&
      abl.bill.status !== ApBillStatus.APPROVED &&
      abl.bill.status !== ApBillStatus.POSTED
    ) {
      continue;
    }
    const prev =
      allocatedByLineId.get(abl.jobBudgetLineId) ?? new Prisma.Decimal(0);
    allocatedByLineId.set(
      abl.jobBudgetLineId,
      prev.add(new Prisma.Decimal(abl.lineAmount)),
    );
  }

  for (const budgetLineId of sortedIds) {
    const budgetLine = byId.get(budgetLineId)!;
    const planned = new Prisma.Decimal(budgetLine.budget_cost);
    const alreadyAllocated =
      allocatedByLineId.get(budgetLineId) ?? new Prisma.Decimal(0);
    const requested = requestedByLineId.get(budgetLineId)!;
    const remaining = planned.sub(alreadyAllocated);

    if (requested.gt(remaining)) {
      throw new ConflictException(
        `Allocation (${requested.toFixed(2)}) exceeds remaining planned cost (${remaining.gt(0) ? remaining.toFixed(2) : '0.00'}) for Job budget line ${budgetLineId}`,
      );
    }
  }
}
