import {
  ConflictException,
  ForbiddenException,
  NotFoundException,
  UnprocessableEntityException,
} from '@nestjs/common';
import {
  AccountType,
  ApprovalEntityType,
  ApprovalRequestStatus,
  ApprovalStepStatus,
  JournalEntryStatus,
  JournalSourceType,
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

describe.skipIf(!testDbUrl)(
  'JournalsModule Reversal Draft & Approval PostgreSQL Integration (Phase 3A.5-D2)',
  () => {
    let prisma: PrismaClient;
    let prisma2: PrismaClient;
    let journalsService: JournalsService;
    let journalsService2: JournalsService;
    let approvalsService: ApprovalsService;
    let approvalsService2: ApprovalsService;
    let workflowPolicyService: ApprovalWorkflowPolicyService;

    let creatorId: string;
    let reverserId: string;
    let approverId: string;
    let roleId: string;

    let baseCurrencyId: string;
    let fxCurrencyId: string;
    let arAccountId: string;
    let apAccountId: string;
    let fxGainLossAccountId: string;

    let fyOpenId: string;
    let fyClosedId: string;
    let periodOpenId: string;
    let periodOtherFyId: string;
    let periodClosedId: string;
    let baseYear = 3300;

    let branchId: string;
    let customerId: string;
    let createdAccountingConfigId: string | null = null;
    const createdPolicyIds: string[] = [];
    const createdPeriodIds: string[] = [];
    let preExistingActivePolicyIds: string[] = [];
    let preExistingWorkflowSetting: {
      valueJson: Prisma.JsonValue;
      description: string | null;
    } | null = null;
    const runSuffix = randomUUID().slice(0, 6).toUpperCase();

    async function allocateUnusedCurrencyCode(prefix: string): Promise<string> {
      const rem = 10 - prefix.length;
      for (let attempt = 0; attempt < 15; attempt++) {
        const candidate = `${prefix}${randomUUID().replace(/-/g, '').slice(0, rem).toUpperCase()}`;
        const existing = await prisma.currency.findUnique({
          where: { code: candidate },
          select: { id: true },
        });
        if (!existing) {
          return candidate;
        }
      }
      throw new Error(
        `Failed to allocate unused currency code with prefix "${prefix}" after 15 attempts`,
      );
    }

    async function restoreWorkflowPolicy() {
      if (preExistingWorkflowSetting) {
        await prisma.systemSetting.upsert({
          where: { key: JOURNAL_WORKFLOW_POLICY_KEY },
          update: {
            valueJson: preExistingWorkflowSetting.valueJson as Prisma.InputJsonValue,
            description: preExistingWorkflowSetting.description,
          },
          create: {
            key: JOURNAL_WORKFLOW_POLICY_KEY,
            valueJson: preExistingWorkflowSetting.valueJson as Prisma.InputJsonValue,
            description: preExistingWorkflowSetting.description,
          },
        });
      } else {
        await prisma.systemSetting.deleteMany({
          where: { key: JOURNAL_WORKFLOW_POLICY_KEY },
        });
      }
    }

    async function setWorkflowPolicy(
      overrides: Partial<typeof DEFAULT_JOURNAL_WORKFLOW_POLICY>,
    ) {
      const value = { ...DEFAULT_JOURNAL_WORKFLOW_POLICY, ...overrides };
      await prisma.systemSetting.upsert({
        where: { key: JOURNAL_WORKFLOW_POLICY_KEY },
        update: { valueJson: value },
        create: {
          key: JOURNAL_WORKFLOW_POLICY_KEY,
          valueJson: value,
          description: 'Test journal workflow policy',
        },
      });
    }

    async function createJournalPolicy(
      steps: Array<{ stepOrder: number; roleId: string; isRequired: boolean }>,
    ) {
      const p = await prisma.approvalPolicy.create({
        data: {
          code: `JRN-REV-${runSuffix}-${randomUUID().slice(0, 4)}`,
          name: `Journal Reversal Policy ${runSuffix}`,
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

    async function deactivateCreatedPolicies() {
      if (createdPolicyIds.length > 0) {
        await prisma.approvalPolicy.updateMany({
          where: { id: { in: createdPolicyIds } },
          data: { isActive: false },
        });
      }
    }

    async function createPostedManualJournal(opts?: {
      currencyId?: string;
      exchangeRate?: string;
      exchangeRateId?: string | null;
      isManualRateOverride?: boolean;
      branchId?: string;
      lines?: Array<{
        accountId: string;
        description?: string;
        debitAmount: string;
        creditAmount: string;
        customerId?: string;
      }>;
    }) {
      await setWorkflowPolicy({
        requireApprovalForManualPost: false,
        allowCreatorToPost: true,
        allowManualFxOverride: true,
        entryNumberAllocationTiming: 'ON_POST',
      });

      const draft = await journalsService.createDraft(
        {
          entryDate: `${baseYear}-01-15`,
          fiscalYearId: fyOpenId,
          accountingPeriodId: periodOpenId,
          branchId: opts?.branchId,
          currencyId: opts?.currencyId ?? baseCurrencyId,
          exchangeRate: opts?.exchangeRate,
          exchangeRateId: opts?.exchangeRateId ?? undefined,
          isManualRateOverride: opts?.isManualRateOverride,
          description: `Original manual journal ${runSuffix}`,
          lines: opts?.lines ?? [
            {
              accountId: arAccountId,
              description: 'AR line',
              debitAmount: '100.00',
              creditAmount: '0',
            },
            {
              accountId: apAccountId,
              description: 'AP line',
              debitAmount: '0',
              creditAmount: '100.00',
            },
          ],
        },
        creatorId,
      );

      return journalsService.postJournal(draft.id, {}, creatorId);
    }

    beforeAll(async () => {
      prisma = new PrismaClient({ datasources: { db: { url: testDbUrl } } });
      prisma2 = new PrismaClient({ datasources: { db: { url: testDbUrl } } });
      await Promise.all([prisma.$connect(), prisma2.$connect()]);

      const [dbRow] = await prisma.$queryRawUnsafe<Array<{ db: string }>>(
        'SELECT current_database() AS db',
      );
      if (dbRow?.db !== 'freight_forwarding_erp_test') {
        throw new Error(
          `Refusing to run PG tests against database "${dbRow?.db}"`,
        );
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
      approvalsService2 = new ApprovalsService(
        prisma2 as unknown as PrismaService,
        registry2,
        new ApprovalPolicyService(),
      );
      journalsService2 = new JournalsService(
        prisma2 as unknown as PrismaService,
        workflowPolicyService,
        approvalsService2,
      );

      const [uCreator, uReverser, uApprover] = await Promise.all([
        prisma.user.create({
          data: {
            name: 'REV Creator',
            email: `rev-cr-${runSuffix}@example.com`,
            passwordHash: 'h',
          },
        }),
        prisma.user.create({
          data: {
            name: 'REV Reverser',
            email: `rev-rv-${runSuffix}@example.com`,
            passwordHash: 'h',
          },
        }),
        prisma.user.create({
          data: {
            name: 'REV Approver',
            email: `rev-ap-${runSuffix}@example.com`,
            passwordHash: 'h',
          },
        }),
      ]);
      creatorId = uCreator.id;
      reverserId = uReverser.id;
      approverId = uApprover.id;

      const role = await prisma.role.create({
        data: {
          name: `REV_APPROVER_${runSuffix}`,
          description: 'Reversal Approver',
        },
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
              accountCode: `REV-FX-${runSuffix}`,
              name: 'REV FX Gain/Loss',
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
        const existingBase = await prisma.currency.findFirst({
          where: { isBase: true },
        });
        if (existingBase) {
          baseCurrencyId = existingBase.id;
        } else {
          const bc = await prisma.currency.create({
            data: {
              code: `RB${runSuffix.slice(0, 5)}`,
              name: `REV Base ${runSuffix}`,
              decimalPlaces: 2,
              isBase: true,
              isActive: true,
            },
          });
          baseCurrencyId = bc.id;
        }
        const fxAcc = await prisma.chartOfAccount.create({
          data: {
            accountCode: `REV-FX-${runSuffix}`,
            name: 'REV FX Gain/Loss',
            accountType: AccountType.REVENUE,
            isPosting: true,
            isActive: true,
          },
        });
        fxGainLossAccountId = fxAcc.id;
        const cfg = await prisma.accountingConfig.create({
          data: {
            baseCurrencyId,
            fxGainLossAccountId,
            isActive: true,
          },
        });
        createdAccountingConfigId = cfg.id;
      }

      const fxCurCode = await allocateUnusedCurrencyCode('RF');
      const fxCur = await prisma.currency.create({
        data: {
          code: fxCurCode,
          name: `REV FX ${runSuffix}`,
          decimalPlaces: 2,
          isBase: false,
          isActive: true,
        },
      });
      fxCurrencyId = fxCur.id;

      const [ar, ap] = await Promise.all([
        prisma.chartOfAccount.create({
          data: {
            accountCode: `REV-AR-${runSuffix}`,
            name: 'REV AR',
            accountType: AccountType.ASSET,
            isPosting: true,
            isActive: true,
          },
        }),
        prisma.chartOfAccount.create({
          data: {
            accountCode: `REV-AP-${runSuffix}`,
            name: 'REV AP',
            accountType: AccountType.LIABILITY,
            isPosting: true,
            isActive: true,
          },
        }),
      ]);
      arAccountId = ar.id;
      apAccountId = ap.id;

      const existingSetting = await prisma.systemSetting.findUnique({
        where: { key: JOURNAL_WORKFLOW_POLICY_KEY },
        select: { valueJson: true, description: true },
      });
      preExistingWorkflowSetting = existingSetting;

      const existingActive = await prisma.approvalPolicy.findMany({
        where: { entityType: ApprovalEntityType.JOURNAL_ENTRY, isActive: true },
        select: { id: true },
      });
      preExistingActivePolicyIds = existingActive.map((p) => p.id);
      if (preExistingActivePolicyIds.length > 0) {
        await prisma.approvalPolicy.updateMany({
          where: { id: { in: preExistingActivePolicyIds } },
          data: { isActive: false },
        });
      }

      const [maxFyRow] = await prisma.$queryRawUnsafe<
        Array<{ next_year: number }>
      >(
        `SELECT GREATEST(COALESCE(MAX(EXTRACT(YEAR FROM end_date))::int, 3300), 3300) + 1 AS next_year FROM fiscal_years`,
      );
      baseYear = Number(maxFyRow?.next_year ?? 3301);
      if (!Number.isInteger(baseYear) || baseYear < 1 || baseYear + 1 > 9999) {
        throw new Error(
          `No valid non-overlapping future fiscal year range remaining (computed baseYear=${baseYear})`,
        );
      }

      const fyOpen = await prisma.fiscalYear.create({
        data: {
          code: `FY-${baseYear}-${runSuffix}`,
          name: `FY ${baseYear}`,
          startDate: new Date(`${baseYear}-01-01T00:00:00.000Z`),
          endDate: new Date(`${baseYear}-12-31T00:00:00.000Z`),
          status: 'OPEN',
        },
      });
      fyOpenId = fyOpen.id;

      const fyClosed = await prisma.fiscalYear.create({
        data: {
          code: `FY-${baseYear + 1}-${runSuffix}`,
          name: `FY ${baseYear + 1}`,
          startDate: new Date(`${baseYear + 1}-01-01T00:00:00.000Z`),
          endDate: new Date(`${baseYear + 1}-12-31T00:00:00.000Z`),
          status: 'CLOSED',
        },
      });
      fyClosedId = fyClosed.id;

      const [pOpen, pClosed, pOtherFy] = await Promise.all([
        prisma.accountingPeriod.create({
          data: {
            fiscalYearId: fyOpenId,
            periodCode: `${baseYear}-01-${runSuffix}`,
            name: 'Jan',
            startDate: new Date(`${baseYear}-01-01T00:00:00.000Z`),
            endDate: new Date(`${baseYear}-01-31T00:00:00.000Z`),
            status: 'OPEN',
          },
        }),
        prisma.accountingPeriod.create({
          data: {
            fiscalYearId: fyOpenId,
            periodCode: `${baseYear}-02-${runSuffix}`,
            name: 'Feb',
            startDate: new Date(`${baseYear}-02-01T00:00:00.000Z`),
            endDate: new Date(`${baseYear}-02-28T00:00:00.000Z`),
            status: 'CLOSED',
          },
        }),
        prisma.accountingPeriod.create({
          data: {
            fiscalYearId: fyClosedId,
            periodCode: `${baseYear + 1}-01-${runSuffix}`,
            name: 'Closed FY Jan',
            startDate: new Date(`${baseYear + 1}-01-01T00:00:00.000Z`),
            endDate: new Date(`${baseYear + 1}-01-31T00:00:00.000Z`),
            status: 'OPEN',
          },
        }),
      ]);
      periodOpenId = pOpen.id;
      periodClosedId = pClosed.id;
      periodOtherFyId = pOtherFy.id;

      const branch = await prisma.branch.create({
        data: {
          code: `BR-${runSuffix}`,
          name: `Branch ${runSuffix}`,
          isActive: true,
        },
      });
      branchId = branch.id;

      const customer = await prisma.customer.create({
        data: {
          code: `CUS-${runSuffix}`,
          name: `Customer ${runSuffix}`,
          isActive: true,
        },
      });
      customerId = customer.id;
    });

    afterEach(async () => {
      await deactivateCreatedPolicies();
      await restoreWorkflowPolicy();
    });

    afterAll(async () => {
      try {
        await deactivateCreatedPolicies();
        if (preExistingActivePolicyIds.length > 0) {
          await prisma.approvalPolicy.updateMany({
            where: { id: { in: preExistingActivePolicyIds } },
            data: { isActive: true },
          });
        }
        await restoreWorkflowPolicy();

        // Clean up safely deletable suite-created records in dependency order
        await prisma.userRole
          .deleteMany({
            where: {
              roleId,
              userId: { in: [creatorId, reverserId, approverId] },
            },
          })
          .catch(() => {});

        if (createdPolicyIds.length > 0) {
          await prisma.approvalPolicyStep
            .deleteMany({
              where: {
                policyId: { in: createdPolicyIds },
                policy: { approvalRequests: { none: {} } },
              },
            })
            .catch(() => {});
          await prisma.approvalPolicy
            .deleteMany({
              where: {
                id: { in: createdPolicyIds },
                approvalRequests: { none: {} },
              },
            })
            .catch(() => {});
        }

        if (createdPeriodIds.length > 0) {
          await prisma.accountingPeriod
            .deleteMany({
              where: {
                id: { in: createdPeriodIds },
                journalEntries: { none: {} },
              },
            })
            .catch(() => {});
        }

        if (createdAccountingConfigId) {
          await prisma.accountingConfig
            .deleteMany({ where: { id: createdAccountingConfigId } })
            .catch(() => {});
        }
      } finally {
        await Promise.all([prisma.$disconnect(), prisma2.$disconnect()]);
      }
    });

    it('1. creates REVERSAL DRAFT from POSTED MANUAL journal with mirrored lines and null posting fields', async () => {
      const original = await createPostedManualJournal();
      await setWorkflowPolicy({ entryNumberAllocationTiming: 'ON_CREATE' });

      const reversal = await journalsService.createReversalDraft(
        original.id,
        {
          reversalReason: 'Duplicate invoice entry',
          entryDate: `${baseYear}-01-20`,
          fiscalYearId: fyOpenId,
          accountingPeriodId: periodOpenId,
        },
        reverserId,
      );

      expect(reversal.sourceType).toBe(JournalSourceType.REVERSAL);
      expect(reversal.status).toBe(JournalEntryStatus.DRAFT);
      expect(reversal.reversedEntryId).toBe(original.id);
      expect(reversal.reversalReason).toBe('Duplicate invoice entry');
      expect(reversal.postedAt).toBeNull();
      expect(reversal.postedById).toBeNull();
      expect(reversal.postingDate).toBeNull();
      expect(reversal.lines).toHaveLength(2);
      expect(reversal.lines[0].reversedLineId).toBe(original.lines[0].id);
      expect(reversal.lines[0].creditAmount.toString()).toBe('100');
      expect(reversal.lines[0].debitAmount.toString()).toBe('0');
      expect(reversal.lines[1].reversedLineId).toBe(original.lines[1].id);
      expect(reversal.lines[1].debitAmount.toString()).toBe('100');
      expect(reversal.lines[1].creditAmount.toString()).toBe('0');
    });

    it('2. leaves original journal untouched as POSTED', async () => {
      const original = await createPostedManualJournal();
      await journalsService.createReversalDraft(
        original.id,
        {
          reversalReason: 'Original stays posted',
          entryDate: `${baseYear}-01-21`,
          fiscalYearId: fyOpenId,
          accountingPeriodId: periodOpenId,
        },
        reverserId,
      );

      const reloaded = await journalsService.getJournalById(original.id);
      expect(reloaded.status).toBe(JournalEntryStatus.POSTED);
      expect(reloaded.postedAt).not.toBeNull();
    });

    it('3. allocates entryNumber immediately when entryNumberAllocationTiming = ON_CREATE', async () => {
      const original = await createPostedManualJournal();
      await setWorkflowPolicy({ entryNumberAllocationTiming: 'ON_CREATE' });

      const reversal = await journalsService.createReversalDraft(
        original.id,
        {
          reversalReason: 'ON_CREATE numbering',
          entryDate: `${baseYear}-01-22`,
          fiscalYearId: fyOpenId,
          accountingPeriodId: periodOpenId,
        },
        reverserId,
      );

      expect(reversal.entryNumber).toMatch(/^JE-\d{6}$/);
    });

    it('4. leaves entryNumber null when entryNumberAllocationTiming = ON_POST', async () => {
      const original = await createPostedManualJournal();
      await setWorkflowPolicy({ entryNumberAllocationTiming: 'ON_POST' });

      const reversal = await journalsService.createReversalDraft(
        original.id,
        {
          reversalReason: 'ON_POST numbering',
          entryDate: `${baseYear}-01-22`,
          fiscalYearId: fyOpenId,
          accountingPeriodId: periodOpenId,
        },
        reverserId,
      );

      expect(reversal.entryNumber).toBeNull();
    });

    it('5. mirrors multi-line order, branchId, accountId, description, and customerId dimensions', async () => {
      const original = await createPostedManualJournal({
        branchId,
        lines: [
          {
            accountId: arAccountId,
            description: 'Cust debit',
            debitAmount: '75.00',
            creditAmount: '0',
            customerId,
          },
          {
            accountId: arAccountId,
            description: 'Second debit',
            debitAmount: '25.00',
            creditAmount: '0',
          },
          {
            accountId: apAccountId,
            description: 'Offset credit',
            debitAmount: '0',
            creditAmount: '100.00',
          },
        ],
      });

      const reversal = await journalsService.createReversalDraft(
        original.id,
        {
          reversalReason: 'Dimension preservation',
          entryDate: `${baseYear}-01-22`,
          fiscalYearId: fyOpenId,
          accountingPeriodId: periodOpenId,
        },
        reverserId,
      );

      expect(reversal.branchId).toBe(branchId);
      expect(reversal.lines.map((l) => l.lineNumber)).toEqual([1, 2, 3]);
      expect(reversal.lines[0].customerId).toBe(customerId);
      expect(reversal.lines[0].description).toBe('Cust debit');
      expect(reversal.lines[0].creditAmount.toString()).toBe('75');
      expect(reversal.lines[1].creditAmount.toString()).toBe('25');
      expect(reversal.lines[2].debitAmount.toString()).toBe('100');
    });

    it('6. mirrors FX journal preserving currency, exchangeRate, manual override, and swapped base amounts', async () => {
      const original = await createPostedManualJournal({
        currencyId: fxCurrencyId,
        exchangeRate: '83.25',
        isManualRateOverride: true,
        lines: [
          {
            accountId: arAccountId,
            debitAmount: '100.00',
            creditAmount: '0',
          },
          {
            accountId: apAccountId,
            debitAmount: '0',
            creditAmount: '100.00',
          },
        ],
      });

      const reversal = await journalsService.createReversalDraft(
        original.id,
        {
          reversalReason: 'FX reversal',
          entryDate: `${baseYear}-01-23`,
          fiscalYearId: fyOpenId,
          accountingPeriodId: periodOpenId,
        },
        reverserId,
      );

      expect(reversal.currencyId).toBe(fxCurrencyId);
      expect(reversal.baseCurrencyId).toBe(baseCurrencyId);
      expect(new Prisma.Decimal(reversal.exchangeRate).toFixed(2)).toBe('83.25');
      expect(reversal.isManualRateOverride).toBe(true);
      expect(reversal.lines[0].creditBase.toString()).toBe('8325');
      expect(reversal.lines[0].debitBase.toString()).toBe('0');
      expect(reversal.lines[1].debitBase.toString()).toBe('8325');
      expect(reversal.lines[1].creditBase.toString()).toBe('0');
    });

    it('7. mirrors FX rounding-adjustment line with zero tx amounts and swapped base amounts', async () => {
      const original = await createPostedManualJournal({
        currencyId: fxCurrencyId,
        exchangeRate: '1.335',
        isManualRateOverride: true,
        lines: [
          { accountId: arAccountId, debitAmount: '10.01', creditAmount: '0' },
          { accountId: arAccountId, debitAmount: '10.01', creditAmount: '0' },
          { accountId: apAccountId, debitAmount: '0', creditAmount: '20.02' },
        ],
      });

      const origAdj = original.lines.find((l) => l.isRoundingAdjustment);
      expect(origAdj).toBeDefined();

      const reversal = await journalsService.createReversalDraft(
        original.id,
        {
          reversalReason: 'FX rounding reversal',
          entryDate: `${baseYear}-01-23`,
          fiscalYearId: fyOpenId,
          accountingPeriodId: periodOpenId,
        },
        reverserId,
      );

      const revAdj = reversal.lines.find((l) => l.isRoundingAdjustment);
      expect(revAdj).toBeDefined();
      expect(revAdj!.reversedLineId).toBe(origAdj!.id);
      expect(revAdj!.debitAmount.toString()).toBe('0');
      expect(revAdj!.creditAmount.toString()).toBe('0');
      expect(revAdj!.debitBase.toString()).toBe(origAdj!.creditBase.toString());
      expect(revAdj!.creditBase.toString()).toBe(origAdj!.debitBase.toString());
    });

    it('8. swaps totalDebitBase and totalCreditBase on reversal header', async () => {
      const original = await createPostedManualJournal();
      const reversal = await journalsService.createReversalDraft(
        original.id,
        {
          reversalReason: 'Totals swap',
          entryDate: `${baseYear}-01-23`,
          fiscalYearId: fyOpenId,
          accountingPeriodId: periodOpenId,
        },
        reverserId,
      );

      expect(reversal.totalDebitBase.toString()).toBe(
        original.totalCreditBase.toString(),
      );
      expect(reversal.totalCreditBase.toString()).toBe(
        original.totalDebitBase.toString(),
      );
    });

    it('9. rejects empty/whitespace reversalReason', async () => {
      const original = await createPostedManualJournal();
      await expect(
        journalsService.createReversalDraft(
          original.id,
          {
            reversalReason: '   ',
            entryDate: `${baseYear}-01-23`,
            fiscalYearId: fyOpenId,
            accountingPeriodId: periodOpenId,
          },
          reverserId,
        ),
      ).rejects.toThrow(UnprocessableEntityException);
    });

    it('10. rejects non-existent original journal with NotFoundException', async () => {
      await expect(
        journalsService.createReversalDraft(
          randomUUID(),
          {
            reversalReason: 'Missing',
            entryDate: `${baseYear}-01-23`,
            fiscalYearId: fyOpenId,
            accountingPeriodId: periodOpenId,
          },
          reverserId,
        ),
      ).rejects.toThrow(NotFoundException);
    });

    it('11. rejects reversing a DRAFT journal', async () => {
      await setWorkflowPolicy({ requireApprovalForManualPost: false });
      const draft = await journalsService.createDraft(
        {
          entryDate: `${baseYear}-01-15`,
          fiscalYearId: fyOpenId,
          accountingPeriodId: periodOpenId,
          currencyId: baseCurrencyId,
          description: 'Draft cannot reverse',
          lines: [
            { accountId: arAccountId, debitAmount: '50.00', creditAmount: '0' },
            { accountId: apAccountId, debitAmount: '0', creditAmount: '50.00' },
          ],
        },
        creatorId,
      );

      await expect(
        journalsService.createReversalDraft(
          draft.id,
          {
            reversalReason: 'Draft reject',
            entryDate: `${baseYear}-01-20`,
            fiscalYearId: fyOpenId,
            accountingPeriodId: periodOpenId,
          },
          reverserId,
        ),
      ).rejects.toThrow(ConflictException);
    });

    it('12. rejects reversing a PENDING_APPROVAL journal', async () => {
      const policy = await createJournalPolicy([
        { stepOrder: 1, roleId, isRequired: true },
      ]);
      expect(policy.id).toBeDefined();
      await setWorkflowPolicy({ requireApprovalForManualPost: true });

      const draft = await journalsService.createDraft(
        {
          entryDate: `${baseYear}-01-15`,
          fiscalYearId: fyOpenId,
          accountingPeriodId: periodOpenId,
          currencyId: baseCurrencyId,
          description: 'Pending cannot reverse',
          lines: [
            { accountId: arAccountId, debitAmount: '50.00', creditAmount: '0' },
            { accountId: apAccountId, debitAmount: '0', creditAmount: '50.00' },
          ],
        },
        creatorId,
      );
      await journalsService.submitDraft(draft.id, creatorId);

      await expect(
        journalsService.createReversalDraft(
          draft.id,
          {
            reversalReason: 'Pending reject',
            entryDate: `${baseYear}-01-20`,
            fiscalYearId: fyOpenId,
            accountingPeriodId: periodOpenId,
          },
          reverserId,
        ),
      ).rejects.toThrow(ConflictException);
    });

    it('13. rejects reversing an APPROVED (unposted) journal', async () => {
      await createJournalPolicy([{ stepOrder: 1, roleId, isRequired: true }]);
      await setWorkflowPolicy({
        requireApprovalForManualPost: true,
        allowCreatorToApprove: false,
      });

      const draft = await journalsService.createDraft(
        {
          entryDate: `${baseYear}-01-15`,
          fiscalYearId: fyOpenId,
          accountingPeriodId: periodOpenId,
          currencyId: baseCurrencyId,
          description: 'Approved cannot reverse',
          lines: [
            { accountId: arAccountId, debitAmount: '50.00', creditAmount: '0' },
            { accountId: apAccountId, debitAmount: '0', creditAmount: '50.00' },
          ],
        },
        creatorId,
      );
      const pending = await journalsService.submitDraft(draft.id, creatorId);
      const reqId = pending.approvalRequests[0].id;
      await approvalsService.approveRequest(reqId, {}, approverId);

      await expect(
        journalsService.createReversalDraft(
          draft.id,
          {
            reversalReason: 'Approved reject',
            entryDate: `${baseYear}-01-20`,
            fiscalYearId: fyOpenId,
            accountingPeriodId: periodOpenId,
          },
          reverserId,
        ),
      ).rejects.toThrow(ConflictException);
    });

    it('14. rejects reversing a VOIDED journal', async () => {
      await setWorkflowPolicy({ requireVoidReason: true });
      const draft = await journalsService.createDraft(
        {
          entryDate: `${baseYear}-01-15`,
          fiscalYearId: fyOpenId,
          accountingPeriodId: periodOpenId,
          currencyId: baseCurrencyId,
          description: 'Voided cannot reverse',
          lines: [
            { accountId: arAccountId, debitAmount: '50.00', creditAmount: '0' },
            { accountId: apAccountId, debitAmount: '0', creditAmount: '50.00' },
          ],
        },
        creatorId,
      );
      await journalsService.voidJournal(
        draft.id,
        { voidReason: 'Not needed' },
        creatorId,
      );

      await expect(
        journalsService.createReversalDraft(
          draft.id,
          {
            reversalReason: 'Voided reject',
            entryDate: `${baseYear}-01-20`,
            fiscalYearId: fyOpenId,
            accountingPeriodId: periodOpenId,
          },
          reverserId,
        ),
      ).rejects.toThrow(ConflictException);
    });

    it('15. rejects reversing a REVERSED journal', async () => {
      const original = await createPostedManualJournal();
      await setWorkflowPolicy({ entryNumberAllocationTiming: 'ON_CREATE' });
      const rev = await journalsService.createReversalDraft(
        original.id,
        {
          reversalReason: 'Fixture reversal',
          entryDate: `${baseYear}-01-20`,
          fiscalYearId: fyOpenId,
          accountingPeriodId: periodOpenId,
        },
        reverserId,
      );
      await prisma.$transaction(async (tx) => {
        await tx.$executeRaw`
          UPDATE journal_entries
          SET status = 'POSTED'::"JournalEntryStatus",
              posting_date = ${new Date(`${baseYear}-01-20T00:00:00.000Z`)},
              posted_at = NOW(),
              posted_by_id = ${approverId}::uuid
          WHERE id = ${rev.id}::uuid
        `;
        await tx.$executeRaw`
          UPDATE journal_entries
          SET status = 'REVERSED'::"JournalEntryStatus"
          WHERE id = ${original.id}::uuid
        `;
      });

      await expect(
        journalsService.createReversalDraft(
          original.id,
          {
            reversalReason: 'Reversed reject',
            entryDate: `${baseYear}-01-20`,
            fiscalYearId: fyOpenId,
            accountingPeriodId: periodOpenId,
          },
          reverserId,
        ),
      ).rejects.toThrow(ConflictException);
    });

    it('16. rejects reversing a journal whose sourceType is REVERSAL', async () => {
      const original = await createPostedManualJournal();
      const reversal = await journalsService.createReversalDraft(
        original.id,
        {
          reversalReason: 'First reversal',
          entryDate: `${baseYear}-01-20`,
          fiscalYearId: fyOpenId,
          accountingPeriodId: periodOpenId,
        },
        reverserId,
      );

      await expect(
        journalsService.createReversalDraft(
          reversal.id,
          {
            reversalReason: 'Reversing a reversal',
            entryDate: `${baseYear}-01-21`,
            fiscalYearId: fyOpenId,
            accountingPeriodId: periodOpenId,
          },
          reverserId,
        ),
      ).rejects.toThrow(UnprocessableEntityException);
    });

    it('17. rejects second reversal when original already has a DRAFT reversal', async () => {
      const original = await createPostedManualJournal();
      await journalsService.createReversalDraft(
        original.id,
        {
          reversalReason: 'First reversal',
          entryDate: `${baseYear}-01-20`,
          fiscalYearId: fyOpenId,
          accountingPeriodId: periodOpenId,
        },
        reverserId,
      );

      await expect(
        journalsService.createReversalDraft(
          original.id,
          {
            reversalReason: 'Second reversal',
            entryDate: `${baseYear}-01-21`,
            fiscalYearId: fyOpenId,
            accountingPeriodId: periodOpenId,
          },
          reverserId,
        ),
      ).rejects.toThrow(ConflictException);
    });

    it('18. rejects second reversal when original already has a PENDING_APPROVAL reversal', async () => {
      await createJournalPolicy([{ stepOrder: 1, roleId, isRequired: true }]);
      const original = await createPostedManualJournal();
      await setWorkflowPolicy({ requireApprovalForReversal: true });

      const reversal = await journalsService.createReversalDraft(
        original.id,
        {
          reversalReason: 'Pending reversal',
          entryDate: `${baseYear}-01-20`,
          fiscalYearId: fyOpenId,
          accountingPeriodId: periodOpenId,
        },
        reverserId,
      );
      await journalsService.submitDraft(reversal.id, reverserId);

      await expect(
        journalsService.createReversalDraft(
          original.id,
          {
            reversalReason: 'Second reversal',
            entryDate: `${baseYear}-01-21`,
            fiscalYearId: fyOpenId,
            accountingPeriodId: periodOpenId,
          },
          reverserId,
        ),
      ).rejects.toThrow(ConflictException);
    });

    it('19. rejects second reversal when original already has an APPROVED reversal', async () => {
      await createJournalPolicy([{ stepOrder: 1, roleId, isRequired: true }]);
      const original = await createPostedManualJournal();
      await setWorkflowPolicy({
        requireApprovalForReversal: true,
        allowCreatorToApprove: false,
      });

      const reversal = await journalsService.createReversalDraft(
        original.id,
        {
          reversalReason: 'Approved reversal',
          entryDate: `${baseYear}-01-20`,
          fiscalYearId: fyOpenId,
          accountingPeriodId: periodOpenId,
        },
        reverserId,
      );
      const pending = await journalsService.submitDraft(reversal.id, reverserId);
      await approvalsService.approveRequest(
        pending.approvalRequests[0].id,
        {},
        approverId,
      );

      await expect(
        journalsService.createReversalDraft(
          original.id,
          {
            reversalReason: 'Second reversal',
            entryDate: `${baseYear}-01-21`,
            fiscalYearId: fyOpenId,
            accountingPeriodId: periodOpenId,
          },
          reverserId,
        ),
      ).rejects.toThrow(ConflictException);
    });

    it('20. rejects second reversal when original already has a POSTED reversal', async () => {
      const original = await createPostedManualJournal();
      await setWorkflowPolicy({ entryNumberAllocationTiming: 'ON_CREATE' });
      const reversal = await journalsService.createReversalDraft(
        original.id,
        {
          reversalReason: 'Posted reversal fixture',
          entryDate: `${baseYear}-01-20`,
          fiscalYearId: fyOpenId,
          accountingPeriodId: periodOpenId,
        },
        reverserId,
      );
      await prisma.$transaction(async (tx) => {
        await tx.$executeRaw`
          UPDATE journal_entries
          SET status = 'POSTED'::"JournalEntryStatus",
              posting_date = ${new Date(`${baseYear}-01-20T00:00:00.000Z`)},
              posted_at = NOW(),
              posted_by_id = ${approverId}::uuid
          WHERE id = ${reversal.id}::uuid
        `;
        await tx.$executeRaw`
          UPDATE journal_entries
          SET status = 'REVERSED'::"JournalEntryStatus"
          WHERE id = ${original.id}::uuid
        `;
      });

      await expect(
        journalsService.createReversalDraft(
          original.id,
          {
            reversalReason: 'Second reversal',
            entryDate: `${baseYear}-01-21`,
            fiscalYearId: fyOpenId,
            accountingPeriodId: periodOpenId,
          },
          reverserId,
        ),
      ).rejects.toThrow(ConflictException);
    });

    it('21. allows reversal retry after previous reversal draft was VOIDED (Stage D1)', async () => {
      const original = await createPostedManualJournal();
      await setWorkflowPolicy({ requireVoidReason: true });

      const first = await journalsService.createReversalDraft(
        original.id,
        {
          reversalReason: 'First attempt',
          entryDate: `${baseYear}-01-20`,
          fiscalYearId: fyOpenId,
          accountingPeriodId: periodOpenId,
        },
        reverserId,
      );
      await journalsService.voidJournal(
        first.id,
        { voidReason: 'Wrong date' },
        reverserId,
      );

      const retry = await journalsService.createReversalDraft(
        original.id,
        {
          reversalReason: 'Second attempt',
          entryDate: `${baseYear}-01-25`,
          fiscalYearId: fyOpenId,
          accountingPeriodId: periodOpenId,
        },
        reverserId,
      );

      expect(retry.id).not.toBe(first.id);
      expect(retry.status).toBe(JournalEntryStatus.DRAFT);
      expect(retry.reversedEntryId).toBe(original.id);
      const reloadedOrig = await journalsService.getJournalById(original.id);
      expect(reloadedOrig.status).toBe(JournalEntryStatus.POSTED);
    });

    it('22. rejects reversal when target fiscal year is CLOSED', async () => {
      const original = await createPostedManualJournal();
      await expect(
        journalsService.createReversalDraft(
          original.id,
          {
            reversalReason: 'Closed FY',
            entryDate: `${baseYear + 1}-01-10`,
            fiscalYearId: fyClosedId,
            accountingPeriodId: periodOtherFyId,
          },
          reverserId,
        ),
      ).rejects.toThrow(UnprocessableEntityException);
    });

    it('23. rejects reversal when target accounting period is CLOSED', async () => {
      const original = await createPostedManualJournal();
      await expect(
        journalsService.createReversalDraft(
          original.id,
          {
            reversalReason: 'Closed AP',
            entryDate: `${baseYear}-02-10`,
            fiscalYearId: fyOpenId,
            accountingPeriodId: periodClosedId,
          },
          reverserId,
        ),
      ).rejects.toThrow(UnprocessableEntityException);
    });

    it('24. rejects reversal when target entryDate is outside target accounting period', async () => {
      const original = await createPostedManualJournal();
      await expect(
        journalsService.createReversalDraft(
          original.id,
          {
            reversalReason: 'Out of period',
            entryDate: `${baseYear}-02-05`,
            fiscalYearId: fyOpenId,
            accountingPeriodId: periodOpenId,
          },
          reverserId,
        ),
      ).rejects.toThrow(UnprocessableEntityException);
    });

    it('25. rejects reversal when target accountingPeriodId belongs to another fiscalYearId', async () => {
      const original = await createPostedManualJournal();
      await expect(
        journalsService.createReversalDraft(
          original.id,
          {
            reversalReason: 'Mismatched FY/AP',
            entryDate: `${baseYear}-01-15`,
            fiscalYearId: fyOpenId,
            accountingPeriodId: periodOtherFyId,
          },
          reverserId,
        ),
      ).rejects.toThrow(UnprocessableEntityException);
    });

    it('26. allows reversal draft creation and submission when an original account was deactivated (isActive = false, isPosting = true)', async () => {
      await createJournalPolicy([{ stepOrder: 1, roleId, isRequired: true }]);
      const tempAcc = await prisma.chartOfAccount.create({
        data: {
          accountCode: `REV-DEACT-${runSuffix}`,
          name: 'Deactivated Posting Account',
          accountType: AccountType.EXPENSE,
          isPosting: true,
          isActive: true,
        },
      });
      const original = await createPostedManualJournal({
        lines: [
          { accountId: tempAcc.id, debitAmount: '40.00', creditAmount: '0' },
          { accountId: apAccountId, debitAmount: '0', creditAmount: '40.00' },
        ],
      });

      await prisma.chartOfAccount.update({
        where: { id: tempAcc.id },
        data: { isActive: false },
      });

      await setWorkflowPolicy({ requireApprovalForReversal: true });
      const reversal = await journalsService.createReversalDraft(
        original.id,
        {
          reversalReason: 'Deactivated account allowed',
          entryDate: `${baseYear}-01-20`,
          fiscalYearId: fyOpenId,
          accountingPeriodId: periodOpenId,
        },
        reverserId,
      );

      expect(reversal.status).toBe(JournalEntryStatus.DRAFT);
      const pending = await journalsService.submitDraft(reversal.id, reverserId);
      expect(pending.status).toBe(JournalEntryStatus.PENDING_APPROVAL);
    });

    it('27. rejects updateDraft (PATCH /journals/:id) on a REVERSAL DRAFT journal', async () => {
      const original = await createPostedManualJournal();
      const reversal = await journalsService.createReversalDraft(
        original.id,
        {
          reversalReason: 'Immutable reversal draft',
          entryDate: `${baseYear}-01-20`,
          fiscalYearId: fyOpenId,
          accountingPeriodId: periodOpenId,
        },
        reverserId,
      );

      await expect(
        journalsService.updateDraft(
          reversal.id,
          { description: 'Tampered description' },
          reverserId,
        ),
      ).rejects.toThrow(ConflictException);
    });

    it('28. rejects reversal approval submission when requireApprovalForReversal = false', async () => {
      await createJournalPolicy([{ stepOrder: 1, roleId, isRequired: true }]);
      const original = await createPostedManualJournal();
      await setWorkflowPolicy({ requireApprovalForReversal: false });

      const reversal = await journalsService.createReversalDraft(
        original.id,
        {
          reversalReason: 'Approval disabled',
          entryDate: `${baseYear}-01-20`,
          fiscalYearId: fyOpenId,
          accountingPeriodId: periodOpenId,
        },
        reverserId,
      );

      await expect(
        journalsService.submitDraft(reversal.id, reverserId),
      ).rejects.toThrow(UnprocessableEntityException);
    });

    it('29. submits reversal draft for approval when requireApprovalForReversal = true and snapshots policy', async () => {
      await createJournalPolicy([{ stepOrder: 1, roleId, isRequired: true }]);
      const original = await createPostedManualJournal();
      await setWorkflowPolicy({ requireApprovalForReversal: true });

      const reversal = await journalsService.createReversalDraft(
        original.id,
        {
          reversalReason: 'Needs approval',
          entryDate: `${baseYear}-01-20`,
          fiscalYearId: fyOpenId,
          accountingPeriodId: periodOpenId,
        },
        reverserId,
      );

      const pending = await journalsService.submitDraft(reversal.id, reverserId);
      expect(pending.status).toBe(JournalEntryStatus.PENDING_APPROVAL);
      expect(pending.approvalRequests).toHaveLength(1);
      const snapshot = pending.approvalRequests[0]
        .workflowPolicySnapshot as Record<string, unknown>;
      expect(snapshot.requireApprovalForReversal).toBe(true);
    });

    it('30. enforces maker-checker on reversal approval (creator blocked, authorized approver succeeds)', async () => {
      await createJournalPolicy([{ stepOrder: 1, roleId, isRequired: true }]);
      await prisma.userRole.upsert({
        where: { userId_roleId: { userId: reverserId, roleId } },
        update: {},
        create: { userId: reverserId, roleId },
      });

      const original = await createPostedManualJournal();
      await setWorkflowPolicy({
        requireApprovalForReversal: true,
        allowCreatorToApprove: false,
      });

      const reversal = await journalsService.createReversalDraft(
        original.id,
        {
          reversalReason: 'Maker-checker check',
          entryDate: `${baseYear}-01-20`,
          fiscalYearId: fyOpenId,
          accountingPeriodId: periodOpenId,
        },
        reverserId,
      );
      const pending = await journalsService.submitDraft(reversal.id, reverserId);
      const reqId = pending.approvalRequests[0].id;

      await expect(
        approvalsService.approveRequest(reqId, {}, reverserId),
      ).rejects.toThrow(ForbiddenException);

      const approvedReq = await approvalsService.approveRequest(
        reqId,
        {},
        approverId,
      );
      expect(approvedReq.status).toBe(ApprovalRequestStatus.APPROVED);
      const reloadedRev = await journalsService.getJournalById(reversal.id);
      expect(reloadedRev.status).toBe(JournalEntryStatus.PENDING_APPROVAL);
      expect(reloadedRev.approvalRequests[0].status).toBe(
        ApprovalRequestStatus.APPROVED,
      );
    });

    it('31. preserves immutable ApprovalRequest.workflowPolicySnapshot if live policy changes mid-flight', async () => {
      await createJournalPolicy([{ stepOrder: 1, roleId, isRequired: true }]);
      const original = await createPostedManualJournal();
      await setWorkflowPolicy({
        requireApprovalForReversal: true,
        allowCreatorToApprove: false,
      });

      const reversal = await journalsService.createReversalDraft(
        original.id,
        {
          reversalReason: 'Snapshot immutability',
          entryDate: `${baseYear}-01-20`,
          fiscalYearId: fyOpenId,
          accountingPeriodId: periodOpenId,
        },
        reverserId,
      );
      const pending = await journalsService.submitDraft(reversal.id, reverserId);
      const reqId = pending.approvalRequests[0].id;

      await setWorkflowPolicy({
        requireApprovalForReversal: false,
        allowCreatorToApprove: true,
      });

      const approvedReq = await approvalsService.approveRequest(
        reqId,
        {},
        approverId,
      );
      expect(approvedReq.status).toBe(ApprovalRequestStatus.APPROVED);
      const snapshot = approvedReq.workflowPolicySnapshot as Record<
        string,
        unknown
      >;
      expect(snapshot.requireApprovalForReversal).toBe(true);
      expect(snapshot.allowCreatorToApprove).toBe(false);
    });

    it('32. rolls back entire reversal draft creation when AuditLog write fails', async () => {
      const original = await createPostedManualJournal();
      const failingPrisma = {
        $transaction: async <T>(
          fn: (tx: Prisma.TransactionClient) => Promise<T>,
        ) =>
          prisma.$transaction(async (tx) => {
            const proxyTx = new Proxy(tx, {
              get(target, prop) {
                if (prop === 'auditLog') {
                  return {
                    create: vi
                      .fn()
                      .mockRejectedValue(new Error('audit_write_failed')),
                  };
                }
                return Reflect.get(target, prop);
              },
            });
            return fn(proxyTx as Prisma.TransactionClient);
          }),
      } as unknown as PrismaService;

      const failingService = new JournalsService(
        failingPrisma,
        workflowPolicyService,
        approvalsService,
      );

      await expect(
        failingService.createReversalDraft(
          original.id,
          {
            reversalReason: 'Audit rollback',
            entryDate: `${baseYear}-01-20`,
            fiscalYearId: fyOpenId,
            accountingPeriodId: periodOpenId,
          },
          reverserId,
        ),
      ).rejects.toThrow('audit_write_failed');

      const reversals = await prisma.journalEntry.findMany({
        where: { reversedEntryId: original.id },
      });
      expect(reversals).toHaveLength(0);
    });

    it('33. two-connection concurrency: double reversal creation allows exactly one and rejects the other with ConflictException', async () => {
      const original = await createPostedManualJournal();

      const results = await Promise.allSettled([
        journalsService.createReversalDraft(
          original.id,
          {
            reversalReason: 'Concurrent A',
            entryDate: `${baseYear}-01-20`,
            fiscalYearId: fyOpenId,
            accountingPeriodId: periodOpenId,
          },
          reverserId,
        ),
        journalsService2.createReversalDraft(
          original.id,
          {
            reversalReason: 'Concurrent B',
            entryDate: `${baseYear}-01-20`,
            fiscalYearId: fyOpenId,
            accountingPeriodId: periodOpenId,
          },
          approverId,
        ),
      ]);

      const fulfilled = results.filter((r) => r.status === 'fulfilled');
      const rejected = results.filter(
        (r): r is PromiseRejectedResult => r.status === 'rejected',
      );
      expect(fulfilled).toHaveLength(1);
      expect(rejected).toHaveLength(1);
      expect(rejected[0].reason).toBeInstanceOf(ConflictException);

      const reversals = await prisma.journalEntry.findMany({
        where: {
          reversedEntryId: original.id,
          status: { not: JournalEntryStatus.VOIDED },
        },
      });
      expect(reversals).toHaveLength(1);
    });

    it('34. two-connection concurrency: reversal creation vs target accounting period close serializes cleanly', async () => {
      const tempPeriod = await prisma.accountingPeriod.create({
        data: {
          fiscalYearId: fyOpenId,
          periodCode: `${baseYear}-12-${runSuffix}`,
          name: `Dec-${runSuffix}`,
          startDate: new Date(`${baseYear}-12-01T00:00:00.000Z`),
          endDate: new Date(`${baseYear}-12-31T00:00:00.000Z`),
          status: 'OPEN',
        },
      });
      createdPeriodIds.push(tempPeriod.id);
      const original = await createPostedManualJournal();

      let markPeriodLocked!: () => void;
      const periodLocked = new Promise<void>((res) => {
        markPeriodLocked = res;
      });
      let releaseCloseTx!: () => void;
      const allowCloseCommit = new Promise<void>((res) => {
        releaseCloseTx = res;
      });

      const txClosePromise = prisma.$transaction(async (tx) => {
        await tx.$queryRaw`
          SELECT id FROM accounting_periods WHERE id = ${tempPeriod.id}::uuid FOR UPDATE
        `;
        markPeriodLocked();
        await allowCloseCommit;
        await tx.accountingPeriod.update({
          where: { id: tempPeriod.id },
          data: { status: 'CLOSED' },
        });
      });

      await periodLocked;
      const reversalPromise = journalsService2.createReversalDraft(
        original.id,
        {
          reversalReason: 'Concurrent period close',
          entryDate: `${baseYear}-12-15`,
          fiscalYearId: fyOpenId,
          accountingPeriodId: tempPeriod.id,
        },
        reverserId,
      );

      await new Promise((r) => setTimeout(r, 75));
      releaseCloseTx();

      await txClosePromise;
      await expect(reversalPromise).rejects.toThrow(UnprocessableEntityException);
    });

    it('35. two-connection concurrency: reversal creation vs original journal status transition serializes on FOR UPDATE', async () => {
      const original = await createPostedManualJournal();

      let markOrigLocked!: () => void;
      const origLocked = new Promise<void>((res) => {
        markOrigLocked = res;
      });
      let releaseOrigTx!: () => void;
      const allowOrigCommit = new Promise<void>((res) => {
        releaseOrigTx = res;
      });

      const txOrigPromise = prisma.$transaction(async (tx) => {
        await tx.$queryRaw`
          SELECT id FROM journal_entries WHERE id = ${original.id}::uuid FOR UPDATE
        `;
        markOrigLocked();
        await allowOrigCommit;
        const rev = await tx.journalEntry.create({
          data: {
            entryNumber: `JE-LOCK-${runSuffix}`,
            entryDate: new Date(`${baseYear}-01-20T00:00:00.000Z`),
            fiscalYearId: fyOpenId,
            accountingPeriodId: periodOpenId,
            sourceType: JournalSourceType.REVERSAL,
            currencyId: baseCurrencyId,
            baseCurrencyId,
            exchangeRate: new Prisma.Decimal(1),
            description: 'Concurrent posted reversal',
            status: JournalEntryStatus.DRAFT,
            totalDebitBase: new Prisma.Decimal('100.00'),
            totalCreditBase: new Prisma.Decimal('100.00'),
            reversedEntryId: original.id,
            reversalReason: 'Concurrent posted reversal',
            createdById: approverId,
            lines: {
              create: [
                {
                  lineNumber: 1,
                  accountId: arAccountId,
                  debitAmount: new Prisma.Decimal('0'),
                  creditAmount: new Prisma.Decimal('100.00'),
                  debitBase: new Prisma.Decimal('0'),
                  creditBase: new Prisma.Decimal('100.00'),
                  reversedLineId: original.lines[0].id,
                },
                {
                  lineNumber: 2,
                  accountId: apAccountId,
                  debitAmount: new Prisma.Decimal('100.00'),
                  creditAmount: new Prisma.Decimal('0'),
                  debitBase: new Prisma.Decimal('100.00'),
                  creditBase: new Prisma.Decimal('0'),
                  reversedLineId: original.lines[1].id,
                },
              ],
            },
          },
        });
        await tx.$executeRaw`
          UPDATE journal_entries
          SET status = 'POSTED'::"JournalEntryStatus",
              posting_date = ${new Date(`${baseYear}-01-20T00:00:00.000Z`)},
              posted_at = NOW(),
              posted_by_id = ${approverId}::uuid
          WHERE id = ${rev.id}::uuid
        `;
        await tx.$executeRaw`
          UPDATE journal_entries
          SET status = 'REVERSED'::"JournalEntryStatus"
          WHERE id = ${original.id}::uuid
        `;
      });

      await origLocked;
      const reversalPromise = journalsService2.createReversalDraft(
        original.id,
        {
          reversalReason: 'Concurrent original transition',
          entryDate: `${baseYear}-01-20`,
          fiscalYearId: fyOpenId,
          accountingPeriodId: periodOpenId,
        },
        reverserId,
      );

      await new Promise((r) => setTimeout(r, 75));
      releaseOrigTx();

      await txOrigPromise;
      await expect(reversalPromise).rejects.toThrow(ConflictException);
    });

    it('36. Test A: voiding PENDING_APPROVAL reversal cancels ApprovalRequest & steps, keeps original POSTED, and allows replacement reversal', async () => {
      await createJournalPolicy([
        { stepOrder: 1, roleId, isRequired: true },
        { stepOrder: 2, roleId, isRequired: false },
      ]);
      const original = await createPostedManualJournal();
      await setWorkflowPolicy({
        requireApprovalForReversal: true,
        requireVoidReason: true,
      });

      const reversal = await journalsService.createReversalDraft(
        original.id,
        {
          reversalReason: 'Pending reversal to be voided',
          entryDate: `${baseYear}-01-20`,
          fiscalYearId: fyOpenId,
          accountingPeriodId: periodOpenId,
        },
        reverserId,
      );

      const pending = await journalsService.submitDraft(reversal.id, reverserId);
      expect(pending.status).toBe(JournalEntryStatus.PENDING_APPROVAL);
      expect(pending.approvalRequests).toHaveLength(1);
      expect(pending.approvalRequests[0].status).toBe(
        ApprovalRequestStatus.PENDING,
      );
      const reqId = pending.approvalRequests[0].id;

      await journalsService.voidJournal(
        reversal.id,
        { voidReason: 'Wrong reversal target' },
        reverserId,
      );

      const [dbRev, dbReq, dbSteps, dbOrig, auditLogs] = await Promise.all([
        prisma.journalEntry.findUniqueOrThrow({ where: { id: reversal.id } }),
        prisma.approvalRequest.findUniqueOrThrow({ where: { id: reqId } }),
        prisma.approvalRequestStep.findMany({
          where: { approvalRequestId: reqId },
          orderBy: { stepOrder: 'asc' },
        }),
        prisma.journalEntry.findUniqueOrThrow({
          where: { id: original.id },
          include: { lines: { orderBy: { lineNumber: 'asc' } } },
        }),
        prisma.auditLog.findMany({
          where: {
            action: { in: ['JOURNAL_VOIDED', 'APPROVAL_REQUEST_CANCELLED'] },
            description: { contains: reversal.id },
          },
        }),
      ]);

      expect(dbRev.status).toBe(JournalEntryStatus.VOIDED);
      expect(dbRev.voidReason).toBe('Wrong reversal target');
      expect(dbReq.status).toBe(ApprovalRequestStatus.CANCELLED);
      expect(dbSteps).toHaveLength(2);
      expect(dbSteps[0].status).toBe(ApprovalStepStatus.REJECTED);
      expect(dbSteps[1].status).toBe(ApprovalStepStatus.SKIPPED);

      expect(dbOrig.status).toBe(JournalEntryStatus.POSTED);
      expect(dbOrig.totalDebitBase.toString()).toBe(
        original.totalDebitBase.toString(),
      );
      expect(dbOrig.totalCreditBase.toString()).toBe(
        original.totalCreditBase.toString(),
      );
      expect(dbOrig.lines).toHaveLength(original.lines.length);
      expect(
        auditLogs.some((a) => a.action === 'JOURNAL_VOIDED'),
      ).toBe(true);
      expect(
        auditLogs.some((a) => a.action === 'APPROVAL_REQUEST_CANCELLED'),
      ).toBe(true);

      // Replacement reversal succeeds and original remains POSTED
      const replacement = await journalsService.createReversalDraft(
        original.id,
        {
          reversalReason: 'Replacement reversal after pending void',
          entryDate: `${baseYear}-01-24`,
          fiscalYearId: fyOpenId,
          accountingPeriodId: periodOpenId,
        },
        reverserId,
      );
      expect(replacement.id).not.toBe(reversal.id);
      expect(replacement.status).toBe(JournalEntryStatus.DRAFT);
      expect(replacement.reversedEntryId).toBe(original.id);

      const dbOrigAfter = await prisma.journalEntry.findUniqueOrThrow({
        where: { id: original.id },
      });
      expect(dbOrigAfter.status).toBe(JournalEntryStatus.POSTED);
    });

    it('37. Test C: rolls back voidJournal (DRAFT and PENDING_APPROVAL) completely when AuditLog write fails', async () => {
      await createJournalPolicy([{ stepOrder: 1, roleId, isRequired: true }]);
      await setWorkflowPolicy({
        requireApprovalForReversal: true,
        requireVoidReason: true,
      });

      const buildFailingVoidService = (failOnCall: number) => {
        const failingPrisma = {
          $transaction: async <T>(
            fn: (tx: Prisma.TransactionClient) => Promise<T>,
          ) =>
            prisma.$transaction(async (tx) => {
              let auditCallCount = 0;
              const proxyTx = new Proxy(tx, {
                get(target, prop) {
                  if (prop === 'auditLog') {
                    return {
                      create: vi.fn(async (args: Prisma.AuditLogCreateArgs) => {
                        auditCallCount += 1;
                        if (auditCallCount === failOnCall) {
                          throw new Error(`void_audit_failed_${failOnCall}`);
                        }
                        return target.auditLog.create(args);
                      }),
                    };
                  }
                  return Reflect.get(target, prop);
                },
              });
              return fn(proxyTx as Prisma.TransactionClient);
            }),
        } as unknown as PrismaService;

        return new JournalsService(
          failingPrisma,
          workflowPolicyService,
          approvalsService,
        );
      };

      // Case 1: DRAFT reversal void rollback
      const origDraft = await createPostedManualJournal();
      const revDraft = await journalsService.createReversalDraft(
        origDraft.id,
        {
          reversalReason: 'Draft void rollback',
          entryDate: `${baseYear}-01-20`,
          fiscalYearId: fyOpenId,
          accountingPeriodId: periodOpenId,
        },
        reverserId,
      );

      await expect(
        buildFailingVoidService(1).voidJournal(
          revDraft.id,
          { voidReason: 'Rollback draft void' },
          reverserId,
        ),
      ).rejects.toThrow('void_audit_failed_1');

      const [dbRevDraft, dbOrigDraft, draftVoidLogs] = await Promise.all([
        prisma.journalEntry.findUniqueOrThrow({ where: { id: revDraft.id } }),
        prisma.journalEntry.findUniqueOrThrow({ where: { id: origDraft.id } }),
        prisma.auditLog.findMany({
          where: {
            action: 'JOURNAL_VOIDED',
            description: { contains: revDraft.id },
          },
        }),
      ]);
      expect(dbRevDraft.status).toBe(JournalEntryStatus.DRAFT);
      expect(dbOrigDraft.status).toBe(JournalEntryStatus.POSTED);
      expect(draftVoidLogs).toHaveLength(0);

      // Case 2: PENDING_APPROVAL reversal void rollback (fail on 2nd auditLog = JOURNAL_VOIDED after APPROVAL_REQUEST_CANCELLED)
      const origPending = await createPostedManualJournal();
      await setWorkflowPolicy({
        requireApprovalForReversal: true,
        requireVoidReason: true,
      });
      const revPending = await journalsService.createReversalDraft(
        origPending.id,
        {
          reversalReason: 'Pending void rollback',
          entryDate: `${baseYear}-01-20`,
          fiscalYearId: fyOpenId,
          accountingPeriodId: periodOpenId,
        },
        reverserId,
      );
      const pendingSub = await journalsService.submitDraft(
        revPending.id,
        reverserId,
      );
      const reqId = pendingSub.approvalRequests[0].id;

      await expect(
        buildFailingVoidService(2).voidJournal(
          revPending.id,
          { voidReason: 'Rollback pending void' },
          reverserId,
        ),
      ).rejects.toThrow('void_audit_failed_2');

      const [dbRevPending, dbReq, dbSteps, dbOrigPending, pendingVoidLogs] =
        await Promise.all([
          prisma.journalEntry.findUniqueOrThrow({
            where: { id: revPending.id },
          }),
          prisma.approvalRequest.findUniqueOrThrow({ where: { id: reqId } }),
          prisma.approvalRequestStep.findMany({
            where: { approvalRequestId: reqId },
          }),
          prisma.journalEntry.findUniqueOrThrow({
            where: { id: origPending.id },
          }),
          prisma.auditLog.findMany({
            where: {
              action: {
                in: ['JOURNAL_VOIDED', 'APPROVAL_REQUEST_CANCELLED'],
              },
              description: { contains: revPending.id },
            },
          }),
        ]);

      expect(dbRevPending.status).toBe(JournalEntryStatus.PENDING_APPROVAL);
      expect(dbReq.status).toBe(ApprovalRequestStatus.PENDING);
      expect(dbSteps[0].status).toBe(ApprovalStepStatus.PENDING);
      expect(dbOrigPending.status).toBe(JournalEntryStatus.POSTED);
      expect(pendingVoidLogs).toHaveLength(0);
    });
  },
);
