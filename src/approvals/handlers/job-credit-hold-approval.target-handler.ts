import {
  ConflictException,
  ForbiddenException,
  Injectable,
  NotFoundException,
} from '@nestjs/common';
import {
  ApprovalActionType,
  ApprovalEntityType,
  type ApprovalRequest,
  ApprovalStepStatus,
  CreditHoldReleaseType,
  JobClosureStatus,
  JobCreditCheckStatus,
  Prisma,
} from '@prisma/client';
import type {
  ApprovalTargetContext,
  ApprovalTargetHandler,
} from '../approval-target-handler.interface.js';

interface LockedAccountingConfigRow {
  id: string;
  base_currency_id: string;
}

interface LockedJobRow {
  id: string;
  job_no: string;
  customer_id: string;
  currency_id: string;
  exchange_rate_snapshot: Prisma.Decimal | string;
  budget_revenue_total: Prisma.Decimal | string | null;
  credit_check_status: JobCreditCheckStatus;
  is_credit_hold: boolean;
  closure_status: JobClosureStatus;
  is_read_only: boolean;
  created_by_id: string | null;
}

@Injectable()
export class JobCreditHoldApprovalTargetHandler
  implements ApprovalTargetHandler
{
  readonly entityType = ApprovalEntityType.JOB_CREDIT_HOLD;

  async lockAndValidateForSubmission(
    tx: Prisma.TransactionClient,
    targetId: string,
    actorId: string,
  ): Promise<ApprovalTargetContext> {
    return this.lockAndBuildContext(tx, targetId, actorId);
  }

  async lockTargetForDecision(
    tx: Prisma.TransactionClient,
    targetId: string,
  ): Promise<ApprovalTargetContext> {
    return this.lockAndBuildContext(tx, targetId);
  }

  private async lockAndBuildContext(
    tx: Prisma.TransactionClient,
    targetId: string,
    actorId?: string,
  ): Promise<ApprovalTargetContext> {
    const cfgRows = await tx.$queryRaw<LockedAccountingConfigRow[]>`
      SELECT id, base_currency_id
      FROM accounting_configs
      WHERE is_active = true
      ORDER BY id ASC
      FOR SHARE
    `;
    let baseCurrencyId: string | null = cfgRows[0]?.base_currency_id ?? null;
    if (!baseCurrencyId) {
      const baseCur = await tx.currency.findFirst({
        where: { isBase: true, isActive: true },
        select: { id: true },
      });
      baseCurrencyId = baseCur?.id ?? null;
    }

    const jobRows = await tx.$queryRaw<LockedJobRow[]>`
      SELECT
        id,
        job_no,
        customer_id,
        currency_id,
        exchange_rate_snapshot,
        budget_revenue_total,
        credit_check_status,
        is_credit_hold,
        closure_status,
        is_read_only,
        created_by_id
      FROM jobs
      WHERE id = ${targetId}::uuid
      FOR UPDATE
    `;
    const job = jobRows[0];
    if (!job) {
      throw new NotFoundException(`Job ${targetId} not found`);
    }

    if (job.is_read_only || job.closure_status === JobClosureStatus.CLOSED) {
      throw new ConflictException(
        `Cannot release credit hold on closed Job ${job.job_no}`,
      );
    }

    if (
      !job.is_credit_hold &&
      job.credit_check_status !== JobCreditCheckStatus.ON_HOLD
    ) {
      throw new ConflictException(
        `Job ${job.job_no} is not currently on credit hold`,
      );
    }

    const transactionAmount = new Prisma.Decimal(
      job.budget_revenue_total ?? 0,
    );
    const baseAmount = transactionAmount
      .mul(new Prisma.Decimal(job.exchange_rate_snapshot))
      .toDecimalPlaces(6, Prisma.Decimal.ROUND_HALF_UP);

    return {
      entityType: ApprovalEntityType.JOB_CREDIT_HOLD,
      targetId: job.id,
      createdById: job.created_by_id ?? actorId ?? '',
      currencyId: job.currency_id,
      baseCurrencyId,
      transactionAmount,
      baseAmount,
      workflowPolicySnapshot: null,
    };
  }

  async onRequestSubmitted(
    tx: Prisma.TransactionClient,
    context: ApprovalTargetContext,
    request: ApprovalRequest,
  ): Promise<void> {
    await tx.auditLog.create({
      data: {
        userId: request.requestedById,
        module: 'jobs',
        action: 'JOB_CREDIT_HOLD_RELEASE_REQUESTED',
        description: JSON.stringify({
          jobId: context.targetId,
          approvalRequestId: request.id,
          requestedById: request.requestedById,
        }),
      },
    });
  }

  async onRequestApproved(
    tx: Prisma.TransactionClient,
    context: ApprovalTargetContext,
    request: ApprovalRequest,
  ): Promise<void> {
    const finalStep = await tx.approvalRequestStep.findUnique({
      where: {
        approvalRequestId_stepOrder: {
          approvalRequestId: request.id,
          stepOrder: request.totalSteps,
        },
      },
      select: {
        status: true,
        actedById: true,
      },
    });

    if (
      !finalStep ||
      finalStep.status !== ApprovalStepStatus.APPROVED ||
      !finalStep.actedById
    ) {
      throw new ConflictException(
        `Approval request ${request.id} final step is not APPROVED`,
      );
    }

    const job = await tx.job.findUniqueOrThrow({
      where: { id: context.targetId },
      select: { id: true, jobNo: true, customerId: true },
    });

    let reason = this.extractReleaseReason(request.workflowPolicySnapshot);
    if (!reason) {
      const submittedAction = await tx.approvalAction.findFirst({
        where: {
          approvalRequestId: request.id,
          action: ApprovalActionType.SUBMITTED,
        },
        select: { comment: true },
      });
      reason = submittedAction?.comment?.trim() || null;
    }
    const finalReason = reason || 'Released by management approval';

    await tx.creditHoldRelease.create({
      data: {
        jobId: job.id,
        customerId: job.customerId,
        releaseType: CreditHoldReleaseType.MANAGEMENT_APPROVAL,
        approvalRequestId: request.id,
        paymentReference: null,
        releasedById: finalStep.actedById,
        reason: finalReason,
      },
    });

    await tx.job.update({
      where: { id: job.id },
      data: {
        isCreditHold: false,
        creditCheckStatus: JobCreditCheckStatus.CLEARED,
      },
    });

    await tx.auditLog.create({
      data: {
        userId: finalStep.actedById,
        module: 'jobs',
        action: 'JOB_CREDIT_HOLD_RELEASED',
        description: JSON.stringify({
          jobId: job.id,
          jobNo: job.jobNo,
          releaseType: CreditHoldReleaseType.MANAGEMENT_APPROVAL,
          approvalRequestId: request.id,
          reason: finalReason,
        }),
      },
    });
  }

  async onRequestRejected(
    tx: Prisma.TransactionClient,
    context: ApprovalTargetContext,
    request: ApprovalRequest,
    reason: string,
  ): Promise<void> {
    const rejectedStep = await tx.approvalRequestStep.findUnique({
      where: {
        approvalRequestId_stepOrder: {
          approvalRequestId: request.id,
          stepOrder: request.currentStep,
        },
      },
      select: { actedById: true },
    });

    await tx.auditLog.create({
      data: {
        userId: rejectedStep?.actedById ?? request.requestedById,
        module: 'jobs',
        action: 'JOB_CREDIT_HOLD_RELEASE_REJECTED',
        description: JSON.stringify({
          jobId: context.targetId,
          approvalRequestId: request.id,
          reason,
        }),
      },
    });
  }

  validateMakerChecker(
    actorId: string,
    _context: ApprovalTargetContext,
    request: ApprovalRequest,
  ): void {
    if (actorId === request.requestedById) {
      throw new ForbiddenException(
        'Submitter cannot approve, reject, or skip their own credit hold release request',
      );
    }
  }

  buildTargetCreateFields(
    targetId: string,
  ): Partial<Prisma.ApprovalRequestUncheckedCreateInput> {
    return { jobId: targetId };
  }

  buildPendingTargetWhere(targetId: string): Prisma.ApprovalRequestWhereInput {
    return {
      entityType: ApprovalEntityType.JOB_CREDIT_HOLD,
      jobId: targetId,
    };
  }

  private extractReleaseReason(snapshot: Prisma.JsonValue | null): string | null {
    if (
      snapshot &&
      typeof snapshot === 'object' &&
      !Array.isArray(snapshot) &&
      'releaseReason' in snapshot &&
      typeof snapshot.releaseReason === 'string'
    ) {
      const trimmed = snapshot.releaseReason.trim();
      return trimmed.length > 0 ? trimmed : null;
    }
    return null;
  }
}
