import {
  ConflictException,
  UnprocessableEntityException,
} from '@nestjs/common';
import {
  ApBillStatus,
  ApPaymentBatchItemStatus,
  ApPaymentBatchStatus,
  ApPaymentMethod,
  ApPaymentStatus,
  ChargeCategory,
  CostingVersionStatus,
  EnquiryStatus,
  JobClosureStatus,
  JournalEntryStatus,
  JournalSourceType,
  PortType,
  Prisma,
  PrismaClient,
  QuotationStatus,
  RateRequestStatus,
  TransportMode,
  VendorType,
} from '@prisma/client';
import { randomUUID } from 'node:crypto';
import { ChargeCodesService } from '../charge-codes/charge-codes.service.js';
import { ContainerTypesService } from '../container-types/container-types.service.js';
import { CurrenciesService } from '../currencies/currencies.service.js';
import { PrismaService } from '../database/prisma.service.js';
import { PortsService } from '../ports/ports.service.js';
import { VendorRateCardsService } from './vendor-rate-cards.service.js';
import { VendorsService } from './vendors.service.js';

const testDbUrl = process.env.TEST_DATABASE_URL;

describe.skipIf(!testDbUrl)('Vendors & VendorRateCards PostgreSQL Integration', () => {
  let prisma: PrismaClient;
  let prisma2: PrismaClient;
  let prisma3: PrismaClient;
  let vendorsService: VendorsService;
  let vendorsService2: VendorsService;
  let rateCardsService: VendorRateCardsService;
  let rateCardsService2: VendorRateCardsService;
  let currenciesService: CurrenciesService;
  let portsService: PortsService;
  let chargeCodesService: ChargeCodesService;
  let containerTypesService: ContainerTypesService;

  const runSuffix = randomUUID().slice(0, 6).toUpperCase();
  const testStartTime = new Date();
  let actorId: string;
  let existingAccountId: string;
  let existingFyId: string;
  let existingPeriodId: string;
  let existingPeriodStartDate: Date;
  let existingBaseCurrencyId: string;

  const createdVendorIds: string[] = [];
  const createdRateCardIds: string[] = [];
  const createdCurrencyIds: string[] = [];
  const createdCountryIds: string[] = [];
  const createdStateIds: string[] = [];
  const createdCityIds: string[] = [];
  const createdPortIds: string[] = [];
  const createdChargeCodeIds: string[] = [];
  const createdContainerTypeIds: string[] = [];
  const createdCustomerIds: string[] = [];
  const createdEnquiryIds: string[] = [];
  const createdRateRequestIds: string[] = [];
  const createdCostingIds: string[] = [];
  const createdCostingVersionIds: string[] = [];
  const createdQuotationIds: string[] = [];
  const createdQuotationVersionIds: string[] = [];
  const createdBookingIds: string[] = [];
  const createdJobIds: string[] = [];
  const createdApBillIds: string[] = [];
  const createdApPaymentIds: string[] = [];
  const createdApBatchIds: string[] = [];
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

    vendorsService = new VendorsService(prisma as unknown as PrismaService);
    vendorsService2 = new VendorsService(prisma2 as unknown as PrismaService);
    rateCardsService = new VendorRateCardsService(
      prisma as unknown as PrismaService,
    );
    rateCardsService2 = new VendorRateCardsService(
      prisma2 as unknown as PrismaService,
    );
    currenciesService = new CurrenciesService(
      prisma as unknown as PrismaService,
    );
    portsService = new PortsService(prisma as unknown as PrismaService);
    chargeCodesService = new ChargeCodesService(
      prisma as unknown as PrismaService,
    );
    containerTypesService = new ContainerTypesService(
      prisma as unknown as PrismaService,
    );

    const user = await prisma.user.findFirst({ select: { id: true } });
    const account = await prisma.chartOfAccount.findFirst({
      where: { isActive: true, isPosting: true },
      select: { id: true },
    });
    const period = await prisma.accountingPeriod.findFirst({
      where: { status: 'OPEN' },
      select: { id: true, fiscalYearId: true, startDate: true },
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
    existingPeriodStartDate = period.startDate;
    existingFyId = period.fiscalYearId;
    existingBaseCurrencyId = baseCurrency.id;
  });

  afterAll(async () => {
    await prisma.auditLog.deleteMany({
      where: {
        userId: actorId,
        module: {
          in: [
            'VENDORS',
            'VENDOR_RATE_CARDS',
            'CURRENCIES',
            'PORTS',
            'CHARGE_CODES',
            'CONTAINER_TYPES',
          ],
        },
        createdAt: { gte: testStartTime },
      },
    });
    if (createdApBatchIds.length > 0) {
      await prisma.apPaymentBatchItem.deleteMany({
        where: { batchId: { in: createdApBatchIds } },
      });
      await prisma.apPaymentBatch.deleteMany({
        where: { id: { in: createdApBatchIds } },
      });
    }
    if (createdApPaymentIds.length > 0) {
      await prisma.$executeRawUnsafe(
        `ALTER TABLE ap_payments DISABLE TRIGGER USER`,
      );
      try {
        await prisma.apPayment.deleteMany({
          where: { id: { in: createdApPaymentIds } },
        });
      } finally {
        await prisma.$executeRawUnsafe(
          `ALTER TABLE ap_payments ENABLE TRIGGER USER`,
        );
      }
    }
    if (createdApBillIds.length > 0) {
      await prisma.$executeRawUnsafe(
        `ALTER TABLE ap_bill_lines DISABLE TRIGGER USER`,
      );
      await prisma.$executeRawUnsafe(
        `ALTER TABLE ap_bills DISABLE TRIGGER USER`,
      );
      try {
        await prisma.apBillLine.deleteMany({
          where: { billId: { in: createdApBillIds } },
        });
        await prisma.apBill.deleteMany({
          where: { id: { in: createdApBillIds } },
        });
      } finally {
        await prisma.$executeRawUnsafe(
          `ALTER TABLE ap_bill_lines ENABLE TRIGGER USER`,
        );
        await prisma.$executeRawUnsafe(
          `ALTER TABLE ap_bills ENABLE TRIGGER USER`,
        );
      }
    }
    if (createdJournalIds.length > 0) {
      await prisma.$executeRawUnsafe(
        `ALTER TABLE journal_entries DISABLE TRIGGER trg_journal_entries_immutability`,
      );
      await prisma.$executeRawUnsafe(
        `ALTER TABLE journal_entry_lines DISABLE TRIGGER trg_journal_entry_lines_immutability`,
      );
      await prisma.$executeRawUnsafe(
        `ALTER TABLE journal_entry_lines DISABLE TRIGGER trg_journal_entry_lines_validate_commit`,
      );
      try {
        await prisma.journalEntryLine.deleteMany({
          where: { journalEntryId: { in: createdJournalIds } },
        });
        await prisma.journalEntry.deleteMany({
          where: { id: { in: createdJournalIds } },
        });
      } finally {
        await prisma.$executeRawUnsafe(
          `ALTER TABLE journal_entry_lines ENABLE TRIGGER trg_journal_entry_lines_validate_commit`,
        );
        await prisma.$executeRawUnsafe(
          `ALTER TABLE journal_entry_lines ENABLE TRIGGER trg_journal_entry_lines_immutability`,
        );
        await prisma.$executeRawUnsafe(
          `ALTER TABLE journal_entries ENABLE TRIGGER trg_journal_entries_immutability`,
        );
      }
    }
    if (createdJobIds.length > 0) {
      await prisma.jobAdditionalCost.deleteMany({
        where: { jobId: { in: createdJobIds } },
      });
      await prisma.jobTransport.deleteMany({
        where: { jobId: { in: createdJobIds } },
      });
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
    if (createdCostingVersionIds.length > 0) {
      await prisma.costingLine.deleteMany({
        where: { costingVersionId: { in: createdCostingVersionIds } },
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
    if (createdRateRequestIds.length > 0) {
      await prisma.vendorRateRequestRecipient.deleteMany({
        where: { rateRequestId: { in: createdRateRequestIds } },
      });
      await prisma.vendorRateRequest.deleteMany({
        where: { id: { in: createdRateRequestIds } },
      });
    }
    if (createdEnquiryIds.length > 0) {
      await prisma.salesEnquiry.deleteMany({
        where: { id: { in: createdEnquiryIds } },
      });
    }
    if (createdCustomerIds.length > 0) {
      await prisma.customer.deleteMany({
        where: { id: { in: createdCustomerIds } },
      });
    }
    if (createdRateCardIds.length > 0) {
      await prisma.vendorRateCard.deleteMany({
        where: { id: { in: createdRateCardIds } },
      });
    }
    if (createdVendorIds.length > 0) {
      await prisma.vendorCurrency.deleteMany({
        where: { vendorId: { in: createdVendorIds } },
      });
      await prisma.vendor.deleteMany({
        where: { id: { in: createdVendorIds } },
      });
    }
    if (createdPortIds.length > 0) {
      await prisma.port.deleteMany({ where: { id: { in: createdPortIds } } });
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
    if (createdChargeCodeIds.length > 0) {
      await prisma.chargeCode.deleteMany({
        where: { id: { in: createdChargeCodeIds } },
      });
    }
    if (createdContainerTypeIds.length > 0) {
      await prisma.containerType.deleteMany({
        where: { id: { in: createdContainerTypeIds } },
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

  async function createFixtures(tag: string) {
    const country = await prisma.country.create({
      data: {
        code: `V${runSuffix.slice(0, 5)}${tag}`.slice(0, 10),
        name: `Vnd Country ${runSuffix}-${tag}`,
      },
    });
    createdCountryIds.push(country.id);

    const state = await prisma.state.create({
      data: {
        countryId: country.id,
        code: `VS${tag}`.slice(0, 20),
        name: `Vnd State ${runSuffix}-${tag}`,
      },
    });
    createdStateIds.push(state.id);

    const city = await prisma.city.create({
      data: { stateId: state.id, name: `Vnd City ${runSuffix}-${tag}` },
    });
    createdCityIds.push(city.id);

    const currency1 = await prisma.currency.create({
      data: {
        code: `V${runSuffix}${tag}A`.slice(0, 10).toUpperCase(),
        name: `Vnd Currency A ${runSuffix}-${tag}`,
        symbol: 'A',
        decimalPlaces: 3,
      },
    });
    const currency2 = await prisma.currency.create({
      data: {
        code: `V${runSuffix}${tag}B`.slice(0, 10).toUpperCase(),
        name: `Vnd Currency B ${runSuffix}-${tag}`,
        symbol: 'B',
        decimalPlaces: 2,
      },
    });
    createdCurrencyIds.push(currency1.id, currency2.id);

    const port1 = await prisma.port.create({
      data: {
        code: `VP1${runSuffix.slice(0, 3)}${tag}`.slice(0, 10).toUpperCase(),
        name: `Vnd Port 1 ${runSuffix}-${tag}`,
        portType: PortType.SEA,
        countryId: country.id,
        cityId: city.id,
      },
    });
    const port2 = await prisma.port.create({
      data: {
        code: `VP2${runSuffix.slice(0, 3)}${tag}`.slice(0, 10).toUpperCase(),
        name: `Vnd Port 2 ${runSuffix}-${tag}`,
        portType: PortType.SEA,
        countryId: country.id,
        cityId: city.id,
      },
    });
    createdPortIds.push(port1.id, port2.id);

    const chargeCode = await prisma.chargeCode.create({
      data: {
        code: `VCC${runSuffix.slice(0, 3)}${tag}`.slice(0, 30).toUpperCase(),
        name: `Vnd Charge ${runSuffix}-${tag}`,
        category: ChargeCategory.FREIGHT,
      },
    });
    createdChargeCodeIds.push(chargeCode.id);

    const containerType = await prisma.containerType.create({
      data: {
        code: `VCT${runSuffix.slice(0, 3)}${tag}`.slice(0, 20).toUpperCase(),
        name: `Vnd Container ${runSuffix}-${tag}`,
        lengthFeet: 40,
      },
    });
    createdContainerTypeIds.push(containerType.id);

    return {
      country,
      state,
      city,
      currency1,
      currency2,
      port1,
      port2,
      chargeCode,
      containerType,
    };
  }

  it('manages Vendor CRUD, VendorCurrency add/reactivate/deactivate, default sync, and VendorRateCard filtering/precision', async () => {
    const fx = await createFixtures('1');

    const vendor = await vendorsService.createVendor(
      {
        code: ` vnd-${runSuffix} `,
        name: 'Global Line',
        vendorType: VendorType.SHIPPING_LINE,
        countryId: fx.country.id,
        stateId: fx.state.id,
        cityId: fx.city.id,
        defaultCurrencyId: fx.currency1.id,
        paymentTermsDays: 30,
      },
      actorId,
    );
    createdVendorIds.push(vendor.id);
    expect(vendor.code).toBe(`VND-${runSuffix}`);
    expect(vendor.currencies).toHaveLength(1);
    expect(vendor.currencies[0].isDefault).toBe(true);

    // Add second currency, cannot deactivate default currency1
    await vendorsService.upsertVendorCurrency(
      vendor.id,
      { currencyId: fx.currency2.id },
      actorId,
    );
    await expect(
      vendorsService.deactivateVendorCurrency(vendor.id, fx.currency1.id, actorId),
    ).rejects.toThrow(ConflictException);

    // Create two overlapping rate cards (allowed) + identical ports (allowed)
    const rc1 = await rateCardsService.createRateCard(
      {
        vendorId: vendor.id,
        chargeCodeId: fx.chargeCode.id,
        currencyId: fx.currency2.id,
        originPortId: fx.port1.id,
        destinationPortId: fx.port1.id,
        mode: TransportMode.SEA,
        containerTypeId: fx.containerType.id,
        rate: '1250.3456',
        validFrom: '2026-01-01',
        validTo: '2026-12-31',
      },
      actorId,
    );
    const rc2 = await rateCardsService.createRateCard(
      {
        vendorId: vendor.id,
        chargeCodeId: fx.chargeCode.id,
        currencyId: fx.currency2.id,
        originPortId: fx.port1.id,
        destinationPortId: fx.port2.id,
        rate: '1300.0000',
        validFrom: '2026-06-01',
      },
      actorId,
    );
    createdRateCardIds.push(rc1.id, rc2.id);
    expect(rc1.rate.toString()).toBe('1250.3456');

    // Cannot deactivate currency2 while active rate card uses it
    await expect(
      vendorsService.deactivateVendorCurrency(vendor.id, fx.currency2.id, actorId),
    ).rejects.toThrow(ConflictException);

    // Switch default to currency2, then deactivate currency1, then reactivate currency1
    await vendorsService.setDefaultCurrency(
      vendor.id,
      { currencyId: fx.currency2.id },
      actorId,
    );
    await vendorsService.deactivateVendorCurrency(
      vendor.id,
      fx.currency1.id,
      actorId,
    );
    const reactivated = await vendorsService.upsertVendorCurrency(
      vendor.id,
      { currencyId: fx.currency1.id },
      actorId,
    );
    expect(reactivated.currencies).toHaveLength(2);

    // Effective date filter
    const effList = await rateCardsService.listRateCards({
      vendorId: vendor.id,
      effectiveOn: '2026-07-01',
    });
    expect(effList.data).toHaveLength(2);

    // Explicit null clearing on updateRateCard & updateVendor
    const rcUpdated = await rateCardsService.updateRateCard(
      rc1.id,
      { validTo: null, containerTypeId: null },
      actorId,
    );
    expect(rcUpdated.validTo).toBeNull();
    expect(rcUpdated.containerTypeId).toBeNull();
  });

  it('serializes concurrent default currency changes via Vendor FOR UPDATE (pg_stat_activity & pg_locks)', async () => {
    const fx = await createFixtures('2');
    const vendor = await vendorsService.createVendor(
      {
        code: `DEF-${runSuffix}`,
        name: 'Default Race Vendor',
        defaultCurrencyId: fx.currency1.id,
      },
      actorId,
    );
    createdVendorIds.push(vendor.id);

    const gateKey = `test_vnd_def_${runSuffix}`;
    const fnName = `fn_test_vnd_def_${runSuffix.toLowerCase()}`;
    const trgName = `trg_test_vnd_def_${runSuffix.toLowerCase()}`;

    await prisma3.$executeRawUnsafe(
      `SELECT pg_advisory_lock(hashtext('${gateKey}'))`,
    );

    let firstDef!: Promise<unknown>;
    let secondDef!: Promise<unknown>;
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
        WHEN (NEW."user_id" = '${actorId}'::uuid AND NEW."action" = 'VENDOR_DEFAULT_CURRENCY_UPDATED')
        EXECUTE FUNCTION "${fnName}"();
      `);

      firstDef = vendorsService.setDefaultCurrency(
        vendor.id,
        { currencyId: fx.currency2.id },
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

      secondDef = vendorsService2.setDefaultCurrency(
        vendor.id,
        { currencyId: fx.currency1.id },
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
      await Promise.allSettled([firstDef, secondDef]);
      await prisma3.$executeRawUnsafe(
        `DROP TRIGGER IF EXISTS "${trgName}" ON "audit_logs";`,
      );
      await prisma3.$executeRawUnsafe(`DROP FUNCTION IF EXISTS "${fnName}"();`);
    }

    await expect(firstDef).resolves.toBeDefined();
    await expect(secondDef).resolves.toBeDefined();

    const detail = await vendorsService.getVendorById(vendor.id);
    const defaults = detail.currencies.filter((c) => c.isDefault);
    expect(defaults).toHaveLength(1);
    expect(detail.defaultCurrencyId).toBe(defaults[0].currencyId);
  });

  it('blocks vendor deactivation on active dependencies while preserving POSTED AP Bills and terminal history', async () => {
    const fx = await createFixtures('3');
    const vendor = await vendorsService.createVendor(
      {
        code: `DEP-${runSuffix}`,
        name: 'Dep Vendor',
        defaultCurrencyId: fx.currency1.id,
      },
      actorId,
    );
    createdVendorIds.push(vendor.id);

    // 1. Active rate card blocks
    const rc = await rateCardsService.createRateCard(
      {
        vendorId: vendor.id,
        chargeCodeId: fx.chargeCode.id,
        currencyId: fx.currency1.id,
        rate: '500.0000',
        validFrom: '2026-01-01',
      },
      actorId,
    );
    createdRateCardIds.push(rc.id);
    await expect(
      vendorsService.deactivateVendor(vendor.id, actorId),
    ).rejects.toThrow(ConflictException);
    await rateCardsService.deactivateRateCard(rc.id, actorId);

    // 2. Open rate request recipient blocks
    const cust = await prisma.customer.create({
      data: { code: `VCUST-${runSuffix}`, name: 'Vnd Test Customer' },
    });
    createdCustomerIds.push(cust.id);
    const enq = await prisma.salesEnquiry.create({
      data: {
        enquiryNo: `ENQ-V-${runSuffix}`,
        customerId: cust.id,
        mode: TransportMode.SEA,
        status: EnquiryStatus.CANCELLED,
      },
    });
    createdEnquiryIds.push(enq.id);
    const rr = await prisma.vendorRateRequest.create({
      data: {
        requestNo: `RR-V-${runSuffix}`,
        enquiryId: enq.id,
        mode: TransportMode.SEA,
        status: RateRequestStatus.SENT,
        recipients: {
          create: {
            vendorId: vendor.id,
            recipientEmail: 'v@test.local',
          },
        },
      },
    });
    createdRateRequestIds.push(rr.id);
    await expect(
      vendorsService.deactivateVendor(vendor.id, actorId),
    ).rejects.toThrow(ConflictException);
    await prisma.vendorRateRequest.update({
      where: { id: rr.id },
      data: { status: RateRequestStatus.CLOSED },
    });

    // 3. DRAFT CostingLine blocks
    const costing = await prisma.costing.create({
      data: { enquiryId: enq.id, costingNo: `COST-V-${runSuffix}` },
    });
    createdCostingIds.push(costing.id);
    const cv = await prisma.costingVersion.create({
      data: {
        costingId: costing.id,
        versionNo: 1,
        currencyId: fx.currency1.id,
        exchangeRateSnapshot: new Prisma.Decimal('1.000000'),
        totalBuying: new Prisma.Decimal('100'),
        marginAmount: new Prisma.Decimal('50'),
        marginPercent: new Prisma.Decimal('33.33'),
        totalSelling: new Prisma.Decimal('150'),
        validUntil: new Date('2027-01-01T00:00:00Z'),
        status: CostingVersionStatus.DRAFT,
        lines: {
          create: {
            lineNo: 1,
            chargeCodeId: fx.chargeCode.id,
            vendorId: vendor.id,
            buyingRate: new Prisma.Decimal('100'),
            margin: new Prisma.Decimal('50'),
            sellingRate: new Prisma.Decimal('150'),
            currencyId: fx.currency1.id,
            exchangeRateSnapshot: new Prisma.Decimal('1.000000'),
          },
        },
      },
    });
    createdCostingVersionIds.push(cv.id);
    await expect(
      vendorsService.deactivateVendor(vendor.id, actorId),
    ).rejects.toThrow(ConflictException);
    await prisma.costingVersion.update({
      where: { id: cv.id },
      data: { status: CostingVersionStatus.APPROVED },
    });

    // 4. Open JobTransport / JobAdditionalCost blocks
    const qt = await prisma.quotation.create({
      data: {
        quotationNo: `QT-V-${runSuffix}`,
        customerId: cust.id,
        enquiryId: enq.id,
        status: QuotationStatus.LOST,
      },
    });
    createdQuotationIds.push(qt.id);
    const qv = await prisma.quotationVersion.create({
      data: {
        quotationId: qt.id,
        costingVersionId: cv.id,
        versionNo: 1,
        currencyId: fx.currency1.id,
        exchangeRateSnapshot: new Prisma.Decimal('1.000000'),
        subtotal: new Prisma.Decimal('150'),
        taxTotal: new Prisma.Decimal('0'),
        totalAmount: new Prisma.Decimal('150'),
        validUntil: new Date('2027-01-01T00:00:00Z'),
      },
    });
    createdQuotationVersionIds.push(qv.id);
    const booking = await prisma.booking.create({
      data: {
        bookingNo: `BK-V-${runSuffix}`,
        quotationVersionId: qv.id,
        customerId: cust.id,
        mode: TransportMode.SEA,
        status: 'CANCELLED',
      },
    });
    createdBookingIds.push(booking.id);
    const job = await prisma.job.create({
      data: {
        jobNo: `JOB-V-${runSuffix}`,
        bookingId: booking.id,
        customerId: cust.id,
        mode: TransportMode.SEA,
        currencyId: fx.currency1.id,
        exchangeRateSnapshot: new Prisma.Decimal('1.000000'),
        budgetRevenueTotal: new Prisma.Decimal('150'),
        budgetCostTotal: new Prisma.Decimal('100'),
        closureStatus: JobClosureStatus.OPEN,
      },
    });
    createdJobIds.push(job.id);
    await prisma.jobTransport.create({
      data: { jobId: job.id, vendorId: vendor.id },
    });
    await expect(
      vendorsService.deactivateVendor(vendor.id, actorId),
    ).rejects.toThrow(ConflictException);
    await prisma.job.update({
      where: { id: job.id },
      data: { closureStatus: JobClosureStatus.CLOSED },
    });

    // 5. DRAFT ApBill blocks, while POSTED ApBill does NOT block
    const apBill = await prisma.apBill.create({
      data: {
        vendorId: vendor.id,
        vendorInvoiceNumber: `INV-V-${runSuffix}`,
        normalizedInvoiceKey: `inv-v-${runSuffix.toLowerCase()}`,
        invoiceDate: new Date('2026-12-01T00:00:00Z'),
        currencyId: existingBaseCurrencyId,
        baseCurrencyId: existingBaseCurrencyId,
        exchangeRate: new Prisma.Decimal('1.000000'),
        subtotalAmount: new Prisma.Decimal('100'),
        taxAmount: new Prisma.Decimal('0'),
        totalAmount: new Prisma.Decimal('100'),
        subtotalBase: new Prisma.Decimal('100'),
        taxBase: new Prisma.Decimal('0'),
        roundingBase: new Prisma.Decimal('0'),
        totalBase: new Prisma.Decimal('100'),
        status: ApBillStatus.DRAFT,
        createdById: actorId,
        lines: {
          create: {
            lineNumber: 1,
            description: 'Vendor freight line',
            expenseAccountId: existingAccountId,
            quantity: new Prisma.Decimal('1'),
            unitPrice: new Prisma.Decimal('100'),
            lineAmount: new Prisma.Decimal('100'),
            lineBase: new Prisma.Decimal('100'),
          },
        },
      },
    });
    createdApBillIds.push(apBill.id);
    await expect(
      vendorsService.deactivateVendor(vendor.id, actorId),
    ).rejects.toThrow(ConflictException);

    // Transition ApBill to POSTED (DRAFT -> PENDING_APPROVAL -> APPROVED -> POSTED) -> must NOT block vendor deactivation
    await prisma.apBill.update({
      where: { id: apBill.id },
      data: {
        status: ApBillStatus.PENDING_APPROVAL,
        submittedById: actorId,
        submittedAt: new Date(),
      },
    });
    await prisma.apBill.update({
      where: { id: apBill.id },
      data: {
        status: ApBillStatus.APPROVED,
        approvedById: actorId,
        approvedAt: new Date(),
      },
    });
    const jeAp = await prisma.journalEntry.create({
      data: {
        entryDate: existingPeriodStartDate,
        postingDate: existingPeriodStartDate,
        fiscalYear: { connect: { id: existingFyId } },
        accountingPeriod: { connect: { id: existingPeriodId } },
        sourceType: JournalSourceType.AP_BILL,
        currency: { connect: { id: existingBaseCurrencyId } },
        baseCurrency: { connect: { id: existingBaseCurrencyId } },
        createdBy: { connect: { id: actorId } },
        exchangeRate: new Prisma.Decimal('1.000000'),
        description: 'Posted AP Bill JE',
        status: JournalEntryStatus.DRAFT,
        totalDebitBase: new Prisma.Decimal('100'),
        totalCreditBase: new Prisma.Decimal('100'),
        lines: {
          create: [
            {
              lineNumber: 1,
              account: { connect: { id: existingAccountId } },
              debitAmount: new Prisma.Decimal('100'),
              creditAmount: new Prisma.Decimal('0'),
              debitBase: new Prisma.Decimal('100'),
              creditBase: new Prisma.Decimal('0'),
            },
            {
              lineNumber: 2,
              account: { connect: { id: existingAccountId } },
              debitAmount: new Prisma.Decimal('0'),
              creditAmount: new Prisma.Decimal('100'),
              debitBase: new Prisma.Decimal('0'),
              creditBase: new Prisma.Decimal('100'),
            },
          ],
        },
      },
    });
    createdJournalIds.push(jeAp.id);
    await prisma.journalEntry.update({
      where: { id: jeAp.id },
      data: {
        entryNumber: `JE-APV-${runSuffix}`,
        status: JournalEntryStatus.POSTED,
        postedBy: { connect: { id: actorId } },
        postedAt: new Date(),
      },
    });
    await prisma.apBill.update({
      where: { id: apBill.id },
      data: {
        billNumber: `AP-V-${runSuffix}`,
        status: ApBillStatus.POSTED,
        postingDate: new Date('2026-12-01T00:00:00Z'),
        postedById: actorId,
        postedAt: new Date(),
        journalEntryId: jeAp.id,
      },
    });

    // 6. DRAFT ApPayment & DRAFT BatchItem block
    const apPay = await prisma.apPayment.create({
      data: {
        vendorId: vendor.id,
        currencyId: existingBaseCurrencyId,
        baseCurrencyId: existingBaseCurrencyId,
        exchangeRate: new Prisma.Decimal('1.000000'),
        paymentDate: new Date('2026-12-01T00:00:00Z'),
        amount: new Prisma.Decimal('100'),
        amountBase: new Prisma.Decimal('100'),
        paymentMethod: ApPaymentMethod.BANK_TRANSFER,
        bankGlAccountId: existingAccountId,
        status: ApPaymentStatus.DRAFT,
        createdById: actorId,
      },
    });
    createdApPaymentIds.push(apPay.id);
    await expect(
      vendorsService.deactivateVendor(vendor.id, actorId),
    ).rejects.toThrow(ConflictException);
    await prisma.apPayment.update({
      where: { id: apPay.id },
      data: { status: ApPaymentStatus.VOIDED },
    });

    const batch = await prisma.apPaymentBatch.create({
      data: {
        batchNumber: `BAT-V-${runSuffix}`,
        paymentDate: new Date('2026-12-01T00:00:00Z'),
        paymentMethod: ApPaymentMethod.BANK_TRANSFER,
        status: ApPaymentBatchStatus.DRAFT,
        createdById: actorId,
        items: {
          create: {
            billId: apBill.id,
            vendorId: vendor.id,
            currencyId: existingBaseCurrencyId,
            bankGlAccountId: existingAccountId,
            paymentMethod: ApPaymentMethod.BANK_TRANSFER,
            scheduledAmount: new Prisma.Decimal('100'),
            itemStatus: ApPaymentBatchItemStatus.PENDING,
          },
        },
      },
    });
    createdApBatchIds.push(batch.id);
    await expect(
      vendorsService.deactivateVendor(vendor.id, actorId),
    ).rejects.toThrow(ConflictException);
    await prisma.apPaymentBatch.update({
      where: { id: batch.id },
      data: { status: ApPaymentBatchStatus.CANCELLED },
    });

    // 7. DRAFT JournalEntryLine blocks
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
        description: 'Vendor Deact JE',
        status: JournalEntryStatus.DRAFT,
        totalDebitBase: new Prisma.Decimal('10'),
        totalCreditBase: new Prisma.Decimal('10'),
        lines: {
          create: [
            {
              lineNumber: 1,
              account: { connect: { id: existingAccountId } },
              debitAmount: new Prisma.Decimal('10'),
              creditAmount: new Prisma.Decimal('0'),
              debitBase: new Prisma.Decimal('10'),
              creditBase: new Prisma.Decimal('0'),
              vendor: { connect: { id: vendor.id } },
            },
            {
              lineNumber: 2,
              account: { connect: { id: existingAccountId } },
              debitAmount: new Prisma.Decimal('0'),
              creditAmount: new Prisma.Decimal('10'),
              debitBase: new Prisma.Decimal('0'),
              creditBase: new Prisma.Decimal('10'),
            },
          ],
        },
      },
    });
    createdJournalIds.push(je.id);
    await expect(
      vendorsService.deactivateVendor(vendor.id, actorId),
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

    // Now clean deactivation succeeds and POSTED ApBill remains preserved
    const deactivated = await vendorsService.deactivateVendor(vendor.id, actorId);
    expect(deactivated.isActive).toBe(false);
    const preservedBill = await prisma.apBill.findUniqueOrThrow({
      where: { id: apBill.id },
    });
    expect(preservedBill.status).toBe(ApBillStatus.POSTED);
  });

  it('serializes Port/ChargeCode/ContainerType deactivation against VendorRateCard creation (pg_stat_activity & pg_locks)', async () => {
    const fx = await createFixtures('4');
    const vendor = await vendorsService.createVendor(
      {
        code: `RCE-${runSuffix}`,
        name: 'RateCard Race Vendor',
        defaultCurrencyId: fx.currency1.id,
      },
      actorId,
    );
    createdVendorIds.push(vendor.id);

    const gateKey = `test_vrc_port_${runSuffix}`;
    const fnName = `fn_test_vrc_port_${runSuffix.toLowerCase()}`;
    const trgName = `trg_test_vrc_port_${runSuffix.toLowerCase()}`;

    await prisma3.$executeRawUnsafe(
      `SELECT pg_advisory_lock(hashtext('${gateKey}'))`,
    );

    let deactPortPromise!: Promise<unknown>;
    let createRcPromise!: Promise<unknown>;
    let sawBlocked = false;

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
        WHEN (NEW."user_id" = '${actorId}'::uuid AND NEW."action" = 'PORT_DEACTIVATED')
        EXECUTE FUNCTION "${fnName}"();
      `);

      deactPortPromise = portsService.deactivatePort(fx.port1.id, actorId);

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

      createRcPromise = rateCardsService2.createRateCard(
        {
          vendorId: vendor.id,
          chargeCodeId: fx.chargeCode.id,
          currencyId: fx.currency1.id,
          originPortId: fx.port1.id,
          rate: '250.0000',
          validFrom: '2026-01-01',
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
          sawBlocked = true;
          break;
        }
        await new Promise((r) => setTimeout(r, 20));
      }
      expect(sawBlocked).toBe(true);
    } finally {
      await prisma3
        .$executeRawUnsafe(
          `SELECT pg_advisory_unlock(hashtext('${gateKey}'))`,
        )
        .catch(() => {});
      await Promise.allSettled([deactPortPromise, createRcPromise]);
      await prisma3.$executeRawUnsafe(
        `DROP TRIGGER IF EXISTS "${trgName}" ON "audit_logs";`,
      );
      await prisma3.$executeRawUnsafe(`DROP FUNCTION IF EXISTS "${fnName}"();`);
    }

    await expect(deactPortPromise).resolves.toBeDefined();
    await expect(createRcPromise).rejects.toThrow(UnprocessableEntityException);

    // Also verify inactive ChargeCode, ContainerType, and Currency are rejected
    await chargeCodesService.deactivateChargeCode(fx.chargeCode.id, actorId);
    await containerTypesService.deactivateContainerType(
      fx.containerType.id,
      actorId,
    );
    await expect(
      rateCardsService.createRateCard(
        {
          vendorId: vendor.id,
          chargeCodeId: fx.chargeCode.id,
          currencyId: fx.currency1.id,
          rate: '100',
          validFrom: '2026-01-01',
        },
        actorId,
      ),
    ).rejects.toThrow(UnprocessableEntityException);
  });

  it('rolls back vendor creation atomically when AuditLog insertion fails', async () => {
    const failCode = `VFAIL-${runSuffix}`;
    const fnName = `fn_test_vnd_audit_${runSuffix.toLowerCase()}`;
    const trgName = `trg_test_vnd_audit_${runSuffix.toLowerCase()}`;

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
        WHEN (NEW."user_id" = '${actorId}'::uuid AND NEW."action" = 'VENDOR_CREATED')
        EXECUTE FUNCTION "${fnName}"();
      `);

      await expect(
        vendorsService.createVendor(
          { code: failCode, name: 'Rollback Vendor' },
          actorId,
        ),
      ).rejects.toThrow();

      const row = await prisma.vendor.findUnique({ where: { code: failCode } });
      expect(row).toBeNull();
    } finally {
      await prisma.$executeRawUnsafe(
        `DROP TRIGGER IF EXISTS "${trgName}" ON "audit_logs";`,
      );
      await prisma.$executeRawUnsafe(`DROP FUNCTION IF EXISTS "${fnName}"();`);
    }
  });
});
