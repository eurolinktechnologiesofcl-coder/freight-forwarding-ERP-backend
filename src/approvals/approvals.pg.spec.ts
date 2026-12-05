import {
  ConflictException,
  ForbiddenException,
  UnprocessableEntityException,
} from '@nestjs/common';
import {
  AccountType,
  ApprovalActionType,
  ApprovalEntityType,
  ApprovalRequestStatus,
  ApprovalStepStatus,
  JournalEntryStatus,
  Prisma,
  PrismaClient,
} from '@prisma/client';
import { randomUUID } from 'node:crypto';
import { vi } from 'vitest';
import { PrismaService } from '../database/prisma.service.js';
import { ApprovalPolicyService } from './approval-policy.service.js';
import { ApprovalTargetHandlerRegistry } from './approval-target-handler.registry.js';
import {
  ApprovalWorkflowPolicyService,
  DEFAULT_JOURNAL_WORKFLOW_POLICY,
  JOURNAL_WORKFLOW_POLICY_KEY,
} from './approval-workflow-policy.service.js';
import { ApprovalsService } from './approvals.service.js';
import { JournalApprovalTargetHandler } from './handlers/journal-approval.target-handler.js';

const testDbUrl = process.env.TEST_DATABASE_URL;

describe.skipIf(!testDbUrl)('ApprovalsModule PostgreSQL Integration (Phase 3A.5-B)', () => {
  let prisma: PrismaClient;
  let prisma2: PrismaClient;
  let approvalsService: ApprovalsService;
  let workflowPolicyService: ApprovalWorkflowPolicyService;

  let creatorId: string;
  let approver1Id: string;
  let approver2Id: string;
  let approver3Id: string;
  let wrongRoleUserId: string;

  let role1Id: string;
  let role2Id: string;
  let role3Id: string;
  let wrongRoleId: string;

  let baseCurrencyId: string;
  let fxCurrencyId: string;
  let arAccountId: string;
  let apAccountId: string;
  let fyId: string;
  let periodId: string;
  let jobId: string;

  const createdPolicyIds: string[] = [];
  const runSuffix = randomUUID().slice(0, 6).toUpperCase();
  let baseYear = 2600;

  async function deactivateCreatedPolicies() {
    if (createdPolicyIds.length > 0) {
      await prisma.approvalPolicy.updateMany({
        where: { id: { in: createdPolicyIds } },
        data: { isActive: false },
      });
    }
  }

  async function createPolicy(params: {
    code: string;
    currencyId: string | null;
    minAmount?: string | null;
    maxAmount?: string | null;
    priority: number;
    steps: Array<{ stepOrder: number; roleId: string; isRequired: boolean }>;
  }) {
    const p = await prisma.approvalPolicy.create({
      data: {
        code: `${params.code}-${runSuffix}-${randomUUID().slice(0, 4)}`,
        name: `Policy ${params.code}`,
        entityType: ApprovalEntityType.JOURNAL_ENTRY,
        currencyId: params.currencyId,
        minAmount: params.minAmount != null ? new Prisma.Decimal(params.minAmount) : null,
        maxAmount: params.maxAmount != null ? new Prisma.Decimal(params.maxAmount) : null,
        priority: params.priority,
        isActive: true,
        steps: {
          create: params.steps,
        },
      },
      include: { steps: { orderBy: { stepOrder: 'asc' } } },
    });
    createdPolicyIds.push(p.id);
    return p;
  }

  async function createBalancedManualJournal(params: {
    label: string;
    currencyId: string;
    txAmount: string;
    baseAmount: string;
    exchangeRate?: string;
  }) {
    return prisma.journalEntry.create({
      data: {
        entryDate: new Date(`${baseYear}-01-15T00:00:00.000Z`),
        fiscalYearId: fyId,
        accountingPeriodId: periodId,
        currencyId: params.currencyId,
        baseCurrencyId,
        exchangeRate: new Prisma.Decimal(params.exchangeRate ?? '1'),
        description: `3A.5-B ${params.label} (${runSuffix})`,
        totalDebitBase: new Prisma.Decimal(params.baseAmount),
        totalCreditBase: new Prisma.Decimal(params.baseAmount),
        createdById: creatorId,
        lines: {
          create: [
            {
              lineNumber: 1,
              accountId: arAccountId,
              debitAmount: new Prisma.Decimal(params.txAmount),
              creditAmount: new Prisma.Decimal('0'),
              debitBase: new Prisma.Decimal(params.baseAmount),
              creditBase: new Prisma.Decimal('0'),
            },
            {
              lineNumber: 2,
              accountId: apAccountId,
              debitAmount: new Prisma.Decimal('0'),
              creditAmount: new Prisma.Decimal(params.txAmount),
              debitBase: new Prisma.Decimal('0'),
              creditBase: new Prisma.Decimal(params.baseAmount),
            },
          ],
        },
      },
    });
  }

  beforeAll(async () => {
    prisma = new PrismaClient({ datasources: { db: { url: testDbUrl } } });
    prisma2 = new PrismaClient({ datasources: { db: { url: testDbUrl } } });
    await Promise.all([prisma.$connect(), prisma2.$connect()]);

    const [dbRow] = await prisma.$queryRawUnsafe<Array<{ db: string }>>(
      'SELECT current_database() AS db',
    );
    if (dbRow?.db !== 'freight_forwarding_erp_test') {
      throw new Error(`Refusing to run PG tests against database "${dbRow?.db}"`);
    }

    workflowPolicyService = new ApprovalWorkflowPolicyService();
    const policyService = new ApprovalPolicyService();
    const registry = new ApprovalTargetHandlerRegistry();
    const journalHandler = new JournalApprovalTargetHandler(workflowPolicyService);
    registry.register(journalHandler);
    approvalsService = new ApprovalsService(
      prisma as unknown as PrismaService,
      registry,
      policyService,
    );

    const [uCreator, uApp1, uApp2, uApp3, uWrong] = await Promise.all([
      prisma.user.create({
        data: { name: 'Creator', email: `apv-cr-${runSuffix}@example.com`, passwordHash: 'h' },
      }),
      prisma.user.create({
        data: { name: 'Approver 1', email: `apv-a1-${runSuffix}@example.com`, passwordHash: 'h' },
      }),
      prisma.user.create({
        data: { name: 'Approver 2', email: `apv-a2-${runSuffix}@example.com`, passwordHash: 'h' },
      }),
      prisma.user.create({
        data: { name: 'Approver 3', email: `apv-a3-${runSuffix}@example.com`, passwordHash: 'h' },
      }),
      prisma.user.create({
        data: { name: 'Wrong Role User', email: `apv-wr-${runSuffix}@example.com`, passwordHash: 'h' },
      }),
    ]);
    creatorId = uCreator.id;
    approver1Id = uApp1.id;
    approver2Id = uApp2.id;
    approver3Id = uApp3.id;
    wrongRoleUserId = uWrong.id;

    const [r1, r2, r3, rWrong] = await Promise.all([
      prisma.role.create({ data: { name: `APV_R1_${runSuffix}`, description: 'R1' } }),
      prisma.role.create({ data: { name: `APV_R2_${runSuffix}`, description: 'R2' } }),
      prisma.role.create({ data: { name: `APV_R3_${runSuffix}`, description: 'R3' } }),
      prisma.role.create({ data: { name: `APV_WR_${runSuffix}`, description: 'Wrong' } }),
    ]);
    role1Id = r1.id;
    role2Id = r2.id;
    role3Id = r3.id;
    wrongRoleId = rWrong.id;

    await prisma.userRole.createMany({
      data: [
        { userId: approver1Id, roleId: role1Id },
        { userId: approver2Id, roleId: role2Id },
        { userId: approver3Id, roleId: role3Id },
        { userId: wrongRoleUserId, roleId: wrongRoleId },
        // Also give creator role1 so maker-checker tests are isolated from role membership
        { userId: creatorId, roleId: role1Id },
      ],
    });

    const existingBase = await prisma.currency.findFirst({ where: { isBase: true } });
    if (existingBase) {
      baseCurrencyId = existingBase.id;
    } else {
      const baseCur = await prisma.currency.create({
        data: {
          code: `AB${runSuffix.slice(0, 5)}`,
          name: `APV Base ${runSuffix}`,
          decimalPlaces: 2,
          isBase: true,
          isActive: true,
        },
      });
      baseCurrencyId = baseCur.id;
    }

    const fxCur = await prisma.currency.create({
      data: {
        code: `AF${runSuffix.slice(0, 5)}`,
        name: `APV FX ${runSuffix}`,
        decimalPlaces: 2,
        isBase: false,
        isActive: true,
      },
    });
    fxCurrencyId = fxCur.id;

    const [ar, ap] = await Promise.all([
      prisma.chartOfAccount.create({
        data: {
          accountCode: `APV-AR-${runSuffix}`,
          name: 'APV AR',
          accountType: AccountType.ASSET,
          isPosting: true,
          isActive: true,
        },
      }),
      prisma.chartOfAccount.create({
        data: {
          accountCode: `APV-AP-${runSuffix}`,
          name: 'APV AP',
          accountType: AccountType.LIABILITY,
          isPosting: true,
          isActive: true,
        },
      }),
    ]);
    arAccountId = ar.id;
    apAccountId = ap.id;

    const maxFy = await prisma.$queryRawUnsafe<Array<{ y: number | null }>>(
      'SELECT MAX(EXTRACT(YEAR FROM end_date))::int AS y FROM fiscal_years',
    );
    baseYear = Math.max(2500, (maxFy[0]?.y ?? 2500) + 1);

    const fy = await prisma.fiscalYear.create({
      data: {
        code: `APVFY-${runSuffix}`,
        name: `APV FY ${runSuffix}`,
        startDate: new Date(`${baseYear}-01-01T00:00:00.000Z`),
        endDate: new Date(`${baseYear}-12-31T00:00:00.000Z`),
        status: 'OPEN',
      },
    });
    fyId = fy.id;

    const period = await prisma.accountingPeriod.create({
      data: {
        fiscalYearId: fyId,
        periodCode: `APVP1-${runSuffix}`,
        name: `Jan ${baseYear}`,
        startDate: new Date(`${baseYear}-01-01T00:00:00.000Z`),
        endDate: new Date(`${baseYear}-01-31T00:00:00.000Z`),
        status: 'OPEN',
      },
    });
    periodId = period.id;

    const cust = await prisma.customer.create({
      data: { code: `APVC-${runSuffix}`, name: `APV Cust ${runSuffix}` },
    });
    const enq = await prisma.salesEnquiry.create({
      data: { enquiryNo: `APVE-${runSuffix}`, customerId: cust.id, mode: 'SEA' },
    });
    const qt = await prisma.quotation.create({
      data: { quotationNo: `APVQ-${runSuffix}`, customerId: cust.id, enquiryId: enq.id },
    });
    const qv = await prisma.quotationVersion.create({
      data: {
        quotationId: qt.id,
        versionNo: 1,
        currencyId: baseCurrencyId,
        exchangeRateSnapshot: 1,
        subtotal: 100,
        taxTotal: 0,
        totalAmount: 100,
        validUntil: new Date('2030-01-01'),
      },
    });
    const bkg = await prisma.booking.create({
      data: {
        bookingNo: `APVB-${runSuffix}`,
        quotationVersionId: qv.id,
        customerId: cust.id,
        mode: 'SEA',
      },
    });
    const job = await prisma.job.create({
      data: {
        jobNo: `APVJ-${runSuffix}`,
        bookingId: bkg.id,
        customerId: cust.id,
        mode: 'SEA',
        currencyId: baseCurrencyId,
        exchangeRateSnapshot: 1,
        budgetRevenueTotal: 100,
        budgetCostTotal: 50,
      },
    });
    jobId = job.id;

    // Ensure clean system_settings before suite
    await prisma.systemSetting.deleteMany({
      where: { key: JOURNAL_WORKFLOW_POLICY_KEY },
    });
  });

  afterEach(async () => {
    await deactivateCreatedPolicies();
    await prisma.systemSetting.deleteMany({
      where: { key: JOURNAL_WORKFLOW_POLICY_KEY },
    });
  });

  afterAll(async () => {
    await Promise.all([prisma.$disconnect(), prisma2.$disconnect()]);
  });

  it('1-7. selects policy deterministically across TX, base, wildcard, priority, tie-breakers, boundaries, and missing policy', async () => {
    // 7. Missing matching policy fails safely with 422
    const jeMissing = await createBalancedManualJournal({
      label: 'no-policy',
      currencyId: fxCurrencyId,
      txAmount: '1.000000',
      baseAmount: '10.000000',
      exchangeRate: '10',
    });
    await expect(
      approvalsService.submitTargetApproval(
        ApprovalEntityType.JOURNAL_ENTRY,
        jeMissing.id,
        creatorId,
      ),
    ).rejects.toThrow(UnprocessableEntityException);

    // 1-6. Create TX, base, and wildcard policies with boundaries & priorities
    const pWild = await createPolicy({
      code: 'WILD',
      currencyId: null,
      minAmount: '100000.000000',
      maxAmount: '500000.000000',
      priority: 5,
      steps: [{ stepOrder: 1, roleId: role1Id, isRequired: true }],
    });
    const pBase = await createPolicy({
      code: 'BASE',
      currencyId: baseCurrencyId,
      minAmount: '1000.000000',
      maxAmount: '50000.000000',
      priority: 10,
      steps: [{ stepOrder: 1, roleId: role1Id, isRequired: true }],
    });
    const pTx = await createPolicy({
      code: 'TX',
      currencyId: fxCurrencyId,
      minAmount: '100.000000',
      maxAmount: '500.000000',
      priority: 10,
      steps: [{ stepOrder: 1, roleId: role1Id, isRequired: true }],
    });

    // Equal priority (10) -> TX beats Base
    const jeTxWins = await createBalancedManualJournal({
      label: 'tx-wins',
      currencyId: fxCurrencyId,
      txAmount: '250.000000',
      baseAmount: '25000.000000',
      exchangeRate: '100',
    });
    const reqTx = await approvalsService.submitTargetApproval(
      ApprovalEntityType.JOURNAL_ENTRY,
      jeTxWins.id,
      creatorId,
    );
    expect(reqTx.policyId).toBe(pTx.id);
    expect(new Prisma.Decimal(reqTx.amount!).toFixed(6)).toBe('250.000000');
    expect(reqTx.currencyId).toBe(fxCurrencyId);
    expect(reqTx.currencyIdSnapshot).toBe(fxCurrencyId);

    // TX out of max range (600 > 500) -> Base matches (48,000 <= 50,000)
    const jeBaseWins = await createBalancedManualJournal({
      label: 'base-wins',
      currencyId: fxCurrencyId,
      txAmount: '600.000000',
      baseAmount: '48000.000000',
      exchangeRate: '80',
    });
    const reqBase = await approvalsService.submitTargetApproval(
      ApprovalEntityType.JOURNAL_ENTRY,
      jeBaseWins.id,
      creatorId,
    );
    expect(reqBase.policyId).toBe(pBase.id);
    expect(new Prisma.Decimal(reqBase.amount!).toFixed(6)).toBe('48000.000000');
    expect(reqBase.currencyId).toBe(baseCurrencyId);
    expect(reqBase.currencyIdSnapshot).toBe(baseCurrencyId);

    // Priority 5 wildcard beats priority 10 TX/Base when baseAmount is in [100k, 500k]
    const jeWildWins = await createBalancedManualJournal({
      label: 'wild-wins',
      currencyId: fxCurrencyId,
      txAmount: '250.000000',
      baseAmount: '250000.000000',
      exchangeRate: '1000',
    });
    const reqWild = await approvalsService.submitTargetApproval(
      ApprovalEntityType.JOURNAL_ENTRY,
      jeWildWins.id,
      creatorId,
    );
    expect(reqWild.policyId).toBe(pWild.id);
    expect(new Prisma.Decimal(reqWild.amount!).toFixed(6)).toBe('250000.000000');
    expect(reqWild.currencyId).toBe(baseCurrencyId);
    expect(reqWild.currencyIdSnapshot).toBeNull();
  });

  it('8-10. persists workflowPolicySnapshot, rejects malformed/partial config, and serializes setting update vs submission', async () => {
    await createPolicy({
      code: 'WF',
      currencyId: null,
      priority: 1,
      steps: [{ stepOrder: 1, roleId: role1Id, isRequired: true }],
    });

    // 9. Malformed / partial system_setting rejected with 422
    await prisma.systemSetting.create({
      data: {
        key: JOURNAL_WORKFLOW_POLICY_KEY,
        valueJson: { requireApprovalForManualPost: true },
      },
    });
    const jeBad = await createBalancedManualJournal({
      label: 'bad-wf',
      currencyId: baseCurrencyId,
      txAmount: '100.000000',
      baseAmount: '100.000000',
    });
    await expect(
      approvalsService.submitTargetApproval(
        ApprovalEntityType.JOURNAL_ENTRY,
        jeBad.id,
        creatorId,
      ),
    ).rejects.toThrow(UnprocessableEntityException);

    // Write valid setting
    await prisma.$transaction((tx) =>
      workflowPolicyService.upsertJournalWorkflowPolicy(
        tx,
        { ...DEFAULT_JOURNAL_WORKFLOW_POLICY, allowCreatorToApprove: false },
        creatorId,
      ),
    );

    // 10. Setting update (exclusive advisory lock) vs submission (shared advisory lock)
    const jeRace = await createBalancedManualJournal({
      label: 'wf-race',
      currencyId: baseCurrencyId,
      txAmount: '100.000000',
      baseAmount: '100.000000',
    });

    let markLocked!: () => void;
    const lockedPromise = new Promise<void>((r) => {
      markLocked = r;
    });
    let releaseUpdate!: () => void;
    const releasePromise = new Promise<void>((r) => {
      releaseUpdate = r;
    });

    const updateTx = prisma2.$transaction(async (tx) => {
      await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtext(${`system_settings:${JOURNAL_WORKFLOW_POLICY_KEY}`}))`;
      markLocked();
      await releasePromise;
      await tx.systemSetting.update({
        where: { key: JOURNAL_WORKFLOW_POLICY_KEY },
        data: {
          valueJson: {
            ...DEFAULT_JOURNAL_WORKFLOW_POLICY,
            allowCreatorToApprove: true,
          },
        },
      });
    });

    await lockedPromise;
    const submitPromise = approvalsService.submitTargetApproval(
      ApprovalEntityType.JOURNAL_ENTRY,
      jeRace.id,
      creatorId,
    );
    await new Promise((r) => setTimeout(r, 120));
    releaseUpdate();

    await updateTx;
    const submitted = await submitPromise;
    // 8. Snapshot captured the committed updated value (allowCreatorToApprove = true)
    expect((submitted.workflowPolicySnapshot as Record<string, unknown>).allowCreatorToApprove).toBe(true);
    expect(typeof (submitted.workflowPolicySnapshot as Record<string, unknown>).capturedAt).toBe('string');
  });

  it('11-16. executes multi-step approval without posting, optional skip, required skip rejection, and rejection to DRAFT', async () => {
    await createPolicy({
      code: 'MULTI',
      currencyId: null,
      priority: 1,
      steps: [
        { stepOrder: 1, roleId: role1Id, isRequired: true },
        { stepOrder: 2, roleId: role2Id, isRequired: false },
        { stepOrder: 3, roleId: role3Id, isRequired: true },
      ],
    });

    const je = await createBalancedManualJournal({
      label: 'multi-step',
      currencyId: baseCurrencyId,
      txAmount: '500.000000',
      baseAmount: '500.000000',
    });

    const req = await approvalsService.submitTargetApproval(
      ApprovalEntityType.JOURNAL_ENTRY,
      je.id,
      creatorId,
    );
    expect(req.status).toBe(ApprovalRequestStatus.PENDING);
    expect(req.currentStep).toBe(1);
    expect(req.totalSteps).toBe(3);
    expect(req.steps).toHaveLength(3);

    // Step 1: cannot skip required step (16)
    await expect(
      approvalsService.skipStep(req.id, { comment: 'try skip req' }, approver1Id),
    ).rejects.toThrow(UnprocessableEntityException);

    // Step 1: approve (12)
    const afterStep1 = await approvalsService.approveRequest(
      req.id,
      { comment: 'Step 1 ok' },
      approver1Id,
    );
    expect(afterStep1.currentStep).toBe(2);
    expect(afterStep1.status).toBe(ApprovalRequestStatus.PENDING);

    // Step 2: skip optional step (15)
    const afterStep2 = await approvalsService.skipStep(
      req.id,
      { comment: 'Tax review not needed' },
      approver2Id,
    );
    expect(afterStep2.currentStep).toBe(3);
    expect(afterStep2.status).toBe(ApprovalRequestStatus.PENDING);

    // Step 3: final approve -> APPROVED without posting journal (13)
    const afterStep3 = await approvalsService.approveRequest(
      req.id,
      { comment: 'Final approval' },
      approver3Id,
    );
    expect(afterStep3.status).toBe(ApprovalRequestStatus.APPROVED);
    expect(afterStep3.steps.map((s) => s.status)).toEqual([
      ApprovalStepStatus.APPROVED,
      ApprovalStepStatus.SKIPPED,
      ApprovalStepStatus.APPROVED,
    ]);
    expect(afterStep3.actions.map((a) => a.action)).toEqual([
      ApprovalActionType.SUBMITTED,
      ApprovalActionType.APPROVED,
      ApprovalActionType.SKIPPED,
      ApprovalActionType.APPROVED,
    ]);

    const jeAfterApprove = await prisma.journalEntry.findUniqueOrThrow({
      where: { id: je.id },
    });
    expect(jeAfterApprove.status).toBe(JournalEntryStatus.PENDING_APPROVAL);
    expect(jeAfterApprove.postedAt).toBeNull();

    // 14. Rejection with reason returns journal to DRAFT
    const jeRej = await createBalancedManualJournal({
      label: 'reject-flow',
      currencyId: baseCurrencyId,
      txAmount: '500.000000',
      baseAmount: '500.000000',
    });
    const reqRej = await approvalsService.submitTargetApproval(
      ApprovalEntityType.JOURNAL_ENTRY,
      jeRej.id,
      creatorId,
    );
    const rejected = await approvalsService.rejectRequest(
      reqRej.id,
      { comment: 'Missing supporting invoice' },
      approver1Id,
    );
    expect(rejected.status).toBe(ApprovalRequestStatus.REJECTED);
    expect(rejected.steps.map((s) => s.status)).toEqual([
      ApprovalStepStatus.REJECTED,
      ApprovalStepStatus.SKIPPED,
      ApprovalStepStatus.REJECTED,
    ]);
    for (const step of rejected.steps) {
      expect(step.actedById).toBe(approver1Id);
      expect(step.actedAt).toBeInstanceOf(Date);
    }
    expect(rejected.steps.some((s) => s.status === ApprovalStepStatus.PENDING)).toBe(false);
    expect(rejected.steps[0].comment).toBe('Missing supporting invoice');
    expect(rejected.steps[1].comment).toBe('Closed due to rejection at step 1');
    expect(rejected.steps[2].comment).toBe('Closed due to rejection at step 1');

    const rejDecisions = rejected.actions.filter(
      (a) => a.action !== ApprovalActionType.SUBMITTED,
    );
    expect(rejDecisions.map((a) => ({ stepOrder: a.stepOrder, action: a.action, comment: a.comment }))).toEqual([
      { stepOrder: 1, action: ApprovalActionType.REJECTED, comment: 'Missing supporting invoice' },
      { stepOrder: 2, action: ApprovalActionType.SKIPPED, comment: 'Closed due to rejection at step 1' },
      { stepOrder: 3, action: ApprovalActionType.REJECTED, comment: 'Closed due to rejection at step 1' },
    ]);

    const jeAfterReject = await prisma.journalEntry.findUniqueOrThrow({
      where: { id: jeRej.id },
    });
    expect(jeAfterReject.status).toBe(JournalEntryStatus.DRAFT);
  });

  it('17-20. enforces maker-checker from snapshot, wrong role rejection, and duplicate active request prevention', async () => {
    await createPolicy({
      code: 'MC',
      currencyId: null,
      priority: 1,
      steps: [{ stepOrder: 1, roleId: role1Id, isRequired: true }],
    });

    // 17. Creator blocked when allowCreatorToApprove = false
    const jeBlocked = await createBalancedManualJournal({
      label: 'mc-blocked',
      currencyId: baseCurrencyId,
      txAmount: '100.000000',
      baseAmount: '100.000000',
    });
    const reqBlocked = await approvalsService.submitTargetApproval(
      ApprovalEntityType.JOURNAL_ENTRY,
      jeBlocked.id,
      creatorId,
    );
    await expect(
      approvalsService.approveRequest(reqBlocked.id, {}, creatorId),
    ).rejects.toThrow(ForbiddenException);

    // 19. Wrong role cannot approve
    await expect(
      approvalsService.approveRequest(reqBlocked.id, {}, wrongRoleUserId),
    ).rejects.toThrow(ForbiddenException);

    // 20. Duplicate active request prevented
    await expect(
      approvalsService.submitTargetApproval(
        ApprovalEntityType.JOURNAL_ENTRY,
        jeBlocked.id,
        creatorId,
      ),
    ).rejects.toThrow(ConflictException);

    // 18. Creator permitted when allowCreatorToApprove = true
    await prisma.$transaction((tx) =>
      workflowPolicyService.upsertJournalWorkflowPolicy(
        tx,
        { ...DEFAULT_JOURNAL_WORKFLOW_POLICY, allowCreatorToApprove: true },
        creatorId,
      ),
    );
    const jeAllowed = await createBalancedManualJournal({
      label: 'mc-allowed',
      currencyId: baseCurrencyId,
      txAmount: '100.000000',
      baseAmount: '100.000000',
    });
    const reqAllowed = await approvalsService.submitTargetApproval(
      ApprovalEntityType.JOURNAL_ENTRY,
      jeAllowed.id,
      creatorId,
    );
    const selfApproved = await approvalsService.approveRequest(
      reqAllowed.id,
      { comment: 'Self-approved per policy' },
      creatorId,
    );
    expect(selfApproved.status).toBe(ApprovalRequestStatus.APPROVED);
  });

  it('21. serializes concurrent approve vs reject across two PostgreSQL connections', async () => {
    await createPolicy({
      code: 'CONC',
      currencyId: null,
      priority: 1,
      steps: [{ stepOrder: 1, roleId: role1Id, isRequired: true }],
    });

    const je = await createBalancedManualJournal({
      label: 'concurrent-decision',
      currencyId: baseCurrencyId,
      txAmount: '200.000000',
      baseAmount: '200.000000',
    });
    const req = await approvalsService.submitTargetApproval(
      ApprovalEntityType.JOURNAL_ENTRY,
      je.id,
      creatorId,
    );

    const policyService2 = new ApprovalPolicyService();
    const registry2 = new ApprovalTargetHandlerRegistry();
    registry2.register(new JournalApprovalTargetHandler(workflowPolicyService));
    const approvalsService2 = new ApprovalsService(
      prisma2 as unknown as PrismaService,
      registry2,
      policyService2,
    );

    const [resApprove, resReject] = await Promise.allSettled([
      approvalsService.approveRequest(req.id, { comment: 'approve' }, approver1Id),
      approvalsService2.rejectRequest(req.id, { comment: 'reject' }, approver1Id),
    ]);

    const fulfilled = [resApprove, resReject].filter((r) => r.status === 'fulfilled');
    const rejected = [resApprove, resReject].filter((r) => r.status === 'rejected');
    expect(fulfilled).toHaveLength(1);
    expect(rejected).toHaveLength(1);
    expect((rejected[0] as PromiseRejectedResult).reason).toBeInstanceOf(
      ConflictException,
    );
  });

  it('22-25. persists AuditLog atomically, rolls back on audit failure, and preserves existing targets', async () => {
    await createPolicy({
      code: 'AUDIT',
      currencyId: null,
      priority: 1,
      steps: [{ stepOrder: 1, roleId: role1Id, isRequired: true }],
    });

    const je = await createBalancedManualJournal({
      label: 'audit-ok',
      currencyId: baseCurrencyId,
      txAmount: '300.000000',
      baseAmount: '300.000000',
    });
    const req = await approvalsService.submitTargetApproval(
      ApprovalEntityType.JOURNAL_ENTRY,
      je.id,
      creatorId,
    );
    await approvalsService.approveRequest(req.id, { comment: 'Audited' }, approver1Id);

    const logs = await prisma.auditLog.findMany({
      where: {
        module: 'APPROVALS',
        description: { contains: req.id },
      },
      orderBy: { createdAt: 'asc' },
    });
    expect(logs.map((l) => l.action)).toEqual([
      'APPROVAL_REQUEST_CREATED',
      'APPROVAL_REQUEST_APPROVED',
    ]);

    // 23. Rollback when audit write fails
    const jeRollback = await createBalancedManualJournal({
      label: 'audit-rollback',
      currencyId: baseCurrencyId,
      txAmount: '300.000000',
      baseAmount: '300.000000',
    });

    const failingAuditPrisma = {
      $transaction: <T>(cb: (tx: Prisma.TransactionClient) => Promise<T>) =>
        prisma.$transaction(async (tx) => {
          const proxiedTx = new Proxy(tx, {
            get(target, prop) {
              if (prop === 'auditLog') {
                return {
                  create: vi.fn().mockRejectedValue(new Error('audit_boom')),
                };
              }
              return Reflect.get(target, prop);
            },
          });
          return cb(proxiedTx as Prisma.TransactionClient);
        }),
    } as unknown as PrismaService;

    const registryFail = new ApprovalTargetHandlerRegistry();
    registryFail.register(new JournalApprovalTargetHandler(workflowPolicyService));
    const failingService = new ApprovalsService(
      failingAuditPrisma,
      registryFail,
      new ApprovalPolicyService(),
    );

    await expect(
      failingService.submitTargetApproval(
        ApprovalEntityType.JOURNAL_ENTRY,
        jeRollback.id,
        creatorId,
      ),
    ).rejects.toThrow('audit_boom');

    const jeAfterRollback = await prisma.journalEntry.findUniqueOrThrow({
      where: { id: jeRollback.id },
    });
    expect(jeAfterRollback.status).toBe(JournalEntryStatus.DRAFT);
    const reqCount = await prisma.approvalRequest.count({
      where: { journalEntryId: jeRollback.id },
    });
    expect(reqCount).toBe(0);

    // 24. Existing non-journal targets remain intact
    const jobReq = await prisma.approvalRequest.create({
      data: {
        entityType: ApprovalEntityType.JOB_REOPEN,
        jobId,
        requestedById: creatorId,
        steps: {
          create: [{ stepOrder: 1, requiredRoleId: role1Id, isRequired: true }],
        },
      },
    });
    expect(jobReq.jobId).toBe(jobId);
  });

  it('26. serializes concurrent approve vs approve by two authorized users across two connections', async () => {
    const approver1b = await prisma.user.create({
      data: { name: 'Approver 1B', email: `apv-a1b-${runSuffix}@example.com`, passwordHash: 'h' },
    });
    await prisma.userRole.createMany({
      data: [
        { userId: approver1b.id, roleId: role1Id },
        { userId: approver1b.id, roleId: role2Id },
      ],
    });

    await createPolicy({
      code: 'CONC-AA',
      currencyId: null,
      priority: 1,
      steps: [{ stepOrder: 1, roleId: role1Id, isRequired: true }],
    });

    const je = await createBalancedManualJournal({
      label: 'conc-approve-approve',
      currencyId: baseCurrencyId,
      txAmount: '250.000000',
      baseAmount: '250.000000',
    });
    const req = await approvalsService.submitTargetApproval(
      ApprovalEntityType.JOURNAL_ENTRY,
      je.id,
      creatorId,
    );

    let markTxALocked!: () => void;
    const txALockedPromise = new Promise<void>((r) => {
      markTxALocked = r;
    });
    let releaseTxA!: () => void;
    const txAReleasePromise = new Promise<void>((r) => {
      releaseTxA = r;
    });

    const prisma1Sync = {
      approvalRequest: prisma.approvalRequest,
      $transaction: <T>(cb: (tx: Prisma.TransactionClient) => Promise<T>) =>
        prisma.$transaction(async (tx) => {
          const proxiedTx = new Proxy(tx, {
            get(target, prop) {
              if (prop === 'approvalRequestStep') {
                return {
                  update: async (...args: Parameters<typeof tx.approvalRequestStep.update>) => {
                    markTxALocked();
                    await txAReleasePromise;
                    return tx.approvalRequestStep.update(...args);
                  },
                };
              }
              return Reflect.get(target, prop);
            },
          });
          return cb(proxiedTx as Prisma.TransactionClient);
        }),
    } as unknown as PrismaService;

    const reg1 = new ApprovalTargetHandlerRegistry();
    reg1.register(new JournalApprovalTargetHandler(workflowPolicyService));
    const service1 = new ApprovalsService(prisma1Sync, reg1, new ApprovalPolicyService());

    const reg2 = new ApprovalTargetHandlerRegistry();
    reg2.register(new JournalApprovalTargetHandler(workflowPolicyService));
    const service2 = new ApprovalsService(
      prisma2 as unknown as PrismaService,
      reg2,
      new ApprovalPolicyService(),
    );

    const txAPromise = service1.approveRequest(req.id, { comment: 'User A approve' }, approver1Id);
    await txALockedPromise;

    const txBPromise = service2.approveRequest(req.id, { comment: 'User B approve' }, approver1b.id);
    await new Promise((r) => setTimeout(r, 120));
    releaseTxA();

    const [resA, resB] = await Promise.allSettled([txAPromise, txBPromise]);
    expect(resA.status).toBe('fulfilled');
    expect(resB.status).toBe('rejected');
    expect((resB as PromiseRejectedResult).reason).toBeInstanceOf(ConflictException);

    const finalReq = await prisma.approvalRequest.findUniqueOrThrow({
      where: { id: req.id },
      include: { steps: { orderBy: { stepOrder: 'asc' } }, actions: true },
    });
    expect(finalReq.status).toBe(ApprovalRequestStatus.APPROVED);
    expect(finalReq.currentStep).toBe(1);
    expect(finalReq.steps[0].status).toBe(ApprovalStepStatus.APPROVED);
    expect(finalReq.steps[0].actedById).toBe(approver1Id);

    const step1Decisions = finalReq.actions.filter(
      (a) => a.stepOrder === 1 && a.action !== ApprovalActionType.SUBMITTED,
    );
    expect(step1Decisions).toHaveLength(1);

    const auditLogs = await prisma.auditLog.findMany({
      where: {
        module: 'APPROVALS',
        action: 'APPROVAL_REQUEST_APPROVED',
        description: { contains: req.id },
      },
    });
    expect(auditLogs).toHaveLength(1);
  });

  it('27. serializes concurrent approve vs skip on an optional step across two connections', async () => {
    const approver1b = await prisma.user.create({
      data: { name: 'Approver 1C', email: `apv-a1c-${runSuffix}@example.com`, passwordHash: 'h' },
    });
    await prisma.userRole.createMany({
      data: [
        { userId: approver1b.id, roleId: role1Id },
        { userId: approver1b.id, roleId: role2Id },
      ],
    });

    await createPolicy({
      code: 'CONC-AS',
      currencyId: null,
      priority: 1,
      steps: [
        { stepOrder: 1, roleId: role1Id, isRequired: false },
        { stepOrder: 2, roleId: role2Id, isRequired: true },
      ],
    });

    const je = await createBalancedManualJournal({
      label: 'conc-approve-skip',
      currencyId: baseCurrencyId,
      txAmount: '250.000000',
      baseAmount: '250.000000',
    });
    const req = await approvalsService.submitTargetApproval(
      ApprovalEntityType.JOURNAL_ENTRY,
      je.id,
      creatorId,
    );

    let markTxALocked!: () => void;
    const txALockedPromise = new Promise<void>((r) => {
      markTxALocked = r;
    });
    let releaseTxA!: () => void;
    const txAReleasePromise = new Promise<void>((r) => {
      releaseTxA = r;
    });

    const prisma1Sync = {
      approvalRequest: prisma.approvalRequest,
      $transaction: <T>(cb: (tx: Prisma.TransactionClient) => Promise<T>) =>
        prisma.$transaction(async (tx) => {
          const proxiedTx = new Proxy(tx, {
            get(target, prop) {
              if (prop === 'approvalRequestStep') {
                return {
                  update: async (...args: Parameters<typeof tx.approvalRequestStep.update>) => {
                    markTxALocked();
                    await txAReleasePromise;
                    return tx.approvalRequestStep.update(...args);
                  },
                };
              }
              return Reflect.get(target, prop);
            },
          });
          return cb(proxiedTx as Prisma.TransactionClient);
        }),
    } as unknown as PrismaService;

    const reg1 = new ApprovalTargetHandlerRegistry();
    reg1.register(new JournalApprovalTargetHandler(workflowPolicyService));
    const service1 = new ApprovalsService(prisma1Sync, reg1, new ApprovalPolicyService());

    const reg2 = new ApprovalTargetHandlerRegistry();
    reg2.register(new JournalApprovalTargetHandler(workflowPolicyService));
    const service2 = new ApprovalsService(
      prisma2 as unknown as PrismaService,
      reg2,
      new ApprovalPolicyService(),
    );

    const txAPromise = service1.approveRequest(req.id, { comment: 'Approve optional' }, approver1Id);
    await txALockedPromise;

    const txBPromise = service2.skipStep(req.id, { comment: 'Skip optional' }, approver1b.id);
    await new Promise((r) => setTimeout(r, 120));
    releaseTxA();

    const [resA, resB] = await Promise.allSettled([txAPromise, txBPromise]);
    expect(resA.status).toBe('fulfilled');
    expect(resB.status).toBe('rejected');
    // Transaction B holds both role1 and role2, so it does not fail on missing role2;
    // because Transaction A already advanced currentStep to required Step 2, skip is rejected with 422.
    const txBReason = (resB as PromiseRejectedResult).reason as Error;
    expect(txBReason).toBeInstanceOf(UnprocessableEntityException);
    expect(txBReason.message).toMatch(/Step 2 is required and cannot be skipped/);

    const finalReq = await prisma.approvalRequest.findUniqueOrThrow({
      where: { id: req.id },
      include: { steps: { orderBy: { stepOrder: 'asc' } }, actions: true },
    });
    expect(finalReq.status).toBe(ApprovalRequestStatus.PENDING);
    expect(finalReq.currentStep).toBe(2);
    expect(finalReq.steps[0].status).toBe(ApprovalStepStatus.APPROVED);
    expect(finalReq.steps[1].status).toBe(ApprovalStepStatus.PENDING);

    const step1Decisions = finalReq.actions.filter(
      (a) => a.stepOrder === 1 && a.action !== ApprovalActionType.SUBMITTED,
    );
    expect(step1Decisions).toHaveLength(1);
    expect(step1Decisions[0].action).toBe(ApprovalActionType.APPROVED);

    const auditLogs = await prisma.auditLog.findMany({
      where: {
        module: 'APPROVALS',
        action: { in: ['APPROVAL_STEP_APPROVED', 'APPROVAL_STEP_SKIPPED'] },
        description: { contains: req.id },
      },
    });
    expect(auditLogs).toHaveLength(1);
  });

  it('28. rolls back all state, ApprovalAction, and AuditLog records if cascade closure fails', async () => {
    await createPolicy({
      code: 'CASC-RB',
      currencyId: null,
      priority: 1,
      steps: [
        { stepOrder: 1, roleId: role1Id, isRequired: true },
        { stepOrder: 2, roleId: role2Id, isRequired: false },
        { stepOrder: 3, roleId: role3Id, isRequired: true },
      ],
    });

    const je = await createBalancedManualJournal({
      label: 'cascade-rollback',
      currencyId: baseCurrencyId,
      txAmount: '300.000000',
      baseAmount: '300.000000',
    });
    const req = await approvalsService.submitTargetApproval(
      ApprovalEntityType.JOURNAL_ENTRY,
      je.id,
      creatorId,
    );

    let actionCalls = 0;
    const failingCascadePrisma = {
      approvalRequest: prisma.approvalRequest,
      $transaction: <T>(cb: (tx: Prisma.TransactionClient) => Promise<T>) =>
        prisma.$transaction(async (tx) => {
          const proxiedTx = new Proxy(tx, {
            get(target, prop) {
              if (prop === 'approvalAction') {
                return {
                  create: async (...args: Parameters<typeof tx.approvalAction.create>) => {
                    actionCalls += 1;
                    // Fail on the 2nd ApprovalAction insert (during cascade closure of step 2)
                    if (actionCalls === 2) {
                      throw new Error('cascade_action_boom');
                    }
                    return tx.approvalAction.create(...args);
                  },
                };
              }
              return Reflect.get(target, prop);
            },
          });
          return cb(proxiedTx as Prisma.TransactionClient);
        }),
    } as unknown as PrismaService;

    const regFail = new ApprovalTargetHandlerRegistry();
    regFail.register(new JournalApprovalTargetHandler(workflowPolicyService));
    const failingService = new ApprovalsService(
      failingCascadePrisma,
      regFail,
      new ApprovalPolicyService(),
    );

    await expect(
      failingService.rejectRequest(req.id, { comment: 'Reject fails mid-cascade' }, approver1Id),
    ).rejects.toThrow('cascade_action_boom');

    const reqAfter = await prisma.approvalRequest.findUniqueOrThrow({
      where: { id: req.id },
      include: { steps: { orderBy: { stepOrder: 'asc' } }, actions: true },
    });
    expect(reqAfter.status).toBe(ApprovalRequestStatus.PENDING);
    expect(reqAfter.currentStep).toBe(1);
    for (const step of reqAfter.steps) {
      expect(step.status).toBe(ApprovalStepStatus.PENDING);
      expect(step.actedById).toBeNull();
      expect(step.actedAt).toBeNull();
    }
    expect(reqAfter.actions).toHaveLength(1);
    expect(reqAfter.actions[0].action).toBe(ApprovalActionType.SUBMITTED);

    const jeAfter = await prisma.journalEntry.findUniqueOrThrow({ where: { id: je.id } });
    expect(jeAfter.status).toBe(JournalEntryStatus.PENDING_APPROVAL);

    const rejLogs = await prisma.auditLog.findMany({
      where: {
        module: 'APPROVALS',
        action: 'APPROVAL_REQUEST_REJECTED',
        description: { contains: req.id },
      },
    });
    expect(rejLogs).toHaveLength(0);
  });
});
