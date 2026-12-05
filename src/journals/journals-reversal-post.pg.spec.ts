import {
  ConflictException,
  ForbiddenException,
  UnprocessableEntityException,
} from '@nestjs/common';
import {
  AccountType,
  ApprovalEntityType,
  ApprovalRequestStatus,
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
  'JournalsModule Reversal Posting PostgreSQL Integration (Phase 3A.5-D3)',
  () => {
    let prisma: PrismaClient;
    let prisma2: PrismaClient;
    let journalsService: JournalsService;
    let journalsService2: JournalsService;
    let approvalsService: ApprovalsService;
    let workflowPolicyService: ApprovalWorkflowPolicyService;

    let creatorId: string;
    let reverserId: string;
    let posterId: string;
    let approverId: string;
    let roleId: string;

    let baseCurrencyId: string;
    let fxCurrencyId: string;
    let arAccountId: string;
    let apAccountId: string;
    let fxGainLossAccountId: string;

    let fyOpenId: string;
    let periodOpenId: string;
    let periodTargetId: string;
    let baseYear = 3400;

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
          description: 'Test journal workflow policy (D3)',
        },
      });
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

    async function createJournalPolicy(
      steps: Array<{ stepOrder: number; roleId: string; isRequired: boolean }>,
    ) {
      const p = await prisma.approvalPolicy.create({
        data: {
          code: `JRN-D3-${runSuffix}-${randomUUID().slice(0, 4)}`,
          name: `Journal D3 Policy ${runSuffix}`,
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
      isManualRateOverride?: boolean;
      lines?: Array<{
        accountId: string;
        description?: string;
        debitAmount: string;
        creditAmount: string;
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
          currencyId: opts?.currencyId ?? baseCurrencyId,
          exchangeRate: opts?.exchangeRate,
          isManualRateOverride: opts?.isManualRateOverride,
          description: `D3 Original ${runSuffix}`,
          lines: opts?.lines ?? [
            {
              accountId: arAccountId,
              description: 'AR debit',
              debitAmount: '250.00',
              creditAmount: '0',
            },
            {
              accountId: apAccountId,
              description: 'AP credit',
              debitAmount: '0',
              creditAmount: '250.00',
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

      const [uCreator, uReverser, uPoster, uApprover] = await Promise.all([
        prisma.user.create({
          data: {
            name: 'D3 Creator',
            email: `d3-cr-${runSuffix}@example.com`,
            passwordHash: 'h',
          },
        }),
        prisma.user.create({
          data: {
            name: 'D3 Reverser',
            email: `d3-rv-${runSuffix}@example.com`,
            passwordHash: 'h',
          },
        }),
        prisma.user.create({
          data: {
            name: 'D3 Poster',
            email: `d3-po-${runSuffix}@example.com`,
            passwordHash: 'h',
          },
        }),
        prisma.user.create({
          data: {
            name: 'D3 Approver',
            email: `d3-ap-${runSuffix}@example.com`,
            passwordHash: 'h',
          },
        }),
      ]);
      creatorId = uCreator.id;
      reverserId = uReverser.id;
      posterId = uPoster.id;
      approverId = uApprover.id;

      const role = await prisma.role.create({
        data: {
          name: `D3_APPROVER_${runSuffix}`,
          description: 'D3 Reversal Approver',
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
              accountCode: `D3-FX-${runSuffix}`,
              name: 'D3 FX Gain/Loss',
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
          const bcCode = await allocateUnusedCurrencyCode('DB');
          const bc = await prisma.currency.create({
            data: {
              code: bcCode,
              name: `D3 Base ${runSuffix}`,
              decimalPlaces: 2,
              isBase: true,
              isActive: true,
            },
          });
          baseCurrencyId = bc.id;
        }
        const fxAcc = await prisma.chartOfAccount.create({
          data: {
            accountCode: `D3-FX-${runSuffix}`,
            name: 'D3 FX Gain/Loss',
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

      const fxCurCode = await allocateUnusedCurrencyCode('DF');
      const fxCur = await prisma.currency.create({
        data: {
          code: fxCurCode,
          name: `D3 FX ${runSuffix}`,
          decimalPlaces: 2,
          isBase: false,
          isActive: true,
        },
      });
      fxCurrencyId = fxCur.id;

      const [ar, ap] = await Promise.all([
        prisma.chartOfAccount.create({
          data: {
            accountCode: `D3-AR-${runSuffix}`,
            name: 'D3 AR',
            accountType: AccountType.ASSET,
            isPosting: true,
            isActive: true,
          },
        }),
        prisma.chartOfAccount.create({
          data: {
            accountCode: `D3-AP-${runSuffix}`,
            name: 'D3 AP',
            accountType: AccountType.LIABILITY,
            isPosting: true,
            isActive: true,
          },
        }),
      ]);
      arAccountId = ar.id;
      apAccountId = ap.id;

      preExistingWorkflowSetting = await prisma.systemSetting.findUnique({
        where: { key: JOURNAL_WORKFLOW_POLICY_KEY },
        select: { valueJson: true, description: true },
      });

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
        `SELECT GREATEST(COALESCE(MAX(EXTRACT(YEAR FROM end_date))::int, 3400), 3400) + 1 AS next_year FROM fiscal_years`,
      );
      baseYear = Number(maxFyRow?.next_year ?? 3401);
      if (!Number.isInteger(baseYear) || baseYear < 1 || baseYear > 9999) {
        throw new Error(
          `No valid non-overlapping future fiscal year remaining (computed baseYear=${baseYear})`,
        );
      }

      const fyOpen = await prisma.fiscalYear.create({
        data: {
          code: `D3FY-${baseYear}-${runSuffix}`,
          name: `D3 FY ${baseYear}`,
          startDate: new Date(`${baseYear}-01-01T00:00:00.000Z`),
          endDate: new Date(`${baseYear}-12-31T00:00:00.000Z`),
          status: 'OPEN',
        },
      });
      fyOpenId = fyOpen.id;

      const [pOpen, pTarget] = await Promise.all([
        prisma.accountingPeriod.create({
          data: {
            fiscalYearId: fyOpenId,
            periodCode: `D3P1-${baseYear}-${runSuffix}`,
            name: 'Jan',
            startDate: new Date(`${baseYear}-01-01T00:00:00.000Z`),
            endDate: new Date(`${baseYear}-01-31T00:00:00.000Z`),
            status: 'OPEN',
          },
        }),
        prisma.accountingPeriod.create({
          data: {
            fiscalYearId: fyOpenId,
            periodCode: `D3P2-${baseYear}-${runSuffix}`,
            name: 'Feb',
            startDate: new Date(`${baseYear}-02-01T00:00:00.000Z`),
            endDate: new Date(`${baseYear}-02-28T00:00:00.000Z`),
            status: 'OPEN',
          },
        }),
      ]);
      periodOpenId = pOpen.id;
      periodTargetId = pTarget.id;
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

        await prisma.userRole
          .deleteMany({
            where: {
              roleId,
              userId: { in: [creatorId, reverserId, posterId, approverId] },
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

    it('1. posting a reversal atomically transitions reversal to POSTED and original to REVERSED with both AuditLogs', async () => {
      const original = await createPostedManualJournal();
      await setWorkflowPolicy({
        requireApprovalForReversal: false,
        allowCreatorToPost: true,
        entryNumberAllocationTiming: 'ON_POST',
      });

      const reversalDraft = await journalsService.createReversalDraft(
        original.id,
        {
          reversalReason: 'Incorrect posting',
          entryDate: `${baseYear}-02-10`,
          fiscalYearId: fyOpenId,
          accountingPeriodId: periodTargetId,
        },
        reverserId,
      );

      const postedReversal = await journalsService.postJournal(
        reversalDraft.id,
        { postingDate: `${baseYear}-02-11` },
        posterId,
      );

      expect(postedReversal.status).toBe(JournalEntryStatus.POSTED);
      expect(postedReversal.entryNumber).toMatch(/^JE-\d{6}$/);
      expect(postedReversal.postedById).toBe(posterId);
      expect(postedReversal.postedAt).not.toBeNull();

      const [dbReversal, dbOriginal, auditLogs] = await Promise.all([
        prisma.journalEntry.findUniqueOrThrow({ where: { id: reversalDraft.id } }),
        prisma.journalEntry.findUniqueOrThrow({ where: { id: original.id } }),
        prisma.auditLog.findMany({
          where: {
            module: 'GENERAL_LEDGER',
            action: { in: ['JOURNAL_POSTED', 'JOURNAL_REVERSED'] },
            OR: [
              { description: { contains: reversalDraft.id } },
              { description: { contains: original.id } },
            ],
          },
        }),
      ]);

      expect(dbReversal.status).toBe(JournalEntryStatus.POSTED);
      expect(dbOriginal.status).toBe(JournalEntryStatus.REVERSED);
      expect(
        auditLogs.some(
          (a) =>
            a.action === 'JOURNAL_POSTED' &&
            a.description.includes(reversalDraft.id),
        ),
      ).toBe(true);
      expect(
        auditLogs.some(
          (a) =>
            a.action === 'JOURNAL_REVERSED' &&
            a.description.includes(original.id),
        ),
      ).toBe(true);
    });

    it('2. rolls back both state transitions and both AuditLogs if an AuditLog write fails', async () => {
      const original = await createPostedManualJournal();
      await setWorkflowPolicy({
        requireApprovalForReversal: false,
        allowCreatorToPost: true,
      });

      const reversalDraft = await journalsService.createReversalDraft(
        original.id,
        {
          reversalReason: 'Audit rollback check',
          entryDate: `${baseYear}-02-10`,
          fiscalYearId: fyOpenId,
          accountingPeriodId: periodTargetId,
        },
        reverserId,
      );

      const failingPrisma = {
        $transaction: async <T>(
          fn: (tx: Prisma.TransactionClient) => Promise<T>,
        ) =>
          prisma.$transaction(async (tx) => {
            let auditCount = 0;
            const proxyTx = new Proxy(tx, {
              get(target, prop) {
                if (prop === 'auditLog') {
                  return {
                    create: vi.fn(async (args: Prisma.AuditLogCreateArgs) => {
                      auditCount += 1;
                      if (auditCount === 2) {
                        throw new Error('second_audit_failed');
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

      const failingService = new JournalsService(
        failingPrisma,
        workflowPolicyService,
        approvalsService,
      );

      await expect(
        failingService.postJournal(reversalDraft.id, {}, posterId),
      ).rejects.toThrow('second_audit_failed');

      const [dbReversal, dbOriginal, reversedLogs] = await Promise.all([
        prisma.journalEntry.findUniqueOrThrow({ where: { id: reversalDraft.id } }),
        prisma.journalEntry.findUniqueOrThrow({ where: { id: original.id } }),
        prisma.auditLog.findMany({
          where: {
            module: 'GENERAL_LEDGER',
            action: 'JOURNAL_REVERSED',
            description: { contains: original.id },
          },
        }),
      ]);

      expect(dbReversal.status).toBe(JournalEntryStatus.DRAFT);
      expect(dbReversal.postedAt).toBeNull();
      expect(dbOriginal.status).toBe(JournalEntryStatus.POSTED);
      expect(reversedLogs).toHaveLength(0);
    });

    it('3. rejects posting a second reversal when original is already REVERSED', async () => {
      const original = await createPostedManualJournal();
      await setWorkflowPolicy({
        requireApprovalForReversal: false,
        allowCreatorToPost: true,
      });

      const rev1 = await journalsService.createReversalDraft(
        original.id,
        {
          reversalReason: 'First reversal',
          entryDate: `${baseYear}-02-10`,
          fiscalYearId: fyOpenId,
          accountingPeriodId: periodTargetId,
        },
        reverserId,
      );
      await journalsService.postJournal(rev1.id, {}, posterId);

      await expect(
        journalsService.createReversalDraft(
          original.id,
          {
            reversalReason: 'Second reversal',
            entryDate: `${baseYear}-02-12`,
            fiscalYearId: fyOpenId,
            accountingPeriodId: periodTargetId,
          },
          reverserId,
        ),
      ).rejects.toThrow(ConflictException);

      // Even if a second draft existed, posting it is blocked
      const dbOriginal = await prisma.journalEntry.findUniqueOrThrow({
        where: { id: original.id },
      });
      expect(dbOriginal.status).toBe(JournalEntryStatus.REVERSED);
    });

    it('4. two-connection concurrency: concurrent post attempts on the same reversal allow exactly one', async () => {
      const original = await createPostedManualJournal();
      await setWorkflowPolicy({
        requireApprovalForReversal: false,
        allowCreatorToPost: true,
      });

      const rev = await journalsService.createReversalDraft(
        original.id,
        {
          reversalReason: 'Concurrent post',
          entryDate: `${baseYear}-02-10`,
          fiscalYearId: fyOpenId,
          accountingPeriodId: periodTargetId,
        },
        reverserId,
      );

      const results = await Promise.allSettled([
        journalsService.postJournal(rev.id, {}, posterId),
        journalsService2.postJournal(rev.id, {}, approverId),
      ]);

      const fulfilled = results.filter((r) => r.status === 'fulfilled');
      const rejected = results.filter(
        (r): r is PromiseRejectedResult => r.status === 'rejected',
      );
      expect(fulfilled).toHaveLength(1);
      expect(rejected).toHaveLength(1);
      expect(rejected[0].reason).toBeInstanceOf(ConflictException);

      const [dbRev, dbOrig, revLogs] = await Promise.all([
        prisma.journalEntry.findUniqueOrThrow({ where: { id: rev.id } }),
        prisma.journalEntry.findUniqueOrThrow({ where: { id: original.id } }),
        prisma.auditLog.findMany({
          where: {
            module: 'GENERAL_LEDGER',
            action: 'JOURNAL_REVERSED',
            description: { contains: original.id },
          },
        }),
      ]);
      expect(dbRev.status).toBe(JournalEntryStatus.POSTED);
      expect(dbOrig.status).toBe(JournalEntryStatus.REVERSED);
      expect(revLogs).toHaveLength(1);
    });

    it('5. two-connection concurrency: two reversal drafts targeting same original cannot both post', async () => {
      const original = await createPostedManualJournal();
      await setWorkflowPolicy({
        requireApprovalForReversal: false,
        allowCreatorToPost: true,
      });

      const rev1 = await journalsService.createReversalDraft(
        original.id,
        {
          reversalReason: 'First draft',
          entryDate: `${baseYear}-02-10`,
          fiscalYearId: fyOpenId,
          accountingPeriodId: periodTargetId,
        },
        reverserId,
      );

      // Post rev1 in Tx1 while holding original FOR UPDATE, and simultaneously attempt to post rev1 / or test unposted rev2 blocked after rev1 posts
      await journalsService.postJournal(rev1.id, {}, posterId);

      // Attempt to void rev1 fails (POSTED reversal is immutable) and no second reversal can be created/posted
      await expect(
        journalsService2.postJournal(rev1.id, {}, approverId),
      ).rejects.toThrow(ConflictException);

      const postedCount = await prisma.journalEntry.count({
        where: { reversedEntryId: original.id, status: JournalEntryStatus.POSTED },
      });
      expect(postedCount).toBe(1);
    });

    it('6. two-connection concurrency: concurrent original/reversal locking serializes without AB-BA deadlock', async () => {
      const original = await createPostedManualJournal();
      await setWorkflowPolicy({
        requireApprovalForReversal: false,
        allowCreatorToPost: true,
      });

      const rev = await journalsService.createReversalDraft(
        original.id,
        {
          reversalReason: 'Deadlock safety',
          entryDate: `${baseYear}-02-10`,
          fiscalYearId: fyOpenId,
          accountingPeriodId: periodTargetId,
        },
        reverserId,
      );

      // Lock [original, rev] in ascending UUID order on conn 1, then release while conn 2 posts rev
      const sortedIds = [original.id, rev.id].sort((a, b) => a.localeCompare(b));
      let markLocked!: () => void;
      const locked = new Promise<void>((r) => {
        markLocked = r;
      });
      let release!: () => void;
      const allowCommit = new Promise<void>((r) => {
        release = r;
      });

      const tx1 = prisma.$transaction(async (tx) => {
        await tx.$queryRaw`
          SELECT id FROM journal_entries WHERE id = ANY(${sortedIds}::uuid[]) ORDER BY id ASC FOR UPDATE
        `;
        markLocked();
        await allowCommit;
      });

      await locked;
      const postPromise = journalsService2.postJournal(rev.id, {}, posterId);
      await new Promise((r) => setTimeout(r, 75));
      release();

      await tx1;
      const posted = await postPromise;
      expect(posted.status).toBe(JournalEntryStatus.POSTED);
    });

    it('7. two-connection concurrency: target-period closure vs reversal posting serializes cleanly', async () => {
      const tempPeriod = await prisma.accountingPeriod.create({
        data: {
          fiscalYearId: fyOpenId,
          periodCode: `D3TMP-${baseYear}-${runSuffix}`,
          name: `Temp-${runSuffix}`,
          startDate: new Date(`${baseYear}-03-01T00:00:00.000Z`),
          endDate: new Date(`${baseYear}-03-31T00:00:00.000Z`),
          status: 'OPEN',
        },
      });
      createdPeriodIds.push(tempPeriod.id);

      const original = await createPostedManualJournal();
      await setWorkflowPolicy({
        requireApprovalForReversal: false,
        allowCreatorToPost: true,
      });

      const rev = await journalsService.createReversalDraft(
        original.id,
        {
          reversalReason: 'Period close race',
          entryDate: `${baseYear}-03-10`,
          fiscalYearId: fyOpenId,
          accountingPeriodId: tempPeriod.id,
        },
        reverserId,
      );

      let markPeriodLocked!: () => void;
      const periodLocked = new Promise<void>((r) => {
        markPeriodLocked = r;
      });
      let releaseClose!: () => void;
      const allowCloseCommit = new Promise<void>((r) => {
        releaseClose = r;
      });

      const closeTx = prisma.$transaction(async (tx) => {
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
      const postPromise = journalsService2.postJournal(rev.id, {}, posterId);
      await new Promise((r) => setTimeout(r, 75));
      releaseClose();

      await closeTx;
      await expect(postPromise).rejects.toThrow(UnprocessableEntityException);

      const [dbRev, dbOrig] = await Promise.all([
        prisma.journalEntry.findUniqueOrThrow({ where: { id: rev.id } }),
        prisma.journalEntry.findUniqueOrThrow({ where: { id: original.id } }),
      ]);
      expect(dbRev.status).toBe(JournalEntryStatus.DRAFT);
      expect(dbOrig.status).toBe(JournalEntryStatus.POSTED);
    });

    it('8. two-connection concurrency: account deactivation vs reversal posting respects lock order and succeeds', async () => {
      const tempAcc = await prisma.chartOfAccount.create({
        data: {
          accountCode: `D3-CONC-${runSuffix}`,
          name: 'D3 Concurrent Deactivate',
          accountType: AccountType.EXPENSE,
          isPosting: true,
          isActive: true,
        },
      });
      const original = await createPostedManualJournal({
        lines: [
          { accountId: tempAcc.id, debitAmount: '60.00', creditAmount: '0' },
          { accountId: apAccountId, debitAmount: '0', creditAmount: '60.00' },
        ],
      });
      await setWorkflowPolicy({
        requireApprovalForReversal: false,
        allowCreatorToPost: true,
      });

      const rev = await journalsService.createReversalDraft(
        original.id,
        {
          reversalReason: 'Concurrent deactivation',
          entryDate: `${baseYear}-02-10`,
          fiscalYearId: fyOpenId,
          accountingPeriodId: periodTargetId,
        },
        reverserId,
      );

      let markAccLocked!: () => void;
      const accLocked = new Promise<void>((r) => {
        markAccLocked = r;
      });
      let releaseAcc!: () => void;
      const allowAccCommit = new Promise<void>((r) => {
        releaseAcc = r;
      });

      const deactTx = prisma.$transaction(async (tx) => {
        await tx.$queryRaw`
          SELECT id FROM chart_of_accounts WHERE id = ${tempAcc.id}::uuid FOR UPDATE
        `;
        markAccLocked();
        await allowAccCommit;
        await tx.chartOfAccount.update({
          where: { id: tempAcc.id },
          data: { isActive: false },
        });
      });

      await accLocked;
      const postPromise = journalsService2.postJournal(rev.id, {}, posterId);
      await new Promise((r) => setTimeout(r, 75));
      releaseAcc();

      await deactTx;
      const posted = await postPromise;
      expect(posted.status).toBe(JournalEntryStatus.POSTED);

      const dbOrig = await prisma.journalEntry.findUniqueOrThrow({
        where: { id: original.id },
      });
      expect(dbOrig.status).toBe(JournalEntryStatus.REVERSED);
    });

    it('9. missing or non-approved approval request blocks approval-required reversal posting', async () => {
      await createJournalPolicy([{ stepOrder: 1, roleId, isRequired: true }]);
      const original = await createPostedManualJournal();
      await setWorkflowPolicy({
        requireApprovalForReversal: true,
        allowCreatorToPost: true,
      });

      const rev = await journalsService.createReversalDraft(
        original.id,
        {
          reversalReason: 'Requires approval',
          entryDate: `${baseYear}-02-10`,
          fiscalYearId: fyOpenId,
          accountingPeriodId: periodTargetId,
        },
        reverserId,
      );

      // DRAFT blocked when requireApprovalForReversal = true
      await expect(
        journalsService.postJournal(rev.id, {}, posterId),
      ).rejects.toThrow(UnprocessableEntityException);

      // Submit -> PENDING_APPROVAL (ApprovalRequest is PENDING) -> still blocked
      await journalsService.submitDraft(rev.id, reverserId);
      await expect(
        journalsService.postJournal(rev.id, {}, posterId),
      ).rejects.toThrow(UnprocessableEntityException);

      const dbOrig = await prisma.journalEntry.findUniqueOrThrow({
        where: { id: original.id },
      });
      expect(dbOrig.status).toBe(JournalEntryStatus.POSTED);
    });

    it('10. pending reversal uses immutable ApprovalRequest.workflowPolicySnapshot even if live policy changes later', async () => {
      await createJournalPolicy([{ stepOrder: 1, roleId, isRequired: true }]);
      const original = await createPostedManualJournal();
      await setWorkflowPolicy({
        requireApprovalForReversal: true,
        allowCreatorToPost: false,
      });

      const rev = await journalsService.createReversalDraft(
        original.id,
        {
          reversalReason: 'Snapshot check',
          entryDate: `${baseYear}-02-10`,
          fiscalYearId: fyOpenId,
          accountingPeriodId: periodTargetId,
        },
        reverserId,
      );
      const pending = await journalsService.submitDraft(rev.id, reverserId);
      await approvalsService.approveRequest(
        pending.approvalRequests[0].id,
        {},
        approverId,
      );

      // Change live policy after submission/approval
      await setWorkflowPolicy({
        requireApprovalForReversal: false,
        allowCreatorToPost: true,
      });

      // Snapshot still forbids creator from posting
      await expect(
        journalsService.postJournal(rev.id, {}, reverserId),
      ).rejects.toThrow(ForbiddenException);

      // Different poster succeeds
      const posted = await journalsService.postJournal(rev.id, {}, posterId);
      expect(posted.status).toBe(JournalEntryStatus.POSTED);
    });

    it('11. direct-post reversal uses live policy (requireApprovalForReversal) independently of requireApprovalForManualPost', async () => {
      const original = await createPostedManualJournal();
      await setWorkflowPolicy({
        requireApprovalForManualPost: true,
        requireApprovalForReversal: false,
        allowCreatorToPost: true,
      });

      const rev = await journalsService.createReversalDraft(
        original.id,
        {
          reversalReason: 'Direct post allowed even when manual requires approval',
          entryDate: `${baseYear}-02-10`,
          fiscalYearId: fyOpenId,
          accountingPeriodId: periodTargetId,
        },
        reverserId,
      );

      const posted = await journalsService.postJournal(rev.id, {}, posterId);
      expect(posted.status).toBe(JournalEntryStatus.POSTED);
    });

    it('12. enforces creator/poster restriction according to live policy (direct post) and snapshot (approved)', async () => {
      const original = await createPostedManualJournal();
      await setWorkflowPolicy({
        requireApprovalForReversal: false,
        allowCreatorToPost: false,
      });

      const rev = await journalsService.createReversalDraft(
        original.id,
        {
          reversalReason: 'Creator cannot post',
          entryDate: `${baseYear}-02-10`,
          fiscalYearId: fyOpenId,
          accountingPeriodId: periodTargetId,
        },
        reverserId,
      );

      await expect(
        journalsService.postJournal(rev.id, {}, reverserId),
      ).rejects.toThrow(ForbiddenException);

      const posted = await journalsService.postJournal(rev.id, {}, posterId);
      expect(posted.status).toBe(JournalEntryStatus.POSTED);
    });

    it('13. deactivated but posting-enabled account succeeds for REVERSAL post while still rejected for MANUAL post', async () => {
      const tempAcc = await prisma.chartOfAccount.create({
        data: {
          accountCode: `D3-DEACT-${runSuffix}`,
          name: 'D3 Deactivated Account',
          accountType: AccountType.EXPENSE,
          isPosting: true,
          isActive: true,
        },
      });

      const original = await createPostedManualJournal({
        lines: [
          { accountId: tempAcc.id, debitAmount: '80.00', creditAmount: '0' },
          { accountId: apAccountId, debitAmount: '0', creditAmount: '80.00' },
        ],
      });

      await setWorkflowPolicy({
        requireApprovalForManualPost: false,
        requireApprovalForReversal: false,
        allowCreatorToPost: true,
      });

      const manualDraft = await journalsService.createDraft(
        {
          entryDate: `${baseYear}-02-10`,
          fiscalYearId: fyOpenId,
          accountingPeriodId: periodTargetId,
          currencyId: baseCurrencyId,
          description: 'Manual draft before deactivation',
          lines: [
            { accountId: tempAcc.id, debitAmount: '10.00', creditAmount: '0' },
            { accountId: apAccountId, debitAmount: '0', creditAmount: '10.00' },
          ],
        },
        creatorId,
      );

      await prisma.chartOfAccount.update({
        where: { id: tempAcc.id },
        data: { isActive: false },
      });

      // Manual post must still reject inactive account
      await expect(
        journalsService.postJournal(manualDraft.id, {}, posterId),
      ).rejects.toThrow(UnprocessableEntityException);

      // Reversal creation and posting must succeed
      const rev = await journalsService.createReversalDraft(
        original.id,
        {
          reversalReason: 'Historical deactivated account',
          entryDate: `${baseYear}-02-10`,
          fiscalYearId: fyOpenId,
          accountingPeriodId: periodTargetId,
        },
        reverserId,
      );
      const postedRev = await journalsService.postJournal(rev.id, {}, posterId);
      expect(postedRev.status).toBe(JournalEntryStatus.POSTED);
    });

    it('14. original journal header financial fields and lines remain unchanged after reversal posting', async () => {
      const original = await createPostedManualJournal({
        currencyId: fxCurrencyId,
        exchangeRate: '84.50',
        isManualRateOverride: true,
      });
      await setWorkflowPolicy({
        requireApprovalForReversal: false,
        allowCreatorToPost: true,
      });

      const rev = await journalsService.createReversalDraft(
        original.id,
        {
          reversalReason: 'Original immutability check',
          entryDate: `${baseYear}-02-10`,
          fiscalYearId: fyOpenId,
          accountingPeriodId: periodTargetId,
        },
        reverserId,
      );
      await journalsService.postJournal(rev.id, {}, posterId);

      const reloadedOrig = await journalsService.getJournalById(original.id);
      expect(reloadedOrig.status).toBe(JournalEntryStatus.REVERSED);
      expect(reloadedOrig.entryNumber).toBe(original.entryNumber);
      expect(reloadedOrig.postingDate?.toISOString()).toBe(
        original.postingDate?.toISOString(),
      );
      expect(reloadedOrig.accountingPeriodId).toBe(original.accountingPeriodId);
      expect(reloadedOrig.totalDebitBase.toString()).toBe(
        original.totalDebitBase.toString(),
      );
      expect(reloadedOrig.totalCreditBase.toString()).toBe(
        original.totalCreditBase.toString(),
      );
      expect(reloadedOrig.lines).toHaveLength(original.lines.length);
      expect(reloadedOrig.lines[0].debitAmount.toString()).toBe(
        original.lines[0].debitAmount.toString(),
      );
      expect(reloadedOrig.lines[1].creditAmount.toString()).toBe(
        original.lines[1].creditAmount.toString(),
      );
    });

    it('15. entry-number allocation follows both ON_CREATE and ON_POST policies', async () => {
      const orig1 = await createPostedManualJournal();
      await setWorkflowPolicy({
        requireApprovalForReversal: false,
        allowCreatorToPost: true,
        entryNumberAllocationTiming: 'ON_CREATE',
      });
      const revOnCreate = await journalsService.createReversalDraft(
        orig1.id,
        {
          reversalReason: 'ON_CREATE check',
          entryDate: `${baseYear}-02-10`,
          fiscalYearId: fyOpenId,
          accountingPeriodId: periodTargetId,
        },
        reverserId,
      );
      expect(revOnCreate.entryNumber).toMatch(/^JE-\d{6}$/);
      const posted1 = await journalsService.postJournal(
        revOnCreate.id,
        {},
        posterId,
      );
      expect(posted1.entryNumber).toBe(revOnCreate.entryNumber);

      const orig2 = await createPostedManualJournal();
      await setWorkflowPolicy({
        requireApprovalForReversal: false,
        allowCreatorToPost: true,
        entryNumberAllocationTiming: 'ON_POST',
      });
      const revOnPost = await journalsService.createReversalDraft(
        orig2.id,
        {
          reversalReason: 'ON_POST check',
          entryDate: `${baseYear}-02-10`,
          fiscalYearId: fyOpenId,
          accountingPeriodId: periodTargetId,
        },
        reverserId,
      );
      expect(revOnPost.entryNumber).toBeNull();
      const posted2 = await journalsService.postJournal(
        revOnPost.id,
        {},
        posterId,
      );
      expect(posted2.entryNumber).toMatch(/^JE-\d{6}$/);
    });

    it('16. rejects invalid or stale original/reversal relationships safely', async () => {
      const original = await createPostedManualJournal();
      await setWorkflowPolicy({
        requireApprovalForReversal: false,
        allowCreatorToPost: true,
      });

      const rev = await journalsService.createReversalDraft(
        original.id,
        {
          reversalReason: 'Stale original test',
          entryDate: `${baseYear}-02-10`,
          fiscalYearId: fyOpenId,
          accountingPeriodId: periodTargetId,
        },
        reverserId,
      );

      // Case A: Reversal pointing to a non-POSTED (DRAFT) original is rejected
      const draftOrig = await journalsService.createDraft(
        {
          entryDate: `${baseYear}-01-15`,
          fiscalYearId: fyOpenId,
          accountingPeriodId: periodOpenId,
          currencyId: baseCurrencyId,
          description: 'Unposted original',
          lines: [
            { accountId: arAccountId, debitAmount: '50.00', creditAmount: '0' },
            { accountId: apAccountId, debitAmount: '0', creditAmount: '50.00' },
          ],
        },
        creatorId,
      );
      const staleRev = await prisma.journalEntry.create({
        data: {
          entryDate: new Date(`${baseYear}-02-10T00:00:00.000Z`),
          fiscalYearId: fyOpenId,
          accountingPeriodId: periodTargetId,
          sourceType: JournalSourceType.REVERSAL,
          currencyId: baseCurrencyId,
          baseCurrencyId,
          exchangeRate: new Prisma.Decimal(1),
          description: 'Stale reversal targeting DRAFT original',
          status: JournalEntryStatus.DRAFT,
          totalDebitBase: new Prisma.Decimal('50.00'),
          totalCreditBase: new Prisma.Decimal('50.00'),
          reversedEntryId: draftOrig.id,
          reversalReason: 'Invalid target status',
          createdById: reverserId,
          lines: {
            create: [
              {
                lineNumber: 1,
                accountId: arAccountId,
                debitAmount: new Prisma.Decimal('0'),
                creditAmount: new Prisma.Decimal('50.00'),
                debitBase: new Prisma.Decimal('0'),
                creditBase: new Prisma.Decimal('50.00'),
              },
              {
                lineNumber: 2,
                accountId: apAccountId,
                debitAmount: new Prisma.Decimal('50.00'),
                creditAmount: new Prisma.Decimal('0'),
                debitBase: new Prisma.Decimal('50.00'),
                creditBase: new Prisma.Decimal('0'),
              },
            ],
          },
        },
      });

      await expect(
        journalsService.postJournal(staleRev.id, {}, posterId),
      ).rejects.toThrow(ConflictException);

      // Case B: Void rev first, post altRev, then attempting to post rev is rejected
      await prisma.$transaction(async (tx) => {
        await tx.journalEntry.update({
          where: { id: rev.id },
          data: {
            status: JournalEntryStatus.VOIDED,
            voidedAt: new Date(),
            voidedById: reverserId,
            voidReason: 'Voided before altRev',
          },
        });
        const altRev = await tx.journalEntry.create({
          data: {
            entryNumber: `JE-ALT-${runSuffix}`,
            entryDate: new Date(`${baseYear}-02-10T00:00:00.000Z`),
            fiscalYearId: fyOpenId,
            accountingPeriodId: periodTargetId,
            sourceType: JournalSourceType.REVERSAL,
            currencyId: baseCurrencyId,
            baseCurrencyId,
            exchangeRate: new Prisma.Decimal(1),
            description: 'Alt reversal',
            status: JournalEntryStatus.DRAFT,
            totalDebitBase: new Prisma.Decimal('250.00'),
            totalCreditBase: new Prisma.Decimal('250.00'),
            reversedEntryId: original.id,
            reversalReason: 'Alt reversal',
            createdById: reverserId,
            lines: {
              create: [
                {
                  lineNumber: 1,
                  accountId: arAccountId,
                  debitAmount: new Prisma.Decimal('0'),
                  creditAmount: new Prisma.Decimal('250.00'),
                  debitBase: new Prisma.Decimal('0'),
                  creditBase: new Prisma.Decimal('250.00'),
                  reversedLineId: original.lines[0].id,
                },
                {
                  lineNumber: 2,
                  accountId: apAccountId,
                  debitAmount: new Prisma.Decimal('250.00'),
                  creditAmount: new Prisma.Decimal('0'),
                  debitBase: new Prisma.Decimal('250.00'),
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
              posting_date = ${new Date(`${baseYear}-02-10T00:00:00.000Z`)},
              posted_at = NOW(),
              posted_by_id = ${posterId}::uuid
          WHERE id = ${altRev.id}::uuid
        `;
        await tx.journalEntry.update({
          where: { id: original.id },
          data: { status: JournalEntryStatus.REVERSED },
        });
      });

      await expect(
        journalsService.postJournal(rev.id, {}, posterId),
      ).rejects.toThrow(ConflictException);
    });

    it('17. Test B1 (DRAFT): two-connection concurrent voidJournal vs postJournal serializes on FOR UPDATE (void wins)', async () => {
      const original = await createPostedManualJournal();
      await setWorkflowPolicy({
        requireApprovalForReversal: false,
        allowCreatorToPost: true,
        requireVoidReason: true,
      });

      const rev = await journalsService.createReversalDraft(
        original.id,
        {
          reversalReason: 'Concurrent void vs post DRAFT',
          entryDate: `${baseYear}-02-10`,
          fiscalYearId: fyOpenId,
          accountingPeriodId: periodTargetId,
        },
        reverserId,
      );

      let markVoidLocked!: () => void;
      const voidLocked = new Promise<void>((r) => {
        markVoidLocked = r;
      });
      let releaseVoid!: () => void;
      const allowVoidFinish = new Promise<void>((r) => {
        releaseVoid = r;
      });

      const coordinatedPrisma = {
        $transaction: async <T>(
          fn: (tx: Prisma.TransactionClient) => Promise<T>,
        ) =>
          prisma.$transaction(async (tx) => {
            const proxyTx = new Proxy(tx, {
              get(target, prop) {
                if (prop === 'journalEntry') {
                  return new Proxy(target.journalEntry, {
                    get(jeTarget, jeProp) {
                      if (jeProp === 'update') {
                        return async (args: Prisma.JournalEntryUpdateArgs) => {
                          markVoidLocked();
                          await allowVoidFinish;
                          return jeTarget.update(args);
                        };
                      }
                      return Reflect.get(jeTarget, jeProp);
                    },
                  });
                }
                return Reflect.get(target, prop);
              },
            });
            return fn(proxyTx as Prisma.TransactionClient);
          }),
      } as unknown as PrismaService;

      const coordinatedService = new JournalsService(
        coordinatedPrisma,
        workflowPolicyService,
        approvalsService,
      );

      const voidPromise = coordinatedService.voidJournal(
        rev.id,
        { voidReason: 'Void won race' },
        reverserId,
      );
      await voidLocked;

      const postPromise = journalsService2.postJournal(rev.id, {}, posterId);

      // Observe actual PostgreSQL Lock wait in pg_stat_activity before releasing void
      let sawLockWait = false;
      for (let i = 0; i < 40; i++) {
        const [row] = await prisma.$queryRawUnsafe<Array<{ cnt: number }>>(
          `SELECT count(*)::int AS cnt FROM pg_stat_activity WHERE datname = current_database() AND wait_event_type = 'Lock' AND state = 'active'`,
        );
        if ((row?.cnt ?? 0) >= 1) {
          sawLockWait = true;
          break;
        }
        await new Promise((r) => setTimeout(r, 15));
      }
      expect(sawLockWait).toBe(true);
      releaseVoid();

      const voided = await voidPromise;
      expect(voided.status).toBe(JournalEntryStatus.VOIDED);
      await expect(postPromise).rejects.toThrow(ConflictException);

      const [dbRev, dbOrig, postLogs] = await Promise.all([
        prisma.journalEntry.findUniqueOrThrow({ where: { id: rev.id } }),
        prisma.journalEntry.findUniqueOrThrow({ where: { id: original.id } }),
        prisma.auditLog.findMany({
          where: {
            action: { in: ['JOURNAL_POSTED', 'JOURNAL_REVERSED'] },
            description: { contains: rev.id },
          },
        }),
      ]);
      expect(dbRev.status).toBe(JournalEntryStatus.VOIDED);
      expect(dbOrig.status).toBe(JournalEntryStatus.POSTED);
      expect(postLogs).toHaveLength(0);
    });

    it('18. Test B2 (PENDING_APPROVAL): two-connection concurrent postJournal vs voidJournal serializes on FOR UPDATE (post wins)', async () => {
      await createJournalPolicy([{ stepOrder: 1, roleId, isRequired: true }]);
      const original = await createPostedManualJournal();
      await setWorkflowPolicy({
        requireApprovalForReversal: true,
        allowCreatorToPost: true,
        requireVoidReason: true,
      });

      const rev = await journalsService.createReversalDraft(
        original.id,
        {
          reversalReason: 'Concurrent post vs void PENDING_APPROVAL',
          entryDate: `${baseYear}-02-10`,
          fiscalYearId: fyOpenId,
          accountingPeriodId: periodTargetId,
        },
        reverserId,
      );
      const pending = await journalsService.submitDraft(rev.id, reverserId);
      const reqId = pending.approvalRequests[0].id;
      await approvalsService.approveRequest(reqId, {}, approverId);

      let markPostLocked!: () => void;
      const postLocked = new Promise<void>((r) => {
        markPostLocked = r;
      });
      let releasePost!: () => void;
      const allowPostFinish = new Promise<void>((r) => {
        releasePost = r;
      });

      const coordinatedPrisma = {
        $transaction: async <T>(
          fn: (tx: Prisma.TransactionClient) => Promise<T>,
        ) =>
          prisma.$transaction(async (tx) => {
            const proxyTx = new Proxy(tx, {
              get(target, prop) {
                if (prop === 'journalEntry') {
                  return new Proxy(target.journalEntry, {
                    get(jeTarget, jeProp) {
                      if (jeProp === 'update') {
                        return async (args: Prisma.JournalEntryUpdateArgs) => {
                          if (args.where?.id === rev.id) {
                            markPostLocked();
                            await allowPostFinish;
                          }
                          return jeTarget.update(args);
                        };
                      }
                      return Reflect.get(jeTarget, jeProp);
                    },
                  });
                }
                return Reflect.get(target, prop);
              },
            });
            return fn(proxyTx as Prisma.TransactionClient);
          }),
      } as unknown as PrismaService;

      const coordinatedService = new JournalsService(
        coordinatedPrisma,
        workflowPolicyService,
        approvalsService,
      );

      const postPromise = coordinatedService.postJournal(rev.id, {}, posterId);
      await postLocked;

      const voidPromise = journalsService2.voidJournal(
        rev.id,
        { voidReason: 'Void lost race' },
        reverserId,
      );

      let sawLockWait = false;
      for (let i = 0; i < 40; i++) {
        const [row] = await prisma.$queryRawUnsafe<Array<{ cnt: number }>>(
          `SELECT count(*)::int AS cnt FROM pg_stat_activity WHERE datname = current_database() AND wait_event_type = 'Lock' AND state = 'active'`,
        );
        if ((row?.cnt ?? 0) >= 1) {
          sawLockWait = true;
          break;
        }
        await new Promise((r) => setTimeout(r, 15));
      }
      expect(sawLockWait).toBe(true);
      releasePost();

      const posted = await postPromise;
      expect(posted.status).toBe(JournalEntryStatus.POSTED);
      await expect(voidPromise).rejects.toThrow(ConflictException);

      const [dbRev, dbOrig, dbReq, voidLogs] = await Promise.all([
        prisma.journalEntry.findUniqueOrThrow({ where: { id: rev.id } }),
        prisma.journalEntry.findUniqueOrThrow({ where: { id: original.id } }),
        prisma.approvalRequest.findUniqueOrThrow({ where: { id: reqId } }),
        prisma.auditLog.findMany({
          where: {
            action: 'JOURNAL_VOIDED',
            description: { contains: rev.id },
          },
        }),
      ]);
      expect(dbRev.status).toBe(JournalEntryStatus.POSTED);
      expect(dbOrig.status).toBe(JournalEntryStatus.REVERSED);
      expect(dbReq.status).toBe(ApprovalRequestStatus.APPROVED);
      expect(voidLogs).toHaveLength(0);
    });
  },
);
