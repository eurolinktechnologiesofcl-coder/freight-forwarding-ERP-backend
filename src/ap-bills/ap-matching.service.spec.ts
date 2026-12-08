import { ApBillMatchStatus } from '@prisma/client';
import { vi } from 'vitest';
import type { PrismaService } from '../database/prisma.service.js';
import { ApMatchingService } from './ap-matching.service.js';

describe('ApMatchingService', () => {
  const billId = '11111111-1111-4111-8111-111111111111';
  const actorId = '22222222-2222-4222-8222-222222222222';

  let service: ApMatchingService;
  let txMock: {
    systemSetting: { upsert: ReturnType<typeof vi.fn> };
    apBill: { update: ReturnType<typeof vi.fn> };
    auditLog: { create: ReturnType<typeof vi.fn> };
  };
  let prismaMock: {
    systemSetting: { findUnique: ReturnType<typeof vi.fn> };
    apBill: {
      findUnique: ReturnType<typeof vi.fn>;
    };
    $transaction: ReturnType<typeof vi.fn>;
  };

  beforeEach(() => {
    txMock = {
      systemSetting: { upsert: vi.fn().mockResolvedValue({}) },
      apBill: {
        update: vi.fn().mockImplementation(async ({ data }) => ({
          id: billId,
          billNumber: 'BILL-001',
          matchStatus: data.matchStatus,
          matchNotes: data.matchNotes,
        })),
      },
      auditLog: { create: vi.fn().mockResolvedValue({}) },
    };

    prismaMock = {
      systemSetting: { findUnique: vi.fn().mockResolvedValue(null) },
      apBill: { findUnique: vi.fn() },
      $transaction: vi.fn(async (cb: (tx: typeof txMock) => unknown) => cb(txMock)),
    };

    service = new ApMatchingService(prismaMock as unknown as PrismaService);
  });

  it('returns default tolerance when not configured and updates tolerance', async () => {
    const def = await service.getToleranceConfig();
    expect(def).toEqual({ percentTolerance: 2, amountTolerance: 10 });

    const updated = await service.updateToleranceConfig(
      { percentTolerance: 5, amountTolerance: 25 },
      actorId,
    );
    expect(updated).toEqual({ percentTolerance: 5, amountTolerance: 25 });
    expect(txMock.systemSetting.upsert).toHaveBeenCalled();
  });

  it('marks bill MATCHED when booking, ops confirmation, and variance are within tolerance', async () => {
    prismaMock.apBill.findUnique.mockResolvedValueOnce({
      id: billId,
      totalAmount: 1015,
      job: {
        carrierBookings: [{ committedCost: 1000 }],
        transports: [{ id: 'tr-1' }],
        additionalCosts: [],
        budgetLines: [],
        milestones: [],
        proofOfDeliveries: [],
      },
      lines: [],
    });

    const res = await service.runThreeWayMatch(billId, actorId);
    expect(res.matchStatus).toBe(ApBillMatchStatus.MATCHED);
    expect(res.legs).toEqual({
      bookingConfirmed: true,
      operationsConfirmed: true,
      invoiceWithinTolerance: true,
    });
  });

  it('marks bill MISMATCHED when variance exceeds tolerance and allows OVERRIDDEN', async () => {
    prismaMock.apBill.findUnique.mockResolvedValueOnce({
      id: billId,
      totalAmount: 1500,
      job: {
        carrierBookings: [{ committedCost: 1000 }],
        transports: [{ id: 'tr-1' }],
        additionalCosts: [],
        budgetLines: [],
        milestones: [],
        proofOfDeliveries: [],
      },
      lines: [],
    });

    const res = await service.runThreeWayMatch(billId, actorId);
    expect(res.matchStatus).toBe(ApBillMatchStatus.MISMATCHED);
    expect(res.legs.invoiceWithinTolerance).toBe(false);

    prismaMock.apBill.findUnique.mockResolvedValueOnce({ id: billId });
    const overridden = await service.overrideMatch(
      billId,
      { reason: 'Approved fuel surcharge' },
      actorId,
    );
    expect(overridden.matchStatus).toBe(ApBillMatchStatus.OVERRIDDEN);
    expect(overridden.matchNotes).toBe('Override: Approved fuel surcharge');
  });
});
