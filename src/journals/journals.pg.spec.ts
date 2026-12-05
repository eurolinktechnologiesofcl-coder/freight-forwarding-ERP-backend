import {
  ConflictException,
  ForbiddenException,
  UnprocessableEntityException,
} from '@nestjs/common';
import {
  AccountType,
  ApprovalEntityType,
  ApprovalRequestStatus,
  ApprovalStepStatus,
  ChargeCategory,
  JobClosureStatus,
  JobOperationalStatus,
  JournalEntryStatus,
  Prisma,
  PrismaClient,
} from '@prisma/client';
import { randomUUID } from 'node:crypto';
import { vi } from 'vitest';
import { ApprovalPolicyService } from '../approvals/approval-policy.service.js';
import { ApprovalTargetHandlerRegistry } from '../approvals/approval-target-handler.registry.js';
import {
  ApprovalWorkflowPolicyService,
  DEFAULT_JOURNAL_WORKFLOW_POLICY,
  JOURNAL_WORKFLOW_POLICY_KEY,
} from '../approvals/approval-workflow-policy.service.js';
import { ApprovalsService } from '../approvals/approvals.service.js';
import { JournalApprovalTargetHandler } from '../approvals/handlers/journal-approval.target-handler.js';
import { PrismaService } from '../database/prisma.service.js';
import { JournalsService } from './journals.service.js';

const testDbUrl = process.env.TEST_DATABASE_URL;

describe.skipIf(!testDbUrl)('JournalsModule PostgreSQL Integration (Phase 3A.5-C)', () => {
  let prisma: PrismaClient;
  let prisma2: PrismaClient;
  let journalsService: JournalsService;
  let journalsService2: JournalsService;
  let approvalsService: ApprovalsService;
  let workflowPolicyService: ApprovalWorkflowPolicyService;

  let creatorId: string;
  let posterId: string;
  let approverId: string;
  let roleId: string;

  let baseCurrencyId: string;
  let fxCurrencyId: string;
  let arAccountId: string;
  let apAccountId: string;
  let fxGainLossAccountId: string;
  let nonPostingAccountId: string;
  let inactiveAccountId: string;

  let fyOpenId: string;
  let fyClosedId: string;
  let periodOpenId: string;
  let periodClosedId: string;
  let baseYear = 2800;

  let createdAccountingConfigId: string | null = null;
  const createdPolicyIds: string[] = [];
  const runSuffix = randomUUID().slice(0, 6).toUpperCase();

  async function deactivateCreatedPolicies() {
    if (createdPolicyIds.length > 0) {
      await prisma.approvalPolicy.updateMany({
        where: { id: { in: createdPolicyIds } },
        data: { isActive: false },
      });
    }
  }

  async function createJournalPolicy(steps: Array<{ stepOrder: number; roleId: string; isRequired: boolean }>) {
    const p = await prisma.approvalPolicy.create({
      data: {
        code: `JRN-${runSuffix}-${randomUUID().slice(0, 4)}`,
        name: `Journal Policy ${runSuffix}`,
        entityType: ApprovalEntityType.JOURNAL_ENTRY,
        currencyId: null,
        priority: 1,
        isActive: true,
        steps: { create: steps },
      },
    });
    createdPolicyIds.push(p.id);
    return p;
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

    const registry1 = new ApprovalTargetHandlerRegistry();
    registry1.register(new JournalApprovalTargetHandler(workflowPolicyService));
    approvalsService = new ApprovalsService(
      prisma as unknown as PrismaService,
      registry1,
      new ApprovalPolicyService(),
    );
    journalsService = new JournalsService(
      prisma as unknown as PrismaService,
      workflowPolicyService,
      approvalsService,
    );

    const registry2 = new ApprovalTargetHandlerRegistry();
    registry2.register(new JournalApprovalTargetHandler(workflowPolicyService));
    const approvalsService2 = new ApprovalsService(
      prisma2 as unknown as PrismaService,
      registry2,
      new ApprovalPolicyService(),
    );
    journalsService2 = new JournalsService(
      prisma2 as unknown as PrismaService,
      workflowPolicyService,
      approvalsService2,
    );

    const [uCreator, uPoster, uApprover] = await Promise.all([
      prisma.user.create({
        data: { name: 'JRN Creator', email: `jrn-cr-${runSuffix}@example.com`, passwordHash: 'h' },
      }),
      prisma.user.create({
        data: { name: 'JRN Poster', email: `jrn-po-${runSuffix}@example.com`, passwordHash: 'h' },
      }),
      prisma.user.create({
        data: { name: 'JRN Approver', email: `jrn-ap-${runSuffix}@example.com`, passwordHash: 'h' },
      }),
    ]);
    creatorId = uCreator.id;
    posterId = uPoster.id;
    approverId = uApprover.id;

    const role = await prisma.role.create({
      data: { name: `JRN_APPROVER_${runSuffix}`, description: 'Journal Approver' },
    });
    roleId = role.id;
    await prisma.userRole.create({ data: { userId: approverId, roleId } });

    const existingConfig = await prisma.accountingConfig.findFirst({
      where: { isActive: true },
    });
    if (existingConfig) {
      baseCurrencyId = existingConfig.baseCurrencyId;
      if (existingConfig.fxGainLossAccountId) {
        fxGainLossAccountId = existingConfig.fxGainLossAccountId;
      } else {
        const fxAcc = await prisma.chartOfAccount.create({
          data: {
            accountCode: `JRN-FX-${runSuffix}`,
            name: 'JRN FX Gain/Loss',
            accountType: AccountType.REVENUE,
            isPosting: true,
            isActive: true,
          },
        });
        await prisma.accountingConfig.update({
          where: { id: existingConfig.id },
          data: { fxGainLossAccountId: fxAcc.id },
        });
        fxGainLossAccountId = fxAcc.id;
      }
    } else {
      const existingBase = await prisma.currency.findFirst({ where: { isBase: true } });
      if (existingBase) {
        baseCurrencyId = existingBase.id;
      } else {
        const bc = await prisma.currency.create({
          data: {
            code: `JB${runSuffix.slice(0, 5)}`,
            name: `JRN Base ${runSuffix}`,
            decimalPlaces: 2,
            isBase: true,
            isActive: true,
          },
        });
        baseCurrencyId = bc.id;
      }
      const fxAcc = await prisma.chartOfAccount.create({
        data: {
          accountCode: `JRN-FX-${runSuffix}`,
          name: 'JRN FX Gain/Loss',
          accountType: AccountType.REVENUE,
          isPosting: true,
          isActive: true,
        },
      });
      fxGainLossAccountId = fxAcc.id;
      const createdCfg = await prisma.accountingConfig.create({
        data: {
          baseCurrencyId,
          fxGainLossAccountId,
          isActive: true,
        },
      });
      createdAccountingConfigId = createdCfg.id;
    }

    const fxCur = await prisma.currency.create({
      data: {
        code: `JF${runSuffix.slice(0, 5)}`,
        name: `JRN FX ${runSuffix}`,
        decimalPlaces: 2,
        isBase: false,
        isActive: true,
      },
    });
    fxCurrencyId = fxCur.id;

    const [ar, ap, nonPost, inactive] = await Promise.all([
      prisma.chartOfAccount.create({
        data: {
          accountCode: `JRN-AR-${runSuffix}`,
          name: 'JRN AR',
          accountType: AccountType.ASSET,
          isPosting: true,
          isActive: true,
        },
      }),
      prisma.chartOfAccount.create({
        data: {
          accountCode: `JRN-AP-${runSuffix}`,
          name: 'JRN AP',
          accountType: AccountType.LIABILITY,
          isPosting: true,
          isActive: true,
        },
      }),
      prisma.chartOfAccount.create({
        data: {
          accountCode: `JRN-NP-${runSuffix}`,
          name: 'JRN Non-Posting',
          accountType: AccountType.ASSET,
          isPosting: false,
          isActive: true,
        },
      }),
      prisma.chartOfAccount.create({
        data: {
          accountCode: `JRN-IN-${runSuffix}`,
          name: 'JRN Inactive',
          accountType: AccountType.EXPENSE,
          isPosting: true,
          isActive: false,
        },
      }),
    ]);
    arAccountId = ar.id;
    apAccountId = ap.id;
    nonPostingAccountId = nonPost.id;
    inactiveAccountId = inactive.id;

    const maxFy = await prisma.$queryRawUnsafe<Array<{ y: number | null }>>(
      'SELECT MAX(EXTRACT(YEAR FROM end_date))::int AS y FROM fiscal_years',
    );
    baseYear = Math.max(2800, (maxFy[0]?.y ?? 2800) + 1);

    const fyOpen = await prisma.fiscalYear.create({
      data: {
        code: `JRNFY1-${runSuffix}`,
        name: `JRN Open FY ${baseYear}`,
        startDate: new Date(`${baseYear}-01-01T00:00:00.000Z`),
        endDate: new Date(`${baseYear}-12-31T00:00:00.000Z`),
        status: 'OPEN',
      },
    });
    fyOpenId = fyOpen.id;

    const [pOpen, pClosed] = await Promise.all([
      prisma.accountingPeriod.create({
        data: {
          fiscalYearId: fyOpenId,
          periodCode: `JRNP1-${runSuffix}`,
          name: `Jan ${baseYear}`,
          startDate: new Date(`${baseYear}-01-01T00:00:00.000Z`),
          endDate: new Date(`${baseYear}-01-31T00:00:00.000Z`),
          status: 'OPEN',
        },
      }),
      prisma.accountingPeriod.create({
        data: {
          fiscalYearId: fyOpenId,
          periodCode: `JRNP2-${runSuffix}`,
          name: `Feb ${baseYear}`,
          startDate: new Date(`${baseYear}-02-01T00:00:00.000Z`),
          endDate: new Date(`${baseYear}-02-28T00:00:00.000Z`),
          status: 'CLOSED',
        },
      }),
    ]);
    periodOpenId = pOpen.id;
    periodClosedId = pClosed.id;

    const fyClosed = await prisma.fiscalYear.create({
      data: {
        code: `JRNFY2-${runSuffix}`,
        name: `JRN Closed FY ${baseYear + 1}`,
        startDate: new Date(`${baseYear + 1}-01-01T00:00:00.000Z`),
        endDate: new Date(`${baseYear + 1}-12-31T00:00:00.000Z`),
        status: 'CLOSED',
      },
    });
    fyClosedId = fyClosed.id;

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
    try {
      if (createdAccountingConfigId) {
        await prisma.accountingConfig.deleteMany({
          where: { id: createdAccountingConfigId },
        });
      }
    } finally {
      await Promise.all([prisma.$disconnect(), prisma2.$disconnect()]);
    }
  });

  it('creates valid DRAFT, rejects invalid drafts/accounts/periods, and updates DRAFT lines cleanly', async () => {
    // Reject closed period, closed FY, non-posting, inactive, unbalanced
    await expect(
      journalsService.createDraft(
        {
          entryDate: `${baseYear}-02-15`,
          fiscalYearId: fyOpenId,
          accountingPeriodId: periodClosedId,
          currencyId: baseCurrencyId,
          description: 'Closed period',
          lines: [
            { accountId: arAccountId, debitAmount: '100', creditAmount: '0' },
            { accountId: apAccountId, debitAmount: '0', creditAmount: '100' },
          ],
        },
        creatorId,
      ),
    ).rejects.toThrow(UnprocessableEntityException);

    await expect(
      journalsService.createDraft(
        {
          entryDate: `${baseYear + 1}-01-15`,
          fiscalYearId: fyClosedId,
          accountingPeriodId: periodOpenId,
          currencyId: baseCurrencyId,
          description: 'Closed FY',
          lines: [
            { accountId: arAccountId, debitAmount: '100', creditAmount: '0' },
            { accountId: apAccountId, debitAmount: '0', creditAmount: '100' },
          ],
        },
        creatorId,
      ),
    ).rejects.toThrow(UnprocessableEntityException);

    await expect(
      journalsService.createDraft(
        {
          entryDate: `${baseYear}-01-15`,
          fiscalYearId: fyOpenId,
          accountingPeriodId: periodOpenId,
          currencyId: baseCurrencyId,
          description: 'Non-posting account',
          lines: [
            { accountId: nonPostingAccountId, debitAmount: '100', creditAmount: '0' },
            { accountId: apAccountId, debitAmount: '0', creditAmount: '100' },
          ],
        },
        creatorId,
      ),
    ).rejects.toThrow(UnprocessableEntityException);

    await expect(
      journalsService.createDraft(
        {
          entryDate: `${baseYear}-01-15`,
          fiscalYearId: fyOpenId,
          accountingPeriodId: periodOpenId,
          currencyId: baseCurrencyId,
          description: 'Inactive account',
          lines: [
            { accountId: inactiveAccountId, debitAmount: '100', creditAmount: '0' },
            { accountId: apAccountId, debitAmount: '0', creditAmount: '100' },
          ],
        },
        creatorId,
      ),
    ).rejects.toThrow(UnprocessableEntityException);

    // Valid DRAFT (ON_POST -> entryNumber null)
    const draft = await journalsService.createDraft(
      {
        entryDate: `${baseYear}-01-15`,
        fiscalYearId: fyOpenId,
        accountingPeriodId: periodOpenId,
        currencyId: baseCurrencyId,
        description: 'Initial draft',
        lines: [
          { accountId: arAccountId, debitAmount: '150.25', creditAmount: '0' },
          { accountId: apAccountId, debitAmount: '0', creditAmount: '150.25' },
        ],
      },
      creatorId,
    );
    expect(draft.status).toBe(JournalEntryStatus.DRAFT);
    expect(draft.entryNumber).toBeNull();
    expect(draft.lines).toHaveLength(2);

    // Update draft lines
    const updated = await journalsService.updateDraft(
      draft.id,
      {
        description: 'Updated draft',
        lines: [
          { accountId: arAccountId, debitAmount: '200.00', creditAmount: '0' },
          { accountId: apAccountId, debitAmount: '0', creditAmount: '200.00' },
        ],
      },
      creatorId,
    );
    expect(updated.description).toBe('Updated draft');
    expect(new Prisma.Decimal(updated.totalDebitBase).toFixed(2)).toBe('200.00');
    expect(updated.lines).toHaveLength(2);
  });

  it('handles FX conversion rounding adjustment, zero-base boundary, and ON_POST sequence allocation', async () => {
    await prisma.$transaction((tx) =>
      workflowPolicyService.upsertJournalWorkflowPolicy(
        tx,
        {
          ...DEFAULT_JOURNAL_WORKFLOW_POLICY,
          requireApprovalForManualPost: false,
          allowCreatorToPost: true,
        },
        creatorId,
      ),
    );

    // Zero-base boundary: 0.01 * 0.1 = 0.001 -> rounds to 0.00 in 2dp base currency
    const zeroBase = await journalsService.createDraft(
      {
        entryDate: `${baseYear}-01-15`,
        fiscalYearId: fyOpenId,
        accountingPeriodId: periodOpenId,
        currencyId: fxCurrencyId,
        exchangeRate: '0.1',
        description: 'FX zero-base',
        lines: [
          { accountId: arAccountId, debitAmount: '0.01', creditAmount: '0' },
          { accountId: apAccountId, debitAmount: '0', creditAmount: '0.01' },
        ],
      },
      creatorId,
    );
    const postedZeroBase = await journalsService.postJournal(zeroBase.id, {}, creatorId);
    expect(postedZeroBase.status).toBe(JournalEntryStatus.POSTED);
    expect(postedZeroBase.entryNumber).toMatch(/^JE-\d{6}$/);
    expect(new Prisma.Decimal(postedZeroBase.totalDebitBase).toFixed(2)).toBe('0.00');

    // Per-line FX rounding adjustment: 10.01 * 0.5 = 5.005 -> 5.01; 5.005 + 5.005 vs 10.02 * 0.5 = 5.01
    // Two debits of 10.01 (5.01 + 5.01 = 10.02) vs one credit of 20.02 (10.01) -> 0.01 rounding line
    const fxRound = await journalsService.createDraft(
      {
        entryDate: `${baseYear}-01-15`,
        fiscalYearId: fyOpenId,
        accountingPeriodId: periodOpenId,
        currencyId: fxCurrencyId,
        exchangeRate: '0.5',
        description: 'FX rounding diff',
        lines: [
          { accountId: arAccountId, debitAmount: '10.01', creditAmount: '0' },
          { accountId: arAccountId, debitAmount: '10.01', creditAmount: '0' },
          { accountId: apAccountId, debitAmount: '0', creditAmount: '20.02' },
        ],
      },
      creatorId,
    );
    expect(fxRound.lines).toHaveLength(4);
    expect(fxRound.lines[3].isRoundingAdjustment).toBe(true);
    expect(fxRound.lines[3].accountId).toBe(fxGainLossAccountId);

    const postedFxRound = await journalsService.postJournal(fxRound.id, {}, creatorId);
    expect(postedFxRound.status).toBe(JournalEntryStatus.POSTED);
  });

  it('enforces approval workflow, immutable creator-post snapshot, and blocks edits/posts in invalid states', async () => {
    const draft = await journalsService.createDraft(
      {
        entryDate: `${baseYear}-01-15`,
        fiscalYearId: fyOpenId,
        accountingPeriodId: periodOpenId,
        currencyId: baseCurrencyId,
        description: 'Approval lifecycle journal',
        lines: [
          { accountId: arAccountId, debitAmount: '500.00', creditAmount: '0' },
          { accountId: apAccountId, debitAmount: '0', creditAmount: '500.00' },
        ],
      },
      creatorId,
    );

    // Cannot post DRAFT when approval is required
    await expect(
      journalsService.postJournal(draft.id, {}, posterId),
    ).rejects.toThrow(UnprocessableEntityException);

    // Missing policy fails safely on submit
    await expect(
      journalsService.submitDraft(draft.id, creatorId),
    ).rejects.toThrow(UnprocessableEntityException);

    // Create policy and submit
    await createJournalPolicy([{ stepOrder: 1, roleId, isRequired: true }]);
    const submitted = await journalsService.submitDraft(draft.id, creatorId);
    expect(submitted.status).toBe(JournalEntryStatus.PENDING_APPROVAL);
    expect(submitted.entryNumber).toBeNull();
    const approvalReqId = submitted.approvalRequests[0].id;

    // Cannot edit non-DRAFT journal
    await expect(
      journalsService.updateDraft(draft.id, { description: 'Hacked' }, creatorId),
    ).rejects.toThrow(ConflictException);

    // Cannot post before approval
    await expect(
      journalsService.postJournal(draft.id, {}, posterId),
    ).rejects.toThrow(UnprocessableEntityException);

    // Approve request -> journal remains PENDING_APPROVAL
    await approvalsService.approveRequest(approvalReqId, { comment: 'Approved' }, approverId);

    // Change live setting to allowCreatorToPost = true AFTER submission/approval;
    // immutable snapshot still has allowCreatorToPost = false!
    await prisma.$transaction((tx) =>
      workflowPolicyService.upsertJournalWorkflowPolicy(
        tx,
        { ...DEFAULT_JOURNAL_WORKFLOW_POLICY, allowCreatorToPost: true },
        creatorId,
      ),
    );

    // Creator still blocked from posting due to immutable snapshot!
    await expect(
      journalsService.postJournal(draft.id, {}, creatorId),
    ).rejects.toThrow(ForbiddenException);

    // Different poster succeeds and allocates ON_POST entryNumber
    const posted = await journalsService.postJournal(draft.id, {}, posterId);
    expect(posted.status).toBe(JournalEntryStatus.POSTED);
    expect(posted.entryNumber).toMatch(/^JE-\d{6}$/);
    expect(posted.postedById).toBe(posterId);
    expect(posted.postedAt).toBeInstanceOf(Date);

    // Cannot void POSTED journal
    await expect(
      journalsService.voidJournal(draft.id, { voidReason: 'Attempt void' }, posterId),
    ).rejects.toThrow(ConflictException);
  });

  it('prevents submit when approval is disabled and allows direct post of DRAFT', async () => {
    await prisma.$transaction((tx) =>
      workflowPolicyService.upsertJournalWorkflowPolicy(
        tx,
        {
          ...DEFAULT_JOURNAL_WORKFLOW_POLICY,
          requireApprovalForManualPost: false,
          allowCreatorToPost: false,
        },
        creatorId,
      ),
    );

    const draft = await journalsService.createDraft(
      {
        entryDate: `${baseYear}-01-15`,
        fiscalYearId: fyOpenId,
        accountingPeriodId: periodOpenId,
        currencyId: baseCurrencyId,
        description: 'Direct post journal',
        lines: [
          { accountId: arAccountId, debitAmount: '300.00', creditAmount: '0' },
          { accountId: apAccountId, debitAmount: '0', creditAmount: '300.00' },
        ],
      },
      creatorId,
    );

    await expect(
      journalsService.submitDraft(draft.id, creatorId),
    ).rejects.toThrow(/not enabled/);

    // Creator blocked by allowCreatorToPost = false
    await expect(
      journalsService.postJournal(draft.id, {}, creatorId),
    ).rejects.toThrow(ForbiddenException);

    const posted = await journalsService.postJournal(draft.id, {}, posterId);
    expect(posted.status).toBe(JournalEntryStatus.POSTED);
  });

  it('voids DRAFT and PENDING_APPROVAL journals, enforces voidReason, and cancels pending approval', async () => {
    const draft1 = await journalsService.createDraft(
      {
        entryDate: `${baseYear}-01-15`,
        fiscalYearId: fyOpenId,
        accountingPeriodId: periodOpenId,
        currencyId: baseCurrencyId,
        description: 'Void draft',
        lines: [
          { accountId: arAccountId, debitAmount: '100.00', creditAmount: '0' },
          { accountId: apAccountId, debitAmount: '0', creditAmount: '100.00' },
        ],
      },
      creatorId,
    );

    // Void reason required by default
    await expect(
      journalsService.voidJournal(draft1.id, { voidReason: '   ' }, creatorId),
    ).rejects.toThrow(UnprocessableEntityException);

    const voidedDraft = await journalsService.voidJournal(
      draft1.id,
      { voidReason: 'Entered in error' },
      creatorId,
    );
    expect(voidedDraft.status).toBe(JournalEntryStatus.VOIDED);
    expect(voidedDraft.voidReason).toBe('Entered in error');

    // Void PENDING_APPROVAL cancels ApprovalRequest and closes steps
    await createJournalPolicy([{ stepOrder: 1, roleId, isRequired: true }]);
    const draft2 = await journalsService.createDraft(
      {
        entryDate: `${baseYear}-01-15`,
        fiscalYearId: fyOpenId,
        accountingPeriodId: periodOpenId,
        currencyId: baseCurrencyId,
        description: 'Void pending approval',
        lines: [
          { accountId: arAccountId, debitAmount: '100.00', creditAmount: '0' },
          { accountId: apAccountId, debitAmount: '0', creditAmount: '100.00' },
        ],
      },
      creatorId,
    );
    await journalsService.submitDraft(draft2.id, creatorId);

    const voidedPending = await journalsService.voidJournal(
      draft2.id,
      { voidReason: 'Cancelled before approval' },
      creatorId,
    );
    expect(voidedPending.status).toBe(JournalEntryStatus.VOIDED);
    expect(voidedPending.approvalRequests[0].status).toBe(
      ApprovalRequestStatus.CANCELLED,
    );
    expect(voidedPending.approvalRequests[0].steps[0].status).toBe(
      ApprovalStepStatus.REJECTED,
    );
  });

  it('serializes concurrent double-post across two connections', async () => {
    await prisma.$transaction((tx) =>
      workflowPolicyService.upsertJournalWorkflowPolicy(
        tx,
        {
          ...DEFAULT_JOURNAL_WORKFLOW_POLICY,
          requireApprovalForManualPost: false,
          allowCreatorToPost: true,
        },
        creatorId,
      ),
    );

    const draft = await journalsService.createDraft(
      {
        entryDate: `${baseYear}-01-15`,
        fiscalYearId: fyOpenId,
        accountingPeriodId: periodOpenId,
        currencyId: baseCurrencyId,
        description: 'Double post',
        lines: [
          { accountId: arAccountId, debitAmount: '400.00', creditAmount: '0' },
          { accountId: apAccountId, debitAmount: '0', creditAmount: '400.00' },
        ],
      },
      creatorId,
    );

    const [res1, res2] = await Promise.allSettled([
      journalsService.postJournal(draft.id, {}, posterId),
      journalsService2.postJournal(draft.id, {}, posterId),
    ]);

    const fulfilled = [res1, res2].filter((r) => r.status === 'fulfilled');
    const rejected = [res1, res2].filter((r) => r.status === 'rejected');
    expect(fulfilled).toHaveLength(1);
    expect(rejected).toHaveLength(1);
    expect((rejected[0] as PromiseRejectedResult).reason).toBeInstanceOf(
      ConflictException,
    );
  });

  it('serializes concurrent draft edit vs post, period close vs post, and account deactivation vs post', async () => {
    await prisma.$transaction((tx) =>
      workflowPolicyService.upsertJournalWorkflowPolicy(
        tx,
        {
          ...DEFAULT_JOURNAL_WORKFLOW_POLICY,
          requireApprovalForManualPost: false,
          allowCreatorToPost: true,
        },
        creatorId,
      ),
    );

    // A. Concurrent draft edit vs post
    const jEditPost = await journalsService.createDraft(
      {
        entryDate: `${baseYear}-01-15`,
        fiscalYearId: fyOpenId,
        accountingPeriodId: periodOpenId,
        currencyId: baseCurrencyId,
        description: 'Edit vs post',
        lines: [
          { accountId: arAccountId, debitAmount: '100.00', creditAmount: '0' },
          { accountId: apAccountId, debitAmount: '0', creditAmount: '100.00' },
        ],
      },
      creatorId,
    );

    const [editRes, postRes] = await Promise.allSettled([
      journalsService.updateDraft(
        jEditPost.id,
        {
          lines: [
            { accountId: arAccountId, debitAmount: '250.00', creditAmount: '0' },
            { accountId: apAccountId, debitAmount: '0', creditAmount: '250.00' },
          ],
        },
        creatorId,
      ),
      journalsService2.postJournal(jEditPost.id, {}, posterId),
    ]);
    // Either edit wins first (then post posts 250.00), or post wins first (then edit fails 409)
    const afterEditPost = await prisma.journalEntry.findUniqueOrThrow({
      where: { id: jEditPost.id },
      include: { lines: true },
    });
    expect(afterEditPost.status).toBe(JournalEntryStatus.POSTED);
    if (editRes.status === 'rejected') {
      expect(editRes.reason).toBeInstanceOf(ConflictException);
      expect(new Prisma.Decimal(afterEditPost.totalDebitBase).toFixed(2)).toBe('100.00');
    } else {
      expect(postRes.status).toBe('fulfilled');
      expect(new Prisma.Decimal(afterEditPost.totalDebitBase).toFixed(2)).toBe('250.00');
    }

    // B. Concurrent period close vs post (deterministic: close locks period FOR UPDATE first, post blocks on FOR SHARE)
    const closePeriod = await prisma.accountingPeriod.create({
      data: {
        fiscalYearId: fyOpenId,
        periodCode: `JRNP3-${runSuffix}`,
        name: `Mar ${baseYear}`,
        startDate: new Date(`${baseYear}-03-01T00:00:00.000Z`),
        endDate: new Date(`${baseYear}-03-31T00:00:00.000Z`),
        status: 'OPEN',
      },
    });
    const jCloseRace = await journalsService.createDraft(
      {
        entryDate: `${baseYear}-03-10`,
        fiscalYearId: fyOpenId,
        accountingPeriodId: closePeriod.id,
        currencyId: baseCurrencyId,
        description: 'Period close race',
        lines: [
          { accountId: arAccountId, debitAmount: '100.00', creditAmount: '0' },
          { accountId: apAccountId, debitAmount: '0', creditAmount: '100.00' },
        ],
      },
      creatorId,
    );

    let markPeriodLocked!: () => void;
    const periodLockedPromise = new Promise<void>((r) => {
      markPeriodLocked = r;
    });
    let releasePeriodClose!: () => void;
    const periodCloseReleasePromise = new Promise<void>((r) => {
      releasePeriodClose = r;
    });

    const closeTx = prisma.$transaction(async (tx) => {
      await tx.$queryRawUnsafe(
        `SELECT id FROM accounting_periods WHERE id = $1::uuid FOR UPDATE`,
        closePeriod.id,
      );
      markPeriodLocked();
      await periodCloseReleasePromise;
      await tx.accountingPeriod.update({
        where: { id: closePeriod.id },
        data: { status: 'CLOSED' },
      });
    });

    await periodLockedPromise;
    const postDuringClose = journalsService2.postJournal(jCloseRace.id, {}, posterId);
    await new Promise((r) => setTimeout(r, 120));
    releasePeriodClose();

    await closeTx;
    await expect(postDuringClose).rejects.toThrow(UnprocessableEntityException);
    const jCloseAfter = await prisma.journalEntry.findUniqueOrThrow({
      where: { id: jCloseRace.id },
    });
    expect(jCloseAfter.status).toBe(JournalEntryStatus.DRAFT);

    // C. Concurrent account deactivation vs post
    const tempAcc = await prisma.chartOfAccount.create({
      data: {
        accountCode: `JRN-TMP-${runSuffix}`,
        name: 'JRN Temp Active',
        accountType: AccountType.EXPENSE,
        isPosting: true,
        isActive: true,
      },
    });
    const jAccRace = await journalsService.createDraft(
      {
        entryDate: `${baseYear}-01-15`,
        fiscalYearId: fyOpenId,
        accountingPeriodId: periodOpenId,
        currencyId: baseCurrencyId,
        description: 'Account deactivate race',
        lines: [
          { accountId: tempAcc.id, debitAmount: '100.00', creditAmount: '0' },
          { accountId: apAccountId, debitAmount: '0', creditAmount: '100.00' },
        ],
      },
      creatorId,
    );

    let markAccLocked!: () => void;
    const accLockedPromise = new Promise<void>((r) => {
      markAccLocked = r;
    });
    let releaseAccDeactivate!: () => void;
    const accDeactivateReleasePromise = new Promise<void>((r) => {
      releaseAccDeactivate = r;
    });

    const accTx = prisma.$transaction(async (tx) => {
      await tx.$queryRawUnsafe(
        `SELECT id FROM chart_of_accounts WHERE id = $1::uuid FOR UPDATE`,
        tempAcc.id,
      );
      markAccLocked();
      await accDeactivateReleasePromise;
      await tx.chartOfAccount.update({
        where: { id: tempAcc.id },
        data: { isActive: false },
      });
    });

    await accLockedPromise;
    const postDuringDeactivate = journalsService2.postJournal(jAccRace.id, {}, posterId);
    await new Promise((r) => setTimeout(r, 120));
    releaseAccDeactivate();

    await accTx;
    await expect(postDuringDeactivate).rejects.toThrow(UnprocessableEntityException);
    const jAccAfter = await prisma.journalEntry.findUniqueOrThrow({
      where: { id: jAccRace.id },
    });
    expect(jAccAfter.status).toBe(JournalEntryStatus.DRAFT);
  });

  it('rolls back AuditLog and all state changes if AuditLog write fails on post', async () => {
    await prisma.$transaction((tx) =>
      workflowPolicyService.upsertJournalWorkflowPolicy(
        tx,
        {
          ...DEFAULT_JOURNAL_WORKFLOW_POLICY,
          requireApprovalForManualPost: false,
          allowCreatorToPost: true,
        },
        creatorId,
      ),
    );

    const draft = await journalsService.createDraft(
      {
        entryDate: `${baseYear}-01-15`,
        fiscalYearId: fyOpenId,
        accountingPeriodId: periodOpenId,
        currencyId: baseCurrencyId,
        description: 'Post audit rollback',
        lines: [
          { accountId: arAccountId, debitAmount: '120.00', creditAmount: '0' },
          { accountId: apAccountId, debitAmount: '0', creditAmount: '120.00' },
        ],
      },
      creatorId,
    );

    const failingPrisma = {
      $transaction: <T>(cb: (tx: Prisma.TransactionClient) => Promise<T>) =>
        prisma.$transaction(async (tx) => {
          const proxiedTx = new Proxy(tx, {
            get(target, prop) {
              if (prop === 'auditLog') {
                return { create: vi.fn().mockRejectedValue(new Error('audit_post_boom')) };
              }
              return Reflect.get(target, prop);
            },
          });
          return cb(proxiedTx as Prisma.TransactionClient);
        }),
    } as unknown as PrismaService;

    const failingService = new JournalsService(
      failingPrisma,
      workflowPolicyService,
      approvalsService,
    );

    await expect(
      failingService.postJournal(draft.id, {}, posterId),
    ).rejects.toThrow('audit_post_boom');

    const afterFail = await prisma.journalEntry.findUniqueOrThrow({
      where: { id: draft.id },
    });
    expect(afterFail.status).toBe(JournalEntryStatus.DRAFT);
    expect(afterFail.entryNumber).toBeNull();
    expect(afterFail.postedAt).toBeNull();
  });

  it('detects stale pre-read calendar IDs when concurrent updateDraft changes accountingPeriodId before postJournal locks journal', async () => {
    await prisma.$transaction((tx) =>
      workflowPolicyService.upsertJournalWorkflowPolicy(
        tx,
        {
          ...DEFAULT_JOURNAL_WORKFLOW_POLICY,
          requireApprovalForManualPost: false,
          allowCreatorToPost: true,
        },
        creatorId,
      ),
    );

    const periodAlt = await prisma.accountingPeriod.create({
      data: {
        fiscalYearId: fyOpenId,
        periodCode: `JRNP4-${runSuffix}`,
        name: `Apr ${baseYear}`,
        startDate: new Date(`${baseYear}-04-01T00:00:00.000Z`),
        endDate: new Date(`${baseYear}-04-30T00:00:00.000Z`),
        status: 'OPEN',
      },
    });

    const draft = await journalsService.createDraft(
      {
        entryDate: `${baseYear}-01-15`,
        fiscalYearId: fyOpenId,
        accountingPeriodId: periodOpenId,
        currencyId: baseCurrencyId,
        description: 'Stale calendar race',
        lines: [
          { accountId: arAccountId, debitAmount: '100.00', creditAmount: '0' },
          { accountId: apAccountId, debitAmount: '0', creditAmount: '100.00' },
        ],
      },
      creatorId,
    );

    let markPeriodLocked!: () => void;
    const periodLockedPromise = new Promise<void>((r) => {
      markPeriodLocked = r;
    });
    let releasePost!: () => void;
    const releasePostPromise = new Promise<void>((r) => {
      releasePost = r;
    });

    const syncPrisma = {
      $transaction: <T>(cb: (tx: Prisma.TransactionClient) => Promise<T>) =>
        prisma.$transaction(async (tx) => {
          const proxiedTx = new Proxy(tx, {
            get(target, prop) {
              if (prop === '$queryRaw') {
                return async (strings: TemplateStringsArray, ...values: unknown[]) => {
                  const sql = strings.join(' ');
                  if (sql.includes('FROM journal_entries') && sql.includes('FOR UPDATE')) {
                    markPeriodLocked();
                    await releasePostPromise;
                  }
                  return tx.$queryRaw(strings, ...values);
                };
              }
              return Reflect.get(target, prop);
            },
          });
          return cb(proxiedTx as Prisma.TransactionClient);
        }),
    } as unknown as PrismaService;

    const syncJournalsService = new JournalsService(
      syncPrisma,
      workflowPolicyService,
      approvalsService,
    );

    // Connection A starts postJournal, locks periodOpenId FOR SHARE, pauses before journal_entries FOR UPDATE
    const postPromise = syncJournalsService.postJournal(draft.id, {}, posterId);
    await periodLockedPromise;

    // Connection B updates draft's accountingPeriodId to periodAlt (April) and commits
    await journalsService2.updateDraft(
      draft.id,
      {
        entryDate: `${baseYear}-04-10`,
        accountingPeriodId: periodAlt.id,
      },
      creatorId,
    );

    // Connection A resumes, acquires journal_entries FOR UPDATE, sees period changed -> aborts with 409 ConflictException
    releasePost();
    await expect(postPromise).rejects.toThrow(ConflictException);

    const finalJournal = await prisma.journalEntry.findUniqueOrThrow({
      where: { id: draft.id },
    });
    expect(finalJournal.status).toBe(JournalEntryStatus.DRAFT);
    expect(finalJournal.accountingPeriodId).toBe(periodAlt.id);

    const periodAltRow = await prisma.accountingPeriod.findUniqueOrThrow({
      where: { id: periodAlt.id },
    });
    expect(periodAltRow.status).toBe('OPEN');
  });

  it('allocates unique entryNumber at creation under ON_CREATE and preserves it on post', async () => {
    await prisma.$transaction((tx) =>
      workflowPolicyService.upsertJournalWorkflowPolicy(
        tx,
        {
          ...DEFAULT_JOURNAL_WORKFLOW_POLICY,
          requireApprovalForManualPost: false,
          allowCreatorToPost: true,
          entryNumberAllocationTiming: 'ON_CREATE',
        },
        creatorId,
      ),
    );

    const draft1 = await journalsService.createDraft(
      {
        entryDate: `${baseYear}-01-15`,
        fiscalYearId: fyOpenId,
        accountingPeriodId: periodOpenId,
        currencyId: baseCurrencyId,
        description: 'ON_CREATE 1',
        lines: [
          { accountId: arAccountId, debitAmount: '110.00', creditAmount: '0' },
          { accountId: apAccountId, debitAmount: '0', creditAmount: '110.00' },
        ],
      },
      creatorId,
    );
    const draft2 = await journalsService.createDraft(
      {
        entryDate: `${baseYear}-01-16`,
        fiscalYearId: fyOpenId,
        accountingPeriodId: periodOpenId,
        currencyId: baseCurrencyId,
        description: 'ON_CREATE 2',
        lines: [
          { accountId: arAccountId, debitAmount: '120.00', creditAmount: '0' },
          { accountId: apAccountId, debitAmount: '0', creditAmount: '120.00' },
        ],
      },
      creatorId,
    );

    expect(draft1.status).toBe(JournalEntryStatus.DRAFT);
    expect(draft1.entryNumber).toMatch(/^JE-\d{6}$/);
    expect(draft2.entryNumber).toMatch(/^JE-\d{6}$/);
    expect(draft1.entryNumber).not.toBe(draft2.entryNumber);

    const posted1 = await journalsService.postJournal(draft1.id, {}, posterId);
    expect(posted1.status).toBe(JournalEntryStatus.POSTED);
    expect(posted1.entryNumber).toBe(draft1.entryNumber);
  });

  it('rejects submission with 422 when matching policy role has no active approvers and leaves zero approval artifacts', async () => {
    const emptyRole = await prisma.role.create({
      data: { name: `JRN_EMPTY_${runSuffix}`, description: 'No active users' },
    });
    const inactiveUser = await prisma.user.create({
      data: {
        name: 'Inactive Approver',
        email: `jrn-inact-${runSuffix}@example.com`,
        passwordHash: 'h',
        isActive: false,
      },
    });
    await prisma.userRole.create({
      data: { userId: inactiveUser.id, roleId: emptyRole.id },
    });

    await createJournalPolicy([{ stepOrder: 1, roleId: emptyRole.id, isRequired: true }]);

    const draft = await journalsService.createDraft(
      {
        entryDate: `${baseYear}-01-15`,
        fiscalYearId: fyOpenId,
        accountingPeriodId: periodOpenId,
        currencyId: baseCurrencyId,
        description: 'Missing active approver',
        lines: [
          { accountId: arAccountId, debitAmount: '100.00', creditAmount: '0' },
          { accountId: apAccountId, debitAmount: '0', creditAmount: '100.00' },
        ],
      },
      creatorId,
    );

    await expect(
      journalsService.submitDraft(draft.id, creatorId),
    ).rejects.toThrow(UnprocessableEntityException);

    const afterSubmitFail = await prisma.journalEntry.findUniqueOrThrow({
      where: { id: draft.id },
    });
    expect(afterSubmitFail.status).toBe(JournalEntryStatus.DRAFT);
    expect(
      await prisma.approvalRequest.count({ where: { journalEntryId: draft.id } }),
    ).toBe(0);
    expect(
      await prisma.auditLog.count({
        where: {
          module: 'APPROVALS',
          action: 'APPROVAL_REQUEST_CREATED',
          description: { contains: draft.id },
        },
      }),
    ).toBe(0);
  });

  it('rejects unbalanced draft creation with 422 and leaves no journal, lines, or AuditLog', async () => {
    const markerDesc = `Unbalanced-PG-${runSuffix}`;
    await expect(
      journalsService.createDraft(
        {
          entryDate: `${baseYear}-01-15`,
          fiscalYearId: fyOpenId,
          accountingPeriodId: periodOpenId,
          currencyId: baseCurrencyId,
          description: markerDesc,
          lines: [
            { accountId: arAccountId, debitAmount: '100.00', creditAmount: '0' },
            { accountId: apAccountId, debitAmount: '0', creditAmount: '99.99' },
          ],
        },
        creatorId,
      ),
    ).rejects.toThrow(UnprocessableEntityException);

    expect(
      await prisma.journalEntry.count({ where: { description: markerDesc } }),
    ).toBe(0);
  });

  it('enforces Branch FOR SHARE locking on createDraft, updateDraft, concurrent deactivation, and preserves historical reversals', async () => {
    const activeBranch = await prisma.branch.create({
      data: {
        code: `BR-ACT-${runSuffix}`,
        name: `Active Branch ${runSuffix}`,
        isActive: true,
      },
    });
    const activeBranch2 = await prisma.branch.create({
      data: {
        code: `BR-AC2-${runSuffix}`,
        name: `Active Branch 2 ${runSuffix}`,
        isActive: true,
      },
    });
    const inactiveBranch = await prisma.branch.create({
      data: {
        code: `BR-INA-${runSuffix}`,
        name: `Inactive Branch ${runSuffix}`,
        isActive: false,
      },
    });

    // 1. Creating draft with active Branch succeeds; inactive Branch fails atomically
    const draft = await journalsService.createDraft(
      {
        entryDate: `${baseYear}-01-15`,
        fiscalYearId: fyOpenId,
        accountingPeriodId: periodOpenId,
        branchId: activeBranch.id,
        currencyId: baseCurrencyId,
        description: `Branch active create ${runSuffix}`,
        lines: [
          { accountId: arAccountId, debitAmount: '50.00', creditAmount: '0' },
          { accountId: apAccountId, debitAmount: '0', creditAmount: '50.00' },
        ],
      },
      creatorId,
    );
    expect(draft.branchId).toBe(activeBranch.id);

    const failDesc = `Branch inactive create ${runSuffix}`;
    await expect(
      journalsService.createDraft(
        {
          entryDate: `${baseYear}-01-15`,
          fiscalYearId: fyOpenId,
          accountingPeriodId: periodOpenId,
          branchId: inactiveBranch.id,
          currencyId: baseCurrencyId,
          description: failDesc,
          lines: [
            { accountId: arAccountId, debitAmount: '50.00', creditAmount: '0' },
            { accountId: apAccountId, debitAmount: '0', creditAmount: '50.00' },
          ],
        },
        creatorId,
      ),
    ).rejects.toThrow(UnprocessableEntityException);
    expect(
      await prisma.journalEntry.count({ where: { description: failDesc } }),
    ).toBe(0);

    // 2. Updating draft to inactive Branch fails; omitting branchId preserves existing; updating to activeBranch2 succeeds
    await expect(
      journalsService.updateDraft(
        draft.id,
        { branchId: inactiveBranch.id },
        creatorId,
      ),
    ).rejects.toThrow(UnprocessableEntityException);

    const preserved = await journalsService.updateDraft(
      draft.id,
      { description: `Branch preserved ${runSuffix}` },
      creatorId,
    );
    expect(preserved.branchId).toBe(activeBranch.id);

    const reassigned = await journalsService.updateDraft(
      draft.id,
      { branchId: activeBranch2.id },
      creatorId,
    );
    expect(reassigned.branchId).toBe(activeBranch2.id);

    // 3. Concurrency: Branch FOR UPDATE deactivation first -> createDraft waits on FOR SHARE & rejects
    const raceCreateBranch = await prisma.branch.create({
      data: {
        code: `BR-RC1-${runSuffix}`,
        name: `Race Create Branch ${runSuffix}`,
        isActive: true,
      },
    });
    let markCreateLocked!: () => void;
    const createLockedPromise = new Promise<void>((r) => {
      markCreateLocked = r;
    });
    let releaseCreateDeact!: () => void;
    const createDeactRelease = new Promise<void>((r) => {
      releaseCreateDeact = r;
    });

    const deactTx1 = prisma.$transaction(async (tx) => {
      await tx.$queryRawUnsafe(
        `SELECT id FROM branches WHERE id = $1::uuid FOR UPDATE`,
        raceCreateBranch.id,
      );
      await tx.branch.update({
        where: { id: raceCreateBranch.id },
        data: { isActive: false },
      });
      markCreateLocked();
      await createDeactRelease;
    });

    await createLockedPromise;
    const raceCreateDesc = `Race create blocked ${runSuffix}`;
    const pendingCreate = journalsService2.createDraft(
      {
        entryDate: `${baseYear}-01-15`,
        fiscalYearId: fyOpenId,
        accountingPeriodId: periodOpenId,
        branchId: raceCreateBranch.id,
        currencyId: baseCurrencyId,
        description: raceCreateDesc,
        lines: [
          { accountId: arAccountId, debitAmount: '25.00', creditAmount: '0' },
          { accountId: apAccountId, debitAmount: '0', creditAmount: '25.00' },
        ],
      },
      creatorId,
    );

    // Confirm deterministically via pg_stat_activity that createDraft is waiting on branches Lock
    let lockWaitObserved = false;
    try {
      for (let i = 0; i < 40; i++) {
        const waits = await prisma2.$queryRawUnsafe<Array<{ cnt: bigint }>>(`
          SELECT COUNT(*)::bigint AS cnt
          FROM pg_stat_activity
          WHERE datname = current_database()
            AND pid <> pg_backend_pid()
            AND wait_event_type = 'Lock'
            AND query ILIKE '%FROM branches%'
        `);
        if (Number(waits[0]?.cnt ?? 0) > 0) {
          lockWaitObserved = true;
          break;
        }
        await new Promise((r) => setTimeout(r, 20));
      }
    } finally {
      releaseCreateDeact();
    }
    expect(lockWaitObserved).toBe(true);

    await deactTx1;
    await expect(pendingCreate).rejects.toThrow(UnprocessableEntityException);
    expect(
      await prisma.journalEntry.count({ where: { description: raceCreateDesc } }),
    ).toBe(0);

    // 4. Concurrency: Branch FOR UPDATE deactivation first -> updateDraft waits on FOR SHARE & rejects
    const raceUpdateBranch = await prisma.branch.create({
      data: {
        code: `BR-RC2-${runSuffix}`,
        name: `Race Update Branch ${runSuffix}`,
        isActive: true,
      },
    });
    let markUpdateLocked!: () => void;
    const updateLockedPromise = new Promise<void>((r) => {
      markUpdateLocked = r;
    });
    let releaseUpdateDeact!: () => void;
    const updateDeactRelease = new Promise<void>((r) => {
      releaseUpdateDeact = r;
    });

    const deactTx2 = prisma.$transaction(async (tx) => {
      await tx.$queryRawUnsafe(
        `SELECT id FROM branches WHERE id = $1::uuid FOR UPDATE`,
        raceUpdateBranch.id,
      );
      await tx.branch.update({
        where: { id: raceUpdateBranch.id },
        data: { isActive: false },
      });
      markUpdateLocked();
      await updateDeactRelease;
    });

    await updateLockedPromise;
    const pendingUpdate = journalsService2.updateDraft(
      draft.id,
      { branchId: raceUpdateBranch.id },
      creatorId,
    );

    let updateWaitObserved = false;
    try {
      for (let i = 0; i < 40; i++) {
        const waits = await prisma2.$queryRawUnsafe<Array<{ cnt: bigint }>>(`
          SELECT COUNT(*)::bigint AS cnt
          FROM pg_stat_activity
          WHERE datname = current_database()
            AND pid <> pg_backend_pid()
            AND wait_event_type = 'Lock'
            AND query ILIKE '%FROM branches%'
        `);
        if (Number(waits[0]?.cnt ?? 0) > 0) {
          updateWaitObserved = true;
          break;
        }
        await new Promise((r) => setTimeout(r, 20));
      }
    } finally {
      releaseUpdateDeact();
    }
    expect(updateWaitObserved).toBe(true);

    await deactTx2;
    await expect(pendingUpdate).rejects.toThrow(UnprocessableEntityException);

    // 5. Historical reversal still succeeds and preserves original branchId after Branch is deactivated
    await prisma.$transaction((tx) =>
      workflowPolicyService.upsertJournalWorkflowPolicy(
        tx,
        {
          ...DEFAULT_JOURNAL_WORKFLOW_POLICY,
          requireApprovalForManualPost: false,
          allowCreatorToPost: true,
        },
        approverId,
      ),
    );
    const posted = await journalsService.postJournal(draft.id, {}, posterId);
    await prisma.branch.update({
      where: { id: activeBranch2.id },
      data: { isActive: false },
    });

    const reversal = await journalsService.createReversalDraft(
      posted.id,
      {
        entryDate: `${baseYear}-01-20`,
        fiscalYearId: fyOpenId,
        accountingPeriodId: periodOpenId,
        reversalReason: 'Historical branch preserved on reversal',
      },
      creatorId,
    );
    expect(reversal.branchId).toBe(activeBranch2.id);
  });

  it('preserves taxTypeId, jobId, customerId, vendorId, chargeCodeId, and description across FX-only updateDraft and serializes with TaxType deactivation', async () => {
    const cust = await prisma.customer.create({
      data: {
        code: `JFXC-${runSuffix}`,
        name: `JFX Cust ${runSuffix}`,
        defaultCurrencyId: baseCurrencyId,
      },
    });
    const vendor = await prisma.vendor.create({
      data: {
        code: `JFXV-${runSuffix}`,
        name: `JFX Vendor ${runSuffix}`,
        defaultCurrencyId: baseCurrencyId,
      },
    });
    const chargeCode = await prisma.chargeCode.create({
      data: {
        code: `JFXCC-${runSuffix}`,
        name: `JFX Charge ${runSuffix}`,
        category: ChargeCategory.FREIGHT,
      },
    });
    const taxType = await prisma.taxType.create({
      data: {
        code: `JFXT-${runSuffix}`,
        name: `JFX Tax ${runSuffix}`,
        percentage: '5.000',
      },
    });
    const enq = await prisma.salesEnquiry.create({
      data: { enquiryNo: `JFXE-${runSuffix}`, customerId: cust.id, mode: 'SEA' },
    });
    const qt = await prisma.quotation.create({
      data: { quotationNo: `JFXQ-${runSuffix}`, enquiryId: enq.id, customerId: cust.id },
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
        bookingNo: `JFXB-${runSuffix}`,
        quotationVersionId: qv.id,
        customerId: cust.id,
        mode: 'SEA',
      },
    });
    const job = await prisma.job.create({
      data: {
        jobNo: `JFXJ-${runSuffix}`,
        bookingId: bkg.id,
        customerId: cust.id,
        currencyId: baseCurrencyId,
        exchangeRateSnapshot: 1,
        budgetRevenueTotal: 100,
        budgetCostTotal: 50,
        mode: 'SEA',
        operationalStatus: JobOperationalStatus.CREATED,
        closureStatus: JobClosureStatus.OPEN,
      },
    });

    let draftId: string | null = null;
    try {
      const draft = await journalsService.createDraft(
        {
          entryDate: `${baseYear}-01-15`,
          fiscalYearId: fyOpenId,
          accountingPeriodId: periodOpenId,
          currencyId: fxCurrencyId,
          exchangeRate: '2.00',
          description: 'FX preservation draft',
          lines: [
            {
              accountId: arAccountId,
              description: 'Taxable freight line',
              debitAmount: '100.00',
              creditAmount: '0',
              jobId: job.id,
              customerId: cust.id,
              vendorId: vendor.id,
              taxTypeId: taxType.id,
              chargeCodeId: chargeCode.id,
            },
            {
              accountId: apAccountId,
              description: 'Offset AP line',
              debitAmount: '0',
              creditAmount: '100.00',
            },
          ],
        },
        creatorId,
      );
      draftId = draft.id;

      // 1. FX-only update without dto.lines -> preserves all references & descriptions and recalculates base amounts
      const updated = await journalsService.updateDraft(
        draft.id,
        { exchangeRate: '3.25' },
        creatorId,
      );
      const persistedLines = await prisma.journalEntryLine.findMany({
        where: { journalEntryId: draft.id },
        orderBy: { lineNumber: 'asc' },
      });
      expect(persistedLines).toHaveLength(2);
      expect(persistedLines[0]).toMatchObject({
        lineNumber: 1,
        accountId: arAccountId,
        description: 'Taxable freight line',
        jobId: job.id,
        customerId: cust.id,
        vendorId: vendor.id,
        taxTypeId: taxType.id,
        chargeCodeId: chargeCode.id,
        isRoundingAdjustment: false,
      });
      expect(new Prisma.Decimal(persistedLines[0].debitBase).toFixed(2)).toBe('325.00');
      expect(new Prisma.Decimal(persistedLines[1].creditBase).toFixed(2)).toBe('325.00');
      expect(new Prisma.Decimal(updated.totalDebitBase).toFixed(2)).toBe('325.00');
      expect(new Prisma.Decimal(updated.totalCreditBase).toFixed(2)).toBe('325.00');

      // 2. Deterministic 2-connection pg_stat_activity proof: TaxType FOR UPDATE blocks FX-only updateDraft
      let releaseDeact!: () => void;
      const deactReady = new Promise<void>((resolve) => {
        const hold = new Promise<void>((r) => {
          releaseDeact = r;
        });
        prisma2
          .$transaction(async (tx) => {
            await tx.$queryRaw`
              SELECT id FROM tax_types WHERE id = ${taxType.id}::uuid FOR UPDATE
            `;
            resolve();
            await hold;
            await tx.taxType.update({
              where: { id: taxType.id },
              data: { isActive: false },
            });
          })
          .catch(() => {});
      });
      await deactReady;

      const fxUpdatePromise = journalsService.updateDraft(
        draft.id,
        { exchangeRate: '3.50' },
        creatorId,
      );

      let sawTaxWait = false;
      for (let i = 0; i < 40; i += 1) {
        const waits = await prisma.$queryRaw<Array<{ cnt: bigint }>>`
          SELECT COUNT(*)::bigint AS cnt
          FROM pg_stat_activity
          WHERE datname = current_database()
            AND pid <> pg_backend_pid()
            AND wait_event_type = 'Lock'
            AND query ILIKE '%FROM tax_types%'
        `;
        if (Number(waits[0]?.cnt ?? 0) > 0) {
          sawTaxWait = true;
          break;
        }
        await new Promise((r) => setTimeout(r, 20));
      }
      expect(sawTaxWait).toBe(true);
      releaseDeact();
      await expect(fxUpdatePromise).rejects.toThrow(UnprocessableEntityException);

      // Re-activate TaxType and test concurrent tax_type_id change detection (ConflictException)
      await prisma.taxType.update({ where: { id: taxType.id }, data: { isActive: true } });

      let releaseJeLock!: () => void;
      const jeLocked = new Promise<void>((resolve) => {
        const hold = new Promise<void>((r) => {
          releaseJeLock = r;
        });
        prisma2
          .$transaction(async (tx) => {
            await tx.$queryRaw`
              SELECT id FROM journal_entries WHERE id = ${draft.id}::uuid FOR UPDATE
            `;
            resolve();
            await hold;
            await tx.$executeRaw`
              UPDATE journal_entry_lines
              SET tax_type_id = NULL
              WHERE journal_entry_id = ${draft.id}::uuid AND line_number = 1
            `;
          })
          .catch(() => {});
      });
      await jeLocked;

      const concurrentUpdatePromise = journalsService.updateDraft(
        draft.id,
        { exchangeRate: '3.75' },
        creatorId,
      );
      let sawJeWait = false;
      for (let i = 0; i < 40; i += 1) {
        const waits = await prisma.$queryRaw<Array<{ cnt: bigint }>>`
          SELECT COUNT(*)::bigint AS cnt
          FROM pg_stat_activity
          WHERE datname = current_database()
            AND pid <> pg_backend_pid()
            AND wait_event_type = 'Lock'
            AND query ILIKE '%FROM journal_entries%'
        `;
        if (Number(waits[0]?.cnt ?? 0) > 0) {
          sawJeWait = true;
          break;
        }
        await new Promise((r) => setTimeout(r, 20));
      }
      expect(sawJeWait).toBe(true);
      releaseJeLock();
      await expect(concurrentUpdatePromise).rejects.toThrow(ConflictException);
    } finally {
      if (draftId) {
        await prisma.journalEntryLine.deleteMany({ where: { journalEntryId: draftId } });
        await prisma.journalEntry.deleteMany({ where: { id: draftId } });
      }
      await prisma.job.deleteMany({ where: { id: job.id } });
      await prisma.booking.deleteMany({ where: { id: bkg.id } });
      await prisma.quotationVersion.deleteMany({ where: { id: qv.id } });
      await prisma.quotation.deleteMany({ where: { id: qt.id } });
      await prisma.salesEnquiry.deleteMany({ where: { id: enq.id } });
      await prisma.taxType.deleteMany({ where: { id: taxType.id } });
      await prisma.chargeCode.deleteMany({ where: { id: chargeCode.id } });
      await prisma.vendor.deleteMany({ where: { id: vendor.id } });
      await prisma.customer.deleteMany({ where: { id: cust.id } });
    }
  });
});
