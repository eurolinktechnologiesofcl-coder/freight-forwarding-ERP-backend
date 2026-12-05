import { BadRequestException, ConflictException } from '@nestjs/common';
import { AccountingPeriodStatus, FiscalYearStatus, PrismaClient } from '@prisma/client';
import { randomUUID } from 'node:crypto';
import type { PrismaService } from '../database/prisma.service.js';
import { FiscalYearsService } from '../fiscal-years/fiscal-years.service.js';
import { AccountingPeriodsService } from './accounting-periods.service.js';

const testDbUrl = process.env.TEST_DATABASE_URL;

describe.skipIf(!testDbUrl)('AccountingPeriodsService PostgreSQL Integration', () => {
  let prisma: PrismaClient;
  let periodsService: AccountingPeriodsService;
  let fiscalYearsService: FiscalYearsService;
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

    periodsService = new AccountingPeriodsService(prisma as unknown as PrismaService);
    fiscalYearsService = new FiscalYearsService(prisma as unknown as PrismaService);

    const suffix = randomUUID().slice(0, 6).toUpperCase();
    const user = await prisma.user.create({
      data: {
        name: 'Periods PG Tester',
        email: `ap-pg-${suffix}@example.com`,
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

  it('generates 12 monthly periods atomically, handles partial months, and prevents duplicate generation', async () => {
    const suffix = randomUUID().slice(0, 6).toUpperCase();
    const fy = await fiscalYearsService.createFiscalYear(
      {
        code: `FY${suffix}`,
        name: `FY ${suffix}`,
        startDate: '2033-04-01',
        endDate: '2034-03-31',
      },
      actorId,
    );
    createdFyIds.push(fy.id);

    const generated = await periodsService.generateMonthlyPeriods({ fiscalYearId: fy.id }, actorId);
    expect(generated).toHaveLength(12);

    await expect(
      periodsService.generateMonthlyPeriods({ fiscalYearId: fy.id }, actorId),
    ).rejects.toThrow(ConflictException);

    // Partial first/last month fiscal year
    const fyPartial = await fiscalYearsService.createFiscalYear(
      {
        code: `FYP${suffix}`,
        name: `FY Partial ${suffix}`,
        startDate: '2034-04-15',
        endDate: '2035-04-14',
      },
      actorId,
    );
    createdFyIds.push(fyPartial.id);

    const partialGenerated = await periodsService.generateMonthlyPeriods(
      { fiscalYearId: fyPartial.id },
      actorId,
    );
    expect(partialGenerated).toHaveLength(13);
    expect(partialGenerated[0].startDate.toISOString().slice(0, 10)).toBe('2034-04-15');
    expect(partialGenerated[12].endDate.toISOString().slice(0, 10)).toBe('2035-04-14');
  });

  it('enforces database-level fiscal-year containment and period exclusion constraints', async () => {
    const suffix = randomUUID().slice(0, 6).toUpperCase();
    const fy = await fiscalYearsService.createFiscalYear(
      {
        code: `FYC${suffix}`,
        name: `FY Containment ${suffix}`,
        startDate: '2036-04-01',
        endDate: '2037-03-31',
      },
      actorId,
    );
    createdFyIds.push(fy.id);

    // Direct raw insert outside fiscal year blocked by trg_accounting_periods_fiscal_year_containment
    await expect(
      prisma.accountingPeriod.create({
        data: {
          fiscalYearId: fy.id,
          periodCode: `OUT-${suffix}`,
          name: 'Outside FY',
          startDate: new Date('2036-03-01T00:00:00.000Z'),
          endDate: new Date('2036-04-15T00:00:00.000Z'),
        },
      }),
    ).rejects.toThrow();

    const q1 = await periodsService.createPeriod(
      {
        fiscalYearId: fy.id,
        periodCode: `Q1-${suffix}`,
        name: 'Q1 Custom',
        startDate: '2036-04-01',
        endDate: '2036-06-30',
      },
      actorId,
    );
    expect(q1.periodCode).toBe(`Q1-${suffix}`);

    // Direct raw overlapping insert blocked by excl_accounting_periods_no_overlap
    await expect(
      prisma.accountingPeriod.create({
        data: {
          fiscalYearId: fy.id,
          periodCode: `OV-${suffix}`,
          name: 'Overlap Raw',
          startDate: new Date('2036-06-15T00:00:00.000Z'),
          endDate: new Date('2036-07-31T00:00:00.000Z'),
        },
      }),
    ).rejects.toThrow();

    // Direct raw fiscal year shrink blocked by trg_fiscal_years_period_containment
    await expect(
      prisma.fiscalYear.update({
        where: { id: fy.id },
        data: { startDate: new Date('2036-05-01T00:00:00.000Z') },
      }),
    ).rejects.toThrow();
  });

  it('serializes concurrent period creation and fiscal-year date update vs period creation', async () => {
    const suffix = randomUUID().slice(0, 6).toUpperCase();
    const fy = await fiscalYearsService.createFiscalYear(
      {
        code: `FYR${suffix}`,
        name: `FY Race ${suffix}`,
        startDate: '2038-01-01',
        endDate: '2038-12-31',
      },
      actorId,
    );
    createdFyIds.push(fy.id);

    // Concurrent overlapping period creation: only 1 succeeds
    const overlapRace = await Promise.allSettled([
      periodsService.createPeriod(
        {
          fiscalYearId: fy.id,
          periodCode: `P1-${suffix}`,
          name: 'Jan-Feb A',
          startDate: '2038-01-01',
          endDate: '2038-02-28',
        },
        actorId,
      ),
      periodsService.createPeriod(
        {
          fiscalYearId: fy.id,
          periodCode: `P2-${suffix}`,
          name: 'Feb-Mar B',
          startDate: '2038-02-01',
          endDate: '2038-03-31',
        },
        actorId,
      ),
    ]);
    expect(overlapRace.filter((r) => r.status === 'fulfilled')).toHaveLength(1);
    expect(overlapRace.filter((r) => r.status === 'rejected')).toHaveLength(1);

    // Concurrent FY date shrink vs Dec period creation: cannot both succeed
    const fyShrinkVsCreate = await Promise.allSettled([
      fiscalYearsService.updateFiscalYear(fy.id, { endDate: '2038-11-30' }, actorId),
      periodsService.createPeriod(
        {
          fiscalYearId: fy.id,
          periodCode: `DEC-${suffix}`,
          name: 'December 2038',
          startDate: '2038-12-01',
          endDate: '2038-12-31',
        },
        actorId,
      ),
    ]);
    expect(fyShrinkVsCreate.filter((r) => r.status === 'fulfilled')).toHaveLength(1);
    expect(fyShrinkVsCreate.filter((r) => r.status === 'rejected')).toHaveLength(1);
  });

  it('serializes concurrent period close vs period update and persists reopen reason + AuditLog rollback', async () => {
    const suffix = randomUUID().slice(0, 6).toUpperCase();
    const fy = await fiscalYearsService.createFiscalYear(
      {
        code: `FYL${suffix}`,
        name: `FY Lifecycle ${suffix}`,
        startDate: '2039-01-01',
        endDate: '2039-12-31',
      },
      actorId,
    );
    createdFyIds.push(fy.id);

    const period = await periodsService.createPeriod(
      {
        fiscalYearId: fy.id,
        periodCode: `JAN-${suffix}`,
        name: 'January 2039',
        startDate: '2039-01-01',
        endDate: '2039-01-31',
      },
      actorId,
    );

    const closeVsUpdate = await Promise.allSettled([
      periodsService.closePeriod(period.id, actorId),
      periodsService.updatePeriod(period.id, { name: 'Jan 2039 Renamed' }, actorId),
    ]);
    // Close always succeeds; update succeeds only if it ran before close
    expect(closeVsUpdate[0].status).toBe('fulfilled');

    const closed = await periodsService.getPeriodById(period.id);
    expect(closed.status).toBe(AccountingPeriodStatus.CLOSED);

    const reopened = await periodsService.reopenPeriod(
      period.id,
      { reason: 'Post-close freight accrual correction' },
      actorId,
    );
    expect(reopened.status).toBe(AccountingPeriodStatus.OPEN);
    expect(reopened.reopenedReason).toBe('Post-close freight accrual correction');
    expect(reopened.reopenedById).toBe(actorId);
    expect(reopened.reopenedAt).not.toBeNull();

    const reopenLogs = await prisma.auditLog.findMany({
      where: {
        userId: actorId,
        module: 'ACCOUNTING_PERIODS',
        action: 'ACCOUNTING_PERIOD_REOPENED',
      },
    });
    expect(reopenLogs).toHaveLength(1);
    expect(JSON.parse(reopenLogs[0].description ?? '{}').reason).toBe(
      'Post-close freight accrual correction',
    );

    // Controlled rollback on AuditLog failure
    const abortingPrisma = new Proxy(prisma, {
      get(target, prop, receiver) {
        if (prop === '$transaction') {
          return async (cb: (tx: unknown) => Promise<unknown>) =>
            target.$transaction(async (realTx) => {
              await cb(realTx);
              throw new Error('CONTROLLED_PERIOD_ABORT');
            });
        }
        return Reflect.get(target, prop, receiver);
      },
    });
    const abortingService = new AccountingPeriodsService(
      abortingPrisma as unknown as PrismaService,
    );

    await expect(abortingService.closePeriod(period.id, actorId)).rejects.toThrow(
      'CONTROLLED_PERIOD_ABORT',
    );
    const afterAbort = await periodsService.getPeriodById(period.id);
    expect(afterAbort.status).toBe(AccountingPeriodStatus.OPEN);
  });

  it('rejects createPeriod, updatePeriod, generateMonthlyPeriods, and reopenPeriod when fiscal year is CLOSED', async () => {
    const suffix = randomUUID().slice(0, 6).toUpperCase();
    const fy = await fiscalYearsService.createFiscalYear(
      {
        code: `FYCL-${suffix}`,
        name: `FY Closed ${suffix}`,
        startDate: '2040-01-01',
        endDate: '2040-12-31',
      },
      actorId,
    );
    createdFyIds.push(fy.id);

    const openPeriod = await periodsService.createPeriod(
      {
        fiscalYearId: fy.id,
        periodCode: `OP-${suffix}`,
        name: 'Jan 2040',
        startDate: '2040-01-01',
        endDate: '2040-01-31',
      },
      actorId,
    );
    const closedPeriod = await periodsService.createPeriod(
      {
        fiscalYearId: fy.id,
        periodCode: `CP-${suffix}`,
        name: 'Feb 2040',
        startDate: '2040-02-01',
        endDate: '2040-02-29',
      },
      actorId,
    );
    await periodsService.closePeriod(closedPeriod.id, actorId);

    // Separate empty closed FY for generateMonthlyPeriods check
    const emptyClosedFy = await fiscalYearsService.createFiscalYear(
      {
        code: `FYCE-${suffix}`,
        name: `FY Empty Closed ${suffix}`,
        startDate: '2041-01-01',
        endDate: '2041-12-31',
      },
      actorId,
    );
    createdFyIds.push(emptyClosedFy.id);

    await prisma.fiscalYear.updateMany({
      where: { id: { in: [fy.id, emptyClosedFy.id] } },
      data: { status: FiscalYearStatus.CLOSED },
    });
    const logCountBefore = await prisma.auditLog.count({
      where: { userId: actorId, module: 'ACCOUNTING_PERIODS' },
    });

    await expect(
      periodsService.createPeriod(
        {
          fiscalYearId: fy.id,
          periodCode: `NEW-${suffix}`,
          name: 'Mar 2040',
          startDate: '2040-03-01',
          endDate: '2040-03-31',
        },
        actorId,
      ),
    ).rejects.toThrow(ConflictException);

    await expect(
      periodsService.updatePeriod(openPeriod.id, { name: 'Should Not Update' }, actorId),
    ).rejects.toThrow(ConflictException);

    await expect(
      periodsService.generateMonthlyPeriods({ fiscalYearId: emptyClosedFy.id }, actorId),
    ).rejects.toThrow(ConflictException);

    await expect(
      periodsService.reopenPeriod(closedPeriod.id, { reason: 'Should fail' }, actorId),
    ).rejects.toThrow(ConflictException);

    const logCountAfter = await prisma.auditLog.count({
      where: { userId: actorId, module: 'ACCOUNTING_PERIODS' },
    });
    expect(logCountAfter).toBe(logCountBefore);

    const persistedClosedPeriod = await periodsService.getPeriodById(closedPeriod.id);
    expect(persistedClosedPeriod.status).toBe(AccountingPeriodStatus.CLOSED);
    expect(persistedClosedPeriod.reopenedReason).toBeNull();
    expect(await prisma.accountingPeriod.count({ where: { fiscalYearId: emptyClosedFy.id } })).toBe(
      0,
    );
  });

  it('rejects updatePeriod on a CLOSED accounting period without modifying fields or AuditLog', async () => {
    const suffix = randomUUID().slice(0, 6).toUpperCase();
    const fy = await fiscalYearsService.createFiscalYear(
      {
        code: `FYCP-${suffix}`,
        name: `FY Closed Period ${suffix}`,
        startDate: '2042-01-01',
        endDate: '2042-12-31',
      },
      actorId,
    );
    createdFyIds.push(fy.id);

    const period = await periodsService.createPeriod(
      {
        fiscalYearId: fy.id,
        periodCode: `CPO-${suffix}`,
        name: 'Original Jan 2042',
        startDate: '2042-01-01',
        endDate: '2042-01-31',
      },
      actorId,
    );
    await periodsService.closePeriod(period.id, actorId);

    await expect(
      periodsService.updatePeriod(
        period.id,
        { name: 'Modified Name', endDate: '2042-01-30' },
        actorId,
      ),
    ).rejects.toThrow(ConflictException);

    const persisted = await periodsService.getPeriodById(period.id);
    expect(persisted.status).toBe(AccountingPeriodStatus.CLOSED);
    expect(persisted.name).toBe('Original Jan 2042');
    expect(persisted.endDate.toISOString().slice(0, 10)).toBe('2042-01-31');

    const updateLogs = await prisma.auditLog.findMany({
      where: {
        userId: actorId,
        module: 'ACCOUNTING_PERIODS',
        action: 'ACCOUNTING_PERIOD_UPDATED',
      },
    });
    expect(updateLogs).toHaveLength(0);
  });

  it('rolls back generateMonthlyPeriods atomically on mid-batch period failure and on AuditLog failure', async () => {
    const suffix = randomUUID().slice(0, 6).toUpperCase();
    const fy = await fiscalYearsService.createFiscalYear(
      {
        code: `FYRB-${suffix}`,
        name: `FY Gen Rollback ${suffix}`,
        startDate: '2043-01-01',
        endDate: '2043-12-31',
      },
      actorId,
    );
    createdFyIds.push(fy.id);

    // Scenario A: fail on the 6th period insert inside the real PostgreSQL transaction
    const midFailPrisma = new Proxy(prisma, {
      get(target, prop, receiver) {
        if (prop === '$transaction') {
          return async (cb: (tx: unknown) => Promise<unknown>) =>
            target.$transaction(async (realTx) => {
              let insertCount = 0;
              const wrappedTx = new Proxy(realTx, {
                get(txTarget, txProp, txReceiver) {
                  if (txProp === 'accountingPeriod') {
                    return new Proxy(txTarget.accountingPeriod, {
                      get(apTarget, apProp, apReceiver) {
                        if (apProp === 'create') {
                          return async (...args: unknown[]) => {
                            insertCount += 1;
                            if (insertCount === 6) {
                              throw new Error('CONTROLLED_MID_PERIOD_FAIL');
                            }
                            return (apTarget.create as (...a: unknown[]) => Promise<unknown>)(
                              ...args,
                            );
                          };
                        }
                        return Reflect.get(apTarget, apProp, apReceiver);
                      },
                    });
                  }
                  return Reflect.get(txTarget, txProp, txReceiver);
                },
              });
              return cb(wrappedTx);
            });
        }
        return Reflect.get(target, prop, receiver);
      },
    });
    const midFailService = new AccountingPeriodsService(
      midFailPrisma as unknown as PrismaService,
    );

    await expect(
      midFailService.generateMonthlyPeriods({ fiscalYearId: fy.id }, actorId),
    ).rejects.toThrow('CONTROLLED_MID_PERIOD_FAIL');
    expect(await prisma.accountingPeriod.count({ where: { fiscalYearId: fy.id } })).toBe(0);

    // Scenario B: fail on AuditLog insert after all 12 periods are inserted
    const auditFailPrisma = new Proxy(prisma, {
      get(target, prop, receiver) {
        if (prop === '$transaction') {
          return async (cb: (tx: unknown) => Promise<unknown>) =>
            target.$transaction(async (realTx) => {
              const wrappedTx = new Proxy(realTx, {
                get(txTarget, txProp, txReceiver) {
                  if (txProp === 'auditLog') {
                    return new Proxy(txTarget.auditLog, {
                      get(alTarget, alProp, alReceiver) {
                        if (alProp === 'create') {
                          return async () => {
                            throw new Error('CONTROLLED_AUDITLOG_FAIL');
                          };
                        }
                        return Reflect.get(alTarget, alProp, alReceiver);
                      },
                    });
                  }
                  return Reflect.get(txTarget, txProp, txReceiver);
                },
              });
              return cb(wrappedTx);
            });
        }
        return Reflect.get(target, prop, receiver);
      },
    });
    const auditFailService = new AccountingPeriodsService(
      auditFailPrisma as unknown as PrismaService,
    );

    await expect(
      auditFailService.generateMonthlyPeriods({ fiscalYearId: fy.id }, actorId),
    ).rejects.toThrow('CONTROLLED_AUDITLOG_FAIL');
    expect(await prisma.accountingPeriod.count({ where: { fiscalYearId: fy.id } })).toBe(0);
    expect(
      await prisma.auditLog.count({
        where: {
          userId: actorId,
          module: 'ACCOUNTING_PERIODS',
          action: 'ACCOUNTING_PERIODS_MONTHLY_GENERATED',
        },
      }),
    ).toBe(0);
  });

  it('generates accurate leap-year (2024, 2028) and non-leap-year (2026) February boundaries in PostgreSQL', async () => {
    const suffix = randomUUID().slice(0, 6).toUpperCase();
    for (const [year, expectedFebEnd] of [
      [2024, '2024-02-29'],
      [2028, '2028-02-29'],
      [2026, '2026-02-28'],
    ] as const) {
      const fy = await fiscalYearsService.createFiscalYear(
        {
          code: `FYL-${year}-${suffix}`,
          name: `FY Leap ${year} ${suffix}`,
          startDate: `${year}-01-01`,
          endDate: `${year}-12-31`,
        },
        actorId,
      );
      createdFyIds.push(fy.id);

      const generated = await periodsService.generateMonthlyPeriods(
        { fiscalYearId: fy.id },
        actorId,
      );
      expect(generated).toHaveLength(12);
      expect(generated[1].endDate.toISOString().slice(0, 10)).toBe(expectedFebEnd);
    }
  });
});
