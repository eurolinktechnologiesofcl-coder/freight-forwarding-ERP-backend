import {
  BadRequestException,
  ConflictException,
  NotFoundException,
  UnprocessableEntityException,
} from '@nestjs/common';
import {
  CostingVersionStatus,
  EnquiryStatus,
  Prisma,
} from '@prisma/client';
import { vi } from 'vitest';
import type { PrismaService } from '../database/prisma.service.js';
import { CostingsService } from './costings.service.js';

describe('CostingsService Unit', () => {
  const actorId = '11111111-1111-4111-8111-111111111111';
  const costingId = '22222222-2222-4222-8222-222222222222';
  const versionId = '33333333-3333-4333-8333-333333333333';
  const enquiryId = '44444444-4444-4444-8444-444444444444';
  const currencyId = '55555555-5555-4555-8555-555555555555';
  const chargeCodeId = '66666666-6666-4666-8666-666666666666';

  let txMock: {
    $queryRaw: ReturnType<typeof vi.fn>;
    accountingConfig: { findFirst: ReturnType<typeof vi.fn> };
    currency: { findFirst: ReturnType<typeof vi.fn> };
    exchangeRate: { findFirst: ReturnType<typeof vi.fn> };
    costing: {
      findUnique: ReturnType<typeof vi.fn>;
      findUniqueOrThrow: ReturnType<typeof vi.fn>;
      create: ReturnType<typeof vi.fn>;
      update: ReturnType<typeof vi.fn>;
    };
    costingVersion: {
      findFirst: ReturnType<typeof vi.fn>;
      create: ReturnType<typeof vi.fn>;
      update: ReturnType<typeof vi.fn>;
    };
    costingLine: {
      deleteMany: ReturnType<typeof vi.fn>;
      createMany: ReturnType<typeof vi.fn>;
      findMany: ReturnType<typeof vi.fn>;
    };
    vendorRateResponseLine: { findUnique: ReturnType<typeof vi.fn> };
    auditLog: { create: ReturnType<typeof vi.fn> };
  };
  let prismaMock: {
    $transaction: ReturnType<typeof vi.fn>;
    costing: {
      findMany: ReturnType<typeof vi.fn>;
      count: ReturnType<typeof vi.fn>;
      findUnique: ReturnType<typeof vi.fn>;
    };
    costingVersion: { findFirst: ReturnType<typeof vi.fn> };
  };
  let service: CostingsService;

  beforeEach(() => {
    txMock = {
      $queryRaw: vi.fn(),
      accountingConfig: {
        findFirst: vi.fn().mockResolvedValue({ baseCurrencyId: currencyId }),
      },
      currency: { findFirst: vi.fn().mockResolvedValue(null) },
      exchangeRate: { findFirst: vi.fn().mockResolvedValue(null) },
      costing: {
        findUnique: vi.fn().mockResolvedValue(null),
        findUniqueOrThrow: vi.fn().mockResolvedValue({
          id: costingId,
          costingNo: 'CST-001',
          currentVersionId: versionId,
        }),
        create: vi.fn().mockResolvedValue({
          id: costingId,
          costingNo: 'CST-001',
          enquiryId,
        }),
        update: vi.fn().mockResolvedValue({ id: costingId }),
      },
      costingVersion: {
        findFirst: vi.fn().mockResolvedValue(null),
        create: vi.fn().mockResolvedValue({
          id: versionId,
          versionNo: 1,
        }),
        update: vi.fn().mockResolvedValue({ id: versionId }),
      },
      costingLine: {
        deleteMany: vi.fn().mockResolvedValue({ count: 0 }),
        createMany: vi.fn().mockResolvedValue({ count: 1 }),
        findMany: vi.fn().mockResolvedValue([]),
      },
      vendorRateResponseLine: { findUnique: vi.fn().mockResolvedValue(null) },
      auditLog: { create: vi.fn().mockResolvedValue({ id: 'audit-1' }) },
    };

    prismaMock = {
      $transaction: vi.fn((cb: (tx: unknown) => unknown) => cb(txMock)),
      costing: {
        findMany: vi.fn().mockResolvedValue([]),
        count: vi.fn().mockResolvedValue(0),
        findUnique: vi.fn().mockResolvedValue(null),
      },
      costingVersion: { findFirst: vi.fn().mockResolvedValue(null) },
    };

    service = new CostingsService(prismaMock as unknown as PrismaService);
  });

  it('rejects duplicate lineNo and invalid dates', async () => {
    await expect(
      service.createCosting(
        {
          costingNo: 'CST-1',
          enquiryId,
          currencyId,
          validUntil: '2026-12-31',
          lines: [
            {
              lineNo: 1,
              chargeCodeId,
              buyingRate: 100,
              sellingRate: 120,
              currencyId,
            },
            {
              lineNo: 1,
              chargeCodeId,
              buyingRate: 50,
              sellingRate: 60,
              currencyId,
            },
          ],
        },
        actorId,
      ),
    ).rejects.toThrow(BadRequestException);

    await expect(
      service.createCosting(
        {
          costingNo: 'CST-1',
          enquiryId,
          currencyId,
          validUntil: '2026-02-31',
        },
        actorId,
      ),
    ).rejects.toThrow(BadRequestException);
  });

  it('creates costing + DRAFT v1, sets currentVersionId, and writes AuditLog', async () => {
    txMock.$queryRaw
      .mockResolvedValueOnce([
        { id: enquiryId, status: EnquiryStatus.OPEN, enquiry_no: 'ENQ-1' },
      ])
      .mockResolvedValueOnce([
        {
          id: currencyId,
          code: 'KWD',
          decimal_places: 3,
          is_base: true,
          is_active: true,
        },
      ])
      .mockResolvedValueOnce([{ id: chargeCodeId, is_active: true }]);

    const res = await service.createCosting(
      {
        costingNo: ' cst-001 ',
        enquiryId,
        currencyId,
        marginPercent: 20,
        validUntil: '2026-12-31',
        lines: [
          {
            lineNo: 1,
            chargeCodeId,
            buyingRate: 100,
            sellingRate: 125,
            currencyId,
          },
        ],
      },
      actorId,
    );

    expect(res.costingNo).toBe('CST-001');
    expect(txMock.costingVersion.create).toHaveBeenCalledWith(
      expect.objectContaining({
        data: expect.objectContaining({
          versionNo: 1,
          status: CostingVersionStatus.DRAFT,
          isLocked: false,
          totalBuying: new Prisma.Decimal(100),
          marginAmount: new Prisma.Decimal(25),
          totalSelling: new Prisma.Decimal(125),
        }),
      }),
    );
    expect(txMock.auditLog.create).toHaveBeenCalledWith(
      expect.objectContaining({
        data: expect.objectContaining({
          module: 'COSTINGS',
          action: 'COSTING_CREATED',
        }),
      }),
    );
  });

  it('rejects editing locked or non-DRAFT CostingVersion and missing Costing on detail', async () => {
    prismaMock.costingVersion.findFirst.mockResolvedValueOnce({
      id: versionId,
      currencyId,
      costing: { enquiryId },
    });

    txMock.$queryRaw
      .mockResolvedValueOnce([
        { id: enquiryId, status: EnquiryStatus.OPEN, enquiry_no: 'ENQ-1' },
      ])
      .mockResolvedValueOnce([
        {
          id: currencyId,
          code: 'KWD',
          decimal_places: 3,
          is_base: true,
          is_active: true,
        },
      ])
      .mockResolvedValueOnce([
        {
          id: costingId,
          costing_no: 'CST-1',
          enquiry_id: enquiryId,
          current_version_id: versionId,
        },
      ])
      .mockResolvedValueOnce([
        {
          id: versionId,
          costing_id: costingId,
          version_no: 1,
          currency_id: currencyId,
          exchange_rate_snapshot: 1,
          margin_percent: 0,
          valid_until: new Date('2026-12-31'),
          status: CostingVersionStatus.DRAFT,
          is_locked: true,
        },
      ]);

    await expect(
      service.updateDraftVersion(
        costingId,
        versionId,
        { validUntil: '2027-01-01' },
        actorId,
      ),
    ).rejects.toThrow(ConflictException);

    prismaMock.costing.findUnique.mockResolvedValueOnce(null);
    await expect(service.getCostingById(costingId)).rejects.toThrow(
      NotFoundException,
    );
  });

  it('rejects line exceeding currency decimalPlaces', async () => {
    txMock.$queryRaw
      .mockResolvedValueOnce([
        { id: enquiryId, status: EnquiryStatus.OPEN, enquiry_no: 'ENQ-1' },
      ])
      .mockResolvedValueOnce([
        {
          id: currencyId,
          code: 'KWD',
          decimal_places: 2,
          is_base: true,
          is_active: true,
        },
      ])
      .mockResolvedValueOnce([{ id: chargeCodeId, is_active: true }]);

    await expect(
      service.createCosting(
        {
          costingNo: 'CST-DEC',
          enquiryId,
          currencyId,
          validUntil: '2026-12-31',
          lines: [
            {
              lineNo: 1,
              chargeCodeId,
              buyingRate: 10.123,
              sellingRate: 12,
              currencyId,
            },
          ],
        },
        actorId,
      ),
    ).rejects.toThrow(UnprocessableEntityException);
  });

  it('rejects inconsistent line margin (buyingRate + margin !== sellingRate)', async () => {
    txMock.$queryRaw
      .mockResolvedValueOnce([
        { id: enquiryId, status: EnquiryStatus.OPEN, enquiry_no: 'ENQ-1' },
      ])
      .mockResolvedValueOnce([
        {
          id: currencyId,
          code: 'KWD',
          decimal_places: 3,
          is_base: true,
          is_active: true,
        },
      ])
      .mockResolvedValueOnce([{ id: chargeCodeId, is_active: true }]);

    await expect(
      service.createCosting(
        {
          costingNo: 'CST-MARGIN',
          enquiryId,
          currencyId,
          marginPercent: 20,
          validUntil: '2026-12-31',
          lines: [
            {
              lineNo: 1,
              chargeCodeId,
              buyingRate: 100,
              margin: 20,
              sellingRate: 125,
              currencyId,
            },
          ],
        },
        actorId,
      ),
    ).rejects.toThrow(UnprocessableEntityException);
  });

  it('rejects omitted marginPercent when marginAmount !== 0 and sign mismatches', async () => {
    txMock.$queryRaw
      .mockResolvedValueOnce([
        { id: enquiryId, status: EnquiryStatus.OPEN, enquiry_no: 'ENQ-1' },
      ])
      .mockResolvedValueOnce([
        {
          id: currencyId,
          code: 'KWD',
          decimal_places: 3,
          is_base: true,
          is_active: true,
        },
      ])
      .mockResolvedValueOnce([{ id: chargeCodeId, is_active: true }]);

    await expect(
      service.createCosting(
        {
          costingNo: 'CST-MP-OMIT',
          enquiryId,
          currencyId,
          validUntil: '2026-12-31',
          lines: [
            {
              lineNo: 1,
              chargeCodeId,
              buyingRate: 100,
              sellingRate: 125,
              currencyId,
            },
          ],
        },
        actorId,
      ),
    ).rejects.toThrow(UnprocessableEntityException);

    txMock.$queryRaw
      .mockResolvedValueOnce([
        { id: enquiryId, status: EnquiryStatus.OPEN, enquiry_no: 'ENQ-1' },
      ])
      .mockResolvedValueOnce([
        {
          id: currencyId,
          code: 'KWD',
          decimal_places: 3,
          is_base: true,
          is_active: true,
        },
      ])
      .mockResolvedValueOnce([{ id: chargeCodeId, is_active: true }]);

    await expect(
      service.createCosting(
        {
          costingNo: 'CST-MP-SIGN',
          enquiryId,
          currencyId,
          marginPercent: -5,
          validUntil: '2026-12-31',
          lines: [
            {
              lineNo: 1,
              chargeCodeId,
              buyingRate: 100,
              sellingRate: 125,
              currencyId,
            },
          ],
        },
        actorId,
      ),
    ).rejects.toThrow(UnprocessableEntityException);
  });
});
