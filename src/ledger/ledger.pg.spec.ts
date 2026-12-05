import {
  NotFoundException,
  UnprocessableEntityException,
} from '@nestjs/common';
import {
  AccountType,
  ApprovalEntityType,
  ChargeCategory,
  JournalEntryStatus,
  JournalSourceType,
  Prisma,
  PrismaClient,
} from '@prisma/client';
import { randomUUID } from 'node:crypto';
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
import { JournalsService } from '../journals/journals.service.js';
import { LedgerDateBasis } from './dto/ledger-query-common.js';
import { LedgerService } from './ledger.service.js';

const testDbUrl = process.env.TEST_DATABASE_URL;

describe.skipIf(!testDbUrl)(
  'LedgerService PostgreSQL Integration (Phase 3A.6-B)',
  () => {
    let prisma: PrismaClient;
    let prisma2: PrismaClient;
    let ledgerService: LedgerService;
    let journalsService: JournalsService;
    let journalsService2: JournalsService;
    let approvalsService: ApprovalsService;
    let workflowPolicyService: ApprovalWorkflowPolicyService;

    let actorId: string;
    let baseCurrencyId: string;
    let baseDecimalPlaces = 2;
    let fxCurrencyId: string;
    let fxGainLossAccountId: string;

    let parentAccountId: string;
    let arAccountId: string;
    let revAccountId: string;
    let expAccountId: string;
    let inactiveHistAccountId: string;
    let zeroBalAccountId: string;

    let fy1Id: string;
    let fy2Id: string;
    let fy1JanId: string;
    let fy1FebId: string;
    let fy2JanId: string;
    let baseYear = 3600;

    let branchAId: string;
    let branchBId: string;
    let customerId: string;

    let createdAccountingConfigId: string | null = null;
    const createdPolicyIds: string[] = [];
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
      throw new Error(`Failed to allocate unused currency code for ${prefix}`);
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
          description: 'Ledger PG test policy',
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

    async function postManual(params: {
      entryDate: string;
      postingDate?: string;
      fiscalYearId: string;
      accountingPeriodId: string;
      branchId?: string;
      currencyId?: string;
      exchangeRate?: string;
      isManualRateOverride?: boolean;
      description: string;
      lines: Array<{
        accountId: string;
        description?: string;
        debitAmount: string;
        creditAmount: string;
        customerId?: string;
      }>;
    }) {
      const draft = await journalsService.createDraft(
        {
          entryDate: params.entryDate,
          fiscalYearId: params.fiscalYearId,
          accountingPeriodId: params.accountingPeriodId,
          branchId: params.branchId,
          currencyId: params.currencyId ?? baseCurrencyId,
          exchangeRate: params.exchangeRate,
          isManualRateOverride: params.isManualRateOverride,
          description: params.description,
          lines: params.lines,
        },
        actorId,
      );
      return journalsService.postJournal(
        draft.id,
        { postingDate: params.postingDate ?? params.entryDate },
        actorId,
      );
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
      ledgerService = new LedgerService(prisma as unknown as PrismaService);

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

      const user = await prisma.user.create({
        data: {
          name: 'Ledger Tester',
          email: `ldg-${runSuffix}@example.com`,
          passwordHash: 'h',
        },
      });
      actorId = user.id;

      const existingConfig = await prisma.accountingConfig.findFirst({
        where: { isActive: true },
        include: { baseCurrency: true },
      });
      if (existingConfig) {
        baseCurrencyId = existingConfig.baseCurrencyId;
        baseDecimalPlaces = existingConfig.baseCurrency.decimalPlaces;
        if (existingConfig.fxGainLossAccountId) {
          fxGainLossAccountId = existingConfig.fxGainLossAccountId;
        } else {
          const fxAcc = await prisma.chartOfAccount.create({
            data: {
              accountCode: `LDG-FX-${runSuffix}`,
              name: 'LDG FX Gain/Loss',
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
          baseDecimalPlaces = existingBase.decimalPlaces;
        } else {
          const bcCode = await allocateUnusedCurrencyCode('LB');
          const bc = await prisma.currency.create({
            data: {
              code: bcCode,
              name: `LDG Base ${runSuffix}`,
              decimalPlaces: 2,
              isBase: true,
              isActive: true,
            },
          });
          baseCurrencyId = bc.id;
          baseDecimalPlaces = bc.decimalPlaces;
        }
        const fxAcc = await prisma.chartOfAccount.create({
          data: {
            accountCode: `LDG-FX-${runSuffix}`,
            name: 'LDG FX Gain/Loss',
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

      const fxCode = await allocateUnusedCurrencyCode('LF');
      const fxCur = await prisma.currency.create({
        data: {
          code: fxCode,
          name: `LDG FX ${runSuffix}`,
          decimalPlaces: 2,
          isBase: false,
          isActive: true,
        },
      });
      fxCurrencyId = fxCur.id;

      const parentAcc = await prisma.chartOfAccount.create({
        data: {
          accountCode: `LDG-PAR-${runSuffix}`,
          name: 'LDG Parent Asset',
          accountType: AccountType.ASSET,
          isPosting: false,
          isActive: true,
        },
      });
      parentAccountId = parentAcc.id;

      const [ar, rev, exp, inact, zero] = await Promise.all([
        prisma.chartOfAccount.create({
          data: {
            accountCode: `LDG-AR-${runSuffix}`,
            name: 'LDG AR',
            accountType: AccountType.ASSET,
            parentId: parentAccountId,
            isPosting: true,
            isActive: true,
          },
        }),
        prisma.chartOfAccount.create({
          data: {
            accountCode: `LDG-REV-${runSuffix}`,
            name: 'LDG Revenue',
            accountType: AccountType.REVENUE,
            isPosting: true,
            isActive: true,
          },
        }),
        prisma.chartOfAccount.create({
          data: {
            accountCode: `LDG-EXP-${runSuffix}`,
            name: 'LDG Expense',
            accountType: AccountType.EXPENSE,
            isPosting: true,
            isActive: true,
          },
        }),
        prisma.chartOfAccount.create({
          data: {
            accountCode: `LDG-INACT-${runSuffix}`,
            name: 'LDG Inactive Historical',
            accountType: AccountType.EXPENSE,
            isPosting: true,
            isActive: true,
          },
        }),
        prisma.chartOfAccount.create({
          data: {
            accountCode: `LDG-ZERO-${runSuffix}`,
            name: 'LDG Zero Balance',
            accountType: AccountType.ASSET,
            isPosting: true,
            isActive: true,
          },
        }),
      ]);
      arAccountId = ar.id;
      revAccountId = rev.id;
      expAccountId = exp.id;
      inactiveHistAccountId = inact.id;
      zeroBalAccountId = zero.id;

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
        `SELECT GREATEST(COALESCE(MAX(EXTRACT(YEAR FROM end_date))::int, 3600), 3600) + 1 AS next_year FROM fiscal_years`,
      );
      baseYear = Number(maxFyRow?.next_year ?? 3601);
      if (!Number.isInteger(baseYear) || baseYear + 1 > 9999) {
        throw new Error(`Invalid computed baseYear=${baseYear}`);
      }

      const fy1 = await prisma.fiscalYear.create({
        data: {
          code: `LDGFY1-${baseYear}-${runSuffix}`,
          name: `LDG FY1 ${baseYear}`,
          startDate: new Date(`${baseYear}-01-01T00:00:00.000Z`),
          endDate: new Date(`${baseYear}-12-31T00:00:00.000Z`),
          status: 'OPEN',
        },
      });
      fy1Id = fy1.id;

      const fy2 = await prisma.fiscalYear.create({
        data: {
          code: `LDGFY2-${baseYear + 1}-${runSuffix}`,
          name: `LDG FY2 ${baseYear + 1}`,
          startDate: new Date(`${baseYear + 1}-01-01T00:00:00.000Z`),
          endDate: new Date(`${baseYear + 1}-12-31T00:00:00.000Z`),
          status: 'OPEN',
        },
      });
      fy2Id = fy2.id;

      const [p1Jan, p1Feb, p2Jan] = await Promise.all([
        prisma.accountingPeriod.create({
          data: {
            fiscalYearId: fy1Id,
            periodCode: `LDGP1-${baseYear}-${runSuffix}`,
            name: 'Jan',
            startDate: new Date(`${baseYear}-01-01T00:00:00.000Z`),
            endDate: new Date(`${baseYear}-01-31T00:00:00.000Z`),
            status: 'OPEN',
          },
        }),
        prisma.accountingPeriod.create({
          data: {
            fiscalYearId: fy1Id,
            periodCode: `LDGP2-${baseYear}-${runSuffix}`,
            name: 'Feb',
            startDate: new Date(`${baseYear}-02-01T00:00:00.000Z`),
            endDate: new Date(`${baseYear}-02-28T00:00:00.000Z`),
            status: 'OPEN',
          },
        }),
        prisma.accountingPeriod.create({
          data: {
            fiscalYearId: fy2Id,
            periodCode: `LDGP3-${baseYear + 1}-${runSuffix}`,
            name: 'Jan Next',
            startDate: new Date(`${baseYear + 1}-01-01T00:00:00.000Z`),
            endDate: new Date(`${baseYear + 1}-01-31T00:00:00.000Z`),
            status: 'OPEN',
          },
        }),
      ]);
      fy1JanId = p1Jan.id;
      fy1FebId = p1Feb.id;
      fy2JanId = p2Jan.id;

      const [brA, brB, cust] = await Promise.all([
        prisma.branch.create({
          data: {
            code: `LBA-${runSuffix}`,
            name: `Branch A ${runSuffix}`,
            isActive: true,
          },
        }),
        prisma.branch.create({
          data: {
            code: `LBB-${runSuffix}`,
            name: `Branch B ${runSuffix}`,
            isActive: true,
          },
        }),
        prisma.customer.create({
          data: {
            code: `LCU-${runSuffix}`,
            name: `Customer ${runSuffix}`,
            isActive: true,
          },
        }),
      ]);
      branchAId = brA.id;
      branchBId = brB.id;
      customerId = cust.id;

      // Seed controlled ledger history for reporting tests
      await setWorkflowPolicy({
        requireApprovalForManualPost: false,
        requireApprovalForReversal: false,
        allowCreatorToPost: true,
        allowManualFxOverride: true,
        entryNumberAllocationTiming: 'ON_POST',
      });

      // 1) FY1 Jan (202x-01-10): Multi-line AR debit (40 + 60) vs REV credit (100) on Branch A
      await postManual({
        entryDate: `${baseYear}-01-10`,
        postingDate: `${baseYear}-01-10`,
        fiscalYearId: fy1Id,
        accountingPeriodId: fy1JanId,
        branchId: branchAId,
        description: 'Jan multi-line invoice',
        lines: [
          {
            accountId: arAccountId,
            description: 'AR part 1',
            debitAmount: '40.00',
            creditAmount: '0',
            customerId,
          },
          {
            accountId: arAccountId,
            description: 'AR part 2',
            debitAmount: '60.00',
            creditAmount: '0',
            customerId,
          },
          {
            accountId: revAccountId,
            description: 'Revenue',
            debitAmount: '0',
            creditAmount: '100.00',
          },
        ],
      });

      // 2) FY1 Jan (entryDate Jan 15, postingDate Jan 20): Original journal later REVERSED in Feb
      const origJanToReverse = await postManual({
        entryDate: `${baseYear}-01-15`,
        postingDate: `${baseYear}-01-20`,
        fiscalYearId: fy1Id,
        accountingPeriodId: fy1JanId,
        branchId: branchBId,
        description: 'Jan entry reversed in Feb',
        lines: [
          {
            accountId: arAccountId,
            description: 'AR to reverse',
            debitAmount: '75.00',
            creditAmount: '0',
          },
          {
            accountId: revAccountId,
            description: 'Rev to reverse',
            debitAmount: '0',
            creditAmount: '75.00',
          },
        ],
      });

      // Reverse it in FY1 Feb (postingDate Feb 05) -> orig becomes REVERSED, reversal POSTED
      const revDraft = await journalsService.createReversalDraft(
        origJanToReverse.id,
        {
          reversalReason: 'Cross-period reversal',
          entryDate: `${baseYear}-02-05`,
          fiscalYearId: fy1Id,
          accountingPeriodId: fy1FebId,
        },
        actorId,
      );
      await journalsService.postJournal(
        revDraft.id,
        { postingDate: `${baseYear}-02-05` },
        actorId,
      );

      // 3) FY1 Feb (202x-02-05, same postingDate as reversal): Historical inactive account expense (30.00)
      await postManual({
        entryDate: `${baseYear}-02-05`,
        postingDate: `${baseYear}-02-05`,
        fiscalYearId: fy1Id,
        accountingPeriodId: fy1FebId,
        branchId: branchAId,
        description: 'Historical expense before deactivation',
        lines: [
          {
            accountId: inactiveHistAccountId,
            description: 'Old expense',
            debitAmount: '30.00',
            creditAmount: '0',
          },
          {
            accountId: arAccountId,
            description: 'AR credit',
            debitAmount: '0',
            creditAmount: '30.00',
          },
        ],
      });
      await prisma.chartOfAccount.update({
        where: { id: inactiveHistAccountId },
        data: { isActive: false },
      });

      // 4) FY2 Jan: FX journal with rounding adjustment (10.01 + 10.01 vs 20.02 @ 1.335)
      await postManual({
        entryDate: `${baseYear + 1}-01-12`,
        postingDate: `${baseYear + 1}-01-12`,
        fiscalYearId: fy2Id,
        accountingPeriodId: fy2JanId,
        branchId: branchAId,
        currencyId: fxCurrencyId,
        exchangeRate: '1.335',
        isManualRateOverride: true,
        description: 'FY2 FX with rounding',
        lines: [
          { accountId: expAccountId, debitAmount: '10.01', creditAmount: '0' },
          { accountId: expAccountId, debitAmount: '10.01', creditAmount: '0' },
          { accountId: arAccountId, debitAmount: '0', creditAmount: '20.02' },
        ],
      });

      // 5) Excluded statuses: DRAFT and VOIDED journals (must NEVER appear in reports)
      const draftOnly = await journalsService.createDraft(
        {
          entryDate: `${baseYear}-01-12`,
          fiscalYearId: fy1Id,
          accountingPeriodId: fy1JanId,
          currencyId: baseCurrencyId,
          description: 'Unposted DRAFT excluded',
          lines: [
            { accountId: arAccountId, debitAmount: '999.00', creditAmount: '0' },
            { accountId: revAccountId, debitAmount: '0', creditAmount: '999.00' },
          ],
        },
        actorId,
      );
      const toVoid = await journalsService.createDraft(
        {
          entryDate: `${baseYear}-01-12`,
          fiscalYearId: fy1Id,
          accountingPeriodId: fy1JanId,
          currencyId: baseCurrencyId,
          description: 'VOIDED excluded',
          lines: [
            { accountId: arAccountId, debitAmount: '888.00', creditAmount: '0' },
            { accountId: revAccountId, debitAmount: '0', creditAmount: '888.00' },
          ],
        },
        actorId,
      );
      await journalsService.voidJournal(
        toVoid.id,
        { voidReason: 'Excluded from ledger' },
        actorId,
      );
      expect(draftOnly.status).toBe(JournalEntryStatus.DRAFT);
    });

    afterAll(async () => {
      try {
        if (createdPolicyIds.length > 0) {
          await prisma.approvalPolicy.updateMany({
            where: { id: { in: createdPolicyIds } },
            data: { isActive: false },
          });
        }
        if (preExistingActivePolicyIds.length > 0) {
          await prisma.approvalPolicy.updateMany({
            where: { id: { in: preExistingActivePolicyIds } },
            data: { isActive: true },
          });
        }
        await restoreWorkflowPolicy();
        if (createdAccountingConfigId) {
          await prisma.accountingConfig
            .deleteMany({ where: { id: createdAccountingConfigId } })
            .catch(() => {});
        }
      } finally {
        await Promise.all([prisma.$disconnect(), prisma2.$disconnect()]);
      }
    });

    it('1. General Ledger returns multi-line entries, deterministic order, cross-page running balances, dimensions, FX, and excludes DRAFT/VOIDED', async () => {
      // All-history GL for AR account (has 7 qualifying lines:
      // Jan10: +40, +60 -> 100
      // Jan20 (REVERSED orig): +75 -> 175
      // Feb05 (POSTED reversal): -75 -> 100
      // Feb05 (expense): -30 -> 70
      // FY2 Jan12 (FX 20.02 * 1.335 = 26.73): -26.73 -> 43.27)
      const fmt = (n: string) => new Prisma.Decimal(n).toFixed(baseDecimalPlaces);

      const page1 = await ledgerService.getGeneralLedger({
        accountId: arAccountId,
        page: 1,
        pageSize: 3,
      });
      expect(page1.pagination).toEqual({
        page: 1,
        pageSize: 3,
        total: 6,
        totalPages: 2,
      });
      expect(page1.openingBalanceBase).toBe(fmt('0'));
      expect(page1.closingBalanceBase).toBe(fmt('43.27'));
      expect(page1.rows.map((r) => r.runningBalanceBase)).toEqual([
        fmt('40'),
        fmt('100'),
        fmt('175'),
      ]);
      expect(page1.rows[0].customer?.id).toBe(customerId);
      expect(page1.rows[0].branch?.id).toBe(branchAId);
      expect(page1.rows[2].journalStatus).toBe('REVERSED');

      const page2 = await ledgerService.getGeneralLedger({
        accountId: arAccountId,
        page: 2,
        pageSize: 3,
      });
      expect(page2.rows.map((r) => r.runningBalanceBase)).toEqual([
        fmt('100'),
        fmt('70'),
        fmt('43.27'),
      ]);
      expect(page2.rows[0].sourceType).toBe(JournalSourceType.REVERSAL);
      expect(page2.rows[2].currency.id).toBe(fxCurrencyId);
      expect(page2.rows[2].creditAmount).toBe('20.02');
      expect(page2.rows[2].creditBase).toBe(fmt('26.73'));
    });

    it('2. General Ledger supports dateBasis=ENTRY_DATE, branchId, sourceType, and displays rounding-adjustment lines', async () => {
      const fmt = (n: string) => new Prisma.Decimal(n).toFixed(baseDecimalPlaces);

      // ENTRY_DATE range Jan 10..Jan 16 includes Jan 10 (+100) and Jan 15 entry (+75, even though postingDate is Jan 20)
      const byEntryDate = await ledgerService.getGeneralLedger({
        accountId: arAccountId,
        fromDate: `${baseYear}-01-10`,
        toDate: `${baseYear}-01-16`,
        dateBasis: LedgerDateBasis.ENTRY_DATE,
      });
      expect(byEntryDate.rows).toHaveLength(3);
      expect(byEntryDate.closingBalanceBase).toBe(fmt('175'));

      // POSTING_DATE range Jan 10..Jan 16 includes ONLY Jan 10 (+100)
      const byPostDate = await ledgerService.getGeneralLedger({
        accountId: arAccountId,
        fromDate: `${baseYear}-01-10`,
        toDate: `${baseYear}-01-16`,
        dateBasis: LedgerDateBasis.POSTING_DATE,
      });
      expect(byPostDate.rows).toHaveLength(2);
      expect(byPostDate.closingBalanceBase).toBe(fmt('100'));

      // Branch B filter returns only the reversed Jan 20 / Feb 05 pair -> nets to 0
      const branchB = await ledgerService.getGeneralLedger({
        accountId: arAccountId,
        branchId: branchBId,
      });
      expect(branchB.rows).toHaveLength(2);
      expect(branchB.closingBalanceBase).toBe(fmt('0'));

      // sourceType=REVERSAL filter
      const revOnly = await ledgerService.getGeneralLedger({
        accountId: arAccountId,
        sourceType: JournalSourceType.REVERSAL,
      });
      expect(revOnly.rows).toHaveLength(1);
      expect(revOnly.rows[0].creditBase).toBe(fmt('75'));

      // Rounding adjustment line visible on fxGainLossAccountId
      const fxGl = await ledgerService.getGeneralLedger({
        accountId: fxGainLossAccountId,
        fiscalYearId: fy2Id,
      });
      expect(fxGl.rows.some((r) => r.isRoundingAdjustment)).toBe(true);
    });

    it('3. Cross-period reversal keeps original in Jan and reversal in Feb, and opening balances accumulate across periods & fiscal years', async () => {
      const fmt = (n: string) => new Prisma.Decimal(n).toFixed(baseDecimalPlaces);

      // Jan activity for Revenue: -100 (active) and -75 (REVERSED original) = -175
      const janRev = await ledgerService.getAccountActivity(revAccountId, {
        accountingPeriodId: fy1JanId,
      });
      expect(janRev.openingBalanceBase).toBe(fmt('0'));
      expect(janRev.totalCreditBase).toBe(fmt('175'));
      expect(janRev.closingBalanceBase).toBe(fmt('-175'));
      expect(janRev.transactionCount).toBe(2);

      // Feb activity for Revenue: opening -175, debit +75 (reversal), closing -100
      const febRev = await ledgerService.getAccountActivity(revAccountId, {
        accountingPeriodId: fy1FebId,
      });
      expect(febRev.openingBalanceBase).toBe(fmt('-175'));
      expect(febRev.totalDebitBase).toBe(fmt('75'));
      expect(febRev.totalCreditBase).toBe(fmt('0'));
      expect(febRev.closingBalanceBase).toBe(fmt('-100'));
      expect(febRev.transactionCount).toBe(1);

      // FY2 Jan: Revenue is NOT auto-reset at fiscal year boundary -> opening -100
      const fy2Rev = await ledgerService.getAccountActivity(revAccountId, {
        fiscalYearId: fy2Id,
      });
      expect(fy2Rev.openingBalanceBase).toBe(fmt('-100'));
      expect(fy2Rev.closingBalanceBase).toBe(fmt('-100'));

      // AccountActivity matches GeneralLedger totals for AR in FY1 Feb
      const febArAct = await ledgerService.getAccountActivity(arAccountId, {
        accountingPeriodId: fy1FebId,
      });
      const febArGl = await ledgerService.getGeneralLedger({
        accountId: arAccountId,
        accountingPeriodId: fy1FebId,
      });
      expect(febArAct.openingBalanceBase).toBe(febArGl.openingBalanceBase);
      expect(febArAct.totalDebitBase).toBe(febArGl.totalDebitBase);
      expect(febArAct.totalCreditBase).toBe(febArGl.totalCreditBase);
      expect(febArAct.closingBalanceBase).toBe(febArGl.closingBalanceBase);
      expect(febArAct.transactionCount).toBe(febArGl.pagination.total);
    });

    it('4. Trial Balance reconciles opening, period, and closing totals, excludes parent accounts, and respects includeZeroBalances / includeInactive', async () => {
      const tbFeb = await ledgerService.getTrialBalance({
        fiscalYearId: fy1Id,
        accountingPeriodId: fy1FebId,
        includeZeroBalances: false,
        includeInactive: true,
      });

      expect(tbFeb.totals.openingDebitBase).toBe(tbFeb.totals.openingCreditBase);
      expect(tbFeb.totals.periodDebitBase).toBe(tbFeb.totals.periodCreditBase);
      expect(tbFeb.totals.closingDebitBase).toBe(tbFeb.totals.closingCreditBase);

      // Parent (non-posting) account must NEVER appear
      expect(
        tbFeb.rows.find((r) => r.accountId === parentAccountId),
      ).toBeUndefined();
      // Inactive historical account with Feb movement DOES appear
      const inactRow = tbFeb.rows.find(
        (r) => r.accountId === inactiveHistAccountId,
      );
      expect(inactRow).toBeDefined();
      expect(inactRow!.isActive).toBe(false);
      expect(inactRow!.hasActivity).toBe(true);
      // Zero-balance account excluded when includeZeroBalances=false
      expect(
        tbFeb.rows.find((r) => r.accountId === zeroBalAccountId),
      ).toBeUndefined();

      const tbWithZero = await ledgerService.getTrialBalance({
        fiscalYearId: fy1Id,
        accountingPeriodId: fy1FebId,
        includeZeroBalances: true,
        includeInactive: false,
      });
      expect(
        tbWithZero.rows.find((r) => r.accountId === zeroBalAccountId),
      ).toBeDefined();
      expect(
        tbWithZero.rows.find((r) => r.accountId === inactiveHistAccountId),
      ).toBeUndefined();
    });

    it('5. Rejects mismatched fiscalYearId/accountingPeriodId and unknown IDs cleanly', async () => {
      await expect(
        ledgerService.getTrialBalance({
          fiscalYearId: fy2Id,
          accountingPeriodId: fy1JanId,
        }),
      ).rejects.toThrow(UnprocessableEntityException);

      await expect(
        ledgerService.getGeneralLedger({ accountId: randomUUID() }),
      ).rejects.toThrow(NotFoundException);

      await expect(
        ledgerService.getAccountActivity(randomUUID(), {}),
      ).rejects.toThrow(NotFoundException);
    });

    it('6. RepeatableRead snapshot isolates report queries from a concurrent posting on a second connection', async () => {
      const beforeAct = await ledgerService.getAccountActivity(arAccountId, {
        accountingPeriodId: fy2JanId,
      });

      let markSnapshotStarted!: () => void;
      const snapshotStarted = new Promise<void>((r) => {
        markSnapshotStarted = r;
      });
      let releaseReport!: () => void;
      const allowReportContinue = new Promise<void>((r) => {
        releaseReport = r;
      });

      // Wrap prisma.$transaction so getGeneralLedger opens its RepeatableRead snapshot,
      // runs the opening balance query, pauses while prisma2 posts a new journal in fy2JanId,
      // and then runs count + paginated movement inside the SAME snapshot.
      const coordinatedPrisma = {
        $transaction: async <T>(
          fn: (tx: Prisma.TransactionClient) => Promise<T>,
          opts?: { isolationLevel?: Prisma.TransactionIsolationLevel },
        ) =>
          prisma.$transaction(async (tx) => {
            let queryCount = 0;
            const proxyTx = new Proxy(tx, {
              get(target, prop) {
                if (prop === '$queryRaw') {
                  return async (...args: unknown[]) => {
                    queryCount += 1;
                    const res = await (
                      target.$queryRaw as (...a: unknown[]) => Promise<unknown>
                    )(...args);
                    if (queryCount === 1) {
                      markSnapshotStarted();
                      await allowReportContinue;
                    }
                    return res;
                  };
                }
                return Reflect.get(target, prop);
              },
            });
            return fn(proxyTx as Prisma.TransactionClient);
          }, opts),
      } as unknown as PrismaService;

      const coordinatedLedger = new LedgerService(coordinatedPrisma);
      const glPromise = coordinatedLedger.getGeneralLedger({
        accountId: arAccountId,
        accountingPeriodId: fy2JanId,
      });

      await snapshotStarted;

      // Second connection creates & posts a new journal in fy2JanId while RepeatableRead snapshot is open
      const draft2 = await journalsService2.createDraft(
        {
          entryDate: `${baseYear + 1}-01-20`,
          fiscalYearId: fy2Id,
          accountingPeriodId: fy2JanId,
          currencyId: baseCurrencyId,
          description: 'Concurrent post during RepeatableRead report',
          lines: [
            { accountId: arAccountId, debitAmount: '50.00', creditAmount: '0' },
            { accountId: revAccountId, debitAmount: '0', creditAmount: '50.00' },
          ],
        },
        actorId,
      );
      await journalsService2.postJournal(
        draft2.id,
        { postingDate: `${baseYear + 1}-01-20` },
        actorId,
      );

      releaseReport();
      const glSnapshot = await glPromise;

      // Snapshot must match pre-concurrent-post state consistently across opening, movement, and count
      expect(glSnapshot.openingBalanceBase).toBe(beforeAct.openingBalanceBase);
      expect(glSnapshot.totalDebitBase).toBe(beforeAct.totalDebitBase);
      expect(glSnapshot.totalCreditBase).toBe(beforeAct.totalCreditBase);
      expect(glSnapshot.pagination.total).toBe(beforeAct.transactionCount);

      // A fresh query after commit sees the new 50.00 entry
      const afterAct = await ledgerService.getAccountActivity(arAccountId, {
        accountingPeriodId: fy2JanId,
      });
      expect(afterAct.transactionCount).toBe(beforeAct.transactionCount + 1);
    });

    it('7. EXPLAIN (ANALYZE, BUFFERS) verifies General Ledger and Trial Balance queries execute cleanly', async () => {
      const glExplain = await prisma.$queryRawUnsafe<
        Array<{ 'QUERY PLAN': string }>
      >(
        `EXPLAIN (ANALYZE, BUFFERS)
         SELECT jel.id, je.posting_date, jel.debit_base, jel.credit_base
         FROM journal_entry_lines jel
         INNER JOIN journal_entries je ON je.id = jel.journal_entry_id
         WHERE jel.account_id = $1::uuid
           AND je.status IN ('POSTED'::"JournalEntryStatus", 'REVERSED'::"JournalEntryStatus")
           AND je.posting_date >= $2::date
           AND je.posting_date <= $3::date
         ORDER BY je.posting_date ASC, je.posted_at ASC, je.entry_number ASC, je.id ASC, jel.line_number ASC`,
        arAccountId,
        `${baseYear}-01-01`,
        `${baseYear}-12-31`,
      );
      expect(glExplain.length).toBeGreaterThan(0);

      const tbExplain = await prisma.$queryRawUnsafe<
        Array<{ 'QUERY PLAN': string }>
      >(
        `EXPLAIN (ANALYZE, BUFFERS)
         SELECT coa.id, COALESCE(SUM(jel.debit_base), 0) AS debit_base
         FROM chart_of_accounts coa
         LEFT JOIN journal_entry_lines jel ON jel.account_id = coa.id
         LEFT JOIN journal_entries je ON je.id = jel.journal_entry_id
           AND je.status IN ('POSTED'::"JournalEntryStatus", 'REVERSED'::"JournalEntryStatus")
         WHERE coa.is_posting = true
         GROUP BY coa.id`,
      );
      expect(tbExplain.length).toBeGreaterThan(0);
    });

    it('8. Correction A: deterministic outer ordering and pagination across identical posting dates & repeated runs', async () => {
      const sameDateAcc = await prisma.chartOfAccount.create({
        data: {
          accountCode: `LDG-ORD-${runSuffix}`,
          name: 'LDG Same Date Ordering',
          accountType: AccountType.ASSET,
          isPosting: true,
          isActive: true,
        },
      });
      const offsetAcc = await prisma.chartOfAccount.create({
        data: {
          accountCode: `LDG-ORD-OFF-${runSuffix}`,
          name: 'LDG Ordering Offset',
          accountType: AccountType.REVENUE,
          isPosting: true,
          isActive: true,
        },
      });

      const fmt = (n: string) => new Prisma.Decimal(n).toFixed(baseDecimalPlaces);

      // Post 3 journals on the exact same postingDate, one with 2 lines hitting sameDateAcc
      await postManual({
        entryDate: `${baseYear}-01-25`,
        postingDate: `${baseYear}-01-25`,
        fiscalYearId: fy1Id,
        accountingPeriodId: fy1JanId,
        description: 'Same-date J1 (2 lines)',
        lines: [
          { accountId: sameDateAcc.id, description: 'J1 L1', debitAmount: '10.00', creditAmount: '0' },
          { accountId: sameDateAcc.id, description: 'J1 L2', debitAmount: '20.00', creditAmount: '0' },
          { accountId: offsetAcc.id, debitAmount: '0', creditAmount: '30.00' },
        ],
      });
      await postManual({
        entryDate: `${baseYear}-01-25`,
        postingDate: `${baseYear}-01-25`,
        fiscalYearId: fy1Id,
        accountingPeriodId: fy1JanId,
        description: 'Same-date J2',
        lines: [
          { accountId: sameDateAcc.id, description: 'J2 L1', debitAmount: '30.00', creditAmount: '0' },
          { accountId: offsetAcc.id, debitAmount: '0', creditAmount: '30.00' },
        ],
      });
      await postManual({
        entryDate: `${baseYear}-01-25`,
        postingDate: `${baseYear}-01-25`,
        fiscalYearId: fy1Id,
        accountingPeriodId: fy1JanId,
        description: 'Same-date J3',
        lines: [
          { accountId: sameDateAcc.id, description: 'J3 L1', debitAmount: '40.00', creditAmount: '0' },
          { accountId: offsetAcc.id, debitAmount: '0', creditAmount: '40.00' },
        ],
      });

      const p1a = await ledgerService.getGeneralLedger({
        accountId: sameDateAcc.id,
        page: 1,
        pageSize: 2,
      });
      const p1b = await ledgerService.getGeneralLedger({
        accountId: sameDateAcc.id,
        page: 1,
        pageSize: 2,
      });
      const p2 = await ledgerService.getGeneralLedger({
        accountId: sameDateAcc.id,
        page: 2,
        pageSize: 2,
      });

      expect(p1a.rows.map((r) => r.lineId)).toEqual(p1b.rows.map((r) => r.lineId));
      expect(p1a.rows.map((r) => r.lineDescription)).toEqual(['J1 L1', 'J1 L2']);
      expect(p1a.rows.map((r) => r.runningBalanceBase)).toEqual([fmt('10'), fmt('30')]);
      expect(p2.rows.map((r) => r.lineDescription)).toEqual(['J2 L1', 'J3 L1']);
      expect(p2.rows.map((r) => r.runningBalanceBase)).toEqual([fmt('60'), fmt('100')]);
    });

    it('9. Correction B: fiscal-year and accounting-period partial-date resolution & boundary validation', async () => {
      const fmt = (n: string) => new Prisma.Decimal(n).toFixed(baseDecimalPlaces);

      // 1. Period supplied with only fromDate (defaults toDate to period.endDate)
      const pFromOnly = await ledgerService.getAccountActivity(arAccountId, {
        accountingPeriodId: fy1JanId,
        fromDate: `${baseYear}-01-15`,
      });
      expect(pFromOnly.effectiveFromDate).toBe(`${baseYear}-01-15`);
      expect(pFromOnly.effectiveToDate).toBe(`${baseYear}-01-31`);
      expect(pFromOnly.openingBalanceBase).toBe(fmt('100'));
      expect(pFromOnly.totalDebitBase).toBe(fmt('75'));

      // 2. Period supplied with only toDate (defaults fromDate to period.startDate)
      const pToOnly = await ledgerService.getAccountActivity(arAccountId, {
        accountingPeriodId: fy1JanId,
        toDate: `${baseYear}-01-15`,
      });
      expect(pToOnly.effectiveFromDate).toBe(`${baseYear}-01-01`);
      expect(pToOnly.effectiveToDate).toBe(`${baseYear}-01-15`);
      expect(pToOnly.openingBalanceBase).toBe(fmt('0'));
      expect(pToOnly.totalDebitBase).toBe(fmt('100'));

      // 3. Period supplied without explicit dates
      const pNoDates = await ledgerService.getAccountActivity(arAccountId, {
        accountingPeriodId: fy1FebId,
      });
      expect(pNoDates.effectiveFromDate).toBe(`${baseYear}-02-01`);
      expect(pNoDates.effectiveToDate).toBe(`${baseYear}-02-28`);
      expect(pNoDates.openingBalanceBase).toBe(fmt('175'));

      // 4. Explicit dates inside period boundaries
      const pInside = await ledgerService.getGeneralLedger({
        accountId: arAccountId,
        accountingPeriodId: fy1JanId,
        fromDate: `${baseYear}-01-10`,
        toDate: `${baseYear}-01-20`,
      });
      expect(pInside.effectiveFromDate).toBe(`${baseYear}-01-10`);
      expect(pInside.effectiveToDate).toBe(`${baseYear}-01-20`);
      expect(pInside.closingBalanceBase).toBe(fmt('175'));

      // 5. Explicit fromDate before period start -> rejected
      await expect(
        ledgerService.getGeneralLedger({
          accountId: arAccountId,
          accountingPeriodId: fy1FebId,
          fromDate: `${baseYear}-01-31`,
        }),
      ).rejects.toThrow(UnprocessableEntityException);

      // 6. Explicit toDate after period end -> rejected
      await expect(
        ledgerService.getGeneralLedger({
          accountId: arAccountId,
          accountingPeriodId: fy1JanId,
          toDate: `${baseYear}-02-01`,
        }),
      ).rejects.toThrow(UnprocessableEntityException);

      // 7. Fiscal year supplied with only fromDate
      const fyFromOnly = await ledgerService.getAccountActivity(arAccountId, {
        fiscalYearId: fy1Id,
        fromDate: `${baseYear}-02-01`,
      });
      expect(fyFromOnly.effectiveFromDate).toBe(`${baseYear}-02-01`);
      expect(fyFromOnly.effectiveToDate).toBe(`${baseYear}-12-31`);
      expect(fyFromOnly.openingBalanceBase).toBe(fmt('175'));

      // 8. Fiscal year supplied with only toDate
      const fyToOnly = await ledgerService.getAccountActivity(arAccountId, {
        fiscalYearId: fy1Id,
        toDate: `${baseYear}-01-31`,
      });
      expect(fyToOnly.effectiveFromDate).toBe(`${baseYear}-01-01`);
      expect(fyToOnly.effectiveToDate).toBe(`${baseYear}-01-31`);
      expect(fyToOnly.openingBalanceBase).toBe(fmt('0'));
      expect(fyToOnly.totalDebitBase).toBe(fmt('175'));

      // 9. Fiscal year supplied without explicit dates (including prior-year opening balance on FY2)
      const fy2NoDates = await ledgerService.getAccountActivity(arAccountId, {
        fiscalYearId: fy2Id,
      });
      expect(fy2NoDates.effectiveFromDate).toBe(`${baseYear + 1}-01-01`);
      expect(fy2NoDates.effectiveToDate).toBe(`${baseYear + 1}-12-31`);
      expect(fy2NoDates.openingBalanceBase).toBe(fmt('70'));

      // 10. Explicit dates outside fiscal-year boundaries -> rejected
      await expect(
        ledgerService.getTrialBalance({
          fiscalYearId: fy2Id,
          fromDate: `${baseYear}-12-31`,
        }),
      ).rejects.toThrow(UnprocessableEntityException);
      await expect(
        ledgerService.getTrialBalance({
          fiscalYearId: fy1Id,
          toDate: `${baseYear + 1}-01-01`,
        }),
      ).rejects.toThrow(UnprocessableEntityException);

      // 11. Period and fiscal year supplied together with matching ownership
      const matching = await ledgerService.getTrialBalance({
        fiscalYearId: fy1Id,
        accountingPeriodId: fy1JanId,
      });
      expect(matching.effectiveFromDate).toBe(`${baseYear}-01-01`);
      expect(matching.effectiveToDate).toBe(`${baseYear}-01-31`);

      // 12. Period and fiscal year supplied together with mismatched ownership -> rejected
      await expect(
        ledgerService.getTrialBalance({
          fiscalYearId: fy2Id,
          accountingPeriodId: fy1JanId,
        }),
      ).rejects.toThrow(UnprocessableEntityException);
    });

    it('10. Correction C1: General Ledger filters by jobId, vendorId, taxTypeId, and chargeCodeId without duplicating totals', async () => {
      const dimAcc = await prisma.chartOfAccount.create({
        data: {
          accountCode: `LDG-DIM-${runSuffix}`,
          name: 'LDG Dimension Account',
          accountType: AccountType.EXPENSE,
          isPosting: true,
          isActive: true,
        },
      });
      const dimOffAcc = await prisma.chartOfAccount.create({
        data: {
          accountCode: `LDG-DIM-OFF-${runSuffix}`,
          name: 'LDG Dimension Offset',
          accountType: AccountType.LIABILITY,
          isPosting: true,
          isActive: true,
        },
      });

      const [vendor, taxType, chargeCode, enquiry] = await Promise.all([
        prisma.vendor.create({
          data: { code: `LVD-${runSuffix}`, name: `Vendor ${runSuffix}` },
        }),
        prisma.taxType.create({
          data: {
            code: `LTX-${runSuffix}`,
            name: `Tax ${runSuffix}`,
            percentage: new Prisma.Decimal('5.000'),
          },
        }),
        prisma.chargeCode.create({
          data: {
            code: `LCC-${runSuffix}`,
            name: `Charge ${runSuffix}`,
            category: ChargeCategory.FREIGHT,
          },
        }),
        prisma.salesEnquiry.create({
          data: {
            enquiryNo: `LENQ-${runSuffix}`,
            customerId,
            mode: 'SEA',
          },
        }),
      ]);

      const qt = await prisma.quotation.create({
        data: {
          quotationNo: `LQT-${runSuffix}`,
          customerId,
          enquiryId: enquiry.id,
        },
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
          validUntil: new Date(`${baseYear + 2}-01-01T00:00:00.000Z`),
        },
      });
      const bkg = await prisma.booking.create({
        data: {
          bookingNo: `LBK-${runSuffix}`,
          quotationVersionId: qv.id,
          customerId,
          mode: 'SEA',
        },
      });
      const job = await prisma.job.create({
        data: {
          jobNo: `LJB-${runSuffix}`,
          bookingId: bkg.id,
          customerId,
          mode: 'SEA',
          currencyId: baseCurrencyId,
          exchangeRateSnapshot: 1,
          budgetRevenueTotal: 100,
          budgetCostTotal: 50,
        },
      });

      const fmt = (n: string) => new Prisma.Decimal(n).toFixed(baseDecimalPlaces);

      // Opening line before Jan 10 (with all 4 dimensions) + movement line on Jan 15 (matching) + non-matching line on Jan 16
      const dOpen = await journalsService.createDraft(
        {
          entryDate: `${baseYear}-01-05`,
          fiscalYearId: fy1Id,
          accountingPeriodId: fy1JanId,
          currencyId: baseCurrencyId,
          description: 'Dim opening',
          lines: [
            {
              accountId: dimAcc.id,
              debitAmount: '15.00',
              creditAmount: '0',
              jobId: job.id,
              vendorId: vendor.id,
              taxTypeId: taxType.id,
              chargeCodeId: chargeCode.id,
            },
            { accountId: dimOffAcc.id, debitAmount: '0', creditAmount: '15.00' },
          ],
        },
        actorId,
      );
      await journalsService.postJournal(dOpen.id, {}, actorId);

      const dMatch = await journalsService.createDraft(
        {
          entryDate: `${baseYear}-01-15`,
          fiscalYearId: fy1Id,
          accountingPeriodId: fy1JanId,
          currencyId: baseCurrencyId,
          description: 'Dim matching movement',
          lines: [
            {
              accountId: dimAcc.id,
              debitAmount: '25.00',
              creditAmount: '0',
              jobId: job.id,
              vendorId: vendor.id,
              taxTypeId: taxType.id,
              chargeCodeId: chargeCode.id,
            },
            { accountId: dimOffAcc.id, debitAmount: '0', creditAmount: '25.00' },
          ],
        },
        actorId,
      );
      await journalsService.postJournal(dMatch.id, {}, actorId);

      const dOther = await journalsService.createDraft(
        {
          entryDate: `${baseYear}-01-16`,
          fiscalYearId: fy1Id,
          accountingPeriodId: fy1JanId,
          currencyId: baseCurrencyId,
          description: 'Dim non-matching movement',
          lines: [
            { accountId: dimAcc.id, debitAmount: '90.00', creditAmount: '0' },
            { accountId: dimOffAcc.id, debitAmount: '0', creditAmount: '90.00' },
          ],
        },
        actorId,
      );
      await journalsService.postJournal(dOther.id, {}, actorId);

      for (const filter of [
        { jobId: job.id },
        { vendorId: vendor.id },
        { taxTypeId: taxType.id },
        { chargeCodeId: chargeCode.id },
      ]) {
        const res = await ledgerService.getGeneralLedger({
          accountId: dimAcc.id,
          fromDate: `${baseYear}-01-10`,
          toDate: `${baseYear}-01-31`,
          ...filter,
        });
        expect(res.openingBalanceBase).toBe(fmt('15'));
        expect(res.totalDebitBase).toBe(fmt('25'));
        expect(res.closingBalanceBase).toBe(fmt('40'));
        expect(res.rows).toHaveLength(1);
        expect(res.rows[0].runningBalanceBase).toBe(fmt('40'));
        expect(res.rows[0].job?.id).toBe(job.id);
        expect(res.rows[0].vendor?.id).toBe(vendor.id);
        expect(res.rows[0].taxType?.id).toBe(taxType.id);
        expect(res.rows[0].chargeCode?.id).toBe(chargeCode.id);
      }
    });

    it('11. Correction C2: excludes PENDING_APPROVAL journals from General Ledger, Trial Balance, and Account Activity', async () => {
      const role = await prisma.role.create({
        data: { name: `LDG_APPR_${runSuffix}`, description: 'Ledger Approver' },
      });
      const approver = await prisma.user.create({
        data: {
          name: 'Ledger Approver',
          email: `ldg-ap-${runSuffix}@example.com`,
          passwordHash: 'h',
        },
      });
      await prisma.userRole.create({ data: { userId: approver.id, roleId: role.id } });
      const policy = await prisma.approvalPolicy.create({
        data: {
          code: `LDG-POL-${runSuffix}`,
          name: `Ledger Policy ${runSuffix}`,
          entityType: ApprovalEntityType.JOURNAL_ENTRY,
          currencyId: null,
          priority: 1,
          isActive: true,
          steps: { create: [{ stepOrder: 1, roleId: role.id, isRequired: true }] },
        },
      });
      createdPolicyIds.push(policy.id);

      const pendingAcc = await prisma.chartOfAccount.create({
        data: {
          accountCode: `LDG-PEND-${runSuffix}`,
          name: 'LDG Pending Excluded',
          accountType: AccountType.ASSET,
          isPosting: true,
          isActive: true,
        },
      });
      const pendingOffAcc = await prisma.chartOfAccount.create({
        data: {
          accountCode: `LDG-PEND-OFF-${runSuffix}`,
          name: 'LDG Pending Offset',
          accountType: AccountType.REVENUE,
          isPosting: true,
          isActive: true,
        },
      });

      await setWorkflowPolicy({ requireApprovalForManualPost: true });
      const draft = await journalsService.createDraft(
        {
          entryDate: `${baseYear}-01-18`,
          fiscalYearId: fy1Id,
          accountingPeriodId: fy1JanId,
          currencyId: baseCurrencyId,
          description: 'Pending approval excluded',
          lines: [
            { accountId: pendingAcc.id, debitAmount: '555.00', creditAmount: '0' },
            { accountId: pendingOffAcc.id, debitAmount: '0', creditAmount: '555.00' },
          ],
        },
        actorId,
      );
      const submitted = await journalsService.submitDraft(draft.id, actorId);
      expect(submitted.status).toBe(JournalEntryStatus.PENDING_APPROVAL);

      const fmt = (n: string) => new Prisma.Decimal(n).toFixed(baseDecimalPlaces);

      const gl = await ledgerService.getGeneralLedger({ accountId: pendingAcc.id });
      expect(gl.rows).toHaveLength(0);
      expect(gl.closingBalanceBase).toBe(fmt('0'));

      const act = await ledgerService.getAccountActivity(pendingAcc.id, {});
      expect(act.transactionCount).toBe(0);
      expect(act.closingBalanceBase).toBe(fmt('0'));

      const tb = await ledgerService.getTrialBalance({ includeZeroBalances: false });
      expect(tb.rows.find((r) => r.accountId === pendingAcc.id)).toBeUndefined();
    });
  },
);
