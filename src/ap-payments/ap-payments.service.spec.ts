import { BadRequestException } from '@nestjs/common';
import {
  AccountType,
  ApBillStatus,
  ApPaymentMethod,
  ApPaymentStatus,
} from '@prisma/client';
import { vi } from 'vitest';
import { ApPaymentsService } from './ap-payments.service.js';

describe('ApPaymentsService (unit) — bankGlAccountId validation', () => {
  const actorId = '11111111-1111-4111-8111-111111111111';
  const vendorId = '22222222-2222-4222-8222-222222222222';
  const currencyId = '33333333-3333-4333-8333-333333333333';
  const billId = '44444444-4444-4444-8444-444444444444';
  const bankGlAccountId = '55555555-5555-4555-8555-555555555555';

  let txMock: any;
  let prismaMock: any;
  let service: ApPaymentsService;

  const baseDto = {
    vendorId,
    currencyId,
    exchangeRate: '1',
    paymentDate: '2026-12-09',
    amount: '100',
    paymentMethod: ApPaymentMethod.BANK_TRANSFER,
    bankGlAccountId,
    allocations: [{ billId, allocatedAmount: '100' }],
  };

  beforeEach(() => {
    txMock = {
      $executeRaw: vi.fn().mockResolvedValue(1),
      accountingConfig: {
        findFirst: vi.fn().mockResolvedValue({
          id: 'cfg-1',
          baseCurrencyId: currencyId,
          isActive: true,
        }),
      },
      vendor: {
        findUnique: vi.fn().mockResolvedValue({ id: vendorId, name: 'Vendor A' }),
      },
      chartOfAccount: {
        findUnique: vi.fn(),
      },
      apBill: {
        findMany: vi.fn().mockResolvedValue([
          {
            id: billId,
            billNumber: 'BILL-001',
            vendorId,
            currencyId,
            status: ApBillStatus.POSTED,
            totalAmount: '100',
            allocations: [],
          },
        ]),
      },
      apPayment: {
        create: vi.fn().mockResolvedValue({
          id: 'pay-1',
          paymentNumber: 'APP-2026-00001',
          status: ApPaymentStatus.DRAFT,
        }),
      },
      auditLog: {
        create: vi.fn().mockResolvedValue({ id: 'audit-1' }),
      },
    };

    prismaMock = {
      $transaction: vi.fn(async (cb: (tx: any) => Promise<any>) => cb(txMock)),
    };

    service = new ApPaymentsService(prismaMock);
    vi.spyOn(service as any, 'generateSequenceNumber').mockResolvedValue(
      'APP-2026-00001',
    );
  });

  it('accepts an active, postable ASSET bank GL account', async () => {
    txMock.chartOfAccount.findUnique.mockResolvedValueOnce({
      id: bankGlAccountId,
      isActive: true,
      isPosting: true,
      accountType: AccountType.ASSET,
    });

    const result = await service.createPayment(baseDto, actorId);
    expect(result.paymentNumber).toBe('APP-2026-00001');
    expect(txMock.apPayment.create).toHaveBeenCalledTimes(1);
  });

  it.each([
    AccountType.LIABILITY,
    AccountType.EQUITY,
    AccountType.REVENUE,
    AccountType.EXPENSE,
  ])('rejects %s bank GL account with BadRequestException', async (badType) => {
    txMock.chartOfAccount.findUnique.mockResolvedValueOnce({
      id: bankGlAccountId,
      isActive: true,
      isPosting: true,
      accountType: badType,
    });

    await expect(service.createPayment(baseDto, actorId)).rejects.toBeInstanceOf(
      BadRequestException,
    );
  });

  it('rejects inactive ASSET bank GL account', async () => {
    txMock.chartOfAccount.findUnique.mockResolvedValueOnce({
      id: bankGlAccountId,
      isActive: false,
      isPosting: true,
      accountType: AccountType.ASSET,
    });

    await expect(service.createPayment(baseDto, actorId)).rejects.toBeInstanceOf(
      BadRequestException,
    );
  });

  it('rejects non-postable ASSET bank GL account', async () => {
    txMock.chartOfAccount.findUnique.mockResolvedValueOnce({
      id: bankGlAccountId,
      isActive: true,
      isPosting: false,
      accountType: AccountType.ASSET,
    });

    await expect(service.createPayment(baseDto, actorId)).rejects.toBeInstanceOf(
      BadRequestException,
    );
  });

  it('rejects non-existent bank GL account', async () => {
    txMock.chartOfAccount.findUnique.mockResolvedValueOnce(null);

    await expect(service.createPayment(baseDto, actorId)).rejects.toBeInstanceOf(
      BadRequestException,
    );
  });

  it('rejects non-ASSET bank GL account in createBatch', async () => {
    txMock.chartOfAccount.findUnique.mockResolvedValueOnce({
      id: bankGlAccountId,
      isActive: true,
      isPosting: true,
      accountType: AccountType.EXPENSE,
    });

    await expect(
      service.createBatch(
        {
          paymentDate: '2026-12-09',
          bankGlAccountId,
          paymentMethod: ApPaymentMethod.BANK_TRANSFER,
          items: [{ billId, amount: '100' }],
        },
        actorId,
      ),
    ).rejects.toBeInstanceOf(BadRequestException);
  });
});
