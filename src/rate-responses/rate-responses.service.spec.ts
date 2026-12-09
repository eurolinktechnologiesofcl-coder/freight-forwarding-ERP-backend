import {
  BadRequestException,
  ConflictException,
  NotFoundException,
  UnprocessableEntityException,
} from '@nestjs/common';
import { Prisma, RateRequestStatus } from '@prisma/client';
import { vi } from 'vitest';
import type { PrismaService } from '../database/prisma.service.js';
import { RateResponsesService } from './rate-responses.service.js';

describe('RateResponsesService Unit', () => {
  const actorId = '11111111-1111-4111-8111-111111111111';
  const rrId = '22222222-2222-4222-8222-222222222222';
  const recipientId = '33333333-3333-4333-8333-333333333333';
  const itemId = '44444444-4444-4444-8444-444444444444';
  const chargeCodeId = '55555555-5555-4555-8555-555555555555';
  const currencyId = '66666666-6666-4666-8666-666666666666';
  const otherCurrencyId = '77777777-7777-4777-8777-777777777777';
  const vendorId = '88888888-8888-4888-8888-888888888888';

  let txMock: {
    $queryRaw: ReturnType<typeof vi.fn>;
    accountingConfig: { findFirst: ReturnType<typeof vi.fn> };
    currency: { findFirst: ReturnType<typeof vi.fn> };
    exchangeRate: { findFirst: ReturnType<typeof vi.fn> };
    vendorRateResponse: {
      findFirst: ReturnType<typeof vi.fn>;
      create: ReturnType<typeof vi.fn>;
    };
    vendorRateResponseLine: {
      findFirst: ReturnType<typeof vi.fn>;
      findMany: ReturnType<typeof vi.fn>;
      findUnique: ReturnType<typeof vi.fn>;
      updateMany: ReturnType<typeof vi.fn>;
      update: ReturnType<typeof vi.fn>;
    };
    auditLog: { create: ReturnType<typeof vi.fn> };
  };
  let prismaMock: {
    $transaction: ReturnType<typeof vi.fn>;
    vendorRateRequest: { findUnique: ReturnType<typeof vi.fn> };
    vendorRateRequestRecipient: { findFirst: ReturnType<typeof vi.fn> };
  };
  let service: RateResponsesService;

  beforeEach(() => {
    txMock = {
      $queryRaw: vi.fn(),
      accountingConfig: {
        findFirst: vi.fn().mockResolvedValue({ baseCurrencyId: currencyId }),
      },
      currency: { findFirst: vi.fn().mockResolvedValue(null) },
      exchangeRate: { findFirst: vi.fn().mockResolvedValue(null) },
      vendorRateResponse: {
        findFirst: vi.fn().mockResolvedValue(null),
        create: vi.fn().mockResolvedValue({
          id: 'resp-1',
          recipientId,
          revisionNo: 1,
          currencyId,
          totalQuotedAmount: new Prisma.Decimal(100),
          lines: [{ id: 'line-1' }],
        }),
      },
      vendorRateResponseLine: {
        findFirst: vi.fn().mockResolvedValue(null),
        findMany: vi.fn().mockResolvedValue([]),
        findUnique: vi.fn().mockResolvedValue(null),
        updateMany: vi.fn().mockResolvedValue({ count: 0 }),
        update: vi.fn().mockResolvedValue({ id: 'line-1', isSelected: true }),
      },
      auditLog: { create: vi.fn().mockResolvedValue({ id: 'audit-1' }) },
    };

    prismaMock = {
      $transaction: vi.fn((cb: (tx: unknown) => unknown) => cb(txMock)),
      vendorRateRequest: {
        findUnique: vi.fn().mockResolvedValue(null),
      },
      vendorRateRequestRecipient: {
        findFirst: vi.fn().mockResolvedValue({
          id: recipientId,
          vendorId,
          agentId: null,
        }),
      },
    };

    service = new RateResponsesService(prismaMock as unknown as PrismaService);
  });

  it('rejects duplicate rateRequestItemId and header/line currency mismatch', async () => {
    await expect(
      service.recordResponse(
        rrId,
        recipientId,
        {
          currencyId,
          lines: [
            { rateRequestItemId: itemId, chargeCodeId, amount: 10, currencyId },
            { rateRequestItemId: itemId, chargeCodeId, amount: 20, currencyId },
          ],
        },
        actorId,
      ),
    ).rejects.toThrow(BadRequestException);

    await expect(
      service.recordResponse(
        rrId,
        recipientId,
        {
          currencyId,
          lines: [
            {
              rateRequestItemId: itemId,
              chargeCodeId,
              amount: 10,
              currencyId: otherCurrencyId,
            },
          ],
        },
        actorId,
      ),
    ).rejects.toThrow(UnprocessableEntityException);
  });

  it('records response with computed totalQuotedAmount, revisionNo, and AuditLog', async () => {
    txMock.$queryRaw
      .mockResolvedValueOnce([
        {
          id: currencyId,
          code: 'KWD',
          decimal_places: 3,
          is_base: true,
          is_active: true,
        },
      ])
      .mockResolvedValueOnce([{ id: chargeCodeId, is_active: true }])
      .mockResolvedValueOnce([{ id: vendorId, is_active: true }])
      .mockResolvedValueOnce([
        {
          id: rrId,
          request_no: 'RR-1',
          status: RateRequestStatus.SENT,
          due_by: null,
        },
      ])
      .mockResolvedValueOnce([
        {
          id: recipientId,
          rate_request_id: rrId,
          vendor_id: vendorId,
          agent_id: null,
          recipient_email: 'v@example.com',
        },
      ])
      .mockResolvedValueOnce([
        {
          id: itemId,
          rate_request_id: rrId,
          line_no: 1,
          charge_code_id: chargeCodeId,
        },
      ]);

    const res = await service.recordResponse(
      rrId,
      recipientId,
      {
        currencyId,
        lines: [{ rateRequestItemId: itemId, chargeCodeId, amount: 125.5, currencyId }],
      },
      actorId,
    );

    expect(res.revisionNo).toBe(1);
    expect(txMock.auditLog.create).toHaveBeenCalledWith(
      expect.objectContaining({
        data: expect.objectContaining({
          module: 'RATE_RESPONSES',
          action: 'RATE_RESPONSE_RECORDED',
        }),
      }),
    );
  });

  it('rejects non-SENT request and missing exchangeRateSnapshot for non-base currency without ExchangeRate', async () => {
    txMock.$queryRaw
      .mockResolvedValueOnce([
        {
          id: otherCurrencyId,
          code: 'USD',
          decimal_places: 2,
          is_base: false,
          is_active: true,
        },
      ])
      .mockResolvedValueOnce([{ id: chargeCodeId, is_active: true }])
      .mockResolvedValueOnce([{ id: vendorId, is_active: true }])
      .mockResolvedValueOnce([
        {
          id: rrId,
          request_no: 'RR-1',
          status: RateRequestStatus.DRAFT,
          due_by: null,
        },
      ]);

    await expect(
      service.recordResponse(
        rrId,
        recipientId,
        {
          currencyId: otherCurrencyId,
          lines: [
            {
              rateRequestItemId: itemId,
              chargeCodeId,
              amount: 100,
              currencyId: otherCurrencyId,
            },
          ],
        },
        actorId,
      ),
    ).rejects.toThrow(ConflictException);

    // Non-base currency without explicit rate or ExchangeRate row -> 422
    txMock.$queryRaw
      .mockResolvedValueOnce([
        {
          id: otherCurrencyId,
          code: 'USD',
          decimal_places: 2,
          is_base: false,
          is_active: true,
        },
      ])
      .mockResolvedValueOnce([{ id: chargeCodeId, is_active: true }])
      .mockResolvedValueOnce([{ id: vendorId, is_active: true }])
      .mockResolvedValueOnce([
        {
          id: rrId,
          request_no: 'RR-1',
          status: RateRequestStatus.SENT,
          due_by: null,
        },
      ])
      .mockResolvedValueOnce([
        {
          id: recipientId,
          rate_request_id: rrId,
          vendor_id: vendorId,
          agent_id: null,
          recipient_email: 'v@example.com',
        },
      ])
      .mockResolvedValueOnce([
        {
          id: itemId,
          rate_request_id: rrId,
          line_no: 1,
          charge_code_id: chargeCodeId,
        },
      ]);

    await expect(
      service.recordResponse(
        rrId,
        recipientId,
        {
          currencyId: otherCurrencyId,
          lines: [
            {
              rateRequestItemId: itemId,
              chargeCodeId,
              amount: 100,
              currencyId: otherCurrencyId,
            },
          ],
        },
        actorId,
      ),
    ).rejects.toThrow(UnprocessableEntityException);
  });

  it('throws 404 on missing request for listResponses and compareRates', async () => {
    prismaMock.vendorRateRequest.findUnique.mockResolvedValue(null);
    await expect(service.listResponses(rrId)).rejects.toThrow(NotFoundException);
    await expect(service.compareRates(rrId)).rejects.toThrow(NotFoundException);
  });
});
