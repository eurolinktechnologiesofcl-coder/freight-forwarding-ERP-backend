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
    apBillLine: {
      findMany: ReturnType<typeof vi.fn>;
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
      apBillLine: { findMany: vi.fn().mockResolvedValue([]) },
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

  it('matches linked planned JobBudgetLine costs without double-counting duplicate references or OPS-03 additional costs', async () => {
    prismaMock.apBill.findUnique.mockResolvedValueOnce({
      id: billId,
      totalAmount: 1050, // e.g. 1000 + 50 tax
      job: {
        carrierBookings: [],
        transports: [{ id: 'tr-1' }],
        additionalCosts: [{ amount: 100 }],
        budgetLines: [
          { id: 'bl-1', budgetCost: 600 },
          { id: 'bl-2', budgetCost: 400 },
        ],
        milestones: [],
        proofOfDeliveries: [],
      },
      lines: [
        { jobBudgetLineId: 'bl-1', lineAmount: 300 },
        { jobBudgetLineId: 'bl-1', lineAmount: 300 }, // same budget line referenced twice -> bl-1 budgetCost counted once
        { jobBudgetLineId: 'bl-2', lineAmount: 400 },
      ],
    });

    const res = await service.runThreeWayMatch(billId, actorId);
    expect(res.expectedCost).toBe(1000);
    expect(res.billAmount).toBe(1000);
    expect(res.varianceAmount).toBe(0);
    expect(res.matchStatus).toBe(ApBillMatchStatus.MATCHED);
  });

  it('matches partial invoices (Bill A 600 and Bill B 400 against 1,000) and detects actual overrun', async () => {
    // 1. Bill A (600) with no other bills yet -> remainingPlanned = 1000, billed = 600 -> MATCHED
    prismaMock.apBill.findUnique.mockResolvedValueOnce({
      id: 'bill-a',
      totalAmount: 600,
      job: {
        carrierBookings: [],
        transports: [{ id: 'tr-1' }],
        additionalCosts: [],
        budgetLines: [{ id: 'bl-1', budgetCost: 1000 }],
        milestones: [],
        proofOfDeliveries: [],
      },
      lines: [{ jobBudgetLineId: 'bl-1', lineAmount: 600 }],
    });
    prismaMock.apBillLine.findMany.mockResolvedValueOnce([]);

    const resA = await service.runThreeWayMatch('bill-a', actorId);
    expect(resA.expectedCost).toBe(1000);
    expect(resA.billAmount).toBe(600);
    expect(resA.varianceAmount).toBe(0);
    expect(resA.matchStatus).toBe(ApBillMatchStatus.MATCHED);

    // 2. Bill B (400) while Bill A (600) is POSTED -> remainingPlanned = 400, billed = 400 -> MATCHED
    prismaMock.apBill.findUnique.mockResolvedValueOnce({
      id: 'bill-b',
      totalAmount: 400,
      job: {
        carrierBookings: [],
        transports: [{ id: 'tr-1' }],
        additionalCosts: [],
        budgetLines: [{ id: 'bl-1', budgetCost: 1000 }],
        milestones: [],
        proofOfDeliveries: [],
      },
      lines: [{ jobBudgetLineId: 'bl-1', lineAmount: 400 }],
    });
    prismaMock.apBillLine.findMany.mockResolvedValueOnce([
      { jobBudgetLineId: 'bl-1', lineAmount: 600, bill: { status: 'POSTED' } },
    ]);

    const resB = await service.runThreeWayMatch('bill-b', actorId);
    expect(resB.expectedCost).toBe(400);
    expect(resB.billAmount).toBe(400);
    expect(resB.varianceAmount).toBe(0);
    expect(resB.matchStatus).toBe(ApBillMatchStatus.MATCHED);

    // 3. Overrun: Bill C (500) while Bill A (600) is POSTED -> remaining = 400, overrun = 100 -> MISMATCHED
    prismaMock.apBill.findUnique.mockResolvedValueOnce({
      id: 'bill-c',
      totalAmount: 500,
      job: {
        carrierBookings: [],
        transports: [{ id: 'tr-1' }],
        additionalCosts: [],
        budgetLines: [{ id: 'bl-1', budgetCost: 1000 }],
        milestones: [],
        proofOfDeliveries: [],
      },
      lines: [{ jobBudgetLineId: 'bl-1', lineAmount: 500 }],
    });
    prismaMock.apBillLine.findMany.mockResolvedValueOnce([
      { jobBudgetLineId: 'bl-1', lineAmount: 600, bill: { status: 'POSTED' } },
    ]);

    const resC = await service.runThreeWayMatch('bill-c', actorId);
    expect(resC.expectedCost).toBe(400);
    expect(resC.billAmount).toBe(500);
    expect(resC.varianceAmount).toBe(100);
    expect(resC.matchStatus).toBe(ApBillMatchStatus.MISMATCHED);
  });
});
