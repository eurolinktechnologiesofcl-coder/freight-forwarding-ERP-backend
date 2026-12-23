import { ConflictException, UnprocessableEntityException } from '@nestjs/common';
import {
  ApprovalEntityType,
  ApprovalRequestStatus,
  JobAccrualStatus,
  JobClosureStatus,
  JournalEntryStatus,
  JournalSourceType,
  Prisma,
} from '@prisma/client';
import { vi } from 'vitest';
import type { PrismaService } from '../database/prisma.service.js';
import { JobClosureService } from './job-closure.service.js';
import { JobCostingService } from './job-costing.service.js';

describe('JobCostingService & JobClosureService (CLS-01 to CLS-05)', () => {
  const jobId = '11111111-1111-4111-8111-111111111111';
  const accrualId = '22222222-2222-4222-8222-222222222222';
  const userId = '33333333-3333-4333-8333-333333333333';

  it('CLS-01: calculates job profitability from AR invoices, notes, AP bills, and accruals', async () => {
    const prismaMock = {
      job: {
        findMany: vi.fn().mockResolvedValue([
          {
            id: jobId,
            jobNo: 'JOB-202612-00001',
            mode: 'SEA_FCL',
            operationalStatus: 'DELIVERED',
            closureStatus: JobClosureStatus.OPEN,
            isReadOnly: false,
            customer: { id: 'c1', name: 'Test Customer' },
            currency: { id: 'cur1', code: 'USD' },
            budgetLines: [
              {
                budgetRevenue: new Prisma.Decimal('1000.00'),
                budgetCost: new Prisma.Decimal('600.00'),
              },
            ],
            arInvoices: [
              {
                id: 'inv1',
                subtotalBase: new Prisma.Decimal('1000.00'),
                totalBase: new Prisma.Decimal('1050.00'),
                notesList: [
                  { noteType: 'DEBIT_NOTE', amountBase: new Prisma.Decimal('100.00') },
                  { noteType: 'CREDIT_NOTE', amountBase: new Prisma.Decimal('50.00') },
                ],
              },
            ],
            apBills: [
              {
                subtotalBase: new Prisma.Decimal('500.00'),
                totalBase: new Prisma.Decimal('525.00'),
              },
            ],
            jobAccruals: [{ amountBase: new Prisma.Decimal('150.00') }],
          },
        ]),
      },
      accountingConfig: {
        findFirst: vi.fn().mockResolvedValue({ baseCurrency: { code: 'USD' } }),
      },
    };

    const costingService = new JobCostingService(
      prismaMock as unknown as PrismaService,
    );
    const rows = await costingService.getAllJobProfitability();

    expect(rows).toHaveLength(1);
    expect(rows[0].revenueBase).toBe(1050);
    expect(rows[0].directCostBase).toBe(500);
    expect(rows[0].accrualCostBase).toBe(150);
    expect(rows[0].totalCostBase).toBe(650);
    expect(rows[0].grossProfitBase).toBe(400);
    expect(rows[0].marginPercent).toBe(38.1);
  });

  it('CLS-02: posts a DRAFT accrual and creates an ACCRUAL journal entry', async () => {
    const accrualDate = new Date('2026-12-07T00:00:00Z');
    const txMock = {
      jobAccrual: {
        findUnique: vi.fn().mockResolvedValue({
          id: accrualId,
          accrualNumber: 'ACR-202612-000001',
          jobId,
          currencyId: 'cur1',
          baseCurrencyId: 'cur1',
          exchangeRate: new Prisma.Decimal('1'),
          accrualDate,
          amount: new Prisma.Decimal('250.00'),
          amountBase: new Prisma.Decimal('250.00'),
          expenseAccountId: 'exp-acc',
          accrualAccountId: 'acr-acc',
          reason: 'Pending port handling invoice',
          status: JobAccrualStatus.DRAFT,
          job: { id: jobId, jobNo: 'JOB-202612-00001' },
        }),
        update: vi.fn().mockResolvedValue({
          id: accrualId,
          status: JobAccrualStatus.POSTED,
          journalEntryId: 'je-1',
        }),
      },
      accountingPeriod: {
        findFirst: vi.fn().mockResolvedValue({
          id: 'period-1',
          fiscalYearId: 'fy-1',
        }),
      },
      $queryRawUnsafe: vi.fn().mockResolvedValue([]),
      journalEntry: {
        create: vi.fn().mockResolvedValue({ id: 'je-1' }),
        update: vi.fn().mockResolvedValue({
          id: 'je-1',
          status: JournalEntryStatus.POSTED,
        }),
      },
      auditLog: {
        create: vi.fn().mockResolvedValue({}),
      },
    };

    const prismaMock = {
      $transaction: vi.fn(async (cb: (tx: typeof txMock) => unknown) => cb(txMock)),
    };

    const costingService = new JobCostingService(
      prismaMock as unknown as PrismaService,
    );
    const result = await costingService.postAccrual(accrualId, userId);

    expect(txMock.journalEntry.create).toHaveBeenCalledWith(
      expect.objectContaining({
        data: expect.objectContaining({
          sourceType: JournalSourceType.ACCRUAL,
          status: JournalEntryStatus.DRAFT,
        }),
      }),
    );
    expect(txMock.journalEntry.update).toHaveBeenCalledWith(
      expect.objectContaining({
        data: expect.objectContaining({ status: JournalEntryStatus.POSTED }),
      }),
    );
    expect(result.status).toBe(JobAccrualStatus.POSTED);
  });

  it('CLS-03 & CLS-04: blocks closure when checks fail and locks job when all checks pass', async () => {
    const baseJob = {
      id: jobId,
      jobNo: 'JOB-202612-00001',
      operationalStatus: 'DELIVERED',
      closureStatus: JobClosureStatus.OPEN,
      isReadOnly: false,
      closedAt: null,
      closedBy: null,
      customer: { id: 'c1', name: 'Test Customer' },
      reopenLogs: [],
    };

    const prismaMock = {
      job: {
        findUnique: vi.fn().mockResolvedValue(baseJob),
        update: vi.fn().mockResolvedValue({
          ...baseJob,
          closureStatus: JobClosureStatus.CLOSED,
          isReadOnly: true,
        }),
      },
      proofOfDelivery: { count: vi.fn().mockResolvedValue(0) },
      jobDocumentChecklist: { count: vi.fn().mockResolvedValueOnce(1).mockResolvedValue(0) },
      apBill: { count: vi.fn().mockResolvedValue(0) },
      arInvoice: { count: vi.fn().mockResolvedValue(0) },
      arReceipt: { count: vi.fn().mockResolvedValue(0) },
      apPayment: { count: vi.fn().mockResolvedValue(0) },
      jobAccrual: { count: vi.fn().mockResolvedValue(0) },
    };

    const closureService = new JobClosureService(
      prismaMock as unknown as PrismaService,
    );

    await expect(closureService.closeJob(jobId, userId)).rejects.toThrow(
      UnprocessableEntityException,
    );

    const closed = await closureService.closeJob(jobId, userId);

    expect(prismaMock.job.update).toHaveBeenCalledWith(
      expect.objectContaining({
        data: expect.objectContaining({
          closureStatus: JobClosureStatus.CLOSED,
          isReadOnly: true,
          closedById: userId,
        }),
      }),
    );
    expect(closed.job.closureStatus).toBe(JobClosureStatus.CLOSED);
    expect(closed.job.isReadOnly).toBe(true);
  });

  it('CLS-05: requires CLOSED status to reopen and logs JobReopenLog + ApprovalRequest', async () => {
    const txMock = {
      approvalRequest: {
        create: vi.fn().mockResolvedValue({ id: 'apr-1' }),
      },
      jobReopenLog: {
        create: vi.fn().mockResolvedValue({
          id: 'log-1',
          jobId,
          reason: 'Late carrier detention bill arrived',
        }),
      },
      job: {
        update: vi.fn().mockResolvedValue({
          id: jobId,
          jobNo: 'JOB-202612-00001',
          closureStatus: JobClosureStatus.REOPENED,
          isReadOnly: false,
        }),
      },
    };

    const prismaMock = {
      job: {
        findUnique: vi
          .fn()
          .mockResolvedValueOnce({
            id: jobId,
            jobNo: 'JOB-202612-00001',
            closureStatus: JobClosureStatus.OPEN,
          })
          .mockResolvedValueOnce({
            id: jobId,
            jobNo: 'JOB-202612-00001',
            closureStatus: JobClosureStatus.CLOSED,
            closedAt: new Date('2026-12-07T09:00:00Z'),
          }),
      },
      $transaction: vi.fn(async (cb: (tx: typeof txMock) => unknown) => cb(txMock)),
    };

    const closureService = new JobClosureService(
      prismaMock as unknown as PrismaService,
    );

    await expect(
      closureService.reopenJob(jobId, { reason: 'Late bill' }, userId),
    ).rejects.toThrow(ConflictException);

    const reopened = await closureService.reopenJob(
      jobId,
      { reason: 'Late carrier detention bill arrived' },
      userId,
    );

    expect(txMock.approvalRequest.create).toHaveBeenCalledWith(
      expect.objectContaining({
        data: expect.objectContaining({
          entityType: ApprovalEntityType.JOB_REOPEN,
          status: ApprovalRequestStatus.APPROVED,
        }),
      }),
    );
    expect(txMock.jobReopenLog.create).toHaveBeenCalledWith(
      expect.objectContaining({
        data: expect.objectContaining({
          jobId,
          approvalRequestId: 'apr-1',
          reason: 'Late carrier detention bill arrived',
        }),
      }),
    );
    expect(reopened.job.closureStatus).toBe(JobClosureStatus.REOPENED);
    expect(reopened.job.isReadOnly).toBe(false);
  });

  describe('Phase 5I-B Base-Currency Budget Conversion & KWD Rounding', () => {
    const baseCfg = {
      baseCurrencyId: 'curr-kwd',
      baseCurrency: { id: 'curr-kwd', code: 'KWD', decimalPlaces: 3 },
    };

    it('converts INR 2,000 and INR 1,400 at 0.0036 to KWD 7.200 and KWD 5.040 while preserving original amounts', async () => {
      const prismaMock = {
        job: {
          findMany: vi.fn().mockResolvedValue([
            {
              id: jobId,
              jobNo: 'JOB-5IB-1',
              mode: 'SEA_FCL',
              operationalStatus: 'OPEN',
              closureStatus: JobClosureStatus.OPEN,
              isReadOnly: false,
              customer: { id: 'c1', name: 'Customer 1' },
              currency: { id: 'curr-inr', code: 'INR' },
              budgetLines: [
                {
                  budgetRevenue: new Prisma.Decimal('2000.00'),
                  budgetCost: new Prisma.Decimal('1000.00'),
                  currencyId: 'curr-inr',
                  exchangeRateSnapshot: new Prisma.Decimal('0.0036'),
                },
                {
                  budgetRevenue: new Prisma.Decimal('0.00'),
                  budgetCost: new Prisma.Decimal('400.00'),
                  currencyId: 'curr-inr',
                  exchangeRateSnapshot: new Prisma.Decimal('0.0036'),
                },
              ],
              arInvoices: [
                {
                  id: 'inv-1',
                  subtotalBase: new Prisma.Decimal('7.200'),
                  totalBase: new Prisma.Decimal('7.200'),
                  notesList: [],
                },
              ],
              apBills: [
                {
                  subtotalBase: new Prisma.Decimal('5.040'),
                  totalBase: new Prisma.Decimal('5.040'),
                },
              ],
              jobAccruals: [],
            },
          ]),
        },
        accountingConfig: {
          findFirst: vi.fn().mockResolvedValue(baseCfg),
        },
      };

      const costingService = new JobCostingService(
        prismaMock as unknown as PrismaService,
      );
      const rows = await costingService.getAllJobProfitability();

      expect(prismaMock.job.findMany).toHaveBeenCalledWith(
        expect.objectContaining({
          include: expect.objectContaining({
            budgetLines: expect.objectContaining({
              where: { deletedAt: null },
            }),
          }),
        }),
      );

      expect(rows[0].baseCurrencyCode).toBe('KWD');
      expect(rows[0].baseCurrencyDecimalPlaces).toBe(3);
      expect(rows[0].budgetRevenue).toBe(2000);
      expect(rows[0].budgetCost).toBe(1400);
      expect(rows[0].budgetRevenueBase).toBe(7.2);
      expect(rows[0].budgetCostBase).toBe(5.04);
      expect(rows[0].budgetConversionIncomplete).toBe(false);
      expect(rows[0].revenueBase).toBe(7.2);
      expect(rows[0].directCostBase).toBe(5.04);
      expect(rows[0].grossProfitBase).toBe(2.16);
    });

    it('converts mixed-currency budget lines (INR, USD, and base KWD) using ROUND_HALF_UP to 3 decimals', async () => {
      const prismaMock = {
        job: {
          findMany: vi.fn().mockResolvedValue([
            {
              id: jobId,
              jobNo: 'JOB-5IB-2',
              mode: 'SEA_FCL',
              operationalStatus: 'OPEN',
              closureStatus: JobClosureStatus.OPEN,
              isReadOnly: false,
              customer: { id: 'c1', name: 'Customer 1' },
              currency: { id: 'curr-inr', code: 'INR' },
              budgetLines: [
                {
                  // 100 * 0.003555 = 0.3555 -> HALF_UP 0.356 KWD
                  budgetRevenue: new Prisma.Decimal('100.00'),
                  budgetCost: new Prisma.Decimal('0.00'),
                  currencyId: 'curr-inr',
                  exchangeRateSnapshot: new Prisma.Decimal('0.003555'),
                },
                {
                  // Base currency KWD uses rate 1 -> 2.500 KWD
                  budgetRevenue: new Prisma.Decimal('0.000'),
                  budgetCost: new Prisma.Decimal('2.500'),
                  currencyId: 'curr-kwd',
                  exchangeRateSnapshot: new Prisma.Decimal('1'),
                },
                {
                  // USD 10 * 0.308 = 3.080 KWD
                  budgetRevenue: new Prisma.Decimal('10.00'),
                  budgetCost: new Prisma.Decimal('5.00'),
                  currencyId: 'curr-usd',
                  exchangeRateSnapshot: new Prisma.Decimal('0.308'),
                },
              ],
              arInvoices: [],
              apBills: [],
              jobAccruals: [],
            },
          ]),
        },
        accountingConfig: {
          findFirst: vi.fn().mockResolvedValue(baseCfg),
        },
      };

      const costingService = new JobCostingService(
        prismaMock as unknown as PrismaService,
      );
      const rows = await costingService.getAllJobProfitability();

      expect(rows[0].budgetConversionIncomplete).toBe(false);
      // 0.356 + 3.080 = 3.436
      expect(rows[0].budgetRevenueBase).toBe(3.436);
      // 2.500 + 1.540 = 4.040
      expect(rows[0].budgetCostBase).toBe(4.04);
    });

    it('flags budgetConversionIncomplete = true and does not substitute 1 when a foreign-currency line has an invalid snapshot', async () => {
      const prismaMock = {
        job: {
          findMany: vi.fn().mockResolvedValue([
            {
              id: jobId,
              jobNo: 'JOB-5IB-3',
              mode: 'SEA_FCL',
              operationalStatus: 'OPEN',
              closureStatus: JobClosureStatus.OPEN,
              isReadOnly: false,
              customer: { id: 'c1', name: 'Customer 1' },
              currency: { id: 'curr-inr', code: 'INR' },
              budgetLines: [
                {
                  budgetRevenue: new Prisma.Decimal('2000.00'),
                  budgetCost: new Prisma.Decimal('1400.00'),
                  currencyId: 'curr-inr',
                  exchangeRateSnapshot: new Prisma.Decimal('0'),
                },
              ],
              arInvoices: [],
              apBills: [],
              jobAccruals: [],
            },
          ]),
        },
        accountingConfig: {
          findFirst: vi.fn().mockResolvedValue(baseCfg),
        },
      };

      const costingService = new JobCostingService(
        prismaMock as unknown as PrismaService,
      );
      const rows = await costingService.getAllJobProfitability();

      expect(rows[0].budgetRevenue).toBe(2000);
      expect(rows[0].budgetCost).toBe(1400);
      expect(rows[0].budgetRevenueBase).toBeNull();
      expect(rows[0].budgetCostBase).toBeNull();
      expect(rows[0].budgetConversionIncomplete).toBe(true);
    });
  });
});
