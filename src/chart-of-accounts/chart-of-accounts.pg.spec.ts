import { BadRequestException, ConflictException, NotFoundException } from '@nestjs/common';
import { AccountType, PrismaClient } from '@prisma/client';
import { randomUUID } from 'node:crypto';
import type { PrismaService } from '../database/prisma.service.js';
import { ChartOfAccountsService } from './chart-of-accounts.service.js';

const testDbUrl = process.env.TEST_DATABASE_URL;

describe.skipIf(!testDbUrl)('ChartOfAccountsService PostgreSQL Integration', () => {
  let prisma: PrismaClient;
  let service: ChartOfAccountsService;
  let actorId: string;
  let currencyId: string;
  let activeConfigId: string;
  const createdAccountIds: string[] = [];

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
    service = new ChartOfAccountsService(prisma as unknown as PrismaService);

    const suffix = randomUUID().slice(0, 8);
    const user = await prisma.user.create({
      data: {
        name: 'COA PG Tester',
        email: `coa-pg-${suffix}@example.com`,
        passwordHash: 'hash',
      },
    });
    actorId = user.id;

    const currency = await prisma.currency.create({
      data: {
        code: `T${suffix.slice(0, 5).toUpperCase()}`,
        name: `Test Currency ${suffix}`,
        decimalPlaces: 2,
        isBase: false,
      },
    });
    currencyId = currency.id;
  });

  afterAll(async () => {
    if (activeConfigId) {
      await prisma.accountingConfig.deleteMany({ where: { id: activeConfigId } });
    }
    if (createdAccountIds.length > 0) {
      await prisma.chartOfAccount.updateMany({
        where: { id: { in: createdAccountIds } },
        data: { parentId: null },
      });
      await prisma.chartOfAccount.deleteMany({
        where: { id: { in: createdAccountIds } },
      });
    }
    await prisma.auditLog.deleteMany({ where: { userId: actorId } });
    if (currencyId) {
      await prisma.currency.deleteMany({ where: { id: currencyId } });
    }
    if (actorId) {
      await prisma.user.deleteMany({ where: { id: actorId } });
    }
    await prisma.$disconnect();
  });

  it('creates, reads, lists, updates, rejects cycles, and enforces AuditLog & AccountingConfig protection', async () => {
    const suffix = randomUUID().slice(0, 6).toUpperCase();

    const root = await service.createAccount(
      {
        accountCode: `AST-${suffix}`,
        name: 'Current Assets',
        accountType: AccountType.ASSET,
        isPosting: false,
      },
      actorId,
    );
    createdAccountIds.push(root.id);

    const child = await service.createAccount(
      {
        accountCode: `AR-${suffix}`,
        name: 'Accounts Receivable',
        accountType: AccountType.ASSET,
        parentId: root.id,
        isPosting: true,
      },
      actorId,
    );
    createdAccountIds.push(child.id);

    const fetched = await service.getAccountById(child.id);
    expect(fetched.parent?.id).toBe(root.id);

    const listRes = await service.listAccounts({ parentId: root.id });
    expect(listRes.data.some((a) => a.id === child.id)).toBe(true);

    // Duplicate account code rejected
    await expect(
      service.createAccount(
        {
          accountCode: `AR-${suffix}`,
          name: 'Dup AR',
          accountType: AccountType.ASSET,
        },
        actorId,
      ),
    ).rejects.toThrow(ConflictException);

    // Self-parent rejected
    await expect(
      service.updateAccount(root.id, { parentId: root.id }, actorId),
    ).rejects.toThrow(BadRequestException);

    // Indirect cycle rejected: root -> child (child already has parent root)
    await expect(
      service.updateAccount(root.id, { parentId: child.id }, actorId),
    ).rejects.toThrow(BadRequestException);

    // Concurrent cycle attempt serialized by advisory lock
    const nodeA = await service.createAccount(
      { accountCode: `CA-${suffix}`, name: 'Node A', accountType: AccountType.EXPENSE },
      actorId,
    );
    const nodeB = await service.createAccount(
      { accountCode: `CB-${suffix}`, name: 'Node B', accountType: AccountType.EXPENSE },
      actorId,
    );
    createdAccountIds.push(nodeA.id, nodeB.id);

    const concurrentResults = await Promise.allSettled([
      service.updateAccount(nodeA.id, { parentId: nodeB.id }, actorId),
      service.updateAccount(nodeB.id, { parentId: nodeA.id }, actorId),
    ]);
    const fulfilledCount = concurrentResults.filter((r) => r.status === 'fulfilled').length;
    const rejectedCount = concurrentResults.filter((r) => r.status === 'rejected').length;
    expect(fulfilledCount).toBe(1);
    expect(rejectedCount).toBe(1);

    // Deactivation blocked if referenced by active AccountingConfig
    const apAcc = await service.createAccount(
      { accountCode: `AP-${suffix}`, name: 'AP', accountType: AccountType.LIABILITY },
      actorId,
    );
    const fxAcc = await service.createAccount(
      { accountCode: `FX-${suffix}`, name: 'FX', accountType: AccountType.REVENUE },
      actorId,
    );
    const reAcc = await service.createAccount(
      { accountCode: `RE-${suffix}`, name: 'RE', accountType: AccountType.EQUITY },
      actorId,
    );
    createdAccountIds.push(apAcc.id, fxAcc.id, reAcc.id);

    const cfg = await prisma.accountingConfig.create({
      data: {
        baseCurrencyId: currencyId,
        fiscalYearStartMonth: 1,
        arControlAccountId: child.id,
        apControlAccountId: apAcc.id,
        fxGainLossAccountId: fxAcc.id,
        retainedEarningsAccountId: reAcc.id,
        isActive: true,
        effectiveFrom: new Date(),
        updatedById: actorId,
      },
    });
    activeConfigId = cfg.id;

    await expect(service.deactivateAccount(child.id, actorId)).rejects.toThrow(ConflictException);

    // Active-child deactivation protection: root has active child -> rejected
    await expect(service.deactivateAccount(root.id, actorId)).rejects.toThrow(ConflictException);

    // Deactivate an account with only inactive children -> succeeds
    const groupParent = await service.createAccount(
      { accountCode: `GP-${suffix}`, name: 'Group Parent', accountType: AccountType.EXPENSE },
      actorId,
    );
    const groupChild = await service.createAccount(
      {
        accountCode: `GC-${suffix}`,
        name: 'Group Child',
        accountType: AccountType.EXPENSE,
        parentId: groupParent.id,
      },
      actorId,
    );
    createdAccountIds.push(groupParent.id, groupChild.id);

    await expect(service.deactivateAccount(groupParent.id, actorId)).rejects.toThrow(
      ConflictException,
    );
    await service.deactivateAccount(groupChild.id, actorId);
    const deactivatedGroupParent = await service.deactivateAccount(groupParent.id, actorId);
    expect(deactivatedGroupParent.isActive).toBe(false);

    // Concurrent child creation vs. parent deactivation
    const raceParentCreate = await service.createAccount(
      { accountCode: `RP1-${suffix}`, name: 'Race Parent 1', accountType: AccountType.EXPENSE },
      actorId,
    );
    createdAccountIds.push(raceParentCreate.id);

    const createVsDeactivate = await Promise.allSettled([
      service.createAccount(
        {
          accountCode: `RC1-${suffix}`,
          name: 'Race Child 1',
          accountType: AccountType.EXPENSE,
          parentId: raceParentCreate.id,
        },
        actorId,
      ),
      service.deactivateAccount(raceParentCreate.id, actorId),
    ]);
    for (const outcome of createVsDeactivate) {
      if (outcome.status === 'fulfilled' && outcome.value.id !== raceParentCreate.id) {
        createdAccountIds.push(outcome.value.id);
      }
    }
    expect(createVsDeactivate.filter((r) => r.status === 'fulfilled')).toHaveLength(1);
    expect(createVsDeactivate.filter((r) => r.status === 'rejected')).toHaveLength(1);

    const parentCreateAfterRace = await service.getAccountById(raceParentCreate.id);
    if (!parentCreateAfterRace.isActive) {
      const activeChildren = await service.listAccounts({
        parentId: raceParentCreate.id,
        isActive: true,
      });
      expect(activeChildren.data).toHaveLength(0);
    }

    // Concurrent reparenting vs. parent deactivation
    const raceParentReparent = await service.createAccount(
      { accountCode: `RP2-${suffix}`, name: 'Race Parent 2', accountType: AccountType.EXPENSE },
      actorId,
    );
    const raceReparentChild = await service.createAccount(
      { accountCode: `RC2-${suffix}`, name: 'Race Child 2', accountType: AccountType.EXPENSE },
      actorId,
    );
    createdAccountIds.push(raceParentReparent.id, raceReparentChild.id);

    const reparentVsDeactivate = await Promise.allSettled([
      service.updateAccount(raceReparentChild.id, { parentId: raceParentReparent.id }, actorId),
      service.deactivateAccount(raceParentReparent.id, actorId),
    ]);
    expect(reparentVsDeactivate.filter((r) => r.status === 'fulfilled')).toHaveLength(1);
    expect(reparentVsDeactivate.filter((r) => r.status === 'rejected')).toHaveLength(1);

    const parentReparentAfterRace = await service.getAccountById(raceParentReparent.id);
    if (!parentReparentAfterRace.isActive) {
      const activeChildren = await service.listAccounts({
        parentId: raceParentReparent.id,
        isActive: true,
      });
      expect(activeChildren.data).toHaveLength(0);
    }

    await expect(service.getAccountById(randomUUID())).rejects.toThrow(NotFoundException);
  });

  it('Test A: persists AuditLog rows in PostgreSQL for create, update, and deactivate mutations', async () => {
    const suffix = randomUUID().slice(0, 6).toUpperCase();
    const code = `AUD-${suffix}`;

    const created = await service.createAccount(
      {
        accountCode: code,
        name: 'Audit Test Account',
        accountType: AccountType.EXPENSE,
      },
      actorId,
    );
    createdAccountIds.push(created.id);

    await service.updateAccount(
      created.id,
      { name: 'Audit Test Account Updated' },
      actorId,
    );
    await service.deactivateAccount(created.id, actorId);

    const logs = await prisma.auditLog.findMany({
      where: {
        userId: actorId,
        module: 'CHART_OF_ACCOUNTS',
        description: { contains: code },
      },
      orderBy: { createdAt: 'asc' },
    });

    expect(logs).toHaveLength(3);
    expect(logs.map((l) => l.action)).toEqual([
      'CHART_OF_ACCOUNT_CREATED',
      'CHART_OF_ACCOUNT_UPDATED',
      'CHART_OF_ACCOUNT_DEACTIVATED',
    ]);
    expect(logs[0].userId).toBe(actorId);
    expect(logs[0].description).toBe(`Created chart of account ${code} (Audit Test Account)`);
    expect(logs[1].description).toBe(
      `Updated chart of account ${code} (Audit Test Account Updated)`,
    );
    expect(logs[2].description).toBe(
      `Deactivated chart of account ${code} (Audit Test Account Updated)`,
    );
  });

  it('Test B: rolls back both account mutation and AuditLog insert on transaction failure', async () => {
    const suffix = randomUUID().slice(0, 6).toUpperCase();
    const code = `RB-${suffix}`;

    const account = await service.createAccount(
      {
        accountCode: code,
        name: 'Original Name',
        accountType: AccountType.ASSET,
      },
      actorId,
    );
    createdAccountIds.push(account.id);

    // Wrap prisma.$transaction to abort after the real PostgreSQL update + auditLog insert execute
    const abortingPrisma = new Proxy(prisma, {
      get(target, prop, receiver) {
        if (prop === '$transaction') {
          return async (cb: (tx: unknown) => Promise<unknown>) =>
            target.$transaction(async (realTx) => {
              await cb(realTx);
              throw new Error('CONTROLLED_POST_MUTATION_ABORT');
            });
        }
        return Reflect.get(target, prop, receiver);
      },
    });
    const abortingService = new ChartOfAccountsService(
      abortingPrisma as unknown as PrismaService,
    );

    await expect(
      abortingService.updateAccount(account.id, { name: 'Should Roll Back' }, actorId),
    ).rejects.toThrow('CONTROLLED_POST_MUTATION_ABORT');

    const persistedAccount = await prisma.chartOfAccount.findUniqueOrThrow({
      where: { id: account.id },
    });
    expect(persistedAccount.name).toBe('Original Name');

    const updateAuditLogs = await prisma.auditLog.findMany({
      where: {
        userId: actorId,
        module: 'CHART_OF_ACCOUNTS',
        action: 'CHART_OF_ACCOUNT_UPDATED',
        description: { contains: code },
      },
    });
    expect(updateAuditLogs).toHaveLength(0);
  });
});
