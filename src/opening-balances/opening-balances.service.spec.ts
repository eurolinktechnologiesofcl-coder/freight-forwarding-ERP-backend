import { BadRequestException, ConflictException } from '@nestjs/common';
import {
  OpeningBalanceDirection,
  OpeningBalanceStatus,
  OpeningBalanceType,
} from '@prisma/client';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { OpeningBalancesService } from './opening-balances.service.js';

describe('OpeningBalancesService', () => {
  let service: OpeningBalancesService;
  let prismaMock: {
    $transaction: ReturnType<typeof vi.fn>;
    chartOfAccount: { findUnique: ReturnType<typeof vi.fn> };
    accountingConfig: { findFirst: ReturnType<typeof vi.fn> };
    currency: { findUnique: ReturnType<typeof vi.fn> };
    openingBalance: {
      findUnique: ReturnType<typeof vi.fn>;
      create: ReturnType<typeof vi.fn>;
      update: ReturnType<typeof vi.fn>;
    };
    $queryRawUnsafe: ReturnType<typeof vi.fn>;
  };

  beforeEach(() => {
    prismaMock = {
      chartOfAccount: { findUnique: vi.fn() },
      accountingConfig: { findFirst: vi.fn() },
      currency: { findUnique: vi.fn() },
      openingBalance: {
        findUnique: vi.fn(),
        create: vi.fn(),
        update: vi.fn(),
      },
      $queryRawUnsafe: vi.fn().mockResolvedValue([{ seq: 0 }]),
      $transaction: vi.fn(),
    };
    prismaMock.$transaction.mockImplementation(
      (cb: (tx: typeof prismaMock) => unknown) => cb(prismaMock),
    );
    service = new OpeningBalancesService(prismaMock as never);
  });

  it('requires customerId for AR opening balance', async () => {
    await expect(
      service.createOpeningBalance(
        {
          balanceType: OpeningBalanceType.AR,
          asOfDate: '2026-01-01',
          glAccountId: 'gl-1',
          offsetAccountId: 'off-1',
          currencyId: 'curr-1',
          amount: 1000,
        },
        'user-1',
      ),
    ).rejects.toBeInstanceOf(BadRequestException);
  });

  it('creates a DRAFT cashbook opening balance', async () => {
    prismaMock.chartOfAccount.findUnique
      .mockResolvedValueOnce({ id: 'gl-1', isActive: true, isPosting: true })
      .mockResolvedValueOnce({ id: 'off-1', isActive: true, isPosting: true });
    prismaMock.accountingConfig.findFirst.mockResolvedValue({
      baseCurrencyId: 'curr-1',
    });
    prismaMock.currency.findUnique.mockResolvedValue({
      id: 'curr-1',
      isActive: true,
    });
    prismaMock.openingBalance.create.mockResolvedValue({
      id: 'ob-1',
      entryNumber: 'OB-202612-00001',
      balanceType: OpeningBalanceType.CASHBOOK,
      direction: OpeningBalanceDirection.DEBIT,
      status: OpeningBalanceStatus.DRAFT,
    });

    const created = await service.createOpeningBalance(
      {
        balanceType: OpeningBalanceType.CASHBOOK,
        asOfDate: '2026-01-01',
        glAccountId: 'gl-1',
        offsetAccountId: 'off-1',
        currencyId: 'curr-1',
        amount: 5000,
      },
      'user-1',
    );

    expect(created.status).toBe(OpeningBalanceStatus.DRAFT);
  });

  it('blocks updating a POSTED opening balance', async () => {
    prismaMock.openingBalance.findUnique.mockResolvedValue({
      id: 'ob-1',
      status: OpeningBalanceStatus.POSTED,
    });

    await expect(
      service.updateOpeningBalance('ob-1', { amount: 2000 }),
    ).rejects.toBeInstanceOf(ConflictException);
  });
});
