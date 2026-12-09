import { ForbiddenException } from '@nestjs/common';
import {
  ApprovalEntityType,
  ApprovalStepStatus,
  CreditHoldReleaseType,
  JobCreditCheckStatus,
  Prisma,
} from '@prisma/client';
import { describe, expect, it, vi } from 'vitest';
import { JobCreditHoldApprovalTargetHandler } from './job-credit-hold-approval.target-handler.js';

describe('JobCreditHoldApprovalTargetHandler', () => {
  it('enforces maker-checker segregation of duties for submitter', () => {
    const handler = new JobCreditHoldApprovalTargetHandler();

    expect(() =>
      handler.validateMakerChecker(
        'user-1',
        {
          entityType: ApprovalEntityType.JOB_CREDIT_HOLD,
          targetId: 'job-1',
          createdById: 'user-other',
          currencyId: 'cur-1',
          baseCurrencyId: 'cur-1',
          transactionAmount: new Prisma.Decimal(100),
          baseAmount: new Prisma.Decimal(100),
          workflowPolicySnapshot: null,
        },
        { requestedById: 'user-1' } as never,
      ),
    ).toThrow(ForbiddenException);
  });

  it('records creditHoldRelease with approvalRequestId and clears hold on approval', async () => {
    const handler = new JobCreditHoldApprovalTargetHandler();
    const tx = {
      approvalRequestStep: {
        findUnique: vi.fn().mockResolvedValue({
          status: ApprovalStepStatus.APPROVED,
          actedById: 'manager-1',
        }),
      },
      job: {
        findUniqueOrThrow: vi.fn().mockResolvedValue({
          id: 'job-1',
          jobNo: 'JOB-202612-00001',
          customerId: 'cust-1',
        }),
        update: vi.fn().mockResolvedValue({}),
      },
      approvalAction: {
        findFirst: vi.fn(),
      },
      creditHoldRelease: {
        create: vi.fn().mockResolvedValue({}),
      },
      auditLog: {
        create: vi.fn().mockResolvedValue({}),
      },
    };

    await handler.onRequestApproved(
      tx as never,
      {
        entityType: ApprovalEntityType.JOB_CREDIT_HOLD,
        targetId: 'job-1',
        createdById: 'sales-1',
        currencyId: 'cur-1',
        baseCurrencyId: 'cur-1',
        transactionAmount: new Prisma.Decimal(100),
        baseAmount: new Prisma.Decimal(100),
        workflowPolicySnapshot: null,
      },
      {
        id: 'apr-1',
        totalSteps: 1,
        requestedById: 'sales-1',
        workflowPolicySnapshot: { releaseReason: 'Customer VIP exception' },
      } as never,
    );

    expect(tx.creditHoldRelease.create).toHaveBeenCalledWith({
      data: {
        jobId: 'job-1',
        customerId: 'cust-1',
        releaseType: CreditHoldReleaseType.MANAGEMENT_APPROVAL,
        approvalRequestId: 'apr-1',
        paymentReference: null,
        releasedById: 'manager-1',
        reason: 'Customer VIP exception',
      },
    });
    expect(tx.job.update).toHaveBeenCalledWith({
      where: { id: 'job-1' },
      data: {
        isCreditHold: false,
        creditCheckStatus: JobCreditCheckStatus.CLEARED,
      },
    });
    expect(tx.auditLog.create).toHaveBeenCalledTimes(1);
  });

  it('logs rejection without clearing credit hold', async () => {
    const handler = new JobCreditHoldApprovalTargetHandler();
    const tx = {
      approvalRequestStep: {
        findUnique: vi.fn().mockResolvedValue({ actedById: 'manager-1' }),
      },
      auditLog: {
        create: vi.fn().mockResolvedValue({}),
      },
    };

    await handler.onRequestRejected(
      tx as never,
      {
        entityType: ApprovalEntityType.JOB_CREDIT_HOLD,
        targetId: 'job-1',
        createdById: 'sales-1',
        currencyId: 'cur-1',
        baseCurrencyId: 'cur-1',
        transactionAmount: new Prisma.Decimal(100),
        baseAmount: new Prisma.Decimal(100),
        workflowPolicySnapshot: null,
      },
      {
        id: 'apr-1',
        currentStep: 1,
        requestedById: 'sales-1',
      } as never,
      'Limit exceeded',
    );

    expect(tx.auditLog.create).toHaveBeenCalledWith({
      data: expect.objectContaining({
        userId: 'manager-1',
        module: 'jobs',
        action: 'JOB_CREDIT_HOLD_RELEASE_REJECTED',
      }),
    });
  });
});
