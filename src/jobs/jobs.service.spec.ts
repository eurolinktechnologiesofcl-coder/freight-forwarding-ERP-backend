import {
  BadRequestException,
  ConflictException,
  NotFoundException,
} from '@nestjs/common';
import {
  CreditCheckResult,
  CreditHoldReleaseType,
  JobCreditCheckStatus,
} from '@prisma/client';
import { describe, expect, it, vi } from 'vitest';
import { JobsService } from './jobs.service.js';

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

    const service = new JobsService(prisma as never);
    const res = await service.listJobs({ page: 1, limit: 25 });

    expect(res.data).toHaveLength(1);
    expect(res.meta).toEqual({ page: 1, limit: 25, total: 1, totalPages: 1 });
  });

  it('throws NotFoundException when job is not found', async () => {
    const prisma = createPrismaMock();
    prisma.job.findUnique.mockResolvedValue(null);

    const service = new JobsService(prisma as never);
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

    const service = new JobsService(prisma as never);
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

    const service = new JobsService(prisma as never);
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
    const service = new JobsService(prisma as never);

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

  it('releases credit hold on management approval', async () => {
    const prisma = createPrismaMock();
    prisma.tx.job.findUnique.mockResolvedValue({
      id: 'job-1',
      jobNo: 'JOB-202612-00001',
      customerId: 'cust-1',
      creditCheckStatus: JobCreditCheckStatus.ON_HOLD,
      isCreditHold: true,
      closureStatus: 'OPEN',
    });
    prisma.tx.job.update.mockResolvedValue({
      id: 'job-1',
      creditCheckStatus: JobCreditCheckStatus.CLEARED,
      isCreditHold: false,
    });

    const service = new JobsService(prisma as never);
    const updated = await service.releaseCreditHold(
      'job-1',
      {
        releaseType: CreditHoldReleaseType.MANAGEMENT_APPROVAL,
        reason: 'Approved by Finance Controller',
      },
      'user-1',
    );

    expect(prisma.tx.creditHoldRelease.create).toHaveBeenCalledTimes(1);
    expect(updated.isCreditHold).toBe(false);
    expect(updated.creditCheckStatus).toBe(JobCreditCheckStatus.CLEARED);
  });

  it('rejects releasing a job that is not on credit hold', async () => {
    const prisma = createPrismaMock();
    prisma.tx.job.findUnique.mockResolvedValue({
      id: 'job-1',
      jobNo: 'JOB-202612-00001',
      customerId: 'cust-1',
      creditCheckStatus: JobCreditCheckStatus.CLEARED,
      isCreditHold: false,
      closureStatus: 'OPEN',
    });

    const service = new JobsService(prisma as never);
    await expect(
      service.releaseCreditHold(
        'job-1',
        {
          releaseType: CreditHoldReleaseType.MANAGEMENT_APPROVAL,
          reason: 'Not needed',
        },
        'user-1',
      ),
    ).rejects.toThrow(ConflictException);
  });
});
