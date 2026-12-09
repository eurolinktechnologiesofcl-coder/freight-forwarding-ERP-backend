import {
  ConflictException,
  NotFoundException,
  UnprocessableEntityException,
} from '@nestjs/common';
import {
  ApprovalEntityType,
  ApprovalRequestStatus,
  ChargeCategory,
  EnquiryStatus,
  PrismaClient,
  QuotationStatus,
  QuotationVersionStatus,
  TransportMode,
} from '@prisma/client';
import { randomUUID } from 'node:crypto';
import { ApprovalPoliciesService } from '../approval-policies/approval-policies.service.js';
import { ApprovalPolicyService } from '../approvals/approval-policy.service.js';
import { ApprovalTargetHandlerRegistry } from '../approvals/approval-target-handler.registry.js';
import { ApprovalsService } from '../approvals/approvals.service.js';
import { QuotationVersionApprovalTargetHandler } from '../approvals/handlers/quotation-version-approval.target-handler.js';
import { PrismaService } from '../database/prisma.service.js';
import { QuotationsService } from './quotations.service.js';

const testDbUrl = process.env.TEST_DATABASE_URL;

describe.skipIf(!testDbUrl)('Quotations Lifecycle & Follow-Up PG Integration', () => {
  let prisma: PrismaClient;
  let prisma2: PrismaClient;
  let quotationsService: QuotationsService;
  let quotationsService2: QuotationsService;
  let approvalsService: ApprovalsService;
  let approvalsService2: ApprovalsService;
  let approvalPoliciesService: ApprovalPoliciesService;

  const runSuffix = randomUUID().slice(0, 6).toUpperCase();
  const testStartTime = new Date();

  let creatorId: string;
  let approverId: string;
  let inactiveUserId: string;
  let approverRoleId: string;
  let customerId: string;
  let enquiryId: string;
  let baseCurrencyId: string;
  let chargeCodeId: string;
  let quotationPolicyId: string;

  beforeAll(async () => {
    prisma = new PrismaClient();
    prisma2 = new PrismaClient();
    await prisma.$connect();
    await prisma2.$connect();

    const makeApprovals = (client: PrismaClient) => {
      const registry = new ApprovalTargetHandlerRegistry();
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
    approvalPoliciesService = new ApprovalPoliciesService(
      prisma as unknown as PrismaService,
    );

    const creator = await prisma.user.create({
      data: {
        email: `qlc-creator-${runSuffix.toLowerCase()}@example.com`,
        passwordHash: 'hash',
        name: `QLC Creator ${runSuffix}`,
        isActive: true,
      },
    });
    creatorId = creator.id;

    const approver = await prisma.user.create({
      data: {
        email: `qlc-approver-${runSuffix.toLowerCase()}@example.com`,
        passwordHash: 'hash',
        name: `QLC Approver ${runSuffix}`,
        isActive: true,
      },
    });
    approverId = approver.id;

    const inactiveU = await prisma.user.create({
      data: {
        email: `qlc-inactive-${runSuffix.toLowerCase()}@example.com`,
        passwordHash: 'hash',
        name: `QLC Inactive ${runSuffix}`,
        isActive: false,
      },
    });
    inactiveUserId = inactiveU.id;

    const role = await prisma.role.create({
      data: { name: `QLC_APPROVER_${runSuffix}` },
    });
    approverRoleId = role.id;
    await prisma.userRole.create({
      data: { userId: approverId, roleId: approverRoleId },
    });

    const cust = await prisma.customer.create({
      data: {
        code: `QLCCU-${runSuffix}`,
        name: `QLC Customer ${runSuffix}`,
        isActive: true,
      },
    });
    customerId = cust.id;

    const enq = await prisma.salesEnquiry.create({
      data: {
        enquiryNo: `QLCENQ-${runSuffix}`,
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
        code: `QLCCC-${runSuffix}`,
        name: `QLC Charge ${runSuffix}`,
        category: ChargeCategory.FREIGHT,
        isActive: true,
      },
    });
    chargeCodeId = cc.id;

    await prisma.approvalPolicy.updateMany({
      where: { entityType: ApprovalEntityType.QUOTATION_VERSION, isActive: true },
      data: { isActive: false },
    });

    const pol = await approvalPoliciesService.createPolicy(
      {
        code: `QLC-POL-${runSuffix}`,
        name: `QLC Policy ${runSuffix}`,
        entityType: ApprovalEntityType.QUOTATION_VERSION,
        currencyId: baseCurrencyId,
        minAmount: 0,
        maxAmount: 50000,
        priority: 1,
        steps: [{ stepOrder: 1, roleId: approverRoleId, isRequired: true }],
      },
      creatorId,
    );
    quotationPolicyId = pol.id;
  });

  afterAll(async () => {
    await prisma.approvalPolicy.updateMany({
      where: { id: quotationPolicyId },
      data: { isActive: false },
    });
    await prisma.auditLog.deleteMany({
      where: {
        module: { in: ['QUOTATIONS', 'APPROVALS', 'APPROVAL_POLICIES'] },
        createdAt: { gte: testStartTime },
      },
    });
    await prisma.$disconnect();
    await prisma2.$disconnect();
  });

  async function createApprovedQuotation(tag: string) {
    const q = await quotationsService.createQuotation(
      {
        quotationNo: `QLC-${tag}-${runSuffix}`,
        enquiryId,
        currencyId: baseCurrencyId,
        validUntil: '2026-12-31',
        lines: [{ lineNo: 1, chargeCodeId, quantity: 1, unitPrice: 500 }],
      },
      creatorId,
    );
    const sub = await quotationsService.submitVersionForApproval(
      q.id,
      q.versions[0].id,
      creatorId,
    );
    await approvalsService.approveRequest(
      sub.approvalRequest.id,
      { comment: 'Approved' },
      approverId,
    );
    return q.id;
  }

  it('enforces valid/invalid lifecycle transitions, terminal protection, snapshot preservation, and AuditLog rollback', async () => {
    // DRAFT quotation cannot be sent or marked WON
    const draftQ = await quotationsService.createQuotation(
      {
        quotationNo: `QLC-DRAFT-${runSuffix}`,
        enquiryId,
        currencyId: baseCurrencyId,
        validUntil: '2026-12-31',
        lines: [{ lineNo: 1, chargeCodeId, quantity: 1, unitPrice: 100 }],
      },
      creatorId,
    );
    await expect(
      quotationsService.sendQuotation(draftQ.id, creatorId),
    ).rejects.toThrow(ConflictException);
    await expect(
      quotationsService.markWon(draftQ.id, {}, creatorId),
    ).rejects.toThrow(ConflictException);

    // Approved quotation: cannot mark WON before SEND
    const qWinId = await createApprovedQuotation('WIN');
    await expect(
      quotationsService.markWon(qWinId, {}, creatorId),
    ).rejects.toThrow(ConflictException);

    // Send -> SENT + sentAt recorded; duplicate send -> 409
    const sent = await quotationsService.sendQuotation(qWinId, creatorId);
    expect(sent.status).toBe(QuotationStatus.SENT);
    expect(sent.versions[0].sentAt).not.toBeNull();
    await expect(
      quotationsService.sendQuotation(qWinId, creatorId),
    ).rejects.toThrow(ConflictException);

    // Mark WON -> terminal; cannot transition to LOST/EXPIRED/SEND afterwards
    const won = await quotationsService.markWon(
      qWinId,
      { reason: 'Customer accepted via email' },
      creatorId,
    );
    expect(won.status).toBe(QuotationStatus.WON);
    expect(won.statusReason).toBe('Customer accepted via email');

    await expect(
      quotationsService.markLost(qWinId, { reason: 'Too late' }, creatorId),
    ).rejects.toThrow(ConflictException);
    await expect(
      quotationsService.markExpired(qWinId, { reason: 'Too late' }, creatorId),
    ).rejects.toThrow(ConflictException);
    await expect(
      quotationsService.sendQuotation(qWinId, creatorId),
    ).rejects.toThrow(ConflictException);

    // Mark LOST preserves approvedVersionId & historical snapshots
    const qLostId = await createApprovedQuotation('LOST');
    const lost = await quotationsService.markLost(
      qLostId,
      { reason: 'Competitor offered lower rate' },
      creatorId,
    );
    expect(lost.status).toBe(QuotationStatus.LOST);
    expect(lost.statusReason).toBe('Competitor offered lower rate');
    expect(lost.approvedVersionId).toBe(lost.versions[0].id);
    expect(lost.versions[0].status).toBe(QuotationVersionStatus.APPROVED);
    expect(lost.versions[0].totalAmount.toString()).toBe('500');

    // Mark EXPIRED preserves approvedVersionId & historical snapshots
    const qExpId = await createApprovedQuotation('EXP');
    const expired = await quotationsService.markExpired(
      qExpId,
      { reason: 'Validity window elapsed' },
      creatorId,
    );
    expect(expired.status).toBe(QuotationStatus.EXPIRED);
    expect(expired.statusReason).toBe('Validity window elapsed');
    expect(expired.approvedVersionId).toBe(expired.versions[0].id);
    expect(expired.versions[0].status).toBe(QuotationVersionStatus.APPROVED);

    // AuditLog rollback on invalid actorId during lifecycle update
    const qRbId = await createApprovedQuotation('RB');
    await expect(
      quotationsService.sendQuotation(qRbId, randomUUID()),
    ).rejects.toThrow();
    const afterRb = await quotationsService.getQuotationById(qRbId);
    expect(afterRb.status).toBe(QuotationStatus.APPROVED);
    expect(afterRb.versions[0].sentAt).toBeNull();
  });

  it('manages QuotationFollowUp CRUD, ownership, assigned user validation, completion immutability, and due list pagination', async () => {
    const qId = await createApprovedQuotation('FU');

    // Reject missing or inactive assignedToId
    await expect(
      quotationsService.createFollowUp(
        qId,
        {
          remindAt: '2020-01-01T00:00:00.000Z',
          assignedToId: randomUUID(),
        },
        creatorId,
      ),
    ).rejects.toThrow(NotFoundException);

    await expect(
      quotationsService.createFollowUp(
        qId,
        {
          remindAt: '2020-01-01T00:00:00.000Z',
          assignedToId: inactiveUserId,
        },
        creatorId,
      ),
    ).rejects.toThrow(UnprocessableEntityException);

    // Create 2 due follow-ups and 1 future follow-up
    const fu1 = await quotationsService.createFollowUp(
      qId,
      {
        remindAt: '2020-01-01T10:00:00.000Z',
        assignedToId: creatorId,
        notes: 'First call',
      },
      creatorId,
    );
    const fu2 = await quotationsService.createFollowUp(
      qId,
      {
        remindAt: '2020-01-02T10:00:00.000Z',
        assignedToId: creatorId,
        notes: 'Second call',
      },
      creatorId,
    );
    const fuFuture = await quotationsService.createFollowUp(
      qId,
      {
        remindAt: '2099-01-01T10:00:00.000Z',
        assignedToId: creatorId,
        notes: 'Future call',
      },
      creatorId,
    );

    // Wrong quotation ownership -> 404
    await expect(
      quotationsService.updateFollowUp(
        randomUUID(),
        fu1.id,
        { notes: 'Hack' },
        creatorId,
      ),
    ).rejects.toThrow(NotFoundException);

    // Due list excludes future follow-up and supports pagination
    const duePage1 = await quotationsService.listDueFollowUps({
      quotationId: qId,
      page: 1,
      limit: 1,
    });
    expect(duePage1.meta.total).toBe(2);
    expect(duePage1.data).toHaveLength(1);
    expect(duePage1.data[0].id).toBe(fu1.id);

    // Complete fu1 -> becomes immutable (409 on further update) and disappears from due list
    const completed = await quotationsService.updateFollowUp(
      qId,
      fu1.id,
      { isCompleted: true, notes: 'Spoke with client' },
      creatorId,
    );
    expect(completed.isCompleted).toBe(true);

    await expect(
      quotationsService.updateFollowUp(
        qId,
        fu1.id,
        { notes: 'Cannot edit' },
        creatorId,
      ),
    ).rejects.toThrow(ConflictException);

    const dueAfterComplete = await quotationsService.listDueFollowUps({
      quotationId: qId,
    });
    expect(dueAfterComplete.data.map((d) => d.id)).toEqual([fu2.id]);
    expect(dueAfterComplete.data.map((d) => d.id)).not.toContain(fuFuture.id);
  });

  it('serializes genuine concurrent lifecycle transitions and follow-up updates', async () => {
    // 1. Concurrent send vs send -> 1 succeeds, 1 rejects 409
    const qSendId = await createApprovedQuotation('CSEND');
    const [s1, s2] = await Promise.allSettled([
      quotationsService.sendQuotation(qSendId, creatorId),
      quotationsService2.sendQuotation(qSendId, creatorId),
    ]);
    expect([s1, s2].filter((r) => r.status === 'fulfilled')).toHaveLength(1);
    expect([s1, s2].filter((r) => r.status === 'rejected')).toHaveLength(1);

    // 2. Concurrent send vs markWon -> serialized via quotations FOR UPDATE
    const qSwId = await createApprovedQuotation('CSW');
    const [swSend, swWon] = await Promise.allSettled([
      quotationsService.sendQuotation(qSwId, creatorId),
      quotationsService2.markWon(qSwId, { reason: 'PO' }, creatorId),
    ]);
    expect(swSend.status).toBe('fulfilled');
    if (swWon.status === 'rejected') {
      expect(swWon.reason).toBeInstanceOf(ConflictException);
    }

    // 3. Concurrent markWon vs markLost on SENT quotation -> exactly 1 wins, 1 rejects 409
    const qWlId = await createApprovedQuotation('CWL');
    await quotationsService.sendQuotation(qWlId, creatorId);
    const [wlWon, wlLost] = await Promise.allSettled([
      quotationsService.markWon(qWlId, { reason: 'Won' }, creatorId),
      quotationsService2.markLost(qWlId, { reason: 'Lost' }, creatorId),
    ]);
    expect([wlWon, wlLost].filter((r) => r.status === 'fulfilled')).toHaveLength(
      1,
    );
    expect([wlWon, wlLost].filter((r) => r.status === 'rejected')).toHaveLength(
      1,
    );

    // 4. Concurrent markExpired vs markWon on SENT quotation -> exactly 1 wins, 1 rejects 409
    const qEwId = await createApprovedQuotation('CEW');
    await quotationsService.sendQuotation(qEwId, creatorId);
    const [ewExp, ewWon] = await Promise.allSettled([
      quotationsService.markExpired(qEwId, { reason: 'Expired' }, creatorId),
      quotationsService2.markWon(qEwId, { reason: 'Won' }, creatorId),
    ]);
    expect([ewExp, ewWon].filter((r) => r.status === 'fulfilled')).toHaveLength(
      1,
    );
    expect([ewExp, ewWon].filter((r) => r.status === 'rejected')).toHaveLength(
      1,
    );

    // 5. Concurrent follow-up completion vs update -> 1 completes, 1 rejects 409
    const qFuId = await createApprovedQuotation('CFU');
    const fu = await quotationsService.createFollowUp(
      qFuId,
      { remindAt: '2026-12-20T10:00:00.000Z', notes: 'Initial' },
      creatorId,
    );
    const [fuComp, fuUpd] = await Promise.allSettled([
      quotationsService.updateFollowUp(
        qFuId,
        fu.id,
        { isCompleted: true },
        creatorId,
      ),
      quotationsService2.updateFollowUp(
        qFuId,
        fu.id,
        { notes: 'Updated notes' },
        creatorId,
      ),
    ]);
    expect(fuComp.status).toBe('fulfilled');
    if (fuUpd.status === 'rejected') {
      expect(fuUpd.reason).toBeInstanceOf(ConflictException);
    }

    // 6. Concurrent createFollowUp vs markLost -> serialized; if markLost wins, createFollowUp rejects 409
    const qFlId = await createApprovedQuotation('CFL');
    const [flCreate, flLost] = await Promise.allSettled([
      quotationsService.createFollowUp(
        qFlId,
        { remindAt: '2026-12-21T10:00:00.000Z', notes: 'Race' },
        creatorId,
      ),
      quotationsService2.markLost(qFlId, { reason: 'Lost' }, creatorId),
    ]);
    expect(flLost.status).toBe('fulfilled');
    if (flCreate.status === 'rejected') {
      expect(flCreate.reason).toBeInstanceOf(ConflictException);
    }
  });

  it('blocks LOST/EXPIRED while any version has PENDING approval and blocks approval decisions on terminal quotations', async () => {
    // 1-2 & 5-7. Current version v1 has PENDING approval -> LOST and EXPIRED blocked (409), no status/request/AuditLog changes
    const q1 = await quotationsService.createQuotation(
      {
        quotationNo: `QLC-PEND-${runSuffix}`,
        enquiryId,
        currencyId: baseCurrencyId,
        validUntil: '2026-12-31',
        lines: [{ lineNo: 1, chargeCodeId, quantity: 1, unitPrice: 250 }],
      },
      creatorId,
    );
    const v1Id = q1.versions[0].id;
    const sub1 = await quotationsService.submitVersionForApproval(
      q1.id,
      v1Id,
      creatorId,
    );

    const auditCountBefore = await prisma.auditLog.count({
      where: {
        module: 'QUOTATIONS',
        action: { in: ['QUOTATION_LOST', 'QUOTATION_EXPIRED'] },
        description: { contains: q1.id },
      },
    });

    await expect(
      quotationsService.markLost(
        q1.id,
        { reason: 'Attempt lost while pending' },
        creatorId,
      ),
    ).rejects.toThrow(ConflictException);

    await expect(
      quotationsService.markExpired(
        q1.id,
        { reason: 'Attempt expire while pending' },
        creatorId,
      ),
    ).rejects.toThrow(ConflictException);

    const q1After = await quotationsService.getQuotationById(q1.id);
    expect(q1After.status).toBe(QuotationStatus.PENDING_APPROVAL);
    expect(q1After.versions[0].status).toBe(
      QuotationVersionStatus.PENDING_APPROVAL,
    );
    const reqAfter = await prisma.approvalRequest.findUniqueOrThrow({
      where: { id: sub1.approvalRequest.id },
      include: { steps: true },
    });
    expect(reqAfter.status).toBe(ApprovalRequestStatus.PENDING);
    expect(reqAfter.steps[0].status).toBe('PENDING');

    const auditCountAfter = await prisma.auditLog.count({
      where: {
        module: 'QUOTATIONS',
        action: { in: ['QUOTATION_LOST', 'QUOTATION_EXPIRED'] },
        description: { contains: q1.id },
      },
    });
    expect(auditCountAfter).toBe(auditCountBefore);

    // 3-4. Parent quotation is APPROVED (v1 approved), newer version v2 is PENDING_APPROVAL -> LOST & EXPIRED blocked (409)
    const q2Id = await createApprovedQuotation('APV-PEND');
    const q2WithV2 = await quotationsService.createVersion(
      q2Id,
      {
        currencyId: baseCurrencyId,
        validUntil: '2027-01-31',
        lines: [{ lineNo: 1, chargeCodeId, quantity: 1, unitPrice: 600 }],
      },
      creatorId,
    );
    const v2Id = q2WithV2.versions[0].id;
    const subV2 = await quotationsService.submitVersionForApproval(
      q2Id,
      v2Id,
      creatorId,
    );

    await expect(
      quotationsService.markLost(
        q2Id,
        { reason: 'Lost while v2 pending' },
        creatorId,
      ),
    ).rejects.toThrow(ConflictException);
    await expect(
      quotationsService.markExpired(
        q2Id,
        { reason: 'Expired while v2 pending' },
        creatorId,
      ),
    ).rejects.toThrow(ConflictException);

    // Also test non-current version PENDING: create DRAFT v3 on q2 while v2 is still PENDING -> LOST still blocked
    await quotationsService.createVersion(
      q2Id,
      {
        currencyId: baseCurrencyId,
        validUntil: '2027-02-28',
        lines: [{ lineNo: 1, chargeCodeId, quantity: 1, unitPrice: 650 }],
      },
      creatorId,
    );
    await expect(
      quotationsService.markLost(
        q2Id,
        { reason: 'Lost while non-current v2 pending' },
        creatorId,
      ),
    ).rejects.toThrow(ConflictException);

    // Reject v2 so no approval is pending anymore -> now markLost succeeds
    await approvalsService.rejectRequest(
      subV2.approvalRequest.id,
      { comment: 'Reject v2' },
      approverId,
    );
    const q2Lost = await quotationsService.markLost(
      q2Id,
      { reason: 'Lost after rejection' },
      creatorId,
    );
    expect(q2Lost.status).toBe(QuotationStatus.LOST);

    // 8-9. Defense-in-depth: if parent quotation is terminal in DB while a PENDING ApprovalRequest exists, approve & reject are blocked (409)
    const qDef = await quotationsService.createQuotation(
      {
        quotationNo: `QLC-DEF-${runSuffix}`,
        enquiryId,
        currencyId: baseCurrencyId,
        validUntil: '2026-12-31',
        lines: [{ lineNo: 1, chargeCodeId, quantity: 1, unitPrice: 300 }],
      },
      creatorId,
    );
    const subDef = await quotationsService.submitVersionForApproval(
      qDef.id,
      qDef.versions[0].id,
      creatorId,
    );
    await prisma.quotation.update({
      where: { id: qDef.id },
      data: { status: QuotationStatus.EXPIRED, statusReason: 'Force terminal' },
    });

    await expect(
      approvalsService.approveRequest(
        subDef.approvalRequest.id,
        { comment: 'Should block' },
        approverId,
      ),
    ).rejects.toThrow(ConflictException);
    await expect(
      approvalsService.rejectRequest(
        subDef.approvalRequest.id,
        { comment: 'Should block' },
        approverId,
      ),
    ).rejects.toThrow(ConflictException);

    const defActions = await prisma.approvalAction.findMany({
      where: { approvalRequestId: subDef.approvalRequest.id },
    });
    expect(defActions).toHaveLength(1); // Only initial SUBMITTED action
  });

  it('serializes genuine concurrent markLost/markExpired vs approve/reject/submit across independent connections', async () => {
    const createPending = async (tag: string) => {
      const q = await quotationsService.createQuotation(
        {
          quotationNo: `QLC-RACE-${tag}-${runSuffix}`,
          enquiryId,
          currencyId: baseCurrencyId,
          validUntil: '2026-12-31',
          lines: [{ lineNo: 1, chargeCodeId, quantity: 1, unitPrice: 400 }],
        },
        creatorId,
      );
      const sub = await quotationsService.submitVersionForApproval(
        q.id,
        q.versions[0].id,
        creatorId,
      );
      return { quotationId: q.id, versionId: q.versions[0].id, requestId: sub.approvalRequest.id };
    };

    // 1. markLost vs approveRequest
    const p1 = await createPending('LA');
    const [laLost, laApp] = await Promise.allSettled([
      quotationsService.markLost(p1.quotationId, { reason: 'Lost' }, creatorId),
      approvalsService2.approveRequest(p1.requestId, { comment: 'Approve' }, approverId),
    ]);
    // Either approveRequest ran first (so markLost ran after and succeeded -> LOST with approved v1), or markLost ran first (409) and approveRequest succeeded -> APPROVED
    expect(laApp.status).toBe('fulfilled');
    if (laLost.status === 'rejected') {
      expect(laLost.reason).toBeInstanceOf(ConflictException);
    }

    // 2. markExpired vs approveRequest
    const p2 = await createPending('EA');
    const [eaExp, eaApp] = await Promise.allSettled([
      quotationsService.markExpired(p2.quotationId, { reason: 'Exp' }, creatorId),
      approvalsService2.approveRequest(p2.requestId, { comment: 'Approve' }, approverId),
    ]);
    expect(eaApp.status).toBe('fulfilled');
    if (eaExp.status === 'rejected') {
      expect(eaExp.reason).toBeInstanceOf(ConflictException);
    }

    // 3. markLost vs rejectRequest
    const p3 = await createPending('LR');
    const [lrLost, lrRej] = await Promise.allSettled([
      quotationsService.markLost(p3.quotationId, { reason: 'Lost' }, creatorId),
      approvalsService2.rejectRequest(p3.requestId, { comment: 'Reject' }, approverId),
    ]);
    expect(lrRej.status).toBe('fulfilled');
    if (lrLost.status === 'rejected') {
      expect(lrLost.reason).toBeInstanceOf(ConflictException);
    }

    // 4. markExpired vs rejectRequest
    const p4 = await createPending('ER');
    const [erExp, erRej] = await Promise.allSettled([
      quotationsService.markExpired(p4.quotationId, { reason: 'Exp' }, creatorId),
      approvalsService2.rejectRequest(p4.requestId, { comment: 'Reject' }, approverId),
    ]);
    expect(erRej.status).toBe('fulfilled');
    if (erExp.status === 'rejected') {
      expect(erExp.reason).toBeInstanceOf(ConflictException);
    }

    // 5. markLost vs submitVersionForApproval (both on DRAFT quotation) -> exactly 1 wins, 1 rejects 409
    const q5 = await quotationsService.createQuotation(
      {
        quotationNo: `QLC-RACE-LS-${runSuffix}`,
        enquiryId,
        currencyId: baseCurrencyId,
        validUntil: '2026-12-31',
        lines: [{ lineNo: 1, chargeCodeId, quantity: 1, unitPrice: 400 }],
      },
      creatorId,
    );
    const [lsLost, lsSub] = await Promise.allSettled([
      quotationsService.markLost(q5.id, { reason: 'Lost' }, creatorId),
      quotationsService2.submitVersionForApproval(
        q5.id,
        q5.versions[0].id,
        creatorId,
      ),
    ]);
    expect([lsLost, lsSub].filter((r) => r.status === 'fulfilled')).toHaveLength(1);
    expect([lsLost, lsSub].filter((r) => r.status === 'rejected')).toHaveLength(1);

    // 6. markExpired vs submitVersionForApproval (both on DRAFT quotation) -> exactly 1 wins, 1 rejects 409
    const q6 = await quotationsService.createQuotation(
      {
        quotationNo: `QLC-RACE-ES-${runSuffix}`,
        enquiryId,
        currencyId: baseCurrencyId,
        validUntil: '2026-12-31',
        lines: [{ lineNo: 1, chargeCodeId, quantity: 1, unitPrice: 400 }],
      },
      creatorId,
    );
    const [esExp, esSub] = await Promise.allSettled([
      quotationsService.markExpired(q6.id, { reason: 'Expired' }, creatorId),
      quotationsService2.submitVersionForApproval(
        q6.id,
        q6.versions[0].id,
        creatorId,
      ),
    ]);
    expect([esExp, esSub].filter((r) => r.status === 'fulfilled')).toHaveLength(1);
    expect([esExp, esSub].filter((r) => r.status === 'rejected')).toHaveLength(1);
  });

  it('automatically creates or reuses Customer on markWon for Lead-linked Enquiry without Customer Master', async () => {
    const country = await prisma.country.findFirstOrThrow({
      where: { isActive: true },
    });

    // Case A: No matching Customer exists -> markWon creates Customer & links Quotation + Enquiry
    const leadA = await prisma.lead.create({
      data: {
        customerName: `AutoCust Co ${runSuffix}`,
        contactPerson: 'Alex Buyer',
        contactEmail: `autocust-${runSuffix.toLowerCase()}@example.com`,
        contactPhone: '+91-9888888888',
        origin: 'Chennai',
        destination: 'Kuwait',
        mode: TransportMode.SEA,
        countryId: country.id,
        status: 'CONVERTED',
        createdById: creatorId,
      },
    });
    const enqA = await prisma.salesEnquiry.create({
      data: {
        enquiryNo: `QLC-ENQ-AUTOCUST-${runSuffix}`,
        leadId: leadA.id,
        customerId: null,
        mode: TransportMode.SEA,
        createdById: creatorId,
      },
    });
    const qA = await quotationsService.createQuotation(
      {
        quotationNo: `QLC-AUTOCUST-${runSuffix}`,
        enquiryId: enqA.id,
        currencyId: baseCurrencyId,
        validUntil: '2026-12-31',
        lines: [{ lineNo: 1, chargeCodeId, quantity: 1, unitPrice: 500 }],
      },
      creatorId,
    );
    expect(qA.customerId).toBeNull();

    const subA = await quotationsService.submitVersionForApproval(
      qA.id,
      qA.versions[0].id,
      creatorId,
    );
    await approvalsService.approveRequest(
      subA.approvalRequest.id,
      { comment: 'Approved' },
      approverId,
    );
    await quotationsService.sendQuotation(qA.id, creatorId);

    const wonA = await quotationsService.markWon(
      qA.id,
      { reason: 'Confirmed by prospect' },
      creatorId,
    );
    expect(wonA.status).toBe(QuotationStatus.WON);
    expect(wonA.customerId).not.toBeNull();

    const createdCust = await prisma.customer.findUniqueOrThrow({
      where: { id: wonA.customerId! },
    });
    expect(createdCust.name).toBe(`AutoCust Co ${runSuffix}`);
    expect(createdCust.email).toBe(
      `autocust-${runSuffix.toLowerCase()}@example.com`,
    );
    expect(createdCust.code).toMatch(/^CUS-\d{4}-\d{4,}$/);

    const updatedEnqA = await prisma.salesEnquiry.findUniqueOrThrow({
      where: { id: enqA.id },
    });
    expect(updatedEnqA.customerId).toBe(createdCust.id);

    // Repeated markWon is rejected (409) and creates no duplicate customer
    await expect(
      quotationsService.markWon(qA.id, { reason: 'Duplicate' }, creatorId),
    ).rejects.toThrow(ConflictException);

    // Case B: Existing Customer matches by email -> markWon reuses existing Customer
    const leadB = await prisma.lead.create({
      data: {
        customerName: `AutoCust Co ${runSuffix} Branch`,
        contactPerson: 'Alex Buyer',
        contactEmail: `AUTOCUST-${runSuffix.toLowerCase()}@example.com`,
        origin: 'Mumbai',
        destination: 'Kuwait',
        mode: TransportMode.AIR,
        countryId: country.id,
        status: 'CONVERTED',
        createdById: creatorId,
      },
    });
    const enqB = await prisma.salesEnquiry.create({
      data: {
        enquiryNo: `QLC-ENQ-REUSE-${runSuffix}`,
        leadId: leadB.id,
        customerId: null,
        mode: TransportMode.AIR,
        createdById: creatorId,
      },
    });
    const qB = await quotationsService.createQuotation(
      {
        quotationNo: `QLC-REUSE-${runSuffix}`,
        enquiryId: enqB.id,
        currencyId: baseCurrencyId,
        validUntil: '2026-12-31',
        lines: [{ lineNo: 1, chargeCodeId, quantity: 1, unitPrice: 600 }],
      },
      creatorId,
    );
    const subB = await quotationsService.submitVersionForApproval(
      qB.id,
      qB.versions[0].id,
      creatorId,
    );
    await approvalsService.approveRequest(
      subB.approvalRequest.id,
      { comment: 'Approved' },
      approverId,
    );
    await quotationsService.sendQuotation(qB.id, creatorId);

    const wonB = await quotationsService.markWon(
      qB.id,
      { reason: 'Confirmed' },
      creatorId,
    );
    expect(wonB.customerId).toBe(createdCust.id);
    const matchingCusts = await prisma.customer.findMany({
      where: {
        email: {
          equals: `autocust-${runSuffix.toLowerCase()}@example.com`,
          mode: 'insensitive',
        },
      },
    });
    expect(matchingCusts).toHaveLength(1);
  });

  it('returns exact v1 quotationReview snapshot on getRequestById after v2 is created and restricts internal costing by permission', async () => {
    const approvePerm = await prisma.permission.upsert({
      where: { name: 'approvals.approve' },
      update: {},
      create: { name: 'approvals.approve', description: 'Approve requests' },
    });
    await prisma.rolePermission.upsert({
      where: {
        roleId_permissionId: {
          roleId: approverRoleId,
          permissionId: approvePerm.id,
        },
      },
      update: {},
      create: { roleId: approverRoleId, permissionId: approvePerm.id },
    });

    const q = await quotationsService.createQuotation(
      {
        quotationNo: `QLC-REV-${runSuffix}`,
        enquiryId,
        currencyId: baseCurrencyId,
        validUntil: '2026-12-31',
        lines: [{ lineNo: 1, chargeCodeId, quantity: 2, unitPrice: 500 }],
      },
      creatorId,
    );
    const v1Id = q.versions[0].id;
    const sub1 = await quotationsService.submitVersionForApproval(
      q.id,
      v1Id,
      creatorId,
    );

    // Reject v1 and create v2 with different unitPrice
    await approvalsService.rejectRequest(
      sub1.approvalRequest.id,
      { comment: 'Needs updated rate' },
      approverId,
    );
    const v2 = await quotationsService.createVersion(
      q.id,
      {
        currencyId: baseCurrencyId,
        validUntil: '2026-12-31',
        lines: [{ lineNo: 1, chargeCodeId, quantity: 2, unitPrice: 750 }],
      },
      creatorId,
    );
    expect(v2.versions[0].versionNo).toBe(2);

    // Authorized approver sees exact v1 snapshot (1000 totalAmount, versionNo 1), not v2 (1500)
    const detailApprover = (await approvalsService.getRequestById(
      sub1.approvalRequest.id,
      { id: approverId, name: 'Approver', email: 'a@example.com', roles: [] },
    )) as {
      canViewInternalCosting?: boolean;
      quotationReview?: {
        versionNo: number;
        totalAmount: unknown;
        lines: Array<{ unitPrice: unknown }>;
      } | null;
    };
    expect(detailApprover.canViewInternalCosting).toBe(true);
    expect(detailApprover.quotationReview?.versionNo).toBe(1);
    expect(Number(detailApprover.quotationReview?.totalAmount)).toBe(1000);
    expect(Number(detailApprover.quotationReview?.lines[0].unitPrice)).toBe(
      500,
    );

    // User without costings.read or approvals.approve cannot see internal costing
    const detailReadOnly = (await approvalsService.getRequestById(
      sub1.approvalRequest.id,
      { id: creatorId, name: 'Creator', email: 'c@example.com', roles: [] },
    )) as {
      canViewInternalCosting?: boolean;
      quotationReview?: { costingVersion?: unknown } | null;
    };
    expect(detailReadOnly.canViewInternalCosting).toBe(false);
    expect(detailReadOnly.quotationReview?.costingVersion).toBeUndefined();
  });

  it('generates customer-facing PDF and sends it by email on sendQuotation without exposing internal costing', async () => {
    await prisma.customer.update({
      where: { id: customerId },
      data: { email: `qlc-cust-${runSuffix.toLowerCase()}@example.com` },
    });
    const q = await quotationsService.createQuotation(
      {
        quotationNo: `QLC-PDF-${runSuffix}`,
        enquiryId,
        currencyId: baseCurrencyId,
        validUntil: '2026-12-31',
        lines: [
          {
            lineNo: 1,
            chargeCodeId,
            description: 'Ocean Freight Export',
            quantity: 1,
            unitPrice: 1250,
          },
        ],
      },
      creatorId,
    );
    const sub = await quotationsService.submitVersionForApproval(
      q.id,
      q.versions[0].id,
      creatorId,
    );
    await approvalsService.approveRequest(
      sub.approvalRequest.id,
      { comment: 'Approved' },
      approverId,
    );

    const { filename, buffer } = await quotationsService.generateCustomerPdf(
      q.id,
    );
    expect(filename).toBe(`${q.quotationNo}-v1.pdf`);
    const pdfText = buffer.toString('utf8');
    expect(pdfText.startsWith('%PDF-1.4')).toBe(true);
    expect(pdfText).toContain(q.quotationNo);
    expect(pdfText).not.toMatch(/buying|margin|profit/i);

    const sentEmails: Array<{ to: string; subject: string; attachments?: Array<{ filename: string }> }> = [];
    const svcWithEmail = new QuotationsService(
      prisma as unknown as PrismaService,
      approvalsService,
      {
        sendEmail: async (input) => {
          sentEmails.push(input);
          return { status: 'ACCEPTED_BY_SMTP', providerMessageId: 'msg-pdf-1' };
        },
      },
    );

    const sentRes = (await svcWithEmail.sendQuotation(q.id, creatorId)) as {
      status: QuotationStatus;
      emailDelivery?: { attempted: boolean; status: string };
    };
    expect(sentRes.status).toBe(QuotationStatus.SENT);
    expect(sentRes.emailDelivery?.status).toBe('ACCEPTED_BY_SMTP');
    expect(sentEmails).toHaveLength(1);
    expect(sentEmails[0].attachments?.[0]?.filename).toBe(`${q.quotationNo}-v1.pdf`);
  });
});
