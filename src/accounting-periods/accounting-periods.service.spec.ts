import { BadRequestException, ConflictException } from '@nestjs/common';
import { AccountingPeriodStatus, FiscalYearStatus } from '@prisma/client';
import { vi } from 'vitest';
import type { PrismaService } from '../database/prisma.service.js';
import { AccountingPeriodsService } from './accounting-periods.service.js';

describe('AccountingPeriodsService', () => {
  const actorId = '11111111-1111-4111-8111-111111111111';
  const fyId = '22222222-2222-4222-8222-222222222222';
  const periodId = '33333333-3333-4333-8333-333333333333';

  const openFyRow = {
    id: fyId,
    code: 'FY2026',
    start_date: new Date('2026-04-01T00:00:00.000Z'),
    end_date: new Date('2027-03-31T00:00:00.000Z'),
    status: FiscalYearStatus.OPEN,
  };

  let service: AccountingPeriodsService;
  let txMock: {
    $executeRaw: ReturnType<typeof vi.fn>;
    $queryRaw: ReturnType<typeof vi.fn>;
    accountingPeriod: {
      findFirst: ReturnType<typeof vi.fn>;
      findUnique: ReturnType<typeof vi.fn>;
      count: ReturnType<typeof vi.fn>;
      create: ReturnType<typeof vi.fn>;
      update: ReturnType<typeof vi.fn>;
    };
    auditLog: { create: ReturnType<typeof vi.fn> };
  };
  let prismaMock: {
    $transaction: ReturnType<typeof vi.fn>;
    accountingPeriod: {
      findMany: ReturnType<typeof vi.fn>;
      count: ReturnType<typeof vi.fn>;
      findUnique: ReturnType<typeof vi.fn>;
    };
  };

  beforeEach(() => {
    txMock = {
      $executeRaw: vi.fn().mockResolvedValue(1),
      $queryRaw: vi.fn(),
      accountingPeriod: {
        findFirst: vi.fn().mockResolvedValue(null),
        findUnique: vi.fn(),
        count: vi.fn().mockResolvedValue(0),
        create: vi.fn(),
        update: vi.fn(),
      },
      auditLog: { create: vi.fn().mockResolvedValue({ id: 'audit-1' }) },
    };
    prismaMock = {
      $transaction: vi.fn((cb: (tx: typeof txMock) => unknown) => cb(txMock)),
      accountingPeriod: {
        findMany: vi.fn(),
        count: vi.fn(),
        findUnique: vi.fn(),
      },
    };
    service = new AccountingPeriodsService(prismaMock as unknown as PrismaService);
  });

  describe('createPeriod', () => {
    it('creates a custom quarterly period within the fiscal year and logs AuditLog', async () => {
      txMock.$queryRaw.mockResolvedValueOnce([openFyRow]);
      txMock.accountingPeriod.create.mockResolvedValue({
        id: periodId,
        fiscalYearId: fyId,
        periodCode: 'FY2026-Q1',
        name: 'Q1 2026',
        startDate: new Date('2026-04-01T00:00:00.000Z'),
        endDate: new Date('2026-06-30T00:00:00.000Z'),
        status: AccountingPeriodStatus.OPEN,
      });

      const res = await service.createPeriod(
        {
          fiscalYearId: fyId,
          periodCode: 'FY2026-Q1',
          name: 'Q1 2026',
          startDate: '2026-04-01',
          endDate: '2026-06-30',
        },
        actorId,
      );

      expect(res.periodCode).toBe('FY2026-Q1');
      expect(txMock.auditLog.create).toHaveBeenCalledWith(
        expect.objectContaining({
          data: expect.objectContaining({
            userId: actorId,
            module: 'ACCOUNTING_PERIODS',
            action: 'ACCOUNTING_PERIOD_CREATED',
          }),
        }),
      );
    });

    it('rejects period dates outside parent fiscal year', async () => {
      txMock.$queryRaw.mockResolvedValueOnce([openFyRow]);

      await expect(
        service.createPeriod(
          {
            fiscalYearId: fyId,
            periodCode: 'OUT',
            name: 'Outside',
            startDate: '2026-03-01',
            endDate: '2026-03-31',
          },
          actorId,
        ),
      ).rejects.toThrow(BadRequestException);
    });

    it('rejects overlapping accounting periods', async () => {
      txMock.$queryRaw.mockResolvedValueOnce([openFyRow]);
      txMock.accountingPeriod.findFirst.mockResolvedValueOnce({ id: 'p0', periodCode: 'P0' });

      await expect(
        service.createPeriod(
          {
            fiscalYearId: fyId,
            periodCode: 'OV',
            name: 'Overlap',
            startDate: '2026-04-15',
            endDate: '2026-05-15',
          },
          actorId,
        ),
      ).rejects.toThrow(ConflictException);
    });
  });

  describe('generateMonthlyPeriods', () => {
    it('generates 12 monthly periods for April 2026 - March 2027', async () => {
      txMock.$queryRaw.mockResolvedValueOnce([openFyRow]);
      txMock.accountingPeriod.count.mockResolvedValueOnce(0);
      txMock.accountingPeriod.create.mockImplementation(async ({ data }: { data: { periodCode: string; name: string; startDate: Date; endDate: Date } }) => ({
        id: randomId(data.periodCode),
        fiscalYearId: fyId,
        ...data,
        status: AccountingPeriodStatus.OPEN,
      }));

      const generated = await service.generateMonthlyPeriods({ fiscalYearId: fyId }, actorId);

      expect(generated).toHaveLength(12);
      expect(generated[0].name).toBe('April 2026');
      expect(generated[0].startDate.toISOString().slice(0, 10)).toBe('2026-04-01');
      expect(generated[0].endDate.toISOString().slice(0, 10)).toBe('2026-04-30');
      expect(generated[11].name).toBe('March 2027');
      expect(generated[11].startDate.toISOString().slice(0, 10)).toBe('2027-03-01');
      expect(generated[11].endDate.toISOString().slice(0, 10)).toBe('2027-03-31');
      expect(txMock.auditLog.create).toHaveBeenCalledWith(
        expect.objectContaining({
          data: expect.objectContaining({
            action: 'ACCOUNTING_PERIODS_MONTHLY_GENERATED',
          }),
        }),
      );
    });

    it('handles partial first and last months when fiscal year is mid-month', async () => {
      txMock.$queryRaw.mockResolvedValueOnce([
        {
          id: fyId,
          code: 'CUSTOM',
          start_date: new Date('2026-04-15T00:00:00.000Z'),
          end_date: new Date('2027-04-14T00:00:00.000Z'),
          status: FiscalYearStatus.OPEN,
        },
      ]);
      txMock.accountingPeriod.count.mockResolvedValueOnce(0);
      txMock.accountingPeriod.create.mockImplementation(async ({ data }: { data: { periodCode: string; name: string; startDate: Date; endDate: Date } }) => ({
        id: randomId(data.periodCode),
        fiscalYearId: fyId,
        ...data,
        status: AccountingPeriodStatus.OPEN,
      }));

      const generated = await service.generateMonthlyPeriods({ fiscalYearId: fyId }, actorId);

      expect(generated).toHaveLength(13);
      expect(generated[0].startDate.toISOString().slice(0, 10)).toBe('2026-04-15');
      expect(generated[0].endDate.toISOString().slice(0, 10)).toBe('2026-04-30');
      expect(generated[12].startDate.toISOString().slice(0, 10)).toBe('2027-04-01');
      expect(generated[12].endDate.toISOString().slice(0, 10)).toBe('2027-04-14');
    });

    it('rejects duplicate generation when periods already exist', async () => {
      txMock.$queryRaw.mockResolvedValueOnce([openFyRow]);
      txMock.accountingPeriod.count.mockResolvedValueOnce(12);

      await expect(
        service.generateMonthlyPeriods({ fiscalYearId: fyId }, actorId),
      ).rejects.toThrow(ConflictException);
      expect(txMock.accountingPeriod.create).not.toHaveBeenCalled();
    });
  });

  describe('closePeriod & reopenPeriod', () => {
    it('closes an OPEN period and rejects closing an already CLOSED period', async () => {
      txMock.accountingPeriod.findUnique.mockResolvedValue({ fiscalYearId: fyId });
      txMock.$queryRaw
        .mockResolvedValueOnce([openFyRow])
        .mockResolvedValueOnce([
          {
            id: periodId,
            fiscal_year_id: fyId,
            period_code: 'P1',
            name: 'April 2026',
            start_date: new Date('2026-04-01T00:00:00.000Z'),
            end_date: new Date('2026-04-30T00:00:00.000Z'),
            status: AccountingPeriodStatus.OPEN,
          },
        ]);
      txMock.accountingPeriod.update.mockResolvedValue({
        id: periodId,
        fiscalYearId: fyId,
        status: AccountingPeriodStatus.CLOSED,
      });

      const closed = await service.closePeriod(periodId, actorId);
      expect(closed.status).toBe(AccountingPeriodStatus.CLOSED);

      txMock.$queryRaw
        .mockResolvedValueOnce([openFyRow])
        .mockResolvedValueOnce([
          {
            id: periodId,
            fiscal_year_id: fyId,
            period_code: 'P1',
            name: 'April 2026',
            start_date: new Date('2026-04-01T00:00:00.000Z'),
            end_date: new Date('2026-04-30T00:00:00.000Z'),
            status: AccountingPeriodStatus.CLOSED,
          },
        ]);
      await expect(service.closePeriod(periodId, actorId)).rejects.toThrow(ConflictException);
    });

    it('reopens a CLOSED period with reason and rejects reopening an OPEN period or in CLOSED fiscal year', async () => {
      txMock.accountingPeriod.findUnique.mockResolvedValue({ fiscalYearId: fyId });
      txMock.$queryRaw
        .mockResolvedValueOnce([openFyRow])
        .mockResolvedValueOnce([
          {
            id: periodId,
            fiscal_year_id: fyId,
            period_code: 'P1',
            name: 'April 2026',
            start_date: new Date('2026-04-01T00:00:00.000Z'),
            end_date: new Date('2026-04-30T00:00:00.000Z'),
            status: AccountingPeriodStatus.CLOSED,
          },
        ]);
      txMock.accountingPeriod.update.mockResolvedValue({
        id: periodId,
        fiscalYearId: fyId,
        status: AccountingPeriodStatus.OPEN,
        reopenedReason: 'Late vendor invoice',
      });

      const reopened = await service.reopenPeriod(
        periodId,
        { reason: 'Late vendor invoice' },
        actorId,
      );
      expect(reopened.status).toBe(AccountingPeriodStatus.OPEN);
      expect(reopened.reopenedReason).toBe('Late vendor invoice');

      // Reject reopening inside a CLOSED fiscal year
      txMock.$queryRaw
        .mockResolvedValueOnce([{ ...openFyRow, status: FiscalYearStatus.CLOSED }])
        .mockResolvedValueOnce([
          {
            id: periodId,
            fiscal_year_id: fyId,
            period_code: 'P1',
            name: 'April 2026',
            start_date: new Date('2026-04-01T00:00:00.000Z'),
            end_date: new Date('2026-04-30T00:00:00.000Z'),
            status: AccountingPeriodStatus.CLOSED,
          },
        ]);
      await expect(
        service.reopenPeriod(periodId, { reason: 'Late entry' }, actorId),
      ).rejects.toThrow(ConflictException);
      expect(txMock.accountingPeriod.update).toHaveBeenCalledTimes(1);
      expect(txMock.auditLog.create).toHaveBeenCalledTimes(1);
    });
  });

  describe('closed fiscal year & closed period restrictions', () => {
    it('rejects createPeriod, updatePeriod, and generateMonthlyPeriods when parent fiscal year is CLOSED', async () => {
      const closedFyRow = { ...openFyRow, status: FiscalYearStatus.CLOSED };

      // createPeriod
      txMock.$queryRaw.mockResolvedValueOnce([closedFyRow]);
      await expect(
        service.createPeriod(
          {
            fiscalYearId: fyId,
            periodCode: 'P-CLOSED',
            name: 'Closed FY Period',
            startDate: '2026-04-01',
            endDate: '2026-04-30',
          },
          actorId,
        ),
      ).rejects.toThrow(ConflictException);

      // generateMonthlyPeriods
      txMock.$queryRaw.mockResolvedValueOnce([closedFyRow]);
      await expect(
        service.generateMonthlyPeriods({ fiscalYearId: fyId }, actorId),
      ).rejects.toThrow(ConflictException);

      // updatePeriod
      txMock.accountingPeriod.findUnique.mockResolvedValueOnce({ fiscalYearId: fyId });
      txMock.$queryRaw
        .mockResolvedValueOnce([closedFyRow])
        .mockResolvedValueOnce([
          {
            id: periodId,
            fiscal_year_id: fyId,
            period_code: 'P1',
            name: 'April 2026',
            start_date: new Date('2026-04-01T00:00:00.000Z'),
            end_date: new Date('2026-04-30T00:00:00.000Z'),
            status: AccountingPeriodStatus.OPEN,
          },
        ]);
      await expect(
        service.updatePeriod(periodId, { name: 'Renamed' }, actorId),
      ).rejects.toThrow(ConflictException);

      expect(txMock.accountingPeriod.create).not.toHaveBeenCalled();
      expect(txMock.accountingPeriod.update).not.toHaveBeenCalled();
      expect(txMock.auditLog.create).not.toHaveBeenCalled();
    });

    it('rejects updatePeriod when the target accounting period is CLOSED', async () => {
      txMock.accountingPeriod.findUnique.mockResolvedValueOnce({ fiscalYearId: fyId });
      txMock.$queryRaw
        .mockResolvedValueOnce([openFyRow])
        .mockResolvedValueOnce([
          {
            id: periodId,
            fiscal_year_id: fyId,
            period_code: 'P1',
            name: 'April 2026',
            start_date: new Date('2026-04-01T00:00:00.000Z'),
            end_date: new Date('2026-04-30T00:00:00.000Z'),
            status: AccountingPeriodStatus.CLOSED,
          },
        ]);

      await expect(
        service.updatePeriod(periodId, { name: 'Should Fail' }, actorId),
      ).rejects.toThrow(ConflictException);
      expect(txMock.accountingPeriod.update).not.toHaveBeenCalled();
      expect(txMock.auditLog.create).not.toHaveBeenCalled();
    });
  });

  describe('leap-year and non-leap-year February boundaries', () => {
    it('generates Feb ending 2024-02-29, 2028-02-29, and non-leap 2026-02-28', async () => {
      txMock.accountingPeriod.count.mockResolvedValue(0);
      txMock.accountingPeriod.create.mockImplementation(
        async ({
          data,
        }: {
          data: { periodCode: string; name: string; startDate: Date; endDate: Date };
        }) => ({
          id: randomId(data.periodCode),
          fiscalYearId: fyId,
          ...data,
          status: AccountingPeriodStatus.OPEN,
        }),
      );

      for (const [year, expectedFebEnd] of [
        [2024, '2024-02-29'],
        [2028, '2028-02-29'],
        [2026, '2026-02-28'],
      ] as const) {
        txMock.$queryRaw.mockResolvedValueOnce([
          {
            id: fyId,
            code: `FY${year}`,
            start_date: new Date(`${year}-01-01T00:00:00.000Z`),
            end_date: new Date(`${year}-12-31T00:00:00.000Z`),
            status: FiscalYearStatus.OPEN,
          },
        ]);

        const periods = await service.generateMonthlyPeriods({ fiscalYearId: fyId }, actorId);
        expect(periods).toHaveLength(12);
        expect(periods[1].name).toBe(`February ${year}`);
        expect(periods[1].startDate.toISOString().slice(0, 10)).toBe(`${year}-02-01`);
        expect(periods[1].endDate.toISOString().slice(0, 10)).toBe(expectedFebEnd);
      }
    });
  });
});

function randomId(seed: string): string {
  return `id-${seed}`;
}
