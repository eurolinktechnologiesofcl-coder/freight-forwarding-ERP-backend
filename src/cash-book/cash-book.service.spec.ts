import { BadRequestException, ConflictException } from '@nestjs/common';
import { CashBookEntryType, CashBookStatus } from '@prisma/client';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { CashBookService } from './cash-book.service.js';

describe('CashBookService', () => {
  let service: CashBookService;
  let prismaMock: {
    $transaction: ReturnType<typeof vi.fn>;
    chartOfAccount: { findUnique: ReturnType<typeof vi.fn> };
    accountingConfig: { findFirst: ReturnType<typeof vi.fn> };
    currency: { findUnique: ReturnType<typeof vi.fn> };
    cashBookEntry: {
      findUnique: ReturnType<typeof vi.fn>;
      create: ReturnType<typeof vi.fn>;
      update: ReturnType<typeof vi.fn>;
    };
    auditLog: { create: ReturnType<typeof vi.fn> };
    $queryRawUnsafe: ReturnType<typeof vi.fn>;
  };

  beforeEach(() => {
    prismaMock = {
      chartOfAccount: { findUnique: vi.fn() },
      accountingConfig: { findFirst: vi.fn() },
      currency: { findUnique: vi.fn() },
      cashBookEntry: {
        findUnique: vi.fn(),
        create: vi.fn(),
        update: vi.fn(),
      },
      auditLog: { create: vi.fn() },
      $queryRawUnsafe: vi.fn().mockResolvedValue([{ seq: 0 }]),
      $transaction: vi.fn(),
    };
    prismaMock.$transaction.mockImplementation(
      (cb: (tx: typeof prismaMock) => unknown) => cb(prismaMock),
    );
    service = new CashBookService(prismaMock as never);
  });

  it('rejects creating an entry when bank and offset GL accounts are identical', async () => {
    await expect(
      service.createEntry(
        {
          entryType: CashBookEntryType.CASH_RECEIPT,
          entryDate: '2026-12-16',
          cashOrBankGlAccountId: 'acc-1',
          offsetGlAccountId: 'acc-1',
          currencyId: 'curr-1',
          amount: 500,
        },
        'user-1',
      ),
    ).rejects.toBeInstanceOf(BadRequestException);
  });

  it('creates a DRAFT cash receipt with generated sequence number', async () => {
    prismaMock.chartOfAccount.findUnique
      .mockResolvedValueOnce({ id: 'bank-1', isActive: true, isPosting: true })
      .mockResolvedValueOnce({ id: 'off-1', isActive: true, isPosting: true });
    prismaMock.accountingConfig.findFirst.mockResolvedValue({
      baseCurrencyId: 'curr-1',
    });
    prismaMock.currency.findUnique.mockResolvedValue({
      id: 'curr-1',
      isActive: true,
    });
    prismaMock.cashBookEntry.create.mockResolvedValue({
      id: 'cb-1',
      entryNumber: 'CB-202612-00001',
      entryType: CashBookEntryType.CASH_RECEIPT,
      status: CashBookStatus.DRAFT,
    });

    const created = await service.createEntry(
      {
        entryType: CashBookEntryType.CASH_RECEIPT,
        entryDate: '2026-12-16',
        cashOrBankGlAccountId: 'bank-1',
        offsetGlAccountId: 'off-1',
        currencyId: 'curr-1',
        amount: 250,
      },
      'user-1',
    );

    expect(created.status).toBe(CashBookStatus.DRAFT);
    expect(prismaMock.auditLog.create).toHaveBeenCalledTimes(1);
  });

  it('prevents cancelling a non-DRAFT entry', async () => {
    prismaMock.cashBookEntry.findUnique.mockResolvedValue({
      id: 'cb-1',
      status: CashBookStatus.POSTED,
    });

    await expect(service.cancelEntry('cb-1')).rejects.toBeInstanceOf(
      ConflictException,
    );
  });
});
