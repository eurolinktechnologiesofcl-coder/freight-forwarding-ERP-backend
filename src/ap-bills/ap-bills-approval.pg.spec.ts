import {
  ConflictException,
  ForbiddenException,
} from '@nestjs/common';
import {
  AccountType,
  ApBillStatus,
  ApprovalEntityType,
  ApprovalRequestStatus,
  ApprovalStepStatus,
  Prisma,
  PrismaClient,
} from '@prisma/client';
import { randomUUID } from 'node:crypto';
import { ApBillsService } from './ap-bills.service.js';
import { ApprovalPolicyService } from '../approvals/approval-policy.service.js';
import { ApprovalTargetHandlerRegistry } from '../approvals/approval-target-handler.registry.js';
import { ApprovalWorkflowPolicyService } from '../approvals/approval-workflow-policy.service.js';
import { ApprovalsService } from '../approvals/approvals.service.js';
import { ApBillApprovalTargetHandler } from '../approvals/handlers/ap-bill-approval.target-handler.js';
import { PrismaService } from '../database/prisma.service.js';
import { JournalsService } from '../journals/journals.service.js';

const testDbUrl = process.env.TEST_DATABASE_URL;

describe.skipIf(!testDbUrl)('ApBills Approval PostgreSQL Integration (Phase 3B.3-B2)', () => {
  let prisma: PrismaClient;
  let prisma2: PrismaClient;
  let apBillsService: ApBillsService;
  let apBillsService2: ApBillsService;
  let approvalsService: ApprovalsService;
  let approvalsService2: ApprovalsService;

  const runSuffix = randomUUID().slice(0, 6).toUpperCase();

  let creatorId: string;
  let approver1Id: string;
  let approver2Id: string;
  let role1Id: string;
  let role2Id: string;
  let vendorId: string;
  let baseCurrencyId: string;
  let fxCurrencyId: string;
  let expenseAccountId: string;
  let accountingConfigId: string;
  let prevBaseCurrencyId: string | null = null;
  let createdConfig = false;

  const createdBillIds: string[] = [];
  const createdPolicyIds: string[] = [];

  beforeAll(async () => {
    prisma = new PrismaClient({ datasources: { db: { url: testDbUrl } } });
    prisma2 = new PrismaClient({ datasources: { db: { url: testDbUrl } } });
    await Promise.all([prisma.$connect(), prisma2.$connect()]);

    const [dbRow] = await prisma.$queryRawUnsafe<Array<{ db: string }>>(
      'SELECT current_database() AS db',
    );
    if (dbRow?.db !== 'freight_forwarding_erp_test') {
      throw new Error(`Refusing to run PG tests against "${dbRow?.db}"`);
    }

    const reg1 = new ApprovalTargetHandlerRegistry();
    reg1.register(new ApBillApprovalTargetHandler());
    approvalsService = new ApprovalsService(
      prisma as unknown as PrismaService,
      reg1,
      new ApprovalPolicyService(),
    );
    apBillsService = new ApBillsService(
      prisma as unknown as PrismaService,
      approvalsService,
      {} as JournalsService,
      {} as ApprovalWorkflowPolicyService,
    );

    const reg2 = new ApprovalTargetHandlerRegistry();
    reg2.register(new ApBillApprovalTargetHandler());
    approvalsService2 = new ApprovalsService(
      prisma2 as unknown as PrismaService,
      reg2,
      new ApprovalPolicyService(),
    );
    apBillsService2 = new ApBillsService(
      prisma2 as unknown as PrismaService,
      approvalsService2,
      {} as JournalsService,
      {} as ApprovalWorkflowPolicyService,
    );

    role1Id = (
      await prisma.role.create({ data: { name: `AP_R1_${runSuffix}` } })
    ).id;
    role2Id = (
      await prisma.role.create({ data: { name: `AP_R2_${runSuffix}` } })
    ).id;

    creatorId = (
      await prisma.user.create({
        data: {
          email: `apb-cr-${runSuffix.toLowerCase()}@test.local`,
          passwordHash: 'h',
          name: 'AP Creator',
          userRoles: { create: [{ roleId: role1Id }, { roleId: role2Id }] },
        },
      })
    ).id;
    approver1Id = (
      await prisma.user.create({
        data: {
          email: `apb-a1-${runSuffix.toLowerCase()}@test.local`,
          passwordHash: 'h',
          name: 'AP Approver 1',
          userRoles: { create: [{ roleId: role1Id }] },
        },
      })
    ).id;
    approver2Id = (
      await prisma.user.create({
        data: {
          email: `apb-a2-${runSuffix.toLowerCase()}@test.local`,
          passwordHash: 'h',
          name: 'AP Approver 2',
          userRoles: { create: [{ roleId: role2Id }] },
        },
      })
    ).id;

    let baseCurr = await prisma.currency.findFirst({ where: { isBase: true, isActive: true } });
    if (!baseCurr) {
      baseCurr = await prisma.currency.create({
        data: { code: `B${runSuffix.slice(0, 3)}`, name: 'Base APB2', decimalPlaces: 2, isBase: true },
      });
    }
    baseCurrencyId = baseCurr.id;

    fxCurrencyId = (
      await prisma.currency.create({
        data: { code: `Q${runSuffix.slice(0, 4)}`, name: `FX APB2 ${runSuffix}`, decimalPlaces: 2 },
      })
    ).id;

    expenseAccountId = (
      await prisma.chartOfAccount.create({
        data: {
          accountCode: `APB2-${runSuffix}-EXP`,
          name: `APB2 Expense ${runSuffix}`,
          accountType: AccountType.EXPENSE,
          isPosting: true,
          isActive: true,
        },
      })
    ).id;

    const activeCfg = await prisma.accountingConfig.findFirst({ where: { isActive: true } });
    if (activeCfg) {
      accountingConfigId = activeCfg.id;
      prevBaseCurrencyId = activeCfg.baseCurrencyId;
      await prisma.accountingConfig.update({
        where: { id: activeCfg.id },
        data: { baseCurrencyId },
      });
    } else {
      createdConfig = true;
      accountingConfigId = (
        await prisma.accountingConfig.create({
          data: { baseCurrencyId, isActive: true },
        })
      ).id;
    }

    vendorId = (
      await prisma.vendor.create({
        data: { code: `VB2-${runSuffix}`, name: `Vendor B2 ${runSuffix}`, isActive: true },
      })
    ).id;

    // Deactivate any pre-existing active AP_BILL policies so our test policy is deterministic
    await prisma.approvalPolicy.updateMany({
      where: { entityType: ApprovalEntityType.AP_BILL, isActive: true },
      data: { isActive: false },
    });

    const policy = await prisma.approvalPolicy.create({
      data: {
        code: `APB-POL-${runSuffix}`,
        name: `AP Bill 2-Step Policy ${runSuffix}`,
        entityType: ApprovalEntityType.AP_BILL,
        currencyId: null,
        priority: 1,
        isActive: true,
        steps: {
          create: [
            { stepOrder: 1, roleId: role1Id, isRequired: true },
            { stepOrder: 2, roleId: role2Id, isRequired: true },
          ],
        },
      },
    });
    createdPolicyIds.push(policy.id);
  });

  afterAll(async () => {
    try {
      if (accountingConfigId) {
        if (createdConfig) {
          await prisma.accountingConfig.delete({ where: { id: accountingConfigId } });
        } else if (prevBaseCurrencyId) {
          await prisma.accountingConfig.update({
            where: { id: accountingConfigId },
            data: { baseCurrencyId: prevBaseCurrencyId },
          });
        }
      }
      if (createdBillIds.length > 0) {
        const reqs = await prisma.approvalRequest.findMany({
          where: { apBillId: { in: createdBillIds } },
          select: { id: true },
        });
        const reqIds = reqs.map((r) => r.id);
        if (reqIds.length > 0) {
          await prisma.$executeRawUnsafe(`ALTER TABLE approval_requests DISABLE TRIGGER trg_approval_requests_immutability`);
          await prisma.$executeRawUnsafe(`ALTER TABLE approval_requests DISABLE TRIGGER trg_approval_requests_validate_commit`);
          await prisma.$executeRawUnsafe(`ALTER TABLE approval_request_steps DISABLE TRIGGER trg_approval_request_steps_immutability`);
          await prisma.$executeRawUnsafe(`ALTER TABLE approval_request_steps DISABLE TRIGGER trg_approval_request_steps_validate_commit`);
          await prisma.$executeRawUnsafe(`ALTER TABLE approval_actions DISABLE TRIGGER trg_approval_actions_immutability`);
          await prisma.approvalAction.deleteMany({ where: { approvalRequestId: { in: reqIds } } });
          await prisma.approvalRequestStep.deleteMany({ where: { approvalRequestId: { in: reqIds } } });
          await prisma.approvalRequest.deleteMany({ where: { id: { in: reqIds } } });
          await prisma.$executeRawUnsafe(`ALTER TABLE approval_actions ENABLE TRIGGER trg_approval_actions_immutability`);
          await prisma.$executeRawUnsafe(`ALTER TABLE approval_request_steps ENABLE TRIGGER trg_approval_request_steps_validate_commit`);
          await prisma.$executeRawUnsafe(`ALTER TABLE approval_request_steps ENABLE TRIGGER trg_approval_request_steps_immutability`);
          await prisma.$executeRawUnsafe(`ALTER TABLE approval_requests ENABLE TRIGGER trg_approval_requests_validate_commit`);
          await prisma.$executeRawUnsafe(`ALTER TABLE approval_requests ENABLE TRIGGER trg_approval_requests_immutability`);
        }

        await prisma.$executeRawUnsafe(`ALTER TABLE ap_bills DISABLE TRIGGER trg_ap_bills_immutability`);
        await prisma.$executeRawUnsafe(`ALTER TABLE ap_bill_lines DISABLE TRIGGER trg_ap_bill_lines_immutability`);
        await prisma.$executeRawUnsafe(`ALTER TABLE ap_bill_lines DISABLE TRIGGER trg_ap_bill_lines_validate_commit`);
        await prisma.apBillLine.deleteMany({ where: { billId: { in: createdBillIds } } });
        await prisma.apBill.deleteMany({ where: { id: { in: createdBillIds } } });
        await prisma.$executeRawUnsafe(`ALTER TABLE ap_bill_lines ENABLE TRIGGER trg_ap_bill_lines_validate_commit`);
        await prisma.$executeRawUnsafe(`ALTER TABLE ap_bill_lines ENABLE TRIGGER trg_ap_bill_lines_immutability`);
        await prisma.$executeRawUnsafe(`ALTER TABLE ap_bills ENABLE TRIGGER trg_ap_bills_immutability`);
      }
      if (createdPolicyIds.length > 0) {
        await prisma.approvalPolicyStep.deleteMany({ where: { policyId: { in: createdPolicyIds } } });
        await prisma.approvalPolicy.deleteMany({ where: { id: { in: createdPolicyIds } } });
      }
      await prisma.auditLog.deleteMany({
        where: { userId: { in: [creatorId, approver1Id, approver2Id] } },
      });
      await prisma.vendor.deleteMany({ where: { id: vendorId } });
      await prisma.chartOfAccount.deleteMany({ where: { id: expenseAccountId } });
      await prisma.currency.deleteMany({ where: { id: fxCurrencyId } });
      await prisma.user.deleteMany({ where: { id: { in: [creatorId, approver1Id, approver2Id] } } });
      await prisma.role.deleteMany({ where: { id: { in: [role1Id, role2Id] } } });
    } finally {
      await Promise.all([prisma.$disconnect(), prisma2.$disconnect()]);
    }
  });

  async function makeDraftBill(suffix: string, unitPrice = '100.00') {
    const bill = await apBillsService.createDraft(
      {
        vendorId,
        vendorInvoiceNumber: `INV-B2-${runSuffix}-${suffix}`,
        invoiceDate: '2026-01-10',
        currencyId: fxCurrencyId,
        exchangeRate: '3.6700',
        lines: [{ expenseAccountId, description: 'Freight cost', quantity: '1', unitPrice }],
      },
      creatorId,
    );
    createdBillIds.push(bill.id);
    return bill;
  }

  it('submits DRAFT bill, enforces maker-checker, executes 2-step approval to APPROVED, and creates 0 journals', async () => {
    const bill = await makeDraftBill('FLOW1');
    const journalsBefore = await prisma.journalEntry.count();

    const req = await apBillsService.submitDraft(bill.id, creatorId);
    expect(req.entityType).toBe(ApprovalEntityType.AP_BILL);
    expect(req.status).toBe(ApprovalRequestStatus.PENDING);
    expect(req.steps).toHaveLength(2);
    expect(new Prisma.Decimal(req.amount!).eq(new Prisma.Decimal('367.00'))).toBe(true);

    const submittedBill = await prisma.apBill.findUniqueOrThrow({ where: { id: bill.id } });
    expect(submittedBill.status).toBe(ApBillStatus.PENDING_APPROVAL);
    expect(submittedBill.submittedById).toBe(creatorId);
    expect(submittedBill.submittedAt).not.toBeNull();

    // Maker-checker blocks bill creator from approving
    await expect(
      approvalsService.approveRequest(req.id, { comment: 'self-approve' }, creatorId),
    ).rejects.toThrow(ForbiddenException);

    // Step 1 approval leaves bill PENDING_APPROVAL
    const afterStep1 = await approvalsService.approveRequest(
      req.id,
      { comment: 'step 1 ok' },
      approver1Id,
    );
    expect(afterStep1.status).toBe(ApprovalRequestStatus.PENDING);
    expect(afterStep1.currentStep).toBe(2);
    const midBill = await prisma.apBill.findUniqueOrThrow({ where: { id: bill.id } });
    expect(midBill.status).toBe(ApBillStatus.PENDING_APPROVAL);

    // Step 2 (final) approval transitions bill to APPROVED and sets approvedById = approver2Id
    const afterStep2 = await approvalsService.approveRequest(
      req.id,
      { comment: 'final ok' },
      approver2Id,
    );
    expect(afterStep2.status).toBe(ApprovalRequestStatus.APPROVED);

    const approvedBill = await prisma.apBill.findUniqueOrThrow({ where: { id: bill.id } });
    expect(approvedBill.status).toBe(ApBillStatus.APPROVED);
    expect(approvedBill.approvedById).toBe(approver2Id);
    expect(approvedBill.approvedAt).not.toBeNull();
    expect(approvedBill.journalEntryId).toBeNull();

    // No journal entry created on approval
    const journalsAfter = await prisma.journalEntry.count();
    expect(journalsAfter).toBe(journalsBefore);
  });

  it('rejects concurrent duplicate submissions across two DB connections', async () => {
    const bill = await makeDraftBill('CONCSUB');

    const results = await Promise.allSettled([
      apBillsService.submitDraft(bill.id, creatorId),
      apBillsService2.submitDraft(bill.id, creatorId),
    ]);

    const fulfilled = results.filter((r) => r.status === 'fulfilled');
    const rejected = results.filter((r) => r.status === 'rejected');
    expect(fulfilled).toHaveLength(1);
    expect(rejected).toHaveLength(1);
    if (rejected[0].status === 'rejected') {
      expect(rejected[0].reason).toBeInstanceOf(ConflictException);
    }

    const pendingCount = await prisma.approvalRequest.count({
      where: { apBillId: bill.id, status: ApprovalRequestStatus.PENDING },
    });
    expect(pendingCount).toBe(1);
  });

  it('returns bill to DRAFT on rejection, preserves immutable rejected history, allows edit & resubmission, and blocks reusing rejected request', async () => {
    const bill = await makeDraftBill('REJ1');
    const req1 = await apBillsService.submitDraft(bill.id, creatorId);

    const rejectedReq = await approvalsService.rejectRequest(
      req1.id,
      { comment: 'Wrong unit price' },
      approver1Id,
    );
    expect(rejectedReq.status).toBe(ApprovalRequestStatus.REJECTED);

    const returnedBill = await prisma.apBill.findUniqueOrThrow({ where: { id: bill.id } });
    expect(returnedBill.status).toBe(ApBillStatus.DRAFT);
    expect(returnedBill.submittedById).toBeNull();
    expect(returnedBill.submittedAt).toBeNull();

    // Old rejected request cannot be reused
    await expect(
      approvalsService.approveRequest(req1.id, { comment: 'retry old' }, approver1Id),
    ).rejects.toThrow(ConflictException);

    // Edit bill in DRAFT and resubmit -> creates a NEW ApprovalRequest
    const updatedBill = await apBillsService.updateLine(
      bill.id,
      bill.lines[0].id,
      { unitPrice: '150.00' },
      creatorId,
    );
    expect(new Prisma.Decimal(updatedBill.totalAmount).eq(new Prisma.Decimal('150.00'))).toBe(true);

    const req2 = await apBillsService.submitDraft(bill.id, creatorId);
    expect(req2.id).not.toBe(req1.id);
    expect(req2.status).toBe(ApprovalRequestStatus.PENDING);

    // Rejected req1 remains intact as immutable history
    const oldReqPersisted = await prisma.approvalRequest.findUniqueOrThrow({
      where: { id: req1.id },
      include: { actions: true },
    });
    expect(oldReqPersisted.status).toBe(ApprovalRequestStatus.REJECTED);
    expect(oldReqPersisted.actions.some((a) => a.action === 'REJECTED')).toBe(true);
  });

  it('serializes concurrent approve vs reject across two DB connections consistently', async () => {
    const bill = await makeDraftBill('CONCDEC');
    const req = await apBillsService.submitDraft(bill.id, creatorId);
    // Advance to final step 2
    await approvalsService.approveRequest(req.id, { comment: 'step 1' }, approver1Id);

    const results = await Promise.allSettled([
      approvalsService.approveRequest(req.id, { comment: 'approve' }, approver2Id),
      approvalsService2.rejectRequest(req.id, { comment: 'reject' }, approver2Id),
    ]);

    const fulfilled = results.filter((r) => r.status === 'fulfilled');
    const rejected = results.filter((r) => r.status === 'rejected');
    expect(fulfilled).toHaveLength(1);
    expect(rejected).toHaveLength(1);
    if (rejected[0].status === 'rejected') {
      expect(rejected[0].reason).toBeInstanceOf(ConflictException);
    }

    const finalReq = await prisma.approvalRequest.findUniqueOrThrow({ where: { id: req.id } });
    const finalBill = await prisma.apBill.findUniqueOrThrow({ where: { id: bill.id } });
    if (finalReq.status === ApprovalRequestStatus.APPROVED) {
      expect(finalBill.status).toBe(ApBillStatus.APPROVED);
    } else {
      expect(finalReq.status).toBe(ApprovalRequestStatus.REJECTED);
      expect(finalBill.status).toBe(ApBillStatus.DRAFT);
    }
  });

  it('rolls back lifecycle transition when AuditLog creation fails', async () => {
    const bill = await makeDraftBill('AUDITRB');
    const handler = new ApBillApprovalTargetHandler();

    await expect(
      prisma.$transaction(async (tx) => {
        const ctx = await handler.lockAndValidateForSubmission(tx, bill.id, creatorId);
        await handler.onRequestSubmitted(tx, ctx, {
          id: randomUUID(),
          requestedById: creatorId,
        } as any);
        // Simulate AuditLog failure inside same tx
        await tx.$executeRawUnsafe(`INSERT INTO audit_logs (id, user_id, module, action) VALUES (NULL, NULL, 'AP_BILLS', 'FAIL')`);
      }),
    ).rejects.toThrow();

    const persisted = await prisma.apBill.findUniqueOrThrow({ where: { id: bill.id } });
    expect(persisted.status).toBe(ApBillStatus.DRAFT);
    expect(persisted.submittedAt).toBeNull();
  });
});
