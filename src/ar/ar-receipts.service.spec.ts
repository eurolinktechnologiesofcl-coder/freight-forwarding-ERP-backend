import { BadRequestException } from '@nestjs/common';
import {
  AccountType,
  ApPaymentMethod,
  ArInvoiceStatus,
  ArReceiptStatus,
} from '@prisma/client';
import { vi } from 'vitest';
import { ArReceiptsService } from './ar-receipts.service.js';

describe('ArReceiptsService (unit) — bankGlAccountId validation', () => {
  const actorId = '11111111-1111-4111-8111-111111111111';
  const customerId = '22222222-2222-4222-8222-222222222222';
  const currencyId = '33333333-3333-4333-8333-333333333333';
  const invoiceId = '44444444-4444-4444-8444-444444444444';
  const bankGlAccountId = '55555555-5555-4555-8555-555555555555';

  let txMock: any;
  let prismaMock: any;
  let service: ArReceiptsService;

  const baseDto = {
    customerId,
    currencyId,
    exchangeRate: '1',
    receiptDate: '2026-12-09',
    amount: '100',
    paymentMethod: ApPaymentMethod.BANK_TRANSFER,
    bankGlAccountId,
    allocations: [{ invoiceId, allocatedAmount: '100' }],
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
      customer: {
        findUnique: vi.fn().mockResolvedValue({ id: customerId, name: 'Cust A' }),
      },
      chartOfAccount: {
        findUnique: vi.fn(),
      },
      arInvoice: {
        findMany: vi.fn().mockResolvedValue([
          {
            id: invoiceId,
            invoiceNumber: 'INV-001',
            customerId,
            currencyId,
            status: ArInvoiceStatus.POSTED,
            totalAmount: '100',
            allocations: [],
          },
        ]),
      },
      arReceipt: {
        create: vi.fn().mockResolvedValue({
          id: 'rct-1',
          receiptNumber: 'RCT-2026-00001',
          status: ArReceiptStatus.DRAFT,
        }),
      },
      auditLog: {
        create: vi.fn().mockResolvedValue({ id: 'audit-1' }),
      },
    };

    prismaMock = {
      $transaction: vi.fn(async (cb: (tx: any) => Promise<any>) => cb(txMock)),
    };

    service = new ArReceiptsService(prismaMock);
    vi.spyOn(service as any, 'generateSequenceNumber').mockResolvedValue(
      'RCT-2026-00001',
    );
  });

  it('accepts an active, postable ASSET bank GL account', async () => {
    txMock.chartOfAccount.findUnique.mockResolvedValueOnce({
      id: bankGlAccountId,
      isActive: true,
      isPosting: true,
      accountType: AccountType.ASSET,
    });

    const result = await service.createReceipt(baseDto, actorId);
    expect(result.receiptNumber).toBe('RCT-2026-00001');
    expect(txMock.arReceipt.create).toHaveBeenCalledTimes(1);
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

    await expect(service.createReceipt(baseDto, actorId)).rejects.toBeInstanceOf(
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

    await expect(service.createReceipt(baseDto, actorId)).rejects.toBeInstanceOf(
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

    await expect(service.createReceipt(baseDto, actorId)).rejects.toBeInstanceOf(
      BadRequestException,
    );
  });

  it('rejects non-existent bank GL account', async () => {
    txMock.chartOfAccount.findUnique.mockResolvedValueOnce(null);

    await expect(service.createReceipt(baseDto, actorId)).rejects.toBeInstanceOf(
      BadRequestException,
    );
  });
});
