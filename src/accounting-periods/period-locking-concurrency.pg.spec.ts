import { UnprocessableEntityException } from '@nestjs/common';
import {
  AccountType,
  ApPaymentMethod,
  ApPaymentStatus,
  ArInvoiceStatus,
  ArNoteType,
  ArReceiptStatus,
  PayrollRunStatus,
  Prisma,
  PrismaClient,
} from '@prisma/client';
import { execFileSync } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import path from 'node:path';
import { ApPaymentsService } from '../ap-payments/ap-payments.service.js';
import { ArInvoicesService } from '../ar/ar-invoices.service.js';
import { ArReceiptsService } from '../ar/ar-receipts.service.js';
import type { PrismaService } from '../database/prisma.service.js';
import { PayrollService } from '../payroll/payroll.service.js';
import { AccountingPeriodsService } from './accounting-periods.service.js';

const testDbUrl = process.env.TEST_DATABASE_URL;

function createHoldingPrisma(
  basePrisma: PrismaClient,
  onAfterCallback: () => Promise<void>,
): PrismaService {
  return new Proxy(basePrisma, {
    get(target, prop, receiver) {
      if (prop === '$transaction') {
        return async (cb: (tx: unknown) => Promise<unknown>) =>
          target.$transaction(async (realTx) => {
            const res = await cb(realTx);
            await onAfterCallback();
            return res;
          });
      }
      return Reflect.get(target, prop, receiver);
    },
  }) as unknown as PrismaService;
}

describe.skipIf(!testDbUrl)(
  'ACC-09 Period Locking Concurrency Integration (PostgreSQL)',
  () => {
    let adminPrisma: PrismaClient;
    let prisma: PrismaClient;
    let prisma2: PrismaClient;
    let isolatedDbName: string;

    let periodsService2: AccountingPeriodsService;
    let apPaymentsService2: ApPaymentsService;
    let arInvoicesService2: ArInvoicesService;
    let arReceiptsService2: ArReceiptsService;
    let payrollService2: PayrollService;

    let actorId: string;
    let baseCurrencyId: string;
    let arAccountId: string;
    let apAccountId: string;
    let bankAssetId: string;
    let fxRevenueId: string;
    let reEquityId: string;
    let expenseAccountId: string;
    let revenueAccountId: string;
    let vendorId: string;
    let customerId: string;
    let fiscalYearId: string;
    let periodId: string;

    const txDate = new Date('2026-06-15T00:00:00.000Z');
    const txDateIso = '2026-06-15';

    beforeAll(async () => {
      const parsedUrl = new URL(testDbUrl!);
      if (!['localhost', '127.0.0.1', '::1'].includes(parsedUrl.hostname)) {
        throw new Error(
          `Refusing to run PG tests against non-local host "${parsedUrl.hostname}"`,
        );
      }

      adminPrisma = new PrismaClient({ datasources: { db: { url: testDbUrl } } });
      await adminPrisma.$connect();

      const [dbRow] = await adminPrisma.$queryRawUnsafe<Array<{ db: string }>>(
        'SELECT current_database() AS db',
      );
      if (dbRow?.db !== 'freight_forwarding_erp_test') {
        throw new Error(
          `Refusing to run PG tests against database "${dbRow?.db}"`,
        );
      }

      isolatedDbName = `freight_forwarding_erp_pl_test_${randomUUID().replace(/-/g, '').slice(0, 12)}`;
      await adminPrisma.$executeRawUnsafe(`CREATE DATABASE "${isolatedDbName}"`);

      const isolatedUrl = new URL(testDbUrl!);
      isolatedUrl.pathname = `/${isolatedDbName}`;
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
          env: { ...process.env, DATABASE_URL: isolatedUrl.toString() },
          stdio: 'pipe',
        },
      );

      prisma = new PrismaClient({
        datasources: { db: { url: isolatedUrl.toString() } },
      });
      prisma2 = new PrismaClient({
        datasources: { db: { url: isolatedUrl.toString() } },
      });
      await Promise.all([prisma.$connect(), prisma2.$connect()]);

      periodsService2 = new AccountingPeriodsService(
        prisma2 as unknown as PrismaService,
      );
      apPaymentsService2 = new ApPaymentsService(
        prisma2 as unknown as PrismaService,
      );
      arInvoicesService2 = new ArInvoicesService(
        prisma2 as unknown as PrismaService,
      );
      arReceiptsService2 = new ArReceiptsService(
        prisma2 as unknown as PrismaService,
      );
      payrollService2 = new PayrollService(prisma2 as unknown as PrismaService);

      const suffix = randomUUID().slice(0, 6).toUpperCase();
      const user = await prisma.user.create({
        data: {
          name: 'Period Lock Tester',
          email: `pl-${suffix}@example.com`,
          passwordHash: 'hash',
        },
      });
      actorId = user.id;

      const currency = await prisma.currency.create({
        data: {
          code: 'KWD',
          name: 'Kuwaiti Dinar',
          decimalPlaces: 3,
          isBase: true,
          isActive: true,
        },
      });
      baseCurrencyId = currency.id;

      const [arAcc, apAcc, bankAcc, fxAcc, reAcc, expAcc, revAcc] =
        await Promise.all([
          prisma.chartOfAccount.create({
            data: {
              accountCode: `1100-${suffix}`,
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
          prisma.chartOfAccount.create({
            data: {
              accountCode: `1010-${suffix}`,
              name: 'Bank Asset',
              accountType: AccountType.ASSET,
              isPosting: true,
              isActive: true,
            },
          }),
          prisma.chartOfAccount.create({
            data: {
              accountCode: `4900-${suffix}`,
              name: 'FX Gain/Loss',
              accountType: AccountType.REVENUE,
              isPosting: true,
              isActive: true,
            },
          }),
          prisma.chartOfAccount.create({
            data: {
              accountCode: `3100-${suffix}`,
              name: 'Retained Earnings',
              accountType: AccountType.EQUITY,
              isPosting: true,
              isActive: true,
            },
          }),
          prisma.chartOfAccount.create({
            data: {
              accountCode: `5100-${suffix}`,
              name: 'Payroll Expense',
              accountType: AccountType.EXPENSE,
              isPosting: true,
              isActive: true,
            },
          }),
          prisma.chartOfAccount.create({
            data: {
              accountCode: `4100-${suffix}`,
              name: 'Freight Revenue',
              accountType: AccountType.REVENUE,
              isPosting: true,
              isActive: true,
            },
          }),
        ]);

      arAccountId = arAcc.id;
      apAccountId = apAcc.id;
      bankAssetId = bankAcc.id;
      fxRevenueId = fxAcc.id;
      reEquityId = reAcc.id;
      expenseAccountId = expAcc.id;
      revenueAccountId = revAcc.id;

      await prisma.accountingConfig.create({
        data: {
          baseCurrencyId,
          fiscalYearStartMonth: 1,
          arControlAccountId: arAccountId,
          apControlAccountId: apAccountId,
          fxGainLossAccountId: fxRevenueId,
          retainedEarningsAccountId: reEquityId,
          isActive: true,
        },
      });

      const vendor = await prisma.vendor.create({
        data: {
          code: `V-${suffix}`,
          name: `Vendor ${suffix}`,
          vendorType: 'CARRIER',
        },
      });
      vendorId = vendor.id;

      const customer = await prisma.customer.create({
        data: {
          code: `C-${suffix}`,
          name: `Customer ${suffix}`,
        },
      });
      customerId = customer.id;

      const fy = await prisma.fiscalYear.create({
        data: {
          code: `FY2026-${suffix}`,
          name: 'FY 2026',
          startDate: new Date('2026-01-01T00:00:00.000Z'),
          endDate: new Date('2026-12-31T00:00:00.000Z'),
        },
      });
      fiscalYearId = fy.id;

      const period = await prisma.accountingPeriod.create({
        data: {
          fiscalYearId,
          periodCode: `FY26-06-${suffix}`,
          name: 'June 2026',
          startDate: new Date('2026-06-01T00:00:00.000Z'),
          endDate: new Date('2026-06-30T00:00:00.000Z'),
        },
      });
      periodId = period.id;
    }, 30_000);

    beforeEach(async () => {
      await prisma.accountingPeriod.update({
        where: { id: periodId },
        data: { status: 'OPEN', closedById: null, closedAt: null },
      });
    });

    afterAll(async () => {
      await prisma?.$disconnect();
      await prisma2?.$disconnect();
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

    async function createFixtureFor(
      workflow: 'AP_PAYMENT' | 'AR_INVOICE' | 'AR_NOTE' | 'AR_RECEIPT' | 'PAYROLL',
    ): Promise<string> {
      const uid = randomUUID().slice(0, 6).toUpperCase();
      if (workflow === 'AP_PAYMENT') {
        const pay = await prisma.apPayment.create({
          data: {
            paymentNumber: `APP-${uid}`,
            vendorId,
            currencyId: baseCurrencyId,
            baseCurrencyId,
            exchangeRate: new Prisma.Decimal('1'),
            paymentDate: txDate,
            amount: new Prisma.Decimal('100'),
            amountBase: new Prisma.Decimal('100'),
            paymentMethod: ApPaymentMethod.BANK_TRANSFER,
            bankGlAccountId: bankAssetId,
            status: ApPaymentStatus.APPROVED,
            createdById: actorId,
          },
        });
        return pay.id;
      }
      if (workflow === 'AR_INVOICE') {
        const inv = await prisma.arInvoice.create({
          data: {
            invoiceNumber: `INV-${uid}`,
            customerId,
            currencyId: baseCurrencyId,
            baseCurrencyId,
            exchangeRate: new Prisma.Decimal('1'),
            invoiceDate: txDate,
            dueDate: txDate,
            subtotalAmount: new Prisma.Decimal('100'),
            subtotalBase: new Prisma.Decimal('100'),
            taxAmount: new Prisma.Decimal('0'),
            totalAmount: new Prisma.Decimal('100'),
            totalBase: new Prisma.Decimal('100'),
            status: ArInvoiceStatus.APPROVED,
            createdById: actorId,
            lines: {
              create: [
                {
                  lineNumber: 1,
                  description: 'Freight Charge',
                  quantity: new Prisma.Decimal('1'),
                  unitPrice: new Prisma.Decimal('100'),
                  lineSubtotal: new Prisma.Decimal('100'),
                  taxAmount: new Prisma.Decimal('0'),
                  lineTotal: new Prisma.Decimal('100'),
                  revenueAccountId,
                },
              ],
            },
          },
        });
        return inv.id;
      }
      if (workflow === 'AR_NOTE') {
        const inv = await prisma.arInvoice.create({
          data: {
            invoiceNumber: `INV-N-${uid}`,
            customerId,
            currencyId: baseCurrencyId,
            baseCurrencyId,
            exchangeRate: new Prisma.Decimal('1'),
            invoiceDate: txDate,
            dueDate: txDate,
            subtotalAmount: new Prisma.Decimal('100'),
            subtotalBase: new Prisma.Decimal('100'),
            taxAmount: new Prisma.Decimal('0'),
            totalAmount: new Prisma.Decimal('100'),
            totalBase: new Prisma.Decimal('100'),
            status: ArInvoiceStatus.POSTED,
            createdById: actorId,
          },
        });
        const note = await prisma.arCreditDebitNote.create({
          data: {
            noteNumber: `CN-${uid}`,
            noteType: ArNoteType.CREDIT_NOTE,
            invoiceId: inv.id,
            customerId,
            currencyId: baseCurrencyId,
            baseCurrencyId,
            exchangeRate: new Prisma.Decimal('1'),
            noteDate: txDate,
            amount: new Prisma.Decimal('50'),
            amountBase: new Prisma.Decimal('50'),
            glAccountId: revenueAccountId,
            reason: 'Adjustment',
            status: 'DRAFT',
            createdById: actorId,
          },
        });
        return note.id;
      }
      if (workflow === 'AR_RECEIPT') {
        const rct = await prisma.arReceipt.create({
          data: {
            receiptNumber: `RCT-${uid}`,
            customerId,
            currencyId: baseCurrencyId,
            baseCurrencyId,
            exchangeRate: new Prisma.Decimal('1'),
            receiptDate: txDate,
            amount: new Prisma.Decimal('100'),
            amountBase: new Prisma.Decimal('100'),
            paymentMethod: ApPaymentMethod.BANK_TRANSFER,
            bankGlAccountId: bankAssetId,
            status: ArReceiptStatus.DRAFT,
            createdById: actorId,
          },
        });
        return rct.id;
      }

      const monthSeed = Math.floor(Math.random() * 100000) + 1000;
      const run = await prisma.payrollRun.create({
        data: {
          runNumber: `PR-${uid}`,
          year: 2026,
          month: monthSeed,
          totalGross: new Prisma.Decimal('1000'),
          totalDeductions: new Prisma.Decimal('0'),
          totalNet: new Prisma.Decimal('1000'),
          status: PayrollRunStatus.APPROVED,
          createdById: actorId,
        },
      });
      return run.id;
    }

    function invokePosting(
      workflow: 'AP_PAYMENT' | 'AR_INVOICE' | 'AR_NOTE' | 'AR_RECEIPT' | 'PAYROLL',
      targetPrisma: PrismaService,
      entityId: string,
    ) {
      if (workflow === 'AP_PAYMENT') {
        return new ApPaymentsService(targetPrisma).postPayment(entityId, actorId);
      }
      if (workflow === 'AR_INVOICE') {
        return new ArInvoicesService(targetPrisma).postInvoice(entityId, actorId);
      }
      if (workflow === 'AR_NOTE') {
        return new ArInvoicesService(targetPrisma).postNote(entityId, actorId);
      }
      if (workflow === 'AR_RECEIPT') {
        return new ArReceiptsService(targetPrisma).postReceipt(entityId, actorId);
      }
      return new PayrollService(targetPrisma).postPayrollToGl(
        entityId,
        {
          expenseAccountId,
          payableAccountId: apAccountId,
          postingDate: txDateIso,
        },
        actorId,
      );
    }

    const workflows = [
      'AP_PAYMENT',
      'AR_INVOICE',
      'AR_NOTE',
      'AR_RECEIPT',
      'PAYROLL',
    ] as const;

    it.each(workflows)(
      '%s rejects posting into an already CLOSED period with UnprocessableEntityException',
      async (workflow) => {
        const entityId = await createFixtureFor(workflow);
        await periodsService2.closePeriod(periodId, actorId);

        const targetPrisma =
          workflow === 'AP_PAYMENT'
            ? apPaymentsService2
            : workflow === 'AR_INVOICE' || workflow === 'AR_NOTE'
              ? arInvoicesService2
              : workflow === 'AR_RECEIPT'
                ? arReceiptsService2
                : payrollService2;

        expect(targetPrisma).toBeDefined();
        await expect(
          invokePosting(
            workflow,
            prisma2 as unknown as PrismaService,
            entityId,
          ),
        ).rejects.toBeInstanceOf(UnprocessableEntityException);
      },
    );

    it.each(workflows)(
      'Scenario A (%s): posting acquires FOR SHARE first; closePeriod waits until posting commits',
      async (workflow) => {
        const entityId = await createFixtureFor(workflow);
        const events: string[] = [];

        let markPostingLocked!: () => void;
        const postingLocked = new Promise<void>((r) => {
          markPostingLocked = r;
        });
        let releasePosting!: () => void;
        const postingGate = new Promise<void>((r) => {
          releasePosting = r;
        });

        const holdingPostingPrisma = createHoldingPrisma(prisma, async () => {
          events.push('posting_holding_for_share');
          markPostingLocked();
          await postingGate;
        });

        const postPromise = invokePosting(
          workflow,
          holdingPostingPrisma,
          entityId,
        ).then((res) => {
          events.push('posting_committed');
          return res;
        });

        await postingLocked;

        let closeFinished = false;
        const closePromise = periodsService2
          .closePeriod(periodId, actorId)
          .then((res) => {
            closeFinished = true;
            events.push('close_committed');
            return res;
          });

        await new Promise((r) => setTimeout(r, 150));
        expect(closeFinished).toBe(false);

        releasePosting();
        await Promise.all([postPromise, closePromise]);

        expect(events).toEqual([
          'posting_holding_for_share',
          'posting_committed',
          'close_committed',
        ]);
      },
    );

    it.each(workflows)(
      'Scenario B (%s): closePeriod acquires FOR UPDATE first; concurrent posting waits and rejects with UnprocessableEntityException',
      async (workflow) => {
        const entityId = await createFixtureFor(workflow);
        const events: string[] = [];

        let markCloseLocked!: () => void;
        const closeLocked = new Promise<void>((r) => {
          markCloseLocked = r;
        });
        let releaseClose!: () => void;
        const closeGate = new Promise<void>((r) => {
          releaseClose = r;
        });

        const holdingPeriodsService = new AccountingPeriodsService(
          createHoldingPrisma(prisma, async () => {
            events.push('close_holding_for_update');
            markCloseLocked();
            await closeGate;
          }),
        );

        const closePromise = holdingPeriodsService
          .closePeriod(periodId, actorId)
          .then((res) => {
            events.push('close_committed');
            return res;
          });

        await closeLocked;

        let postSettled = false;
        const postPromise = invokePosting(
          workflow,
          prisma2 as unknown as PrismaService,
          entityId,
        ).then(
          () => {
            postSettled = true;
            events.push('posting_succeeded_unexpectedly');
            return null;
          },
          (err) => {
            postSettled = true;
            events.push('posting_rejected');
            return err;
          },
        );

        await new Promise((r) => setTimeout(r, 150));
        expect(postSettled).toBe(false);

        releaseClose();
        await closePromise;
        const postErr = await postPromise;

        expect(postErr).toBeInstanceOf(UnprocessableEntityException);
        expect(events).toEqual([
          'close_holding_for_update',
          'close_committed',
          'posting_rejected',
        ]);
      },
    );
  },
);
