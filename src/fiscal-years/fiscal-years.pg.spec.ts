import { ConflictException } from '@nestjs/common';
import { PrismaClient } from '@prisma/client';
import { randomUUID } from 'node:crypto';
import type { PrismaService } from '../database/prisma.service.js';
import { FiscalYearsService } from './fiscal-years.service.js';

const testDbUrl = process.env.TEST_DATABASE_URL;

describe.skipIf(!testDbUrl)('FiscalYearsService PostgreSQL Integration', () => {
  let prisma: PrismaClient;
  let service: FiscalYearsService;
  let actorId: string;
  const createdFyIds: string[] = [];

  beforeAll(async () => {
    prisma = new PrismaClient({
      datasources: { db: { url: testDbUrl } },
    });
    await prisma.$connect();

    const [dbRow] = await prisma.$queryRawUnsafe<Array<{ db: string }>>(
      'SELECT current_database() AS db',
    );
    if (dbRow?.db !== 'freight_forwarding_erp_test') {
      throw new Error(`Refusing to run PG tests against database "${dbRow?.db}"`);
    }

    service = new FiscalYearsService(prisma as unknown as PrismaService);

    const suffix = randomUUID().slice(0, 6).toUpperCase();
    const user = await prisma.user.create({
      data: {
        name: 'FY PG Tester',
        email: `fy-pg-${suffix}@example.com`,
        passwordHash: 'hash',
      },
    });
    actorId = user.id;
  });

  afterEach(async () => {
    if (createdFyIds.length > 0) {
      await prisma.accountingPeriod.deleteMany({
        where: { fiscalYearId: { in: createdFyIds } },
      });
      await prisma.fiscalYear.deleteMany({
        where: { id: { in: createdFyIds } },
      });
      createdFyIds.length = 0;
    }
    await prisma.auditLog.deleteMany({ where: { userId: actorId } });
  });

  afterAll(async () => {
    if (actorId) {
      await prisma.user.deleteMany({ where: { id: actorId } });
    }
    await prisma.$disconnect();
  });

  it('enforces excl_fiscal_years_no_overlap on concurrent creation', async () => {
    const suffix = randomUUID().slice(0, 6).toUpperCase();
    const race = await Promise.allSettled([
      service.createFiscalYear(
        {
          code: `FY-A-${suffix}`,
          name: 'FY A',
          startDate: '2030-04-01',
          endDate: '2031-03-31',
        },
        actorId,
      ),
      service.createFiscalYear(
        {
          code: `FY-B-${suffix}`,
          name: 'FY B',
          startDate: '2030-06-01',
          endDate: '2031-05-31',
        },
        actorId,
      ),
    ]);

    const fulfilled = race.filter((r) => r.status === 'fulfilled');
    const rejected = race.filter((r) => r.status === 'rejected');
    for (const item of fulfilled) {
      const createdId = (item as PromiseFulfilledResult<{ id: string }>).value.id;
      createdFyIds.push(createdId);
    }

    expect(fulfilled).toHaveLength(1);
    expect(rejected).toHaveLength(1);
    expect((rejected[0] as PromiseRejectedResult).reason).toBeInstanceOf(ConflictException);

    // Direct raw insert overlapping the same range is blocked by excl_fiscal_years_no_overlap
    await expect(
      prisma.fiscalYear.create({
        data: {
          code: `FY-RAW-${suffix}`,
          name: 'Raw Overlap',
          startDate: new Date('2030-05-01T00:00:00.000Z'),
          endDate: new Date('2031-04-30T00:00:00.000Z'),
        },
      }),
    ).rejects.toThrow();
  });

  it('persists AuditLog on create/update and rolls back on transaction failure', async () => {
    const suffix = randomUUID().slice(0, 6).toUpperCase();
    const fy = await service.createFiscalYear(
      {
        code: `FY-AUD-${suffix}`,
        name: 'Audit FY',
        startDate: '2032-01-01',
        endDate: '2032-12-31',
      },
      actorId,
    );
    createdFyIds.push(fy.id);

    await service.updateFiscalYear(fy.id, { name: 'Audit FY Updated' }, actorId);

    const logs = await prisma.auditLog.findMany({
      where: { userId: actorId, module: 'FISCAL_YEARS' },
      orderBy: { createdAt: 'asc' },
    });
    expect(logs).toHaveLength(2);
    expect(logs.map((l) => l.action)).toEqual(['FISCAL_YEAR_CREATED', 'FISCAL_YEAR_UPDATED']);
    expect(JSON.parse(logs[1].description ?? '{}').after.name).toBe('Audit FY Updated');

    // Controlled rollback
    const abortingPrisma = new Proxy(prisma, {
      get(target, prop, receiver) {
        if (prop === '$transaction') {
          return async (cb: (tx: unknown) => Promise<unknown>) =>
            target.$transaction(async (realTx) => {
              await cb(realTx);
              throw new Error('CONTROLLED_FY_ABORT');
            });
        }
        return Reflect.get(target, prop, receiver);
      },
    });
    const abortingService = new FiscalYearsService(abortingPrisma as unknown as PrismaService);

    await expect(
      abortingService.updateFiscalYear(fy.id, { name: 'Should Roll Back' }, actorId),
    ).rejects.toThrow('CONTROLLED_FY_ABORT');

    const persisted = await service.getFiscalYearById(fy.id);
    expect(persisted.name).toBe('Audit FY Updated');

    const logsAfter = await prisma.auditLog.findMany({
      where: { userId: actorId, module: 'FISCAL_YEARS' },
    });
    expect(logsAfter).toHaveLength(2);
  });
});
