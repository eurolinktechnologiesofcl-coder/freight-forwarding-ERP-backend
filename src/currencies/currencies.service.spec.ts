import { ConflictException, NotFoundException } from '@nestjs/common';
import { Prisma } from '@prisma/client';
import { vi } from 'vitest';
import { CurrenciesService } from './currencies.service.js';

describe('CurrenciesService (unit)', () => {
  const actorId = '11111111-1111-4111-8111-111111111111';
  const currencyId = '22222222-2222-4222-8222-222222222222';
  const configId = '33333333-3333-4333-8333-333333333333';

  let txMock: any;
  let prismaMock: any;
  let service: CurrenciesService;

  const baseCurrencyRecord = {
    id: currencyId,
    code: 'USD',
    name: 'US Dollar',
    symbol: '$',
    decimalPlaces: 2,
    isBase: false,
    isActive: true,
    createdAt: new Date('2026-01-01T00:00:00.000Z'),
    updatedAt: new Date('2026-01-01T00:00:00.000Z'),
  };

  beforeEach(() => {
    const rawTxMock: Record<string, any> = {
      $queryRaw: vi.fn(),
      currency: {
        create: vi.fn().mockResolvedValue(baseCurrencyRecord),
        update: vi.fn().mockResolvedValue(baseCurrencyRecord),
      },
      auditLog: {
        create: vi.fn().mockResolvedValue({ id: 'audit-1' }),
      },
      exchangeRate: { count: vi.fn().mockResolvedValue(0) },
      journalEntry: { count: vi.fn().mockResolvedValue(0) },
    };
    txMock = new Proxy(rawTxMock, {
      get(target, prop: string) {
        if (!(prop in target)) {
          target[prop] = { count: vi.fn().mockResolvedValue(0) };
        }
        return target[prop];
      },
    });

    prismaMock = {
      $transaction: vi.fn(async (cb: (tx: any) => Promise<any>) => cb(txMock)),
      currency: {
        findMany: vi.fn().mockResolvedValue([baseCurrencyRecord]),
        count: vi.fn().mockResolvedValue(1),
        findUnique: vi.fn().mockResolvedValue(baseCurrencyRecord),
      },
    };

    service = new CurrenciesService(prismaMock);
  });

  describe('createCurrency', () => {
    it('creates a currency with defaults and writes CURRENCY_CREATED audit log', async () => {
      const result = await service.createCurrency(
        { code: 'USD', name: 'US Dollar' },
        actorId,
      );

      expect(result).toEqual(baseCurrencyRecord);
      expect(txMock.currency.create).toHaveBeenCalledWith({
        data: {
          code: 'USD',
          name: 'US Dollar',
          symbol: null,
          decimalPlaces: 2,
          isBase: false,
          isActive: true,
        },
        select: expect.any(Object),
      });
      expect(txMock.auditLog.create).toHaveBeenCalledWith({
        data: expect.objectContaining({
          userId: actorId,
          module: 'MASTER_DATA',
          action: 'CURRENCY_CREATED',
        }),
      });
    });

    it('rejects creating a base currency with 409 when an active AccountingConfig exists', async () => {
      txMock.$queryRaw.mockResolvedValueOnce([{ id: configId }]);

      await expect(
        service.createCurrency(
          { code: 'EUR', name: 'Euro', isBase: true },
          actorId,
        ),
      ).rejects.toBeInstanceOf(ConflictException);
      expect(txMock.currency.create).not.toHaveBeenCalled();
    });

    it('maps Prisma P2002 unique constraint to ConflictException', async () => {
      txMock.currency.create.mockRejectedValueOnce(
        new Prisma.PrismaClientKnownRequestError('Unique constraint', {
          code: 'P2002',
          clientVersion: 'test',
        }),
      );

      await expect(
        service.createCurrency({ code: 'USD', name: 'US Dollar' }, actorId),
      ).rejects.toBeInstanceOf(ConflictException);
    });
  });

  describe('listCurrencies & getCurrencyById', () => {
    it('lists currencies with pagination and filters', async () => {
      const res = await service.listCurrencies({
        page: 2,
        limit: 10,
        isActive: true,
        isBase: false,
        search: 'USD',
      });

      expect(res.data).toEqual([baseCurrencyRecord]);
      expect(res.meta).toEqual({
        page: 2,
        limit: 10,
        total: 1,
        totalPages: 1,
      });
      expect(prismaMock.currency.findMany).toHaveBeenCalledWith(
        expect.objectContaining({
          where: {
            isActive: true,
            isBase: false,
            OR: [
              { code: { contains: 'USD', mode: 'insensitive' } },
              { name: { contains: 'USD', mode: 'insensitive' } },
            ],
          },
          skip: 10,
          take: 10,
        }),
      );
    });

    it('throws NotFoundException when currency does not exist', async () => {
      prismaMock.currency.findUnique.mockResolvedValueOnce(null);

      await expect(service.getCurrencyById(currencyId)).rejects.toBeInstanceOf(
        NotFoundException,
      );
    });
  });

  describe('updateCurrency', () => {
    it('updates name and symbol without checking decimalPlaces mutability', async () => {
      txMock.$queryRaw.mockResolvedValueOnce([
        {
          id: currencyId,
          code: 'USD',
          name: 'US Dollar',
          symbol: '$',
          decimal_places: 2,
          is_base: false,
          is_active: true,
        },
      ]);

      const updated = { ...baseCurrencyRecord, name: 'United States Dollar' };
      txMock.currency.update.mockResolvedValueOnce(updated);

      const res = await service.updateCurrency(
        currencyId,
        { name: 'United States Dollar' },
        actorId,
      );

      expect(res.name).toBe('United States Dollar');
      expect(txMock.$queryRaw).toHaveBeenCalledTimes(1);
      expect(txMock.auditLog.create).toHaveBeenCalledWith({
        data: expect.objectContaining({ action: 'CURRENCY_UPDATED' }),
      });
    });

    it('locks accounting_configs before currencies and blocks decimalPlaces change when financial snapshots exist', async () => {
      txMock.$queryRaw
        .mockResolvedValueOnce([{ id: configId }])
        .mockResolvedValueOnce([
          {
            id: currencyId,
            code: 'USD',
            name: 'US Dollar',
            symbol: '$',
            decimal_places: 2,
            is_base: false,
            is_active: true,
          },
        ]);
      txMock.journalEntry.count.mockResolvedValueOnce(1);

      await expect(
        service.updateCurrency(currencyId, { decimalPlaces: 3 }, actorId),
      ).rejects.toBeInstanceOf(ConflictException);
      expect(txMock.$queryRaw).toHaveBeenCalledTimes(2);
      expect(txMock.currency.update).not.toHaveBeenCalled();
    });

    it('blocks decimalPlaces change independently when CostingLine, VendorRateResponseLine, or CustomerCreditCheckFxLeg exists', async () => {
      for (const delegate of [
        'costingLine',
        'vendorRateResponseLine',
        'customerCreditCheckFxLeg',
      ] as const) {
        txMock.$queryRaw
          .mockResolvedValueOnce([{ id: configId }])
          .mockResolvedValueOnce([
            {
              id: currencyId,
              code: 'USD',
              name: 'US Dollar',
              symbol: '$',
              decimal_places: 2,
              is_base: false,
              is_active: true,
            },
          ]);
        txMock[delegate].count.mockResolvedValueOnce(1);

        await expect(
          service.updateCurrency(currencyId, { decimalPlaces: 4 }, actorId),
        ).rejects.toBeInstanceOf(ConflictException);
        expect(txMock.currency.update).not.toHaveBeenCalled();
      }
    });

    it('throws NotFoundException when updating a missing currency', async () => {
      txMock.$queryRaw.mockResolvedValueOnce([]);

      await expect(
        service.updateCurrency(currencyId, { name: 'New Name' }, actorId),
      ).rejects.toBeInstanceOf(NotFoundException);
    });
  });

  describe('deactivateCurrency', () => {
    it('deactivates an unused active non-base currency and writes audit log', async () => {
      txMock.$queryRaw
        .mockResolvedValueOnce([])
        .mockResolvedValueOnce([
          {
            id: currencyId,
            code: 'EUR',
            name: 'Euro',
            symbol: '€',
            decimal_places: 2,
            is_base: false,
            is_active: true,
          },
        ]);
      txMock.currency.update.mockResolvedValueOnce({
        ...baseCurrencyRecord,
        isActive: false,
      });

      const res = await service.deactivateCurrency(currencyId, actorId);

      expect(res.isActive).toBe(false);
      expect(txMock.auditLog.create).toHaveBeenCalledWith({
        data: expect.objectContaining({
          userId: actorId,
          module: 'MASTER_DATA',
          action: 'CURRENCY_DEACTIVATED',
        }),
      });
    });

    it('throws NotFoundException when currency does not exist', async () => {
      txMock.$queryRaw.mockResolvedValueOnce([]).mockResolvedValueOnce([]);

      await expect(
        service.deactivateCurrency(currencyId, actorId),
      ).rejects.toBeInstanceOf(NotFoundException);
    });

    it('throws ConflictException when currency is already inactive', async () => {
      txMock.$queryRaw
        .mockResolvedValueOnce([])
        .mockResolvedValueOnce([
          {
            id: currencyId,
            code: 'EUR',
            name: 'Euro',
            symbol: '€',
            decimal_places: 2,
            is_base: false,
            is_active: false,
          },
        ]);

      await expect(
        service.deactivateCurrency(currencyId, actorId),
      ).rejects.toBeInstanceOf(ConflictException);
    });

    it('blocks deactivation of base currency or active AccountingConfig baseCurrencyId', async () => {
      txMock.$queryRaw
        .mockResolvedValueOnce([{ id: configId, base_currency_id: currencyId }])
        .mockResolvedValueOnce([
          {
            id: currencyId,
            code: 'USD',
            name: 'US Dollar',
            symbol: '$',
            decimal_places: 2,
            is_base: true,
            is_active: true,
          },
        ]);

      await expect(
        service.deactivateCurrency(currencyId, actorId),
      ).rejects.toBeInstanceOf(ConflictException);
    });

    it('blocks deactivation when an open ExchangeRate or active Customer/Draft Journal exists', async () => {
      txMock.$queryRaw
        .mockResolvedValueOnce([])
        .mockResolvedValueOnce([
          {
            id: currencyId,
            code: 'EUR',
            name: 'Euro',
            symbol: '€',
            decimal_places: 2,
            is_base: false,
            is_active: true,
          },
        ]);
      txMock.exchangeRate.count.mockResolvedValueOnce(1);

      await expect(
        service.deactivateCurrency(currencyId, actorId),
      ).rejects.toBeInstanceOf(ConflictException);
      expect(txMock.currency.update).not.toHaveBeenCalled();
    });

    it('blocks deactivation when ApPaymentBatchItem is in DRAFT, PENDING_APPROVAL, APPROVED, PROCESSING, or AWAITING_APPROVAL batch', async () => {
      txMock.$queryRaw
        .mockResolvedValueOnce([])
        .mockResolvedValueOnce([
          {
            id: currencyId,
            code: 'EUR',
            name: 'Euro',
            symbol: '€',
            decimal_places: 2,
            is_base: false,
            is_active: true,
          },
        ]);
      txMock.apPaymentBatchItem.count.mockResolvedValueOnce(1);

      await expect(
        service.deactivateCurrency(currencyId, actorId),
      ).rejects.toBeInstanceOf(ConflictException);
      expect(txMock.apPaymentBatchItem.count).toHaveBeenCalledWith({
        where: {
          currencyId,
          batch: {
            status: {
              in: [
                'DRAFT',
                'PENDING_APPROVAL',
                'APPROVED',
                'PROCESSING',
                'AWAITING_APPROVAL',
              ],
            },
          },
        },
      });
    });
  });
});
