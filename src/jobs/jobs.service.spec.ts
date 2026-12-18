import {
  BadRequestException,
  ConflictException,
  ForbiddenException,
  NotFoundException,
} from '@nestjs/common';
import {
  AccountType,
  ApprovalEntityType,
  CreditCheckResult,
  CreditHoldReleaseType,
  JobBudgetLineApprovalStatus,
  JobBudgetLineSource,
  JobBudgetStatus,
  JobCreditCheckStatus,
} from '@prisma/client';
import { describe, expect, it, vi } from 'vitest';
import { JobsService } from './jobs.service.js';

function createApprovalsServiceMock() {
  return {
    submitTargetApproval: vi.fn(),
  };
}

function createService(
  prisma: ReturnType<typeof createPrismaMock>,
  approvalsService = createApprovalsServiceMock(),
) {
  return new JobsService(prisma as never, approvalsService as never);
}

function createPrismaMock() {
  const tx = {
    job: {
      findUnique: vi.fn(),
      aggregate: vi.fn(),
      update: vi.fn(),
    },
    customerCreditProfile: {
      findUnique: vi.fn(),
    },
    customerCreditCheck: {
      create: vi.fn(),
    },
    creditHoldRelease: {
      create: vi.fn(),
    },
    jobBudgetLine: {
      findMany: vi.fn(),
      findFirst: vi.fn(),
      create: vi.fn(),
      update: vi.fn(),
    },
    user: {
      findUnique: vi.fn(),
    },
    chargeCode: {
      findUnique: vi.fn(),
    },
    currency: {
      findUnique: vi.fn(),
    },
    arInvoiceLine: {
      count: vi.fn().mockResolvedValue(0),
    },
    auditLog: {
      create: vi.fn(),
    },
  };

  const prisma = {
    job: {
      findMany: vi.fn(),
      count: vi.fn(),
      findUnique: vi.fn(),
    },
    jobBudgetLine: {
      findMany: vi.fn(),
    },
    $transaction: vi.fn((cb: (client: typeof tx) => unknown) => cb(tx)),
    tx,
  };

  return prisma;
}

describe('JobsService', () => {
  it('lists jobs with pagination metadata', async () => {
    const prisma = createPrismaMock();
    prisma.job.findMany.mockResolvedValue([{ id: 'job-1', jobNo: 'JOB-202612-00001' }]);
    prisma.job.count.mockResolvedValue(1);

    const service = createService(prisma);
    const res = await service.listJobs({ page: 1, limit: 25 });

    expect(res.data).toHaveLength(1);
    expect(res.meta).toEqual({ page: 1, limit: 25, total: 1, totalPages: 1 });
  });

  it('throws NotFoundException when job is not found', async () => {
    const prisma = createPrismaMock();
    prisma.job.findUnique.mockResolvedValue(null);

    const service = createService(prisma);
    await expect(service.getJobById('missing-id')).rejects.toThrow(
      NotFoundException,
    );
  });

  it('clears credit check when total exposure is within credit limit', async () => {
    const prisma = createPrismaMock();
    prisma.tx.job.findUnique.mockResolvedValue({
      id: 'job-1',
      jobNo: 'JOB-202612-00001',
      customerId: 'cust-1',
      currencyId: 'cur-1',
      budgetRevenueTotal: '1000',
      closureStatus: 'OPEN',
      operationalStatus: 'CREATED',
      creditCheckStatus: 'PENDING',
      isCreditHold: false,
    });
    prisma.tx.customerCreditProfile.findUnique.mockResolvedValue({
      id: 'cp-1',
      currencyId: 'cur-1',
      creditLimit: '5000',
      isOnHold: false,
    });
    prisma.tx.job.aggregate.mockResolvedValue({
      _sum: { budgetRevenueTotal: '2000' },
    });
    prisma.tx.job.update.mockResolvedValue({
      id: 'job-1',
      creditCheckStatus: JobCreditCheckStatus.CLEARED,
      isCreditHold: false,
    });

    const service = createService(prisma);
    const updated = await service.runCreditCheck('job-1', 'user-1');

    expect(prisma.tx.customerCreditCheck.create).toHaveBeenCalledWith(
      expect.objectContaining({
        data: expect.objectContaining({
          result: CreditCheckResult.PASS,
        }),
      }),
    );
    expect(updated.isCreditHold).toBe(false);
    expect(updated.creditCheckStatus).toBe(JobCreditCheckStatus.CLEARED);
  });

  it('places job on credit hold when total exposure exceeds credit limit', async () => {
    const prisma = createPrismaMock();
    prisma.tx.job.findUnique.mockResolvedValue({
      id: 'job-1',
      jobNo: 'JOB-202612-00001',
      customerId: 'cust-1',
      currencyId: 'cur-1',
      budgetRevenueTotal: '4000',
      closureStatus: 'OPEN',
      operationalStatus: 'CREATED',
      creditCheckStatus: 'PENDING',
      isCreditHold: false,
    });
    prisma.tx.customerCreditProfile.findUnique.mockResolvedValue({
      id: 'cp-1',
      currencyId: 'cur-1',
      creditLimit: '5000',
      isOnHold: false,
    });
    prisma.tx.job.aggregate.mockResolvedValue({
      _sum: { budgetRevenueTotal: '2000' },
    });
    prisma.tx.job.update.mockResolvedValue({
      id: 'job-1',
      creditCheckStatus: JobCreditCheckStatus.ON_HOLD,
      isCreditHold: true,
    });

    const service = createService(prisma);
    const updated = await service.runCreditCheck('job-1', 'user-1');

    expect(prisma.tx.customerCreditCheck.create).toHaveBeenCalledWith(
      expect.objectContaining({
        data: expect.objectContaining({
          result: CreditCheckResult.CREDIT_HOLD,
        }),
      }),
    );
    expect(updated.isCreditHold).toBe(true);
    expect(updated.creditCheckStatus).toBe(JobCreditCheckStatus.ON_HOLD);
  });

  it('requires paymentReference for ADVANCE_PAYMENT credit hold release', async () => {
    const prisma = createPrismaMock();
    const service = createService(prisma);

    await expect(
      service.releaseCreditHold(
        'job-1',
        {
          releaseType: CreditHoldReleaseType.ADVANCE_PAYMENT,
          reason: 'Customer paid',
        },
        'user-1',
      ),
    ).rejects.toThrow(BadRequestException);
  });

  it('submits JOB_CREDIT_HOLD approval request on management approval', async () => {
    const prisma = createPrismaMock();
    const approvalsService = createApprovalsServiceMock();
    approvalsService.submitTargetApproval.mockResolvedValue({ id: 'apr-1' });
    prisma.job.findUnique.mockResolvedValue({
      id: 'job-1',
      jobNo: 'JOB-202612-00001',
      creditCheckStatus: JobCreditCheckStatus.ON_HOLD,
      isCreditHold: true,
    });

    const service = createService(prisma, approvalsService);
    const result = await service.releaseCreditHold(
      'job-1',
      {
        releaseType: CreditHoldReleaseType.MANAGEMENT_APPROVAL,
        reason: 'Approved by Finance Controller',
      },
      'user-1',
    );

    expect(approvalsService.submitTargetApproval).toHaveBeenCalledWith(
      ApprovalEntityType.JOB_CREDIT_HOLD,
      'job-1',
      'user-1',
      {
        comment: 'Approved by Finance Controller',
        workflowPolicySnapshot: {
          releaseReason: 'Approved by Finance Controller',
        },
      },
    );
    expect(prisma.tx.creditHoldRelease.create).not.toHaveBeenCalled();
    expect(result.isCreditHold).toBe(true);
    expect(result.creditCheckStatus).toBe(JobCreditCheckStatus.ON_HOLD);
  });

  it('rejects releasing a job that is not on credit hold via ADVANCE_PAYMENT', async () => {
    const prisma = createPrismaMock();
    prisma.tx.job.findUnique.mockResolvedValue({
      id: 'job-1',
      jobNo: 'JOB-202612-00001',
      customerId: 'cust-1',
      creditCheckStatus: JobCreditCheckStatus.CLEARED,
      isCreditHold: false,
      closureStatus: 'OPEN',
    });

    const service = createService(prisma);
    await expect(
      service.releaseCreditHold(
        'job-1',
        {
          releaseType: CreditHoldReleaseType.ADVANCE_PAYMENT,
          paymentReference: 'PAY-123',
          reason: 'Not needed',
        },
      'user-1',
      ),
    ).rejects.toThrow(ConflictException);
  });

  describe('Job Budget Management', () => {
    const jobId = 'job-1';
    const creatorId = 'user-creator';
    const financeId = 'user-finance';
    const opsId = 'user-ops';
    const salesOtherId = 'user-sales-other';
    const ccId = 'cc-doc';
    const currId = 'curr-inr';

    function mockUserPermissions(
      prisma: ReturnType<typeof createPrismaMock>,
      permissions: string[],
    ) {
      prisma.tx.user.findUnique.mockResolvedValue({
        isActive: true,
        userRoles: [
          {
            role: {
              rolePermissions: permissions.map((name) => ({
                permission: { name },
              })),
            },
          },
        ],
      });
    }

    function mockValidRefs(prisma: ReturnType<typeof createPrismaMock>) {
      prisma.tx.chargeCode.findUnique.mockResolvedValue({
        id: ccId,
        code: 'DOC',
        isActive: true,
        revenueAccount: {
          id: 'rev-4010',
          accountType: AccountType.REVENUE,
          isActive: true,
          isPosting: true,
        },
      });
      prisma.tx.currency.findUnique.mockResolvedValue({
        id: currId,
        code: 'INR',
        isActive: true,
      });
    }

    it('GET listBudgetLines returns only active (deletedAt: null) budget lines', async () => {
      const prisma = createPrismaMock();
      prisma.job.findUnique.mockResolvedValue({ id: jobId });
      prisma.jobBudgetLine.findMany.mockResolvedValue([
        {
          id: 'line-1',
          source: JobBudgetLineSource.QUOTATION,
          approvalStatus: JobBudgetLineApprovalStatus.APPROVED,
        },
      ]);

      const service = createService(prisma);
      const lines = await service.listBudgetLines(jobId);

      expect(prisma.jobBudgetLine.findMany).toHaveBeenCalledWith(
        expect.objectContaining({
          where: { jobId, deletedAt: null },
        }),
      );
      expect(lines).toHaveLength(1);
    });

    it.each([
      ['Job creator', creatorId, ['jobs.read']],
      ['Finance user', financeId, ['job_costing.update']],
      ['Operations user', opsId, ['jobs.update']],
    ])(
      '%s can add a MANUAL DRAFT budget line and recalculate totals + AuditLog',
      async (_label, actorId, perms) => {
        const prisma = createPrismaMock();
        prisma.tx.job.findUnique.mockResolvedValue({
          id: jobId,
          jobNo: 'JOB-202612-00003',
          createdById: creatorId,
          currencyId: currId,
          exchangeRateSnapshot: 0.003352,
          isReadOnly: false,
          closureStatus: 'OPEN',
        });
        mockUserPermissions(prisma, perms);
        mockValidRefs(prisma);
        prisma.tx.jobBudgetLine.create.mockResolvedValue({
          id: 'line-new',
          jobId,
          chargeCodeId: ccId,
          budgetRevenue: '1000',
          budgetCost: '0',
          currencyId: currId,
          exchangeRateSnapshot: '0.003352',
          source: JobBudgetLineSource.MANUAL,
          approvalStatus: JobBudgetLineApprovalStatus.DRAFT,
          createdById: actorId,
        });
        prisma.tx.jobBudgetLine.findMany.mockResolvedValue([
          { budgetRevenue: '500', budgetCost: '0' },
          { budgetRevenue: '1000', budgetCost: '0' },
        ]);

        const service = createService(prisma);
        const created = await service.addBudgetLine(
          jobId,
          { chargeCodeId: ccId, budgetRevenue: 1000 },
          actorId,
        );

        expect(created.source).toBe(JobBudgetLineSource.MANUAL);
        expect(created.approvalStatus).toBe(JobBudgetLineApprovalStatus.DRAFT);
        expect(prisma.tx.job.update).toHaveBeenCalledWith(
          expect.objectContaining({
            where: { id: jobId },
            data: expect.objectContaining({
              budgetStatus: JobBudgetStatus.FINALIZED,
            }),
          }),
        );
        expect(prisma.tx.auditLog.create).toHaveBeenCalledWith(
          expect.objectContaining({
            data: expect.objectContaining({
              userId: actorId,
              module: 'JOB_BUDGET',
              action: 'JOB_BUDGET_LINE_CREATED',
            }),
          }),
        );
      },
    );

    it('rejects unauthorised user adding a budget line', async () => {
      const prisma = createPrismaMock();
      prisma.tx.job.findUnique.mockResolvedValue({
        id: jobId,
        jobNo: 'JOB-202612-00003',
        createdById: creatorId,
        currencyId: currId,
        exchangeRateSnapshot: 1,
        isReadOnly: false,
        closureStatus: 'OPEN',
      });
      mockUserPermissions(prisma, ['jobs.read']);

      const service = createService(prisma);
      await expect(
        service.addBudgetLine(
          jobId,
          { chargeCodeId: ccId, budgetRevenue: 1000 },
          salesOtherId,
        ),
      ).rejects.toThrow(ForbiddenException);
    });

    it.each([
      ['Finance user', financeId, ['job_costing.update']],
      ['Operations user', opsId, ['jobs.update']],
      ['Original uploader', creatorId, ['jobs.read']],
    ])(
      '%s can edit a budget line, resetting status to DRAFT and logging before/after',
      async (_label, actorId, perms) => {
        const prisma = createPrismaMock();
        prisma.tx.job.findUnique.mockResolvedValue({
          id: jobId,
          jobNo: 'JOB-202612-00003',
          createdById: creatorId,
          currencyId: currId,
          exchangeRateSnapshot: 1,
          isReadOnly: false,
          closureStatus: 'OPEN',
        });
        prisma.tx.jobBudgetLine.findFirst.mockResolvedValue({
          id: 'line-1',
          jobId,
          chargeCodeId: ccId,
          budgetRevenue: '1000',
          budgetCost: '0',
          currencyId: currId,
          exchangeRateSnapshot: '1',
          source: JobBudgetLineSource.MANUAL,
          approvalStatus: JobBudgetLineApprovalStatus.APPROVED,
          createdById: creatorId,
          deletedAt: null,
        });
        mockUserPermissions(prisma, perms);
        mockValidRefs(prisma);
        prisma.tx.jobBudgetLine.update.mockResolvedValue({
          id: 'line-1',
          jobId,
          chargeCodeId: ccId,
          budgetRevenue: '1500',
          budgetCost: '0',
          currencyId: currId,
          exchangeRateSnapshot: '1',
          source: JobBudgetLineSource.MANUAL,
          approvalStatus: JobBudgetLineApprovalStatus.DRAFT,
          updatedById: actorId,
        });
        prisma.tx.jobBudgetLine.findMany.mockResolvedValue([
          { budgetRevenue: '1500', budgetCost: '0' },
        ]);

        const service = createService(prisma);
        const updated = await service.updateBudgetLine(
          jobId,
          'line-1',
          { budgetRevenue: 1500, reason: 'Updated rate' },
          actorId,
        );

        expect(updated.approvalStatus).toBe(JobBudgetLineApprovalStatus.DRAFT);
        expect(prisma.tx.auditLog.create).toHaveBeenCalledWith(
          expect.objectContaining({
            data: expect.objectContaining({
              action: 'JOB_BUDGET_LINE_UPDATED',
            }),
          }),
        );
      },
    );

    it('rejects unauthorised user editing another user line', async () => {
      const prisma = createPrismaMock();
      prisma.tx.job.findUnique.mockResolvedValue({
        id: jobId,
        jobNo: 'JOB-202612-00003',
        createdById: creatorId,
        currencyId: currId,
        exchangeRateSnapshot: 1,
        isReadOnly: false,
        closureStatus: 'OPEN',
      });
      prisma.tx.jobBudgetLine.findFirst.mockResolvedValue({
        id: 'line-1',
        jobId,
        createdById: creatorId,
        deletedAt: null,
      });
      mockUserPermissions(prisma, ['jobs.read']);

      const service = createService(prisma);
      await expect(
        service.updateBudgetLine(
          jobId,
          'line-1',
          { budgetRevenue: 1500 },
          salesOtherId,
        ),
      ).rejects.toThrow(ForbiddenException);
    });

    it('allows same user to self-approve their own budget line and records approver + timestamp', async () => {
      const prisma = createPrismaMock();
      prisma.tx.job.findUnique.mockResolvedValue({
        id: jobId,
        jobNo: 'JOB-202612-00003',
        createdById: creatorId,
        currencyId: currId,
        exchangeRateSnapshot: 1,
        isReadOnly: false,
        closureStatus: 'OPEN',
      });
      prisma.tx.jobBudgetLine.findFirst.mockResolvedValue({
        id: 'line-1',
        jobId,
        source: JobBudgetLineSource.MANUAL,
        approvalStatus: JobBudgetLineApprovalStatus.DRAFT,
        createdById: creatorId,
        updatedById: creatorId,
        deletedAt: null,
      });
      mockUserPermissions(prisma, ['jobs.read']);
      prisma.tx.jobBudgetLine.update.mockImplementation(
        async ({ data }: { data: Record<string, unknown> }) => ({
          id: 'line-1',
          ...data,
        }),
      );

      const service = createService(prisma);
      const approved = await service.approveBudgetLine(jobId, 'line-1', creatorId);

      expect(approved.approvalStatus).toBe(JobBudgetLineApprovalStatus.APPROVED);
      expect(approved.approvedById).toBe(creatorId);
      expect(approved.approvedAt).toBeInstanceOf(Date);
      expect(prisma.tx.auditLog.create).toHaveBeenCalledWith(
        expect.objectContaining({
          data: expect.objectContaining({
            action: 'JOB_BUDGET_LINE_APPROVED',
            userId: creatorId,
          }),
        }),
      );
    });

    it.each([
      ['Original uploader', creatorId, ['jobs.read']],
      ['Finance user', financeId, ['job_costing.finalize']],
      ['Operations user', opsId, ['jobs.update']],
    ])(
      '%s can soft-delete a line, excluding deleted lines from recalculated totals',
      async (_label, actorId, perms) => {
        const prisma = createPrismaMock();
        prisma.tx.job.findUnique.mockResolvedValue({
          id: jobId,
          jobNo: 'JOB-202612-00003',
          createdById: creatorId,
          currencyId: currId,
          exchangeRateSnapshot: 1,
          isReadOnly: false,
          closureStatus: 'OPEN',
        });
        prisma.tx.jobBudgetLine.findFirst.mockResolvedValue({
          id: 'line-manual',
          jobId,
          chargeCodeId: ccId,
          budgetRevenue: '1000',
          budgetCost: '0',
          currencyId: currId,
          exchangeRateSnapshot: '1',
          source: JobBudgetLineSource.MANUAL,
          approvalStatus: JobBudgetLineApprovalStatus.DRAFT,
          createdById: creatorId,
          deletedAt: null,
        });
        mockUserPermissions(prisma, perms);
        prisma.tx.arInvoiceLine.count.mockResolvedValue(0);
        // Only the original quotation-copied line remains active
        prisma.tx.jobBudgetLine.findMany.mockResolvedValue([
          { budgetRevenue: '250', budgetCost: '0' },
        ]);

        const service = createService(prisma);
        const res = await service.deleteBudgetLine(jobId, 'line-manual', actorId);

        expect(res.id).toBe('line-manual');
        expect(res.deletedAt).toBeInstanceOf(Date);
        expect(prisma.tx.jobBudgetLine.update).toHaveBeenCalledWith(
          expect.objectContaining({
            where: { id: 'line-manual' },
            data: expect.objectContaining({
              deletedById: actorId,
            }),
          }),
        );
        expect(prisma.tx.job.update).toHaveBeenCalledWith(
          expect.objectContaining({
            data: expect.objectContaining({
              budgetStatus: JobBudgetStatus.FINALIZED,
            }),
          }),
        );
        expect(prisma.tx.auditLog.create).toHaveBeenCalledWith(
          expect.objectContaining({
            data: expect.objectContaining({
              action: 'JOB_BUDGET_LINE_DELETED',
              userId: actorId,
            }),
          }),
        );
      },
    );

    it('rejects unauthorised user deleting a line and blocks deleting billed lines', async () => {
      const prisma = createPrismaMock();
      prisma.tx.job.findUnique.mockResolvedValue({
        id: jobId,
        jobNo: 'JOB-202612-00003',
        createdById: creatorId,
        currencyId: currId,
        exchangeRateSnapshot: 1,
        isReadOnly: false,
        closureStatus: 'OPEN',
      });
      prisma.tx.jobBudgetLine.findFirst.mockResolvedValue({
        id: 'line-1',
        jobId,
        chargeCodeId: ccId,
        createdById: creatorId,
        deletedAt: null,
      });
      mockUserPermissions(prisma, ['jobs.read']);

      const service = createService(prisma);
      await expect(
        service.deleteBudgetLine(jobId, 'line-1', salesOtherId),
      ).rejects.toThrow(ForbiddenException);

      mockUserPermissions(prisma, ['job_costing.update']);
      prisma.tx.arInvoiceLine.count.mockResolvedValue(1);
      await expect(
        service.deleteBudgetLine(jobId, 'line-1', financeId),
      ).rejects.toThrow(ConflictException);
    });

    it('rejects budget changes on CLOSED or read-only jobs', async () => {
      const prisma = createPrismaMock();
      prisma.tx.job.findUnique.mockResolvedValue({
        id: jobId,
        jobNo: 'JOB-202612-00003',
        createdById: creatorId,
        currencyId: currId,
        exchangeRateSnapshot: 1,
        isReadOnly: true,
        closureStatus: 'CLOSED',
      });

      const service = createService(prisma);
      await expect(
        service.addBudgetLine(
          jobId,
          { chargeCodeId: ccId, budgetRevenue: 1000 },
          financeId,
        ),
      ).rejects.toThrow(ConflictException);
    });

    it('propagates AuditLog failure to roll back transaction', async () => {
      const prisma = createPrismaMock();
      prisma.tx.job.findUnique.mockResolvedValue({
        id: jobId,
        jobNo: 'JOB-202612-00003',
        createdById: creatorId,
        currencyId: currId,
        exchangeRateSnapshot: 1,
        isReadOnly: false,
        closureStatus: 'OPEN',
      });
      mockUserPermissions(prisma, ['jobs.update']);
      mockValidRefs(prisma);
      prisma.tx.jobBudgetLine.create.mockResolvedValue({
        id: 'line-new',
        jobId,
        chargeCodeId: ccId,
        budgetRevenue: '100',
        budgetCost: '0',
        currencyId: currId,
        exchangeRateSnapshot: '1',
        source: JobBudgetLineSource.MANUAL,
        approvalStatus: JobBudgetLineApprovalStatus.DRAFT,
      });
      prisma.tx.jobBudgetLine.findMany.mockResolvedValue([
        { budgetRevenue: '100', budgetCost: '0' },
      ]);
      prisma.tx.auditLog.create.mockRejectedValue(new Error('Audit write failed'));

      const service = createService(prisma);
      await expect(
        service.addBudgetLine(
          jobId,
          { chargeCodeId: ccId, budgetRevenue: 100 },
          opsId,
        ),
      ).rejects.toThrow('Audit write failed');
    });

    it('allows last editor (updatedById === actorId, createdById !== actorId) to self-approve', async () => {
      const prisma = createPrismaMock();
      prisma.tx.job.findUnique.mockResolvedValue({
        id: jobId,
        jobNo: 'JOB-202612-00003',
        createdById: creatorId,
        currencyId: currId,
        exchangeRateSnapshot: 1,
        isReadOnly: false,
        closureStatus: 'OPEN',
      });
      const lastEditorId = 'user-last-editor';
      prisma.tx.jobBudgetLine.findFirst.mockResolvedValue({
        id: 'line-1',
        jobId,
        source: JobBudgetLineSource.MANUAL,
        approvalStatus: JobBudgetLineApprovalStatus.DRAFT,
        createdById: creatorId,
        updatedById: lastEditorId,
        deletedAt: null,
      });
      mockUserPermissions(prisma, ['jobs.read']);
      prisma.tx.jobBudgetLine.update.mockImplementation(
        async ({ data }: { data: Record<string, unknown> }) => ({
          id: 'line-1',
          ...data,
        }),
      );

      const service = createService(prisma);
      const approved = await service.approveBudgetLine(
        jobId,
        'line-1',
        lastEditorId,
      );

      expect(approved.approvalStatus).toBe(JobBudgetLineApprovalStatus.APPROVED);
      expect(approved.approvedById).toBe(lastEditorId);
    });

    it('denies non-Finance/non-Ops Job creator from editing or deleting another user line', async () => {
      const prisma = createPrismaMock();
      prisma.tx.job.findUnique.mockResolvedValue({
        id: jobId,
        jobNo: 'JOB-202612-00003',
        createdById: creatorId,
        currencyId: currId,
        exchangeRateSnapshot: 1,
        isReadOnly: false,
        closureStatus: 'OPEN',
      });
      prisma.tx.jobBudgetLine.findFirst.mockResolvedValue({
        id: 'line-other',
        jobId,
        chargeCodeId: ccId,
        createdById: 'other-uploader',
        deletedAt: null,
      });
      mockUserPermissions(prisma, ['jobs.read']);

      const service = createService(prisma);
      await expect(
        service.updateBudgetLine(
          jobId,
          'line-other',
          { budgetRevenue: 999 },
          creatorId,
        ),
      ).rejects.toThrow(ForbiddenException);

      await expect(
        service.deleteBudgetLine(jobId, 'line-other', creatorId),
      ).rejects.toThrow(ForbiddenException);
    });

    it('rejects cross-Job lineId on PATCH, approve, and DELETE with NotFoundException', async () => {
      const prisma = createPrismaMock();
      prisma.tx.job.findUnique.mockResolvedValue({
        id: jobId,
        jobNo: 'JOB-202612-00003',
        createdById: creatorId,
        currencyId: currId,
        exchangeRateSnapshot: 1,
        isReadOnly: false,
        closureStatus: 'OPEN',
      });
      prisma.tx.jobBudgetLine.findFirst.mockResolvedValue(null);

      const service = createService(prisma);
      await expect(
        service.updateBudgetLine(
          jobId,
          'line-from-other-job',
          { budgetRevenue: 100 },
          financeId,
        ),
      ).rejects.toThrow(NotFoundException);

      await expect(
        service.approveBudgetLine(jobId, 'line-from-other-job', financeId),
      ).rejects.toThrow(NotFoundException);

      await expect(
        service.deleteBudgetLine(jobId, 'line-from-other-job', financeId),
      ).rejects.toThrow(NotFoundException);
    });

    it('rejects PATCH, approve, and DELETE on soft-deleted lines with ConflictException', async () => {
      const prisma = createPrismaMock();
      prisma.tx.job.findUnique.mockResolvedValue({
        id: jobId,
        jobNo: 'JOB-202612-00003',
        createdById: creatorId,
        currencyId: currId,
        exchangeRateSnapshot: 1,
        isReadOnly: false,
        closureStatus: 'OPEN',
      });
      prisma.tx.jobBudgetLine.findFirst.mockResolvedValue({
        id: 'line-deleted',
        jobId,
        createdById: creatorId,
        deletedAt: new Date(),
      });

      const service = createService(prisma);
      await expect(
        service.updateBudgetLine(
          jobId,
          'line-deleted',
          { budgetRevenue: 100 },
          financeId,
        ),
      ).rejects.toThrow(ConflictException);

      await expect(
        service.approveBudgetLine(jobId, 'line-deleted', financeId),
      ).rejects.toThrow(ConflictException);

      await expect(
        service.deleteBudgetLine(jobId, 'line-deleted', financeId),
      ).rejects.toThrow(ConflictException);
    });

    it('denies inactive user (isActive: false) Finance/Ops budget authority', async () => {
      const prisma = createPrismaMock();
      prisma.tx.job.findUnique.mockResolvedValue({
        id: jobId,
        jobNo: 'JOB-202612-00003',
        createdById: creatorId,
        currencyId: currId,
        exchangeRateSnapshot: 1,
        isReadOnly: false,
        closureStatus: 'OPEN',
      });
      prisma.tx.user.findUnique.mockResolvedValue({
        isActive: false,
        userRoles: [
          {
            role: {
              rolePermissions: [
                { permission: { name: 'job_costing.finalize' } },
              ],
            },
          },
        ],
      });

      const service = createService(prisma);
      await expect(
        service.addBudgetLine(
          jobId,
          { chargeCodeId: ccId, budgetRevenue: 100 },
          financeId,
        ),
      ).rejects.toThrow(ForbiddenException);
    });

    it.each([
      ['ar_invoices.create'],
      ['ar_invoices.approve'],
      ['ap_bills.create'],
      ['journals.create'],
    ])(
      'denies Finance/Ops Job Budget authority when user only has %s',
      async (perm) => {
        const prisma = createPrismaMock();
        prisma.tx.job.findUnique.mockResolvedValue({
          id: jobId,
          jobNo: 'JOB-202612-00003',
          createdById: creatorId,
          currencyId: currId,
          exchangeRateSnapshot: 1,
          isReadOnly: false,
          closureStatus: 'OPEN',
        });
        mockUserPermissions(prisma, ['jobs.read', perm]);

        const service = createService(prisma);
        await expect(
          service.addBudgetLine(
            jobId,
            { chargeCodeId: ccId, budgetRevenue: 100 },
            salesOtherId,
          ),
        ).rejects.toThrow(ForbiddenException);
      },
    );
  });
});
