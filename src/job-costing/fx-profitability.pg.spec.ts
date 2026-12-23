import {
  AccountType,
  ApBillStatus,
  ApprovalEntityType,
  ChargeCategory,
  JobApBillingStatus,
  JobArBillingStatus,
  JobClosureStatus,
  JournalEntryStatus,
  Prisma,
  PrismaClient,
  TransportMode,
} from '@prisma/client';
import { execFileSync } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import path from 'node:path';
import { ApBillsService } from '../ap-bills/ap-bills.service.js';
import { ApprovalPolicyService } from '../approvals/approval-policy.service.js';
import { ApprovalTargetHandlerRegistry } from '../approvals/approval-target-handler.registry.js';
import { ApprovalWorkflowPolicyService } from '../approvals/approval-workflow-policy.service.js';
import { ApprovalsService } from '../approvals/approvals.service.js';
import { ApBillApprovalTargetHandler } from '../approvals/handlers/ap-bill-approval.target-handler.js';
import { ArInvoicesService } from '../ar/ar-invoices.service.js';
import type { PrismaService } from '../database/prisma.service.js';
import { ExchangeRatesService } from '../exchange-rates/exchange-rates.service.js';
import { JobsService } from '../jobs/jobs.service.js';
import { JournalsService } from '../journals/journals.service.js';
import { JobCostingService } from './job-costing.service.js';

const testDbUrl = process.env.TEST_DATABASE_URL;
const ISOLATED_DB_PREFIX = 'freight_forwarding_erp_pg_5ib_test_';

function withSingleConnectionPool(urlString: string): string {
  const url = new URL(urlString);
  url.searchParams.set('connection_limit', '1');
  return url.toString();
}

describe('Manual FX Posting & Job Costing Base Conversion (Isolated PostgreSQL)', () => {
  let adminPrisma: PrismaClient;
  let prisma: PrismaClient;
  let isolatedDbName: string;
  let isolatedUrlString: string;

  let actorId: string;
  let approverId: string;
  let kwdId: string;
  let inrId: string;
  let fiscalYearId: string;
  let accountingPeriodId: string;
  let expenseAccountId: string;
  let revenueAccountId: string;
  let apControlAccountId: string;
  let arControlAccountId: string;
  let fxGainLossAccountId: string;
  let vendorId: string;
  let customerId: string;
  let frtChargeCodeId: string;
  let docChargeCodeId: string;
  let jobId: string;

  let apBillsService: ApBillsService;
  let arInvoicesService: ArInvoicesService;
  let jobsService: JobsService;
  let jobCostingService: JobCostingService;
  let approvalsService: ApprovalsService;

  beforeAll(async () => {
    if (!testDbUrl) {
      throw new Error(
        'TEST_DATABASE_URL is required to run fx-profitability.pg.spec.ts',
      );
    }

    const parsedUrl = new URL(testDbUrl);
    if (!['localhost', '127.0.0.1', '::1'].includes(parsedUrl.hostname)) {
      throw new Error(
        `Refusing to run PG tests against non-local host "${parsedUrl.hostname}"`,
      );
    }

    adminPrisma = new PrismaClient({
      datasources: { db: { url: withSingleConnectionPool(testDbUrl) } },
    });
    await adminPrisma.$connect();

    isolatedDbName = `${ISOLATED_DB_PREFIX}${randomUUID().replace(/-/g, '').slice(0, 12)}`;
    if (isolatedDbName === 'freight_forwarding_erp_test') {
      throw new Error('Isolated DB name must never equal dev database');
    }

    await adminPrisma.$executeRawUnsafe(`CREATE DATABASE "${isolatedDbName}"`);

    const isolatedUrl = new URL(testDbUrl);
    isolatedUrl.pathname = `/${isolatedDbName}`;
    isolatedUrlString = withSingleConnectionPool(isolatedUrl.toString());

    const backendDir = path.resolve(import.meta.dirname, '../..');
    execFileSync(
      process.execPath,
      [
        path.join(backendDir, 'node_modules/prisma/build/index.js'),
        'db',
        'push',
        '--skip-generate',
        '--schema',
        path.join(backendDir, 'prisma/schema.prisma'),
      ],
      {
        cwd: backendDir,
        env: { ...process.env, DATABASE_URL: isolatedUrlString },
        stdio: 'pipe',
      },
    );

    prisma = new PrismaClient({
      datasources: { db: { url: isolatedUrlString } },
    });
    await prisma.$connect();

    const [dbRow] = await prisma.$queryRawUnsafe<Array<{ db: string }>>(
      'SELECT current_database() AS db',
    );
    if (
      dbRow?.db !== isolatedDbName ||
      dbRow?.db === 'freight_forwarding_erp_test'
    ) {
      throw new Error(
        `Safety check failed: connected to "${dbRow?.db}", expected "${isolatedDbName}"`,
      );
    }

    await prisma.$executeRawUnsafe(
      'CREATE SEQUENCE IF NOT EXISTS seq_journal_entry_number START WITH 1 INCREMENT BY 1',
    );

    const prismaService = prisma as unknown as PrismaService;
    const policyService = new ApprovalPolicyService();
    const registry = new ApprovalTargetHandlerRegistry();
    registry.register(new ApBillApprovalTargetHandler());
    approvalsService = new ApprovalsService(
      prismaService,
      registry,
      policyService,
    );
    const workflowPolicy = new ApprovalWorkflowPolicyService();
    const journalsService = new JournalsService(
      prismaService,
      workflowPolicy,
      approvalsService,
    );
    const exchangeRatesService = new ExchangeRatesService(prismaService);

    apBillsService = new ApBillsService(
      prismaService,
      approvalsService,
      journalsService,
      workflowPolicy,
      exchangeRatesService,
    );
    arInvoicesService = new ArInvoicesService(prismaService);
    jobsService = new JobsService(prismaService, approvalsService);
    jobCostingService = new JobCostingService(prismaService);

    const suffix = randomUUID().slice(0, 6).toUpperCase();
    const [actor, approver] = await Promise.all([
      prisma.user.create({
        data: {
          email: `p5ib-actor-${suffix.toLowerCase()}@test.local`,
          passwordHash: 'test-hash',
          name: 'Phase 5IB Actor',
          isActive: true,
        },
      }),
      prisma.user.create({
        data: {
          email: `p5ib-appr-${suffix.toLowerCase()}@test.local`,
          passwordHash: 'test-hash',
          name: 'Phase 5IB Approver',
          isActive: true,
        },
      }),
    ]);
    actorId = actor.id;
    approverId = approver.id;

    const finRole = await prisma.role.create({
      data: { name: `P5IB_FIN_${suffix}`, description: '5IB Finance' },
    });
    const apprRole = await prisma.role.create({
      data: { name: `P5IB_APPR_${suffix}`, description: '5IB Approver' },
    });
    for (const name of [
      'jobs.read',
      'job_budget.read',
      'job_budget.create',
      'job_budget.update',
      'job_budget.delete',
      'job_budget.approve',
      'ap_bills.read',
      'ap_bills.create',
      'ap_bills.update',
      'ap_bills.submit',
      'ap_bills.post',
      'ar_invoices.read',
      'ar_invoices.create',
      'ar_invoices.submit',
      'ar_invoices.approve',
      'ar_invoices.post',
    ]) {
      const p = await prisma.permission.create({
        data: { name, description: name },
      });
      await prisma.rolePermission.create({
        data: { roleId: finRole.id, permissionId: p.id },
      });
    }
    await prisma.userRole.create({
      data: { userId: actorId, roleId: finRole.id },
    });
    await prisma.userRole.create({
      data: { userId: approverId, roleId: apprRole.id },
    });

    const [kwd, inr] = await Promise.all([
      prisma.currency.create({
        data: {
          code: 'KWD',
          name: 'Kuwaiti Dinar',
          decimalPlaces: 3,
          isBase: true,
          isActive: true,
        },
      }),
      prisma.currency.create({
        data: {
          code: 'INR',
          name: 'Indian Rupee',
          decimalPlaces: 2,
          isBase: false,
          isActive: true,
        },
      }),
    ]);
    kwdId = kwd.id;
    inrId = inr.id;

    const [expAcc, revAcc, apAcc, arAcc, fxAcc, reAcc] = await Promise.all([
      prisma.chartOfAccount.create({
        data: {
          accountCode: `5001-${suffix}`,
          name: 'Cost Expense',
          accountType: AccountType.EXPENSE,
          isPosting: true,
          isActive: true,
        },
      }),
      prisma.chartOfAccount.create({
        data: {
          accountCode: `4001-${suffix}`,
          name: 'Freight Revenue',
          accountType: AccountType.REVENUE,
          isPosting: true,
          isActive: true,
        },
      }),
      prisma.chartOfAccount.create({
        data: {
          accountCode: `2001-${suffix}`,
          name: 'AP Control',
          accountType: AccountType.LIABILITY,
          isPosting: true,
          isActive: true,
        },
      }),
      prisma.chartOfAccount.create({
        data: {
          accountCode: `1201-${suffix}`,
          name: 'AR Control',
          accountType: AccountType.ASSET,
          isPosting: true,
          isActive: true,
        },
      }),
      prisma.chartOfAccount.create({
        data: {
          accountCode: `4901-${suffix}`,
          name: 'FX Gain Loss',
          accountType: AccountType.REVENUE,
          isPosting: true,
          isActive: true,
        },
      }),
      prisma.chartOfAccount.create({
        data: {
          accountCode: `3101-${suffix}`,
          name: 'Retained Earnings',
          accountType: AccountType.EQUITY,
          isPosting: true,
          isActive: true,
        },
      }),
    ]);
    expenseAccountId = expAcc.id;
    revenueAccountId = revAcc.id;
    apControlAccountId = apAcc.id;
    arControlAccountId = arAcc.id;
    fxGainLossAccountId = fxAcc.id;

    await prisma.accountingConfig.create({
      data: {
        baseCurrencyId: kwdId,
        fiscalYearStartMonth: 1,
        arControlAccountId,
        apControlAccountId,
        fxGainLossAccountId,
        retainedEarningsAccountId: reAcc.id,
        isActive: true,
      },
    });

    const fy = await prisma.fiscalYear.create({
      data: {
        code: `FY26-${suffix}`,
        name: 'FY 2026',
        startDate: new Date('2026-01-01T00:00:00.000Z'),
        endDate: new Date('2026-12-31T23:59:59.999Z'),
        status: 'OPEN',
      },
    });
    fiscalYearId = fy.id;
    const period = await prisma.accountingPeriod.create({
      data: {
        fiscalYearId,
        periodCode: `2026-12-${suffix}`,
        name: 'Dec 2026',
        startDate: new Date('2026-12-01T00:00:00.000Z'),
        endDate: new Date('2026-12-31T23:59:59.999Z'),
        status: 'OPEN',
      },
    });
    accountingPeriodId = period.id;

    const apPolicy = await prisma.approvalPolicy.create({
      data: {
        code: `P5IB-AP-${suffix}`,
        name: 'AP Policy',
        entityType: ApprovalEntityType.AP_BILL,
        priority: 1,
        isActive: true,
      },
    });
    await prisma.approvalPolicyStep.create({
      data: {
        policyId: apPolicy.id,
        stepOrder: 1,
        roleId: apprRole.id,
        isRequired: true,
      },
    });

    const vendor = await prisma.vendor.create({
      data: {
        code: `V-${suffix}`,
        name: 'Carrier A',
        vendorType: 'CARRIER',
        isActive: true,
      },
    });
    vendorId = vendor.id;

    const [frtCc, docCc] = await Promise.all([
      prisma.chargeCode.create({
        data: {
          code: `FRT-${suffix}`,
          name: 'Freight',
          category: ChargeCategory.FREIGHT,
          costAccountId: expenseAccountId,
          revenueAccountId,
          isActive: true,
        },
      }),
      prisma.chargeCode.create({
        data: {
          code: `DOC-${suffix}`,
          name: 'Documentation',
          category: ChargeCategory.DOCUMENTATION,
          costAccountId: expenseAccountId,
          revenueAccountId,
          isActive: true,
        },
      }),
    ]);
    frtChargeCodeId = frtCc.id;
    docChargeCodeId = docCc.id;

    const customer = await prisma.customer.create({
      data: { code: `C-${suffix}`, name: 'Customer A', isActive: true },
    });
    customerId = customer.id;

    const enq = await prisma.salesEnquiry.create({
      data: {
        enquiryNo: `ENQ-${suffix}`,
        customerId,
        mode: TransportMode.SEA,
      },
    });
    const qt = await prisma.quotation.create({
      data: {
        quotationNo: `QT-${suffix}`,
        enquiryId: enq.id,
        customerId,
      },
    });
    const qv = await prisma.quotationVersion.create({
      data: {
        quotationId: qt.id,
        versionNo: 1,
        currencyId: inrId,
        exchangeRateSnapshot: 0.0036,
        subtotal: 2000,
        taxTotal: 0,
        totalAmount: 2000,
        validUntil: new Date('2027-01-01'),
      },
    });
    const bk = await prisma.booking.create({
      data: {
        bookingNo: `BK-${suffix}`,
        quotationVersionId: qv.id,
        customerId,
        mode: TransportMode.SEA,
      },
    });
    const job = await prisma.job.create({
      data: {
        jobNo: `JOB-${suffix}`,
        bookingId: bk.id,
        customerId,
        mode: TransportMode.SEA,
        currencyId: inrId,
        exchangeRateSnapshot: new Prisma.Decimal('0.0036'),
        budgetRevenueTotal: new Prisma.Decimal('0'),
        budgetCostTotal: new Prisma.Decimal('0'),
        apBillingStatus: JobApBillingStatus.PENDING,
        arBillingStatus: JobArBillingStatus.UNBILLED,
        closureStatus: JobClosureStatus.OPEN,
        createdById: actorId,
      },
    });
    jobId = job.id;
  }, 120000);

  afterAll(async () => {
    try {
      await prisma?.$disconnect();
    } catch {
      // Ignore disconnect errors during teardown
    } finally {
      try {
        if (
          adminPrisma &&
          isolatedDbName &&
          isolatedDbName.startsWith(ISOLATED_DB_PREFIX) &&
          isolatedDbName !== 'freight_forwarding_erp_test'
        ) {
          await adminPrisma.$executeRawUnsafe(
            `SELECT pg_terminate_backend(pid) FROM pg_stat_activity WHERE datname = '${isolatedDbName}' AND pid <> pg_backend_pid()`,
          );
          await adminPrisma.$executeRawUnsafe(
            `DROP DATABASE IF EXISTS "${isolatedDbName}"`,
          );
        }
      } finally {
        await adminPrisma?.$disconnect().catch(() => {});
      }
    }
  }, 60000);

  it(
    'posts manual-FX INR AP bill & AR invoice with empty exchange_rates table, converts Job Costing to KWD, and preserves historical snapshots after Master Data changes',
    async () => {
      // Confirm exchange_rates table is completely empty
      const rateCount = await prisma.exchangeRate.count();
      expect(rateCount).toBe(0);

      // 1. Add and approve Job Budget lines (INR 2,000 revenue, INR 1,400 cost at 0.0036) + 1 soft-deleted line
      const bl1 = await jobsService.addBudgetLine(
        jobId,
        {
          chargeCodeId: frtChargeCodeId,
          vendorId,
          quantity: 1,
          unitRate: 1000,
          budgetRevenue: 2000,
          currencyId: inrId,
          exchangeRateSnapshot: 0.0036,
        },
        actorId,
      );
      const bl2 = await jobsService.addBudgetLine(
        jobId,
        {
          chargeCodeId: docChargeCodeId,
          vendorId,
          quantity: 1,
          unitRate: 400,
          budgetRevenue: 0,
          currencyId: inrId,
          exchangeRateSnapshot: 0.0036,
        },
        actorId,
      );
      const deletedBl = await jobsService.addBudgetLine(
        jobId,
        {
          chargeCodeId: docChargeCodeId,
          vendorId,
          quantity: 1,
          unitRate: 500,
          budgetRevenue: 500,
          currencyId: inrId,
          exchangeRateSnapshot: 0.0036,
        },
        actorId,
      );
      await jobsService.deleteBudgetLine(jobId, deletedBl.id, actorId);
      await jobsService.approveBudgetLine(jobId, bl1.id, actorId);
      await jobsService.approveBudgetLine(jobId, bl2.id, actorId);

      // 2. Create, submit, approve, and post manual-FX AP Bill (INR 1,400 at 0.0036 -> KWD 5.040)
      const draftBill = await apBillsService.createDraft(
        {
          vendorId,
          vendorInvoiceNumber: 'VINV-5IB-001',
          invoiceDate: '2026-12-22',
          currencyId: inrId,
          exchangeRate: '0.0036',
          jobId,
          lines: [
            {
              chargeCodeId: frtChargeCodeId,
              expenseAccountId,
              jobId,
              jobBudgetLineId: bl1.id,
              description: 'Freight',
              quantity: '1',
              unitPrice: '1000.00',
            },
            {
              chargeCodeId: docChargeCodeId,
              expenseAccountId,
              jobId,
              jobBudgetLineId: bl2.id,
              description: 'Documentation',
              quantity: '1',
              unitPrice: '400.00',
            },
          ],
        },
        actorId,
      );
      expect(draftBill.fxRateSource).toBe('MANUAL');
      expect(new Prisma.Decimal(draftBill.subtotalBase).toFixed(3)).toBe(
        '5.040',
      );

      await apBillsService.submitDraft(draftBill.id, actorId);
      const apReq = await prisma.approvalRequest.findFirstOrThrow({
        where: { apBillId: draftBill.id },
      });
      await approvalsService.approveRequest(
        apReq.id,
        { comment: 'Approved' },
        approverId,
      );
      const postedBill = await apBillsService.postBill(
        draftBill.id,
        {
          fiscalYearId,
          accountingPeriodId,
          postingDate: '2026-12-22',
        },
        actorId,
      );
      expect(postedBill.status).toBe(ApBillStatus.POSTED);

      // 3. Create, submit, approve, and post manual-FX AR Invoice (INR 2,000 at 0.0036 -> KWD 7.200)
      const draftInv = await arInvoicesService.createDraft(
        {
          customerId,
          jobId,
          currencyId: inrId,
          exchangeRate: '0.0036',
          invoiceDate: '2026-12-22',
          lines: [
            {
              chargeCodeId: frtChargeCodeId,
              revenueAccountId,
              description: 'Freight Revenue',
              quantity: '1',
              unitPrice: '2000',
            },
          ],
        },
        actorId,
        ['Accounts Receivable Officer'],
      );
      await arInvoicesService.submitInvoice(draftInv.id, actorId);
      await arInvoicesService.approveInvoice(draftInv.id, approverId);
      const postedInv = await arInvoicesService.postInvoice(
        draftInv.id,
        actorId,
      );
      expect(postedInv.status).toBe('POSTED');

      // 4. Verify Job Costing profitability in KWD
      const profBefore = await jobCostingService.getAllJobProfitability();
      const rowBefore = profBefore.find((r) => r.jobId === jobId)!;
      expect(rowBefore.baseCurrencyCode).toBe('KWD');
      expect(rowBefore.budgetRevenue).toBe(2000);
      expect(rowBefore.budgetCost).toBe(1400);
      expect(rowBefore.budgetRevenueBase).toBe(7.2);
      expect(rowBefore.budgetCostBase).toBe(5.04);
      expect(rowBefore.budgetConversionIncomplete).toBe(false);
      expect(rowBefore.revenueBase).toBe(7.2);
      expect(rowBefore.directCostBase).toBe(5.04);
      expect(rowBefore.grossProfitBase).toBe(2.16);

      // 5. Insert a new Master Exchange Rate (0.0040) and confirm historical records stay unchanged
      await prisma.exchangeRate.create({
        data: {
          fromCurrencyId: inrId,
          toCurrencyId: kwdId,
          rate: new Prisma.Decimal('0.0040'),
          effectiveFrom: new Date('2026-12-01T00:00:00.000Z'),
          createdById: actorId,
        },
      });

      const profAfter = await jobCostingService.getAllJobProfitability();
      const rowAfter = profAfter.find((r) => r.jobId === jobId)!;
      expect(rowAfter.budgetRevenueBase).toBe(7.2);
      expect(rowAfter.budgetCostBase).toBe(5.04);
      expect(rowAfter.revenueBase).toBe(7.2);
      expect(rowAfter.directCostBase).toBe(5.04);
      expect(rowAfter.grossProfitBase).toBe(2.16);

      const apJournal = await prisma.journalEntry.findUniqueOrThrow({
        where: { id: postedBill.journalEntryId! },
      });
      expect(apJournal.status).toBe(JournalEntryStatus.POSTED);
      expect(new Prisma.Decimal(apJournal.exchangeRate).toFixed(6)).toBe(
        '0.003600',
      );
      expect(new Prisma.Decimal(apJournal.totalDebitBase).toFixed(3)).toBe(
        '5.040',
      );
      expect(new Prisma.Decimal(apJournal.totalCreditBase).toFixed(3)).toBe(
        '5.040',
      );
    },
    30000,
  );
});
