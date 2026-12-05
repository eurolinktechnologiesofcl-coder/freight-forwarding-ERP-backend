import {
  ConflictException,
  NotFoundException,
  UnprocessableEntityException,
} from '@nestjs/common';
import { Prisma } from '@prisma/client';
import { vi } from 'vitest';
import { ExchangeRatesService } from './exchange-rates.service.js';

describe('ExchangeRatesService (unit)', () => {
  const actorId = '11111111-1111-4111-8111-111111111111';
  const rateId = '22222222-2222-4222-8222-222222222222';
  const usdId = '33333333-3333-4333-8333-333333333333';
  const eurId = '44444444-4444-4444-8444-444444444444';

  let txMock: any;
  let prismaMock: any;
  let service: ExchangeRatesService;

  const sampleRateRecord = {
    id: rateId,
    fromCurrencyId: eurId,
    toCurrencyId: usdId,
    rate: new Prisma.Decimal('1.085000'),
    effectiveFrom: new Date('2026-01-01T00:00:00.000Z'),
    effectiveTo: null,
    source: 'ECB',
    createdById: actorId,
    createdAt: new Date('2026-01-01T00:00:00.000Z'),
    fromCurrency: { id: eurId, code: 'EUR', name: 'Euro', isActive: true },
    toCurrency: { id: usdId, code: 'USD', name: 'US Dollar', isActive: true },
  };

  beforeEach(() => {
    txMock = {
      $queryRaw: vi.fn(),
      exchangeRate: {
        create: vi.fn().mockResolvedValue(sampleRateRecord),
        update: vi.fn().mockResolvedValue(sampleRateRecord),
      },
      journalEntry: {
        count: vi.fn().mockResolvedValue(0),
        findMany: vi.fn().mockResolvedValue([]),
      },
      customerCreditCheckFxLeg: {
        count: vi.fn().mockResolvedValue(0),
        findMany: vi.fn().mockResolvedValue([]),
      },
      auditLog: {
        create: vi.fn().mockResolvedValue({ id: 'audit-1' }),
      },
    };

    prismaMock = {
      $transaction: vi.fn(async (cb: (tx: any) => Promise<any>) => cb(txMock)),
      exchangeRate: {
        findMany: vi.fn().mockResolvedValue([sampleRateRecord]),
        count: vi.fn().mockResolvedValue(1),
        findFirst: vi.fn().mockResolvedValue(sampleRateRecord),
        findUnique: vi.fn().mockResolvedValue(sampleRateRecord),
      },
    };

    service = new ExchangeRatesService(prismaMock);
  });

  describe('createExchangeRate', () => {
    it('creates an exchange rate, locks active currencies FOR SHARE, and writes audit log', async () => {
      txMock.$queryRaw.mockResolvedValueOnce([
        { id: usdId, is_active: true },
        { id: eurId, is_active: true },
      ]);

      const result = await service.createExchangeRate(
        {
          fromCurrencyId: eurId,
          toCurrencyId: usdId,
          rate: '1.085',
          effectiveFrom: '2026-01-01T00:00:00.000Z',
          source: 'ECB',
        },
        actorId,
      );

      expect(result).toEqual(sampleRateRecord);
      expect(txMock.$queryRaw).toHaveBeenCalledTimes(1);
      expect(txMock.exchangeRate.create).toHaveBeenCalledWith({
        data: expect.objectContaining({
          fromCurrencyId: eurId,
          toCurrencyId: usdId,
          source: 'ECB',
          createdById: actorId,
        }),
        select: expect.any(Object),
      });
      expect(txMock.auditLog.create).toHaveBeenCalledWith({
        data: expect.objectContaining({
          userId: actorId,
          module: 'MASTER_DATA',
          action: 'EXCHANGE_RATE_CREATED',
        }),
      });
    });

    it('rejects same fromCurrencyId and toCurrencyId with 422', async () => {
      await expect(
        service.createExchangeRate(
          {
            fromCurrencyId: usdId,
            toCurrencyId: usdId,
            rate: '1.0',
            effectiveFrom: '2026-01-01T00:00:00.000Z',
          },
          actorId,
        ),
      ).rejects.toBeInstanceOf(UnprocessableEntityException);
    });

    it('rejects non-positive rate with 422', async () => {
      await expect(
        service.createExchangeRate(
          {
            fromCurrencyId: eurId,
            toCurrencyId: usdId,
            rate: '0',
            effectiveFrom: '2026-01-01T00:00:00.000Z',
          },
          actorId,
        ),
      ).rejects.toBeInstanceOf(UnprocessableEntityException);
    });

    it('rejects effectiveTo <= effectiveFrom with 422', async () => {
      await expect(
        service.createExchangeRate(
          {
            fromCurrencyId: eurId,
            toCurrencyId: usdId,
            rate: '1.085',
            effectiveFrom: '2026-01-10T00:00:00.000Z',
            effectiveTo: '2026-01-10T00:00:00.000Z',
          },
          actorId,
        ),
      ).rejects.toBeInstanceOf(UnprocessableEntityException);
    });

    it('rejects inactive or missing currency with 422', async () => {
      txMock.$queryRaw.mockResolvedValueOnce([
        { id: usdId, is_active: true },
        { id: eurId, is_active: false },
      ]);

      await expect(
        service.createExchangeRate(
          {
            fromCurrencyId: eurId,
            toCurrencyId: usdId,
            rate: '1.085',
            effectiveFrom: '2026-01-01T00:00:00.000Z',
          },
          actorId,
        ),
      ).rejects.toBeInstanceOf(UnprocessableEntityException);
    });

    it('maps PostgreSQL 23P01 exclusion violation to ConflictException', async () => {
      txMock.$queryRaw.mockResolvedValueOnce([
        { id: usdId, is_active: true },
        { id: eurId, is_active: true },
      ]);
      const p2010 = new Prisma.PrismaClientKnownRequestError('Exclusion', {
        code: 'P2010',
        clientVersion: 'test',
        meta: { code: '23P01' },
      });
      txMock.exchangeRate.create.mockRejectedValueOnce(p2010);

      await expect(
        service.createExchangeRate(
          {
            fromCurrencyId: eurId,
            toCurrencyId: usdId,
            rate: '1.085',
            effectiveFrom: '2026-01-01T00:00:00.000Z',
          },
          actorId,
        ),
      ).rejects.toBeInstanceOf(ConflictException);
    });
  });

  describe('listExchangeRates, getEffectiveExchangeRate, getExchangeRateById', () => {
    it('lists exchange rates with filters and pagination', async () => {
      const res = await service.listExchangeRates({
        page: 1,
        limit: 25,
        fromCurrencyId: eurId,
        toCurrencyId: usdId,
        effectiveAt: '2026-01-15T00:00:00.000Z',
        source: 'ECB',
      });

      expect(res.data).toEqual([sampleRateRecord]);
      expect(res.meta.total).toBe(1);
    });

    it('returns effective exchange rate for asOf timestamp', async () => {
      const res = await service.getEffectiveExchangeRate({
        fromCurrencyId: eurId,
        toCurrencyId: usdId,
        asOf: '2026-01-15T00:00:00.000Z',
      });
      expect(res).toEqual(sampleRateRecord);
    });

    it('throws 422 when fromCurrencyId === toCurrencyId in effective lookup', async () => {
      await expect(
        service.getEffectiveExchangeRate({
          fromCurrencyId: usdId,
          toCurrencyId: usdId,
        }),
      ).rejects.toBeInstanceOf(UnprocessableEntityException);
    });

    it('throws 404 when no effective rate exists', async () => {
      prismaMock.exchangeRate.findFirst.mockResolvedValueOnce(null);

      await expect(
        service.getEffectiveExchangeRate({
          fromCurrencyId: eurId,
          toCurrencyId: usdId,
        }),
      ).rejects.toBeInstanceOf(NotFoundException);
    });

    it('throws 404 when getExchangeRateById does not find the record', async () => {
      prismaMock.exchangeRate.findUnique.mockResolvedValueOnce(null);
      await expect(service.getExchangeRateById(rateId)).rejects.toBeInstanceOf(
        NotFoundException,
      );
    });
  });

  describe('updateExchangeRate', () => {
    const lockedRow = {
      id: rateId,
      from_currency_id: eurId,
      to_currency_id: usdId,
      rate: new Prisma.Decimal('1.085000'),
      effective_from: new Date('2026-01-01T00:00:00.000Z'),
      effective_to: null,
      source: 'ECB',
    };

    it('updates unreferenced exchange rate rate/effectiveTo/source and logs audit', async () => {
      txMock.$queryRaw.mockResolvedValueOnce([lockedRow]);
      const updated = {
        ...sampleRateRecord,
        rate: new Prisma.Decimal('1.095000'),
        effectiveTo: new Date('2026-02-01T00:00:00.000Z'),
      };
      txMock.exchangeRate.update.mockResolvedValueOnce(updated);

      const res = await service.updateExchangeRate(
        rateId,
        {
          rate: '1.095',
          effectiveTo: '2026-02-01T00:00:00.000Z',
        },
        actorId,
      );

      expect(res).toEqual(updated);
      expect(txMock.auditLog.create).toHaveBeenCalledWith({
        data: expect.objectContaining({ action: 'EXCHANGE_RATE_UPDATED' }),
      });
    });

    it('blocks modifying rate on a referenced exchange rate with 409', async () => {
      txMock.$queryRaw.mockResolvedValueOnce([lockedRow]);
      txMock.journalEntry.count.mockResolvedValueOnce(1);

      await expect(
        service.updateExchangeRate(rateId, { rate: '1.200' }, actorId),
      ).rejects.toBeInstanceOf(ConflictException);
    });

    it('blocks setting effectiveTo earlier than referencing JournalEntry or FX leg with 409', async () => {
      txMock.$queryRaw.mockResolvedValueOnce([lockedRow]);
      txMock.journalEntry.count
        .mockResolvedValueOnce(1)
        .mockResolvedValueOnce(1);

      await expect(
        service.updateExchangeRate(
          rateId,
          { effectiveTo: '2026-01-15T00:00:00.000Z' },
          actorId,
        ),
      ).rejects.toBeInstanceOf(ConflictException);
    });

    it('allows closing effectiveTo at or after referencing records', async () => {
      txMock.$queryRaw.mockResolvedValueOnce([lockedRow]);
      txMock.customerCreditCheckFxLeg.count.mockResolvedValueOnce(1);
      txMock.customerCreditCheckFxLeg.findMany.mockResolvedValueOnce([
        {
          rateEffectiveFrom: new Date('2026-01-10T00:00:00.000Z'),
          createdAt: new Date('2026-01-10T05:00:00.000Z'),
        },
      ]);
      txMock.exchangeRate.update.mockResolvedValueOnce({
        ...sampleRateRecord,
        effectiveTo: new Date('2026-02-01T00:00:00.000Z'),
      });

      const res = await service.updateExchangeRate(
        rateId,
        { effectiveTo: '2026-02-01T00:00:00.000Z' },
        actorId,
      );

      expect(res.effectiveTo).toEqual(new Date('2026-02-01T00:00:00.000Z'));
    });
  });
});
