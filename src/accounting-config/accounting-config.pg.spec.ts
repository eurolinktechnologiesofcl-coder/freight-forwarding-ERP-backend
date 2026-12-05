import { BadRequestException, ConflictException, NotFoundException } from '@nestjs/common';
import { AccountType, PrismaClient } from '@prisma/client';
import { randomUUID } from 'node:crypto';
import { ChartOfAccountsService } from '../chart-of-accounts/chart-of-accounts.service.js';
import type { PrismaService } from '../database/prisma.service.js';
import { AccountingConfigService } from './accounting-config.service.js';

const testDbUrl = process.env.TEST_DATABASE_URL;

describe.skipIf(!testDbUrl)('AccountingConfigService PostgreSQL Integration', () => {
  let prisma: PrismaClient;
  let service: AccountingConfigService;
  let chartOfAccountsService: ChartOfAccountsService;
  let actorId: string;
  let baseCurrencyId: string;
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
  const createdConfigIds: string[] = [];
  const createdAccountIds: string[] = [];
  const createdCurrencyIds: string[] = [];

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

    service = new AccountingConfigService(prisma as unknown as PrismaService);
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

    const existingBase = await prisma.currency.findFirst({ where: { isBase: true } });
    if (existingBase) {
      baseCurrencyId = existingBase.id;
    } else {
      const baseCur = await prisma.currency.create({
        data: {
          code: `B${suffix.slice(0, 5)}`,
          name: `Base Currency ${suffix}`,
          decimalPlaces: 2,
          isBase: true,
          isActive: true,
        },
      });
      baseCurrencyId = baseCur.id;
      createdCurrencyIds.push(baseCur.id);
    }

    const [nonBase, inactiveCur] = await Promise.all([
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
    nonBaseCurrencyId = nonBase.id;
    inactiveCurrencyId = inactiveCur.id;
    createdCurrencyIds.push(nonBase.id, inactiveCur.id);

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
  });

  afterEach(async () => {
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
    if (createdConfigIds.length > 0) {
      await prisma.accountingConfig.deleteMany({ where: { id: { in: createdConfigIds } } });
    }
    await prisma.auditLog.deleteMany({ where: { userId: actorId } });
    if (createdAccountIds.length > 0) {
      await prisma.chartOfAccount.deleteMany({ where: { id: { in: createdAccountIds } } });
    }
    if (createdCurrencyIds.length > 0) {
      await prisma.currency.deleteMany({ where: { id: { in: createdCurrencyIds } } });
    }
    if (actorId) {
      await prisma.user.deleteMany({ where: { id: actorId } });
    }
    await prisma.$disconnect();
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
});
