import { ConflictException } from '@nestjs/common';
import {
  CarrierBookingStatus,
  CarrierType,
  PrismaClient,
  TransportMode,
} from '@prisma/client';
import { randomUUID } from 'node:crypto';
import { PrismaService } from '../database/prisma.service.js';
import { CarriersService } from './carriers.service.js';

const testDbUrl = process.env.TEST_DATABASE_URL;

describe.skipIf(!testDbUrl)('Carriers PostgreSQL Integration', () => {
  let prisma: PrismaClient;
  let prisma2: PrismaClient;
  let service: CarriersService;
  let service2: CarriersService;

  const runSuffix = randomUUID().slice(0, 6).toUpperCase();
  let actorId: string;
  let currencyId: string;
  let countryId: string;
  let customerId: string;

  const createdCarrierIds: string[] = [];
  const createdCarrierBookingIds: string[] = [];
  const createdJobIds: string[] = [];
  const createdBookingIds: string[] = [];
  const createdQuotationVersionIds: string[] = [];
  const createdQuotationIds: string[] = [];
  const createdEnquiryIds: string[] = [];
  let createdCustomerId: string | null = null;
  let createdCountryId: string | null = null;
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

    service = new CarriersService(prisma as unknown as PrismaService);
    service2 = new CarriersService(prisma2 as unknown as PrismaService);

    const existingUser = await prisma.user.findFirst({ select: { id: true } });
    if (!existingUser) {
      throw new Error('Expected at least one seeded user in test database');
    }
    actorId = existingUser.id;

    const existingCurrency = await prisma.currency.findFirst({
      where: { isActive: true },
      select: { id: true },
    });
    if (existingCurrency) {
      currencyId = existingCurrency.id;
    } else {
      const curr = await prisma.currency.create({
        data: {
          code: `R${runSuffix.slice(0, 2)}`,
          name: 'Carrier Test Currency',
          symbol: '$',
          decimalPlaces: 2,
          isActive: true,
        },
      });
      currencyId = curr.id;
      createdCurrencyId = curr.id;
    }

    const existingCountry = await prisma.country.findFirst({
      where: { isActive: true },
      select: { id: true },
    });
    if (existingCountry) {
      countryId = existingCountry.id;
    } else {
      const c = await prisma.country.create({
        data: {
          code: runSuffix.slice(0, 2),
          name: `Carrier Country ${runSuffix}`,
          isActive: true,
        },
      });
      countryId = c.id;
      createdCountryId = c.id;
    }

    const existingCustomer = await prisma.customer.findFirst({
      select: { id: true },
    });
    if (existingCustomer) {
      customerId = existingCustomer.id;
    } else {
      const cust = await prisma.customer.create({
        data: {
          code: `CCR-${runSuffix}`,
          name: `Carrier Customer ${runSuffix}`,
          countryId,
          isActive: true,
        },
      });
      customerId = cust.id;
      createdCustomerId = cust.id;
    }
  });

  afterAll(async () => {
    await prisma.auditLog.deleteMany({
      where: {
        module: 'CARRIERS',
        OR: createdCarrierIds.map((id) => ({
          description: { contains: id },
        })),
      },
    });
    if (createdCarrierBookingIds.length > 0) {
      await prisma.carrierBooking.deleteMany({
        where: { id: { in: createdCarrierBookingIds } },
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
    if (createdEnquiryIds.length > 0) {
      await prisma.salesEnquiry.deleteMany({
        where: { id: { in: createdEnquiryIds } },
      });
    }
    if (createdCarrierIds.length > 0) {
      await prisma.carrier.deleteMany({
        where: { id: { in: createdCarrierIds } },
      });
    }
    if (createdCustomerId) {
      await prisma.customer.delete({ where: { id: createdCustomerId } });
    }
    if (createdCountryId) {
      await prisma.country.delete({ where: { id: createdCountryId } });
    }
    if (createdCurrencyId) {
      await prisma.currency.delete({ where: { id: createdCurrencyId } });
    }
    await prisma.$disconnect();
    await prisma2.$disconnect();
  });

  it('persists carrier, normalizes code, filters by carrierType, and writes audit log', async () => {
    const code = `MAEU-${runSuffix}`;
    const created = await service.createCarrier(
      {
        code: ` ${code.toLowerCase()} `,
        name: 'Maersk Line',
        carrierType: CarrierType.OCEAN,
        scacOrIataCode: ' maeu ',
        contactEmail: ' ops@maersk.example ',
      },
      actorId,
    );
    createdCarrierIds.push(created.id);

    expect(created.code).toBe(code);
    expect(created.scacOrIataCode).toBe('MAEU');
    expect(created.contactEmail).toBe('ops@maersk.example');

    await expect(
      service.createCarrier(
        { code: code.toLowerCase(), name: 'Dup', carrierType: CarrierType.OCEAN },
        actorId,
      ),
    ).rejects.toThrow(ConflictException);

    const list = await service.listCarriers({
      page: 1,
      limit: 10,
      isActive: true,
      carrierType: CarrierType.OCEAN,
      search: code,
    });
    expect(list.data.some((row) => row.id === created.id)).toBe(true);

    const auditLogs = await prisma.auditLog.findMany({
      where: {
        module: 'CARRIERS',
        description: { contains: created.id },
      },
    });
    expect(auditLogs).toHaveLength(1);
  });

  it('blocks deactivation when BOOKED/CONFIRMED booking exists, allows when CANCELLED', async () => {
    const carrier = await service.createCarrier(
      {
        code: `EK-${runSuffix}`,
        name: 'Emirates SkyCargo',
        carrierType: CarrierType.AIR,
      },
      actorId,
    );
    createdCarrierIds.push(carrier.id);

    const enquiry = await prisma.salesEnquiry.create({
      data: {
        enquiryNo: `ENQ-CR-${runSuffix}`,
        customerId,
        mode: TransportMode.AIR,
        createdById: actorId,
      },
    });
    createdEnquiryIds.push(enquiry.id);

    const quotation = await prisma.quotation.create({
      data: {
        quotationNo: `QTN-CR-${runSuffix}`,
        enquiryId: enquiry.id,
        customerId,
        createdById: actorId,
      },
    });
    createdQuotationIds.push(quotation.id);

    const qv = await prisma.quotationVersion.create({
      data: {
        quotationId: quotation.id,
        versionNo: 1,
        currencyId,
        exchangeRateSnapshot: 1,
        subtotal: 120,
        taxTotal: 0,
        totalAmount: 120,
        validUntil: new Date('2030-01-01T00:00:00Z'),
        createdById: actorId,
      },
    });
    createdQuotationVersionIds.push(qv.id);

    const booking = await prisma.booking.create({
      data: {
        bookingNo: `BKG-CR-${runSuffix}`,
        quotationVersionId: qv.id,
        customerId,
        mode: TransportMode.AIR,
        createdById: actorId,
      },
    });
    createdBookingIds.push(booking.id);

    const job = await prisma.job.create({
      data: {
        jobNo: `JOB-CR-${runSuffix}`,
        bookingId: booking.id,
        customerId,
        mode: TransportMode.AIR,
        currencyId,
        exchangeRateSnapshot: 1,
        budgetRevenueTotal: 120,
        budgetCostTotal: 100,
        createdById: actorId,
      },
    });
    createdJobIds.push(job.id);

    const cb = await prisma.carrierBooking.create({
      data: {
        jobId: job.id,
        carrierId: carrier.id,
        carrierBookingRef: `CB-${runSuffix}`,
        committedCost: 500,
        currencyId,
        exchangeRateSnapshot: 1,
        status: CarrierBookingStatus.BOOKED,
        createdById: actorId,
      },
    });
    createdCarrierBookingIds.push(cb.id);

    await expect(service.deactivateCarrier(carrier.id, actorId)).rejects.toThrow(
      ConflictException,
    );

    await prisma.carrierBooking.update({
      where: { id: cb.id },
      data: { status: CarrierBookingStatus.CONFIRMED },
    });
    await expect(service.deactivateCarrier(carrier.id, actorId)).rejects.toThrow(
      ConflictException,
    );

    const deactivatedLogsBefore = await prisma.auditLog.findMany({
      where: {
        module: 'CARRIERS',
        action: 'CARRIER_DEACTIVATED',
        description: { contains: carrier.id },
      },
    });
    expect(deactivatedLogsBefore).toHaveLength(0);

    await prisma.carrierBooking.update({
      where: { id: cb.id },
      data: { status: CarrierBookingStatus.CANCELLED },
    });

    const deactivated = await service.deactivateCarrier(carrier.id, actorId);
    expect(deactivated.isActive).toBe(false);

    await expect(
      service.updateCarrier(carrier.id, { name: 'Should Fail' }, actorId),
    ).rejects.toThrow(ConflictException);
    await expect(service.deactivateCarrier(carrier.id, actorId)).rejects.toThrow(
      ConflictException,
    );

    const logsAfterInactiveOps = await prisma.auditLog.findMany({
      where: {
        module: 'CARRIERS',
        description: { contains: carrier.id },
      },
    });
    expect(logsAfterInactiveOps).toHaveLength(2);
  });

  it('proves deterministic 2-connection FOR UPDATE lock contention via pg_stat_activity', async () => {
    const carrier = await service.createCarrier(
      {
        code: `MSC-${runSuffix}`,
        name: 'MSC Mediterranean',
        carrierType: CarrierType.OCEAN,
      },
      actorId,
    );
    createdCarrierIds.push(carrier.id);

    // Scenario A: Connection 1 holds FOR UPDATE; Connection 2 update blocks until commit
    let releaseHolder: (() => void) | undefined;
    let sawLockWait = false;
    let updateSettled = false;

    const holderReady = new Promise<void>((resolve) => {
      const waitHold = new Promise<void>((res) => {
        releaseHolder = res;
      });
      prisma
        .$transaction(async (tx) => {
          await tx.$queryRaw`
            SELECT id FROM carriers WHERE id = ${carrier.id}::uuid FOR UPDATE
          `;
          resolve();
          await waitHold;
        })
        .catch(() => {});
    });

    let updatePromise!: Promise<unknown>;
    try {
      await holderReady;
      updatePromise = service2
        .updateCarrier(carrier.id, { name: 'MSC Updated' }, actorId)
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
            AND query ILIKE '%FROM carriers%'
            AND pid <> pg_backend_pid()
        `;
        if (waits.length > 0) {
          sawLockWait = true;
          break;
        }
        await new Promise((r) => setTimeout(r, 25));
      }

      expect(sawLockWait).toBe(true);
      expect(updateSettled).toBe(false);
    } finally {
      releaseHolder?.();
    }

    await updatePromise;
    const afterUpdate = await prisma.carrier.findUniqueOrThrow({
      where: { id: carrier.id },
    });
    expect(afterUpdate.name).toBe('MSC Updated');
    expect(afterUpdate.isActive).toBe(true);

    // Scenario B: Connection 1 holds FOR UPDATE and deactivates; Connection 2 deactivate waits and rejects
    let releaseDeactHolder: (() => void) | undefined;
    let sawDeactLockWait = false;
    let deactSettled = false;

    const deactHolderReady = new Promise<void>((resolve) => {
      const waitHold = new Promise<void>((res) => {
        releaseDeactHolder = res;
      });
      prisma
        .$transaction(async (tx) => {
          await tx.$queryRaw`
            SELECT id FROM carriers WHERE id = ${carrier.id}::uuid FOR UPDATE
          `;
          resolve();
          await waitHold;
          await tx.carrier.update({
            where: { id: carrier.id },
            data: { isActive: false },
          });
        })
        .catch(() => {});
    });

    let competingDeactPromise!: Promise<unknown>;
    try {
      await deactHolderReady;
      competingDeactPromise = service2
        .deactivateCarrier(carrier.id, actorId)
        .finally(() => {
          deactSettled = true;
        });

      for (let i = 0; i < 40; i += 1) {
        const waits = await prisma.$queryRaw<Array<{ pid: number }>>`
          SELECT pid
          FROM pg_stat_activity
          WHERE datname = current_database()
            AND wait_event_type = 'Lock'
            AND state = 'active'
            AND query ILIKE '%FROM carriers%'
            AND pid <> pg_backend_pid()
        `;
        if (waits.length > 0) {
          sawDeactLockWait = true;
          break;
        }
        await new Promise((r) => setTimeout(r, 25));
      }

      expect(sawDeactLockWait).toBe(true);
      expect(deactSettled).toBe(false);
    } finally {
      releaseDeactHolder?.();
    }

    await expect(competingDeactPromise).rejects.toThrow(ConflictException);
    const finalRow = await prisma.carrier.findUniqueOrThrow({
      where: { id: carrier.id },
    });
    expect(finalRow.isActive).toBe(false);
  });

  it('rolls back carrier update atomically when AuditLog insertion fails', async () => {
    const carrier = await service.createCarrier(
      {
        code: `HLAG-${runSuffix}`,
        name: 'Original Before Rollback',
        carrierType: CarrierType.OCEAN,
      },
      actorId,
    );
    createdCarrierIds.push(carrier.id);

    const fnName = `fn_test_cr_audit_fail_${runSuffix.toLowerCase()}`;
    const trgName = `trg_test_cr_audit_fail_${runSuffix.toLowerCase()}`;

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
        WHEN (NEW."user_id" = '${actorId}'::uuid AND NEW."action" = 'CARRIER_UPDATED')
        EXECUTE FUNCTION "${fnName}"();
      `);

      await expect(
        service.updateCarrier(carrier.id, { name: 'Should Roll Back' }, actorId),
      ).rejects.toThrow();

      const persisted = await prisma.carrier.findUniqueOrThrow({
        where: { id: carrier.id },
      });
      expect(persisted.name).toBe('Original Before Rollback');

      const updateLogs = await prisma.auditLog.findMany({
        where: {
          module: 'CARRIERS',
          action: 'CARRIER_UPDATED',
          description: { contains: carrier.id },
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
});
