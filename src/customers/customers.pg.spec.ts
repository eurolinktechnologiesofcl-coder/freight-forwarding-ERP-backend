import {
  ConflictException,
  UnprocessableEntityException,
} from '@nestjs/common';
import {
  BookingStatus,
  CreditCheckResult,
  CreditHoldReleaseType,
  CustomerNotificationEventType,
  EnquiryStatus,
  JobClosureStatus,
  JournalEntryStatus,
  JournalSourceType,
  NotificationDeliveryStatus,
  Prisma,
  PrismaClient,
  QuotationStatus,
  TransportMode,
} from '@prisma/client';
import { randomUUID } from 'node:crypto';
import { CurrenciesService } from '../currencies/currencies.service.js';
import { PrismaService } from '../database/prisma.service.js';
import { GeographyService } from '../geography/geography.service.js';
import { CustomersService } from './customers.service.js';

const testDbUrl = process.env.TEST_DATABASE_URL;

describe.skipIf(!testDbUrl)('Customers PostgreSQL Integration', () => {
  let prisma: PrismaClient;
  let prisma2: PrismaClient;
  let prisma3: PrismaClient;
  let service: CustomersService;
  let service2: CustomersService;
  let geographyService: GeographyService;
  let currenciesService: CurrenciesService;

  const runSuffix = randomUUID().slice(0, 6).toUpperCase();
  const testStartTime = new Date();
  let actorId: string;
  let existingAccountId: string;
  let existingFyId: string;
  let existingPeriodId: string;
  let existingBaseCurrencyId: string;

  const createdCustomerIds: string[] = [];
  const createdCurrencyIds: string[] = [];
  const createdCountryIds: string[] = [];
  const createdStateIds: string[] = [];
  const createdCityIds: string[] = [];
  const createdEnquiryIds: string[] = [];
  const createdQuotationIds: string[] = [];
  const createdQuotationVersionIds: string[] = [];
  const createdCostingIds: string[] = [];
  const createdCostingVersionIds: string[] = [];
  const createdBookingIds: string[] = [];
  const createdJobIds: string[] = [];
  const createdCreditCheckIds: string[] = [];
  const createdCreditReleaseIds: string[] = [];
  const createdNotificationIds: string[] = [];
  const createdJournalIds: string[] = [];

  beforeAll(async () => {
    prisma = new PrismaClient({ datasources: { db: { url: testDbUrl } } });
    prisma2 = new PrismaClient({ datasources: { db: { url: testDbUrl } } });
    prisma3 = new PrismaClient({ datasources: { db: { url: testDbUrl } } });
    await prisma.$connect();
    await prisma2.$connect();
    await prisma3.$connect();

    const [dbRow] = await prisma.$queryRawUnsafe<Array<{ db: string }>>(
      'SELECT current_database() AS db',
    );
    if (dbRow?.db !== 'freight_forwarding_erp_test') {
      throw new Error(`Refusing to run PG tests against database "${dbRow?.db}"`);
    }

    service = new CustomersService(prisma as unknown as PrismaService);
    service2 = new CustomersService(prisma2 as unknown as PrismaService);
    geographyService = new GeographyService(prisma as unknown as PrismaService);
    currenciesService = new CurrenciesService(
      prisma as unknown as PrismaService,
    );

    const user = await prisma.user.findFirst({ select: { id: true } });
    const account = await prisma.chartOfAccount.findFirst({
      where: { isActive: true, isPosting: true },
      select: { id: true },
    });
    const period = await prisma.accountingPeriod.findFirst({
      where: { status: 'OPEN' },
      select: { id: true, fiscalYearId: true },
    });
    const baseCurrency = await prisma.currency.findFirst({
      where: { isActive: true },
      select: { id: true },
    });
    if (!user || !account || !period || !baseCurrency) {
      throw new Error('Missing seeded baseline fixtures in test database');
    }
    actorId = user.id;
    existingAccountId = account.id;
    existingPeriodId = period.id;
    existingFyId = period.fiscalYearId;
    existingBaseCurrencyId = baseCurrency.id;
  });

  afterAll(async () => {
    await prisma.auditLog.deleteMany({
      where: {
        userId: actorId,
        module: { in: ['CUSTOMERS', 'CUSTOMER_CREDIT', 'GEOGRAPHY', 'CURRENCIES'] },
        createdAt: { gte: testStartTime },
      },
    });
    if (createdNotificationIds.length > 0) {
      await prisma.customerNotification.deleteMany({
        where: { id: { in: createdNotificationIds } },
      });
    }
    if (createdCreditReleaseIds.length > 0) {
      await prisma.creditHoldRelease.deleteMany({
        where: { id: { in: createdCreditReleaseIds } },
      });
    }
    if (createdCreditCheckIds.length > 0) {
      await prisma.customerCreditCheck.deleteMany({
        where: { id: { in: createdCreditCheckIds } },
      });
    }
    if (createdJournalIds.length > 0) {
      await prisma.journalEntryLine.deleteMany({
        where: { journalEntryId: { in: createdJournalIds } },
      });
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
    if (createdQuotationIds.length > 0) {
      await prisma.quotation.updateMany({
        where: { id: { in: createdQuotationIds } },
        data: { currentVersionId: null, approvedVersionId: null },
      });
    }
    if (createdQuotationVersionIds.length > 0) {
      await prisma.quotationVersion.deleteMany({
        where: { id: { in: createdQuotationVersionIds } },
      });
    }
    if (createdQuotationIds.length > 0) {
      await prisma.quotation.deleteMany({
        where: { id: { in: createdQuotationIds } },
      });
    }
    if (createdCostingIds.length > 0) {
      await prisma.costing.updateMany({
        where: { id: { in: createdCostingIds } },
        data: { currentVersionId: null },
      });
    }
    if (createdCostingVersionIds.length > 0) {
      await prisma.costingVersion.deleteMany({
        where: { id: { in: createdCostingVersionIds } },
      });
    }
    if (createdCostingIds.length > 0) {
      await prisma.costing.deleteMany({
        where: { id: { in: createdCostingIds } },
      });
    }
    if (createdEnquiryIds.length > 0) {
      await prisma.salesEnquiry.deleteMany({
        where: { id: { in: createdEnquiryIds } },
      });
    }
    if (createdCustomerIds.length > 0) {
      await prisma.customerCreditProfile.deleteMany({
        where: { customerId: { in: createdCustomerIds } },
      });
      await prisma.customer.deleteMany({
        where: { id: { in: createdCustomerIds } },
      });
    }
    if (createdCityIds.length > 0) {
      await prisma.city.deleteMany({ where: { id: { in: createdCityIds } } });
    }
    if (createdStateIds.length > 0) {
      await prisma.state.deleteMany({ where: { id: { in: createdStateIds } } });
    }
    if (createdCountryIds.length > 0) {
      await prisma.country.deleteMany({
        where: { id: { in: createdCountryIds } },
      });
    }
    if (createdCurrencyIds.length > 0) {
      await prisma.currency.deleteMany({
        where: { id: { in: createdCurrencyIds } },
      });
    }
    await prisma.$disconnect();
    await prisma2.$disconnect();
    await prisma3.$disconnect();
  });

  async function createTestGeoAndCurrency(tag: string) {
    const country = await prisma.country.create({
      data: {
        code: `T${runSuffix.slice(0, 2)}${tag}`.slice(0, 10),
        name: `Test Country ${runSuffix}-${tag}`,
      },
    });
    createdCountryIds.push(country.id);

    const state = await prisma.state.create({
      data: {
        countryId: country.id,
        code: `ST${tag}`.slice(0, 20),
        name: `Test State ${runSuffix}-${tag}`,
      },
    });
    createdStateIds.push(state.id);

    const city = await prisma.city.create({
      data: {
        stateId: state.id,
        name: `Test City ${runSuffix}-${tag}`,
      },
    });
    createdCityIds.push(city.id);

    const currency = await prisma.currency.create({
      data: {
        code: `X${runSuffix.slice(0, 1)}${tag}`.slice(0, 10).toUpperCase(),
        name: `Test Currency ${runSuffix}-${tag}`,
        symbol: 'T',
        decimalPlaces: 3,
      },
    });
    createdCurrencyIds.push(currency.id);

    return { country, state, city, currency };
  }

  it('serializes Customer create against Currency deactivation via FOR SHARE vs FOR UPDATE (pg_stat_activity & pg_locks)', async () => {
    const { country, state, city, currency } =
      await createTestGeoAndCurrency('1');

    const gateKey = `test_cust_curr_gate_${runSuffix}`;
    const fnName = `fn_test_cust_curr_${runSuffix.toLowerCase()}`;
    const trgName = `trg_test_cust_curr_${runSuffix.toLowerCase()}`;

    await prisma3.$executeRawUnsafe(
      `SELECT pg_advisory_lock(hashtext('${gateKey}'))`,
    );

    let deactPromise!: Promise<unknown>;
    let createPromise!: Promise<unknown>;
    let sawDeactAtGate = false;
    let sawCreateBlocked = false;

    try {
      await prisma3.$executeRawUnsafe(`
        CREATE OR REPLACE FUNCTION "${fnName}"()
        RETURNS TRIGGER LANGUAGE plpgsql AS $$
        BEGIN
          PERFORM pg_advisory_lock(hashtext('${gateKey}'));
          PERFORM pg_advisory_unlock(hashtext('${gateKey}'));
          RETURN NEW;
        END; $$;
      `);
      await prisma3.$executeRawUnsafe(`
        CREATE TRIGGER "${trgName}"
        BEFORE INSERT ON "audit_logs"
        FOR EACH ROW
        WHEN (NEW."user_id" = '${actorId}'::uuid AND NEW."action" = 'CURRENCY_DEACTIVATED')
        EXECUTE FUNCTION "${fnName}"();
      `);

      deactPromise = currenciesService.deactivateCurrency(currency.id, actorId);

      let deactPid: number | null = null;
      for (let i = 0; i < 60; i += 1) {
        const waiting = await prisma3.$queryRaw<Array<{ pid: number }>>`
          SELECT a.pid
          FROM pg_stat_activity a
          JOIN pg_locks l ON l.pid = a.pid
          WHERE a.datname = current_database()
            AND a.wait_event_type = 'Lock'
            AND a.wait_event = 'advisory'
            AND a.state = 'active'
            AND a.pid <> pg_backend_pid()
            AND l.locktype = 'advisory'
            AND l.granted = false
        `;
        if (waiting.length > 0) {
          deactPid = waiting[0].pid;
          sawDeactAtGate = true;
          break;
        }
        await new Promise((r) => setTimeout(r, 20));
      }
      expect(sawDeactAtGate).toBe(true);

      createPromise = service2.createCustomer(
        {
          code: `RACE-${runSuffix}`,
          name: 'Race Customer',
          countryId: country.id,
          stateId: state.id,
          cityId: city.id,
          defaultCurrencyId: currency.id,
        },
        actorId,
      );

      for (let i = 0; i < 60; i += 1) {
        const blocked = await prisma3.$queryRaw<
          Array<{ pid: number; blocking_pids: number[] }>
        >`
          SELECT a.pid, pg_blocking_pids(a.pid) AS blocking_pids
          FROM pg_stat_activity a
          WHERE a.datname = current_database()
            AND a.wait_event_type = 'Lock'
            AND a.state = 'active'
            AND a.pid <> pg_backend_pid()
            AND a.pid <> ${deactPid}
        `;
        if (
          blocked.length > 0 &&
          blocked[0].blocking_pids.includes(deactPid!)
        ) {
          sawCreateBlocked = true;
          break;
        }
        await new Promise((r) => setTimeout(r, 20));
      }
      expect(sawCreateBlocked).toBe(true);
    } finally {
      await prisma3
        .$executeRawUnsafe(
          `SELECT pg_advisory_unlock(hashtext('${gateKey}'))`,
        )
        .catch(() => {});
      await Promise.allSettled([deactPromise, createPromise]);
      await prisma3.$executeRawUnsafe(
        `DROP TRIGGER IF EXISTS "${trgName}" ON "audit_logs";`,
      );
      await prisma3.$executeRawUnsafe(`DROP FUNCTION IF EXISTS "${fnName}"();`);
    }

    await expect(deactPromise).resolves.toBeDefined();
    await expect(createPromise).rejects.toThrow(UnprocessableEntityException);

    // Also verify Geography deactivation blocks when active Customer exists, and Country->State->City->Customer works
    const activeCust = await service.createCustomer(
      {
        code: `GEO-${runSuffix}`,
        name: 'Geo Customer',
        countryId: country.id,
        stateId: state.id,
        cityId: city.id,
      },
      actorId,
    );
    createdCustomerIds.push(activeCust.id);
    await expect(
      geographyService.deactivateCountry(country.id, actorId),
    ).rejects.toThrow(ConflictException);
    await expect(
      geographyService.deactivateState(state.id, actorId),
    ).rejects.toThrow(ConflictException);
    await expect(
      geographyService.deactivateCity(city.id, actorId),
    ).rejects.toThrow(ConflictException);
  });

  it('blocks deactivation on active dependencies, ignores non-blocking history/QUEUED notifications, and hides creditProfile on GET', async () => {
    const { currency } = await createTestGeoAndCurrency('2');
    const cust = await service.createCustomer(
      {
        code: `DEP-${runSuffix}`,
        name: 'Dependency Customer',
        email: `dep-${runSuffix.toLowerCase()}@test.local`,
        defaultCurrencyId: currency.id,
      },
      actorId,
    );
    createdCustomerIds.push(cust.id);

    // Create credit profile & put on hold (must NOT block deactivation by itself)
    await service.upsertCustomerCreditProfile(
      cust.id,
      { currencyId: currency.id, creditLimit: '5000.0000' },
      actorId,
    );
    await service.holdCustomerCredit(
      cust.id,
      { holdReason: 'Account hold' },
      actorId,
    );

    // GET /customers/:id shape must not include creditProfile
    const detail = await service.getCustomerById(cust.id);
    expect('creditProfile' in detail).toBe(false);

    // 1. Open SalesEnquiry blocks
    const enq = await prisma.salesEnquiry.create({
      data: {
        enquiryNo: `ENQ-C-${runSuffix}`,
        customerId: cust.id,
        mode: TransportMode.SEA,
        status: EnquiryStatus.OPEN,
      },
    });
    createdEnquiryIds.push(enq.id);
    await expect(
      service.deactivateCustomer(cust.id, actorId),
    ).rejects.toThrow(ConflictException);
    await prisma.salesEnquiry.update({
      where: { id: enq.id },
      data: { status: EnquiryStatus.CANCELLED },
    });

    // 2. Open Quotation blocks
    const qt = await prisma.quotation.create({
      data: {
        quotationNo: `QT-C-${runSuffix}`,
        customerId: cust.id,
        enquiryId: enq.id,
        status: QuotationStatus.SENT,
      },
    });
    createdQuotationIds.push(qt.id);
    await expect(
      service.deactivateCustomer(cust.id, actorId),
    ).rejects.toThrow(ConflictException);
    await prisma.quotation.update({
      where: { id: qt.id },
      data: { status: QuotationStatus.LOST },
    });

    // 3. Confirmed Booking without closed Job & Open Job block
    const costing = await prisma.costing.create({
      data: { enquiryId: enq.id, costingNo: `COST-C-${runSuffix}` },
    });
    createdCostingIds.push(costing.id);
    const cv = await prisma.costingVersion.create({
      data: {
        costingId: costing.id,
        versionNo: 1,
        currencyId: currency.id,
        exchangeRateSnapshot: new Prisma.Decimal('1.000000'),
        totalBuying: new Prisma.Decimal('100.0000'),
        marginAmount: new Prisma.Decimal('50.0000'),
        marginPercent: new Prisma.Decimal('33.3300'),
        totalSelling: new Prisma.Decimal('150.0000'),
        validUntil: new Date('2027-01-01T00:00:00Z'),
      },
    });
    createdCostingVersionIds.push(cv.id);
    const qv = await prisma.quotationVersion.create({
      data: {
        quotationId: qt.id,
        costingVersionId: cv.id,
        versionNo: 1,
        currencyId: currency.id,
        exchangeRateSnapshot: new Prisma.Decimal('1.000000'),
        subtotal: new Prisma.Decimal('150.0000'),
        taxTotal: new Prisma.Decimal('0.0000'),
        totalAmount: new Prisma.Decimal('150.0000'),
        validUntil: new Date('2027-01-01T00:00:00Z'),
      },
    });
    createdQuotationVersionIds.push(qv.id);

    const booking = await prisma.booking.create({
      data: {
        bookingNo: `BK-C-${runSuffix}`,
        quotationVersionId: qv.id,
        customerId: cust.id,
        mode: TransportMode.SEA,
        status: BookingStatus.CONFIRMED,
      },
    });
    createdBookingIds.push(booking.id);
    await expect(
      service.deactivateCustomer(cust.id, actorId),
    ).rejects.toThrow(ConflictException);

    const job = await prisma.job.create({
      data: {
        jobNo: `JOB-C-${runSuffix}`,
        bookingId: booking.id,
        customerId: cust.id,
        mode: TransportMode.SEA,
        currencyId: currency.id,
        exchangeRateSnapshot: new Prisma.Decimal('1.000000'),
        budgetRevenueTotal: new Prisma.Decimal('150.0000'),
        budgetCostTotal: new Prisma.Decimal('100.0000'),
        closureStatus: JobClosureStatus.OPEN,
        isCreditHold: true,
      },
    });
    createdJobIds.push(job.id);
    await expect(
      service.deactivateCustomer(cust.id, actorId),
    ).rejects.toThrow(ConflictException);

    // 4. DRAFT JournalEntryLine blocks
    await prisma.job.update({
      where: { id: job.id },
      data: { closureStatus: JobClosureStatus.CLOSED },
    });
    const je = await prisma.journalEntry.create({
      data: {
        entryDate: new Date(),
        postingDate: new Date(),
        fiscalYear: { connect: { id: existingFyId } },
        accountingPeriod: { connect: { id: existingPeriodId } },
        sourceType: JournalSourceType.MANUAL,
        currency: { connect: { id: existingBaseCurrencyId } },
        baseCurrency: { connect: { id: existingBaseCurrencyId } },
        createdBy: { connect: { id: actorId } },
        exchangeRate: new Prisma.Decimal('1.000000'),
        description: 'Test Customer Deact JE',
        status: JournalEntryStatus.DRAFT,
        totalDebitBase: new Prisma.Decimal('10.000000'),
        totalCreditBase: new Prisma.Decimal('10.000000'),
        lines: {
          create: [
            {
              lineNumber: 1,
              account: { connect: { id: existingAccountId } },
              debitAmount: new Prisma.Decimal('10.000000'),
              creditAmount: new Prisma.Decimal('0'),
              debitBase: new Prisma.Decimal('10.000000'),
              creditBase: new Prisma.Decimal('0'),
              customer: { connect: { id: cust.id } },
            },
            {
              lineNumber: 2,
              account: { connect: { id: existingAccountId } },
              debitAmount: new Prisma.Decimal('0'),
              creditAmount: new Prisma.Decimal('10.000000'),
              debitBase: new Prisma.Decimal('0'),
              creditBase: new Prisma.Decimal('10.000000'),
            },
          ],
        },
      },
    });
    createdJournalIds.push(je.id);
    await expect(
      service.deactivateCustomer(cust.id, actorId),
    ).rejects.toThrow(ConflictException);

    await prisma.journalEntry.update({
      where: { id: je.id },
      data: {
        status: JournalEntryStatus.VOIDED,
        voidedBy: { connect: { id: actorId } },
        voidedAt: new Date(),
        voidReason: 'Test void',
      },
    });

    // 5. Non-blocking: QUEUED notification, CreditCheck, CreditHoldRelease
    const notif = await prisma.customerNotification.create({
      data: {
        jobId: job.id,
        customerId: cust.id,
        eventType: CustomerNotificationEventType.MILESTONE_UPDATED,
        recipientEmail: cust.email,
        subjectSnapshot: 'Test',
        payloadSnapshot: { ok: true },
        idempotencyKey: `idem-${runSuffix}`,
        deliveryStatus: NotificationDeliveryStatus.QUEUED,
      },
    });
    createdNotificationIds.push(notif.id);

    const cc = await prisma.customerCreditCheck.create({
      data: {
        customerId: cust.id,
        jobId: job.id,
        currencyId: currency.id,
        openInvoicesAmount: new Prisma.Decimal('0'),
        unbilledJobsAmount: new Prisma.Decimal('0'),
        newJobBudgetAmount: new Prisma.Decimal('150'),
        creditLimitSnapshot: new Prisma.Decimal('5000'),
        result: CreditCheckResult.CREDIT_HOLD,
      },
    });
    createdCreditCheckIds.push(cc.id);

    const chr = await prisma.creditHoldRelease.create({
      data: {
        jobId: job.id,
        customerId: cust.id,
        releaseType: CreditHoldReleaseType.ADVANCE_PAYMENT,
        paymentReference: `PAY-REF-${runSuffix}`,
        reason: 'Historical release',
      },
    });
    createdCreditReleaseIds.push(chr.id);

    // Account-level release must NOT touch Job.isCreditHold or create CreditHoldRelease
    await service.releaseCustomerCredit(cust.id, actorId);
    const jobAfterRelease = await prisma.job.findUniqueOrThrow({
      where: { id: job.id },
    });
    expect(jobAfterRelease.isCreditHold).toBe(true);
    expect(
      await prisma.creditHoldRelease.count({ where: { customerId: cust.id } }),
    ).toBe(1);

    // Now deactivation succeeds and preserves all historical rows
    const deactivated = await service.deactivateCustomer(cust.id, actorId);
    expect(deactivated.isActive).toBe(false);
    expect(
      await prisma.job.findUnique({ where: { id: job.id } }),
    ).not.toBeNull();
  });

  it('serializes customer deactivation vs concurrent dependent FOR SHARE check (pg_stat_activity)', async () => {
    const cust = await service.createCustomer(
      { code: `DEACT-${runSuffix}`, name: 'Concurrent Deact' },
      actorId,
    );
    createdCustomerIds.push(cust.id);

    const gateKey = `test_cust_deact_${runSuffix}`;
    const fnName = `fn_test_cust_deact_${runSuffix.toLowerCase()}`;
    const trgName = `trg_test_cust_deact_${runSuffix.toLowerCase()}`;

    await prisma3.$executeRawUnsafe(
      `SELECT pg_advisory_lock(hashtext('${gateKey}'))`,
    );

    let deactPromise!: Promise<unknown>;
    let dependentReadActive: boolean | null = null;
    let dependentPromise!: Promise<void>;
    let sawDependentBlocked = false;

    try {
      await prisma3.$executeRawUnsafe(`
        CREATE OR REPLACE FUNCTION "${fnName}"()
        RETURNS TRIGGER LANGUAGE plpgsql AS $$
        BEGIN
          PERFORM pg_advisory_lock(hashtext('${gateKey}'));
          PERFORM pg_advisory_unlock(hashtext('${gateKey}'));
          RETURN NEW;
        END; $$;
      `);
      await prisma3.$executeRawUnsafe(`
        CREATE TRIGGER "${trgName}"
        BEFORE INSERT ON "audit_logs"
        FOR EACH ROW
        WHEN (NEW."user_id" = '${actorId}'::uuid AND NEW."action" = 'CUSTOMER_DEACTIVATED')
        EXECUTE FUNCTION "${fnName}"();
      `);

      deactPromise = service.deactivateCustomer(cust.id, actorId);

      let deactPid: number | null = null;
      for (let i = 0; i < 60; i += 1) {
        const waiting = await prisma3.$queryRaw<Array<{ pid: number }>>`
          SELECT a.pid FROM pg_stat_activity a
          JOIN pg_locks l ON l.pid = a.pid
          WHERE a.datname = current_database()
            AND a.wait_event_type = 'Lock'
            AND a.state = 'active'
            AND a.pid <> pg_backend_pid()
            AND l.locktype = 'advisory'
            AND l.granted = false
        `;
        if (waiting.length > 0) {
          deactPid = waiting[0].pid;
          break;
        }
        await new Promise((r) => setTimeout(r, 20));
      }
      expect(deactPid).not.toBeNull();

      dependentPromise = prisma2.$transaction(async (tx) => {
        const rows = await tx.$queryRaw<Array<{ is_active: boolean }>>`
          SELECT is_active FROM customers WHERE id = ${cust.id}::uuid FOR SHARE
        `;
        dependentReadActive = rows[0]?.is_active ?? null;
      });

      for (let i = 0; i < 60; i += 1) {
        const blocked = await prisma3.$queryRaw<
          Array<{ pid: number; blocking_pids: number[] }>
        >`
          SELECT a.pid, pg_blocking_pids(a.pid) AS blocking_pids
          FROM pg_stat_activity a
          WHERE a.datname = current_database()
            AND a.wait_event_type = 'Lock'
            AND a.state = 'active'
            AND a.pid <> pg_backend_pid()
            AND a.pid <> ${deactPid}
        `;
        if (
          blocked.length > 0 &&
          blocked[0].blocking_pids.includes(deactPid!)
        ) {
          sawDependentBlocked = true;
          break;
        }
        await new Promise((r) => setTimeout(r, 20));
      }
      expect(sawDependentBlocked).toBe(true);
    } finally {
      await prisma3
        .$executeRawUnsafe(
          `SELECT pg_advisory_unlock(hashtext('${gateKey}'))`,
        )
        .catch(() => {});
      await Promise.allSettled([deactPromise, dependentPromise]);
      await prisma3.$executeRawUnsafe(
        `DROP TRIGGER IF EXISTS "${trgName}" ON "audit_logs";`,
      );
      await prisma3.$executeRawUnsafe(`DROP FUNCTION IF EXISTS "${fnName}"();`);
    }

    await expect(deactPromise).resolves.toBeDefined();
    await dependentPromise;
    expect(dependentReadActive).toBe(false);
  });

  it('serializes concurrent first-time CreditProfile upserts and concurrent update vs hold (pg_stat_activity & pg_locks)', async () => {
    const { currency } = await createTestGeoAndCurrency('3');
    const cust = await service.createCustomer(
      { code: `CP-${runSuffix}`, name: 'Credit Profile Race' },
      actorId,
    );
    createdCustomerIds.push(cust.id);

    const gateKey = `test_cp_gate_${runSuffix}`;
    const fnName = `fn_test_cp_gate_${runSuffix.toLowerCase()}`;
    const trgName = `trg_test_cp_gate_${runSuffix.toLowerCase()}`;

    await prisma3.$executeRawUnsafe(
      `SELECT pg_advisory_lock(hashtext('${gateKey}'))`,
    );

    let firstUpsert!: Promise<unknown>;
    let secondUpsert!: Promise<unknown>;
    let sawSecondBlocked = false;

    try {
      await prisma3.$executeRawUnsafe(`
        CREATE OR REPLACE FUNCTION "${fnName}"()
        RETURNS TRIGGER LANGUAGE plpgsql AS $$
        BEGIN
          PERFORM pg_advisory_lock(hashtext('${gateKey}'));
          PERFORM pg_advisory_unlock(hashtext('${gateKey}'));
          RETURN NEW;
        END; $$;
      `);
      await prisma3.$executeRawUnsafe(`
        CREATE TRIGGER "${trgName}"
        BEFORE INSERT ON "audit_logs"
        FOR EACH ROW
        WHEN (NEW."user_id" = '${actorId}'::uuid AND NEW."action" IN ('CUSTOMER_CREDIT_PROFILE_CREATED', 'CUSTOMER_CREDIT_HOLD_PLACED'))
        EXECUTE FUNCTION "${fnName}"();
      `);

      // 1. Concurrent first-time upserts
      firstUpsert = service.upsertCustomerCreditProfile(
        cust.id,
        { currencyId: currency.id, creditLimit: '1000.0000' },
        actorId,
      );

      let firstPid: number | null = null;
      for (let i = 0; i < 60; i += 1) {
        const waiting = await prisma3.$queryRaw<Array<{ pid: number }>>`
          SELECT a.pid FROM pg_stat_activity a
          JOIN pg_locks l ON l.pid = a.pid
          WHERE a.datname = current_database()
            AND a.wait_event_type = 'Lock'
            AND a.state = 'active'
            AND a.pid <> pg_backend_pid()
            AND l.locktype = 'advisory'
            AND l.granted = false
        `;
        if (waiting.length > 0) {
          firstPid = waiting[0].pid;
          break;
        }
        await new Promise((r) => setTimeout(r, 20));
      }
      expect(firstPid).not.toBeNull();

      secondUpsert = service2.upsertCustomerCreditProfile(
        cust.id,
        { currencyId: currency.id, creditLimit: '2000.0000' },
        actorId,
      );

      for (let i = 0; i < 60; i += 1) {
        const blocked = await prisma3.$queryRaw<
          Array<{ pid: number; blocking_pids: number[] }>
        >`
          SELECT a.pid, pg_blocking_pids(a.pid) AS blocking_pids
          FROM pg_stat_activity a
          WHERE a.datname = current_database()
            AND a.wait_event_type = 'Lock'
            AND a.state = 'active'
            AND a.pid <> pg_backend_pid()
            AND a.pid <> ${firstPid}
        `;
        if (
          blocked.length > 0 &&
          blocked[0].blocking_pids.includes(firstPid!)
        ) {
          sawSecondBlocked = true;
          break;
        }
        await new Promise((r) => setTimeout(r, 20));
      }
      expect(sawSecondBlocked).toBe(true);
    } finally {
      await prisma3
        .$executeRawUnsafe(
          `SELECT pg_advisory_unlock(hashtext('${gateKey}'))`,
        )
        .catch(() => {});
      await Promise.allSettled([firstUpsert, secondUpsert]);
    }

    await expect(firstUpsert).resolves.toBeDefined();
    await expect(secondUpsert).rejects.toThrow(ConflictException);

    // 2. Concurrent hold vs profile update
    await prisma3.$executeRawUnsafe(
      `SELECT pg_advisory_lock(hashtext('${gateKey}'))`,
    );
    let holdPromise!: Promise<unknown>;
    let updatePromise!: Promise<unknown>;
    let sawUpdateBlockedByHold = false;

    try {
      holdPromise = service.holdCustomerCredit(
        cust.id,
        { holdReason: 'Concurrent hold' },
        actorId,
      );

      let holdPid: number | null = null;
      for (let i = 0; i < 60; i += 1) {
        const waiting = await prisma3.$queryRaw<Array<{ pid: number }>>`
          SELECT a.pid FROM pg_stat_activity a
          JOIN pg_locks l ON l.pid = a.pid
          WHERE a.datname = current_database()
            AND a.wait_event_type = 'Lock'
            AND a.state = 'active'
            AND a.pid <> pg_backend_pid()
            AND l.locktype = 'advisory'
            AND l.granted = false
        `;
        if (waiting.length > 0) {
          holdPid = waiting[0].pid;
          break;
        }
        await new Promise((r) => setTimeout(r, 20));
      }
      expect(holdPid).not.toBeNull();

      updatePromise = service2.upsertCustomerCreditProfile(
        cust.id,
        { currencyId: currency.id, creditLimit: '3000.0000' },
        actorId,
      );

      for (let i = 0; i < 60; i += 1) {
        const blocked = await prisma3.$queryRaw<
          Array<{ pid: number; blocking_pids: number[] }>
        >`
          SELECT a.pid, pg_blocking_pids(a.pid) AS blocking_pids
          FROM pg_stat_activity a
          WHERE a.datname = current_database()
            AND a.wait_event_type = 'Lock'
            AND a.state = 'active'
            AND a.pid <> pg_backend_pid()
            AND a.pid <> ${holdPid}
        `;
        if (
          blocked.length > 0 &&
          blocked[0].blocking_pids.includes(holdPid!)
        ) {
          sawUpdateBlockedByHold = true;
          break;
        }
        await new Promise((r) => setTimeout(r, 20));
      }
      expect(sawUpdateBlockedByHold).toBe(true);
    } finally {
      await prisma3
        .$executeRawUnsafe(
          `SELECT pg_advisory_unlock(hashtext('${gateKey}'))`,
        )
        .catch(() => {});
      await Promise.allSettled([holdPromise, updatePromise]);
      await prisma3.$executeRawUnsafe(
        `DROP TRIGGER IF EXISTS "${trgName}" ON "audit_logs";`,
      );
      await prisma3.$executeRawUnsafe(`DROP FUNCTION IF EXISTS "${fnName}"();`);
    }

    await expect(holdPromise).resolves.toBeDefined();
    await expect(updatePromise).rejects.toThrow(ConflictException);
    const finalProfile = await service.getCustomerCreditProfile(cust.id);
    expect(finalProfile?.isOnHold).toBe(true);
    expect(finalProfile?.creditLimit.toString()).toBe('1000');
  });

  it('rolls back customer creation atomically when AuditLog insertion fails', async () => {
    const failCode = `FAIL-${runSuffix}`;
    const fnName = `fn_test_cust_audit_${runSuffix.toLowerCase()}`;
    const trgName = `trg_test_cust_audit_${runSuffix.toLowerCase()}`;

    try {
      await prisma.$executeRawUnsafe(`
        CREATE OR REPLACE FUNCTION "${fnName}"()
        RETURNS TRIGGER LANGUAGE plpgsql AS $$
        BEGIN
          RAISE EXCEPTION 'Simulated audit failure' USING ERRCODE = 'P0001';
        END; $$;
      `);
      await prisma.$executeRawUnsafe(`
        CREATE TRIGGER "${trgName}"
        BEFORE INSERT ON "audit_logs"
        FOR EACH ROW
        WHEN (NEW."user_id" = '${actorId}'::uuid AND NEW."action" = 'CUSTOMER_CREATED')
        EXECUTE FUNCTION "${fnName}"();
      `);

      await expect(
        service.createCustomer(
          { code: failCode, name: 'Should Rollback' },
          actorId,
        ),
      ).rejects.toThrow();

      const row = await prisma.customer.findUnique({
        where: { code: failCode },
      });
      expect(row).toBeNull();
    } finally {
      await prisma.$executeRawUnsafe(
        `DROP TRIGGER IF EXISTS "${trgName}" ON "audit_logs";`,
      );
      await prisma.$executeRawUnsafe(`DROP FUNCTION IF EXISTS "${fnName}"();`);
    }
  });
});
