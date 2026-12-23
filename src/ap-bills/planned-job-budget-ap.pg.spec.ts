import {
  ConflictException,
  UnprocessableEntityException,
} from '@nestjs/common';
import {
  AccountType,
  ApBillMatchStatus,
  ApBillStatus,
  ApprovalEntityType,
  ChargeCategory,
  JobApBillingStatus,
  JobArBillingStatus,
  JobClosureStatus,
  Prisma,
  PrismaClient,
  TransportMode,
} from '@prisma/client';
import { execFileSync } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import path from 'node:path';
import { ApprovalPolicyService } from '../approvals/approval-policy.service.js';
import { ApprovalTargetHandlerRegistry } from '../approvals/approval-target-handler.registry.js';
import { ApprovalWorkflowPolicyService } from '../approvals/approval-workflow-policy.service.js';
import { ApprovalsService } from '../approvals/approvals.service.js';
import { ApBillApprovalTargetHandler } from '../approvals/handlers/ap-bill-approval.target-handler.js';
import type { PrismaService } from '../database/prisma.service.js';
import { ExchangeRatesService } from '../exchange-rates/exchange-rates.service.js';
import { JobsService } from '../jobs/jobs.service.js';
import { JournalsService } from '../journals/journals.service.js';
import { ApBillsService } from './ap-bills.service.js';
import { ApMatchingService } from './ap-matching.service.js';

const testDbUrl = process.env.TEST_DATABASE_URL;
const ISOLATED_DB_PREFIX = 'freight_forwarding_erp_pg_5fb_test_';

interface Deferred<T = void> {
  promise: Promise<T>;
  resolve: (value: T | PromiseLike<T>) => void;
  reject: (reason?: unknown) => void;
}

function createDeferred<T = void>(): Deferred<T> {
  let resolve!: (value: T | PromiseLike<T>) => void;
  let reject!: (reason?: unknown) => void;
  const promise = new Promise<T>((res, rej) => {
    resolve = res;
    reject = rej;
  });
  return { promise, resolve, reject };
}

function assertNoDeadlockOrTimeout(err: unknown): void {
  const code =
    typeof err === 'object' && err !== null && 'code' in err
      ? String((err as { code?: unknown }).code)
      : '';
  const msg = err instanceof Error ? err.message : String(err);
  if (code === '40P01' || /deadlock detected/i.test(msg)) {
    throw new Error(`Unexpected PostgreSQL deadlock (40P01): ${msg}`);
  }
  if (code === '55P03' || /lock timeout/i.test(msg)) {
    throw new Error(`Unexpected PostgreSQL lock timeout (55P03): ${msg}`);
  }
}

function withSingleConnectionPool(urlString: string): string {
  const url = new URL(urlString);
  url.searchParams.set('connection_limit', '1');
  return url.toString();
}

async function getBackendPid(client: PrismaClient): Promise<number> {
  const [row] = await client.$queryRaw<Array<{ pid: number }>>`
    SELECT pg_backend_pid() AS pid
  `;
  return Number(row.pid);
}

async function waitForBlockingLock(
  observer: PrismaClient,
  blockerPid: number,
  blockedPid: number,
  timeoutMs = 5000,
): Promise<{ waitEventType: string | null; waitEvent: string | null }> {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    const rows = await observer.$queryRaw<
      Array<{
        wait_event_type: string | null;
        wait_event: string | null;
        blockers: number[];
      }>
    >`
      SELECT
        wait_event_type,
        wait_event,
        pg_blocking_pids(${blockedPid}::int) AS blockers
      FROM pg_stat_activity
      WHERE pid = ${blockedPid}::int
    `;
    const row = rows[0];
    if (row && Array.isArray(row.blockers) && row.blockers.includes(blockerPid)) {
      return {
        waitEventType: row.wait_event_type,
        waitEvent: row.wait_event,
      };
    }
    await new Promise((r) => setTimeout(r, 15));
  }
  throw new Error(
    `Timed out waiting for PostgreSQL PID ${blockedPid} to block on PID ${blockerPid}`,
  );
}

function createTransactionBarrierPrisma(
  basePrisma: PrismaClient,
  onBeforeCommit: () => Promise<void>,
): PrismaClient {
  return new Proxy(basePrisma, {
    get(target, prop, receiver) {
      if (prop === '$transaction') {
        return async (cb: (tx: unknown) => Promise<unknown>) =>
          target.$transaction(async (realTx) => {
            const result = await cb(realTx);
            await onBeforeCommit();
            return result;
          });
      }
      return Reflect.get(target, prop, receiver);
    },
  });
}

function buildServices(client: PrismaClient) {
  const prismaService = client as unknown as PrismaService;
  const policyService = new ApprovalPolicyService();
  const registry = new ApprovalTargetHandlerRegistry();
  registry.register(new ApBillApprovalTargetHandler());

  const approvalsService = new ApprovalsService(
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

  return {
    apBillsService: new ApBillsService(
      prismaService,
      approvalsService,
      journalsService,
      workflowPolicy,
      exchangeRatesService,
    ),
    jobsService: new JobsService(prismaService, approvalsService),
    apMatchingService: new ApMatchingService(prismaService),
  };
}

describe(
  'Planned Job Budget -> AP Bill Allocation & Concurrency (Isolated PostgreSQL)',
  () => {
    let adminPrisma: PrismaClient;
    let prisma1: PrismaClient;
    let prisma2: PrismaClient;
    let pid1: number;
    let pid2: number;
    let isolatedDbName: string;
    let isolatedUrlString: string;

    let actorId: string;
    let approverId: string;
    let vendorId: string;
    let currencyId: string;
    let expenseAccountId: string;
    let apControlAccountId: string;
    let fxGainLossAccountId: string;
    let retainedEarningsAccountId: string;
    let arControlAccountId: string;
    let frtChargeCodeId: string;
    let docChargeCodeId: string;
    let customerId: string;
    let jobId: string;

    let seqCounter = 1;
    const nextInvoiceNo = (prefix: string) =>
      `${prefix}-${String(seqCounter++).padStart(4, '0')}`;

    beforeAll(async () => {
      if (!testDbUrl) {
        throw new Error(
          'TEST_DATABASE_URL is required to run planned-job-budget-ap.pg.spec.ts',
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

      const [adminDbRow] = await adminPrisma.$queryRawUnsafe<
        Array<{ db: string }>
      >('SELECT current_database() AS db');
      if (!adminDbRow?.db) {
        throw new Error('Could not verify admin PostgreSQL database name');
      }

      isolatedDbName = `${ISOLATED_DB_PREFIX}${randomUUID().replace(/-/g, '').slice(0, 12)}`;
      if (isolatedDbName === 'freight_forwarding_erp_test') {
        throw new Error('Isolated DB name must never equal dev database');
      }

      await adminPrisma.$executeRawUnsafe(
        `CREATE DATABASE "${isolatedDbName}"`,
      );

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

      prisma1 = new PrismaClient({
        datasources: { db: { url: isolatedUrlString } },
      });
      prisma2 = new PrismaClient({
        datasources: { db: { url: isolatedUrlString } },
      });
      await Promise.all([prisma1.$connect(), prisma2.$connect()]);
      [pid1, pid2] = await Promise.all([
        getBackendPid(prisma1),
        getBackendPid(prisma2),
      ]);
      if (pid1 === pid2) {
        throw new Error('Expected two independent PostgreSQL backend PIDs');
      }

      for (const client of [prisma1, prisma2]) {
        const [row] = await client.$queryRawUnsafe<Array<{ db: string }>>(
          'SELECT current_database() AS db',
        );
        if (
          row?.db !== isolatedDbName ||
          row?.db === 'freight_forwarding_erp_test'
        ) {
          throw new Error(
            `Safety check failed: connected to "${row?.db}", expected "${isolatedDbName}"`,
          );
        }
      }

      // Seed minimal isolated test fixtures
      const suffix = randomUUID().slice(0, 6).toUpperCase();
      const [actor, approver] = await Promise.all([
        prisma1.user.create({
          data: {
            email: `p5fb-actor-${suffix.toLowerCase()}@test.local`,
            passwordHash: 'test-hash',
            name: 'Phase 5FB Actor',
            isActive: true,
          },
        }),
        prisma1.user.create({
          data: {
            email: `p5fb-approver-${suffix.toLowerCase()}@test.local`,
            passwordHash: 'test-hash',
            name: 'Phase 5FB Approver',
            isActive: true,
          },
        }),
      ]);
      actorId = actor.id;
      approverId = approver.id;

      const role = await prisma1.role.create({
        data: {
          name: `P5FB_FIN_${suffix}`,
          description: 'Isolated 5FB finance role',
        },
      });
      const permNames = [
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
        'ap_bills.cancel',
      ];
      for (const name of permNames) {
        const perm = await prisma1.permission.create({
          data: { name, description: name },
        });
        await prisma1.rolePermission.create({
          data: { roleId: role.id, permissionId: perm.id },
        });
      }
      await prisma1.userRole.create({
        data: { userId: actorId, roleId: role.id },
      });

      const curr = await prisma1.currency.create({
        data: {
          code: 'INR',
          name: 'Indian Rupee',
          decimalPlaces: 2,
          isBase: true,
          isActive: true,
        },
      });
      currencyId = curr.id;

      const [expAcc, apAcc, arAcc, fxAcc, reAcc] = await Promise.all([
        prisma1.chartOfAccount.create({
          data: {
            accountCode: `5001-${suffix}`,
            name: 'Freight Cost Expense',
            accountType: AccountType.EXPENSE,
            isPosting: true,
            isActive: true,
          },
        }),
        prisma1.chartOfAccount.create({
          data: {
            accountCode: `2001-${suffix}`,
            name: 'AP Control',
            accountType: AccountType.LIABILITY,
            isPosting: true,
            isActive: true,
          },
        }),
        prisma1.chartOfAccount.create({
          data: {
            accountCode: `1201-${suffix}`,
            name: 'AR Control',
            accountType: AccountType.ASSET,
            isPosting: true,
            isActive: true,
          },
        }),
        prisma1.chartOfAccount.create({
          data: {
            accountCode: `4901-${suffix}`,
            name: 'FX Gain Loss',
            accountType: AccountType.REVENUE,
            isPosting: true,
            isActive: true,
          },
        }),
        prisma1.chartOfAccount.create({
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
      apControlAccountId = apAcc.id;
      arControlAccountId = arAcc.id;
      fxGainLossAccountId = fxAcc.id;
      retainedEarningsAccountId = reAcc.id;

      await prisma1.accountingConfig.create({
        data: {
          baseCurrencyId: currencyId,
          fiscalYearStartMonth: 1,
          arControlAccountId,
          apControlAccountId,
          fxGainLossAccountId,
          retainedEarningsAccountId,
          isActive: true,
        },
      });

      const approvalRole = await prisma1.role.create({
        data: {
          name: `P5FB_APPR_${suffix}`,
          description: 'AP Bill Approver',
        },
      });
      await prisma1.userRole.create({
        data: { userId: approverId, roleId: approvalRole.id },
      });
      const policy = await prisma1.approvalPolicy.create({
        data: {
          code: `P5FB-AP-${suffix}`,
          name: 'AP Bill Policy',
          entityType: ApprovalEntityType.AP_BILL,
          priority: 1,
          isActive: true,
        },
      });
      await prisma1.approvalPolicyStep.create({
        data: {
          policyId: policy.id,
          stepOrder: 1,
          roleId: approvalRole.id,
          isRequired: true,
        },
      });

      const vendor = await prisma1.vendor.create({
        data: {
          code: `VND-${suffix}`,
          name: `Carrier ${suffix}`,
          vendorType: 'CARRIER',
          isActive: true,
        },
      });
      vendorId = vendor.id;

      const [frtCc, docCc] = await Promise.all([
        prisma1.chargeCode.create({
          data: {
            code: `FRT-${suffix}`,
            name: 'Freight Charge',
            category: ChargeCategory.FREIGHT,
            costAccountId: expenseAccountId,
            isActive: true,
          },
        }),
        prisma1.chargeCode.create({
          data: {
            code: `DOC-${suffix}`,
            name: 'Documentation Charge',
            category: ChargeCategory.DOCUMENTATION,
            costAccountId: expenseAccountId,
            isActive: true,
          },
        }),
      ]);
      frtChargeCodeId = frtCc.id;
      docChargeCodeId = docCc.id;

      const customer = await prisma1.customer.create({
        data: {
          code: `CUST-${suffix}`,
          name: `Customer ${suffix}`,
          isActive: true,
        },
      });
      customerId = customer.id;

      const enquiry = await prisma1.salesEnquiry.create({
        data: {
          enquiryNo: `ENQ-${suffix}`,
          customerId,
          mode: TransportMode.SEA,
        },
      });
      const quotation = await prisma1.quotation.create({
        data: {
          quotationNo: `QT-${suffix}`,
          enquiryId: enquiry.id,
          customerId,
        },
      });
      const qv = await prisma1.quotationVersion.create({
        data: {
          quotationId: quotation.id,
          versionNo: 1,
          currencyId,
          exchangeRateSnapshot: 1,
          subtotal: 100,
          taxTotal: 0,
          totalAmount: 100,
          validUntil: new Date('2027-01-01'),
        },
      });
      const booking = await prisma1.booking.create({
        data: {
          bookingNo: `BK-${suffix}`,
          quotationVersionId: qv.id,
          customerId,
          mode: TransportMode.SEA,
        },
      });
      const job = await prisma1.job.create({
        data: {
          jobNo: `JOB-${suffix}`,
          bookingId: booking.id,
          customerId,
          mode: TransportMode.SEA,
          currencyId,
          exchangeRateSnapshot: new Prisma.Decimal('1'),
          budgetRevenueTotal: new Prisma.Decimal('0'),
          budgetCostTotal: new Prisma.Decimal('0'),
          apBillingStatus: JobApBillingStatus.PENDING,
          arBillingStatus: JobArBillingStatus.UNBILLED,
          closureStatus: JobClosureStatus.OPEN,
          createdById: actorId,
        },
      });
      jobId = job.id;

      const milestoneType = await prisma1.milestoneType.create({
        data: {
          code: `MS-${suffix}`,
          name: 'Port Departure',
          mode: TransportMode.SEA,
          defaultSequence: 1,
          isActive: true,
        },
      });
      await prisma1.jobMilestone.create({
        data: {
          jobId,
          milestoneTypeId: milestoneType.id,
          sequenceNo: 1,
          createdById: actorId,
        },
      });
    }, 120000);

    afterAll(async () => {
      try {
        await prisma1?.$disconnect();
      } catch {
        // Ensure prisma2 disconnect and isolated DB cleanup still run
      } finally {
        try {
          await prisma2?.$disconnect();
        } catch {
          // Ensure isolated DB cleanup still runs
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
      }
    }, 60000);

    async function createApprovedBudgetLine(
      amount: number,
      chargeCodeId = frtChargeCodeId,
    ): Promise<string> {
      const { jobsService } = buildServices(prisma1);
      const created = await jobsService.addBudgetLine(
        jobId,
        {
          chargeCodeId,
          vendorId,
          quantity: 1,
          unitRate: amount,
          budgetRevenue: 0,
          currencyId,
          exchangeRateSnapshot: 1,
        },
        actorId,
      );
      await jobsService.approveBudgetLine(jobId, created.id, actorId);
      return created.id;
    }

    async function createDraftBillForBudgetLine(
      client: PrismaClient,
      budgetLineId: string,
      amount: number,
      invoiceNo: string,
    ) {
      const { apBillsService } = buildServices(client);
      return apBillsService.createDraft(
        {
          vendorId,
          vendorInvoiceNumber: invoiceNo,
          invoiceDate: '2026-12-22',
          currencyId,
          jobId,
          lines: [
            {
              chargeCodeId: frtChargeCodeId,
              expenseAccountId,
              jobId,
              jobBudgetLineId: budgetLineId,
              description: `Planned cost ${invoiceNo}`,
              quantity: '1',
              unitPrice: amount.toFixed(2),
            },
          ],
        },
        actorId,
      );
    }

    // -------------------------------------------------------------------------
    // A. Concurrent AP allocation
    // -------------------------------------------------------------------------
    it(
      'A1: two independent connections racing 700 and 500 against 1,000 allow only one commit',
      async () => {
        const budgetLineId = await createApprovedBudgetLine(1000);
        const tx1Locked = createDeferred();
        const releaseTx1 = createDeferred();

        const holdingPrisma1 = createTransactionBarrierPrisma(
          prisma1,
          async () => {
            tx1Locked.resolve();
            await releaseTx1.promise;
          },
        );

        const s1 = buildServices(holdingPrisma1).apBillsService;
        const s2 = buildServices(prisma2).apBillsService;

        let p1!: ReturnType<typeof s1.createDraft>;
        let p2!: ReturnType<typeof s2.createDraft>;
        try {
          p1 = s1.createDraft(
            {
              vendorId,
              vendorInvoiceNumber: nextInvoiceNo('A1-700'),
              invoiceDate: '2026-12-22',
              currencyId,
              jobId,
              lines: [
                {
                  chargeCodeId: frtChargeCodeId,
                  expenseAccountId,
                  jobId,
                  jobBudgetLineId: budgetLineId,
                  description: 'Concurrent 700',
                  quantity: '1',
                  unitPrice: '700.00',
                },
              ],
            },
            actorId,
          );

          await tx1Locked.promise;

          p2 = s2.createDraft(
            {
              vendorId,
              vendorInvoiceNumber: nextInvoiceNo('A1-500'),
              invoiceDate: '2026-12-22',
              currencyId,
              jobId,
              lines: [
                {
                  chargeCodeId: frtChargeCodeId,
                  expenseAccountId,
                  jobId,
                  jobBudgetLineId: budgetLineId,
                  description: 'Concurrent 500',
                  quantity: '1',
                  unitPrice: '500.00',
                },
              ],
            },
            actorId,
          );

          const lockWait = await waitForBlockingLock(adminPrisma, pid1, pid2);
          expect(lockWait.waitEventType).toBe('Lock');
        } finally {
          releaseTx1.resolve();
        }

        const [r1, r2] = await Promise.allSettled([p1, p2]);
        for (const r of [r1, r2]) {
          if (r.status === 'rejected') assertNoDeadlockOrTimeout(r.reason);
        }

        expect(r1.status).toBe('fulfilled');
        expect(r2.status).toBe('rejected');
        if (r2.status === 'rejected') {
          expect(r2.reason).toBeInstanceOf(ConflictException);
        }

        const linkedLines = await prisma1.apBillLine.findMany({
          where: { jobBudgetLineId: budgetLineId },
        });
        const totalAllocated = linkedLines.reduce(
          (sum, l) => sum.add(l.lineAmount),
          new Prisma.Decimal(0),
        );
        expect(totalAllocated.lte(new Prisma.Decimal('1000'))).toBe(true);
        expect(totalAllocated.toFixed(2)).toBe('700.00');
      },
      30000,
    );

    it(
      'A2: two independent connections racing 600 and 600 against 1,000 allow only one commit',
      async () => {
        const budgetLineId = await createApprovedBudgetLine(1000);
        const tx1Locked = createDeferred();
        const releaseTx1 = createDeferred();

        const holdingPrisma1 = createTransactionBarrierPrisma(
          prisma1,
          async () => {
            tx1Locked.resolve();
            await releaseTx1.promise;
          },
        );

        const s1 = buildServices(holdingPrisma1).apBillsService;
        const s2 = buildServices(prisma2).apBillsService;

        let p1!: ReturnType<typeof s1.createDraft>;
        let p2!: ReturnType<typeof s2.createDraft>;
        try {
          p1 = s1.createDraft(
            {
              vendorId,
              vendorInvoiceNumber: nextInvoiceNo('A2-600A'),
              invoiceDate: '2026-12-22',
              currencyId,
              jobId,
              lines: [
                {
                  chargeCodeId: frtChargeCodeId,
                  expenseAccountId,
                  jobId,
                  jobBudgetLineId: budgetLineId,
                  description: 'Concurrent 600 A',
                  quantity: '1',
                  unitPrice: '600.00',
                },
              ],
            },
            actorId,
          );

          await tx1Locked.promise;

          p2 = s2.createDraft(
            {
              vendorId,
              vendorInvoiceNumber: nextInvoiceNo('A2-600B'),
              invoiceDate: '2026-12-22',
              currencyId,
              jobId,
              lines: [
                {
                  chargeCodeId: frtChargeCodeId,
                  expenseAccountId,
                  jobId,
                  jobBudgetLineId: budgetLineId,
                  description: 'Concurrent 600 B',
                  quantity: '1',
                  unitPrice: '600.00',
                },
              ],
            },
            actorId,
          );

          const lockWait = await waitForBlockingLock(adminPrisma, pid1, pid2);
          expect(lockWait.waitEventType).toBe('Lock');
        } finally {
          releaseTx1.resolve();
        }

        const results = await Promise.allSettled([p1, p2]);
        for (const r of results) {
          if (r.status === 'rejected') assertNoDeadlockOrTimeout(r.reason);
        }

        const fulfilled = results.filter((r) => r.status === 'fulfilled');
        const rejected = results.filter((r) => r.status === 'rejected');
        expect(fulfilled).toHaveLength(1);
        expect(rejected).toHaveLength(1);

        const linkedLines = await prisma1.apBillLine.findMany({
          where: { jobBudgetLineId: budgetLineId },
        });
        const totalAllocated = linkedLines.reduce(
          (sum, l) => sum.add(l.lineAmount),
          new Prisma.Decimal(0),
        );
        expect(totalAllocated.toFixed(2)).toBe('600.00');
      },
      30000,
    );

    // -------------------------------------------------------------------------
    // B. Job Budget update/delete versus AP allocation
    // -------------------------------------------------------------------------
    it(
      'B1: updateBudgetLine reducing below reservation races safely with AP createDraft without deadlocks',
      async () => {
        const budgetLineId = await createApprovedBudgetLine(1000);
        await createDraftBillForBudgetLine(
          prisma1,
          budgetLineId,
          400,
          nextInvoiceNo('B1-BASE'),
        );

        const tx1Locked = createDeferred();
        const releaseTx1 = createDeferred();
        const holdingPrisma1 = createTransactionBarrierPrisma(
          prisma1,
          async () => {
            tx1Locked.resolve();
            await releaseTx1.promise;
          },
        );

        const apService1 = buildServices(holdingPrisma1).apBillsService;
        const jobsService2 = buildServices(prisma2).jobsService;

        let apPromise!: ReturnType<typeof apService1.createDraft>;
        let updPromise!: ReturnType<typeof jobsService2.updateBudgetLine>;
        try {
          apPromise = apService1.createDraft(
            {
              vendorId,
              vendorInvoiceNumber: nextInvoiceNo('B1-RACE'),
              invoiceDate: '2026-12-22',
              currencyId,
              jobId,
              lines: [
                {
                  chargeCodeId: frtChargeCodeId,
                  expenseAccountId,
                  jobId,
                  jobBudgetLineId: budgetLineId,
                  description: 'Race 600',
                  quantity: '1',
                  unitPrice: '600.00',
                },
              ],
            },
            actorId,
          );

          await tx1Locked.promise;

          updPromise = jobsService2.updateBudgetLine(
            jobId,
            budgetLineId,
            { unitRate: 300 },
            actorId,
          );

          const lockWait = await waitForBlockingLock(adminPrisma, pid1, pid2);
          expect(lockWait.waitEventType).toBe('Lock');
        } finally {
          releaseTx1.resolve();
        }

        const [apRes, updRes] = await Promise.allSettled([
          apPromise,
          updPromise,
        ]);

        for (const r of [updRes, apRes]) {
          if (r.status === 'rejected') assertNoDeadlockOrTimeout(r.reason);
        }

        expect(apRes.status).toBe('fulfilled');
        expect(updRes.status).toBe('rejected');
        if (updRes.status === 'rejected') {
          expect(updRes.reason).toBeInstanceOf(ConflictException);
        }

        const line = await prisma1.jobBudgetLine.findUniqueOrThrow({
          where: { id: budgetLineId },
        });
        expect(new Prisma.Decimal(line.budgetCost).toFixed(2)).toBe('1000.00');
      },
      30000,
    );

    it(
      'B2: deleteBudgetLine races safely with AP createDraft and never deletes an allocated line',
      async () => {
        const budgetLineId = await createApprovedBudgetLine(1000);
        await createDraftBillForBudgetLine(
          prisma1,
          budgetLineId,
          400,
          nextInvoiceNo('B2-BASE'),
        );

        const tx1Locked = createDeferred();
        const releaseTx1 = createDeferred();
        const holdingPrisma1 = createTransactionBarrierPrisma(
          prisma1,
          async () => {
            tx1Locked.resolve();
            await releaseTx1.promise;
          },
        );

        const apService1 = buildServices(holdingPrisma1).apBillsService;
        const jobsService2 = buildServices(prisma2).jobsService;

        let apPromise!: ReturnType<typeof apService1.createDraft>;
        let delPromise!: ReturnType<typeof jobsService2.deleteBudgetLine>;
        try {
          apPromise = apService1.createDraft(
            {
              vendorId,
              vendorInvoiceNumber: nextInvoiceNo('B2-RACE'),
              invoiceDate: '2026-12-22',
              currencyId,
              jobId,
              lines: [
                {
                  chargeCodeId: frtChargeCodeId,
                  expenseAccountId,
                  jobId,
                  jobBudgetLineId: budgetLineId,
                  description: 'Race 500',
                  quantity: '1',
                  unitPrice: '500.00',
                },
              ],
            },
            actorId,
          );

          await tx1Locked.promise;

          delPromise = jobsService2.deleteBudgetLine(
            jobId,
            budgetLineId,
            actorId,
          );

          const lockWait = await waitForBlockingLock(adminPrisma, pid1, pid2);
          expect(lockWait.waitEventType).toBe('Lock');
        } finally {
          releaseTx1.resolve();
        }

        const [apRes, delRes] = await Promise.allSettled([
          apPromise,
          delPromise,
        ]);

        for (const r of [delRes, apRes]) {
          if (r.status === 'rejected') assertNoDeadlockOrTimeout(r.reason);
        }

        expect(apRes.status).toBe('fulfilled');
        expect(delRes.status).toBe('rejected');
        if (delRes.status === 'rejected') {
          expect(delRes.reason).toBeInstanceOf(ConflictException);
        }

        const line = await prisma1.jobBudgetLine.findUniqueOrThrow({
          where: { id: budgetLineId },
        });
        expect(line.deletedAt).toBeNull();
      },
      30000,
    );

    // -------------------------------------------------------------------------
    // C. AP update versus submit
    // -------------------------------------------------------------------------
    it(
      'C: updateDraft racing with submitDraft produces consistent bill state and allocations',
      async () => {
        const budgetLineId = await createApprovedBudgetLine(1000);
        const draft = await createDraftBillForBudgetLine(
          prisma1,
          budgetLineId,
          400,
          nextInvoiceNo('C-UPD'),
        );

        const tx1Locked = createDeferred();
        const releaseTx1 = createDeferred();
        const holdingPrisma1 = createTransactionBarrierPrisma(
          prisma1,
          async () => {
            tx1Locked.resolve();
            await releaseTx1.promise;
          },
        );

        const s1 = buildServices(holdingPrisma1).apBillsService;
        const s2 = buildServices(prisma2).apBillsService;

        let updPromise!: ReturnType<typeof s1.updateLine>;
        let subPromise!: ReturnType<typeof s2.submitDraft>;
        try {
          updPromise = s1.updateLine(
            draft.id,
            draft.lines[0].id,
            {
              unitPrice: '600.00',
              description: 'Updated to 600',
            },
            actorId,
          );

          await tx1Locked.promise;

          subPromise = s2.submitDraft(draft.id, actorId);

          const lockWait = await waitForBlockingLock(adminPrisma, pid1, pid2);
          expect(lockWait.waitEventType).toBe('Lock');
        } finally {
          releaseTx1.resolve();
        }

        const [updRes, subRes] = await Promise.allSettled([
          updPromise,
          subPromise,
        ]);

        for (const r of [updRes, subRes]) {
          if (r.status === 'rejected') assertNoDeadlockOrTimeout(r.reason);
        }

        expect(updRes.status).toBe('fulfilled');
        expect(subRes.status).toBe('fulfilled');

        const finalBill = await prisma1.apBill.findUniqueOrThrow({
          where: { id: draft.id },
          include: { lines: true },
        });
        expect(finalBill.status).toBe(ApBillStatus.PENDING_APPROVAL);
        expect(new Prisma.Decimal(finalBill.subtotalAmount).toFixed(2)).toBe(
          '600.00',
        );
        expect(
          new Prisma.Decimal(finalBill.lines[0].lineAmount).toFixed(2),
        ).toBe('600.00');
      },
      30000,
    );

    // -------------------------------------------------------------------------
    // D. AP void versus submit
    // -------------------------------------------------------------------------
    it(
      'D: voidDraft racing with submitDraft never allows both voided and submitted states',
      async () => {
        const budgetLineId = await createApprovedBudgetLine(1000);
        const draft = await createDraftBillForBudgetLine(
          prisma1,
          budgetLineId,
          500,
          nextInvoiceNo('D-VOID'),
        );

        const tx1Locked = createDeferred();
        const releaseTx1 = createDeferred();
        const holdingPrisma1 = createTransactionBarrierPrisma(
          prisma1,
          async () => {
            tx1Locked.resolve();
            await releaseTx1.promise;
          },
        );

        const s1 = buildServices(holdingPrisma1).apBillsService;
        const s2 = buildServices(prisma2).apBillsService;

        let voidPromise!: ReturnType<typeof s1.voidDraft>;
        let subPromise!: ReturnType<typeof s2.submitDraft>;
        try {
          voidPromise = s1.voidDraft(
            draft.id,
            { reason: 'Abandoned draft' },
            actorId,
          );

          await tx1Locked.promise;

          subPromise = s2.submitDraft(draft.id, actorId);

          const lockWait = await waitForBlockingLock(adminPrisma, pid1, pid2);
          expect(lockWait.waitEventType).toBe('Lock');
        } finally {
          releaseTx1.resolve();
        }

        const [voidRes, subRes] = await Promise.allSettled([
          voidPromise,
          subPromise,
        ]);

        for (const r of [voidRes, subRes]) {
          if (r.status === 'rejected') assertNoDeadlockOrTimeout(r.reason);
        }

        expect(voidRes.status).toBe('fulfilled');
        expect(subRes.status).toBe('rejected');
        if (subRes.status === 'rejected') {
          expect(subRes.reason).toBeInstanceOf(ConflictException);
        }

        const finalBill = await prisma1.apBill.findUniqueOrThrow({
          where: { id: draft.id },
        });
        expect(finalBill.status).toBe(ApBillStatus.VOIDED);
      },
      30000,
    );

    // -------------------------------------------------------------------------
    // E. Partial invoice matching (both orders + multi-line bill)
    // -------------------------------------------------------------------------
    it(
      'E1: partial invoices (600 and 400 against 1,000) match cleanly in both orders',
      async () => {
        const { apMatchingService } = buildServices(prisma1);

        // Order 1: match 600 then 400
        const bl1 = await createApprovedBudgetLine(1000);
        const billA = await createDraftBillForBudgetLine(
          prisma1,
          bl1,
          600,
          nextInvoiceNo('E1-A'),
        );
        const billB = await createDraftBillForBudgetLine(
          prisma1,
          bl1,
          400,
          nextInvoiceNo('E1-B'),
        );

        const mA = await apMatchingService.runThreeWayMatch(billA.id, actorId);
        const mB = await apMatchingService.runThreeWayMatch(billB.id, actorId);
        expect(mA.matchStatus).toBe(ApBillMatchStatus.MATCHED);
        expect(mB.matchStatus).toBe(ApBillMatchStatus.MATCHED);

        // Order 2: match 400 then 600
        const bl2 = await createApprovedBudgetLine(1000);
        const billC = await createDraftBillForBudgetLine(
          prisma1,
          bl2,
          600,
          nextInvoiceNo('E1-C'),
        );
        const billD = await createDraftBillForBudgetLine(
          prisma1,
          bl2,
          400,
          nextInvoiceNo('E1-D'),
        );

        const mD = await apMatchingService.runThreeWayMatch(billD.id, actorId);
        const mC = await apMatchingService.runThreeWayMatch(billC.id, actorId);
        expect(mD.matchStatus).toBe(ApBillMatchStatus.MATCHED);
        expect(mC.matchStatus).toBe(ApBillMatchStatus.MATCHED);
      },
      30000,
    );

    it(
      'E2: single AP bill linked to multiple budget lines with different charge codes matches accurately',
      async () => {
        const { apBillsService, apMatchingService } = buildServices(prisma1);
        const frtLineId = await createApprovedBudgetLine(500, frtChargeCodeId);
        const docLineId = await createApprovedBudgetLine(300, docChargeCodeId);

        const bill = await apBillsService.createDraft(
          {
            vendorId,
            vendorInvoiceNumber: nextInvoiceNo('E2-MULTI'),
            invoiceDate: '2026-12-22',
            currencyId,
            jobId,
            lines: [
              {
                chargeCodeId: frtChargeCodeId,
                expenseAccountId,
                jobId,
                jobBudgetLineId: frtLineId,
                description: 'FRT planned portion',
                quantity: '1',
                unitPrice: '500.00',
              },
              {
                chargeCodeId: docChargeCodeId,
                expenseAccountId,
                jobId,
                jobBudgetLineId: docLineId,
                description: 'DOC planned portion',
                quantity: '1',
                unitPrice: '300.00',
              },
            ],
          },
          actorId,
        );

        const matchRes = await apMatchingService.runThreeWayMatch(
          bill.id,
          actorId,
        );
        expect(matchRes.matchStatus).toBe(ApBillMatchStatus.MATCHED);
      },
      30000,
    );

    // -------------------------------------------------------------------------
    // F. Void releases allocation
    // -------------------------------------------------------------------------
    it(
      'F: voiding a DRAFT AP bill releases its allocation and blocks further edits/submission',
      async () => {
        const { apBillsService } = buildServices(prisma1);
        const budgetLineId = await createApprovedBudgetLine(1000);
        const draft = await createDraftBillForBudgetLine(
          prisma1,
          budgetLineId,
          600,
          nextInvoiceNo('F-VOID'),
        );

        const beforeVoid = await apBillsService.getEligibleJobCosts({
          jobId,
          vendorId,
          currencyId,
        });
        const itemBefore = beforeVoid.data.find((i) => i.id === budgetLineId);
        expect(itemBefore?.reservedAmount).toBe('600.00');
        expect(itemBefore?.remainingAmount).toBe('400.00');

        const voided = await apBillsService.voidDraft(
          draft.id,
          { reason: 'Vendor cancelled invoice' },
          actorId,
        );
        expect(voided.status).toBe(ApBillStatus.VOIDED);

        const afterVoid = await apBillsService.getEligibleJobCosts({
          jobId,
          vendorId,
          currencyId,
        });
        const itemAfter = afterVoid.data.find((i) => i.id === budgetLineId);
        expect(itemAfter?.reservedAmount).toBe('0.00');
        expect(itemAfter?.remainingAmount).toBe('1000.00');

        await expect(
          apBillsService.updateDraft(
            draft.id,
            { vendorInvoiceNumber: nextInvoiceNo('F-EDIT') },
            actorId,
          ),
        ).rejects.toThrow(ConflictException);

        await expect(
          apBillsService.submitDraft(draft.id, actorId),
        ).rejects.toThrow(ConflictException);
      },
      30000,
    );
  },
);
