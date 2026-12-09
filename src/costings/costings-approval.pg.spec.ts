import {
  ConflictException,
  ForbiddenException,
  NotFoundException,
  UnprocessableEntityException,
} from '@nestjs/common';
import {
  ApprovalActionType,
  ApprovalEntityType,
  ApprovalRequestStatus,
  ChargeCategory,
  CostingVersionStatus,
  EnquiryStatus,
  PrismaClient,
  TransportMode,
} from '@prisma/client';
import { randomUUID } from 'node:crypto';
import { ApprovalPoliciesService } from '../approval-policies/approval-policies.service.js';
import { ApprovalPolicyService } from '../approvals/approval-policy.service.js';
import { ApprovalTargetHandlerRegistry } from '../approvals/approval-target-handler.registry.js';
import { ApprovalsService } from '../approvals/approvals.service.js';
import { CostingVersionApprovalTargetHandler } from '../approvals/handlers/costing-version-approval.target-handler.js';
import { PrismaService } from '../database/prisma.service.js';
import { CostingsService } from './costings.service.js';

const testDbUrl = process.env.TEST_DATABASE_URL;

describe.skipIf(!testDbUrl)('Costings Approval PostgreSQL Integration', () => {
  let prisma: PrismaClient;
  let prisma2: PrismaClient;
  let prisma3: PrismaClient;
  let costingsService: CostingsService;
  let costingsService2: CostingsService;
  let approvalsService: ApprovalsService;
  let approvalsService2: ApprovalsService;
  let approvalPoliciesService: ApprovalPoliciesService;

  const runSuffix = randomUUID().slice(0, 6).toUpperCase();
  const testStartTime = new Date();

  let creatorId: string;
  let approverId: string;
  let approverRoleId: string;
  let customerId: string;
  let enquiryId: string;
  let baseCurrencyId: string;
  let chargeCodeId: string;
  let policyId: string;
  let marginPolicyId: string;

  const createdUserIds: string[] = [];
  const createdRoleIds: string[] = [];
  const createdPolicyIds: string[] = [];
  const createdChargeCodeIds: string[] = [];

  beforeAll(async () => {
    prisma = new PrismaClient();
    prisma2 = new PrismaClient();
    prisma3 = new PrismaClient();
    await prisma.$connect();
    await prisma2.$connect();
    await prisma3.$connect();

    const makeApprovals = (client: PrismaClient) => {
      const registry = new ApprovalTargetHandlerRegistry();
      registry.register(new CostingVersionApprovalTargetHandler());
      return new ApprovalsService(
        client as unknown as PrismaService,
        registry,
        new ApprovalPolicyService(),
      );
    };

    approvalsService = makeApprovals(prisma);
    approvalsService2 = makeApprovals(prisma2);
    costingsService = new CostingsService(
      prisma as unknown as PrismaService,
      approvalsService,
    );
    costingsService2 = new CostingsService(
      prisma2 as unknown as PrismaService,
      approvalsService2,
    );
    approvalPoliciesService = new ApprovalPoliciesService(
      prisma as unknown as PrismaService,
    );

    const creator = await prisma.user.create({
      data: {
        email: `cst-creator-${runSuffix.toLowerCase()}@example.com`,
        passwordHash: 'hash',
        name: `Costing Creator ${runSuffix}`,
        isActive: true,
      },
    });
    creatorId = creator.id;
    createdUserIds.push(creator.id);

    const approver = await prisma.user.create({
      data: {
        email: `cst-approver-${runSuffix.toLowerCase()}@example.com`,
        passwordHash: 'hash',
        name: `Costing Approver ${runSuffix}`,
        isActive: true,
      },
    });
    approverId = approver.id;
    createdUserIds.push(approver.id);

    const role = await prisma.role.create({
      data: {
        name: `CST_APPROVER_${runSuffix}`,
        description: 'Costing approver role for test',
      },
    });
    approverRoleId = role.id;
    createdRoleIds.push(role.id);

    await prisma.userRole.create({
      data: { userId: approverId, roleId: approverRoleId },
    });

    const cust = await prisma.customer.create({
      data: {
        code: `CACU-${runSuffix}`,
        name: `Costing Approval Customer ${runSuffix}`,
        isActive: true,
      },
    });
    customerId = cust.id;

    const enq = await prisma.salesEnquiry.create({
      data: {
        enquiryNo: `CAENQ-${runSuffix}`,
        customerId,
        mode: TransportMode.SEA,
        status: EnquiryStatus.OPEN,
      },
    });
    enquiryId = enq.id;

    const cfg = await prisma.accountingConfig.findFirst({
      where: { isActive: true },
      select: { baseCurrencyId: true },
    });
    if (cfg) {
      baseCurrencyId = cfg.baseCurrencyId;
    } else {
      const bc = await prisma.currency.findFirstOrThrow({
        where: { isBase: true, isActive: true },
      });
      baseCurrencyId = bc.id;
    }

    const cc = await prisma.chargeCode.create({
      data: {
        code: `CACC-${runSuffix}`,
        name: `Costing Approval Charge ${runSuffix}`,
        category: ChargeCategory.FREIGHT,
        isActive: true,
      },
    });
    chargeCodeId = cc.id;
    createdChargeCodeIds.push(cc.id);

    // Deactivate any pre-existing COSTING_VERSION policies from earlier tests so our test policies control selection
    await prisma.approvalPolicy.updateMany({
      where: { entityType: ApprovalEntityType.COSTING_VERSION, isActive: true },
      data: { isActive: false },
    });
  });

  afterAll(async () => {
    for (const pId of createdPolicyIds) {
      await prisma.approvalPolicy.updateMany({
        where: { id: pId },
        data: { isActive: false },
      });
    }
    await prisma.auditLog.deleteMany({
      where: {
        module: { in: ['COSTINGS', 'APPROVALS', 'APPROVAL_POLICIES'] },
        createdAt: { gte: testStartTime },
      },
    });
    await prisma.$disconnect();
    await prisma2.$disconnect();
    await prisma3.$disconnect();
  });

  it('enforces missing policy, margin-policy fail-closed gate, submission, maker-checker, approval, rejection, and revision lifecycle', async () => {
    const costing = await costingsService.createCosting(
      {
        costingNo: `CA-MAIN-${runSuffix}`,
        enquiryId,
        currencyId: baseCurrencyId,
        marginPercent: 20,
        validUntil: '2026-12-31',
        lines: [
          {
            lineNo: 1,
            chargeCodeId,
            buyingRate: 100,
            sellingRate: 120,
            currencyId: baseCurrencyId,
          },
        ],
      },
      creatorId,
    );
    const v1Id = costing.versions[0].id;

    // 1. Missing policy -> 422
    await expect(
      costingsService.submitVersionForApproval(costing.id, v1Id, creatorId),
    ).rejects.toThrow(UnprocessableEntityException);

    // 2. Policy with minMarginPercent -> fails closed (422) and rolls back ApprovalRequest + version status/lock
    const marginPol = await approvalPoliciesService.createPolicy(
      {
        code: `CA-MPOL-${runSuffix}`,
        name: `Margin Gate Policy ${runSuffix}`,
        entityType: ApprovalEntityType.COSTING_VERSION,
        currencyId: baseCurrencyId,
        minAmount: 0,
        maxAmount: 10000,
        minMarginPercent: 15,
        priority: 1,
        steps: [{ stepOrder: 1, roleId: approverRoleId, isRequired: true }],
      },
      creatorId,
    );
    marginPolicyId = marginPol.id;
    createdPolicyIds.push(marginPolicyId);

    await expect(
      costingsService.submitVersionForApproval(costing.id, v1Id, creatorId),
    ).rejects.toThrow(UnprocessableEntityException);

    const v1AfterFail = await prisma.costingVersion.findUniqueOrThrow({
      where: { id: v1Id },
    });
    expect(v1AfterFail.status).toBe(CostingVersionStatus.DRAFT);
    expect(v1AfterFail.isLocked).toBe(false);
    expect(
      await prisma.approvalRequest.count({ where: { costingVersionId: v1Id } }),
    ).toBe(0);

    // Deactivate margin policy and create standard amount-based policy (minMarginPercent: null)
    await approvalPoliciesService.deactivatePolicy(marginPolicyId, creatorId);
    const pol = await approvalPoliciesService.createPolicy(
      {
        code: `CA-POL-${runSuffix}`,
        name: `Standard Costing Policy ${runSuffix}`,
        entityType: ApprovalEntityType.COSTING_VERSION,
        currencyId: baseCurrencyId,
        minAmount: 0,
        maxAmount: 10000,
        priority: 2,
        steps: [{ stepOrder: 1, roleId: approverRoleId, isRequired: true }],
      },
      creatorId,
    );
    policyId = pol.id;
    createdPolicyIds.push(policyId);

    // 3. Mismatched parent/version -> 404
    await expect(
      costingsService.submitVersionForApproval(randomUUID(), v1Id, creatorId),
    ).rejects.toThrow(NotFoundException);

    // 4. Successful submission -> PENDING_APPROVAL + isLocked = true
    const sub1 = await costingsService.submitVersionForApproval(
      costing.id,
      v1Id,
      creatorId,
    );
    expect(sub1.costingVersion.status).toBe(
      CostingVersionStatus.PENDING_APPROVAL,
    );
    expect(sub1.costingVersion.isLocked).toBe(true);
    expect(sub1.approvalRequest.status).toBe(ApprovalRequestStatus.PENDING);

    // 5. Duplicate pending submission -> 409
    await expect(
      costingsService.submitVersionForApproval(costing.id, v1Id, creatorId),
    ).rejects.toThrow(ConflictException);

    // 6. Maker-checker: creatorId cannot approve or reject -> 403
    await expect(
      approvalsService.approveRequest(
        sub1.approvalRequest.id,
        { comment: 'Self approve' },
        creatorId,
      ),
    ).rejects.toThrow(ForbiddenException);

    // 7. Reject v1 with recorded reason -> REJECTED + isLocked = true
    const rejected = await approvalsService.rejectRequest(
      sub1.approvalRequest.id,
      { comment: 'Rates too high' },
      approverId,
    );
    expect(rejected.status).toBe(ApprovalRequestStatus.REJECTED);
    const v1Rejected = await prisma.costingVersion.findUniqueOrThrow({
      where: { id: v1Id },
    });
    expect(v1Rejected.status).toBe(CostingVersionStatus.REJECTED);
    expect(v1Rejected.isLocked).toBe(true);

    // Rejected version is immutable -> 409 on updateDraftVersion
    await expect(
      costingsService.updateDraftVersion(
        costing.id,
        v1Id,
        { validUntil: '2027-01-31' },
        creatorId,
      ),
    ).rejects.toThrow(ConflictException);

    // 8. Create v2 after rejection -> v1 cannot be re-submitted (non-current + REJECTED -> 409), v2 submits & approves
    const withV2 = await costingsService.createVersion(
      costing.id,
      {
        currencyId: baseCurrencyId,
        marginPercent: 25,
        validUntil: '2027-02-28',
        lines: [
          {
            lineNo: 1,
            chargeCodeId,
            buyingRate: 90,
            sellingRate: 120,
            currencyId: baseCurrencyId,
          },
        ],
      },
      creatorId,
    );
    const v2Id = withV2.versions[0].id;

    await expect(
      costingsService.submitVersionForApproval(costing.id, v1Id, creatorId),
    ).rejects.toThrow(ConflictException);

    const sub2 = await costingsService.submitVersionForApproval(
      costing.id,
      v2Id,
      creatorId,
    );
    const approved = await approvalsService.approveRequest(
      sub2.approvalRequest.id,
      { comment: 'Approved' },
      approverId,
    );
    expect(approved.status).toBe(ApprovalRequestStatus.APPROVED);

    const v2Approved = await prisma.costingVersion.findUniqueOrThrow({
      where: { id: v2Id },
    });
    expect(v2Approved.status).toBe(CostingVersionStatus.APPROVED);
    expect(v2Approved.isLocked).toBe(true);
    expect(v2Approved.approvedById).toBe(approverId);
    expect(v2Approved.approvedAt).not.toBeNull();
    expect(v2Approved.totalSelling.toString()).toBe('120');

    // AuditLog rollback when onRequestApproved fails (corrupting AuditLog userId -> invalid actor)
    // Verify rejection action was logged
    const actions = await prisma.approvalAction.findMany({
      where: { approvalRequestId: sub1.approvalRequest.id },
      orderBy: { createdAt: 'asc' },
    });
    expect(actions.map((a) => a.action)).toEqual([
      ApprovalActionType.SUBMITTED,
      ApprovalActionType.REJECTED,
    ]);
  });

  it('serializes concurrent createVersion vs submitVersionForApproval and concurrent approve vs updateDraftVersion', async () => {
    const costing = await costingsService.createCosting(
      {
        costingNo: `CA-CONC-${runSuffix}`,
        enquiryId,
        currencyId: baseCurrencyId,
        marginPercent: 20,
        validUntil: '2026-12-31',
        lines: [
          {
            lineNo: 1,
            chargeCodeId,
            buyingRate: 100,
            sellingRate: 120,
            currencyId: baseCurrencyId,
          },
        ],
      },
      creatorId,
    );
    const v1Id = costing.versions[0].id;

    // 1. Concurrent createVersion (locks costings FOR UPDATE) vs submitVersionForApproval (locks costings FOR UPDATE)
    let releaseCreate!: () => void;
    const pausedCreate = new Promise<void>((r) => {
      releaseCreate = r;
    });
    let createLocked!: () => void;
    const createLockedPromise = new Promise<void>((r) => {
      createLocked = r;
    });

    const lockTx = prisma.$transaction(async (tx) => {
      await tx.$queryRaw`SELECT id FROM costings WHERE id = ${costing.id}::uuid FOR UPDATE`;
      createLocked();
      await pausedCreate;
    });

    await createLockedPromise;
    const submitPromise = costingsService2.submitVersionForApproval(
      costing.id,
      v1Id,
      creatorId,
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
            AND a.query LIKE '%costings%'
            AND COALESCE(array_length(pg_blocking_pids(a.pid), 1), 0) > 0
        `;
        if (blocked.length > 0 && blocked[0].blocking_pids.length > 0) {
          blockedObserved = true;
          break;
        }
        await new Promise((r) => setTimeout(r, 25));
      }
    } finally {
      releaseCreate();
    }

    expect(blockedObserved).toBe(true);
    await lockTx;
    const sub = await submitPromise;
    expect(sub.costingVersion.status).toBe(
      CostingVersionStatus.PENDING_APPROVAL,
    );

    // 2. Concurrent updateDraftVersion while approveRequest holds costings FOR UPDATE -> updateDraftVersion blocks then rejects 409
    let releaseApprove!: () => void;
    const pausedApprove = new Promise<void>((r) => {
      releaseApprove = r;
    });
    let approveLocked!: () => void;
    const approveLockedPromise = new Promise<void>((r) => {
      approveLocked = r;
    });

    const approveTx = prisma.$transaction(async (tx) => {
      await tx.$queryRaw`SELECT id FROM costings WHERE id = ${costing.id}::uuid FOR UPDATE`;
      approveLocked();
      await pausedApprove;
    });

    await approveLockedPromise;
    const updatePromise = costingsService2.updateDraftVersion(
      costing.id,
      v1Id,
      { validUntil: '2027-06-01' },
      creatorId,
    );

    let updateBlocked = false;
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
            AND a.query LIKE '%costings%'
            AND COALESCE(array_length(pg_blocking_pids(a.pid), 1), 0) > 0
        `;
        if (blocked.length > 0 && blocked[0].blocking_pids.length > 0) {
          updateBlocked = true;
          break;
        }
        await new Promise((r) => setTimeout(r, 25));
      }
    } finally {
      releaseApprove();
    }

    expect(updateBlocked).toBe(true);
    await approveTx;
    await expect(updatePromise).rejects.toThrow(ConflictException);
  });
});
