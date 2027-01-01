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
import { plainToInstance } from 'class-transformer';
import { validateSync } from 'class-validator';
import { describe, expect, it, vi } from 'vitest';
import { CreateDirectJobDto } from './dto/create-direct-job.dto.js';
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
    vendor: {
      findUnique: vi.fn(),
    },
    apBillLine: {
      findMany: vi.fn().mockResolvedValue([]),
    },
    arInvoiceLine: {
      count: vi.fn().mockResolvedValue(0),
    },
    auditLog: {
      create: vi.fn(),
    },
    $queryRaw: vi.fn().mockImplementation((strings: TemplateStringsArray) => {
      const sql = strings.join(' ');
      if (sql.includes('FROM jobs')) {
        return Promise.resolve([{ id: 'job-1' }]);
      }
      if (sql.includes('FROM job_budget_lines')) {
        return Promise.resolve([{ id: 'line-1' }]);
      }
      return Promise.resolve([]);
    }),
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

  describe('Planned Vendor Costs & AP Allocation Protection (Phase 3)', () => {
    const jobId = 'job-pvc-1';
    const ccId = 'cc-frt-1';
    const currId = 'curr-inr-1';
    const vendorId = 'vendor-a-1';
    const vendorBId = 'vendor-b-1';
    const creatorId = 'user-creator-1';
    const opsId = 'user-ops-1';
    const otherUserId = 'user-other-1';

    function setupValidJobAndRefs(prisma: ReturnType<typeof createPrismaMock>) {
      prisma.tx.job.findUnique.mockResolvedValue({
        id: jobId,
        jobNo: 'JOB-202612-00058',
        createdById: creatorId,
        currencyId: currId,
        exchangeRateSnapshot: 1,
        isReadOnly: false,
        closureStatus: 'OPEN',
      });
      prisma.tx.chargeCode.findUnique.mockResolvedValue({
        id: ccId,
        code: 'FRT',
        isActive: true,
        revenueAccount: null,
      });
      prisma.tx.currency.findUnique.mockResolvedValue({
        id: currId,
        code: 'INR',
        isActive: true,
        decimalPlaces: 2,
      });
      prisma.tx.vendor.findUnique.mockResolvedValue({
        id: vendorId,
        code: 'VEN-A',
        isActive: true,
      });
      prisma.tx.jobBudgetLine.findMany.mockResolvedValue([]);
    }

    it('creates a planned vendor cost with quantity * unitRate calculation and notes', async () => {
      const prisma = createPrismaMock();
      setupValidJobAndRefs(prisma);
      prisma.tx.user.findUnique.mockResolvedValue({
        isActive: true,
        userRoles: [
          {
            role: {
              rolePermissions: [
                { permission: { name: 'job_budget.create' } },
              ],
            },
          },
        ],
      });
      prisma.tx.jobBudgetLine.create.mockImplementation(
        async ({ data }: { data: Record<string, unknown> }) => ({
          id: 'line-pvc-1',
          ...data,
        }),
      );

      const service = createService(prisma);
      const created = await service.addBudgetLine(
        jobId,
        {
          chargeCodeId: ccId,
          vendorId,
          quantity: 2.5,
          unitRate: 400.125,
          budgetRevenue: 0,
          notes: '  Ocean freight leg  ',
        },
        opsId,
      );

      expect(String(created.quantity)).toBe('2.5');
      expect(String(created.unitRate)).toBe('400.125');
      // 2.5 * 400.125 = 1000.3125 -> rounded half-up to INR 2 decimal places = 1000.31
      expect(String(created.budgetCost)).toBe('1000.31');
      expect(created.vendorId).toBe(vendorId);
      expect(created.notes).toBe('Ocean freight leg');
    });

    it('rejects inactive or missing vendor and inactive currency', async () => {
      const prisma = createPrismaMock();
      setupValidJobAndRefs(prisma);
      prisma.tx.user.findUnique.mockResolvedValue({
        isActive: true,
        userRoles: [
          {
            role: {
              rolePermissions: [{ permission: { name: 'job_budget.create' } }],
            },
          },
        ],
      });
      prisma.tx.vendor.findUnique.mockResolvedValue({
        id: vendorId,
        code: 'VEN-INACTIVE',
        isActive: false,
      });

      const service = createService(prisma);
      await expect(
        service.addBudgetLine(
          jobId,
          {
            chargeCodeId: ccId,
            vendorId,
            quantity: 1,
            unitRate: 1000,
            budgetRevenue: 0,
          },
          opsId,
        ),
      ).rejects.toThrow('Vendor VEN-INACTIVE is inactive');

      prisma.tx.vendor.findUnique.mockResolvedValue({
        id: vendorId,
        code: 'VEN-A',
        isActive: true,
      });
      prisma.tx.currency.findUnique.mockResolvedValue({
        id: currId,
        code: 'INR',
        isActive: false,
        decimalPlaces: 2,
      });

      await expect(
        service.addBudgetLine(
          jobId,
          {
            chargeCodeId: ccId,
            vendorId,
            quantity: 1,
            unitRate: 1000,
            budgetRevenue: 0,
          },
          opsId,
        ),
      ).rejects.toThrow('Currency INR is inactive');
    });

    it('allows updating, deleting, and same-person approving eligible unallocated lines', async () => {
      const prisma = createPrismaMock();
      setupValidJobAndRefs(prisma);
      prisma.tx.user.findUnique.mockResolvedValue({
        isActive: true,
        userRoles: [
          {
            role: {
              rolePermissions: [
                { permission: { name: 'job_budget.update' } },
                { permission: { name: 'job_budget.approve' } },
                { permission: { name: 'job_budget.delete' } },
              ],
            },
          },
        ],
      });
      prisma.tx.jobBudgetLine.findFirst.mockResolvedValue({
        id: 'line-1',
        jobId,
        chargeCodeId: ccId,
        vendorId,
        quantity: '1',
        unitRate: '1000',
        budgetCost: '1000',
        budgetRevenue: '0',
        currencyId: currId,
        exchangeRateSnapshot: '1',
        notes: null,
        createdById: opsId,
        updatedById: null,
        deletedAt: null,
        approvalStatus: JobBudgetLineApprovalStatus.DRAFT,
      });
      prisma.tx.jobBudgetLine.update.mockImplementation(
        async ({ data }: { data: Record<string, unknown> }) => ({
          id: 'line-1',
          jobId,
          ...data,
        }),
      );

      const service = createService(prisma);
      const updated = await service.updateBudgetLine(
        jobId,
        'line-1',
        { quantity: 2, unitRate: 600 },
        opsId,
      );
      expect(String(updated.budgetCost)).toBe('1200');

      const approved = await service.approveBudgetLine(jobId, 'line-1', opsId);
      expect(approved.approvalStatus).toBe(JobBudgetLineApprovalStatus.APPROVED);

      const deleted = await service.deleteBudgetLine(jobId, 'line-1', opsId);
      expect(deleted.id).toBe('line-1');
      expect(deleted.deletedAt).toBeInstanceOf(Date);
    });

    it.each(['DRAFT', 'PENDING_APPROVAL', 'APPROVED', 'POSTED'] as const)(
      'blocks deletion, vendor/currency change, and reduction below allocated %s AP amount',
      async (billStatus) => {
        const prisma = createPrismaMock();
        setupValidJobAndRefs(prisma);
        prisma.tx.user.findUnique.mockResolvedValue({
          isActive: true,
          userRoles: [
            {
              role: {
                rolePermissions: [
                  { permission: { name: 'job_budget.update' } },
                  { permission: { name: 'job_budget.delete' } },
                ],
              },
            },
          ],
        });
        prisma.tx.jobBudgetLine.findFirst.mockResolvedValue({
          id: 'line-alloc-1',
          jobId,
          chargeCodeId: ccId,
          vendorId,
          quantity: '1',
          unitRate: '1000',
          budgetCost: '1000',
          budgetRevenue: '0',
          currencyId: currId,
          exchangeRateSnapshot: '1',
          notes: null,
          createdById: opsId,
          deletedAt: null,
          approvalStatus: JobBudgetLineApprovalStatus.APPROVED,
        });
        prisma.tx.apBillLine.findMany.mockResolvedValue([
          { lineAmount: '600', bill: { status: billStatus } },
        ]);

        const service = createService(prisma);

        // Delete blocked
        await expect(
          service.deleteBudgetLine(jobId, 'line-alloc-1', opsId),
        ).rejects.toThrow(ConflictException);

        // Vendor change blocked
        await expect(
          service.updateBudgetLine(
            jobId,
            'line-alloc-1',
            { vendorId: vendorBId },
            opsId,
          ),
        ).rejects.toThrow(ConflictException);

        // Currency change blocked
        await expect(
          service.updateBudgetLine(
            jobId,
            'line-alloc-1',
            { currencyId: 'curr-usd-1' },
            opsId,
          ),
        ).rejects.toThrow(ConflictException);

        // Reducing budgetCost below 600 blocked
        await expect(
          service.updateBudgetLine(
            jobId,
            'line-alloc-1',
            { budgetCost: 500 },
            opsId,
          ),
        ).rejects.toThrow(ConflictException);
      },
    );

    it('releases allocations from REJECTED and REVERSED AP bills so line can be edited and deleted', async () => {
      const prisma = createPrismaMock();
      setupValidJobAndRefs(prisma);
      prisma.tx.user.findUnique.mockResolvedValue({
        isActive: true,
        userRoles: [
          {
            role: {
              rolePermissions: [
                { permission: { name: 'job_budget.update' } },
                { permission: { name: 'job_budget.delete' } },
              ],
            },
          },
        ],
      });
      prisma.tx.jobBudgetLine.findFirst.mockResolvedValue({
        id: 'line-rel-1',
        jobId,
        chargeCodeId: ccId,
        vendorId,
        quantity: '1',
        unitRate: '1000',
        budgetCost: '1000',
        budgetRevenue: '0',
        currencyId: currId,
        exchangeRateSnapshot: '1',
        notes: null,
        createdById: opsId,
        deletedAt: null,
        approvalStatus: JobBudgetLineApprovalStatus.APPROVED,
      });
      prisma.tx.apBillLine.findMany.mockResolvedValue([
        { lineAmount: '600', bill: { status: 'REJECTED' } },
        { lineAmount: '400', bill: { status: 'REVERSED' } },
      ]);
      prisma.tx.jobBudgetLine.update.mockResolvedValue({
        id: 'line-rel-1',
        budgetCost: '500',
      });

      const service = createService(prisma);
      const updated = await service.updateBudgetLine(
        jobId,
        'line-rel-1',
        { budgetCost: 500 },
        opsId,
      );
      expect(String(updated.budgetCost)).toBe('500');

      const deleted = await service.deleteBudgetLine(jobId, 'line-rel-1', opsId);
      expect(deleted.id).toBe('line-rel-1');
    });

    it.each([
      ['ap_bills.approve'],
      ['ar_invoices.post'],
      ['approvals.approve'],
      ['quotations.create'],
      ['users.create'],
    ])(
      'denies editing or deleting another user line with only %s (no wildcard)',
      async (unrelatedPerm) => {
        const prisma = createPrismaMock();
        setupValidJobAndRefs(prisma);
        prisma.tx.user.findUnique.mockResolvedValue({
          isActive: true,
          userRoles: [
            {
              role: {
                rolePermissions: [
                  { permission: { name: 'jobs.read' } },
                  { permission: { name: unrelatedPerm } },
                ],
              },
            },
          ],
        });
        prisma.tx.jobBudgetLine.findFirst.mockResolvedValue({
          id: 'line-other-1',
          jobId,
          chargeCodeId: ccId,
          vendorId: null,
          quantity: '1',
          unitRate: '0',
          budgetCost: '0',
          budgetRevenue: '2000',
          currencyId: currId,
          exchangeRateSnapshot: '1',
          createdById: creatorId,
          deletedAt: null,
        });

        const service = createService(prisma);
        await expect(
          service.updateBudgetLine(
            jobId,
            'line-other-1',
            { budgetRevenue: 1500 },
            otherUserId,
          ),
        ).rejects.toThrow(ForbiddenException);

        await expect(
          service.deleteBudgetLine(jobId, 'line-other-1', otherUserId),
        ).rejects.toThrow(ForbiddenException);
      },
    );

    function mockPermissions(
      prisma: ReturnType<typeof createPrismaMock>,
      perms: string[],
    ) {
      prisma.tx.user.findUnique.mockResolvedValue({
        isActive: true,
        userRoles: [
          {
            role: {
              rolePermissions: perms.map((name) => ({
                permission: { name },
              })),
            },
          },
        ],
      });
    }

    it('allows Operations Executive (jobs.update, job_costing.update) operational create/update/delete, but blocks cross-user approval', async () => {
      const prisma = createPrismaMock();
      setupValidJobAndRefs(prisma);
      mockPermissions(prisma, ['jobs.read', 'jobs.update', 'job_costing.update']);

      prisma.tx.jobBudgetLine.create.mockResolvedValue({
        id: 'line-ops-new',
        jobId,
        chargeCodeId: ccId,
        vendorId,
        budgetCost: '1000',
        budgetRevenue: '0',
      });
      prisma.tx.jobBudgetLine.findFirst.mockResolvedValue({
        id: 'line-other-user',
        jobId,
        chargeCodeId: ccId,
        vendorId,
        quantity: '1',
        unitRate: '1000',
        budgetCost: '1000',
        budgetRevenue: '0',
        currencyId: currId,
        exchangeRateSnapshot: '1',
        notes: null,
        createdById: creatorId,
        updatedById: null,
        deletedAt: null,
        approvalStatus: JobBudgetLineApprovalStatus.DRAFT,
      });
      prisma.tx.jobBudgetLine.update.mockResolvedValue({
        id: 'line-other-user',
        budgetCost: '900',
      });

      const service = createService(prisma);

      // Permitted operational actions
      const created = await service.addBudgetLine(
        jobId,
        { chargeCodeId: ccId, vendorId, quantity: 1, unitRate: 1000, budgetRevenue: 0 },
        opsId,
      );
      expect(created.id).toBe('line-ops-new');

      const updated = await service.updateBudgetLine(
        jobId,
        'line-other-user',
        { budgetCost: 900 },
        opsId,
      );
      expect(String(updated.budgetCost)).toBe('900');

      const deleted = await service.deleteBudgetLine(jobId, 'line-other-user', opsId);
      expect(deleted.id).toBe('line-other-user');

      // Cross-user approval blocked via legacy permissions
      await expect(
        service.approveBudgetLine(jobId, 'line-other-user', opsId),
      ).rejects.toThrow(ForbiddenException);
    });

    it('grants Accountant and Finance Controller full cross-user Job Budget authority via job_budget.*', async () => {
      const prisma = createPrismaMock();
      setupValidJobAndRefs(prisma);
      mockPermissions(prisma, [
        'jobs.read',
        'job_budget.create',
        'job_budget.update',
        'job_budget.delete',
        'job_budget.approve',
      ]);

      prisma.tx.jobBudgetLine.findFirst.mockResolvedValue({
        id: 'line-other-user',
        jobId,
        chargeCodeId: ccId,
        vendorId,
        quantity: '1',
        unitRate: '1000',
        budgetCost: '1000',
        budgetRevenue: '0',
        currencyId: currId,
        exchangeRateSnapshot: '1',
        notes: null,
        createdById: creatorId,
        updatedById: null,
        deletedAt: null,
        approvalStatus: JobBudgetLineApprovalStatus.DRAFT,
      });
      prisma.tx.jobBudgetLine.update.mockResolvedValue({
        id: 'line-other-user',
        approvalStatus: JobBudgetLineApprovalStatus.APPROVED,
      });

      const service = createService(prisma);
      const approved = await service.approveBudgetLine(
        jobId,
        'line-other-user',
        otherUserId,
      );
      expect(approved.approvalStatus).toBe(JobBudgetLineApprovalStatus.APPROVED);
    });

    it('preserves ownership-based and same-person approval for creator and last editor', async () => {
      const prisma = createPrismaMock();
      setupValidJobAndRefs(prisma);
      mockPermissions(prisma, ['jobs.read', 'jobs.update']);

      prisma.tx.jobBudgetLine.findFirst.mockResolvedValue({
        id: 'line-own-1',
        jobId,
        chargeCodeId: ccId,
        vendorId,
        quantity: '1',
        unitRate: '500',
        budgetCost: '500',
        budgetRevenue: '0',
        currencyId: currId,
        exchangeRateSnapshot: '1',
        notes: null,
        createdById: creatorId,
        updatedById: opsId,
        deletedAt: null,
        approvalStatus: JobBudgetLineApprovalStatus.DRAFT,
      });
      prisma.tx.jobBudgetLine.update.mockResolvedValue({
        id: 'line-own-1',
        approvalStatus: JobBudgetLineApprovalStatus.APPROVED,
      });

      const service = createService(prisma);

      // Creator can approve own line
      const byCreator = await service.approveBudgetLine(jobId, 'line-own-1', creatorId);
      expect(byCreator.approvalStatus).toBe(JobBudgetLineApprovalStatus.APPROVED);

      // Last editor (same-person editing & approval) can approve
      const byEditor = await service.approveBudgetLine(jobId, 'line-own-1', opsId);
      expect(byEditor.approvalStatus).toBe(JobBudgetLineApprovalStatus.APPROVED);
    });
  });

  describe('Job Budget Row Locking & Allocation Guards (Phase 5E)', () => {
    const jobId = 'job-1';
    const lineId = 'line-1';
    const financeId = 'user-finance';
    const ccId = 'cc-doc';
    const currId = 'curr-inr';
    const vendorId = 'vendor-1';

    function setupMutableJobAndFinance(
      prisma: ReturnType<typeof createPrismaMock>,
    ) {
      prisma.tx.job.findUnique.mockResolvedValue({
        id: jobId,
        jobNo: 'JOB-202612-00001',
        createdById: 'user-creator',
        currencyId: currId,
        exchangeRateSnapshot: '1',
        isReadOnly: false,
        closureStatus: 'OPEN',
      });
      prisma.tx.user.findUnique.mockResolvedValue({
        isActive: true,
        userRoles: [
          {
            role: {
              rolePermissions: [
                { permission: { name: 'jobs.read' } },
                { permission: { name: 'job_budget.update' } },
                { permission: { name: 'job_budget.delete' } },
              ],
            },
          },
        ],
      });
      prisma.tx.chargeCode.findUnique.mockResolvedValue({
        id: ccId,
        code: 'DOC',
        isActive: true,
      });
      prisma.tx.currency.findUnique.mockResolvedValue({
        id: currId,
        code: 'INR',
        decimalPlaces: 2,
        isActive: true,
      });
      prisma.tx.vendor.findUnique.mockResolvedValue({
        id: vendorId,
        name: 'Vendor A',
        isActive: true,
        deletedAt: null,
      });
      prisma.tx.jobBudgetLine.findFirst.mockResolvedValue({
        id: lineId,
        jobId,
        chargeCodeId: ccId,
        vendorId,
        quantity: '1',
        unitRate: '1000',
        budgetRevenue: '0',
        budgetCost: '1000',
        currencyId: currId,
        exchangeRateSnapshot: '1',
        notes: null,
        source: JobBudgetLineSource.MANUAL,
        approvalStatus: JobBudgetLineApprovalStatus.APPROVED,
        createdById: 'user-creator',
        updatedById: null,
        deletedAt: null,
      });
      prisma.tx.jobBudgetLine.findMany.mockResolvedValue([
        {
          budgetRevenue: '0',
          budgetCost: '1000',
          exchangeRateSnapshot: '1',
        },
      ]);
      prisma.tx.job.aggregate.mockResolvedValue({
        _sum: { budgetRevenue: '0', budgetCost: '1000' },
      });
    }

    it('updateBudgetLine locks jobs and job_budget_lines FOR UPDATE before reading line state and allocations', async () => {
      const prisma = createPrismaMock();
      setupMutableJobAndFinance(prisma);
      const callOrder: string[] = [];

      prisma.tx.$queryRaw.mockImplementation((strings: TemplateStringsArray) => {
        const sql = strings.join(' ');
        if (sql.includes('FROM jobs') && sql.includes('FOR UPDATE')) {
          callOrder.push('lock:jobs');
          return Promise.resolve([{ id: jobId }]);
        }
        if (
          sql.includes('FROM job_budget_lines') &&
          sql.includes('FOR UPDATE')
        ) {
          callOrder.push('lock:job_budget_lines');
          return Promise.resolve([{ id: lineId }]);
        }
        return Promise.resolve([]);
      });
      const origFindFirst = prisma.tx.jobBudgetLine.findFirst;
      prisma.tx.jobBudgetLine.findFirst = vi.fn(async (args) => {
        callOrder.push('read:jobBudgetLine');
        return origFindFirst(args);
      });
      prisma.tx.apBillLine.findMany.mockImplementation(async () => {
        callOrder.push('read:allocations');
        return [];
      });
      prisma.tx.jobBudgetLine.update.mockResolvedValue({
        id: lineId,
        jobId,
        chargeCodeId: ccId,
        vendorId,
        quantity: '1',
        unitRate: '1200',
        budgetRevenue: '0',
        budgetCost: '1200',
        currencyId: currId,
        exchangeRateSnapshot: '1',
        notes: null,
        source: JobBudgetLineSource.MANUAL,
        approvalStatus: JobBudgetLineApprovalStatus.DRAFT,
      });

      const service = createService(prisma);
      await service.updateBudgetLine(
        jobId,
        lineId,
        { unitRate: 1200 },
        financeId,
      );

      expect(callOrder).toEqual([
        'lock:jobs',
        'lock:job_budget_lines',
        'read:jobBudgetLine',
        'read:allocations',
      ]);
    });

    it('deleteBudgetLine locks jobs and job_budget_lines FOR UPDATE before reading line state and allocations', async () => {
      const prisma = createPrismaMock();
      setupMutableJobAndFinance(prisma);
      const callOrder: string[] = [];

      prisma.tx.$queryRaw.mockImplementation((strings: TemplateStringsArray) => {
        const sql = strings.join(' ');
        if (sql.includes('FROM jobs') && sql.includes('FOR UPDATE')) {
          callOrder.push('lock:jobs');
          return Promise.resolve([{ id: jobId }]);
        }
        if (
          sql.includes('FROM job_budget_lines') &&
          sql.includes('FOR UPDATE')
        ) {
          callOrder.push('lock:job_budget_lines');
          return Promise.resolve([{ id: lineId }]);
        }
        return Promise.resolve([]);
      });
      const origFindFirst = prisma.tx.jobBudgetLine.findFirst;
      prisma.tx.jobBudgetLine.findFirst = vi.fn(async (args) => {
        callOrder.push('read:jobBudgetLine');
        return origFindFirst(args);
      });
      prisma.tx.apBillLine.findMany.mockImplementation(async () => {
        callOrder.push('read:allocations');
        return [];
      });
      prisma.tx.jobBudgetLine.update.mockResolvedValue({ id: lineId });

      const service = createService(prisma);
      await service.deleteBudgetLine(jobId, lineId, financeId);

      expect(callOrder).toEqual([
        'lock:jobs',
        'lock:job_budget_lines',
        'read:jobBudgetLine',
        'read:allocations',
      ]);
    });

    it('throws NotFoundException if locked job_budget_lines row does not exist on the requested Job', async () => {
      const prisma = createPrismaMock();
      setupMutableJobAndFinance(prisma);
      prisma.tx.$queryRaw.mockImplementation((strings: TemplateStringsArray) => {
        const sql = strings.join(' ');
        if (sql.includes('FROM jobs')) return Promise.resolve([{ id: jobId }]);
        return Promise.resolve([]);
      });

      const service = createService(prisma);
      await expect(
        service.updateBudgetLine(jobId, 'missing-line', { unitRate: 500 }, financeId),
      ).rejects.toThrow(NotFoundException);
      await expect(
        service.deleteBudgetLine(jobId, 'missing-line', financeId),
      ).rejects.toThrow(NotFoundException);
    });

    it('rejects reducing budgetCost below allocated AP amount after acquiring lock', async () => {
      const prisma = createPrismaMock();
      setupMutableJobAndFinance(prisma);
      prisma.tx.apBillLine.findMany.mockResolvedValue([
        { lineAmount: '600', bill: { status: 'DRAFT' } },
      ]);

      const service = createService(prisma);
      await expect(
        service.updateBudgetLine(jobId, lineId, { unitRate: 500 }, financeId),
      ).rejects.toThrow(ConflictException);
    });

    it('rejects changing vendorId or currencyId when AP allocations exist', async () => {
      const prisma = createPrismaMock();
      setupMutableJobAndFinance(prisma);
      prisma.tx.apBillLine.findMany.mockResolvedValue([
        { lineAmount: '400', bill: { status: 'POSTED' } },
      ]);

      const service = createService(prisma);
      await expect(
        service.updateBudgetLine(
          jobId,
          lineId,
          { vendorId: 'vendor-other' },
          financeId,
        ),
      ).rejects.toThrow(ConflictException);
      await expect(
        service.updateBudgetLine(
          jobId,
          lineId,
          { currencyId: 'curr-usd' },
          financeId,
        ),
      ).rejects.toThrow(ConflictException);
    });

    it('rejects deleting a Job budget line with reserved or posted AP allocations', async () => {
      const prisma = createPrismaMock();
      setupMutableJobAndFinance(prisma);
      prisma.tx.apBillLine.findMany.mockResolvedValue([
        { lineAmount: '250', bill: { status: 'PENDING_APPROVAL' } },
      ]);

      const service = createService(prisma);
      await expect(
        service.deleteBudgetLine(jobId, lineId, financeId),
      ).rejects.toThrow(ConflictException);
    });

    it('allows updating and deleting unallocated Job budget lines when authorized', async () => {
      const prisma = createPrismaMock();
      setupMutableJobAndFinance(prisma);
      prisma.tx.apBillLine.findMany.mockResolvedValue([]);
      prisma.tx.jobBudgetLine.update.mockResolvedValue({
        id: lineId,
        jobId,
        chargeCodeId: ccId,
        vendorId,
        quantity: '2',
        unitRate: '750',
        budgetRevenue: '0',
        budgetCost: '1500',
        currencyId: currId,
        exchangeRateSnapshot: '1',
        notes: 'Updated unallocated',
        source: JobBudgetLineSource.MANUAL,
        approvalStatus: JobBudgetLineApprovalStatus.DRAFT,
      });

      const service = createService(prisma);
      const updated = await service.updateBudgetLine(
        jobId,
        lineId,
        { quantity: 2, unitRate: 750, notes: 'Updated unallocated' },
        financeId,
      );
      expect(updated.budgetCost).toBe('1500');

      const deleted = await service.deleteBudgetLine(jobId, lineId, financeId);
      expect(deleted.id).toBe(lineId);
      expect(deleted.deletedAt).toBeInstanceOf(Date);
      expect(prisma.tx.arInvoiceLine.count).toHaveBeenCalledWith({
        where: {
          chargeCodeId: ccId,
          invoice: {
            jobId,
            status: { in: ['POSTED', 'SENT'] },
          },
        },
      });
    });
  });

  describe('createDirectJob (FX lookup and validation)', () => {
    function setupDirectJobMocks(opts?: {
      isBase?: boolean;
      currencyCode?: string;
      exchangeRate?: string | null;
    }) {
      const isBase = opts?.isBase ?? true;
      const currencyCode = opts?.currencyCode ?? (isBase ? 'KWD' : 'USD');
      const tx = {
        customer: {
          findUnique: vi
            .fn()
            .mockResolvedValue({ id: 'cust-1', isActive: true }),
        },
        currency: {
          findUnique: vi.fn().mockResolvedValue({
            id: isBase ? 'curr-kwd' : 'curr-usd',
            code: currencyCode,
            isBase,
            isActive: true,
          }),
          findFirst: vi.fn().mockResolvedValue({ id: 'curr-kwd' }),
        },
        exchangeRate: {
          findFirst: vi
            .fn()
            .mockResolvedValue(
              opts?.exchangeRate ? { rate: opts.exchangeRate } : null,
            ),
        },
        $queryRaw: vi.fn().mockResolvedValue([{ seq: 7n }]),
        job: {
          create: vi.fn().mockImplementation(async ({ data }) => ({
            id: 'job-direct-1',
            ...data,
          })),
        },
        auditLog: {
          create: vi.fn().mockResolvedValue({ id: 'audit-1' }),
        },
      };
      const prismaMock = {
        $transaction: vi.fn((cb: (t: typeof tx) => Promise<unknown>) => cb(tx)),
      };
      return {
        tx,
        service: new JobsService(
          prismaMock as never,
          createApprovalsServiceMock() as never,
        ),
      };
    }

    it('uses FX rate 1 for base currency direct jobs', async () => {
      const { tx, service } = setupDirectJobMocks({ isBase: true });
      const created = await service.createDirectJob(
        {
          jobType: 'CUSTOMS_CLEARANCE',
          customerId: 'cust-1',
          mode: 'SEA',
          currencyId: 'curr-kwd',
          originText: 'Shuwaikh Port',
          destinationText: 'Kuwait City',
          directDetails: { billOfEntryNo: 'BOE-100' },
        },
        'actor-1',
      );

      expect(created.exchangeRateSnapshot.toString()).toBe('1');
      expect(tx.exchangeRate.findFirst).not.toHaveBeenCalled();
    });

    it('uses manually supplied exchangeRateSnapshot for foreign currency direct jobs', async () => {
      const { tx, service } = setupDirectJobMocks({
        isBase: false,
        currencyCode: 'USD',
      });
      const created = await service.createDirectJob(
        {
          jobType: 'FEDEX_COURIER',
          customerId: 'cust-1',
          mode: 'AIR',
          currencyId: 'curr-usd',
          exchangeRateSnapshot: 0.3075,
          originText: 'Dubai',
          destinationText: 'Kuwait',
          directDetails: { awbNumber: 'FDX-999', freightTerm: 'PREPAID' },
        },
        'actor-1',
      );

      expect(created.exchangeRateSnapshot.toString()).toBe('0.3075');
      expect(tx.exchangeRate.findFirst).not.toHaveBeenCalled();
    });

    it('queries ExchangeRate using effectiveFrom/effectiveTo (without isActive) and picks latest effective rate', async () => {
      const { tx, service } = setupDirectJobMocks({
        isBase: false,
        currencyCode: 'USD',
        exchangeRate: '0.308000',
      });
      const created = await service.createDirectJob(
        {
          jobType: 'ROAD_TRUCKING',
          customerId: 'cust-1',
          mode: 'ROAD',
          currencyId: 'curr-usd',
          originText: 'Riyadh',
          destinationText: 'Kuwait',
          directDetails: { loadType: 'FTL', vehicleNo: 'KWT-1234' },
        },
        'actor-1',
      );

      expect(created.exchangeRateSnapshot.toString()).toBe('0.308');
      expect(tx.exchangeRate.findFirst).toHaveBeenCalledWith(
        expect.objectContaining({
          where: expect.objectContaining({
            fromCurrencyId: 'curr-usd',
            toCurrencyId: 'curr-kwd',
            effectiveFrom: { lte: expect.any(Date) },
            OR: [{ effectiveTo: null }, { effectiveTo: { gt: expect.any(Date) } }],
          }),
          orderBy: [{ effectiveFrom: 'desc' }, { createdAt: 'desc' }],
        }),
      );
      const whereArg = tx.exchangeRate.findFirst.mock.calls[0][0].where;
      expect(whereArg).not.toHaveProperty('isActive');
    });

    it('throws clear UnprocessableEntityException when no effective FX rate exists for foreign currency', async () => {
      const { service } = setupDirectJobMocks({
        isBase: false,
        currencyCode: 'USD',
        exchangeRate: null,
      });

      await expect(
        service.createDirectJob(
          {
            jobType: 'CUSTOMS_CLEARANCE',
            customerId: 'cust-1',
            mode: 'SEA',
            currencyId: 'curr-usd',
            originText: 'Port A',
            destinationText: 'Port B',
          },
          'actor-1',
        ),
      ).rejects.toThrow(
        'No effective FX rate found for USD; please enter an FX rate.',
      );
    });

    it('rejects unsupported jobType and invalid conditional directDetails at DTO and service level', async () => {
      const invalidDto = plainToInstance(CreateDirectJobDto, {
        jobType: 'INVALID_TYPE',
        customerId: '11111111-1111-4111-8111-111111111111',
        mode: 'SEA',
        currencyId: '22222222-2222-4222-8222-222222222222',
        originText: 'Origin',
        destinationText: 'Destination',
      });
      const dtoErrors = validateSync(invalidDto);
      expect(dtoErrors.some((e) => e.property === 'jobType')).toBe(true);

      const { service } = setupDirectJobMocks({ isBase: true });
      await expect(
        service.createDirectJob(
          {
            jobType: 'FEDEX_COURIER',
            customerId: 'cust-1',
            mode: 'SEA',
            currencyId: 'curr-kwd',
            originText: 'A',
            destinationText: 'B',
          },
          'actor-1',
        ),
      ).rejects.toThrow(BadRequestException);

      await expect(
        service.createDirectJob(
          {
            jobType: 'FEDEX_COURIER',
            customerId: 'cust-1',
            mode: 'AIR',
            currencyId: 'curr-kwd',
            originText: 'A',
            destinationText: 'B',
            directDetails: { freightTerm: 'INVALID_TERM' },
          },
          'actor-1',
        ),
      ).rejects.toThrow(BadRequestException);

      await expect(
        service.createDirectJob(
          {
            jobType: 'ROAD_TRUCKING',
            customerId: 'cust-1',
            mode: 'ROAD',
            currencyId: 'curr-kwd',
            originText: 'A',
            destinationText: 'B',
            directDetails: { awbNumber: 'NOT-FOR-ROAD' },
          },
          'actor-1',
        ),
      ).rejects.toThrow(BadRequestException);
    });
  });

  describe('Agent PDF and Email confidentiality', () => {
    function createConfidentialityJob() {
      return {
        id: 'job-conf-1',
        jobNo: 'AIR-01-2027-00099',
        jobType: 'FEDEX_COURIER',
        mode: 'AIR',
        operationalStatus: 'CREATED',
        createdAt: new Date('2027-01-01T00:00:00.000Z'),
        originText: 'Dubai DXB',
        destinationText: 'Kuwait KWI',
        originPort: null,
        destinationPort: null,
        currency: { code: 'KWD' },
        customer: { name: 'Confidential Customer', code: 'CUS-99' },
        budgetRevenueTotal: '9876.54',
        budgetCostTotal: '4000.00',
        quotationCarrierCharges: '9876.54',
        directDetails: {
          awbNumber: 'AWB-778899',
          localContactName: 'Kuwait Ops Desk',
          localContactPhone: '+965 55001122',
          localContactEmail: 'ops@kuwait-desk.example',
        },
        booking: {
          bookingNo: 'BKG-00099',
          quotationVersion: {
            quotation: { quotationNo: 'QTN-2027-0099', enquiry: null },
          },
        },
        budgetLines: [
          {
            deletedAt: null,
            chargeCode: { code: 'FRT' },
            vendor: { name: 'Overseas Agent Partner' },
            quantity: '1',
            unitRate: '400.00',
            budgetCost: '400.00',
            budgetRevenue: '1234.56',
            currency: { code: 'KWD' },
          },
        ],
      };
    }

    it('generateJobPdf excludes customer selling rates, revenue, profit, and margins while keeping operational and local contact details', async () => {
      const job = createConfidentialityJob();
      const prismaMock = {
        job: { findUnique: vi.fn().mockResolvedValue(job) },
      };
      const service = new JobsService(
        prismaMock as never,
        createApprovalsServiceMock() as never,
      );

      const pdf = await service.generateJobPdf('job-conf-1');
      const text = pdf.buffer.toString('latin1');

      expect(text).toContain('AIR-01-2027-00099');
      expect(text).toContain('Kuwait Ops Desk');
      expect(text).toContain('+965 55001122');
      expect(text).toContain('Overseas Agent Partner');
      expect(text).toContain('400.00');
      expect(text).not.toContain('1234.56');
      expect(text).not.toContain('9876.54');
      expect(text).not.toContain('Profit');
      expect(text).not.toContain('Margin');
    });

    it('sendAgentBookingEmail excludes selling rates, revenue, profit, margins and does not attach PDFs', async () => {
      const job = createConfidentialityJob();
      const sendEmail = vi.fn().mockResolvedValue({ status: 'ACCEPTED_BY_SMTP' });
      const prismaMock = {
        job: { findUnique: vi.fn().mockResolvedValue(job) },
        auditLog: { create: vi.fn().mockResolvedValue({ id: 'audit-email-1' }) },
      };
      const service = new JobsService(
        prismaMock as never,
        createApprovalsServiceMock() as never,
        { sendEmail } as never,
      );

      const res = await service.sendAgentBookingEmail(
        'job-conf-1',
        {
          recipientEmail: 'agent@overseas.example',
          localContactName: 'Kuwait Ops Desk',
          localContactPhone: '+965 55001122',
          localContactEmail: 'ops@kuwait-desk.example',
        },
        'actor-1',
      );

      expect(res.deliveryStatus).toBe('ACCEPTED_BY_SMTP');
      expect(sendEmail).toHaveBeenCalledTimes(1);
      const emailArg = sendEmail.mock.calls[0][0];
      expect(emailArg.attachments).toBeUndefined();
      expect(emailArg.body).toContain('AIR-01-2027-00099');
      expect(emailArg.body).toContain('AWB-778899');
      expect(emailArg.body).toContain('Kuwait Ops Desk');
      expect(emailArg.body).not.toContain('1234.56');
      expect(emailArg.body).not.toContain('9876.54');
      expect(emailArg.body).not.toContain('Profit');
      expect(emailArg.body).not.toContain('Margin');
    });
  });
});
