import {
  ConflictException,
  UnprocessableEntityException,
} from '@nestjs/common';
import {
  AccountType,
  ApBillStatus,
  ApPaymentBatchStatus,
  ApPaymentMethod,
  ChargeCategory,
  CreditCheckResult,
  CreditExposureSource,
  FxConversionPath,
  FxLegDirection,
  JobClosureStatus,
  JobOperationalStatus,
  JournalEntryStatus,
  PrismaClient,
} from '@prisma/client';
import { randomUUID } from 'node:crypto';
import { ApBillsService } from '../ap-bills/ap-bills.service.js';
import { ApprovalPolicyService } from '../approvals/approval-policy.service.js';
import { ApprovalTargetHandlerRegistry } from '../approvals/approval-target-handler.registry.js';
import { ApprovalWorkflowPolicyService } from '../approvals/approval-workflow-policy.service.js';
import { ApprovalsService } from '../approvals/approvals.service.js';
import { PrismaService } from '../database/prisma.service.js';
import { ExchangeRatesService } from '../exchange-rates/exchange-rates.service.js';
import { JournalsService } from '../journals/journals.service.js';
import { CurrenciesService } from './currencies.service.js';

const testDbUrl = process.env.TEST_DATABASE_URL;

describe.skipIf(!testDbUrl)('Currencies PostgreSQL Integration', () => {
  let prisma: PrismaClient;
  let prisma2: PrismaClient;
  let currenciesService: CurrenciesService;
  let exchangeRatesService: ExchangeRatesService;
  let journalsService: JournalsService;
  let apBillsService: ApBillsService;

  const runSuffix = randomUUID().slice(0, 6).toUpperCase();
  let actorId: string;
  let baseCurrencyId: string;
  let fyId: string;
  let periodId: string;
  let periodStartDate: Date;
  let arAccountId: string;
  let apAccountId: string;
  let expAccountId: string;

  const createdCurrencyIds: string[] = [];
  const createdExchangeRateIds: string[] = [];
  const createdCustomerIds: string[] = [];
  const createdVendorIds: string[] = [];
  const createdJournalIds: string[] = [];
  const createdApBillIds: string[] = [];
  const createdCoaIds: string[] = [];
  let createdFyId: string | null = null;
  let createdPeriodId: string | null = null;
  let createdAccountingConfigId: string | null = null;

  beforeAll(async () => {
    prisma = new PrismaClient({ datasources: { db: { url: testDbUrl } } });
    prisma2 = new PrismaClient({ datasources: { db: { url: testDbUrl } } });
    await prisma.$connect();
    await prisma2.$connect();

    const [dbRow] = await prisma.$queryRawUnsafe<Array<{ db: string }>>(
      'SELECT current_database() AS db',
    );
    if (dbRow?.db !== 'freight_forwarding_erp_test') {
      throw new Error(`Refusing to run PG tests against database "${dbRow?.db}"`);
    }

    currenciesService = new CurrenciesService(prisma as unknown as PrismaService);
    exchangeRatesService = new ExchangeRatesService(
      prisma as unknown as PrismaService,
    );

    const workflowService = new ApprovalWorkflowPolicyService();
    const policyService = new ApprovalPolicyService(
      prisma2 as unknown as PrismaService,
    );
    const registry = new ApprovalTargetHandlerRegistry();
    const approvalsService = new ApprovalsService(
      prisma2 as unknown as PrismaService,
      policyService,
      registry,
    );
    journalsService = new JournalsService(
      prisma2 as unknown as PrismaService,
      workflowService,
      approvalsService,
    );
    apBillsService = new ApBillsService(
      prisma2 as unknown as PrismaService,
      approvalsService,
      journalsService,
      workflowService,
    );

    const user = await prisma.user.create({
      data: {
        name: `Curr PG User ${runSuffix}`,
        email: `curr-pg-${runSuffix.toLowerCase()}@example.com`,
        passwordHash: 'hash',
      },
    });
    actorId = user.id;

    let baseCurr = await prisma.currency.findFirst({
      where: { isBase: true, isActive: true },
    });
    if (!baseCurr) {
      baseCurr = await prisma.currency.create({
        data: {
          code: `CB${runSuffix.slice(0, 4)}`,
          name: `Base ${runSuffix}`,
          isBase: true,
        },
      });
      createdCurrencyIds.push(baseCurr.id);
    }
    baseCurrencyId = baseCurr.id;

    const arAcc = await prisma.chartOfAccount.create({
      data: {
        accountCode: `CUR-AR-${runSuffix}`,
        name: `Cur AR ${runSuffix}`,
        accountType: AccountType.ASSET,
        isPosting: true,
        isActive: true,
      },
    });
    const apAcc = await prisma.chartOfAccount.create({
      data: {
        accountCode: `CUR-AP-${runSuffix}`,
        name: `Cur AP ${runSuffix}`,
        accountType: AccountType.LIABILITY,
        isPosting: true,
        isActive: true,
      },
    });
    const expAcc = await prisma.chartOfAccount.create({
      data: {
        accountCode: `CUR-EX-${runSuffix}`,
        name: `Cur EXP ${runSuffix}`,
        accountType: AccountType.EXPENSE,
        isPosting: true,
        isActive: true,
      },
    });
    arAccountId = arAcc.id;
    apAccountId = apAcc.id;
    expAccountId = expAcc.id;
    createdCoaIds.push(arAccountId, apAccountId, expAccountId);

    const activeCfg = await prisma.accountingConfig.findFirst({
      where: { isActive: true },
    });
    if (!activeCfg) {
      const retAcc = await prisma.chartOfAccount.create({
        data: {
          accountCode: `CUR-RE-${runSuffix}`,
          name: `Cur RE ${runSuffix}`,
          accountType: AccountType.EQUITY,
          isPosting: true,
          isActive: true,
        },
      });
      createdCoaIds.push(retAcc.id);
      const createdCfg = await prisma.accountingConfig.create({
        data: {
          baseCurrencyId,
          arControlAccountId: arAccountId,
          apControlAccountId: apAccountId,
          fxGainLossAccountId: expAccountId,
          retainedEarningsAccountId: retAcc.id,
          isActive: true,
        },
      });
      createdAccountingConfigId = createdCfg.id;
    }

    const fyResult = await prisma.$transaction(async (tx) => {
      await tx.$executeRawUnsafe('SELECT pg_advisory_xact_lock(998877661)');
      const [maxRow] = await tx.$queryRawUnsafe<Array<{ max_year: number | null }>>(
        'SELECT MAX(EXTRACT(YEAR FROM end_date))::int AS max_year FROM fiscal_years',
      );
      const nextYear = Math.max((maxRow?.max_year ?? 2025) + 1, 2030);
      const start = new Date(Date.UTC(nextYear, 0, 1));
      const end = new Date(Date.UTC(nextYear, 11, 31));
      const fy = await tx.fiscalYear.create({
        data: {
          code: `FY-CUR-${nextYear}-${runSuffix}`,
          name: `FY Currencies ${nextYear}`,
          startDate: start,
          endDate: end,
          status: 'OPEN',
        },
      });
      const period = await tx.accountingPeriod.create({
        data: {
          fiscalYearId: fy.id,
          periodCode: `P1-${nextYear}-${runSuffix}`,
          name: `P1 ${nextYear}`,
          startDate: start,
          endDate: new Date(Date.UTC(nextYear, 0, 31)),
          status: 'OPEN',
        },
      });
      return { fy, period };
    });

    fyId = fyResult.fy.id;
    periodId = fyResult.period.id;
    periodStartDate = fyResult.period.startDate;
    createdFyId = fyId;
    createdPeriodId = periodId;
  });

  afterAll(async () => {
    await prisma.auditLog.deleteMany({ where: { userId: actorId } });
    if (createdApBillIds.length > 0) {
      await prisma.apBillLine.deleteMany({
        where: { billId: { in: createdApBillIds } },
      });
      await prisma.apBill.deleteMany({
        where: { id: { in: createdApBillIds } },
      });
    }
    if (createdJournalIds.length > 0) {
      await prisma.journalEntryLine.deleteMany({
        where: { journalEntryId: { in: createdJournalIds } },
      });
      await prisma.journalEntry.deleteMany({
        where: { id: { in: createdJournalIds } },
      });
    }
    if (createdExchangeRateIds.length > 0) {
      await prisma.exchangeRate.deleteMany({
        where: { id: { in: createdExchangeRateIds } },
      });
    }
    if (createdCustomerIds.length > 0) {
      await prisma.customer.deleteMany({
        where: { id: { in: createdCustomerIds } },
      });
    }
    if (createdVendorIds.length > 0) {
      await prisma.vendor.deleteMany({
        where: { id: { in: createdVendorIds } },
      });
    }
    if (createdPeriodId) {
      await prisma.accountingPeriod.deleteMany({ where: { id: createdPeriodId } });
    }
    if (createdFyId) {
      await prisma.fiscalYear.deleteMany({ where: { id: createdFyId } });
    }
    if (createdAccountingConfigId) {
      await prisma.accountingConfig.deleteMany({
        where: { id: createdAccountingConfigId },
      });
    }
    if (createdCurrencyIds.length > 0) {
      await prisma.currency.deleteMany({
        where: { id: { in: createdCurrencyIds } },
      });
    }
    if (createdCoaIds.length > 0) {
      await prisma.chartOfAccount.deleteMany({
        where: { id: { in: createdCoaIds } },
      });
    }
    if (actorId) {
      await prisma.user.deleteMany({ where: { id: actorId } });
    }
    await prisma.$disconnect();
    await prisma2.$disconnect();
  });

  it('enforces single base currency (uq_currencies_single_base) and decimalPlaces bounds (chk_currencies_decimal_places)', async () => {
    await expect(
      currenciesService.createCurrency(
        { code: `B2${runSuffix}`, name: 'Second Base', isBase: true },
        actorId,
      ),
    ).rejects.toBeInstanceOf(ConflictException);

    await expect(
      prisma.$executeRawUnsafe(
        `INSERT INTO currencies (id, code, name, decimal_places, is_base, is_active) VALUES (gen_random_uuid(), 'B3${runSuffix.slice(0, 4)}', 'Raw Base', true::boolean, true, true)`,
      ),
    ).rejects.toThrow();

    await expect(
      prisma.$executeRawUnsafe(
        `INSERT INTO currencies (id, code, name, decimal_places, is_base, is_active) VALUES (gen_random_uuid(), 'BAD${runSuffix.slice(0, 3)}', 'Bad Decimals', 7, false, true)`,
      ),
    ).rejects.toThrow();
  });

  it('allows updating decimalPlaces when unused, then blocks decimalPlaces change once referenced by ExchangeRate/JournalEntry', async () => {
    const cur = await currenciesService.createCurrency(
      {
        code: `D1${runSuffix}`,
        name: `Dec Test ${runSuffix}`,
        symbol: 'D',
        decimalPlaces: 2,
      },
      actorId,
    );
    createdCurrencyIds.push(cur.id);

    const updated = await currenciesService.updateCurrency(
      cur.id,
      { decimalPlaces: 3, name: `Dec Updated ${runSuffix}` },
      actorId,
    );
    expect(updated.decimalPlaces).toBe(3);

    const je = await journalsService.createDraft(
      {
        fiscalYearId: fyId,
        accountingPeriodId: periodId,
        entryDate: periodStartDate.toISOString(),
        currencyId: cur.id,
        exchangeRate: '1.250000',
        description: `JE Dec ${runSuffix}`,
        lines: [
          { accountId: arAccountId, debitAmount: '10.00', creditAmount: '0' },
          { accountId: expAccountId, debitAmount: '0', creditAmount: '10.00' },
        ],
      },
      actorId,
    );
    createdJournalIds.push(je.id);

    await expect(
      currenciesService.updateCurrency(cur.id, { decimalPlaces: 2 }, actorId),
    ).rejects.toBeInstanceOf(ConflictException);
  });

  it('blocks deactivation of base currency, open ExchangeRate, active Customer/Vendor, DRAFT JournalEntry/ApBill, then succeeds when clean and rolls back audit log on failure', async () => {
    // 1. Base currency cannot be deactivated
    await expect(
      currenciesService.deactivateCurrency(baseCurrencyId, actorId),
    ).rejects.toBeInstanceOf(ConflictException);

    const cur = await currenciesService.createCurrency(
      { code: `L1${runSuffix}`, name: `Lifecycle ${runSuffix}` },
      actorId,
    );
    createdCurrencyIds.push(cur.id);

    // 2. Open ExchangeRate blocks deactivation
    const er = await exchangeRatesService.createExchangeRate(
      {
        fromCurrencyId: cur.id,
        toCurrencyId: baseCurrencyId,
        rate: '1.500000',
        effectiveFrom: '2026-01-01T00:00:00.000Z',
      },
      actorId,
    );
    createdExchangeRateIds.push(er.id);

    const auditCountBefore = await prisma.auditLog.count({
      where: { userId: actorId, action: 'CURRENCY_DEACTIVATED' },
    });

    await expect(
      currenciesService.deactivateCurrency(cur.id, actorId),
    ).rejects.toBeInstanceOf(ConflictException);

    // AuditLog rolled back on failure
    const auditCountAfter = await prisma.auditLog.count({
      where: { userId: actorId, action: 'CURRENCY_DEACTIVATED' },
    });
    expect(auditCountAfter).toBe(auditCountBefore);

    // Close exchange rate in the past -> no longer open
    await exchangeRatesService.updateExchangeRate(
      er.id,
      { effectiveTo: '2026-01-02T00:00:00.000Z' },
      actorId,
    );

    // 3. Active Customer blocks deactivation
    const cust = await prisma.customer.create({
      data: {
        code: `C-${runSuffix}`,
        name: `Cust ${runSuffix}`,
        defaultCurrencyId: cur.id,
        isActive: true,
      },
    });
    createdCustomerIds.push(cust.id);

    await expect(
      currenciesService.deactivateCurrency(cur.id, actorId),
    ).rejects.toBeInstanceOf(ConflictException);

    await prisma.customer.update({
      where: { id: cust.id },
      data: { isActive: false },
    });

    // 4. DRAFT JournalEntry blocks deactivation
    const je = await journalsService.createDraft(
      {
        fiscalYearId: fyId,
        accountingPeriodId: periodId,
        entryDate: periodStartDate.toISOString(),
        currencyId: cur.id,
        exchangeRate: '1.5',
        description: `JE Cur ${runSuffix}`,
        lines: [
          { accountId: arAccountId, debitAmount: '100.00', creditAmount: '0' },
          { accountId: expAccountId, debitAmount: '0', creditAmount: '100.00' },
        ],
      },
      actorId,
    );
    createdJournalIds.push(je.id);

    await expect(
      currenciesService.deactivateCurrency(cur.id, actorId),
    ).rejects.toBeInstanceOf(ConflictException);

    // Move JournalEntry to VOIDED (no longer in-flight)
    await prisma.journalEntry.update({
      where: { id: je.id },
      data: {
        status: JournalEntryStatus.VOIDED,
        voidedAt: new Date(),
        voidedById: actorId,
        voidReason: 'PG test cleanup',
      },
    });

    // 5. DRAFT ApBill blocks deactivation
    const vendor = await prisma.vendor.create({
      data: {
        code: `V-${runSuffix}`,
        name: `Vendor ${runSuffix}`,
        defaultCurrencyId: baseCurrencyId,
        isActive: true,
      },
    });
    createdVendorIds.push(vendor.id);

    const bill = await apBillsService.createDraft(
      {
        vendorId: vendor.id,
        vendorInvoiceNumber: `INV-CUR-${runSuffix}`,
        invoiceDate: periodStartDate.toISOString(),
        currencyId: cur.id,
        exchangeRate: '1.5',
        lines: [
          {
            expenseAccountId: expAccountId,
            description: 'Freight cost',
            quantity: '1',
            unitPrice: '50.00',
          },
        ],
      },
      actorId,
    );
    createdApBillIds.push(bill.id);

    await expect(
      currenciesService.deactivateCurrency(cur.id, actorId),
    ).rejects.toBeInstanceOf(ConflictException);

    // Delete DRAFT ApBill so it no longer blocks deactivation and cleans up cleanly
    await prisma.apBillLine.deleteMany({ where: { billId: bill.id } });
    await prisma.apBill.delete({ where: { id: bill.id } });
    const billIdx = createdApBillIds.indexOf(bill.id);
    if (billIdx >= 0) createdApBillIds.splice(billIdx, 1);

    // 6. Clean currency deactivates and writes audit log
    const deactivated = await currenciesService.deactivateCurrency(cur.id, actorId);
    expect(deactivated.isActive).toBe(false);

    const auditCountFinal = await prisma.auditLog.count({
      where: { userId: actorId, action: 'CURRENCY_DEACTIVATED' },
    });
    expect(auditCountFinal).toBe(auditCountBefore + 1);
  });

  it('serializes deactivateCurrency (FOR UPDATE) vs JournalsService.createDraft (FOR SHARE) using pg_stat_activity', async () => {
    const cur = await currenciesService.createCurrency(
      { code: `J2${runSuffix}`, name: `Race JE ${runSuffix}` },
      actorId,
    );
    createdCurrencyIds.push(cur.id);

    const journalService1 = new JournalsService(
      prisma as unknown as PrismaService,
      new ApprovalWorkflowPolicyService(),
      new ApprovalsService(
        prisma as unknown as PrismaService,
        new ApprovalPolicyService(prisma as unknown as PrismaService),
        new ApprovalTargetHandlerRegistry(),
      ),
    );

    let releaseHolder!: () => void;
    const holderReady = new Promise<void>((resolve) => {
      const waitHold = new Promise<void>((res) => {
        releaseHolder = res;
      });
      prisma
        .$transaction(async (tx) => {
          await tx.$queryRaw`
            SELECT id FROM currencies WHERE id = ${cur.id}::uuid FOR UPDATE
          `;
          resolve();
          await waitHold;
        })
        .catch(() => {});
    });

    await holderReady;

    const blockedJournalPromise = journalService1.createDraft(
      {
        fiscalYearId: fyId,
        accountingPeriodId: periodId,
        entryDate: periodStartDate.toISOString(),
        currencyId: cur.id,
        exchangeRate: '1.2',
        description: `Blocked JE ${runSuffix}`,
        lines: [
          { accountId: arAccountId, debitAmount: '10.00', creditAmount: '0' },
          { accountId: expAccountId, debitAmount: '0', creditAmount: '10.00' },
        ],
      },
      actorId,
    );

    // Wait for pg_stat_activity to observe the FOR SHARE lock wait on currencies
    let sawWait = false;
    for (let i = 0; i < 40; i += 1) {
      const waits = await prisma2.$queryRaw<Array<{ pid: number }>>`
        SELECT pid
        FROM pg_stat_activity
        WHERE datname = current_database()
          AND wait_event_type = 'Lock'
          AND query ILIKE '%FROM currencies%'
      `;
      if (waits.length > 0) {
        sawWait = true;
        break;
      }
      await new Promise((r) => setTimeout(r, 25));
    }
    expect(sawWait).toBe(true);

    // Release holder and now deactivate vs createDraft in parallel
    releaseHolder();
    const createdJe = await blockedJournalPromise;
    createdJournalIds.push(createdJe.id);
    await prisma.journalEntry.update({
      where: { id: createdJe.id },
      data: {
        status: JournalEntryStatus.VOIDED,
        voidedAt: new Date(),
        voidedById: actorId,
        voidReason: 'PG test cleanup',
      },
    });

    // Now race deactivateCurrency vs JournalsService.createDraft
    const [deactOutcome, jeOutcome] = await Promise.allSettled([
      currenciesService.deactivateCurrency(cur.id, actorId),
      journalsService.createDraft(
        {
          fiscalYearId: fyId,
          accountingPeriodId: periodId,
          entryDate: periodStartDate.toISOString(),
          currencyId: cur.id,
          exchangeRate: '1.2',
          description: `Race JE 2 ${runSuffix}`,
          lines: [
            { accountId: arAccountId, debitAmount: '10.00', creditAmount: '0' },
            { accountId: expAccountId, debitAmount: '0', creditAmount: '10.00' },
          ],
        },
        actorId,
      ),
    ]);

    if (jeOutcome.status === 'fulfilled') {
      createdJournalIds.push(jeOutcome.value.id);
    }

    // Invariant: NEVER both succeed (either deactivate wins and JE gets 422, or JE wins and deactivate gets 409)
    expect(
      deactOutcome.status === 'fulfilled' && jeOutcome.status === 'fulfilled',
    ).toBe(false);
    if (deactOutcome.status === 'fulfilled') {
      expect(jeOutcome.status).toBe('rejected');
      expect((jeOutcome as PromiseRejectedResult).reason).toBeInstanceOf(
        UnprocessableEntityException,
      );
    } else {
      expect(jeOutcome.status).toBe('fulfilled');
      expect(deactOutcome.reason).toBeInstanceOf(ConflictException);
    }
  });

  it('serializes deactivateCurrency (FOR UPDATE) vs ApBillsService.createDraft (FOR SHARE)', async () => {
    const cur = await currenciesService.createCurrency(
      { code: `A2${runSuffix}`, name: `Race AP ${runSuffix}` },
      actorId,
    );
    createdCurrencyIds.push(cur.id);

    const vendor = await prisma.vendor.create({
      data: {
        code: `V2-${runSuffix}`,
        name: `Vendor 2 ${runSuffix}`,
        defaultCurrencyId: baseCurrencyId,
        isActive: true,
      },
    });
    createdVendorIds.push(vendor.id);

    const [deactOutcome, billOutcome] = await Promise.allSettled([
      currenciesService.deactivateCurrency(cur.id, actorId),
      apBillsService.createDraft(
        {
          vendorId: vendor.id,
          vendorInvoiceNumber: `INV-RACE-${runSuffix}`,
          invoiceDate: periodStartDate.toISOString(),
          currencyId: cur.id,
          exchangeRate: '1.2',
          lines: [
            {
              expenseAccountId: expAccountId,
              description: 'Race cost',
              quantity: '1',
              unitPrice: '25.00',
            },
          ],
        },
        actorId,
      ),
    ]);

    if (billOutcome.status === 'fulfilled') {
      createdApBillIds.push(billOutcome.value.id);
    }

    expect(
      deactOutcome.status === 'fulfilled' && billOutcome.status === 'fulfilled',
    ).toBe(false);
    if (deactOutcome.status === 'fulfilled') {
      expect(billOutcome.status).toBe('rejected');
      expect((billOutcome as PromiseRejectedResult).reason).toBeInstanceOf(
        UnprocessableEntityException,
      );
    } else {
      expect(billOutcome.status).toBe('fulfilled');
      expect(deactOutcome.reason).toBeInstanceOf(ConflictException);
    }
  });

  it('blocks deactivation on PROCESSING and AWAITING_APPROVAL payment batches, and allows deactivation on COMPLETED, FAILED, or CANCELLED batches', async () => {
    const cur = await currenciesService.createCurrency(
      { code: `PB${runSuffix}`, name: `PayBatch ${runSuffix}` },
      actorId,
    );
    createdCurrencyIds.push(cur.id);

    const vendor = await prisma.vendor.create({
      data: {
        code: `VPB-${runSuffix}`,
        name: `Vendor PB ${runSuffix}`,
        defaultCurrencyId: baseCurrencyId,
        isActive: true,
      },
    });
    createdVendorIds.push(vendor.id);

    const bill = await apBillsService.createDraft(
      {
        vendorId: vendor.id,
        vendorInvoiceNumber: `INV-PB-${runSuffix}`,
        invoiceDate: periodStartDate.toISOString(),
        currencyId: cur.id,
        exchangeRate: '1.2',
        lines: [
          {
            expenseAccountId: expAccountId,
            description: 'Batch cost',
            quantity: '1',
            unitPrice: '40.00',
          },
        ],
      },
      actorId,
    );

    let batchId: string | null = null;
    let batchItemId: string | null = null;

    try {
      // Move bill to POSTED via trigger-safe update so ApBill itself is not an in-flight blocker
      await prisma.$executeRawUnsafe(`ALTER TABLE ap_bills DISABLE TRIGGER trg_ap_bills_immutability`);
      await prisma.$executeRawUnsafe(`ALTER TABLE ap_bills DISABLE TRIGGER trg_ap_bills_validate_commit`);
      await prisma.apBill.update({
        where: { id: bill.id },
        data: { status: ApBillStatus.POSTED },
      });
      await prisma.$executeRawUnsafe(`ALTER TABLE ap_bills ENABLE TRIGGER trg_ap_bills_validate_commit`);
      await prisma.$executeRawUnsafe(`ALTER TABLE ap_bills ENABLE TRIGGER trg_ap_bills_immutability`);

      const batch = await prisma.apPaymentBatch.create({
        data: {
          batchNumber: `PB-${runSuffix}`,
          paymentDate: periodStartDate,
          paymentMethod: ApPaymentMethod.BANK_TRANSFER,
          status: ApPaymentBatchStatus.PROCESSING,
          createdById: actorId,
        },
      });
      batchId = batch.id;
      const batchItem = await prisma.apPaymentBatchItem.create({
        data: {
          batchId: batch.id,
          billId: bill.id,
          vendorId: vendor.id,
          currencyId: cur.id,
          bankGlAccountId: arAccountId,
          paymentMethod: ApPaymentMethod.BANK_TRANSFER,
          scheduledAmount: '40.00',
        },
      });
      batchItemId = batchItem.id;

      // PROCESSING blocks deactivation
      await expect(
        currenciesService.deactivateCurrency(cur.id, actorId),
      ).rejects.toBeInstanceOf(ConflictException);

      // AWAITING_APPROVAL blocks deactivation
      await prisma.apPaymentBatch.update({
        where: { id: batch.id },
        data: { status: ApPaymentBatchStatus.AWAITING_APPROVAL },
      });
      await expect(
        currenciesService.deactivateCurrency(cur.id, actorId),
      ).rejects.toBeInstanceOf(ConflictException);

      // Terminal statuses (FAILED, CANCELLED, COMPLETED) do NOT block deactivation
      for (const terminalStatus of [
        ApPaymentBatchStatus.FAILED,
        ApPaymentBatchStatus.CANCELLED,
        ApPaymentBatchStatus.COMPLETED,
      ]) {
        await prisma.apPaymentBatch.update({
          where: { id: batch.id },
          data: { status: terminalStatus },
        });
        const res = await currenciesService.deactivateCurrency(cur.id, actorId);
        expect(res.isActive).toBe(false);
        await prisma.currency.update({
          where: { id: cur.id },
          data: { isActive: true },
        });
      }
    } finally {
      if (batchItemId) {
        await prisma.apPaymentBatchItem.deleteMany({ where: { id: batchItemId } });
      }
      if (batchId) {
        await prisma.apPaymentBatch.deleteMany({ where: { id: batchId } });
      }
      await prisma.$executeRawUnsafe(`ALTER TABLE ap_bills DISABLE TRIGGER trg_ap_bills_immutability`);
      await prisma.$executeRawUnsafe(`ALTER TABLE ap_bill_lines DISABLE TRIGGER trg_ap_bill_lines_immutability`);
      await prisma.$executeRawUnsafe(`ALTER TABLE ap_bill_lines DISABLE TRIGGER trg_ap_bill_lines_validate_commit`);
      await prisma.apBillLine.deleteMany({ where: { billId: bill.id } });
      await prisma.apBill.deleteMany({ where: { id: bill.id } });
      await prisma.$executeRawUnsafe(`ALTER TABLE ap_bill_lines ENABLE TRIGGER trg_ap_bill_lines_validate_commit`);
      await prisma.$executeRawUnsafe(`ALTER TABLE ap_bill_lines ENABLE TRIGGER trg_ap_bill_lines_immutability`);
      await prisma.$executeRawUnsafe(`ALTER TABLE ap_bills ENABLE TRIGGER trg_ap_bills_immutability`);
    }
  });

  it('blocks decimalPlaces changes independently for CostingLine, VendorRateResponseLine, and CustomerCreditCheckFxLeg (from & to)', async () => {
    const cust = await prisma.customer.create({
      data: {
        code: `CD-${runSuffix}`,
        name: `Cust Dec ${runSuffix}`,
        defaultCurrencyId: baseCurrencyId,
      },
    });
    const vendor = await prisma.vendor.create({
      data: {
        code: `VD-${runSuffix}`,
        name: `Vendor Dec ${runSuffix}`,
        defaultCurrencyId: baseCurrencyId,
      },
    });
    const chargeCode = await prisma.chargeCode.create({
      data: {
        code: `CHD-${runSuffix}`,
        name: `Charge Dec ${runSuffix}`,
        category: ChargeCategory.FREIGHT,
      },
    });
    const enq = await prisma.salesEnquiry.create({
      data: {
        enquiryNo: `ENQD-${runSuffix}`,
        customerId: cust.id,
        mode: 'SEA',
      },
    });

    // 1. CostingLine.currencyId
    const cCost = await currenciesService.createCurrency(
      { code: `CL${runSuffix}`, name: `CostingLine ${runSuffix}`, decimalPlaces: 2 },
      actorId,
    );
    createdCurrencyIds.push(cCost.id);
    const costing = await prisma.costing.create({
      data: { costingNo: `CST-${runSuffix}`, enquiryId: enq.id },
    });
    const cv = await prisma.costingVersion.create({
      data: {
        costingId: costing.id,
        versionNo: 1,
        currencyId: baseCurrencyId,
        exchangeRateSnapshot: 1,
        totalBuying: 100,
        marginAmount: 10,
        marginPercent: 10,
        totalSelling: 110,
        validUntil: new Date('2030-01-01'),
      },
    });
    const cl = await prisma.costingLine.create({
      data: {
        costingVersionId: cv.id,
        lineNo: 1,
        chargeCodeId: chargeCode.id,
        buyingRate: 100,
        margin: 10,
        sellingRate: 110,
        currencyId: cCost.id,
        exchangeRateSnapshot: 1,
      },
    });

    await expect(
      currenciesService.updateCurrency(cCost.id, { decimalPlaces: 3 }, actorId),
    ).rejects.toBeInstanceOf(ConflictException);

    // 2. VendorRateResponseLine.currencyId
    const cVrr = await currenciesService.createCurrency(
      { code: `VR${runSuffix}`, name: `VRRLine ${runSuffix}`, decimalPlaces: 2 },
      actorId,
    );
    createdCurrencyIds.push(cVrr.id);
    const rr = await prisma.vendorRateRequest.create({
      data: {
        requestNo: `VRR-${runSuffix}`,
        enquiryId: enq.id,
        mode: 'SEA',
      },
    });
    const rri = await prisma.vendorRateRequestItem.create({
      data: {
        rateRequestId: rr.id,
        lineNo: 1,
        chargeCodeId: chargeCode.id,
      },
    });
    const rec = await prisma.vendorRateRequestRecipient.create({
      data: {
        rateRequestId: rr.id,
        vendorId: vendor.id,
        recipientEmail: `vendor-${runSuffix.toLowerCase()}@example.com`,
      },
    });
    const resp = await prisma.vendorRateResponse.create({
      data: {
        recipientId: rec.id,
        revisionNo: 1,
        currencyId: baseCurrencyId,
        exchangeRateSnapshot: 1,
        totalQuotedAmount: 50,
      },
    });
    const rrl = await prisma.vendorRateResponseLine.create({
      data: {
        rateResponseId: resp.id,
        rateRequestItemId: rri.id,
        chargeCodeId: chargeCode.id,
        amount: 50,
        currencyId: cVrr.id,
      },
    });

    await expect(
      currenciesService.updateCurrency(cVrr.id, { decimalPlaces: 3 }, actorId),
    ).rejects.toBeInstanceOf(ConflictException);

    // 3. CustomerCreditCheckFxLeg.fromCurrencyId & toCurrencyId
    const cLegFrom = await currenciesService.createCurrency(
      { code: `LF${runSuffix}`, name: `LegFrom ${runSuffix}`, decimalPlaces: 2 },
      actorId,
    );
    const cLegTo = await currenciesService.createCurrency(
      { code: `LT${runSuffix}`, name: `LegTo ${runSuffix}`, decimalPlaces: 2 },
      actorId,
    );
    createdCurrencyIds.push(cLegFrom.id, cLegTo.id);

    const erLeg = await exchangeRatesService.createExchangeRate(
      {
        fromCurrencyId: cLegFrom.id,
        toCurrencyId: cLegTo.id,
        rate: '1.150000',
        effectiveFrom: '2026-01-01T00:00:00.000Z',
        effectiveTo: '2026-01-02T00:00:00.000Z',
      },
      actorId,
    );
    const qt = await prisma.quotation.create({
      data: { quotationNo: `QTD-${runSuffix}`, enquiryId: enq.id, customerId: cust.id },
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
        bookingNo: `BKD-${runSuffix}`,
        quotationVersionId: qv.id,
        customerId: cust.id,
        mode: 'SEA',
      },
    });
    const job = await prisma.job.create({
      data: {
        jobNo: `JOBD-${runSuffix}`,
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
    const cc = await prisma.customerCreditCheck.create({
      data: {
        customerId: cust.id,
        jobId: job.id,
        currencyId: baseCurrencyId,
        openInvoicesAmount: 0,
        unbilledJobsAmount: 0,
        newJobBudgetAmount: 100,
        creditLimitSnapshot: 1000,
        result: CreditCheckResult.PASS,
        checkedById: actorId,
      },
    });
    const ccl = await prisma.customerCreditCheckLine.create({
      data: {
        creditCheckId: cc.id,
        sourceType: CreditExposureSource.NEW_JOB,
        sourceJobId: job.id,
        originalCurrencyId: baseCurrencyId,
        originalAmount: 100,
        targetCurrencyId: baseCurrencyId,
        conversionPath: FxConversionPath.DIRECT,
        finalAppliedRate: 1.15,
        convertedAmount: 115,
        roundingScale: 2,
      },
    });
    const fxLeg = await prisma.customerCreditCheckFxLeg.create({
      data: {
        creditCheckLineId: ccl.id,
        legOrder: 1,
        exchangeRateId: erLeg.id,
        fromCurrencyId: cLegFrom.id,
        toCurrencyId: cLegTo.id,
        direction: FxLegDirection.DIRECT,
        storedRate: 1.15,
        effectiveRate: 1.15,
        rateEffectiveFrom: new Date('2026-01-01T12:00:00.000Z'),
      },
    });

    try {
      await expect(
        currenciesService.updateCurrency(cLegFrom.id, { decimalPlaces: 3 }, actorId),
      ).rejects.toBeInstanceOf(ConflictException);
      await expect(
        currenciesService.updateCurrency(cLegTo.id, { decimalPlaces: 3 }, actorId),
      ).rejects.toBeInstanceOf(ConflictException);
    } finally {
      await prisma.customerCreditCheckFxLeg.deleteMany({ where: { id: fxLeg.id } });
      await prisma.customerCreditCheckLine.deleteMany({ where: { id: ccl.id } });
      await prisma.customerCreditCheck.deleteMany({ where: { id: cc.id } });
      await prisma.job.deleteMany({ where: { id: job.id } });
      await prisma.booking.deleteMany({ where: { id: bkg.id } });
      await prisma.quotationVersion.deleteMany({ where: { id: qv.id } });
      await prisma.quotation.deleteMany({ where: { id: qt.id } });
      await prisma.exchangeRate.deleteMany({ where: { id: erLeg.id } });
      await prisma.vendorRateResponseLine.deleteMany({ where: { id: rrl.id } });
      await prisma.vendorRateResponse.deleteMany({ where: { id: resp.id } });
      await prisma.vendorRateRequestRecipient.deleteMany({ where: { id: rec.id } });
      await prisma.vendorRateRequestItem.deleteMany({ where: { id: rri.id } });
      await prisma.vendorRateRequest.deleteMany({ where: { id: rr.id } });
      await prisma.costingLine.deleteMany({ where: { id: cl.id } });
      await prisma.costingVersion.deleteMany({ where: { id: cv.id } });
      await prisma.costing.deleteMany({ where: { id: costing.id } });
      await prisma.salesEnquiry.deleteMany({ where: { id: enq.id } });
      await prisma.chargeCode.deleteMany({ where: { id: chargeCode.id } });
      await prisma.vendor.deleteMany({ where: { id: vendor.id } });
      await prisma.customer.deleteMany({ where: { id: cust.id } });
    }
  });
});
