import { PrismaClient } from '@prisma/client';
import { randomUUID } from 'node:crypto';
import {
  ApprovalWorkflowPolicyService,
  DEFAULT_JOURNAL_WORKFLOW_POLICY,
  JOURNAL_WORKFLOW_POLICY_KEY,
} from '../approvals/approval-workflow-policy.service.js';
import { PrismaService } from '../database/prisma.service.js';
import { SystemSettingsService } from './system-settings.service.js';

const testDbUrl = process.env.TEST_DATABASE_URL;

describe.skipIf(!testDbUrl)('SystemSettings PostgreSQL Integration', () => {
  let prisma: PrismaClient;
  let prisma2: PrismaClient;
  let prisma3: PrismaClient;
  let service: SystemSettingsService;
  let service2: SystemSettingsService;
  let workflowPolicyService: ApprovalWorkflowPolicyService;

  const runSuffix = randomUUID().slice(0, 6).toUpperCase();
  const testStartTime = new Date();
  let actorId: string;
  let preExistingPolicyRow: {
    id: string;
    valueJson: unknown;
    description: string | null;
    updatedById: string | null;
  } | null = null;

  const createdSettingKeys: string[] = [];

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

    workflowPolicyService = new ApprovalWorkflowPolicyService();
    service = new SystemSettingsService(
      prisma as unknown as PrismaService,
      workflowPolicyService,
    );
    service2 = new SystemSettingsService(
      prisma2 as unknown as PrismaService,
      workflowPolicyService,
    );

    const existingUser = await prisma.user.findFirst({ select: { id: true } });
    if (!existingUser) {
      throw new Error('Expected at least one seeded user in test database');
    }
    actorId = existingUser.id;

    const existingPolicy = await prisma.systemSetting.findUnique({
      where: { key: JOURNAL_WORKFLOW_POLICY_KEY },
      select: { id: true, valueJson: true, description: true, updatedById: true },
    });
    if (existingPolicy) {
      preExistingPolicyRow = existingPolicy;
    }
  });

  afterAll(async () => {
    await prisma.auditLog.deleteMany({
      where: {
        module: 'SYSTEM_SETTINGS',
        action: 'JOURNAL_WORKFLOW_POLICY_UPDATED',
        userId: actorId,
        createdAt: { gte: testStartTime },
      },
    });
    if (createdSettingKeys.length > 0) {
      await prisma.systemSetting.deleteMany({
        where: { key: { in: createdSettingKeys } },
      });
    }
    if (preExistingPolicyRow) {
      await prisma.systemSetting.upsert({
        where: { key: JOURNAL_WORKFLOW_POLICY_KEY },
        update: {
          valueJson: preExistingPolicyRow.valueJson as never,
          description: preExistingPolicyRow.description,
          updatedById: preExistingPolicyRow.updatedById,
        },
        create: {
          key: JOURNAL_WORKFLOW_POLICY_KEY,
          valueJson: preExistingPolicyRow.valueJson as never,
          description: preExistingPolicyRow.description,
          updatedById: preExistingPolicyRow.updatedById,
        },
      });
    } else {
      await prisma.systemSetting.deleteMany({
        where: { key: JOURNAL_WORKFLOW_POLICY_KEY },
      });
    }
    await prisma.$disconnect();
    await prisma2.$disconnect();
    await prisma3.$disconnect();
  });

  it('handles defaults when row is absent, single/multi/empty PATCH with exact AuditLog, and isolates unrelated settings', async () => {
    const unrelatedKey = `test.unrelated_setting_${runSuffix}`;
    await prisma.systemSetting.create({
      data: {
        key: unrelatedKey,
        valueJson: { secretPlaceholder: 'top-secret-value', note: 'untouched' },
        description: 'Unrelated setting',
      },
    });
    createdSettingKeys.push(unrelatedKey);

    if (!preExistingPolicyRow) {
      const missingRow = await prisma.systemSetting.findUnique({
        where: { key: JOURNAL_WORKFLOW_POLICY_KEY },
      });
      expect(missingRow).toBeNull();
    }

    const initial = await service.getJournalWorkflowPolicy();
    expect(Object.keys(initial).sort()).toEqual(
      Object.keys(DEFAULT_JOURNAL_WORKFLOW_POLICY).sort(),
    );
    expect((initial as Record<string, unknown>)[unrelatedKey]).toBeUndefined();
    expect((initial as Record<string, unknown>).secretPlaceholder).toBeUndefined();

    // 1. Single-field PATCH (uses defaults if row did not exist yet)
    const singleUpdated = await service.updateJournalWorkflowPolicy(
      { allowManualFxOverride: true },
      actorId,
    );
    expect(singleUpdated).toEqual({
      ...initial,
      allowManualFxOverride: true,
    });

    const storedAfterSingle = await prisma.systemSetting.findUniqueOrThrow({
      where: { key: JOURNAL_WORKFLOW_POLICY_KEY },
    });
    expect(storedAfterSingle.valueJson).toEqual(singleUpdated);

    const logsAfterSingle = await prisma.auditLog.findMany({
      where: {
        module: 'SYSTEM_SETTINGS',
        action: 'JOURNAL_WORKFLOW_POLICY_UPDATED',
        userId: actorId,
        createdAt: { gte: testStartTime },
      },
      orderBy: { createdAt: 'asc' },
    });
    expect(logsAfterSingle).toHaveLength(1);
    expect(JSON.parse(logsAfterSingle[0].description ?? '{}')).toEqual({
      entityType: 'SystemSetting',
      key: JOURNAL_WORKFLOW_POLICY_KEY,
      before: initial,
      after: singleUpdated,
    });

    // 2. Multi-field PATCH preserves previously updated + omitted fields
    const multiUpdated = await service.updateJournalWorkflowPolicy(
      {
        requireApprovalForReversal: false,
        entryNumberAllocationTiming: 'ON_CREATE',
      },
      actorId,
    );
    expect(multiUpdated).toEqual({
      ...singleUpdated,
      requireApprovalForReversal: false,
      entryNumberAllocationTiming: 'ON_CREATE',
    });

    // 3. Empty PATCH preserves all fields and records AuditLog with before === after
    const emptyPatched = await service.updateJournalWorkflowPolicy({}, actorId);
    expect(emptyPatched).toEqual(multiUpdated);

    const logsAfterEmpty = await prisma.auditLog.findMany({
      where: {
        module: 'SYSTEM_SETTINGS',
        action: 'JOURNAL_WORKFLOW_POLICY_UPDATED',
        userId: actorId,
        createdAt: { gte: testStartTime },
      },
      orderBy: { createdAt: 'asc' },
    });
    expect(logsAfterEmpty).toHaveLength(3);
    expect(JSON.parse(logsAfterEmpty[2].description ?? '{}')).toEqual({
      entityType: 'SystemSetting',
      key: JOURNAL_WORKFLOW_POLICY_KEY,
      before: multiUpdated,
      after: multiUpdated,
    });

    // Unrelated setting untouched
    const unrelated = await prisma.systemSetting.findUniqueOrThrow({
      where: { key: unrelatedKey },
    });
    expect(unrelated.valueJson).toEqual({
      secretPlaceholder: 'top-secret-value',
      note: 'untouched',
    });

    // ApprovalWorkflowPolicyService.readAndSnapshotJournalWorkflowPolicy sees the updated policy
    const snapshot = await prisma.$transaction((tx) =>
      workflowPolicyService.readAndSnapshotJournalWorkflowPolicy(tx),
    );
    expect(snapshot.allowManualFxOverride).toBe(true);
    expect(snapshot.requireApprovalForReversal).toBe(false);
    expect(snapshot.entryNumberAllocationTiming).toBe('ON_CREATE');
  });

  it('serializes overlapping PATCHes across two independent PostgreSQL connections via pg_advisory_xact_lock without losing either field', async () => {
    // Ensure clean known baseline
    await service.updateJournalWorkflowPolicy(
      { ...DEFAULT_JOURNAL_WORKFLOW_POLICY },
      actorId,
    );

    const gateKey = `test_ss_gate_${runSuffix}`;
    const fnName = `fn_test_ss_gate_${runSuffix.toLowerCase()}`;
    const trgName = `trg_test_ss_gate_${runSuffix.toLowerCase()}`;

    let firstSettled = false;
    let secondSettled = false;
    let sawFirstWaitingOnGate = false;
    let sawSecondBlockedByFirst = false;

    await prisma3.$executeRawUnsafe(
      `SELECT pg_advisory_lock(hashtext('${gateKey}'))`,
    );

    let firstUpdate!: Promise<unknown>;
    let secondUpdate!: Promise<unknown>;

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
        WHEN (NEW."user_id" = '${actorId}'::uuid AND NEW."action" = 'JOURNAL_WORKFLOW_POLICY_UPDATED')
        EXECUTE FUNCTION "${fnName}"();
      `);

      firstUpdate = service
        .updateJournalWorkflowPolicy({ allowCreatorToPost: true }, actorId)
        .finally(() => {
          firstSettled = true;
        });

      let firstPid: number | null = null;
      for (let i = 0; i < 60; i += 1) {
        const waitingOnGate = await prisma3.$queryRaw<Array<{ pid: number }>>`
          SELECT a.pid
          FROM pg_stat_activity a
          JOIN pg_locks l ON l.pid = a.pid
          WHERE a.datname = current_database()
            AND a.wait_event_type = 'Lock'
            AND a.wait_event = 'advisory'
            AND a.state = 'active'
            AND a.pid <> pg_backend_pid()
            AND l.locktype = 'advisory'
            AND l.granted = false
        `;
        if (waitingOnGate.length > 0) {
          firstPid = waitingOnGate[0].pid;
          sawFirstWaitingOnGate = true;
          break;
        }
        await new Promise((r) => setTimeout(r, 20));
      }
      expect(sawFirstWaitingOnGate).toBe(true);
      expect(firstPid).not.toBeNull();

      secondUpdate = service2
        .updateJournalWorkflowPolicy({ allowManualFxOverride: true }, actorId)
        .finally(() => {
          secondSettled = true;
        });

      for (let i = 0; i < 60; i += 1) {
        const blockedRows = await prisma3.$queryRaw<
          Array<{ pid: number; blocking_pids: number[] }>
        >`
          SELECT a.pid, pg_blocking_pids(a.pid) AS blocking_pids
          FROM pg_stat_activity a
          JOIN pg_locks l ON l.pid = a.pid
          WHERE a.datname = current_database()
            AND a.wait_event_type = 'Lock'
            AND a.wait_event = 'advisory'
            AND a.state = 'active'
            AND a.pid <> pg_backend_pid()
            AND a.pid <> ${firstPid}
            AND l.locktype = 'advisory'
            AND l.granted = false
        `;
        if (
          blockedRows.length > 0 &&
          blockedRows[0].blocking_pids.includes(firstPid!)
        ) {
          sawSecondBlockedByFirst = true;
          break;
        }
        await new Promise((r) => setTimeout(r, 20));
      }

      expect(sawSecondBlockedByFirst).toBe(true);
      expect(firstSettled).toBe(false);
      expect(secondSettled).toBe(false);
    } finally {
      await prisma3
        .$executeRawUnsafe(
          `SELECT pg_advisory_unlock(hashtext('${gateKey}'))`,
        )
        .catch(() => {});
      await Promise.allSettled([firstUpdate, secondUpdate]);
      await prisma3.$executeRawUnsafe(
        `DROP TRIGGER IF EXISTS "${trgName}" ON "audit_logs";`,
      );
      await prisma3.$executeRawUnsafe(`DROP FUNCTION IF EXISTS "${fnName}"();`);
    }

    await Promise.all([firstUpdate, secondUpdate]);
    const finalPolicy = await service.getJournalWorkflowPolicy();
    expect(finalPolicy.allowCreatorToPost).toBe(true);
    expect(finalPolicy.allowManualFxOverride).toBe(true);
    expect(finalPolicy.requireApprovalForManualPost).toBe(
      DEFAULT_JOURNAL_WORKFLOW_POLICY.requireApprovalForManualPost,
    );
  });

  it('rolls back policy update atomically when AuditLog insertion fails and leaves no partial AuditLog', async () => {
    await service.updateJournalWorkflowPolicy(
      { ...DEFAULT_JOURNAL_WORKFLOW_POLICY },
      actorId,
    );

    const beforeAuditCount = await prisma.auditLog.count({
      where: {
        module: 'SYSTEM_SETTINGS',
        action: 'JOURNAL_WORKFLOW_POLICY_UPDATED',
        userId: actorId,
      },
    });

    const fnName = `fn_test_ss_audit_${runSuffix.toLowerCase()}`;
    const trgName = `trg_test_ss_audit_${runSuffix.toLowerCase()}`;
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
        WHEN (NEW."user_id" = '${actorId}'::uuid AND NEW."action" = 'JOURNAL_WORKFLOW_POLICY_UPDATED')
        EXECUTE FUNCTION "${fnName}"();
      `);

      await expect(
        service.updateJournalWorkflowPolicy(
          { allowCreatorToApprove: true },
          actorId,
        ),
      ).rejects.toThrow();

      const afterFail = await service.getJournalWorkflowPolicy();
      expect(afterFail).toEqual(DEFAULT_JOURNAL_WORKFLOW_POLICY);

      const afterAuditCount = await prisma.auditLog.count({
        where: {
          module: 'SYSTEM_SETTINGS',
          action: 'JOURNAL_WORKFLOW_POLICY_UPDATED',
          userId: actorId,
        },
      });
      expect(afterAuditCount).toBe(beforeAuditCount);
    } finally {
      await prisma.$executeRawUnsafe(
        `DROP TRIGGER IF EXISTS "${trgName}" ON "audit_logs";`,
      );
      await prisma.$executeRawUnsafe(`DROP FUNCTION IF EXISTS "${fnName}"();`);
    }
  });
});
