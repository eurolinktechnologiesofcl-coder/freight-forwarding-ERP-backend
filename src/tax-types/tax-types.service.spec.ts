import {
  ConflictException,
  NotFoundException,
  UnprocessableEntityException,
} from '@nestjs/common';
import { AccountType, Prisma, TaxScope } from '@prisma/client';
import { vi } from 'vitest';
import { TaxTypesService } from './tax-types.service.js';

describe('TaxTypesService (unit)', () => {
  const actorId = '11111111-1111-4111-8111-111111111111';
  const taxTypeId = '22222222-2222-4222-8222-222222222222';
  const accountId = '33333333-3333-4333-8333-333333333333';

  let txMock: any;
  let prismaMock: any;
  let service: TaxTypesService;

  const sampleTaxType = {
    id: taxTypeId,
    code: 'VAT5',
    name: 'Value Added Tax 5%',
    percentage: new Prisma.Decimal('5.000'),
    scope: TaxScope.PER_CHARGE_CODE,
    ledgerAccountId: accountId,
    isActive: true,
    createdAt: new Date('2026-01-01T00:00:00.000Z'),
    updatedAt: new Date('2026-01-01T00:00:00.000Z'),
    ledgerAccount: {
      id: accountId,
      accountCode: '1310',
      name: 'Input VAT',
      accountType: 'ASSET',
      isPosting: true,
      isActive: true,
    },
  };

  beforeEach(() => {
    txMock = {
      $queryRaw: vi.fn(),
      taxType: {
        create: vi.fn().mockResolvedValue(sampleTaxType),
        update: vi.fn().mockResolvedValue(sampleTaxType),
      },
      chargeCode: { count: vi.fn().mockResolvedValue(0) },
      quotationLine: { count: vi.fn().mockResolvedValue(0) },
      apBillLine: { count: vi.fn().mockResolvedValue(0) },
      journalEntryLine: { count: vi.fn().mockResolvedValue(0) },
      auditLog: { create: vi.fn().mockResolvedValue({ id: 'audit-1' }) },
    };

    prismaMock = {
      $transaction: vi.fn(async (cb: (tx: any) => Promise<any>) => cb(txMock)),
      taxType: {
        findMany: vi.fn().mockResolvedValue([sampleTaxType]),
        count: vi.fn().mockResolvedValue(1),
        findUnique: vi.fn().mockResolvedValue(sampleTaxType),
      },
    };

    service = new TaxTypesService(prismaMock);
  });

  describe('createTaxType', () => {
    it('creates a PER_CHARGE_CODE tax type with valid active posting account and writes AuditLog', async () => {
      txMock.$queryRaw.mockResolvedValueOnce([
        {
          id: accountId,
          account_type: AccountType.ASSET,
          is_active: true,
          is_posting: true,
        },
      ]);

      const res = await service.createTaxType(
        {
          code: 'VAT5',
          name: 'Value Added Tax 5%',
          percentage: '5',
          ledgerAccountId: accountId,
        },
        actorId,
      );

      expect(res).toEqual(sampleTaxType);
      expect(txMock.taxType.create).toHaveBeenCalledWith({
        data: expect.objectContaining({
          code: 'VAT5',
          name: 'Value Added Tax 5%',
          scope: TaxScope.PER_CHARGE_CODE,
          ledgerAccountId: accountId,
          isActive: true,
        }),
        select: expect.any(Object),
      });
      expect(txMock.auditLog.create).toHaveBeenCalledWith({
        data: expect.objectContaining({
          userId: actorId,
          module: 'MASTER_DATA',
          action: 'TAX_TYPE_CREATED',
        }),
      });
    });

    it('rejects PER_DOCUMENT scope with 422', async () => {
      await expect(
        service.createTaxType(
          {
            code: 'DOC5',
            name: 'Doc Tax',
            percentage: '5',
            scope: TaxScope.PER_DOCUMENT,
          },
          actorId,
        ),
      ).rejects.toBeInstanceOf(UnprocessableEntityException);
    });

    it('rejects percentage < 0, > 100, or > 3 decimal places with 422', async () => {
      for (const bad of ['-0.01', '100.001', '5.1234']) {
        await expect(
          service.createTaxType(
            { code: 'BAD', name: 'Bad', percentage: bad },
            actorId,
          ),
        ).rejects.toBeInstanceOf(UnprocessableEntityException);
      }
    });

    it('rejects missing, inactive, or non-posting ledgerAccountId with 422', async () => {
      txMock.$queryRaw.mockResolvedValueOnce([]);
      await expect(
        service.createTaxType(
          {
            code: 'VAT5',
            name: 'VAT',
            percentage: '5',
            ledgerAccountId: accountId,
          },
          actorId,
        ),
      ).rejects.toBeInstanceOf(UnprocessableEntityException);

      txMock.$queryRaw.mockResolvedValueOnce([
        {
          id: accountId,
          account_type: AccountType.ASSET,
          is_active: false,
          is_posting: true,
        },
      ]);
      await expect(
        service.createTaxType(
          {
            code: 'VAT5',
            name: 'VAT',
            percentage: '5',
            ledgerAccountId: accountId,
          },
          actorId,
        ),
      ).rejects.toBeInstanceOf(UnprocessableEntityException);

      txMock.$queryRaw.mockResolvedValueOnce([
        {
          id: accountId,
          account_type: AccountType.ASSET,
          is_active: true,
          is_posting: false,
        },
      ]);
      await expect(
        service.createTaxType(
          {
            code: 'VAT5',
            name: 'VAT',
            percentage: '5',
            ledgerAccountId: accountId,
          },
          actorId,
        ),
      ).rejects.toBeInstanceOf(UnprocessableEntityException);
    });

    it('accepts ASSET, LIABILITY, and EXPENSE ledger accounts and rejects REVENUE and EQUITY', async () => {
      for (const accountType of [
        AccountType.ASSET,
        AccountType.LIABILITY,
        AccountType.EXPENSE,
      ]) {
        txMock.$queryRaw.mockResolvedValueOnce([
          {
            id: accountId,
            account_type: accountType,
            is_active: true,
            is_posting: true,
          },
        ]);
        await expect(
          service.createTaxType(
            {
              code: 'VAT5',
              name: 'VAT',
              percentage: '5',
              ledgerAccountId: accountId,
            },
            actorId,
          ),
        ).resolves.toEqual(sampleTaxType);
      }

      for (const badType of [AccountType.REVENUE, AccountType.EQUITY]) {
        txMock.$queryRaw.mockResolvedValueOnce([
          {
            id: accountId,
            account_type: badType,
            is_active: true,
            is_posting: true,
          },
        ]);
        await expect(
          service.createTaxType(
            {
              code: 'VAT5',
              name: 'VAT',
              percentage: '5',
              ledgerAccountId: accountId,
            },
            actorId,
          ),
        ).rejects.toBeInstanceOf(UnprocessableEntityException);
      }
    });

    it('preserves optional omitted or null ledgerAccountId without querying chart_of_accounts', async () => {
      txMock.taxType.create.mockResolvedValueOnce({
        ...sampleTaxType,
        ledgerAccountId: null,
        ledgerAccount: null,
      });

      const res = await service.createTaxType(
        { code: 'ZERO', name: 'Zero Tax', percentage: '0' },
        actorId,
      );

      expect(res.ledgerAccountId).toBeNull();
      expect(txMock.$queryRaw).not.toHaveBeenCalled();
    });

    it('maps P2002 duplicate code to 409 ConflictException', async () => {
      txMock.taxType.create.mockRejectedValueOnce(
        new Prisma.PrismaClientKnownRequestError('Unique', {
          code: 'P2002',
          clientVersion: 'test',
        }),
      );
      await expect(
        service.createTaxType(
          { code: 'VAT5', name: 'VAT 5%', percentage: '5' },
          actorId,
        ),
      ).rejects.toBeInstanceOf(ConflictException);
    });
  });

  describe('listTaxTypes & getTaxTypeById', () => {
    it('lists tax types with pagination and filters', async () => {
      const res = await service.listTaxTypes({
        page: 1,
        limit: 20,
        isActive: true,
        scope: TaxScope.PER_CHARGE_CODE,
        search: 'VAT',
      });
      expect(res.data).toEqual([sampleTaxType]);
      expect(res.meta.total).toBe(1);
    });

    it('throws NotFoundException when tax type is not found', async () => {
      prismaMock.taxType.findUnique.mockResolvedValueOnce(null);
      await expect(service.getTaxTypeById(taxTypeId)).rejects.toBeInstanceOf(
        NotFoundException,
      );
    });
  });

  describe('updateTaxType', () => {
    it('locks ledger account FOR SHARE before tax_types FOR UPDATE and updates percentage', async () => {
      txMock.$queryRaw
        .mockResolvedValueOnce([
          {
            id: accountId,
            account_type: AccountType.LIABILITY,
            is_active: true,
            is_posting: true,
          },
        ])
        .mockResolvedValueOnce([
          {
            id: taxTypeId,
            code: 'VAT5',
            name: 'Value Added Tax 5%',
            percentage: new Prisma.Decimal('5.000'),
            scope: TaxScope.PER_CHARGE_CODE,
            ledger_account_id: null,
            is_active: true,
          },
        ]);

      const updated = {
        ...sampleTaxType,
        percentage: new Prisma.Decimal('10.000'),
      };
      txMock.taxType.update.mockResolvedValueOnce(updated);

      const res = await service.updateTaxType(
        taxTypeId,
        { percentage: '10.000', ledgerAccountId: accountId },
        actorId,
      );

      expect(res.percentage).toEqual(new Prisma.Decimal('10.000'));
      expect(txMock.auditLog.create).toHaveBeenCalledWith({
        data: expect.objectContaining({ action: 'TAX_TYPE_UPDATED' }),
      });
    });

    it('throws ConflictException when updating an inactive tax type', async () => {
      txMock.$queryRaw.mockResolvedValueOnce([
        {
          id: taxTypeId,
          code: 'VAT5',
          name: 'VAT',
          percentage: new Prisma.Decimal('5.000'),
          scope: TaxScope.PER_CHARGE_CODE,
          ledger_account_id: null,
          is_active: false,
        },
      ]);

      await expect(
        service.updateTaxType(taxTypeId, { percentage: '7.5' }, actorId),
      ).rejects.toBeInstanceOf(ConflictException);
    });
  });

  describe('deactivateTaxType', () => {
    const activeLockedRow = {
      id: taxTypeId,
      code: 'VAT5',
      name: 'VAT 5%',
      percentage: new Prisma.Decimal('5.000'),
      scope: TaxScope.PER_CHARGE_CODE,
      ledger_account_id: accountId,
      is_active: true,
    };

    it('deactivates an unused active tax type and writes AuditLog', async () => {
      txMock.$queryRaw.mockResolvedValueOnce([activeLockedRow]);
      txMock.taxType.update.mockResolvedValueOnce({
        ...sampleTaxType,
        isActive: false,
      });

      const res = await service.deactivateTaxType(taxTypeId, actorId);
      expect(res.isActive).toBe(false);
      expect(txMock.auditLog.create).toHaveBeenCalledWith({
        data: expect.objectContaining({
          userId: actorId,
          module: 'MASTER_DATA',
          action: 'TAX_TYPE_DEACTIVATED',
        }),
      });
    });

    it('blocks deactivation when ChargeCode, QuotationLine, ApBillLine, or JournalEntryLine blocker exists', async () => {
      for (const delegate of [
        'chargeCode',
        'quotationLine',
        'apBillLine',
        'journalEntryLine',
      ] as const) {
        txMock.$queryRaw.mockResolvedValueOnce([activeLockedRow]);
        txMock[delegate].count.mockResolvedValueOnce(1);

        await expect(
          service.deactivateTaxType(taxTypeId, actorId),
        ).rejects.toBeInstanceOf(ConflictException);
        expect(txMock.taxType.update).not.toHaveBeenCalled();
      }
    });

    it('throws 409 when already inactive and 404 when missing', async () => {
      txMock.$queryRaw.mockResolvedValueOnce([]);
      await expect(
        service.deactivateTaxType(taxTypeId, actorId),
      ).rejects.toBeInstanceOf(NotFoundException);

      txMock.$queryRaw.mockResolvedValueOnce([
        { ...activeLockedRow, is_active: false },
      ]);
      await expect(
        service.deactivateTaxType(taxTypeId, actorId),
      ).rejects.toBeInstanceOf(ConflictException);
    });
  });
});
