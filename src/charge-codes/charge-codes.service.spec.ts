import {
  ConflictException,
  NotFoundException,
  UnprocessableEntityException,
} from '@nestjs/common';
import { AccountType, ChargeCategory, Prisma } from '@prisma/client';
import { vi } from 'vitest';
import { PrismaService } from '../database/prisma.service.js';
import { ChargeCodesService } from './charge-codes.service.js';

describe('ChargeCodesService', () => {
  const actorId = '11111111-1111-4111-8111-111111111111';
  const ccId = '22222222-2222-4222-8222-222222222222';
  const revAcctId = '33333333-3333-4333-8333-333333333333';
  const costAcctId = '44444444-4444-4444-8444-444444444444';
  const taxTypeId = '55555555-5555-4555-8555-555555555555';

  let txMock: {
    $queryRaw: ReturnType<typeof vi.fn>;
    chargeCode: {
      findUnique: ReturnType<typeof vi.fn>;
      create: ReturnType<typeof vi.fn>;
      update: ReturnType<typeof vi.fn>;
    };
    vendorRateCard: { count: ReturnType<typeof vi.fn> };
    vendorRateRequestItem: { count: ReturnType<typeof vi.fn> };
    costingLine: { count: ReturnType<typeof vi.fn> };
    quotationLine: { count: ReturnType<typeof vi.fn> };
    jobBudgetLine: { count: ReturnType<typeof vi.fn> };
    jobAdditionalCost: { count: ReturnType<typeof vi.fn> };
    apBillLine: { count: ReturnType<typeof vi.fn> };
    journalEntryLine: { count: ReturnType<typeof vi.fn> };
    auditLog: { create: ReturnType<typeof vi.fn> };
  };

  let prismaMock: {
    $transaction: ReturnType<typeof vi.fn>;
    chargeCode: {
      findMany: ReturnType<typeof vi.fn>;
      count: ReturnType<typeof vi.fn>;
      findUnique: ReturnType<typeof vi.fn>;
    };
  };

  let service: ChargeCodesService;

  beforeEach(() => {
    txMock = {
      $queryRaw: vi.fn(),
      chargeCode: {
        findUnique: vi.fn(),
        create: vi.fn(),
        update: vi.fn(),
      },
      vendorRateCard: { count: vi.fn().mockResolvedValue(0) },
      vendorRateRequestItem: { count: vi.fn().mockResolvedValue(0) },
      costingLine: { count: vi.fn().mockResolvedValue(0) },
      quotationLine: { count: vi.fn().mockResolvedValue(0) },
      jobBudgetLine: { count: vi.fn().mockResolvedValue(0) },
      jobAdditionalCost: { count: vi.fn().mockResolvedValue(0) },
      apBillLine: { count: vi.fn().mockResolvedValue(0) },
      journalEntryLine: { count: vi.fn().mockResolvedValue(0) },
      auditLog: { create: vi.fn().mockResolvedValue({}) },
    };

    prismaMock = {
      $transaction: vi.fn(
        async (fn: (tx: typeof txMock) => Promise<unknown>) => fn(txMock),
      ),
      chargeCode: {
        findMany: vi.fn().mockResolvedValue([]),
        count: vi.fn().mockResolvedValue(0),
        findUnique: vi.fn(),
      },
    };

    service = new ChargeCodesService(prismaMock as unknown as PrismaService);
  });

  it('creates a charge code with all mappings null and normalized code', async () => {
    txMock.chargeCode.findUnique.mockResolvedValue(null);
    txMock.chargeCode.create.mockResolvedValue({
      id: ccId,
      code: 'OFRT',
      name: 'Ocean Freight',
      category: ChargeCategory.FREIGHT,
      defaultTaxTypeId: null,
      revenueAccountId: null,
      costAccountId: null,
      isActive: true,
    });

    const result = await service.createChargeCode(
      { code: ' ofrt ', name: ' Ocean Freight ', category: ChargeCategory.FREIGHT },
      actorId,
    );

    expect(result.code).toBe('OFRT');
    expect(txMock.$queryRaw).not.toHaveBeenCalled();
    expect(txMock.auditLog.create).toHaveBeenCalledWith(
      expect.objectContaining({
        data: expect.objectContaining({
          module: 'MASTER_DATA',
          action: 'CHARGE_CODE_CREATED',
        }),
      }),
    );
  });

  it('creates a charge code with valid COA and TaxType mappings locked in ascending order', async () => {
    txMock.$queryRaw
      .mockResolvedValueOnce([{ id: revAcctId, account_type: AccountType.REVENUE, is_active: true, is_posting: true }])
      .mockResolvedValueOnce([{ id: costAcctId, account_type: AccountType.EXPENSE, is_active: true, is_posting: true }])
      .mockResolvedValueOnce([{ id: taxTypeId, is_active: true }]);
    txMock.chargeCode.findUnique.mockResolvedValue(null);
    txMock.chargeCode.create.mockResolvedValue({
      id: ccId,
      code: 'THC',
      name: 'Terminal Handling',
      category: ChargeCategory.HANDLING,
      defaultTaxTypeId: taxTypeId,
      revenueAccountId: revAcctId,
      costAccountId: costAcctId,
      isActive: true,
    });

    const result = await service.createChargeCode(
      {
        code: 'thc',
        name: 'Terminal Handling',
        category: ChargeCategory.HANDLING,
        defaultTaxTypeId: taxTypeId,
        revenueAccountId: revAcctId,
        costAccountId: costAcctId,
      },
      actorId,
    );

    expect(result.code).toBe('THC');
    expect(txMock.$queryRaw).toHaveBeenCalledTimes(3);
  });

  it('rejects inactive COA, non-posting COA, and inactive TaxType', async () => {
    txMock.$queryRaw.mockResolvedValueOnce([
      { id: revAcctId, account_type: AccountType.REVENUE, is_active: false, is_posting: true },
    ]);
    await expect(
      service.createChargeCode(
        {
          code: 'C1',
          name: 'C1',
          category: ChargeCategory.OTHER,
          revenueAccountId: revAcctId,
        },
        actorId,
      ),
    ).rejects.toThrow(UnprocessableEntityException);

    txMock.$queryRaw.mockResolvedValueOnce([
      { id: costAcctId, account_type: AccountType.EXPENSE, is_active: true, is_posting: false },
    ]);
    await expect(
      service.createChargeCode(
        {
          code: 'C2',
          name: 'C2',
          category: ChargeCategory.OTHER,
          costAccountId: costAcctId,
        },
        actorId,
      ),
    ).rejects.toThrow(UnprocessableEntityException);

    txMock.$queryRaw.mockResolvedValueOnce([{ id: taxTypeId, is_active: false }]);
    await expect(
      service.createChargeCode(
        {
          code: 'C3',
          name: 'C3',
          category: ChargeCategory.OTHER,
          defaultTaxTypeId: taxTypeId,
        },
        actorId,
      ),
    ).rejects.toThrow(UnprocessableEntityException);
  });

  it('returns 409 Conflict for duplicate code and P2002', async () => {
    txMock.chargeCode.findUnique.mockResolvedValueOnce({ id: ccId });
    await expect(
      service.createChargeCode(
        { code: 'ofrt', name: 'Ocean', category: ChargeCategory.FREIGHT },
        actorId,
      ),
    ).rejects.toThrow(ConflictException);

    txMock.chargeCode.findUnique.mockResolvedValueOnce(null);
    txMock.chargeCode.create.mockRejectedValueOnce(
      new Prisma.PrismaClientKnownRequestError('Unique constraint', {
        code: 'P2002',
        clientVersion: '6.19.3',
      }),
    );
    await expect(
      service.createChargeCode(
        { code: 'ofrt', name: 'Ocean', category: ChargeCategory.FREIGHT },
        actorId,
      ),
    ).rejects.toThrow(ConflictException);
  });

  it('preserves omitted mappings, clears explicit null mappings, and detects mapping drift', async () => {
    prismaMock.chargeCode.findUnique.mockResolvedValue({
      id: ccId,
      defaultTaxTypeId: taxTypeId,
      revenueAccountId: revAcctId,
      costAccountId: costAcctId,
    });

    // Preserve omitted mappings
    txMock.$queryRaw
      .mockResolvedValueOnce([{ id: revAcctId, account_type: AccountType.REVENUE, is_active: true, is_posting: true }])
      .mockResolvedValueOnce([{ id: costAcctId, account_type: AccountType.EXPENSE, is_active: true, is_posting: true }])
      .mockResolvedValueOnce([{ id: taxTypeId, is_active: true }])
      .mockResolvedValueOnce([
        {
          id: ccId,
          code: 'OFRT',
          name: 'Ocean',
          category: ChargeCategory.FREIGHT,
          default_tax_type_id: taxTypeId,
          revenue_account_id: revAcctId,
          cost_account_id: costAcctId,
          is_active: true,
        },
      ]);
    txMock.chargeCode.update.mockResolvedValueOnce({
      id: ccId,
      code: 'OFRT',
      name: 'Ocean Renamed',
      category: ChargeCategory.FREIGHT,
      defaultTaxTypeId: taxTypeId,
      revenueAccountId: revAcctId,
      costAccountId: costAcctId,
      isActive: true,
    });

    const renamed = await service.updateChargeCode(
      ccId,
      { name: 'Ocean Renamed' },
      actorId,
    );
    expect(renamed.name).toBe('Ocean Renamed');

    // Explicit null clears mappings
    txMock.$queryRaw.mockResolvedValueOnce([
      {
        id: ccId,
        code: 'OFRT',
        name: 'Ocean Renamed',
        category: ChargeCategory.FREIGHT,
        default_tax_type_id: taxTypeId,
        revenue_account_id: revAcctId,
        cost_account_id: costAcctId,
        is_active: true,
      },
    ]);
    txMock.chargeCode.update.mockResolvedValueOnce({
      id: ccId,
      code: 'OFRT',
      name: 'Ocean Renamed',
      category: ChargeCategory.FREIGHT,
      defaultTaxTypeId: null,
      revenueAccountId: null,
      costAccountId: null,
      isActive: true,
    });

    const cleared = await service.updateChargeCode(
      ccId,
      {
        defaultTaxTypeId: null,
        revenueAccountId: null,
        costAccountId: null,
      },
      actorId,
    );
    expect(cleared.defaultTaxTypeId).toBeNull();
    expect(cleared.revenueAccountId).toBeNull();
    expect(cleared.costAccountId).toBeNull();

    // Mapping drift detected -> 409 ConflictException
    txMock.$queryRaw
      .mockResolvedValueOnce([{ id: revAcctId, account_type: AccountType.REVENUE, is_active: true, is_posting: true }])
      .mockResolvedValueOnce([{ id: costAcctId, account_type: AccountType.EXPENSE, is_active: true, is_posting: true }])
      .mockResolvedValueOnce([{ id: taxTypeId, is_active: true }])
      .mockResolvedValueOnce([
        {
          id: ccId,
          code: 'OFRT',
          name: 'Ocean',
          category: ChargeCategory.FREIGHT,
          default_tax_type_id: null,
          revenue_account_id: revAcctId,
          cost_account_id: costAcctId,
          is_active: true,
        },
      ]);

    await expect(
      service.updateChargeCode(ccId, { name: 'Stale' }, actorId),
    ).rejects.toThrow(ConflictException);
  });

  it('blocks deactivation for every active dependency category and succeeds when clean', async () => {
    txMock.$queryRaw.mockResolvedValue([
      {
        id: ccId,
        code: 'OFRT',
        name: 'Ocean',
        category: ChargeCategory.FREIGHT,
        default_tax_type_id: null,
        revenue_account_id: null,
        cost_account_id: null,
        is_active: true,
      },
    ]);

    const blockers = [
      txMock.vendorRateCard.count,
      txMock.vendorRateRequestItem.count,
      txMock.costingLine.count,
      txMock.quotationLine.count,
      txMock.jobBudgetLine.count,
      txMock.jobAdditionalCost.count,
      txMock.apBillLine.count,
      txMock.journalEntryLine.count,
    ];

    for (const blocker of blockers) {
      blocker.mockResolvedValueOnce(1);
      await expect(service.deactivateChargeCode(ccId, actorId)).rejects.toThrow(
        ConflictException,
      );
      blocker.mockResolvedValueOnce(0);
    }

    txMock.chargeCode.update.mockResolvedValueOnce({
      id: ccId,
      code: 'OFRT',
      isActive: false,
    });
    const deactivated = await service.deactivateChargeCode(ccId, actorId);
    expect(deactivated.isActive).toBe(false);
    expect(txMock.auditLog.create).toHaveBeenCalledWith(
      expect.objectContaining({
        data: expect.objectContaining({ action: 'CHARGE_CODE_DEACTIVATED' }),
      }),
    );
  });

  it('rolls back create, update, and deactivate when AuditLog fails', async () => {
    txMock.auditLog.create.mockRejectedValue(new Error('Audit failure'));

    txMock.chargeCode.findUnique.mockResolvedValueOnce(null);
    txMock.chargeCode.create.mockResolvedValueOnce({ id: ccId, code: 'OFRT' });
    await expect(
      service.createChargeCode(
        { code: 'OFRT', name: 'Ocean', category: ChargeCategory.FREIGHT },
        actorId,
      ),
    ).rejects.toThrow('Audit failure');

    prismaMock.chargeCode.findUnique.mockResolvedValueOnce({
      id: ccId,
      defaultTaxTypeId: null,
      revenueAccountId: null,
      costAccountId: null,
    });
    txMock.$queryRaw.mockResolvedValueOnce([
      {
        id: ccId,
        code: 'OFRT',
        name: 'Ocean',
        category: ChargeCategory.FREIGHT,
        default_tax_type_id: null,
        revenue_account_id: null,
        cost_account_id: null,
        is_active: true,
      },
    ]);
    txMock.chargeCode.update.mockResolvedValueOnce({ id: ccId, code: 'OFRT' });
    await expect(
      service.updateChargeCode(ccId, { name: 'New' }, actorId),
    ).rejects.toThrow('Audit failure');

    txMock.$queryRaw.mockResolvedValueOnce([
      {
        id: ccId,
        code: 'OFRT',
        name: 'Ocean',
        category: ChargeCategory.FREIGHT,
        default_tax_type_id: null,
        revenue_account_id: null,
        cost_account_id: null,
        is_active: true,
      },
    ]);
    txMock.chargeCode.update.mockResolvedValueOnce({ id: ccId, isActive: false });
    await expect(service.deactivateChargeCode(ccId, actorId)).rejects.toThrow(
      'Audit failure',
    );
  });

  it('throws NotFoundException when getChargeCodeById misses', async () => {
    prismaMock.chargeCode.findUnique.mockResolvedValue(null);
    await expect(service.getChargeCodeById(ccId)).rejects.toThrow(
      NotFoundException,
    );
  });

  describe('GL Account Type Validation', () => {
    it.each([AccountType.LIABILITY, AccountType.REVENUE, AccountType.ASSET, AccountType.EQUITY])(
      'rejects costAccountId with %s account type on create',
      async (badType) => {
        txMock.$queryRaw.mockResolvedValueOnce([
          { id: costAcctId, account_type: badType, is_active: true, is_posting: true },
        ]);

        await expect(
          service.createChargeCode(
            {
              code: 'BADCOST',
              name: 'Bad Cost',
              category: ChargeCategory.FREIGHT,
              costAccountId: costAcctId,
            },
            actorId,
          ),
        ).rejects.toThrow(UnprocessableEntityException);
      },
    );

    it.each([AccountType.EXPENSE, AccountType.ASSET, AccountType.LIABILITY, AccountType.EQUITY])(
      'rejects revenueAccountId with %s account type on create',
      async (badType) => {
        txMock.$queryRaw.mockResolvedValueOnce([
          { id: revAcctId, account_type: badType, is_active: true, is_posting: true },
        ]);

        await expect(
          service.createChargeCode(
            {
              code: 'BADREV',
              name: 'Bad Rev',
              category: ChargeCategory.FREIGHT,
              revenueAccountId: revAcctId,
            },
            actorId,
          ),
        ).rejects.toThrow(UnprocessableEntityException);
      },
    );

    it('rejects nonexistent costAccountId on create', async () => {
      txMock.$queryRaw.mockResolvedValueOnce([]);

      await expect(
        service.createChargeCode(
          {
            code: 'MISSING',
            name: 'Missing Acct',
            category: ChargeCategory.FREIGHT,
            costAccountId: costAcctId,
          },
          actorId,
        ),
      ).rejects.toThrow(UnprocessableEntityException);
    });

    it('rejects invalid costAccountId account type on updateChargeCode', async () => {
      prismaMock.chargeCode.findUnique.mockResolvedValueOnce({
        id: ccId,
        defaultTaxTypeId: null,
        revenueAccountId: null,
        costAccountId: null,
      });
      txMock.$queryRaw.mockResolvedValueOnce([
        { id: costAcctId, account_type: AccountType.ASSET, is_active: true, is_posting: true },
      ]);

      await expect(
        service.updateChargeCode(ccId, { costAccountId: costAcctId }, actorId),
      ).rejects.toThrow(UnprocessableEntityException);
    });

    it('rejects invalid revenueAccountId account type on updateChargeCode', async () => {
      prismaMock.chargeCode.findUnique.mockResolvedValueOnce({
        id: ccId,
        defaultTaxTypeId: null,
        revenueAccountId: null,
        costAccountId: null,
      });
      txMock.$queryRaw.mockResolvedValueOnce([
        { id: revAcctId, account_type: AccountType.EXPENSE, is_active: true, is_posting: true },
      ]);

      await expect(
        service.updateChargeCode(ccId, { revenueAccountId: revAcctId }, actorId),
      ).rejects.toThrow(UnprocessableEntityException);
    });
  });
});
