import {
  NotFoundException,
  UnprocessableEntityException,
} from '@nestjs/common';
import { AccountType, Prisma } from '@prisma/client';
import { vi } from 'vitest';
import type { PrismaService } from '../database/prisma.service.js';
import { LedgerDateBasis } from './dto/ledger-query-common.js';
import { LedgerService } from './ledger.service.js';

describe('LedgerService Unit Tests', () => {
  const accId = '11111111-1111-4111-8111-111111111111';
  const fyId = '22222222-2222-4222-8222-222222222222';
  const fy2Id = '33333333-3333-4333-8333-333333333333';
  const apId = '44444444-4444-4444-8444-444444444444';

  function buildTxMock() {
    return {
      chartOfAccount: {
        findUnique: vi.fn().mockResolvedValue({
          id: accId,
          accountCode: '1100',
          name: 'Cash',
          accountType: AccountType.ASSET,
          isPosting: true,
          isActive: true,
        }),
      },
      accountingConfig: {
        findFirst: vi.fn().mockResolvedValue({
          baseCurrency: {
            id: 'cur-1',
            code: 'KWD',
            name: 'Kuwaiti Dinar',
            decimalPlaces: 3,
          },
        }),
      },
      fiscalYear: {
        findUnique: vi.fn().mockResolvedValue({
          id: fyId,
          code: 'FY2026',
          name: 'FY 2026',
          startDate: new Date('2026-01-01T00:00:00.000Z'),
          endDate: new Date('2026-12-31T00:00:00.000Z'),
        }),
      },
      accountingPeriod: {
        findUnique: vi.fn().mockResolvedValue({
          id: apId,
          fiscalYearId: fyId,
          periodCode: '2026-01',
          name: 'Jan 2026',
          startDate: new Date('2026-01-01T00:00:00.000Z'),
          endDate: new Date('2026-01-31T00:00:00.000Z'),
        }),
      },
      $queryRaw: vi.fn(),
    } as unknown as Prisma.TransactionClient;
  }

  function makeService(tx: Prisma.TransactionClient) {
    const prismaMock = {
      $transaction: vi.fn(
        async (
          cb: (t: Prisma.TransactionClient) => Promise<unknown>,
          _opts?: unknown,
        ) => cb(tx),
      ),
    } as unknown as PrismaService;
    return { service: new LedgerService(prismaMock), prismaMock };
  }

  it('resolves date ranges across CUSTOM_RANGE, ACCOUNTING_PERIOD, FISCAL_YEAR, and ALL_HISTORY', async () => {
    const tx = buildTxMock();
    const { service } = makeService(tx);

    const allHist = await service.resolveEffectiveDateRange(tx, {});
    expect(allHist.scopeType).toBe('ALL_HISTORY');
    expect(allHist.effectiveFromDate).toBeNull();
    expect(allHist.effectiveToDate).toBeNull();
    expect(allHist.dateBasis).toBe(LedgerDateBasis.POSTING_DATE);

    const periodRange = await service.resolveEffectiveDateRange(tx, {
      accountingPeriodId: apId,
      dateBasis: LedgerDateBasis.ENTRY_DATE,
    });
    expect(periodRange.scopeType).toBe('ACCOUNTING_PERIOD');
    expect(periodRange.effectiveFromDate?.toISOString().slice(0, 10)).toBe(
      '2026-01-01',
    );
    expect(periodRange.effectiveToDate?.toISOString().slice(0, 10)).toBe(
      '2026-01-31',
    );
    expect(periodRange.dateBasis).toBe(LedgerDateBasis.ENTRY_DATE);

    const fyRange = await service.resolveEffectiveDateRange(tx, {
      fiscalYearId: fyId,
    });
    expect(fyRange.scopeType).toBe('FISCAL_YEAR');
    expect(fyRange.effectiveToDate?.toISOString().slice(0, 10)).toBe(
      '2026-12-31',
    );

    const custom = await service.resolveEffectiveDateRange(tx, {
      fiscalYearId: fyId,
      accountingPeriodId: apId,
      fromDate: '2026-01-05',
      toDate: '2026-01-20',
    });
    expect(custom.scopeType).toBe('CUSTOM_RANGE');
    expect(custom.effectiveFromDate?.toISOString().slice(0, 10)).toBe(
      '2026-01-05',
    );
  });

  it('validates fiscal-year/period relationship and throws NotFound/Unprocessable on invalid IDs or ranges', async () => {
    const tx = buildTxMock();
    const { service } = makeService(tx);

    (tx.fiscalYear.findUnique as ReturnType<typeof vi.fn>).mockResolvedValueOnce({
      id: fy2Id,
      code: 'FY2027',
      name: 'FY 2027',
      startDate: new Date('2027-01-01T00:00:00.000Z'),
      endDate: new Date('2027-12-31T00:00:00.000Z'),
    });
    await expect(
      service.resolveEffectiveDateRange(tx, {
        fiscalYearId: fy2Id,
        accountingPeriodId: apId,
      }),
    ).rejects.toThrow(UnprocessableEntityException);

    (tx.fiscalYear.findUnique as ReturnType<typeof vi.fn>).mockResolvedValueOnce(
      null,
    );
    await expect(
      service.resolveEffectiveDateRange(tx, { fiscalYearId: fy2Id }),
    ).rejects.toThrow(NotFoundException);

    (
      tx.accountingPeriod.findUnique as ReturnType<typeof vi.fn>
    ).mockResolvedValueOnce(null);
    await expect(
      service.resolveEffectiveDateRange(tx, { accountingPeriodId: apId }),
    ).rejects.toThrow(NotFoundException);

    await expect(
      service.resolveEffectiveDateRange(tx, {
        fromDate: '2026-02-10',
        toDate: '2026-02-01',
      }),
    ).rejects.toThrow(UnprocessableEntityException);
  });

  it('splits net balances with Decimal precision and computes Trial Balance reconciliation', async () => {
    const tx = buildTxMock();
    const { service, prismaMock } = makeService(tx);

    expect(service.splitNetDebitCredit(new Prisma.Decimal('12.345'))).toEqual({
      debit: new Prisma.Decimal('12.345'),
      credit: new Prisma.Decimal(0),
    });
    expect(service.splitNetDebitCredit(new Prisma.Decimal('-99.500'))).toEqual({
      debit: new Prisma.Decimal(0),
      credit: new Prisma.Decimal('99.500'),
    });

    (tx.$queryRaw as ReturnType<typeof vi.fn>).mockResolvedValueOnce([
      {
        account_id: accId,
        account_code: '1100',
        account_name: 'Cash',
        account_type: AccountType.ASSET,
        is_active: true,
        opening_net_base: '100.125',
        period_debit_base: '50.000',
        period_credit_base: '20.000',
        movement_line_count: 2n,
      },
      {
        account_id: fy2Id,
        account_code: '4000',
        account_name: 'Revenue',
        account_type: AccountType.REVENUE,
        is_active: false,
        opening_net_base: '-100.125',
        period_debit_base: '20.000',
        period_credit_base: '50.000',
        movement_line_count: 2n,
      },
    ]);

    const tb = await service.getTrialBalance({
      fromDate: '2026-01-01',
      toDate: '2026-01-31',
      dateBasis: LedgerDateBasis.ENTRY_DATE,
    });

    expect(prismaMock.$transaction).toHaveBeenCalledWith(
      expect.any(Function),
      { isolationLevel: Prisma.TransactionIsolationLevel.RepeatableRead },
    );
    expect(tb.totals).toEqual({
      openingDebitBase: '100.125',
      openingCreditBase: '100.125',
      periodDebitBase: '70.000',
      periodCreditBase: '70.000',
      closingDebitBase: '130.125',
      closingCreditBase: '130.125',
    });

    const sqlCall = (tx.$queryRaw as ReturnType<typeof vi.fn>).mock.calls[0];
    expect(JSON.stringify(sqlCall)).toContain('je.entry_date');
  });

  it('throws NotFoundException for unknown account and computes pagination metadata accurately', async () => {
    const tx = buildTxMock();
    const { service } = makeService(tx);

    (
      tx.chartOfAccount.findUnique as ReturnType<typeof vi.fn>
    ).mockResolvedValueOnce(null);
    await expect(
      service.getGeneralLedger({ accountId: accId }),
    ).rejects.toThrow(NotFoundException);

    (
      tx.chartOfAccount.findUnique as ReturnType<typeof vi.fn>
    ).mockResolvedValueOnce(null);
    await expect(service.getAccountActivity(accId, {})).rejects.toThrow(
      NotFoundException,
    );

    (tx.$queryRaw as ReturnType<typeof vi.fn>)
      .mockResolvedValueOnce([
        { total_count: 0n, total_debit_base: '0', total_credit_base: '0' },
      ])
      .mockResolvedValueOnce([]);

    const emptyGl = await service.getGeneralLedger({
      accountId: accId,
      page: 1,
      pageSize: 50,
    });
    expect(emptyGl.pagination).toEqual({
      page: 1,
      pageSize: 50,
      total: 0,
      totalPages: 0,
    });
  });
});
