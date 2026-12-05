import {
  ConflictException,
  NotFoundException,
  UnprocessableEntityException,
} from '@nestjs/common';
import {
  BookingStatus,
  EnquiryStatus,
  JobClosureStatus,
  JobOperationalStatus,
  PortType,
  PrismaClient,
  RateRequestStatus,
  TransportMode,
} from '@prisma/client';
import { randomUUID } from 'node:crypto';
import { PrismaService } from '../database/prisma.service.js';
import { GeographyService } from '../geography/geography.service.js';
import { PortsService } from './ports.service.js';

const testDbUrl = process.env.TEST_DATABASE_URL;

describe.skipIf(!testDbUrl)('Ports PostgreSQL Integration', () => {
  let prisma: PrismaClient;
  let prisma2: PrismaClient;
  let service: PortsService;
  let service2: PortsService;
  let geographyService: GeographyService;

  const runSuffix = randomUUID().slice(0, 6).toUpperCase();
  let actorId: string;
  let currencyId: string;
  let vendorId: string;
  let customerId: string;
  let chargeCodeId: string;
  let country1Id: string;
  let country2Id: string;
  let state1Id: string;
  let state2Id: string;
  let city1Id: string;
  let city2Id: string;

  const createdPortIds: string[] = [];
  const createdRateCardIds: string[] = [];
  const createdChecklistRuleIds: string[] = [];
  const createdRateRequestIds: string[] = [];
  const createdJobIds: string[] = [];
  const createdBookingIds: string[] = [];
  const createdQuotationVersionIds: string[] = [];
  const createdQuotationIds: string[] = [];
  const createdEnquiryIds: string[] = [];
  const createdCityIds: string[] = [];
  const createdStateIds: string[] = [];
  const createdCountryIds: string[] = [];
  let createdChargeCodeId: string | null = null;
  let createdVendorId: string | null = null;
  let createdCustomerId: string | null = null;
  let createdCurrencyId: string | null = null;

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

    service = new PortsService(prisma as unknown as PrismaService);
    service2 = new PortsService(prisma2 as unknown as PrismaService);
    geographyService = new GeographyService(prisma as unknown as PrismaService);

    const existingUser = await prisma.user.findFirst({ select: { id: true } });
    if (!existingUser) {
      throw new Error('Expected at least one seeded user in test database');
    }
    actorId = existingUser.id;

    const c1 = await prisma.country.create({
      data: { code: `P1${runSuffix.slice(0, 2)}`, name: `Port Country 1 ${runSuffix}`, isActive: true },
    });
    const c2 = await prisma.country.create({
      data: { code: `P2${runSuffix.slice(0, 2)}`, name: `Port Country 2 ${runSuffix}`, isActive: true },
    });
    country1Id = c1.id;
    country2Id = c2.id;
    createdCountryIds.push(c1.id, c2.id);

    const s1 = await prisma.state.create({
      data: { countryId: c1.id, code: `S1`, name: `State 1 ${runSuffix}`, isActive: true },
    });
    const s2 = await prisma.state.create({
      data: { countryId: c2.id, code: `S2`, name: `State 2 ${runSuffix}`, isActive: true },
    });
    state1Id = s1.id;
    state2Id = s2.id;
    createdStateIds.push(s1.id, s2.id);

    const ct1 = await prisma.city.create({
      data: { stateId: s1.id, name: `City 1 ${runSuffix}`, isActive: true },
    });
    const ct2 = await prisma.city.create({
      data: { stateId: s2.id, name: `City 2 ${runSuffix}`, isActive: true },
    });
    city1Id = ct1.id;
    city2Id = ct2.id;
    createdCityIds.push(ct1.id, ct2.id);

    const existingCurrency = await prisma.currency.findFirst({
      where: { isActive: true },
      select: { id: true },
    });
    if (existingCurrency) {
      currencyId = existingCurrency.id;
    } else {
      const curr = await prisma.currency.create({
        data: {
          code: `P${runSuffix.slice(0, 2)}`,
          name: 'Port Test Currency',
          symbol: '$',
          decimalPlaces: 2,
          isActive: true,
        },
      });
      currencyId = curr.id;
      createdCurrencyId = curr.id;
    }

    const existingVendor = await prisma.vendor.findFirst({ select: { id: true } });
    if (existingVendor) {
      vendorId = existingVendor.id;
    } else {
      const v = await prisma.vendor.create({
        data: {
          code: `VP-${runSuffix}`,
          name: `Port Vendor ${runSuffix}`,
          vendorType: 'CARRIER',
          countryId: c1.id,
          isActive: true,
        },
      });
      vendorId = v.id;
      createdVendorId = v.id;
    }

    const existingCustomer = await prisma.customer.findFirst({ select: { id: true } });
    if (existingCustomer) {
      customerId = existingCustomer.id;
    } else {
      const cust = await prisma.customer.create({
        data: {
          code: `CP-${runSuffix}`,
          name: `Port Customer ${runSuffix}`,
          countryId: c1.id,
          isActive: true,
        },
      });
      customerId = cust.id;
      createdCustomerId = cust.id;
    }

    const existingChargeCode = await prisma.chargeCode.findFirst({ select: { id: true } });
    if (existingChargeCode) {
      chargeCodeId = existingChargeCode.id;
    } else {
      const cc = await prisma.chargeCode.create({
        data: {
          code: `CCP-${runSuffix}`,
          name: `Port Charge ${runSuffix}`,
          category: 'FREIGHT',
          isActive: true,
        },
      });
      chargeCodeId = cc.id;
      createdChargeCodeId = cc.id;
    }
  });

  afterAll(async () => {
    await prisma.auditLog.deleteMany({
      where: {
        module: 'MASTER_DATA',
        OR: [
          ...createdPortIds.map((id) => ({ description: { contains: id } })),
          ...createdCountryIds.map((id) => ({ description: { contains: id } })),
          ...createdCityIds.map((id) => ({ description: { contains: id } })),
        ],
      },
    });
    if (createdChecklistRuleIds.length > 0) {
      await prisma.documentChecklistRule.deleteMany({
        where: { id: { in: createdChecklistRuleIds } },
      });
    }
    if (createdRateCardIds.length > 0) {
      await prisma.vendorRateCard.deleteMany({
        where: { id: { in: createdRateCardIds } },
      });
    }
    if (createdJobIds.length > 0) {
      await prisma.job.deleteMany({ where: { id: { in: createdJobIds } } });
    }
    if (createdBookingIds.length > 0) {
      await prisma.booking.deleteMany({ where: { id: { in: createdBookingIds } } });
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
    if (createdRateRequestIds.length > 0) {
      await prisma.vendorRateRequest.deleteMany({
        where: { id: { in: createdRateRequestIds } },
      });
    }
    if (createdEnquiryIds.length > 0) {
      await prisma.salesEnquiry.deleteMany({
        where: { id: { in: createdEnquiryIds } },
      });
    }
    if (createdPortIds.length > 0) {
      await prisma.port.deleteMany({ where: { id: { in: createdPortIds } } });
    }
    if (createdChargeCodeId) {
      await prisma.chargeCode.delete({ where: { id: createdChargeCodeId } });
    }
    if (createdCustomerId) {
      await prisma.customer.delete({ where: { id: createdCustomerId } });
    }
    if (createdVendorId) {
      await prisma.vendor.delete({ where: { id: createdVendorId } });
    }
    if (createdCurrencyId) {
      await prisma.currency.delete({ where: { id: createdCurrencyId } });
    }
    if (createdCityIds.length > 0) {
      await prisma.city.deleteMany({ where: { id: { in: createdCityIds } } });
    }
    if (createdStateIds.length > 0) {
      await prisma.state.deleteMany({ where: { id: { in: createdStateIds } } });
    }
    if (createdCountryIds.length > 0) {
      await prisma.country.deleteMany({ where: { id: { in: createdCountryIds } } });
    }
    await prisma.$disconnect();
    await prisma2.$disconnect();
  });

  it('persists port with normalized code, filters, duplicate conflict, and geography validation', async () => {
    const code = `KW-${runSuffix}`;
    const created = await service.createPort(
      {
        code: ` ${code.toLowerCase()} `,
        name: 'Shuwaikh Port',
        portType: PortType.SEA,
        countryId: country1Id,
        cityId: city1Id,
      },
      actorId,
    );
    createdPortIds.push(created.id);

    expect(created.code).toBe(code);
    expect(created.countryId).toBe(country1Id);
    expect(created.cityId).toBe(city1Id);

    // Duplicate fails without adding AuditLog
    await expect(
      service.createPort(
        {
          code: code.toLowerCase(),
          name: 'Dup',
          portType: PortType.SEA,
          countryId: country1Id,
        },
        actorId,
      ),
    ).rejects.toThrow(ConflictException);

    const logs = await prisma.auditLog.findMany({
      where: { module: 'MASTER_DATA', description: { contains: created.id } },
    });
    expect(logs).toHaveLength(1);

    // City-country mismatch -> 422
    await expect(
      service.createPort(
        {
          code: `MIS-${runSuffix}`,
          name: 'Mismatch',
          portType: PortType.SEA,
          countryId: country1Id,
          cityId: city2Id,
        },
        actorId,
      ),
    ).rejects.toThrow(UnprocessableEntityException);

    // Missing country -> 404
    await expect(
      service.createPort(
        {
          code: `NF-${runSuffix}`,
          name: 'Missing Country',
          portType: PortType.SEA,
          countryId: randomUUID(),
        },
        actorId,
      ),
    ).rejects.toThrow(NotFoundException);

    const list = await service.listPorts({
      page: 1,
      limit: 10,
      isActive: true,
      portType: PortType.SEA,
      countryId: country1Id,
      cityId: city1Id,
      search: code,
    });
    expect(list.data.some((r) => r.id === created.id)).toBe(true);
  });

  it('blocks deactivation for active dependents and permits for inactive/cancelled/closed', async () => {
    const port = await service.createPort(
      {
        code: `DEP-${runSuffix}`,
        name: 'Dependency Port',
        portType: PortType.SEA,
        countryId: country1Id,
      },
      actorId,
    );
    createdPortIds.push(port.id);

    // 1. Active VendorRateCard
    const rc = await prisma.vendorRateCard.create({
      data: {
        vendorId,
        chargeCodeId,
        currencyId,
        originPortId: port.id,
        rate: 250,
        validFrom: new Date('2026-01-01T00:00:00Z'),
        isActive: true,
        createdById: actorId,
      },
    });
    createdRateCardIds.push(rc.id);
    await expect(service.deactivatePort(port.id, actorId)).rejects.toThrow(
      ConflictException,
    );
    await prisma.vendorRateCard.update({
      where: { id: rc.id },
      data: { isActive: false },
    });

    // 2. Active DocumentChecklistRule
    const rule = await prisma.documentChecklistRule.create({
      data: {
        code: `RULE-P-${runSuffix}`,
        name: 'Port Rule',
        documentType: 'BILL_OF_LADING',
        destinationPortId: port.id,
        isActive: true,
        createdById: actorId,
      },
    });
    createdChecklistRuleIds.push(rule.id);
    await expect(service.deactivatePort(port.id, actorId)).rejects.toThrow(
      ConflictException,
    );
    await prisma.documentChecklistRule.update({
      where: { id: rule.id },
      data: { isActive: false },
    });

    // 3. SalesEnquiry in OPEN
    const enq = await prisma.salesEnquiry.create({
      data: {
        enquiryNo: `ENQ-P-${runSuffix}`,
        customerId,
        mode: TransportMode.SEA,
        originPortId: port.id,
        status: EnquiryStatus.OPEN,
        createdById: actorId,
      },
    });
    createdEnquiryIds.push(enq.id);
    await expect(service.deactivatePort(port.id, actorId)).rejects.toThrow(
      ConflictException,
    );
    await prisma.salesEnquiry.update({
      where: { id: enq.id },
      data: { status: EnquiryStatus.CANCELLED },
    });

    // 4. VendorRateRequest in SENT
    const rr = await prisma.vendorRateRequest.create({
      data: {
        requestNo: `RR-P-${runSuffix}`,
        enquiryId: enq.id,
        mode: TransportMode.SEA,
        destinationPortId: port.id,
        status: RateRequestStatus.SENT,
        createdById: actorId,
      },
    });
    createdRateRequestIds.push(rr.id);
    await expect(service.deactivatePort(port.id, actorId)).rejects.toThrow(
      ConflictException,
    );
    await prisma.vendorRateRequest.update({
      where: { id: rr.id },
      data: { status: RateRequestStatus.CLOSED },
    });

    // 5. Booking in CONFIRMED + 6. Open Job
    const qtn = await prisma.quotation.create({
      data: {
        quotationNo: `QTN-P-${runSuffix}`,
        enquiryId: enq.id,
        customerId,
        createdById: actorId,
      },
    });
    createdQuotationIds.push(qtn.id);
    const qv = await prisma.quotationVersion.create({
      data: {
        quotationId: qtn.id,
        versionNo: 1,
        currencyId,
        exchangeRateSnapshot: 1,
        subtotal: 100,
        taxTotal: 0,
        totalAmount: 100,
        validUntil: new Date('2030-01-01T00:00:00Z'),
        createdById: actorId,
      },
    });
    createdQuotationVersionIds.push(qv.id);
    const bkg = await prisma.booking.create({
      data: {
        bookingNo: `BKG-P-${runSuffix}`,
        quotationVersionId: qv.id,
        customerId,
        mode: TransportMode.SEA,
        originPortId: port.id,
        status: BookingStatus.CONFIRMED,
        createdById: actorId,
      },
    });
    createdBookingIds.push(bkg.id);
    await expect(service.deactivatePort(port.id, actorId)).rejects.toThrow(
      ConflictException,
    );
    await prisma.booking.update({
      where: { id: bkg.id },
      data: { status: BookingStatus.CANCELLED },
    });

    const job = await prisma.job.create({
      data: {
        jobNo: `JOB-P-${runSuffix}`,
        bookingId: bkg.id,
        customerId,
        mode: TransportMode.SEA,
        destinationPortId: port.id,
        currencyId,
        exchangeRateSnapshot: 1,
        budgetRevenueTotal: 100,
        budgetCostTotal: 80,
        operationalStatus: JobOperationalStatus.IN_TRANSIT,
        closureStatus: JobClosureStatus.OPEN,
        createdById: actorId,
      },
    });
    createdJobIds.push(job.id);
    await expect(service.deactivatePort(port.id, actorId)).rejects.toThrow(
      ConflictException,
    );

    const deactLogsBefore = await prisma.auditLog.findMany({
      where: {
        module: 'MASTER_DATA',
        action: 'PORT_DEACTIVATED',
        description: { contains: port.id },
      },
    });
    expect(deactLogsBefore).toHaveLength(0);

    await prisma.job.update({
      where: { id: job.id },
      data: { closureStatus: JobClosureStatus.CLOSED },
    });

    const deactivated = await service.deactivatePort(port.id, actorId);
    expect(deactivated.isActive).toBe(false);
  });

  it('serializes Port creation vs Country/City FOR UPDATE and Port update vs deactivate via pg_stat_activity', async () => {
    // 1. Country FOR UPDATE blocks Port creation (FOR SHARE on countries)
    const cRace = await prisma.country.create({
      data: { code: `RC${runSuffix.slice(0, 2)}`, name: `Race Country ${runSuffix}`, isActive: true },
    });
    createdCountryIds.push(cRace.id);

    let releaseCountryHolder: (() => void) | undefined;
    let sawCountryLock = false;
    let createSettled = false;

    const countryHolderReady = new Promise<void>((resolve) => {
      const waitHold = new Promise<void>((res) => {
        releaseCountryHolder = res;
      });
      prisma
        .$transaction(async (tx) => {
          await tx.$queryRaw`
            SELECT id FROM countries WHERE id = ${cRace.id}::uuid FOR UPDATE
          `;
          resolve();
          await waitHold;
          await tx.country.update({
            where: { id: cRace.id },
            data: { isActive: false },
          });
        })
        .catch(() => {});
    });

    let blockedPortCreate!: Promise<unknown>;
    try {
      await countryHolderReady;
      blockedPortCreate = service2
        .createPort(
          {
            code: `CR-${runSuffix}`,
            name: 'Blocked By Country Deact',
            portType: PortType.SEA,
            countryId: cRace.id,
          },
          actorId,
        )
        .finally(() => {
          createSettled = true;
        });

      for (let i = 0; i < 40; i += 1) {
        const waits = await prisma.$queryRaw<Array<{ pid: number }>>`
          SELECT pid
          FROM pg_stat_activity
          WHERE datname = current_database()
            AND wait_event_type = 'Lock'
            AND state = 'active'
            AND query ILIKE '%FROM countries%'
            AND pid <> pg_backend_pid()
        `;
        if (waits.length > 0) {
          sawCountryLock = true;
          break;
        }
        await new Promise((r) => setTimeout(r, 25));
      }
      expect(sawCountryLock).toBe(true);
      expect(createSettled).toBe(false);
    } finally {
      releaseCountryHolder?.();
    }

    await expect(blockedPortCreate).rejects.toThrow(ConflictException);

    // 2. City FOR UPDATE blocks Port creation (FOR SHARE on cities)
    const ctRace = await prisma.city.create({
      data: { stateId: state1Id, name: `Race City ${runSuffix}`, isActive: true },
    });
    createdCityIds.push(ctRace.id);

    let releaseCityHolder: (() => void) | undefined;
    let sawCityLock = false;
    let cityCreateSettled = false;

    const cityHolderReady = new Promise<void>((resolve) => {
      const waitHold = new Promise<void>((res) => {
        releaseCityHolder = res;
      });
      prisma
        .$transaction(async (tx) => {
          await tx.$queryRaw`
            SELECT id FROM cities WHERE id = ${ctRace.id}::uuid FOR UPDATE
          `;
          resolve();
          await waitHold;
          await tx.city.update({
            where: { id: ctRace.id },
            data: { isActive: false },
          });
        })
        .catch(() => {});
    });

    let blockedCityPortCreate!: Promise<unknown>;
    try {
      await cityHolderReady;
      blockedCityPortCreate = service2
        .createPort(
          {
            code: `CT-${runSuffix}`,
            name: 'Blocked By City Deact',
            portType: PortType.INLAND,
            countryId: country1Id,
            cityId: ctRace.id,
          },
          actorId,
        )
        .finally(() => {
          cityCreateSettled = true;
        });

      for (let i = 0; i < 40; i += 1) {
        const waits = await prisma.$queryRaw<Array<{ pid: number }>>`
          SELECT pid
          FROM pg_stat_activity
          WHERE datname = current_database()
            AND wait_event_type = 'Lock'
            AND state = 'active'
            AND query ILIKE '%FROM cities%'
            AND pid <> pg_backend_pid()
        `;
        if (waits.length > 0) {
          sawCityLock = true;
          break;
        }
        await new Promise((r) => setTimeout(r, 25));
      }
      expect(sawCityLock).toBe(true);
      expect(cityCreateSettled).toBe(false);
    } finally {
      releaseCityHolder?.();
    }

    await expect(blockedCityPortCreate).rejects.toThrow(ConflictException);

    // 3. Port FOR UPDATE blocks concurrent updatePort, then succeeds on release
    const port = await service.createPort(
      {
        code: `LK-${runSuffix}`,
        name: 'Lock Port',
        portType: PortType.AIR,
        countryId: country1Id,
      },
      actorId,
    );
    createdPortIds.push(port.id);

    // GeographyService.deactivateCountry should also block while active Port exists
    await expect(
      geographyService.deactivateCountry(country1Id, actorId),
    ).rejects.toThrow(ConflictException);

    let releasePortHolder: (() => void) | undefined;
    let sawPortLock = false;
    let updateSettled = false;

    const portHolderReady = new Promise<void>((resolve) => {
      const waitHold = new Promise<void>((res) => {
        releasePortHolder = res;
      });
      prisma
        .$transaction(async (tx) => {
          await tx.$queryRaw`
            SELECT id FROM ports WHERE id = ${port.id}::uuid FOR UPDATE
          `;
          resolve();
          await waitHold;
        })
        .catch(() => {});
    });

    let updatePromise!: Promise<unknown>;
    try {
      await portHolderReady;
      updatePromise = service2
        .updatePort(port.id, { name: 'Updated After Lock' }, actorId)
        .finally(() => {
          updateSettled = true;
        });

      for (let i = 0; i < 40; i += 1) {
        const waits = await prisma.$queryRaw<Array<{ pid: number }>>`
          SELECT pid
          FROM pg_stat_activity
          WHERE datname = current_database()
            AND wait_event_type = 'Lock'
            AND state = 'active'
            AND query ILIKE '%FROM ports%'
            AND pid <> pg_backend_pid()
        `;
        if (waits.length > 0) {
          sawPortLock = true;
          break;
        }
        await new Promise((r) => setTimeout(r, 25));
      }
      expect(sawPortLock).toBe(true);
      expect(updateSettled).toBe(false);
    } finally {
      releasePortHolder?.();
    }

    await updatePromise;
    const persisted = await prisma.port.findUniqueOrThrow({ where: { id: port.id } });
    expect(persisted.name).toBe('Updated After Lock');
  });

  it('rolls back port update atomically when AuditLog insertion fails', async () => {
    const port = await service.createPort(
      {
        code: `RB-${runSuffix}`,
        name: 'Original Port Name',
        portType: PortType.SEA,
        countryId: country1Id,
      },
      actorId,
    );
    createdPortIds.push(port.id);

    const fnName = `fn_test_port_audit_fail_${runSuffix.toLowerCase()}`;
    const trgName = `trg_test_port_audit_fail_${runSuffix.toLowerCase()}`;

    try {
      await prisma.$executeRawUnsafe(`
        CREATE OR REPLACE FUNCTION "${fnName}"()
        RETURNS TRIGGER
        LANGUAGE plpgsql
        AS $$
        BEGIN
          RAISE EXCEPTION 'Simulated audit failure' USING ERRCODE = 'P0001';
        END;
        $$;
      `);
      await prisma.$executeRawUnsafe(`
        CREATE TRIGGER "${trgName}"
        BEFORE INSERT ON "audit_logs"
        FOR EACH ROW
        WHEN (NEW."user_id" = '${actorId}'::uuid AND NEW."action" = 'PORT_UPDATED')
        EXECUTE FUNCTION "${fnName}"();
      `);

      await expect(
        service.updatePort(port.id, { name: 'Should Roll Back' }, actorId),
      ).rejects.toThrow();

      const persisted = await prisma.port.findUniqueOrThrow({
        where: { id: port.id },
      });
      expect(persisted.name).toBe('Original Port Name');

      const updateLogs = await prisma.auditLog.findMany({
        where: {
          module: 'MASTER_DATA',
          action: 'PORT_UPDATED',
          description: { contains: port.id },
        },
      });
      expect(updateLogs).toHaveLength(0);
    } finally {
      await prisma.$executeRawUnsafe(
        `DROP TRIGGER IF EXISTS "${trgName}" ON "audit_logs";`,
      );
      await prisma.$executeRawUnsafe(`DROP FUNCTION IF EXISTS "${fnName}"();`);
    }
  });

  it('clears cityId with explicit null without losing fields and detects stale geography pre-read', async () => {
    const port = await service.createPort(
      {
        code: `NL-${runSuffix}`,
        name: 'Nullable City Port',
        portType: PortType.INLAND,
        countryId: country1Id,
        cityId: city1Id,
      },
      actorId,
    );
    createdPortIds.push(port.id);

    const updated = await service.updatePort(port.id, { cityId: null }, actorId);
    expect(updated.cityId).toBeNull();
    expect(updated.countryId).toBe(country1Id);
    expect(updated.code).toBe(`NL-${runSuffix}`);
    expect(updated.name).toBe('Nullable City Port');
    expect(updated.portType).toBe(PortType.INLAND);

    const updateLogs = await prisma.auditLog.findMany({
      where: {
        module: 'MASTER_DATA',
        action: 'PORT_UPDATED',
        description: { contains: port.id },
      },
    });
    expect(updateLogs).toHaveLength(1);
    const parsed = JSON.parse(updateLogs[0].description) as {
      before: { cityId: string | null };
      after: { cityId: string | null };
    };
    expect(parsed.before.cityId).toBe(city1Id);
    expect(parsed.after.cityId).toBeNull();

    // Deterministic stale pre-read test:
    // Conn1 holds FOR UPDATE on country1Id; Conn2 calls updatePort({ name }) -> pre-reads cityId=null, then waits on countries FOR SHARE.
    // Conn1 updates port.city_id = city1Id and commits; Conn2 resumes, detects locked.city_id !== preRead.cityId -> ConflictException.
    let releaseHolder: (() => void) | undefined;
    let sawLock = false;

    const holderReady = new Promise<void>((resolve) => {
      const waitHold = new Promise<void>((res) => {
        releaseHolder = res;
      });
      prisma
        .$transaction(async (tx) => {
          await tx.$queryRaw`
            SELECT id FROM countries WHERE id = ${country1Id}::uuid FOR UPDATE
          `;
          resolve();
          await waitHold;
          await tx.port.update({
            where: { id: port.id },
            data: { cityId: city1Id },
          });
        })
        .catch(() => {});
    });

    let staleUpdate!: Promise<unknown>;
    try {
      await holderReady;
      staleUpdate = service2.updatePort(
        port.id,
        { name: 'Stale Name Should Fail' },
        actorId,
      );

      for (let i = 0; i < 40; i += 1) {
        const waits = await prisma.$queryRaw<Array<{ pid: number }>>`
          SELECT pid
          FROM pg_stat_activity
          WHERE datname = current_database()
            AND wait_event_type = 'Lock'
            AND state = 'active'
            AND query ILIKE '%FROM countries%'
            AND pid <> pg_backend_pid()
        `;
        if (waits.length > 0) {
          sawLock = true;
          break;
        }
        await new Promise((r) => setTimeout(r, 25));
      }
      expect(sawLock).toBe(true);
    } finally {
      releaseHolder?.();
    }

    await expect(staleUpdate).rejects.toThrow(ConflictException);
    const finalPort = await prisma.port.findUniqueOrThrow({
      where: { id: port.id },
    });
    expect(finalPort.name).toBe('Nullable City Port');
    expect(finalPort.cityId).toBe(city1Id);

    const logsAfterStale = await prisma.auditLog.findMany({
      where: {
        module: 'MASTER_DATA',
        action: 'PORT_UPDATED',
        description: { contains: port.id },
      },
    });
    expect(logsAfterStale).toHaveLength(1);
  });
});
