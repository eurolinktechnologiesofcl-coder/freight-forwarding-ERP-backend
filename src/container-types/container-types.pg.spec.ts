import { ConflictException } from '@nestjs/common';
import {
  JobClosureStatus,
  JobOperationalStatus,
  PrismaClient,
  RateRequestStatus,
  TransportMode,
} from '@prisma/client';
import { randomUUID } from 'node:crypto';
import { PrismaService } from '../database/prisma.service.js';
import { ContainerTypesService } from './container-types.service.js';

const testDbUrl = process.env.TEST_DATABASE_URL;

describe.skipIf(!testDbUrl)('ContainerTypes PostgreSQL Integration', () => {
  let prisma: PrismaClient;
  let prisma2: PrismaClient;
  let service: ContainerTypesService;
  let service2: ContainerTypesService;

  const runSuffix = randomUUID().slice(0, 6).toUpperCase();
  let actorId: string;
  let currencyId: string;
  let countryId: string;
  let vendorId: string;
  let customerId: string;
  let chargeCodeId: string;

  const createdContainerTypeIds: string[] = [];
  const createdRateCardIds: string[] = [];
  const createdRateRequestItemIds: string[] = [];
  const createdRateRequestIds: string[] = [];
  const createdJobTransportIds: string[] = [];
  const createdJobIds: string[] = [];
  const createdBookingIds: string[] = [];
  const createdQuotationVersionIds: string[] = [];
  const createdQuotationIds: string[] = [];
  const createdEnquiryIds: string[] = [];
  let createdChargeCodeId: string | null = null;
  let createdVendorId: string | null = null;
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

    service = new ContainerTypesService(prisma as unknown as PrismaService);
    service2 = new ContainerTypesService(prisma2 as unknown as PrismaService);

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
          code: `C${runSuffix.slice(0, 2)}`,
          name: 'Container Test Currency',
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
          name: `CT Country ${runSuffix}`,
          isActive: true,
        },
      });
      countryId = c.id;
      createdCountryId = c.id;
    }

    const existingVendor = await prisma.vendor.findFirst({ select: { id: true } });
    if (existingVendor) {
      vendorId = existingVendor.id;
    } else {
      const v = await prisma.vendor.create({
        data: {
          code: `VCT-${runSuffix}`,
          name: `CT Vendor ${runSuffix}`,
          vendorType: 'CARRIER',
          countryId,
          isActive: true,
        },
      });
      vendorId = v.id;
      createdVendorId = v.id;
    }

    const existingCustomer = await prisma.customer.findFirst({
      select: { id: true },
    });
    if (existingCustomer) {
      customerId = existingCustomer.id;
    } else {
      const cust = await prisma.customer.create({
        data: {
          code: `CCT-${runSuffix}`,
          name: `CT Customer ${runSuffix}`,
          countryId,
          isActive: true,
        },
      });
      customerId = cust.id;
      createdCustomerId = cust.id;
    }

    const existingChargeCode = await prisma.chargeCode.findFirst({
      select: { id: true },
    });
    if (existingChargeCode) {
      chargeCodeId = existingChargeCode.id;
    } else {
      const cc = await prisma.chargeCode.create({
        data: {
          code: `CC-${runSuffix}`,
          name: `CT Charge ${runSuffix}`,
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
        OR: createdContainerTypeIds.map((id) => ({
          description: { contains: id },
        })),
      },
    });
    if (createdJobTransportIds.length > 0) {
      await prisma.jobTransport.deleteMany({
        where: { id: { in: createdJobTransportIds } },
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
    if (createdRateRequestItemIds.length > 0) {
      await prisma.vendorRateRequestItem.deleteMany({
        where: { id: { in: createdRateRequestItemIds } },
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
    if (createdRateCardIds.length > 0) {
      await prisma.vendorRateCard.deleteMany({
        where: { id: { in: createdRateCardIds } },
      });
    }
    if (createdContainerTypeIds.length > 0) {
      await prisma.containerType.deleteMany({
        where: { id: { in: createdContainerTypeIds } },
      });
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
    if (createdCountryId) {
      await prisma.country.delete({ where: { id: createdCountryId } });
    }
    if (createdCurrencyId) {
      await prisma.currency.delete({ where: { id: createdCurrencyId } });
    }
    await prisma.$disconnect();
    await prisma2.$disconnect();
  });

  it('persists container type, normalizes code, enforces uniqueness, and writes audit log', async () => {
    const code = `40HC-${runSuffix}`;
    const created = await service.createContainerType(
      { code: ` ${code.toLowerCase()} `, name: '40ft High Cube', lengthFeet: 40 },
      actorId,
    );
    createdContainerTypeIds.push(created.id);

    expect(created.code).toBe(code);
    expect(created.lengthFeet).toBe(40);

    await expect(
      service.createContainerType(
        { code: code.toLowerCase(), name: 'Duplicate' },
        actorId,
      ),
    ).rejects.toThrow(ConflictException);

    const auditLogs = await prisma.auditLog.findMany({
      where: {
        module: 'MASTER_DATA',
        description: { contains: created.id },
      },
    });
    expect(auditLogs).toHaveLength(1);
  });

  it('blocks deactivation for active rate cards, open rate requests, and non-closed jobs; allows when closed/inactive', async () => {
    const ct = await service.createContainerType(
      { code: `20GP-${runSuffix}`, name: '20ft GP', lengthFeet: 20 },
      actorId,
    );
    createdContainerTypeIds.push(ct.id);

    const rc = await prisma.vendorRateCard.create({
      data: {
        vendorId,
        chargeCodeId,
        currencyId,
        containerTypeId: ct.id,
        rate: 500,
        validFrom: new Date('2026-01-01T00:00:00Z'),
        isActive: true,
        createdById: actorId,
      },
    });
    createdRateCardIds.push(rc.id);

    await expect(service.deactivateContainerType(ct.id, actorId)).rejects.toThrow(
      ConflictException,
    );

    await prisma.vendorRateCard.update({
      where: { id: rc.id },
      data: { isActive: false },
    });

    const enquiry = await prisma.salesEnquiry.create({
      data: {
        enquiryNo: `ENQ-CT-${runSuffix}`,
        customerId,
        mode: TransportMode.SEA,
        createdById: actorId,
      },
    });
    createdEnquiryIds.push(enquiry.id);

    const rr = await prisma.vendorRateRequest.create({
      data: {
        requestNo: `RR-CT-${runSuffix}`,
        enquiryId: enquiry.id,
        mode: TransportMode.SEA,
        status: RateRequestStatus.SENT,
        createdById: actorId,
      },
    });
    createdRateRequestIds.push(rr.id);

    const rri = await prisma.vendorRateRequestItem.create({
      data: {
        rateRequestId: rr.id,
        lineNo: 1,
        chargeCodeId,
        containerTypeId: ct.id,
      },
    });
    createdRateRequestItemIds.push(rri.id);

    await expect(service.deactivateContainerType(ct.id, actorId)).rejects.toThrow(
      ConflictException,
    );

    await prisma.vendorRateRequest.update({
      where: { id: rr.id },
      data: { status: RateRequestStatus.CLOSED },
    });

    const quotation = await prisma.quotation.create({
      data: {
        quotationNo: `QTN-CT-${runSuffix}`,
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
        bookingNo: `BKG-CT-${runSuffix}`,
        quotationVersionId: qv.id,
        customerId,
        mode: TransportMode.SEA,
        createdById: actorId,
      },
    });
    createdBookingIds.push(booking.id);

    const job = await prisma.job.create({
      data: {
        jobNo: `JOB-CT-${runSuffix}`,
        bookingId: booking.id,
        customerId,
        mode: TransportMode.SEA,
        currencyId,
        exchangeRateSnapshot: 1,
        budgetRevenueTotal: 120,
        budgetCostTotal: 100,
        operationalStatus: JobOperationalStatus.IN_HANDLING,
        closureStatus: JobClosureStatus.OPEN,
        createdById: actorId,
      },
    });
    createdJobIds.push(job.id);

    const jt = await prisma.jobTransport.create({
      data: {
        jobId: job.id,
        containerTypeId: ct.id,
        createdById: actorId,
      },
    });
    createdJobTransportIds.push(jt.id);

    await expect(service.deactivateContainerType(ct.id, actorId)).rejects.toThrow(
      ConflictException,
    );

    const deactivatedLogsBefore = await prisma.auditLog.findMany({
      where: {
        module: 'MASTER_DATA',
        action: 'CONTAINER_TYPE_DEACTIVATED',
        description: { contains: ct.id },
      },
    });
    expect(deactivatedLogsBefore).toHaveLength(0);

    await prisma.job.update({
      where: { id: job.id },
      data: { closureStatus: JobClosureStatus.CLOSED },
    });

    const deactivated = await service.deactivateContainerType(ct.id, actorId);
    expect(deactivated.isActive).toBe(false);

    await expect(
      service.updateContainerType(ct.id, { name: 'Should Fail' }, actorId),
    ).rejects.toThrow(ConflictException);
    await expect(service.deactivateContainerType(ct.id, actorId)).rejects.toThrow(
      ConflictException,
    );

    const logsAfterInactiveOps = await prisma.auditLog.findMany({
      where: {
        module: 'MASTER_DATA',
        description: { contains: ct.id },
      },
    });
    expect(logsAfterInactiveOps).toHaveLength(2);
  });

  it('proves deterministic 2-connection FOR UPDATE lock contention via pg_stat_activity', async () => {
    const ct = await service.createContainerType(
      { code: `40RF-${runSuffix}`, name: '40ft Reefer', lengthFeet: 40 },
      actorId,
    );
    createdContainerTypeIds.push(ct.id);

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
            SELECT id FROM container_types WHERE id = ${ct.id}::uuid FOR UPDATE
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
        .updateContainerType(ct.id, { name: 'Updated Reefer' }, actorId)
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
            AND query ILIKE '%FROM container_types%'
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
    const afterUpdate = await prisma.containerType.findUniqueOrThrow({
      where: { id: ct.id },
    });
    expect(afterUpdate.name).toBe('Updated Reefer');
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
            SELECT id FROM container_types WHERE id = ${ct.id}::uuid FOR UPDATE
          `;
          resolve();
          await waitHold;
          await tx.containerType.update({
            where: { id: ct.id },
            data: { isActive: false },
          });
        })
        .catch(() => {});
    });

    let competingDeactPromise!: Promise<unknown>;
    try {
      await deactHolderReady;
      competingDeactPromise = service2
        .deactivateContainerType(ct.id, actorId)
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
            AND query ILIKE '%FROM container_types%'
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
    const finalRow = await prisma.containerType.findUniqueOrThrow({
      where: { id: ct.id },
    });
    expect(finalRow.isActive).toBe(false);
  });

  it('rolls back container type update atomically when AuditLog insertion fails', async () => {
    const ct = await service.createContainerType(
      { code: `45HC-${runSuffix}`, name: 'Original Before Rollback', lengthFeet: 45 },
      actorId,
    );
    createdContainerTypeIds.push(ct.id);

    const fnName = `fn_test_ct_audit_fail_${runSuffix.toLowerCase()}`;
    const trgName = `trg_test_ct_audit_fail_${runSuffix.toLowerCase()}`;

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
        WHEN (NEW."user_id" = '${actorId}'::uuid AND NEW."action" = 'CONTAINER_TYPE_UPDATED')
        EXECUTE FUNCTION "${fnName}"();
      `);

      await expect(
        service.updateContainerType(ct.id, { name: 'Should Roll Back' }, actorId),
      ).rejects.toThrow();

      const persisted = await prisma.containerType.findUniqueOrThrow({
        where: { id: ct.id },
      });
      expect(persisted.name).toBe('Original Before Rollback');

      const updateLogs = await prisma.auditLog.findMany({
        where: {
          module: 'MASTER_DATA',
          action: 'CONTAINER_TYPE_UPDATED',
          description: { contains: ct.id },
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
