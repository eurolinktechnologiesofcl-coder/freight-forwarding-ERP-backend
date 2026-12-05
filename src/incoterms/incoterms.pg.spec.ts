import { ConflictException } from '@nestjs/common';
import {
  BookingStatus,
  EnquiryStatus,
  PrismaClient,
  TransportMode,
} from '@prisma/client';
import { randomUUID } from 'node:crypto';
import { PrismaService } from '../database/prisma.service.js';
import { IncotermsService } from './incoterms.service.js';

const testDbUrl = process.env.TEST_DATABASE_URL;

describe.skipIf(!testDbUrl)('Incoterms PostgreSQL Integration', () => {
  let prisma: PrismaClient;
  let prisma2: PrismaClient;
  let service: IncotermsService;
  let service2: IncotermsService;

  const runSuffix = randomUUID().slice(0, 6).toUpperCase();
  let actorId: string;
  let customerId: string;
  let currencyId: string;
  let countryId: string;

  const createdIncotermIds: string[] = [];
  const createdEnquiryIds: string[] = [];
  const createdQuotationIds: string[] = [];
  const createdQuotationVersionIds: string[] = [];
  const createdBookingIds: string[] = [];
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

    service = new IncotermsService(prisma as unknown as PrismaService);
    service2 = new IncotermsService(prisma2 as unknown as PrismaService);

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
          code: `I${runSuffix.slice(0, 2)}`,
          name: 'Incoterm Test Currency',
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
          name: `Test Country ${runSuffix}`,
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
          code: `CUST-${runSuffix}`,
          name: `Incoterm Test Customer ${runSuffix}`,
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
        module: 'MASTER_DATA',
        OR: createdIncotermIds.map((id) => ({
          description: { contains: id },
        })),
      },
    });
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
    if (createdIncotermIds.length > 0) {
      await prisma.incoterm.deleteMany({
        where: { id: { in: createdIncotermIds } },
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

  it('persists incoterm with normalized code, audit log, pagination, and duplicate check', async () => {
    const code = `F${runSuffix.slice(0, 4)}`;
    const created = await service.createIncoterm(
      { code: ` ${code.toLowerCase()} `, name: 'Free On Board', description: 'Sea port delivery' },
      actorId,
    );
    createdIncotermIds.push(created.id);

    expect(created.code).toBe(code);
    expect(created.isActive).toBe(true);

    const auditLogs = await prisma.auditLog.findMany({
      where: {
        module: 'MASTER_DATA',
        action: 'INCOTERM_CREATED',
        description: { contains: created.id },
      },
    });
    expect(auditLogs).toHaveLength(1);

    await expect(
      service.createIncoterm({ code: code.toLowerCase(), name: 'Duplicate' }, actorId),
    ).rejects.toThrow(ConflictException);

    const logsAfterDuplicate = await prisma.auditLog.findMany({
      where: {
        module: 'MASTER_DATA',
        description: { contains: created.id },
      },
    });
    expect(logsAfterDuplicate).toHaveLength(1);

    const list = await service.listIncoterms({
      page: 1,
      limit: 10,
      isActive: true,
      search: code,
    });
    expect(list.data.some((row) => row.id === created.id)).toBe(true);
  });

  it('blocks deactivation for OPEN enquiry / CONFIRMED booking, allows for CANCELLED', async () => {
    const code1 = `E${runSuffix.slice(0, 4)}`;
    const inc1 = await service.createIncoterm(
      { code: code1, name: 'Ex Works' },
      actorId,
    );
    createdIncotermIds.push(inc1.id);

    const enquiry = await prisma.salesEnquiry.create({
      data: {
        enquiryNo: `ENQ-${runSuffix}-1`,
        customerId,
        mode: TransportMode.SEA,
        incotermId: inc1.id,
        status: EnquiryStatus.OPEN,
        createdById: actorId,
      },
    });
    createdEnquiryIds.push(enquiry.id);

    await expect(service.deactivateIncoterm(inc1.id, actorId)).rejects.toThrow(
      ConflictException,
    );

    await prisma.salesEnquiry.update({
      where: { id: enquiry.id },
      data: { status: EnquiryStatus.CANCELLED },
    });

    const quotation = await prisma.quotation.create({
      data: {
        quotationNo: `QTN-${runSuffix}-1`,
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
        bookingNo: `BKG-${runSuffix}-1`,
        quotationVersionId: qv.id,
        customerId,
        mode: TransportMode.SEA,
        incotermId: inc1.id,
        status: BookingStatus.CONFIRMED,
        createdById: actorId,
      },
    });
    createdBookingIds.push(booking.id);

    await expect(service.deactivateIncoterm(inc1.id, actorId)).rejects.toThrow(
      ConflictException,
    );

    const deactivatedLogsBefore = await prisma.auditLog.findMany({
      where: {
        module: 'MASTER_DATA',
        action: 'INCOTERM_DEACTIVATED',
        description: { contains: inc1.id },
      },
    });
    expect(deactivatedLogsBefore).toHaveLength(0);

    await prisma.booking.update({
      where: { id: booking.id },
      data: { status: BookingStatus.CANCELLED },
    });

    const deactivated = await service.deactivateIncoterm(inc1.id, actorId);
    expect(deactivated.isActive).toBe(false);

    // Updating or deactivating an already-inactive record fails without adding AuditLog rows
    await expect(
      service.updateIncoterm(inc1.id, { name: 'Should Fail' }, actorId),
    ).rejects.toThrow(ConflictException);
    await expect(service.deactivateIncoterm(inc1.id, actorId)).rejects.toThrow(
      ConflictException,
    );

    const logsAfterInactiveOps = await prisma.auditLog.findMany({
      where: {
        module: 'MASTER_DATA',
        description: { contains: inc1.id },
      },
    });
    expect(logsAfterInactiveOps).toHaveLength(2);
  });

  it('proves deterministic 2-connection FOR UPDATE lock contention via pg_stat_activity', async () => {
    const code = `C${runSuffix.slice(0, 4)}`;
    const inc = await service.createIncoterm(
      { code, name: 'Concurrent Test' },
      actorId,
    );
    createdIncotermIds.push(inc.id);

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
            SELECT id FROM incoterms WHERE id = ${inc.id}::uuid FOR UPDATE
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
        .updateIncoterm(inc.id, { name: 'Updated After Lock' }, actorId)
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
            AND query ILIKE '%FROM incoterms%'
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
    const afterUpdate = await prisma.incoterm.findUniqueOrThrow({
      where: { id: inc.id },
    });
    expect(afterUpdate.name).toBe('Updated After Lock');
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
            SELECT id FROM incoterms WHERE id = ${inc.id}::uuid FOR UPDATE
          `;
          resolve();
          await waitHold;
          await tx.incoterm.update({
            where: { id: inc.id },
            data: { isActive: false },
          });
        })
        .catch(() => {});
    });

    let competingDeactPromise!: Promise<unknown>;
    try {
      await deactHolderReady;
      competingDeactPromise = service2
        .deactivateIncoterm(inc.id, actorId)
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
            AND query ILIKE '%FROM incoterms%'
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
    const finalRow = await prisma.incoterm.findUniqueOrThrow({
      where: { id: inc.id },
    });
    expect(finalRow.isActive).toBe(false);
  });

  it('rolls back incoterm update atomically when AuditLog insertion fails', async () => {
    const code = `R${runSuffix.slice(0, 4)}`;
    const inc = await service.createIncoterm(
      { code, name: 'Original Before Rollback' },
      actorId,
    );
    createdIncotermIds.push(inc.id);

    const fnName = `fn_test_inc_audit_fail_${runSuffix.toLowerCase()}`;
    const trgName = `trg_test_inc_audit_fail_${runSuffix.toLowerCase()}`;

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
        WHEN (NEW."user_id" = '${actorId}'::uuid AND NEW."action" = 'INCOTERM_UPDATED')
        EXECUTE FUNCTION "${fnName}"();
      `);

      await expect(
        service.updateIncoterm(inc.id, { name: 'Should Roll Back' }, actorId),
      ).rejects.toThrow();

      const persisted = await prisma.incoterm.findUniqueOrThrow({
        where: { id: inc.id },
      });
      expect(persisted.name).toBe('Original Before Rollback');

      const updateLogs = await prisma.auditLog.findMany({
        where: {
          module: 'MASTER_DATA',
          action: 'INCOTERM_UPDATED',
          description: { contains: inc.id },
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
