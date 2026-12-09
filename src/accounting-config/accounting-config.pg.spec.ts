import { BadRequestException, ConflictException, NotFoundException } from '@nestjs/common';
import { AccountType, JournalEntryStatus, PrismaClient } from '@prisma/client';
import { execFileSync } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import path from 'node:path';
import { ChartOfAccountsService } from '../chart-of-accounts/chart-of-accounts.service.js';
import type { PrismaService } from '../database/prisma.service.js';
import { AccountingConfigService } from './accounting-config.service.js';

const testDbUrl = process.env.TEST_DATABASE_URL;

describe.skipIf(!testDbUrl)('AccountingConfigService PostgreSQL Integration', () => {
  let adminPrisma: PrismaClient;
  let prisma: PrismaClient;
  let prisma2: PrismaClient;
  let isolatedDbName: string;
  let service: AccountingConfigService;
  let service2: AccountingConfigService;
  let chartOfAccountsService: ChartOfAccountsService;
  let actorId: string;
  let baseCurrencyId: string;
  let altBaseCurrencyId: string;
  let nonBaseCurrencyId: string;
  let inactiveCurrencyId: string;
  let arAccountId: string;
  let altArAccountId: string;
  let apAccountId: string;
  let fxRevenueId: string;
  let fxExpenseId: string;
  let reAccountId: string;
  let nonPostingAssetId: string;
  let inactiveAssetId: string;
  let fiscalYearId: string;
  let accountingPeriodId: string;
  const createdConfigIds: string[] = [];
  const createdAccountIds: string[] = [];
  const createdCurrencyIds: string[] = [];

  beforeAll(async () => {
    const parsedUrl = new URL(testDbUrl!);
    if (!['localhost', '127.0.0.1', '::1'].includes(parsedUrl.hostname)) {
      throw new Error(`Refusing to run PG tests against non-local host "${parsedUrl.hostname}"`);
    }

    adminPrisma = new PrismaClient({
      datasources: { db: { url: testDbUrl } },
    });
    await adminPrisma.$connect();

    const [dbRow] = await adminPrisma.$queryRawUnsafe<Array<{ db: string }>>(
      'SELECT current_database() AS db',
    );
    if (dbRow?.db !== 'freight_forwarding_erp_test') {
      throw new Error(`Refusing to run PG tests against database "${dbRow?.db}"`);
    }

    isolatedDbName = `freight_forwarding_erp_ac_test_${randomUUID().replace(/-/g, '').slice(0, 12)}`;
    await adminPrisma.$executeRawUnsafe(`CREATE DATABASE "${isolatedDbName}"`);

    const isolatedUrl = new URL(testDbUrl!);
    isolatedUrl.pathname = `/${isolatedDbName}`;
    const backendDir = path.resolve(import.meta.dirname, '../..');

    execFileSync(
      process.execPath,
      [
        path.join(backendDir, 'node_modules/prisma/build/index.js'),
        'db',
        'push',
        '--skip-generate',
        '--schema',
        path.join(backendDir, 'prisma/schema.prisma'),
      ],
      {
        cwd: backendDir,
        env: { ...process.env, DATABASE_URL: isolatedUrl.toString() },
        stdio: 'pipe',
      },
    );

    prisma = new PrismaClient({
      datasources: { db: { url: isolatedUrl.toString() } },
    });
    prisma2 = new PrismaClient({
      datasources: { db: { url: isolatedUrl.toString() } },
    });
    await Promise.all([prisma.$connect(), prisma2.$connect()]);

    await prisma.$executeRawUnsafe(
      `CREATE UNIQUE INDEX IF NOT EXISTS uq_accounting_configs_single_active ON accounting_configs (is_active) WHERE is_active = true`,
    );

    const [isoRow] = await prisma.$queryRawUnsafe<Array<{ db: string }>>(
      'SELECT current_database() AS db',
    );
    if (isoRow?.db !== isolatedDbName) {
      throw new Error(`Expected isolated database "${isolatedDbName}", got "${isoRow?.db}"`);
    }

    service = new AccountingConfigService(prisma as unknown as PrismaService);
    service2 = new AccountingConfigService(prisma2 as unknown as PrismaService);
    chartOfAccountsService = new ChartOfAccountsService(prisma as unknown as PrismaService);

    const suffix = randomUUID().slice(0, 6).toUpperCase();
    const user = await prisma.user.create({
      data: {
        name: 'Accounting Config PG Tester',
        email: `ac-pg-${suffix}@example.com`,
        passwordHash: 'hash',
      },
    });
    actorId = user.id;

    const [baseCur, altBaseCur, nonBase, inactiveCur] = await Promise.all([
      prisma.currency.create({
        data: {
          code: `B${suffix.slice(0, 5)}`,
          name: `Base Currency ${suffix}`,
          decimalPlaces: 2,
          isBase: true,
          isActive: true,
        },
      }),
      prisma.currency.create({
        data: {
          code: `A${suffix.slice(0, 5)}`,
          name: `Alt Base Currency ${suffix}`,
          decimalPlaces: 2,
          isBase: true,
          isActive: true,
        },
      }),
      prisma.currency.create({
        data: {
          code: `N${suffix.slice(0, 5)}`,
          name: `Non-Base ${suffix}`,
          decimalPlaces: 2,
          isBase: false,
          isActive: true,
        },
      }),
      prisma.currency.create({
        data: {
          code: `I${suffix.slice(0, 5)}`,
          name: `Inactive ${suffix}`,
          decimalPlaces: 2,
          isBase: false,
          isActive: false,
        },
      }),
    ]);
    baseCurrencyId = baseCur.id;
    altBaseCurrencyId = altBaseCur.id;
    nonBaseCurrencyId = nonBase.id;
    inactiveCurrencyId = inactiveCur.id;
    createdCurrencyIds.push(baseCur.id, altBaseCur.id, nonBase.id, inactiveCur.id);

    const fy = await prisma.fiscalYear.create({
      data: {
        code: `FY-${suffix}`,
        name: `Fiscal Year ${suffix}`,
        startDate: new Date('2026-01-01T00:00:00.000Z'),
        endDate: new Date('2026-12-31T00:00:00.000Z'),
      },
    });
    fiscalYearId = fy.id;
    const period = await prisma.accountingPeriod.create({
      data: {
        fiscalYearId: fy.id,
        periodCode: `P01-${suffix}`,
        name: `Period 01 ${suffix}`,
        startDate: new Date('2026-01-01T00:00:00.000Z'),
        endDate: new Date('2026-01-31T00:00:00.000Z'),
      },
    });
    accountingPeriodId = period.id;

    const accounts = await Promise.all([
      prisma.chartOfAccount.create({
        data: { accountCode: `AC-AR-${suffix}`, name: 'AR Control', accountType: AccountType.ASSET, isPosting: true, isActive: true },
      }),
      prisma.chartOfAccount.create({
        data: { accountCode: `AC-AR2-${suffix}`, name: 'AR Control Alt', accountType: AccountType.ASSET, isPosting: true, isActive: true },
      }),
      prisma.chartOfAccount.create({
        data: { accountCode: `AC-AP-${suffix}`, name: 'AP Control', accountType: AccountType.LIABILITY, isPosting: true, isActive: true },
      }),
      prisma.chartOfAccount.create({
        data: { accountCode: `AC-FXR-${suffix}`, name: 'FX Gain', accountType: AccountType.REVENUE, isPosting: true, isActive: true },
      }),
      prisma.chartOfAccount.create({
        data: { accountCode: `AC-FXE-${suffix}`, name: 'FX Loss', accountType: AccountType.EXPENSE, isPosting: true, isActive: true },
      }),
      prisma.chartOfAccount.create({
        data: { accountCode: `AC-RE-${suffix}`, name: 'Retained Earnings', accountType: AccountType.EQUITY, isPosting: true, isActive: true },
      }),
      prisma.chartOfAccount.create({
        data: { accountCode: `AC-NP-${suffix}`, name: 'Non-Posting Asset', accountType: AccountType.ASSET, isPosting: false, isActive: true },
      }),
      prisma.chartOfAccount.create({
        data: { accountCode: `AC-IN-${suffix}`, name: 'Inactive Asset', accountType: AccountType.ASSET, isPosting: true, isActive: false },
      }),
    ]);

    [
      arAccountId,
      altArAccountId,
      apAccountId,
      fxRevenueId,
      fxExpenseId,
      reAccountId,
      nonPostingAssetId,
      inactiveAssetId,
    ] = accounts.map((a) => a.id);
    createdAccountIds.push(...accounts.map((a) => a.id));
  }, 30_000);

  afterEach(async () => {
    await prisma.journalEntry.deleteMany({});
    if (createdConfigIds.length > 0) {
      await prisma.accountingConfig.deleteMany({ where: { id: { in: createdConfigIds } } });
      createdConfigIds.length = 0;
    }
    await prisma.auditLog.deleteMany({ where: { userId: actorId } });
    // Restore altArAccountId active status in case a test deactivated it
    await prisma.chartOfAccount.updateMany({
      where: { id: altArAccountId },
      data: { isActive: true },
    });
  });

  afterAll(async () => {
    await prisma?.$disconnect();
    await prisma2?.$disconnect();
    if (adminPrisma && isolatedDbName) {
      await adminPrisma.$executeRawUnsafe(
        `SELECT pg_terminate_backend(pid) FROM pg_stat_activity WHERE datname = '${isolatedDbName}' AND pid <> pg_backend_pid()`,
      );
      await adminPrisma.$executeRawUnsafe(`DROP DATABASE IF EXISTS "${isolatedDbName}"`);
      await adminPrisma.$disconnect();
    }
  });

  function buildValidDto() {
    return {
      baseCurrencyId,
      fiscalYearStartMonth: 1,
      arControlAccountId: arAccountId,
      apControlAccountId: apAccountId,
      fxGainLossAccountId: fxRevenueId,
      retainedEarningsAccountId: reAccountId,
    };
  }

  it('validates base currency and control account references against PostgreSQL', async () => {
    await expect(
      service.createConfig({ ...buildValidDto(), baseCurrencyId: nonBaseCurrencyId }, actorId),
    ).rejects.toThrow(BadRequestException);

    await expect(
      service.createConfig({ ...buildValidDto(), baseCurrencyId: inactiveCurrencyId }, actorId),
    ).rejects.toThrow(BadRequestException);

    await expect(
      service.createConfig({ ...buildValidDto(), arControlAccountId: nonPostingAssetId }, actorId),
    ).rejects.toThrow(BadRequestException);

    await expect(
      service.createConfig({ ...buildValidDto(), arControlAccountId: inactiveAssetId }, actorId),
    ).rejects.toThrow(BadRequestException);

    await expect(
      service.createConfig({ ...buildValidDto(), arControlAccountId: apAccountId }, actorId),
    ).rejects.toThrow(BadRequestException);
  });

  it('enforces concurrent initial creation uniqueness and DB-level uq_accounting_configs_single_active', async () => {
    const validDto = buildValidDto();
    const createRace = await Promise.allSettled([
      service.createConfig(validDto, actorId),
      service.createConfig(validDto, actorId),
    ]);
    const fulfilled = createRace.filter((r) => r.status === 'fulfilled');
    const rejected = createRace.filter((r) => r.status === 'rejected');

    expect(fulfilled).toHaveLength(1);
    expect(rejected).toHaveLength(1);
    expect((rejected[0] as PromiseRejectedResult).reason).toBeInstanceOf(ConflictException);

    const createdId = (fulfilled[0] as PromiseFulfilledResult<{ id: string }>).value.id;
    createdConfigIds.push(createdId);

    await expect(
      prisma.accountingConfig.create({
        data: {
          baseCurrencyId,
          arControlAccountId: arAccountId,
          apControlAccountId: apAccountId,
          fxGainLossAccountId: fxRevenueId,
          retainedEarningsAccountId: reAccountId,
          isActive: true,
        },
      }),
    ).rejects.toThrow();
  });

  it('Test A1: handles concurrent initial creation vs update when no configuration exists', async () => {
    const race = await Promise.allSettled([
      service.createConfig(buildValidDto(), actorId),
      service.updateConfig({ fiscalYearStartMonth: 6 }, actorId),
    ]);

    const createOutcome = race[0];
    const updateOutcome = race[1];
    if (createOutcome.status === 'fulfilled') {
      createdConfigIds.push(createOutcome.value.id);
    }

    const activeConfigs = await prisma.accountingConfig.findMany({ where: { isActive: true } });
    expect(activeConfigs).toHaveLength(1);
    expect(createOutcome.status).toBe('fulfilled');

    if (updateOutcome.status === 'rejected') {
      expect(updateOutcome.reason).toBeInstanceOf(NotFoundException);
      expect(activeConfigs[0].fiscalYearStartMonth).toBe(1);
    } else {
      // update ran after create committed
      expect(activeConfigs[0].fiscalYearStartMonth).toBe(6);
    }
  });

  it('Test A2: handles concurrent creation vs update when an active configuration already exists', async () => {
    const initial = await service.createConfig(buildValidDto(), actorId);
    createdConfigIds.push(initial.id);

    const race = await Promise.allSettled([
      service.createConfig({ ...buildValidDto(), fiscalYearStartMonth: 11 }, actorId),
      service.updateConfig({ fiscalYearStartMonth: 4 }, actorId),
    ]);

    expect(race[0].status).toBe('rejected');
    expect((race[0] as PromiseRejectedResult).reason).toBeInstanceOf(ConflictException);
    expect(race[1].status).toBe('fulfilled');

    const active = await service.getActiveConfig();
    expect(active.id).toBe(initial.id);
    expect(active.fiscalYearStartMonth).toBe(4);

    const createLogs = await prisma.auditLog.findMany({
      where: { userId: actorId, module: 'ACCOUNTING_CONFIG', action: 'ACCOUNTING_CONFIG_CREATED' },
    });
    expect(createLogs).toHaveLength(1);
  });

  it('Test B: serializes configuration update against ChartOfAccountsService.deactivateAccount without deadlock', async () => {
    const initial = await service.createConfig(buildValidDto(), actorId);
    createdConfigIds.push(initial.id);

    const race = await Promise.allSettled([
      service.updateConfig({ arControlAccountId: altArAccountId }, actorId),
      chartOfAccountsService.deactivateAccount(altArAccountId, actorId),
    ]);

    const fulfilled = race.filter((r) => r.status === 'fulfilled');
    const rejected = race.filter((r) => r.status === 'rejected');
    expect(fulfilled).toHaveLength(1);
    expect(rejected).toHaveLength(1);

    const activeConfig = await service.getActiveConfig();
    const altAccount = await chartOfAccountsService.getAccountById(altArAccountId);

    if (race[0].status === 'fulfilled') {
      // Update won -> deactivation must fail with ConflictException and account remains active
      expect((race[1] as PromiseRejectedResult).reason).toBeInstanceOf(ConflictException);
      expect(activeConfig.arControlAccountId).toBe(altArAccountId);
      expect(altAccount.isActive).toBe(true);
    } else {
      // Deactivation won -> update must fail with BadRequestException and config keeps original AR account
      expect((race[0] as PromiseRejectedResult).reason).toBeInstanceOf(BadRequestException);
      expect(activeConfig.arControlAccountId).toBe(arAccountId);
      expect(altAccount.isActive).toBe(false);
    }
  });

  it('Test C: persists AuditLog payloads with actor, module, action, configId, before, and after snapshots', async () => {
    const created = await service.createConfig(buildValidDto(), actorId);
    createdConfigIds.push(created.id);

    await service.updateConfig(
      { fiscalYearStartMonth: 4, fxGainLossAccountId: fxExpenseId },
      actorId,
    );

    const logs = await prisma.auditLog.findMany({
      where: { userId: actorId, module: 'ACCOUNTING_CONFIG' },
      orderBy: { createdAt: 'asc' },
    });

    expect(logs).toHaveLength(2);
    expect(logs[0].action).toBe('ACCOUNTING_CONFIG_CREATED');
    expect(logs[0].userId).toBe(actorId);
    const createdPayload = JSON.parse(logs[0].description ?? '{}');
    expect(createdPayload.configId).toBe(created.id);
    expect(createdPayload.after.fiscalYearStartMonth).toBe(1);
    expect(createdPayload.after.fxGainLossAccountId).toBe(fxRevenueId);

    expect(logs[1].action).toBe('ACCOUNTING_CONFIG_UPDATED');
    expect(logs[1].userId).toBe(actorId);
    const updatedPayload = JSON.parse(logs[1].description ?? '{}');
    expect(updatedPayload.configId).toBe(created.id);
    expect(updatedPayload.before.fiscalYearStartMonth).toBe(1);
    expect(updatedPayload.before.fxGainLossAccountId).toBe(fxRevenueId);
    expect(updatedPayload.after.fiscalYearStartMonth).toBe(4);
    expect(updatedPayload.after.fxGainLossAccountId).toBe(fxExpenseId);
  });

  it('Test D: rolls back configuration update and AuditLog insert on transaction failure', async () => {
    const created = await service.createConfig(buildValidDto(), actorId);
    createdConfigIds.push(created.id);

    const abortingPrisma = new Proxy(prisma, {
      get(target, prop, receiver) {
        if (prop === '$transaction') {
          return async (cb: (tx: unknown) => Promise<unknown>) =>
            target.$transaction(async (realTx) => {
              await cb(realTx);
              throw new Error('CONTROLLED_AUDIT_ABORT');
            });
        }
        return Reflect.get(target, prop, receiver);
      },
    });
    const abortingService = new AccountingConfigService(
      abortingPrisma as unknown as PrismaService,
    );

    await expect(
      abortingService.updateConfig({ fiscalYearStartMonth: 12 }, actorId),
    ).rejects.toThrow('CONTROLLED_AUDIT_ABORT');

    const persisted = await service.getActiveConfig();
    expect(persisted.fiscalYearStartMonth).toBe(1);

    const updateLogs = await prisma.auditLog.findMany({
      where: { userId: actorId, module: 'ACCOUNTING_CONFIG', action: 'ACCOUNTING_CONFIG_UPDATED' },
    });
    expect(updateLogs).toHaveLength(0);
  });

  it('preserves pre-existing active AccountingConfig rows during test-owned cleanup', async () => {
    const preExisting = await prisma.accountingConfig.create({
      data: {
        baseCurrencyId,
        fiscalYearStartMonth: 1,
        arControlAccountId: arAccountId,
        apControlAccountId: apAccountId,
        fxGainLossAccountId: fxRevenueId,
        retainedEarningsAccountId: reAccountId,
        isActive: true,
      },
    });

    try {
      await expect(service.createConfig(buildValidDto(), actorId)).rejects.toThrow(
        ConflictException,
      );
      expect(createdConfigIds).not.toContain(preExisting.id);

      if (createdConfigIds.length > 0) {
        await prisma.accountingConfig.deleteMany({
          where: { id: { in: createdConfigIds } },
        });
        createdConfigIds.length = 0;
      }

      const stillThere = await prisma.accountingConfig.findUnique({
        where: { id: preExisting.id },
      });
      expect(stillThere).not.toBeNull();
      expect(stillThere?.isActive).toBe(true);
    } finally {
      await prisma.accountingConfig.deleteMany({ where: { id: preExisting.id } });
    }
  });

  async function createJournalWithStatus(status: JournalEntryStatus) {
    return prisma.journalEntry.create({
      data: {
        entryNumber: `JE-${randomUUID().slice(0, 8)}`,
        entryDate: new Date('2026-01-15T00:00:00.000Z'),
        postingDate:
          status === JournalEntryStatus.POSTED || status === JournalEntryStatus.REVERSED
            ? new Date('2026-01-15T00:00:00.000Z')
            : null,
        fiscalYearId,
        accountingPeriodId,
        currencyId: baseCurrencyId,
        baseCurrencyId,
        description: `Test journal ${status}`,
        status,
        createdById: actorId,
      },
    });
  }

  it('allows critical configuration changes when only DRAFT, PENDING_APPROVAL, or VOIDED journals exist', async () => {
    const created = await service.createConfig(buildValidDto(), actorId);
    createdConfigIds.push(created.id);

    await createJournalWithStatus(JournalEntryStatus.DRAFT);
    await createJournalWithStatus(JournalEntryStatus.PENDING_APPROVAL);
    await createJournalWithStatus(JournalEntryStatus.VOIDED);

    const updated = await service.updateConfig(
      {
        baseCurrencyId: altBaseCurrencyId,
        arControlAccountId: altArAccountId,
        fxGainLossAccountId: fxExpenseId,
      },
      actorId,
    );
    expect(updated.baseCurrencyId).toBe(altBaseCurrencyId);
    expect(updated.arControlAccountId).toBe(altArAccountId);
    expect(updated.fxGainLossAccountId).toBe(fxExpenseId);
  });

  it('rejects changing all 5 protected fields when a POSTED journal exists, while allowing unchanged values and fiscalYearStartMonth', async () => {
    const created = await service.createConfig(buildValidDto(), actorId);
    createdConfigIds.push(created.id);

    await createJournalWithStatus(JournalEntryStatus.POSTED);

    await expect(
      service.updateConfig({ baseCurrencyId: altBaseCurrencyId }, actorId),
    ).rejects.toThrow(ConflictException);
    await expect(
      service.updateConfig({ arControlAccountId: altArAccountId }, actorId),
    ).rejects.toThrow(ConflictException);
    await expect(
      service.updateConfig({ apControlAccountId: altArAccountId }, actorId),
    ).rejects.toThrow(ConflictException);
    await expect(
      service.updateConfig({ fxGainLossAccountId: fxExpenseId }, actorId),
    ).rejects.toThrow(ConflictException);
    await expect(
      service.updateConfig({ retainedEarningsAccountId: altArAccountId }, actorId),
    ).rejects.toThrow(ConflictException);

    const persisted = await service.getActiveConfig();
    expect(persisted.baseCurrencyId).toBe(baseCurrencyId);
    expect(persisted.arControlAccountId).toBe(arAccountId);

    const updated = await service.updateConfig(
      {
        baseCurrencyId,
        arControlAccountId: arAccountId,
        apControlAccountId: apAccountId,
        fxGainLossAccountId: fxRevenueId,
        retainedEarningsAccountId: reAccountId,
        fiscalYearStartMonth: 7,
      },
      actorId,
    );
    expect(updated.fiscalYearStartMonth).toBe(7);
  });

  it('rejects changing fxGainLossAccountId when a REVERSED journal exists', async () => {
    const created = await service.createConfig(buildValidDto(), actorId);
    createdConfigIds.push(created.id);

    await createJournalWithStatus(JournalEntryStatus.REVERSED);

    await expect(
      service.updateConfig({ fxGainLossAccountId: fxExpenseId }, actorId),
    ).rejects.toThrow(ConflictException);
  });

  it('Concurrency Scenario A: posting obtains FOR SHARE lock first; updateConfig waits and then rejects with ConflictException', async () => {
    const created = await service.createConfig(buildValidDto(), actorId);
    createdConfigIds.push(created.id);

    const events: string[] = [];
    let markLockAcquired!: () => void;
    const lockAcquired = new Promise<void>((resolve) => {
      markLockAcquired = resolve;
    });
    let releasePostingTx!: () => void;
    const postingGate = new Promise<void>((resolve) => {
      releasePostingTx = resolve;
    });

    const postingPromise = prisma.$transaction(async (tx) => {
      await tx.$executeRaw`
        SELECT id
        FROM accounting_configs
        WHERE is_active = true
        ORDER BY id ASC
        FOR SHARE
      `;
      events.push('posting_acquired_for_share');
      markLockAcquired();

      await postingGate;

      await tx.journalEntry.create({
        data: {
          entryNumber: `JE-CONC-A-${randomUUID().slice(0, 6)}`,
          entryDate: new Date('2026-01-15T00:00:00.000Z'),
          postingDate: new Date('2026-01-15T00:00:00.000Z'),
          fiscalYearId,
          accountingPeriodId,
          currencyId: baseCurrencyId,
          baseCurrencyId,
          description: 'Concurrent posted journal A',
          status: JournalEntryStatus.POSTED,
          createdById: actorId,
        },
      });
      events.push('posting_created_journal');
    });

    await lockAcquired;

    let updateSettled = false;
    const updatePromise = service2
      .updateConfig({ arControlAccountId: altArAccountId }, actorId)
      .then(
        () => {
          updateSettled = true;
          events.push('update_succeeded_unexpectedly');
        },
        (err) => {
          updateSettled = true;
          events.push('update_rejected');
          return err;
        },
      );

    // Yield to event loop so updatePromise reaches FOR UPDATE wait on PostgreSQL
    await new Promise((r) => setTimeout(r, 150));
    expect(updateSettled).toBe(false);

    releasePostingTx();
    await postingPromise;
    events.push('posting_committed');

    const updateErr = await updatePromise;
    expect(updateErr).toBeInstanceOf(ConflictException);
    expect(events).toEqual([
      'posting_acquired_for_share',
      'posting_created_journal',
      'posting_committed',
      'update_rejected',
    ]);

    const active = await service.getActiveConfig();
    expect(active.arControlAccountId).toBe(arAccountId);
  });

  it('Concurrency Scenario B: updateConfig obtains FOR UPDATE lock first; posting waits and reads committed config', async () => {
    const created = await service.createConfig(buildValidDto(), actorId);
    createdConfigIds.push(created.id);

    const events: string[] = [];
    let markUpdateLocked!: () => void;
    const updateLocked = new Promise<void>((resolve) => {
      markUpdateLocked = resolve;
    });
    let releaseUpdateTx!: () => void;
    const updateGate = new Promise<void>((resolve) => {
      releaseUpdateTx = resolve;
    });

    const holdingPrisma = new Proxy(prisma, {
      get(target, prop, receiver) {
        if (prop === '$transaction') {
          return async (cb: (tx: unknown) => Promise<unknown>) =>
            target.$transaction(async (realTx) => {
              const res = await cb(realTx);
              events.push('update_applied_holding_lock');
              markUpdateLocked();
              await updateGate;
              return res;
            });
        }
        return Reflect.get(target, prop, receiver);
      },
    });
    const holdingService = new AccountingConfigService(
      holdingPrisma as unknown as PrismaService,
    );

    const updatePromise = holdingService
      .updateConfig({ arControlAccountId: altArAccountId }, actorId)
      .then((res) => {
        events.push('update_committed');
        return res;
      });

    await updateLocked;

    let observedArAccountId: string | null = null;
    const postingPromise = prisma2.$transaction(async (tx) => {
      const rows = await tx.$queryRaw<Array<{ ar_control_account_id: string | null }>>`
        SELECT ar_control_account_id
        FROM accounting_configs
        WHERE is_active = true
        ORDER BY id ASC
        FOR SHARE
      `;
      observedArAccountId = rows[0]?.ar_control_account_id ?? null;
      events.push('posting_acquired_for_share');
    });

    await new Promise((r) => setTimeout(r, 150));
    expect(observedArAccountId).toBeNull();

    releaseUpdateTx();
    await Promise.all([updatePromise, postingPromise]);

    expect(observedArAccountId).toBe(altArAccountId);
    expect(events).toEqual([
      'update_applied_holding_lock',
      'update_committed',
      'posting_acquired_for_share',
    ]);
  });
});
