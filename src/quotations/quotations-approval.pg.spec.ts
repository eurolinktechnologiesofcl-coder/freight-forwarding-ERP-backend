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
  QuotationStatus,
  QuotationVersionStatus,
  TaxScope,
  TransportMode,
} from '@prisma/client';
import { randomUUID } from 'node:crypto';
import { ApprovalPoliciesService } from '../approval-policies/approval-policies.service.js';
import { ApprovalPolicyService } from '../approvals/approval-policy.service.js';
import { ApprovalTargetHandlerRegistry } from '../approvals/approval-target-handler.registry.js';
import { ApprovalsService } from '../approvals/approvals.service.js';
import { CostingVersionApprovalTargetHandler } from '../approvals/handlers/costing-version-approval.target-handler.js';
import { QuotationVersionApprovalTargetHandler } from '../approvals/handlers/quotation-version-approval.target-handler.js';
import { CostingsService } from '../costings/costings.service.js';
import { PrismaService } from '../database/prisma.service.js';
import { QuotationsService } from './quotations.service.js';

const testDbUrl = process.env.TEST_DATABASE_URL;

describe.skipIf(!testDbUrl)('Quotations Approval PostgreSQL Integration', () => {
  let prisma: PrismaClient;
  let prisma2: PrismaClient;
  let prisma3: PrismaClient;
  let quotationsService: QuotationsService;
  let quotationsService2: QuotationsService;
  let costingsService: CostingsService;
  let approvalsService: ApprovalsService;
  let approvalsService2: ApprovalsService;
  let approvalPoliciesService: ApprovalPoliciesService;
  let approvalPoliciesService2: ApprovalPoliciesService;

  const runSuffix = randomUUID().slice(0, 6).toUpperCase();
  const testStartTime = new Date();

  let creatorId: string;
  let approver1Id: string;
  let approver2Id: string;
  let role1Id: string;
  let role2Id: string;
  let customerId: string;
  let enquiryId: string;
  let baseCurrencyId: string;
  let chargeCodeId: string;
  let taxTypeId: string;
  let templateId: string;
  let costingPolicyId: string;
  let quotationPolicyId: string;

  const createdPolicyIds: string[] = [];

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
      registry.register(new QuotationVersionApprovalTargetHandler());
      return new ApprovalsService(
        client as unknown as PrismaService,
        registry,
        new ApprovalPolicyService(),
      );
    };

    approvalsService = makeApprovals(prisma);
    approvalsService2 = makeApprovals(prisma2);
    quotationsService = new QuotationsService(
      prisma as unknown as PrismaService,
      approvalsService,
    );
    quotationsService2 = new QuotationsService(
      prisma2 as unknown as PrismaService,
      approvalsService2,
    );
    costingsService = new CostingsService(
      prisma as unknown as PrismaService,
      approvalsService,
    );
    approvalPoliciesService = new ApprovalPoliciesService(
      prisma as unknown as PrismaService,
    );
    approvalPoliciesService2 = new ApprovalPoliciesService(
      prisma2 as unknown as PrismaService,
    );

    const creator = await prisma.user.create({
      data: {
        email: `qap-creator-${runSuffix.toLowerCase()}@example.com`,
        passwordHash: 'hash',
        name: `Quotation Creator ${runSuffix}`,
        isActive: true,
      },
    });
    creatorId = creator.id;

    const app1 = await prisma.user.create({
      data: {
        email: `qap-app1-${runSuffix.toLowerCase()}@example.com`,
        passwordHash: 'hash',
        name: `Quotation Approver 1 ${runSuffix}`,
        isActive: true,
      },
    });
    approver1Id = app1.id;

    const app2 = await prisma.user.create({
      data: {
        email: `qap-app2-${runSuffix.toLowerCase()}@example.com`,
        passwordHash: 'hash',
        name: `Quotation Approver 2 ${runSuffix}`,
        isActive: true,
      },
    });
    approver2Id = app2.id;

    const r1 = await prisma.role.create({
      data: { name: `QAP_ROLE1_${runSuffix}` },
    });
    role1Id = r1.id;
    const r2 = await prisma.role.create({
      data: { name: `QAP_ROLE2_${runSuffix}` },
    });
    role2Id = r2.id;

    await prisma.userRole.createMany({
      data: [
        { userId: approver1Id, roleId: role1Id },
        { userId: approver2Id, roleId: role2Id },
      ],
    });

    const cust = await prisma.customer.create({
      data: {
        code: `QACU-${runSuffix}`,
        name: `Quotation Approval Customer ${runSuffix}`,
        isActive: true,
      },
    });
    customerId = cust.id;

    const enq = await prisma.salesEnquiry.create({
      data: {
        enquiryNo: `QAENQ-${runSuffix}`,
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
        code: `QACC-${runSuffix}`,
        name: `Quotation Approval Charge ${runSuffix}`,
        category: ChargeCategory.FREIGHT,
        isActive: true,
      },
    });
    chargeCodeId = cc.id;

    const tt = await prisma.taxType.create({
      data: {
        code: `QAVAT-${runSuffix}`,
        name: `VAT 5% ${runSuffix}`,
        percentage: 5,
        scope: TaxScope.PER_CHARGE_CODE,
        isActive: true,
      },
    });
    taxTypeId = tt.id;

    const tpl = await prisma.documentTemplate.create({
      data: {
        code: `QATPL-${runSuffix}`,
        name: `Quotation Template ${runSuffix}`,
        documentType: 'QUOTATION',
        templateContent: '<p>Quote</p>',
        isActive: true,
      },
    });
    templateId = tpl.id;

    // Deactivate any pre-existing QUOTATION_VERSION / COSTING_VERSION policies so test policies are deterministic
    await prisma.approvalPolicy.updateMany({
      where: {
        entityType: {
          in: [
            ApprovalEntityType.QUOTATION_VERSION,
            ApprovalEntityType.COSTING_VERSION,
          ],
        },
        isActive: true,
      },
      data: { isActive: false },
    });

    const cPol = await approvalPoliciesService.createPolicy(
      {
        code: `QA-CPOL-${runSuffix}`,
        name: `Costing Policy ${runSuffix}`,
        entityType: ApprovalEntityType.COSTING_VERSION,
        currencyId: baseCurrencyId,
        minAmount: 0,
        maxAmount: 50000,
        priority: 10,
        steps: [{ stepOrder: 1, roleId: role1Id, isRequired: true }],
      },
      creatorId,
    );
    costingPolicyId = cPol.id;
    createdPolicyIds.push(costingPolicyId);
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
        module: { in: ['QUOTATIONS', 'COSTINGS', 'APPROVALS', 'APPROVAL_POLICIES'] },
        createdAt: { gte: testStartTime },
      },
    });
    await prisma.$disconnect();
    await prisma2.$disconnect();
    await prisma3.$disconnect();
  });

  it('enforces policy checks, margin fail-closed gate, multi-step approval, maker-checker, rejection, revision, and snapshot preservation', async () => {
    // Create & approve a CostingVersion so we can test linked costing approval
    const costing = await costingsService.createCosting(
      {
        costingNo: `QACST-${runSuffix}`,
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
    const cvSub = await costingsService.submitVersionForApproval(
      costing.id,
      costing.versions[0].id,
      creatorId,
    );
    await approvalsService.approveRequest(
      cvSub.approvalRequest.id,
      { comment: 'Costing approved' },
      approver1Id,
    );

    // Create empty-line quotation -> 422 on submission
    const emptyQuo = await quotationsService.createQuotation(
      {
        quotationNo: `QA-EMPTY-${runSuffix}`,
        enquiryId,
        currencyId: baseCurrencyId,
        validUntil: '2026-12-31',
      },
      creatorId,
    );

    // Missing policy -> 422
    const quo = await quotationsService.createQuotation(
      {
        quotationNo: `QA-MAIN-${runSuffix}`,
        enquiryId,
        costingVersionId: costing.versions[0].id,
        documentTemplateId: templateId,
        currencyId: baseCurrencyId,
        validUntil: '2026-12-31',
        lines: [
          {
            lineNo: 1,
            chargeCodeId,
            description: 'Ocean Freight',
            quantity: 1,
            unitPrice: 120,
            taxTypeId,
          },
        ],
      },
      creatorId,
    );
    const v1Id = quo.versions[0].id;

    await expect(
      quotationsService.submitVersionForApproval(quo.id, v1Id, creatorId),
    ).rejects.toThrow(UnprocessableEntityException);

    // Policy with minMarginPercent -> fails closed (422) and rolls back completely
    const qMarginPol = await approvalPoliciesService.createPolicy(
      {
        code: `QA-QMPOL-${runSuffix}`,
        name: `Quotation Margin Policy ${runSuffix}`,
        entityType: ApprovalEntityType.QUOTATION_VERSION,
        currencyId: baseCurrencyId,
        minAmount: 0,
        maxAmount: 50000,
        minMarginPercent: 10,
        priority: 1,
        steps: [{ stepOrder: 1, roleId: role1Id, isRequired: true }],
      },
      creatorId,
    );
    createdPolicyIds.push(qMarginPol.id);

    await expect(
      quotationsService.submitVersionForApproval(quo.id, v1Id, creatorId),
    ).rejects.toThrow(UnprocessableEntityException);

    const v1AfterFail = await prisma.quotationVersion.findUniqueOrThrow({
      where: { id: v1Id },
    });
    expect(v1AfterFail.status).toBe(QuotationVersionStatus.DRAFT);
    expect(v1AfterFail.isLocked).toBe(false);
    expect(
      await prisma.approvalRequest.count({
        where: { quotationVersionId: v1Id },
      }),
    ).toBe(0);

    await approvalPoliciesService.deactivatePolicy(qMarginPol.id, creatorId);

    // 2-step Quotation approval policy (no minMarginPercent)
    const qPol = await approvalPoliciesService.createPolicy(
      {
        code: `QA-QPOL-${runSuffix}`,
        name: `Quotation 2-Step Policy ${runSuffix}`,
        entityType: ApprovalEntityType.QUOTATION_VERSION,
        currencyId: baseCurrencyId,
        minAmount: 0,
        maxAmount: 50000,
        priority: 2,
        steps: [
          { stepOrder: 1, roleId: role1Id, isRequired: true },
          { stepOrder: 2, roleId: role2Id, isRequired: true },
        ],
      },
      creatorId,
    );
    quotationPolicyId = qPol.id;
    createdPolicyIds.push(quotationPolicyId);

    // 0 lines -> 422; wrong quotation/version -> 404
    await expect(
      quotationsService.submitVersionForApproval(
        emptyQuo.id,
        emptyQuo.versions[0].id,
        creatorId,
      ),
    ).rejects.toThrow(UnprocessableEntityException);

    await expect(
      quotationsService.submitVersionForApproval(randomUUID(), v1Id, creatorId),
    ).rejects.toThrow(NotFoundException);

    // Submit v1 -> PENDING_APPROVAL + locked
    const sub1 = await quotationsService.submitVersionForApproval(
      quo.id,
      v1Id,
      creatorId,
    );
    expect(sub1.quotationVersion.status).toBe(
      QuotationVersionStatus.PENDING_APPROVAL,
    );
    expect(sub1.quotationVersion.isLocked).toBe(true);
    expect(sub1.approvalRequest.totalSteps).toBe(2);

    // Duplicate submission -> 409
    await expect(
      quotationsService.submitVersionForApproval(quo.id, v1Id, creatorId),
    ).rejects.toThrow(ConflictException);

    // Maker-checker on approval & rejection -> 403
    await expect(
      approvalsService.approveRequest(
        sub1.approvalRequest.id,
        { comment: 'Self' },
        creatorId,
      ),
    ).rejects.toThrow(ForbiddenException);
    await expect(
      approvalsService.rejectRequest(
        sub1.approvalRequest.id,
        { comment: 'Self reject' },
        creatorId,
      ),
    ).rejects.toThrow(ForbiddenException);

    // Step 1 approval -> intermediate step must NOT finalize QuotationVersion
    const afterStep1 = await approvalsService.approveRequest(
      sub1.approvalRequest.id,
      { comment: 'Step 1 OK' },
      approver1Id,
    );
    expect(afterStep1.status).toBe(ApprovalRequestStatus.PENDING);
    expect(afterStep1.currentStep).toBe(2);
    const v1Mid = await prisma.quotationVersion.findUniqueOrThrow({
      where: { id: v1Id },
    });
    expect(v1Mid.status).toBe(QuotationVersionStatus.PENDING_APPROVAL);

    // Step 2 rejection -> REJECTED + immutable + preserves reason
    const rejected = await approvalsService.rejectRequest(
      sub1.approvalRequest.id,
      { comment: 'Need lower rate' },
      approver2Id,
    );
    expect(rejected.status).toBe(ApprovalRequestStatus.REJECTED);
    const v1Rejected = await prisma.quotationVersion.findUniqueOrThrow({
      where: { id: v1Id },
    });
    expect(v1Rejected.status).toBe(QuotationVersionStatus.REJECTED);
    expect(v1Rejected.isLocked).toBe(true);

    // Rejected version cannot be updated -> 409
    await expect(
      quotationsService.updateDraftVersion(
        quo.id,
        v1Id,
        { validUntil: '2027-01-31' },
        creatorId,
      ),
    ).rejects.toThrow(ConflictException);

    // Create v2 after rejection; v1 cannot be resubmitted (non-current + REJECTED -> 409)
    const withV2 = await quotationsService.createVersion(
      quo.id,
      {
        costingVersionId: costing.versions[0].id,
        documentTemplateId: templateId,
        currencyId: baseCurrencyId,
        validUntil: '2027-02-28',
        lines: [
          {
            lineNo: 1,
            chargeCodeId,
            description: 'Revised Ocean Freight',
            quantity: 1,
            unitPrice: 115,
            taxTypeId,
          },
        ],
      },
      creatorId,
    );
    const v2Id = withV2.versions[0].id;

    await expect(
      quotationsService.submitVersionForApproval(quo.id, v1Id, creatorId),
    ).rejects.toThrow(ConflictException);

    // Submit v2 and complete both approval steps -> APPROVED + approvedVersionId set + snapshots preserved
    const sub2 = await quotationsService.submitVersionForApproval(
      quo.id,
      v2Id,
      creatorId,
    );
    await approvalsService.approveRequest(
      sub2.approvalRequest.id,
      { comment: 'Step 1 OK' },
      approver1Id,
    );
    const finalApproved = await approvalsService.approveRequest(
      sub2.approvalRequest.id,
      { comment: 'Final OK' },
      approver2Id,
    );
    expect(finalApproved.status).toBe(ApprovalRequestStatus.APPROVED);

    // Mutate TaxType percentage after approval -> v2 snapshot remains 5%
    await prisma.taxType.update({
      where: { id: taxTypeId },
      data: { percentage: 15 },
    });

    const reloadedQuo = await quotationsService.getQuotationById(quo.id);
    expect(reloadedQuo.status).toBe(QuotationStatus.APPROVED);
    expect(reloadedQuo.approvedVersionId).toBe(v2Id);
    expect(reloadedQuo.versions[0].status).toBe(
      QuotationVersionStatus.APPROVED,
    );
    expect(reloadedQuo.versions[0].approvedById).toBe(approver2Id);
    expect(reloadedQuo.versions[0].approvedAt).not.toBeNull();
    expect(
      reloadedQuo.versions[0].lines[0].taxPercentageSnapshot?.toString(),
    ).toBe('5');
    expect(reloadedQuo.versions[0].totalAmount.toString()).toBe('120.75');

    // AuditLog rollback test on invalid actorId during submission
    const quoRb = await quotationsService.createQuotation(
      {
        quotationNo: `QA-RB-${runSuffix}`,
        enquiryId,
        currencyId: baseCurrencyId,
        validUntil: '2026-12-31',
        lines: [
          {
            lineNo: 1,
            chargeCodeId,
            quantity: 1,
            unitPrice: 100,
          },
        ],
      },
      creatorId,
    );
    await expect(
      quotationsService.submitVersionForApproval(
        quoRb.id,
        quoRb.versions[0].id,
        randomUUID(),
      ),
    ).rejects.toThrow();
    expect(
      await prisma.approvalRequest.count({
        where: { quotationVersionId: quoRb.versions[0].id },
      }),
    ).toBe(0);
    const rbVer = await prisma.quotationVersion.findUniqueOrThrow({
      where: { id: quoRb.versions[0].id },
    });
    expect(rbVer.status).toBe(QuotationVersionStatus.DRAFT);
    expect(rbVer.isLocked).toBe(false);

    // Restore taxType percentage for concurrency test
    await prisma.taxType.update({
      where: { id: taxTypeId },
      data: { percentage: 5 },
    });

    // Verify actions history on rejected v1
    const actions = await prisma.approvalAction.findMany({
      where: { approvalRequestId: sub1.approvalRequest.id },
      orderBy: { createdAt: 'asc' },
    });
    expect(actions.map((a) => a.action)).toEqual([
      ApprovalActionType.SUBMITTED,
      ApprovalActionType.APPROVED,
      ApprovalActionType.REJECTED,
    ]);
  });

  it('handles genuine concurrent submission, createVersion, updateDraftVersion, approve vs reject, and policy update races', async () => {
    // 1. Concurrent submit vs submit on same version -> exactly 1 succeeds, 1 rejects 409
    const q1 = await quotationsService.createQuotation(
      {
        quotationNo: `QA-C1-${runSuffix}`,
        enquiryId,
        currencyId: baseCurrencyId,
        validUntil: '2026-12-31',
        lines: [{ lineNo: 1, chargeCodeId, quantity: 1, unitPrice: 200 }],
      },
      creatorId,
    );
    const [r1, r2] = await Promise.allSettled([
      quotationsService.submitVersionForApproval(
        q1.id,
        q1.versions[0].id,
        creatorId,
      ),
      quotationsService2.submitVersionForApproval(
        q1.id,
        q1.versions[0].id,
        creatorId,
      ),
    ]);
    const fulfilled = [r1, r2].filter((r) => r.status === 'fulfilled');
    const rejected = [r1, r2].filter((r) => r.status === 'rejected');
    expect(fulfilled).toHaveLength(1);
    expect(rejected).toHaveLength(1);
    expect(
      await prisma.approvalRequest.count({
        where: { quotationVersionId: q1.versions[0].id },
      }),
    ).toBe(1);

    // 2. Concurrent createVersion vs submitVersionForApproval -> both serialize cleanly on quotations FOR UPDATE
    const q2 = await quotationsService.createQuotation(
      {
        quotationNo: `QA-C2-${runSuffix}`,
        enquiryId,
        currencyId: baseCurrencyId,
        validUntil: '2026-12-31',
        lines: [{ lineNo: 1, chargeCodeId, quantity: 1, unitPrice: 300 }],
      },
      creatorId,
    );
    const [cvRes, subRes] = await Promise.allSettled([
      quotationsService.createVersion(
        q2.id,
        {
          currencyId: baseCurrencyId,
          validUntil: '2027-01-31',
          lines: [{ lineNo: 1, chargeCodeId, quantity: 1, unitPrice: 320 }],
        },
        creatorId,
      ),
      quotationsService2.submitVersionForApproval(
        q2.id,
        q2.versions[0].id,
        creatorId,
      ),
    ]);
    // Either createVersion won first (making v1 non-current so submit rejects 409) or submit won first (locking v1 as PENDING_APPROVAL and createVersion created v2)
    expect(cvRes.status).toBe('fulfilled');
    if (subRes.status === 'rejected') {
      expect(subRes.reason).toBeInstanceOf(ConflictException);
    } else {
      const v1Reloaded = await prisma.quotationVersion.findUniqueOrThrow({
        where: { id: q2.versions[0].id },
      });
      expect(v1Reloaded.status).toBe(QuotationVersionStatus.PENDING_APPROVAL);
    }

    // 3. Concurrent updateDraftVersion vs submitVersionForApproval -> serialize cleanly; if submit wins, update rejects 409
    const q3 = await quotationsService.createQuotation(
      {
        quotationNo: `QA-C3-${runSuffix}`,
        enquiryId,
        currencyId: baseCurrencyId,
        validUntil: '2026-12-31',
        lines: [{ lineNo: 1, chargeCodeId, quantity: 1, unitPrice: 400 }],
      },
      creatorId,
    );
    const [updRes, sub3Res] = await Promise.allSettled([
      quotationsService.updateDraftVersion(
        q3.id,
        q3.versions[0].id,
        { validUntil: '2027-05-01' },
        creatorId,
      ),
      quotationsService2.submitVersionForApproval(
        q3.id,
        q3.versions[0].id,
        creatorId,
      ),
    ]);
    expect([updRes.status, sub3Res.status]).toContain('fulfilled');
    if (updRes.status === 'rejected') {
      expect(updRes.reason).toBeInstanceOf(ConflictException);
    }

    // 4. Concurrent approve vs reject on step 1 -> exactly 1 wins, 1 rejects 409
    const q4 = await quotationsService.createQuotation(
      {
        quotationNo: `QA-C4-${runSuffix}`,
        enquiryId,
        currencyId: baseCurrencyId,
        validUntil: '2026-12-31',
        lines: [{ lineNo: 1, chargeCodeId, quantity: 1, unitPrice: 500 }],
      },
      creatorId,
    );
    const sub4 = await quotationsService.submitVersionForApproval(
      q4.id,
      q4.versions[0].id,
      creatorId,
    );
    const [appRes, rejRes] = await Promise.allSettled([
      approvalsService.approveRequest(
        sub4.approvalRequest.id,
        { comment: 'Approve' },
        approver1Id,
      ),
      approvalsService2.rejectRequest(
        sub4.approvalRequest.id,
        { comment: 'Reject' },
        approver1Id,
      ),
    ]);
    const decisionOk = [appRes, rejRes].filter((r) => r.status === 'fulfilled');
    const decisionErr = [appRes, rejRes].filter((r) => r.status === 'rejected');
    expect(decisionOk).toHaveLength(1);
    expect(decisionErr).toHaveLength(1);

    // 5. Concurrent ApprovalPoliciesService.updatePolicy vs submitVersionForApproval (pg_stat_activity)
    const q5 = await quotationsService.createQuotation(
      {
        quotationNo: `QA-C5-${runSuffix}`,
        enquiryId,
        currencyId: baseCurrencyId,
        validUntil: '2026-12-31',
        lines: [{ lineNo: 1, chargeCodeId, quantity: 1, unitPrice: 600 }],
      },
      creatorId,
    );
    const policySelector = new ApprovalPolicyService();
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
        entityType: ApprovalEntityType.QUOTATION_VERSION,
        targetId: q5.versions[0].id,
        createdById: creatorId,
        currencyId: baseCurrencyId,
        baseCurrencyId,
        transactionAmount: q5.versions[0].totalAmount,
        baseAmount: q5.versions[0].totalAmount,
        workflowPolicySnapshot: null,
      });
      selectLocked();
      await pausedSelect;
    });

    await selectLockedPromise;
    const updatePolPromise = approvalPoliciesService2.updatePolicy(
      quotationPolicyId,
      { name: `Updated QPol ${runSuffix}` },
      creatorId,
    );

    let polBlockedObserved = false;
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
          polBlockedObserved = true;
          break;
        }
        await new Promise((r) => setTimeout(r, 25));
      }
    } finally {
      releaseSelect();
    }

    expect(polBlockedObserved).toBe(true);
    await selectTx;
    const updatedPol = await updatePolPromise;
    expect(updatedPol.name).toBe(`Updated QPol ${runSuffix}`);
  });
});
