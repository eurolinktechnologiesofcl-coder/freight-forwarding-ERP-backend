import {
  ConflictException,
  NotFoundException,
  UnprocessableEntityException,
} from '@nestjs/common';
import {
  ApprovalEntityType,
  ApprovalRequestStatus,
  Prisma,
  PrismaClient,
} from '@prisma/client';
import { randomUUID } from 'node:crypto';
import { ApprovalPolicyService } from '../approvals/approval-policy.service.js';
import { PrismaService } from '../database/prisma.service.js';
import { ApprovalPoliciesService } from './approval-policies.service.js';

const testDbUrl = process.env.TEST_DATABASE_URL;

describe.skipIf(!testDbUrl)('ApprovalPolicies PostgreSQL Integration', () => {
  let prisma: PrismaClient;
  let prisma2: PrismaClient;
  let prisma3: PrismaClient;
  let service: ApprovalPoliciesService;
  let service2: ApprovalPoliciesService;
  let policySelector: ApprovalPolicyService;

  const runSuffix = randomUUID().slice(0, 6).toUpperCase();
  const testStartTime = new Date();

  let actorId: string;
  let activeRoleId: string;
  let secondaryRoleId: string;
  let emptyRoleId: string;
  let baseCurrencyId: string;
  let inactiveCurrencyId: string;

  const createdPolicyIds: string[] = [];
  const createdRoleIds: string[] = [];
  const createdCurrencyIds: string[] = [];

  beforeAll(async () => {
    prisma = new PrismaClient();
    prisma2 = new PrismaClient();
    prisma3 = new PrismaClient();
    await prisma.$connect();
    await prisma2.$connect();
    await prisma3.$connect();

    service = new ApprovalPoliciesService(prisma as unknown as PrismaService);
    service2 = new ApprovalPoliciesService(prisma2 as unknown as PrismaService);
    policySelector = new ApprovalPolicyService();

    const admin = await prisma.user.findFirstOrThrow({
      where: { isActive: true },
      orderBy: { createdAt: 'asc' },
    });
    actorId = admin.id;

    const userRole = await prisma.userRole.findFirstOrThrow({
      where: { user: { isActive: true } },
      select: { roleId: true },
    });
    activeRoleId = userRole.roleId;

    const anotherUserRole = await prisma.userRole.findFirst({
      where: {
        roleId: { not: activeRoleId },
        user: { isActive: true },
      },
      select: { roleId: true },
    });
    secondaryRoleId = anotherUserRole?.roleId ?? activeRoleId;

    const emptyRole = await prisma.role.create({
      data: {
        name: `EMPTY_AP_ROLE_${runSuffix}`,
        description: 'Role with no active users for test',
      },
    });
    emptyRoleId = emptyRole.id;
    createdRoleIds.push(emptyRole.id);

    const activeCfg = await prisma.accountingConfig.findFirst({
      where: { isActive: true },
      select: { baseCurrencyId: true },
    });
    if (activeCfg) {
      baseCurrencyId = activeCfg.baseCurrencyId;
    } else {
      const existingBase = await prisma.currency.findFirstOrThrow({
        where: { isBase: true, isActive: true },
      });
      baseCurrencyId = existingBase.id;
    }

    const ic = await prisma.currency.create({
      data: {
        code: `A${runSuffix.slice(0, 2)}`,
        name: `Policy Inactive ${runSuffix}`,
        decimalPlaces: 2,
        isBase: false,
        isActive: false,
      },
    });
    inactiveCurrencyId = ic.id;
    createdCurrencyIds.push(ic.id);
  });

  afterAll(async () => {
    if (createdPolicyIds.length > 0) {
      await prisma.approvalPolicyStep.deleteMany({
        where: { policyId: { in: createdPolicyIds } },
      });
      await prisma.approvalPolicy.deleteMany({
        where: { id: { in: createdPolicyIds } },
      });
    }
    if (createdRoleIds.length > 0) {
      await prisma.role.deleteMany({ where: { id: { in: createdRoleIds } } });
    }
    if (createdCurrencyIds.length > 0) {
      await prisma.currency.deleteMany({
        where: { id: { in: createdCurrencyIds } },
      });
    }
    await prisma.auditLog.deleteMany({
      where: {
        module: 'APPROVAL_POLICIES',
        createdAt: { gte: testStartTime },
      },
    });
    await prisma.$disconnect();
    await prisma2.$disconnect();
    await prisma3.$disconnect();
  });

  it('creates, lists, retrieves, updates, deactivates policies, validates roles/currencies, and rolls back on failure', async () => {
    // Reject inactive currency, missing role, empty-user role
    await expect(
      service.createPolicy(
        {
          code: `APOL-IC-${runSuffix}`,
          name: 'Inactive Cur',
          entityType: ApprovalEntityType.COSTING_VERSION,
          currencyId: inactiveCurrencyId,
          steps: [{ stepOrder: 1, roleId: activeRoleId }],
        },
        actorId,
      ),
    ).rejects.toThrow(UnprocessableEntityException);

    await expect(
      service.createPolicy(
        {
          code: `APOL-NR-${runSuffix}`,
          name: 'Missing Role',
          entityType: ApprovalEntityType.COSTING_VERSION,
          steps: [{ stepOrder: 1, roleId: randomUUID() }],
        },
        actorId,
      ),
    ).rejects.toThrow(NotFoundException);

    await expect(
      service.createPolicy(
        {
          code: `APOL-ER-${runSuffix}`,
          name: 'Empty Role',
          entityType: ApprovalEntityType.COSTING_VERSION,
          steps: [{ stepOrder: 1, roleId: emptyRoleId }],
        },
        actorId,
      ),
    ).rejects.toThrow(UnprocessableEntityException);

    // Create valid policy with 2 steps
    const p1 = await service.createPolicy(
      {
        code: `apol-1-${runSuffix}`,
        name: `Costing Policy ${runSuffix}`,
        entityType: ApprovalEntityType.COSTING_VERSION,
        currencyId: baseCurrencyId,
        minAmount: 0,
        maxAmount: 5000,
        minMarginPercent: 10.5,
        priority: 9001,
        steps: [
          { stepOrder: 1, roleId: activeRoleId, isRequired: true },
          { stepOrder: 2, roleId: secondaryRoleId, isRequired: false },
        ],
      },
      actorId,
    );
    createdPolicyIds.push(p1.id);

    expect(p1.code).toBe(`APOL-1-${runSuffix}`);
    expect(p1.steps).toHaveLength(2);
    expect(p1.minMarginPercent?.toString()).toBe('10.5');

    // Duplicate active (entityType, priority, currencyId) -> 409
    await expect(
      service.createPolicy(
        {
          code: `APOL-DUPPRI-${runSuffix}`,
          name: 'Dup Priority',
          entityType: ApprovalEntityType.COSTING_VERSION,
          currencyId: baseCurrencyId,
          priority: 9001,
          steps: [{ stepOrder: 1, roleId: activeRoleId }],
        },
        actorId,
      ),
    ).rejects.toThrow(ConflictException);

    // List & Detail
    const listed = await service.listPolicies({
      entityType: ApprovalEntityType.COSTING_VERSION,
      currencyId: baseCurrencyId,
      isActive: true,
      search: `APOL-1-${runSuffix}`,
    });
    expect(listed.data.map((p) => p.id)).toContain(p1.id);

    const detail = await service.getPolicyById(p1.id);
    expect(detail.id).toBe(p1.id);

    // Update policy & replace steps
    const updated = await service.updatePolicy(
      p1.id,
      {
        name: `Updated Policy ${runSuffix}`,
        maxAmount: 9000,
        steps: [{ stepOrder: 1, roleId: secondaryRoleId, isRequired: true }],
      },
      actorId,
    );
    expect(updated.name).toBe(`Updated Policy ${runSuffix}`);
    expect(updated.maxAmount?.toString()).toBe('9000');
    expect(updated.steps).toHaveLength(1);
    expect(updated.steps[0].roleId).toBe(secondaryRoleId);

    // Deactivate & reject double deactivation
    const deactivated = await service.deactivatePolicy(p1.id, actorId);
    expect(deactivated.isActive).toBe(false);

    await expect(service.deactivatePolicy(p1.id, actorId)).rejects.toThrow(
      ConflictException,
    );

    // AuditLog rollback on invalid actorId
    const rbCode = `APOL-RB-${runSuffix}`;
    await expect(
      service.createPolicy(
        {
          code: rbCode,
          name: 'Rollback Test',
          entityType: ApprovalEntityType.COSTING_VERSION,
          priority: 9002,
          steps: [{ stepOrder: 1, roleId: activeRoleId }],
        },
        randomUUID(),
      ),
    ).rejects.toThrow();
    expect(
      await prisma.approvalPolicy.findUnique({ where: { code: rbCode } }),
    ).toBeNull();
  });

  it('serializes policy updates against ApprovalPolicyService.selectPolicyForTarget and preserves ApprovalRequest snapshots', async () => {
    const pol = await service.createPolicy(
      {
        code: `APOL-CONC-${runSuffix}`,
        name: `Concurrent Policy ${runSuffix}`,
        entityType: ApprovalEntityType.COSTING_VERSION,
        currencyId: baseCurrencyId,
        minAmount: 100,
        maxAmount: 10000,
        minMarginPercent: 12,
        priority: 1,
        steps: [{ stepOrder: 1, roleId: activeRoleId, isRequired: true }],
      },
      actorId,
    );
    // pol is referenced by immutable ApprovalRequest in test 2, so it is deactivated at end of test 2 rather than deleted in afterAll

    // Create a minimal CostingVersion + ApprovalRequest referencing pol so we can verify snapshot immutability
    const cust = await prisma.customer.create({
      data: {
        code: `APCU-${runSuffix}`,
        name: `AP Customer ${runSuffix}`,
        isActive: true,
      },
    });
    const enq = await prisma.salesEnquiry.create({
      data: {
        enquiryNo: `APENQ-${runSuffix}`,
        customerId: cust.id,
        mode: 'SEA',
      },
    });
    const costing = await prisma.costing.create({
      data: {
        costingNo: `APCST-${runSuffix}`,
        enquiryId: enq.id,
        createdById: actorId,
      },
    });
    const cv = await prisma.costingVersion.create({
      data: {
        costingId: costing.id,
        versionNo: 1,
        currencyId: baseCurrencyId,
        exchangeRateSnapshot: 1,
        totalBuying: 500,
        marginAmount: 100,
        marginPercent: 20,
        totalSelling: 600,
        validUntil: new Date('2026-12-31T00:00:00.000Z'),
        createdById: actorId,
      },
    });
    const req = await prisma.approvalRequest.create({
      data: {
        entityType: ApprovalEntityType.COSTING_VERSION,
        policyId: pol.id,
        policyCodeSnapshot: pol.code,
        policyNameSnapshot: pol.name,
        minAmountSnapshot: pol.minAmount,
        maxAmountSnapshot: pol.maxAmount,
        minMarginPercentSnapshot: pol.minMarginPercent,
        currencyIdSnapshot: pol.currencyId,
        requestedById: actorId,
        amount: 600,
        currencyId: baseCurrencyId,
        costingVersionId: cv.id,
        status: ApprovalRequestStatus.PENDING,
        steps: {
          create: [
            {
              stepOrder: 1,
              requiredRoleId: activeRoleId,
              isRequired: true,
            },
          ],
        },
      },
    });

    // Concurrency test: conn1 holds pg_advisory_xact_lock_shared (simulating selectPolicyForTarget) while conn2 calls updatePolicy
    let releaseSelect!: () => void;
    const pausedSelect = new Promise<void>((r) => {
      releaseSelect = r;
    });
    let selectLocked!: () => void;
    const selectLockedPromise = new Promise<void>((r) => {
      selectLocked = r;
    });

    const selectTx = prisma.$transaction(async (tx) => {
      await policySelector.selectPolicyForTarget(tx, {
        entityType: ApprovalEntityType.COSTING_VERSION,
        targetId: cv.id,
        createdById: actorId,
        currencyId: baseCurrencyId,
        baseCurrencyId,
        transactionAmount: new Prisma.Decimal(600),
        baseAmount: new Prisma.Decimal(600),
        workflowPolicySnapshot: null,
      });
      selectLocked();
      await pausedSelect;
    });

    await selectLockedPromise;
    const updatePromise = service2.updatePolicy(
      pol.id,
      {
        name: `Mutated Policy Name ${runSuffix}`,
        maxAmount: 20000,
        minMarginPercent: 18,
      },
      actorId,
    );

    let blockedObserved = false;
    try {
      for (let i = 0; i < 40; i++) {
        const blocked = await prisma3.$queryRaw<
          Array<{ pid: number; blocking_pids: number[] }>
        >`
          SELECT a.pid, pg_blocking_pids(a.pid) AS blocking_pids
          FROM pg_stat_activity a
          WHERE a.datname = current_database()
            AND a.pid <> pg_backend_pid()
            AND a.wait_event_type = 'Lock'
            AND a.query LIKE '%pg_advisory_xact_lock%'
            AND COALESCE(array_length(pg_blocking_pids(a.pid), 1), 0) > 0
        `;
        if (blocked.length > 0 && blocked[0].blocking_pids.length > 0) {
          blockedObserved = true;
          break;
        }
        await new Promise((r) => setTimeout(r, 25));
      }
    } finally {
      releaseSelect();
    }

    expect(blockedObserved).toBe(true);
    await selectTx;
    const afterUpdate = await updatePromise;
    expect(afterUpdate.name).toBe(`Mutated Policy Name ${runSuffix}`);

    // Deactivate policy too, then verify ApprovalRequest snapshots remain unchanged
    await service.deactivatePolicy(pol.id, actorId);
    const reloadedReq = await prisma.approvalRequest.findUniqueOrThrow({
      where: { id: req.id },
    });
    expect(reloadedReq.policyNameSnapshot).toBe(`Concurrent Policy ${runSuffix}`);
    expect(reloadedReq.maxAmountSnapshot?.toString()).toBe('10000');
    expect(reloadedReq.minMarginPercentSnapshot?.toString()).toBe('12');
  });
});
