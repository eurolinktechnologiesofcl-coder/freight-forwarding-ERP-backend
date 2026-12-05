import {
  ConflictException,
  UnprocessableEntityException,
} from '@nestjs/common';
import {
  AccountType,
  CreditCheckResult,
  CreditExposureSource,
  FxConversionPath,
  FxLegDirection,
  JobClosureStatus,
  JobOperationalStatus,
  JournalEntryStatus,
  JournalSourceType,
  PrismaClient,
} from '@prisma/client';
import { randomUUID } from 'node:crypto';
import { CurrenciesService } from '../currencies/currencies.service.js';
import { PrismaService } from '../database/prisma.service.js';
import { ExchangeRatesService } from './exchange-rates.service.js';

const testDbUrl = process.env.TEST_DATABASE_URL;

describe.skipIf(!testDbUrl)('ExchangeRates PostgreSQL Integration', () => {
  let prisma: PrismaClient;
  let prisma2: PrismaClient;
  let currenciesService: CurrenciesService;
  let exchangeRatesService: ExchangeRatesService;
  let exchangeRatesService2: ExchangeRatesService;

  const runSuffix = randomUUID().slice(0, 6).toUpperCase();
  let actorId: string;
  let baseCurrencyId: string;
  let foreignCurrencyId: string;
  let inactiveCurrencyId: string;
  let fyId: string;
  let periodId: string;
  let periodStartDate: Date;

  const createdExchangeRateIds: string[] = [];
  const createdCurrencyIds: string[] = [];
  const createdJournalIds: string[] = [];
  const createdFxLegIds: string[] = [];
  const createdCreditCheckLineIds: string[] = [];
  const createdCreditCheckIds: string[] = [];
  const createdJobIds: string[] = [];
  const createdBookingIds: string[] = [];
  const createdQvIds: string[] = [];
  const createdQtIds: string[] = [];
  const createdEnqIds: string[] = [];
  const createdCustomerIds: string[] = [];
  const createdCoaIds: string[] = [];
  let createdFyId: string | null = null;
  let createdPeriodId: string | null = null;

  beforeAll(async () => {
    prisma = new PrismaClient({ datasources: { db: { url: testDbUrl } } });
    prisma2 = new PrismaClient({ datasources: { db: { url: testDbUrl } } });
    await prisma.$connect();
    await prisma2.$connect();

    const [dbRow] = await prisma.$queryRawUnsafe<Array<{ db: string }>>(
      'SELECT current_database() AS db',
    );
    if (dbRow?.db !== 'freight_forwarding_erp_test') {
      throw new Error(`Refusing to run PG tests against database "${dbRow?.db}"`);
    }

    currenciesService = new CurrenciesService(prisma as unknown as PrismaService);
    exchangeRatesService = new ExchangeRatesService(
      prisma as unknown as PrismaService,
    );
    exchangeRatesService2 = new ExchangeRatesService(
      prisma2 as unknown as PrismaService,
    );

    const user = await prisma.user.create({
      data: {
        name: `FX PG User ${runSuffix}`,
        email: `fx-pg-${runSuffix.toLowerCase()}@example.com`,
        passwordHash: 'hash',
      },
    });
    actorId = user.id;

    let baseCurr = await prisma.currency.findFirst({
      where: { isBase: true, isActive: true },
    });
    if (!baseCurr) {
      baseCurr = await prisma.currency.create({
        data: {
          code: `FB${runSuffix.slice(0, 4)}`,
          name: `FX Base ${runSuffix}`,
          isBase: true,
        },
      });
      createdCurrencyIds.push(baseCurr.id);
    }
    baseCurrencyId = baseCurr.id;

    const foreignCurr = await currenciesService.createCurrency(
      { code: `FX${runSuffix}`, name: `Foreign ${runSuffix}` },
      actorId,
    );
    foreignCurrencyId = foreignCurr.id;
    createdCurrencyIds.push(foreignCurrencyId);

    const inactiveCurr = await currenciesService.createCurrency(
      { code: `IX${runSuffix}`, name: `Inactive ${runSuffix}` },
      actorId,
    );
    await currenciesService.deactivateCurrency(inactiveCurr.id, actorId);
    inactiveCurrencyId = inactiveCurr.id;
    createdCurrencyIds.push(inactiveCurrencyId);

    const fyResult = await prisma.$transaction(async (tx) => {
      await tx.$executeRawUnsafe('SELECT pg_advisory_xact_lock(998877662)');
      const [maxRow] = await tx.$queryRawUnsafe<Array<{ max_year: number | null }>>(
        'SELECT MAX(EXTRACT(YEAR FROM end_date))::int AS max_year FROM fiscal_years',
      );
      const nextYear = Math.max((maxRow?.max_year ?? 2025) + 1, 2035);
      const start = new Date(Date.UTC(nextYear, 0, 1));
      const end = new Date(Date.UTC(nextYear, 11, 31));
      const fy = await tx.fiscalYear.create({
        data: {
          code: `FY-FX-${nextYear}-${runSuffix}`,
          name: `FY FX ${nextYear}`,
          startDate: start,
          endDate: end,
          status: 'OPEN',
        },
      });
      const period = await tx.accountingPeriod.create({
        data: {
          fiscalYearId: fy.id,
          periodCode: `P1-${nextYear}-${runSuffix}`,
          name: `P1 ${nextYear}`,
          startDate: start,
          endDate: new Date(Date.UTC(nextYear, 0, 31)),
          status: 'OPEN',
        },
      });
      return { fy, period };
    });

    fyId = fyResult.fy.id;
    periodId = fyResult.period.id;
    periodStartDate = fyResult.period.startDate;
    createdFyId = fyId;
    createdPeriodId = periodId;
  });

  afterAll(async () => {
    await prisma.auditLog.deleteMany({ where: { userId: actorId } });
    if (createdFxLegIds.length > 0) {
      await prisma.customerCreditCheckFxLeg.deleteMany({
        where: { id: { in: createdFxLegIds } },
      });
    }
    if (createdCreditCheckLineIds.length > 0) {
      await prisma.customerCreditCheckLine.deleteMany({
        where: { id: { in: createdCreditCheckLineIds } },
      });
    }
    if (createdCreditCheckIds.length > 0) {
      await prisma.customerCreditCheck.deleteMany({
        where: { id: { in: createdCreditCheckIds } },
      });
    }
    if (createdJournalIds.length > 0) {
      await prisma.journalEntry.deleteMany({
        where: { id: { in: createdJournalIds } },
      });
    }
    if (createdJobIds.length > 0) {
      await prisma.job.deleteMany({ where: { id: { in: createdJobIds } } });
    }
    if (createdBookingIds.length > 0) {
      await prisma.booking.deleteMany({
        where: { id: { in: createdBookingIds } },
      });
    }
    if (createdQvIds.length > 0) {
      await prisma.quotationVersion.deleteMany({
        where: { id: { in: createdQvIds } },
      });
    }
    if (createdQtIds.length > 0) {
      await prisma.quotation.deleteMany({ where: { id: { in: createdQtIds } } });
    }
    if (createdEnqIds.length > 0) {
      await prisma.salesEnquiry.deleteMany({
        where: { id: { in: createdEnqIds } },
      });
    }
    if (createdCustomerIds.length > 0) {
      await prisma.customer.deleteMany({
        where: { id: { in: createdCustomerIds } },
      });
    }
    if (createdExchangeRateIds.length > 0) {
      await prisma.exchangeRate.deleteMany({
        where: { id: { in: createdExchangeRateIds } },
      });
    }
    if (createdPeriodId) {
      await prisma.accountingPeriod.deleteMany({ where: { id: createdPeriodId } });
    }
    if (createdFyId) {
      await prisma.fiscalYear.deleteMany({ where: { id: createdFyId } });
    }
    if (createdCurrencyIds.length > 0) {
      await prisma.currency.deleteMany({
        where: { id: { in: createdCurrencyIds } },
      });
    }
    if (createdCoaIds.length > 0) {
      await prisma.chartOfAccount.deleteMany({
        where: { id: { in: createdCoaIds } },
      });
    }
    if (actorId) {
      await prisma.user.deleteMany({ where: { id: actorId } });
    }
    await prisma.$disconnect();
    await prisma2.$disconnect();
  });

  it('enforces excl_exchange_rates_no_overlap, allows half-open adjacent windows and reverse pair, and rejects inactive currency', async () => {
    await expect(
      exchangeRatesService.createExchangeRate(
        {
          fromCurrencyId: inactiveCurrencyId,
          toCurrencyId: baseCurrencyId,
          rate: '1.1',
          effectiveFrom: '2026-01-01T00:00:00.000Z',
        },
        actorId,
      ),
    ).rejects.toBeInstanceOf(UnprocessableEntityException);

    // [T1, T2)
    const r1 = await exchangeRatesService.createExchangeRate(
      {
        fromCurrencyId: foreignCurrencyId,
        toCurrencyId: baseCurrencyId,
        rate: '1.100000',
        effectiveFrom: '2026-01-01T00:00:00.000Z',
        effectiveTo: '2026-02-01T00:00:00.000Z',
        source: 'ECB',
      },
      actorId,
    );
    createdExchangeRateIds.push(r1.id);

    // Overlapping window rejected with 409
    await expect(
      exchangeRatesService.createExchangeRate(
        {
          fromCurrencyId: foreignCurrencyId,
          toCurrencyId: baseCurrencyId,
          rate: '1.150000',
          effectiveFrom: '2026-01-15T00:00:00.000Z',
          effectiveTo: '2026-02-15T00:00:00.000Z',
        },
        actorId,
      ),
    ).rejects.toBeInstanceOf(ConflictException);

    // Adjacent [T2, null) accepted
    const r2 = await exchangeRatesService.createExchangeRate(
      {
        fromCurrencyId: foreignCurrencyId,
        toCurrencyId: baseCurrencyId,
        rate: '1.200000',
        effectiveFrom: '2026-02-01T00:00:00.000Z',
        source: 'ECB',
      },
      actorId,
    );
    createdExchangeRateIds.push(r2.id);

    // Reverse pair overlapping window accepted
    const rev = await exchangeRatesService.createExchangeRate(
      {
        fromCurrencyId: baseCurrencyId,
        toCurrencyId: foreignCurrencyId,
        rate: '0.833333',
        effectiveFrom: '2026-01-01T00:00:00.000Z',
        effectiveTo: '2026-03-01T00:00:00.000Z',
      },
      actorId,
    );
    createdExchangeRateIds.push(rev.id);

    // Effective lookup resolves boundary correctly
    const atJan15 = await exchangeRatesService.getEffectiveExchangeRate({
      fromCurrencyId: foreignCurrencyId,
      toCurrencyId: baseCurrencyId,
      asOf: '2026-01-15T00:00:00.000Z',
    });
    expect(atJan15.id).toBe(r1.id);

    const atFeb01 = await exchangeRatesService.getEffectiveExchangeRate({
      fromCurrencyId: foreignCurrencyId,
      toCurrencyId: baseCurrencyId,
      asOf: '2026-02-01T00:00:00.000Z',
    });
    expect(atFeb01.id).toBe(r2.id);
  });

  it('supports explicit close-and-replace and protects referenced rates against rate mutation or premature effectiveTo truncation', async () => {
    const pairCurr = await currenciesService.createCurrency(
      { code: `PR${runSuffix}`, name: `Pair ${runSuffix}` },
      actorId,
    );
    createdCurrencyIds.push(pairCurr.id);

    const t1 = '2027-01-01T00:00:00.000Z';
    const t2 = '2027-02-01T00:00:00.000Z';
    const rate1 = await exchangeRatesService.createExchangeRate(
      {
        fromCurrencyId: pairCurr.id,
        toCurrencyId: baseCurrencyId,
        rate: '1.300000',
        effectiveFrom: t1,
        source: 'MANUAL',
      },
      actorId,
    );
    createdExchangeRateIds.push(rate1.id);

    // Create a JournalEntry referencing rate1
    const jeEntryDate = new Date('2027-01-15T00:00:00.000Z');
    const je = await prisma.journalEntry.create({
      data: {
        entryNumber: `JE-FX-${runSuffix}`,
        fiscalYearId: fyId,
        accountingPeriodId: periodId,
        entryDate: jeEntryDate,
        sourceType: JournalSourceType.MANUAL,
        currencyId: pairCurr.id,
        baseCurrencyId,
        exchangeRateId: rate1.id,
        exchangeRate: '1.300000',
        description: `FX Ref ${runSuffix}`,
        status: JournalEntryStatus.DRAFT,
        totalDebitBase: '130.0000',
        totalCreditBase: '130.0000',
        createdById: actorId,
      },
    });
    createdJournalIds.push(je.id);

    // Create a CustomerCreditCheckFxLeg referencing rate1
    const cust = await prisma.customer.create({
      data: {
        code: `CFX-${runSuffix}`,
        name: `Cust FX ${runSuffix}`,
        defaultCurrencyId: baseCurrencyId,
      },
    });
    createdCustomerIds.push(cust.id);

    const enq = await prisma.salesEnquiry.create({
      data: {
        enquiryNo: `ENQ-FX-${runSuffix}`,
        customerId: cust.id,
        mode: 'SEA',
      },
    });
    createdEnqIds.push(enq.id);

    const qt = await prisma.quotation.create({
      data: {
        quotationNo: `QT-FX-${runSuffix}`,
        enquiryId: enq.id,
        customerId: cust.id,
      },
    });
    createdQtIds.push(qt.id);

    const qv = await prisma.quotationVersion.create({
      data: {
        quotationId: qt.id,
        versionNo: 1,
        currencyId: baseCurrencyId,
        exchangeRateSnapshot: 1,
        subtotal: 100,
        taxTotal: 0,
        totalAmount: 100,
        validUntil: new Date('2030-01-01'),
      },
    });
    createdQvIds.push(qv.id);

    const booking = await prisma.booking.create({
      data: {
        bookingNo: `BK-FX-${runSuffix}`,
        quotationVersionId: qv.id,
        customerId: cust.id,
        mode: 'SEA',
      },
    });
    createdBookingIds.push(booking.id);

    const job = await prisma.job.create({
      data: {
        jobNo: `JOB-FX-${runSuffix}`,
        bookingId: booking.id,
        customerId: cust.id,
        currencyId: baseCurrencyId,
        exchangeRateSnapshot: 1,
        budgetRevenueTotal: 100,
        budgetCostTotal: 50,
        mode: 'SEA',
        operationalStatus: JobOperationalStatus.CREATED,
        closureStatus: JobClosureStatus.OPEN,
      },
    });
    createdJobIds.push(job.id);

    const check = await prisma.customerCreditCheck.create({
      data: {
        customerId: cust.id,
        jobId: job.id,
        currencyId: baseCurrencyId,
        openInvoicesAmount: '0',
        unbilledJobsAmount: '0',
        newJobBudgetAmount: '100',
        creditLimitSnapshot: '1000',
        result: CreditCheckResult.PASS,
        checkedById: actorId,
      },
    });
    createdCreditCheckIds.push(check.id);

    const line = await prisma.customerCreditCheckLine.create({
      data: {
        creditCheckId: check.id,
        sourceType: CreditExposureSource.NEW_JOB,
        sourceJobId: job.id,
        originalCurrencyId: pairCurr.id,
        originalAmount: '100',
        targetCurrencyId: baseCurrencyId,
        conversionPath: FxConversionPath.DIRECT,
        finalAppliedRate: '1.300000',
        convertedAmount: '130',
        roundingScale: 2,
      },
    });
    createdCreditCheckLineIds.push(line.id);

    const fxLeg = await prisma.customerCreditCheckFxLeg.create({
      data: {
        creditCheckLineId: line.id,
        legOrder: 1,
        exchangeRateId: rate1.id,
        fromCurrencyId: pairCurr.id,
        toCurrencyId: baseCurrencyId,
        direction: FxLegDirection.DIRECT,
        storedRate: '1.300000',
        effectiveRate: '1.300000',
        rateEffectiveFrom: new Date('2027-01-20T00:00:00.000Z'),
      },
    });
    createdFxLegIds.push(fxLeg.id);

    // 1. Modifying rate on referenced ExchangeRate fails with 409
    await expect(
      exchangeRatesService.updateExchangeRate(
        rate1.id,
        { rate: '1.350000' },
        actorId,
      ),
    ).rejects.toBeInstanceOf(ConflictException);

    // 2. Truncating effectiveTo before referencing JournalEntry/FxLeg fails with 409
    await expect(
      exchangeRatesService.updateExchangeRate(
        rate1.id,
        { effectiveTo: '2027-01-10T00:00:00.000Z' },
        actorId,
      ),
    ).rejects.toBeInstanceOf(ConflictException);

    // 3. Closing effectiveTo after all references (at T2, wait: createdAt of je/fxLeg is current wall-clock ~ 2026-12-04, which is < 2027-02-01!) succeeds
    const closed = await exchangeRatesService.updateExchangeRate(
      rate1.id,
      { effectiveTo: t2 },
      actorId,
    );
    expect(closed.effectiveTo).toEqual(new Date(t2));

    // 4. Replacement rate starting at T2 succeeds
    const rate2 = await exchangeRatesService.createExchangeRate(
      {
        fromCurrencyId: pairCurr.id,
        toCurrencyId: baseCurrencyId,
        rate: '1.350000',
        effectiveFrom: t2,
        source: 'MANUAL',
      },
      actorId,
    );
    createdExchangeRateIds.push(rate2.id);
    expect(rate2.effectiveFrom).toEqual(new Date(t2));
  });

  it('rejects concurrent overlapping createExchangeRate calls cleanly (one succeeds, one fails with 409)', async () => {
    const raceCurr = await currenciesService.createCurrency(
      { code: `RC${runSuffix}`, name: `Race FX ${runSuffix}` },
      actorId,
    );
    createdCurrencyIds.push(raceCurr.id);

    const payload = {
      fromCurrencyId: raceCurr.id,
      toCurrencyId: baseCurrencyId,
      rate: '1.420000',
      effectiveFrom: '2028-01-01T00:00:00.000Z',
      source: 'CONCURRENT',
    };

    const [res1, res2] = await Promise.allSettled([
      exchangeRatesService.createExchangeRate(payload, actorId),
      exchangeRatesService2.createExchangeRate(payload, actorId),
    ]);

    if (res1.status === 'fulfilled') createdExchangeRateIds.push(res1.value.id);
    if (res2.status === 'fulfilled') createdExchangeRateIds.push(res2.value.id);

    const succeeded = [res1, res2].filter((r) => r.status === 'fulfilled');
    const failed = [res1, res2].filter(
      (r) => r.status === 'rejected',
    ) as PromiseRejectedResult[];

    expect(succeeded).toHaveLength(1);
    expect(failed).toHaveLength(1);
    expect(failed[0].reason).toBeInstanceOf(ConflictException);
  });
});
