import {
  AccountType,
  ApBillStatus,
  ApprovalEntityType,
  ArInvoiceStatus,
  BookingStatus,
  ChargeCategory,
  JobBudgetLineApprovalStatus,
  JobBudgetLineSource,
  Prisma,
  PrismaClient,
  QuotationStatus,
  QuotationVersionStatus,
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
import { JobCostingService } from '../job-costing/job-costing.service.js';
import { JobsService } from '../jobs/jobs.service.js';
import { JournalsService } from '../journals/journals.service.js';
import { BookingsService } from './bookings.service.js';

const testDbUrl = process.env.TEST_DATABASE_URL;
const ISOLATED_DB_PREFIX = 'freight_forwarding_erp_pg_5jh_test_';

function validateBaseTestDatabaseUrl(rawUrl: string | undefined): URL {
  if (!rawUrl) {
    throw new Error(
      'TEST_DATABASE_URL is required to run carrier-charges-e2e.pg.spec.ts',
    );
  }
  const parsed = new URL(rawUrl);
  if (!['localhost', '127.0.0.1', '::1'].includes(parsed.hostname)) {
    throw new Error(
      `Refusing to run PG tests against non-local host "${parsed.hostname}"`,
    );
  }
  const baseDbName = parsed.pathname.replace(/^\//, '').toLowerCase();
  if (
    !baseDbName ||
    baseDbName.includes('uat') ||
    baseDbName.includes('production') ||
    baseDbName.includes('prod') ||
    baseDbName === 'freight_forwarding_erp_test'
  ) {
    throw new Error(
      `Refusing to use unsafe base database "${baseDbName}" in TEST_DATABASE_URL`,
    );
  }
  return parsed;
}

function withSingleConnectionPool(urlString: string): string {
  const url = new URL(urlString);
  url.searchParams.set('connection_limit', '1');
  return url.toString();
}

describe('Phase 5J-H-C: Quotation -> Booking -> Job -> AR Import -> AP Allocation -> Job Costing (Isolated PostgreSQL)', () => {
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
  let customerId: string;
  let vendorId: string;
  let revenueAccountId: string;
  let expenseAccountId: string;
  let arControlAccountId: string;
  let apControlAccountId: string;
  let frtChargeCodeId: string;
  let docChargeCodeId: string;
  let hndChargeCodeId: string;

  let bookingsService: BookingsService;
  let jobsService: JobsService;
  let arInvoicesService: ArInvoicesService;
  let apBillsService: ApBillsService;
  let approvalsService: ApprovalsService;
  let jobCostingService: JobCostingService;

  beforeAll(async () => {
    const parsedBaseUrl = validateBaseTestDatabaseUrl(testDbUrl);
    adminPrisma = new PrismaClient({
      datasources: {
        db: { url: withSingleConnectionPool(parsedBaseUrl.toString()) },
      },
    });
    await adminPrisma.$connect();

    isolatedDbName = `${ISOLATED_DB_PREFIX}${randomUUID().replace(/-/g, '').slice(0, 12)}`;
    if (
      isolatedDbName === 'freight_forwarding_erp_test' ||
      isolatedDbName.includes('uat') ||
      isolatedDbName.includes('prod')
    ) {
      throw new Error(`Invalid isolated DB name "${isolatedDbName}"`);
    }

    await adminPrisma.$executeRawUnsafe(`CREATE DATABASE "${isolatedDbName}"`);

    const isolatedUrl = new URL(parsedBaseUrl.toString());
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
    if (dbRow?.db !== isolatedDbName) {
      throw new Error(
        `Safety check failed: connected to "${dbRow?.db}", expected "${isolatedDbName}"`,
      );
    }
    console.log(`[carrier-charges-e2e] Temporary DB verified: ${isolatedDbName}`);

    await prisma.$executeRawUnsafe(
      'CREATE SEQUENCE IF NOT EXISTS booking_no_seq START WITH 1 INCREMENT BY 1',
    );
    await prisma.$executeRawUnsafe(
      'CREATE SEQUENCE IF NOT EXISTS seq_journal_entry_number START WITH 1 INCREMENT BY 1',
    );
    await prisma.$executeRawUnsafe(
      'CREATE SEQUENCE IF NOT EXISTS job_no_seq START WITH 1 INCREMENT BY 1',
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

    bookingsService = new BookingsService(prismaService);
    jobsService = new JobsService(prismaService, approvalsService);
    arInvoicesService = new ArInvoicesService(prismaService);
    apBillsService = new ApBillsService(
      prismaService,
      approvalsService,
      journalsService,
      workflowPolicy,
      exchangeRatesService,
    );
    jobCostingService = new JobCostingService(prismaService);

    const suffix = randomUUID().slice(0, 6).toUpperCase();
    const [actor, approver] = await Promise.all([
      prisma.user.create({
        data: {
          email: `p5jh-actor-${suffix.toLowerCase()}@test.local`,
          passwordHash: 'test-hash',
          name: 'Phase 5JH Actor',
          isActive: true,
        },
      }),
      prisma.user.create({
        data: {
          email: `p5jh-appr-${suffix.toLowerCase()}@test.local`,
          passwordHash: 'test-hash',
          name: 'Phase 5JH Approver',
          isActive: true,
        },
      }),
    ]);
    actorId = actor.id;
    approverId = approver.id;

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

    const fy = await prisma.fiscalYear.create({
      data: {
        code: `FY-${suffix}`,
        name: `FY ${suffix}`,
        startDate: new Date('2026-01-01'),
        endDate: new Date('2026-12-31'),
        status: 'OPEN',
      },
    });
    fiscalYearId = fy.id;
    const period = await prisma.accountingPeriod.create({
      data: {
        fiscalYearId: fy.id,
        periodCode: `2026-12-${suffix}`,
        name: 'Dec 2026',
        startDate: new Date('2026-12-01'),
        endDate: new Date('2026-12-31'),
        status: 'OPEN',
      },
    });
    accountingPeriodId = period.id;

    const [revAcc, expAcc, arAcc, apAcc] = await Promise.all([
      prisma.chartOfAccount.create({
        data: {
          accountCode: `7000-${suffix}`,
          name: 'Freight Revenue',
          accountType: AccountType.REVENUE,
          isPosting: true,
          isActive: true,
        },
      }),
      prisma.chartOfAccount.create({
        data: {
          accountCode: `6000-${suffix}`,
          name: 'Freight Cost',
          accountType: AccountType.EXPENSE,
          isPosting: true,
          isActive: true,
        },
      }),
      prisma.chartOfAccount.create({
        data: {
          accountCode: `1200-${suffix}`,
          name: 'AR Control',
          accountType: AccountType.ASSET,
          isPosting: true,
          isActive: true,
        },
      }),
      prisma.chartOfAccount.create({
        data: {
          accountCode: `2100-${suffix}`,
          name: 'AP Control',
          accountType: AccountType.LIABILITY,
          isPosting: true,
          isActive: true,
        },
      }),
    ]);
    revenueAccountId = revAcc.id;
    expenseAccountId = expAcc.id;
    arControlAccountId = arAcc.id;
    apControlAccountId = apAcc.id;

    await prisma.accountingConfig.create({
      data: {
        baseCurrencyId: kwdId,
        arControlAccountId,
        apControlAccountId,
        isActive: true,
      },
    });

    const approverRole = await prisma.role.create({
      data: {
        name: `FINANCE_APPROVER_${suffix}`,
        description: 'Finance approver for isolated test',
      },
    });
    await prisma.userRole.create({
      data: {
        userId: approverId,
        roleId: approverRole.id,
      },
    });
    const apPolicy = await prisma.approvalPolicy.create({
      data: {
        code: `AP-POL-${suffix}`,
        name: 'AP Bill Policy',
        entityType: ApprovalEntityType.AP_BILL,
        isActive: true,
      },
    });
    await prisma.approvalPolicyStep.create({
      data: {
        policyId: apPolicy.id,
        stepOrder: 1,
        roleId: approverRole.id,
      },
    });

    const [cust, vend, frt, doc, hnd] = await Promise.all([
      prisma.customer.create({
        data: {
          code: `CUST-${suffix}`,
          name: 'Test Customer',
          isActive: true,
        },
      }),
      prisma.vendor.create({
        data: {
          code: `VEN-${suffix}`,
          name: 'Test Vendor',
          isActive: true,
        },
      }),
      prisma.chargeCode.create({
        data: {
          code: 'FRT',
          name: 'Freight',
          category: ChargeCategory.FREIGHT,
          revenueAccountId,
          costAccountId: expenseAccountId,
          isActive: true,
        },
      }),
      prisma.chargeCode.create({
        data: {
          code: 'DOC',
          name: 'Documentation',
          category: ChargeCategory.DOCUMENTATION,
          revenueAccountId,
          costAccountId: expenseAccountId,
          isActive: true,
        },
      }),
      prisma.chargeCode.create({
        data: {
          code: 'HND',
          name: 'Handling',
          category: ChargeCategory.HANDLING,
          revenueAccountId,
          costAccountId: expenseAccountId,
          isActive: true,
        },
      }),
    ]);
    customerId = cust.id;
    vendorId = vend.id;
    frtChargeCodeId = frt.id;
    docChargeCodeId = doc.id;
    hndChargeCodeId = hnd.id;
  }, 120_000);

  afterAll(async () => {
    if (prisma) {
      await prisma.$disconnect();
    }
    if (adminPrisma && isolatedDbName) {
      await adminPrisma.$executeRawUnsafe(
        `SELECT pg_terminate_backend(pid) FROM pg_stat_activity WHERE datname = '${isolatedDbName}' AND pid <> pg_backend_pid()`,
      );
      await adminPrisma.$executeRawUnsafe(
        `DROP DATABASE IF EXISTS "${isolatedDbName}"`,
      );
      await adminPrisma.$disconnect();
    }
  });

  it('snapshots locked approved Carrier Charges, filters AR billable lines, posts AP/AR, separates OPS-03, and keeps Job Costing accurate', async () => {
    const enquiry = await prisma.salesEnquiry.create({
      data: {
        enquiryNo: `ENQ-${randomUUID().slice(0, 8)}`,
        customerId,
        mode: TransportMode.SEA,
        createdById: actorId,
      },
    });

    // Quotation with header-only Carrier Charges INR 2,000 on approved v1,
    // while mutable header courierCharges is later changed to INR 3,500.
    const quotation = await prisma.quotation.create({
      data: {
        quotationNo: `QTN-${randomUUID().slice(0, 8)}`,
        enquiryId: enquiry.id,
        customerId,
        courierCharges: new Prisma.Decimal('3500'),
        status: QuotationStatus.APPROVED,
        createdById: actorId,
      },
    });

    const approvedVersion = await prisma.quotationVersion.create({
      data: {
        quotationId: quotation.id,
        versionNo: 1,
        currencyId: inrId,
        exchangeRateSnapshot: new Prisma.Decimal('0.332223'),
        subtotal: new Prisma.Decimal('2000'),
        taxTotal: new Prisma.Decimal('0'),
        totalAmount: new Prisma.Decimal('2000'),
        validUntil: new Date('2027-01-05'),
        status: QuotationVersionStatus.APPROVED,
        isLocked: true,
        createdById: actorId,
      },
    });

    await prisma.quotation.update({
      where: { id: quotation.id },
      data: {
        currentVersionId: approvedVersion.id,
        approvedVersionId: approvedVersion.id,
      },
    });

    const booking = await prisma.booking.create({
      data: {
        bookingNo: `BKG-${randomUUID().slice(0, 8)}`,
        quotationVersionId: approvedVersion.id,
        customerId,
        mode: TransportMode.SEA,
        status: BookingStatus.PENDING_CONFIRMATION,
        createdById: actorId,
      },
    });

    const confirmed = await bookingsService.confirmBooking(booking.id, actorId);
    expect(confirmed.status).toBe(BookingStatus.CONFIRMED);
    expect(confirmed.job).toBeTruthy();

    const jobId = confirmed.job!.id;
    const dbJob = await prisma.job.findUniqueOrThrow({ where: { id: jobId } });
    expect(Number(dbJob.quotationCarrierCharges)).toBe(2000);
    expect(dbJob.currencyId).toBe(inrId);
    expect(Number(dbJob.exchangeRateSnapshot)).toBeCloseTo(0.332223, 6);

    const initialBudgetLines = await prisma.jobBudgetLine.findMany({
      where: { jobId },
    });
    expect(initialBudgetLines).toHaveLength(0);

    // Create Job Budget Lines: FRT Revenue, FRT Cost Only, DOC Negative, HND Draft, DOC Deleted
    const [, costOnlyLine] = await Promise.all([
      prisma.jobBudgetLine.create({
        data: {
          jobId,
          chargeCodeId: frtChargeCodeId,
          quantity: new Prisma.Decimal('1'),
          unitRate: new Prisma.Decimal('1000'),
          budgetRevenue: new Prisma.Decimal('1000'),
          budgetCost: new Prisma.Decimal('0'),
          currencyId: inrId,
          exchangeRateSnapshot: new Prisma.Decimal('0.332223'),
          source: JobBudgetLineSource.MANUAL,
          approvalStatus: JobBudgetLineApprovalStatus.APPROVED,
          createdById: actorId,
        },
      }),
      prisma.jobBudgetLine.create({
        data: {
          jobId,
          chargeCodeId: frtChargeCodeId,
          vendorId,
          quantity: new Prisma.Decimal('1'),
          unitRate: new Prisma.Decimal('1000'),
          budgetRevenue: new Prisma.Decimal('0'),
          budgetCost: new Prisma.Decimal('1000'),
          currencyId: inrId,
          exchangeRateSnapshot: new Prisma.Decimal('0.0036'),
          source: JobBudgetLineSource.MANUAL,
          approvalStatus: JobBudgetLineApprovalStatus.APPROVED,
          createdById: actorId,
        },
      }),
      prisma.jobBudgetLine.create({
        data: {
          jobId,
          chargeCodeId: docChargeCodeId,
          quantity: new Prisma.Decimal('1'),
          unitRate: new Prisma.Decimal('-100'),
          budgetRevenue: new Prisma.Decimal('-100'),
          budgetCost: new Prisma.Decimal('0'),
          currencyId: inrId,
          exchangeRateSnapshot: new Prisma.Decimal('0.332223'),
          source: JobBudgetLineSource.MANUAL,
          approvalStatus: JobBudgetLineApprovalStatus.APPROVED,
          createdById: actorId,
        },
      }),
      prisma.jobBudgetLine.create({
        data: {
          jobId,
          chargeCodeId: hndChargeCodeId,
          quantity: new Prisma.Decimal('1'),
          unitRate: new Prisma.Decimal('500'),
          budgetRevenue: new Prisma.Decimal('500'),
          budgetCost: new Prisma.Decimal('0'),
          currencyId: inrId,
          exchangeRateSnapshot: new Prisma.Decimal('0.332223'),
          source: JobBudgetLineSource.MANUAL,
          approvalStatus: JobBudgetLineApprovalStatus.DRAFT,
          createdById: actorId,
        },
      }),
      prisma.jobBudgetLine.create({
        data: {
          jobId,
          chargeCodeId: docChargeCodeId,
          quantity: new Prisma.Decimal('1'),
          unitRate: new Prisma.Decimal('500'),
          budgetRevenue: new Prisma.Decimal('500'),
          budgetCost: new Prisma.Decimal('0'),
          currencyId: inrId,
          exchangeRateSnapshot: new Prisma.Decimal('0.332223'),
          source: JobBudgetLineSource.MANUAL,
          approvalStatus: JobBudgetLineApprovalStatus.APPROVED,
          deletedAt: new Date(),
          createdById: actorId,
        },
      }),
    ]);

    // AR billable charges import: only FRT Revenue (1000) included; Carrier Charges (2000) is separate metadata
    const arCharges = await arInvoicesService.getJobBillableCharges(jobId);
    expect(Number(arCharges.quotationCarrierCharges)).toBe(2000);
    expect(arCharges.charges).toHaveLength(1);
    expect(arCharges.charges[0]).toMatchObject({
      chargeCodeId: frtChargeCodeId,
      unitPrice: '1000',
    });

    // Partial AP allocation against cost-only FRT line (400 + 600 = 1000; excess rejected)
    const apDraft1 = await apBillsService.createDraft(
      {
        vendorId,
        vendorInvoiceNumber: `VINV-1-${randomUUID().slice(0, 6)}`,
        invoiceDate: '2026-12-22',
        currencyId: inrId,
        exchangeRate: '0.0036',
        jobId,
        lines: [
          {
            chargeCodeId: frtChargeCodeId,
            expenseAccountId,
            jobId,
            jobBudgetLineId: costOnlyLine.id,
            description: 'Planned Freight Cost Part 1',
            quantity: '1',
            unitPrice: '400',
          },
        ],
      },
      actorId,
    );
    expect(apDraft1.status).toBe(ApBillStatus.DRAFT);

    const apDraft2 = await apBillsService.createDraft(
      {
        vendorId,
        vendorInvoiceNumber: `VINV-2-${randomUUID().slice(0, 6)}`,
        invoiceDate: '2026-12-22',
        currencyId: inrId,
        exchangeRate: '0.0036',
        jobId,
        lines: [
          {
            chargeCodeId: frtChargeCodeId,
            expenseAccountId,
            jobId,
            jobBudgetLineId: costOnlyLine.id,
            description: 'Planned Freight Cost Part 2',
            quantity: '1',
            unitPrice: '600',
          },
        ],
      },
      actorId,
    );
    expect(apDraft2.status).toBe(ApBillStatus.DRAFT);

    await expect(
      apBillsService.createDraft(
        {
          vendorId,
          vendorInvoiceNumber: `VINV-EXCESS-${randomUUID().slice(0, 6)}`,
          invoiceDate: '2026-12-22',
          currencyId: inrId,
          exchangeRate: '0.0036',
          jobId,
          lines: [
            {
              chargeCodeId: frtChargeCodeId,
              expenseAccountId,
              jobId,
              jobBudgetLineId: costOnlyLine.id,
              description: 'Excess Freight Cost',
              quantity: '1',
              unitPrice: '1',
            },
          ],
        },
        actorId,
      ),
    ).rejects.toThrow();

    for (const bill of [apDraft1, apDraft2]) {
      await apBillsService.submitDraft(bill.id, actorId);
      const apReq = await prisma.approvalRequest.findFirstOrThrow({
        where: { apBillId: bill.id },
      });
      await approvalsService.approveRequest(
        apReq.id,
        { comment: 'Approved' },
        approverId,
      );
      const postedBill = await apBillsService.postBill(
        bill.id,
        {
          fiscalYearId,
          accountingPeriodId,
          postingDate: '2026-12-22',
        },
        actorId,
      );
      expect(postedBill.status).toBe(ApBillStatus.POSTED);
    }

    // OPS-03 Additional Cost (INR 100 at 0.0036 -> KWD 0.360) stays separate from AP direct cost
    await prisma.jobAdditionalCost.create({
      data: {
        jobId,
        chargeCodeId: hndChargeCodeId,
        vendorId,
        amount: new Prisma.Decimal('100'),
        currencyId: inrId,
        exchangeRateSnapshot: new Prisma.Decimal('0.0036'),
        reason: 'OPS-03 Detention',
        createdById: actorId,
      },
    });

    // Manual AR invoice for INR 1,000 -> submit -> approve -> post
    const arDraft = await arInvoicesService.createDraft(
      {
        customerId,
        jobId,
        currencyId: inrId,
        exchangeRate: '0.332223',
        invoiceDate: '2026-12-22',
        dueDate: '2027-01-21',
        lines: [
          {
            chargeCodeId: frtChargeCodeId,
            revenueAccountId,
            description: 'Freight Revenue',
            quantity: '1',
            unitPrice: '1000',
          },
        ],
      },
      actorId,
      ['Accounts Receivable Officer'],
    );
    expect(Number(arDraft.totalAmount)).toBe(1000);

    await arInvoicesService.submitInvoice(arDraft.id, actorId);
    await arInvoicesService.approveInvoice(arDraft.id, approverId);
    const postedAr = await arInvoicesService.postInvoice(arDraft.id, actorId);
    expect(postedAr.status).toBe(ArInvoiceStatus.POSTED);

    // Job Costing summary: revenueBase = 332.223 (INR 1,000 * 0.332223),
    // directCostBase = 3.600 (AP INR 1,000 * 0.0036), accrualCostBase = 0 (OPS-03 stays separate from jobAccruals).
    // Carrier Charges INR 2,000 is NOT included in revenueBase or cost.
    const allProfitability = await jobCostingService.getAllJobProfitability();
    const jobRow = allProfitability.find((row) => row.jobId === jobId);
    expect(jobRow).toBeDefined();
    expect(jobRow!.revenueBase).toBeCloseTo(332.223, 3);
    expect(jobRow!.directCostBase).toBeCloseTo(3.6, 3);
    expect(jobRow!.accrualCostBase).toBe(0);
    expect(jobRow!.totalCostBase).toBeCloseTo(3.6, 3);
  });

  it('sets quotationCarrierCharges to null for itemized approved quotations', async () => {
    const enquiry = await prisma.salesEnquiry.create({
      data: {
        enquiryNo: `ENQ-${randomUUID().slice(0, 8)}`,
        customerId,
        mode: TransportMode.SEA,
        createdById: actorId,
      },
    });
    const quotation = await prisma.quotation.create({
      data: {
        quotationNo: `QTN-${randomUUID().slice(0, 8)}`,
        enquiryId: enquiry.id,
        customerId,
        courierCharges: new Prisma.Decimal('2000'),
        status: QuotationStatus.APPROVED,
        createdById: actorId,
      },
    });
    const version = await prisma.quotationVersion.create({
      data: {
        quotationId: quotation.id,
        versionNo: 1,
        currencyId: inrId,
        exchangeRateSnapshot: new Prisma.Decimal('0.332223'),
        subtotal: new Prisma.Decimal('1500'),
        taxTotal: new Prisma.Decimal('0'),
        totalAmount: new Prisma.Decimal('1500'),
        validUntil: new Date('2027-01-05'),
        status: QuotationVersionStatus.APPROVED,
        isLocked: true,
        createdById: actorId,
      },
    });
    await prisma.quotationLine.create({
      data: {
        quotationVersionId: version.id,
        lineNo: 1,
        chargeCodeId: frtChargeCodeId,
        quantity: new Prisma.Decimal('1'),
        unitPrice: new Prisma.Decimal('1500'),
        lineTotal: new Prisma.Decimal('1500'),
      },
    });
    await prisma.quotation.update({
      where: { id: quotation.id },
      data: {
        currentVersionId: version.id,
        approvedVersionId: version.id,
      },
    });
    const booking = await prisma.booking.create({
      data: {
        bookingNo: `BKG-${randomUUID().slice(0, 8)}`,
        quotationVersionId: version.id,
        customerId,
        mode: TransportMode.SEA,
        status: BookingStatus.PENDING_CONFIRMATION,
        createdById: actorId,
      },
    });

    const confirmed = await bookingsService.confirmBooking(booking.id, actorId);
    const dbJob = await prisma.job.findUniqueOrThrow({
      where: { id: confirmed.job!.id },
    });
    expect(dbJob.quotationCarrierCharges).toBeNull();
  });
});
