import { BadRequestException, ConflictException, NotFoundException } from '@nestjs/common';
import { FiscalYearStatus } from '@prisma/client';
import { vi } from 'vitest';
import type { PrismaService } from '../database/prisma.service.js';
import { FiscalYearsService } from './fiscal-years.service.js';

describe('FiscalYearsService', () => {
  const actorId = '11111111-1111-4111-8111-111111111111';
  const fyId = '22222222-2222-4222-8222-222222222222';

  let service: FiscalYearsService;
  let txMock: {
    $executeRaw: ReturnType<typeof vi.fn>;
    $queryRaw: ReturnType<typeof vi.fn>;
    fiscalYear: {
      findFirst: ReturnType<typeof vi.fn>;
      create: ReturnType<typeof vi.fn>;
      update: ReturnType<typeof vi.fn>;
    };
    auditLog: { create: ReturnType<typeof vi.fn> };
  };
  let prismaMock: {
    $transaction: ReturnType<typeof vi.fn>;
    fiscalYear: {
      findMany: ReturnType<typeof vi.fn>;
      count: ReturnType<typeof vi.fn>;
      findUnique: ReturnType<typeof vi.fn>;
    };
  };

  beforeEach(() => {
    txMock = {
      $executeRaw: vi.fn().mockResolvedValue(1),
      $queryRaw: vi.fn(),
      fiscalYear: {
        findFirst: vi.fn().mockResolvedValue(null),
        create: vi.fn(),
        update: vi.fn(),
      },
      auditLog: { create: vi.fn().mockResolvedValue({ id: 'audit-1' }) },
    };
    prismaMock = {
      $transaction: vi.fn((cb: (tx: typeof txMock) => unknown) => cb(txMock)),
      fiscalYear: {
        findMany: vi.fn(),
        count: vi.fn(),
        findUnique: vi.fn(),
      },
    };
    service = new FiscalYearsService(prismaMock as unknown as PrismaService);
  });

  describe('createFiscalYear', () => {
    it('creates a configurable fiscal year (e.g. April-March) and writes AuditLog', async () => {
      const created = {
        id: fyId,
        code: 'FY2026-27',
        name: 'FY 2026-2027',
        startDate: new Date('2026-04-01T00:00:00.000Z'),
        endDate: new Date('2027-03-31T00:00:00.000Z'),
        status: FiscalYearStatus.OPEN,
        createdAt: new Date(),
        updatedAt: new Date(),
        _count: { periods: 0 },
      };
      txMock.fiscalYear.create.mockResolvedValue(created);

      const res = await service.createFiscalYear(
        {
          code: 'FY2026-27',
          name: 'FY 2026-2027',
          startDate: '2026-04-01',
          endDate: '2027-03-31',
        },
        actorId,
      );

      expect(res.code).toBe('FY2026-27');
      expect(txMock.$executeRaw).toHaveBeenCalledTimes(1);
      expect(txMock.auditLog.create).toHaveBeenCalledWith(
        expect.objectContaining({
          data: expect.objectContaining({
            userId: actorId,
            module: 'FISCAL_YEARS',
            action: 'FISCAL_YEAR_CREATED',
          }),
        }),
      );
    });

    it('rejects endDate <= startDate', async () => {
      await expect(
        service.createFiscalYear(
          {
            code: 'FY2026',
            name: 'Invalid',
            startDate: '2026-04-01',
            endDate: '2026-04-01',
          },
          actorId,
        ),
      ).rejects.toThrow(BadRequestException);
    });

    it('rejects overlapping fiscal years', async () => {
      txMock.fiscalYear.findFirst.mockResolvedValue({ id: 'other', code: 'FY2026' });

      await expect(
        service.createFiscalYear(
          {
            code: 'FY2026-B',
            name: 'Overlap',
            startDate: '2026-06-01',
            endDate: '2027-05-31',
          },
          actorId,
        ),
      ).rejects.toThrow(ConflictException);
      expect(txMock.fiscalYear.create).not.toHaveBeenCalled();
    });

    it('propagates AuditLog failure for transaction rollback', async () => {
      txMock.fiscalYear.create.mockResolvedValue({
        id: fyId,
        code: 'FY2026',
        name: 'FY 2026',
        startDate: new Date('2026-01-01T00:00:00.000Z'),
        endDate: new Date('2026-12-31T00:00:00.000Z'),
        status: FiscalYearStatus.OPEN,
      });
      txMock.auditLog.create.mockRejectedValue(new Error('audit_failed'));

      await expect(
        service.createFiscalYear(
          { code: 'FY2026', name: 'FY 2026', startDate: '2026-01-01', endDate: '2026-12-31' },
          actorId,
        ),
      ).rejects.toThrow('audit_failed');
    });
  });

  describe('updateFiscalYear', () => {
    it('rejects modifications to a closed fiscal year', async () => {
      txMock.$queryRaw.mockResolvedValueOnce([
        {
          id: fyId,
          code: 'FY2025',
          name: 'FY 2025',
          start_date: new Date('2025-01-01T00:00:00.000Z'),
          end_date: new Date('2025-12-31T00:00:00.000Z'),
          status: FiscalYearStatus.CLOSED,
        },
      ]);

      await expect(
        service.updateFiscalYear(fyId, { name: 'Updated' }, actorId),
      ).rejects.toThrow(ConflictException);
    });

    it('rejects date shrink that would leave child periods outside the fiscal year', async () => {
      txMock.$queryRaw
        .mockResolvedValueOnce([
          {
            id: fyId,
            code: 'FY2026',
            name: 'FY 2026',
            start_date: new Date('2026-01-01T00:00:00.000Z'),
            end_date: new Date('2026-12-31T00:00:00.000Z'),
            status: FiscalYearStatus.OPEN,
          },
        ])
        .mockResolvedValueOnce([
          {
            id: 'p1',
            start_date: new Date('2026-12-01T00:00:00.000Z'),
            end_date: new Date('2026-12-31T00:00:00.000Z'),
          },
        ]);

      await expect(
        service.updateFiscalYear(fyId, { endDate: '2026-11-30' }, actorId),
      ).rejects.toThrow(ConflictException);
      expect(txMock.fiscalYear.update).not.toHaveBeenCalled();
    });

    it('throws NotFoundException when fiscal year does not exist', async () => {
      txMock.$queryRaw.mockResolvedValueOnce([]);
      await expect(service.updateFiscalYear(fyId, { name: 'X' }, actorId)).rejects.toThrow(
        NotFoundException,
      );
    });
  });
});
