import {
  ConflictException,
  UnprocessableEntityException,
} from '@nestjs/common';
import {
  AccountType,
  ApBillStatus,
  ChargeCategory,
  CostingVersionStatus,
  JobClosureStatus,
  JobOperationalStatus,
  JournalEntryStatus,
  PrismaClient,
  QuotationStatus,
  QuotationVersionStatus,
  RateRequestStatus,
  TransportMode,
} from '@prisma/client';
import { randomUUID } from 'node:crypto';
import { ApBillsService } from '../ap-bills/ap-bills.service.js';
import { ApprovalPolicyService } from '../approvals/approval-policy.service.js';
import { ApprovalTargetHandlerRegistry } from '../approvals/approval-target-handler.registry.js';
import { ApprovalWorkflowPolicyService } from '../approvals/approval-workflow-policy.service.js';
import { ApprovalsService } from '../approvals/approvals.service.js';
import { ChartOfAccountsService } from '../chart-of-accounts/chart-of-accounts.service.js';
import { PrismaService } from '../database/prisma.service.js';
import { JournalsService } from '../journals/journals.service.js';
import { TaxTypesService } from '../tax-types/tax-types.service.js';
import { ChargeCodesService } from './charge-codes.service.js';

const testDbUrl = process.env.TEST_DATABASE_URL;

describe.skipIf(!testDbUrl)('ChargeCodes PostgreSQL Integration', () => {
  let prisma: PrismaClient;
  let prisma2: PrismaClient;
  let chargeCodesService: ChargeCodesService;
  let chargeCodesService2: ChargeCodesService;
  let coaService: ChartOfAccountsService;
  let coaService2: ChartOfAccountsService;
  let taxTypesService: TaxTypesService;
  let journalsService: JournalsService;
  let journalsService2: JournalsService;
  let apBillsService: ApBillsService;
  let apBillsService2: ApBillsService;

  const runSuffix = randomUUID().slice(0, 6).toUpperCase();
  let actorId: string;
  let baseCurrencyId: string;
  let fxCurrencyId: string;
  let fyId: string;
  let periodId: string;
  let periodStartDate: Date;
  let arAccountId: string;
  let apAccountId: string;
  let revAccountId: string;
  let expAccountId: string;
  let taxAccountId: string;
  let vendorId: string;
  let customerId: string;
  let countryId: string;

  const createdChargeCodeIds: string[] = [];
  const createdTaxTypeIds: string[] = [];
  const createdBillIds: string[] = [];
  const createdJournalIds: string[] = [];
  const createdCoaIds: string[] = [];
  const createdCurrencyIds: string[] = [];
  const createdRateCardIds: string[] = [];
  const createdRateRequestItemIds: string[] = [];
  const createdRateRequestIds: string[] = [];
  const createdCostingLineIds: string[] = [];
  const createdCostingVersionIds: string[] = [];
  const createdCostingIds: string[] = [];
  const createdQuotationLineIds: string[] = [];
  const createdQuotationVersionIds: string[] = [];
  const createdQuotationIds: string[] = [];
  const createdJobBudgetLineIds: string[] = [];
  const createdJobAdditionalCostIds: string[] = [];
  const createdJobIds: string[] = [];
  const createdBookingIds: string[] = [];
  const createdEnquiryIds: string[] = [];
  let createdVendorId: string | null = null;
  let createdCustomerId: string | null = null;
  let createdCountryId: string | null = null;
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

    chargeCodesService = new ChargeCodesService(prisma as unknown as PrismaService);
    chargeCodesService2 = new ChargeCodesService(prisma2 as unknown as PrismaService);
    coaService = new ChartOfAccountsService(prisma as unknown as PrismaService);
    coaService2 = new ChartOfAccountsService(prisma2 as unknown as PrismaService);
    taxTypesService = new TaxTypesService(prisma as unknown as PrismaService);

    const makeJournals = (client: PrismaClient) =>
      new JournalsService(
        client as unknown as PrismaService,
        new ApprovalWorkflowPolicyService(),
        new ApprovalsService(
          client as unknown as PrismaService,
          new ApprovalPolicyService(client as unknown as PrismaService),
          new ApprovalTargetHandlerRegistry(),
        ),
      );
    journalsService = makeJournals(prisma);
    journalsService2 = makeJournals(prisma2);

    const makeApBills = (client: PrismaClient, jeSvc: JournalsService) =>
      new ApBillsService(
        client as unknown as PrismaService,
        new ApprovalWorkflowPolicyService(),
        new ApprovalsService(
          client as unknown as PrismaService,
          new ApprovalPolicyService(client as unknown as PrismaService),
          new ApprovalTargetHandlerRegistry(),
        ),
        jeSvc,
      );
    apBillsService = makeApBills(prisma, journalsService);
    apBillsService2 = makeApBills(prisma2, journalsService2);

    const existingUser = await prisma.user.findFirst({ select: { id: true } });
    if (!existingUser) {
      throw new Error('Expected at least one seeded user in test database');
    }
    actorId = existingUser.id;

    const existingConfig = await prisma.accountingConfig.findFirst({
      where: { isActive: true },
    });
    if (existingConfig) {
      baseCurrencyId = existingConfig.baseCurrencyId;
      arAccountId = existingConfig.arControlAccountId;
      apAccountId = existingConfig.apControlAccountId;
    } else {
      const baseCurr = await prisma.currency.create({
        data: {
          code: `B${runSuffix.slice(0, 2)}`,
          name: `Base ${runSuffix}`,
          symbol: '$',
          decimalPlaces: 2,
          isActive: true,
        },
      });
      baseCurrencyId = baseCurr.id;
      createdCurrencyIds.push(baseCurr.id);

      const ar = await prisma.chartOfAccount.create({
        data: {
          accountCode: `CC-AR-${runSuffix}`,
          name: 'AR Control',
          accountType: AccountType.ASSET,
          isPosting: true,
          isActive: true,
        },
      });
      const ap = await prisma.chartOfAccount.create({
        data: {
          accountCode: `CC-AP-${runSuffix}`,
          name: 'AP Control',
          accountType: AccountType.LIABILITY,
          isPosting: true,
          isActive: true,
        },
      });
      arAccountId = ar.id;
      apAccountId = ap.id;
      createdCoaIds.push(ar.id, ap.id);

      const cfg = await prisma.accountingConfig.create({
        data: {
          baseCurrencyId,
          arControlAccountId: arAccountId,
          apControlAccountId: apAccountId,
          isActive: true,
        },
      });
      createdAccountingConfigId = cfg.id;
    }

    const fxCurr = await prisma.currency.create({
      data: {
        code: `F${runSuffix.slice(0, 2)}`,
        name: `FX ${runSuffix}`,
        symbol: 'E',
        decimalPlaces: 2,
        isActive: true,
      },
    });
    fxCurrencyId = fxCurr.id;
    createdCurrencyIds.push(fxCurr.id);

    const [revAcct, expAcct, taxAcct] = await Promise.all([
      prisma.chartOfAccount.create({
        data: {
          accountCode: `CC-REV-${runSuffix}`,
          name: 'Freight Revenue',
          accountType: AccountType.REVENUE,
          isPosting: true,
          isActive: true,
        },
      }),
      prisma.chartOfAccount.create({
        data: {
          accountCode: `CC-EXP-${runSuffix}`,
          name: 'Freight Cost',
          accountType: AccountType.EXPENSE,
          isPosting: true,
          isActive: true,
        },
      }),
      prisma.chartOfAccount.create({
        data: {
          accountCode: `CC-TAX-${runSuffix}`,
          name: 'Input Tax',
          accountType: AccountType.ASSET,
          isPosting: true,
          isActive: true,
        },
      }),
    ]);
    revAccountId = revAcct.id;
    expAccountId = expAcct.id;
    taxAccountId = taxAcct.id;
    createdCoaIds.push(revAcct.id, expAcct.id, taxAcct.id);

    const openPeriod = await prisma.accountingPeriod.findFirst({
      where: { status: 'OPEN', fiscalYear: { status: 'OPEN' } },
      orderBy: { startDate: 'asc' },
    });
    if (openPeriod) {
      fyId = openPeriod.fiscalYearId;
      periodId = openPeriod.id;
      periodStartDate = openPeriod.startDate;
    } else {
      const fy = await prisma.fiscalYear.create({
        data: {
          name: `FY-CC-${runSuffix}`,
          startDate: new Date('2096-01-01T00:00:00Z'),
          endDate: new Date('2096-12-31T00:00:00Z'),
          status: 'OPEN',
        },
      });
      createdFyId = fy.id;
      const apPeriod = await prisma.accountingPeriod.create({
        data: {
          fiscalYearId: fy.id,
          periodNumber: 1,
          name: 'Jan 2096',
          startDate: new Date('2096-01-01T00:00:00Z'),
          endDate: new Date('2096-01-31T00:00:00Z'),
          status: 'OPEN',
        },
      });
      createdPeriodId = apPeriod.id;
      fyId = fy.id;
      periodId = apPeriod.id;
      periodStartDate = apPeriod.startDate;
    }

    const existingCountry = await prisma.country.findFirst({
      where: { isActive: true },
      select: { id: true },
    });
    if (existingCountry) {
      countryId = existingCountry.id;
    } else {
      const c = await prisma.country.create({
        data: { code: runSuffix.slice(0, 2), name: `CC Country ${runSuffix}`, isActive: true },
      });
      countryId = c.id;
      createdCountryId = c.id;
    }

    const v = await prisma.vendor.create({
      data: {
        code: `VCC-${runSuffix}`,
        name: `CC Vendor ${runSuffix}`,
        vendorType: 'CARRIER',
        countryId,
        isActive: true,
      },
    });
    vendorId = v.id;
    createdVendorId = v.id;

    const cust = await prisma.customer.create({
      data: {
        code: `CCC-${runSuffix}`,
        name: `CC Customer ${runSuffix}`,
        countryId,
        isActive: true,
      },
    });
    customerId = cust.id;
    createdCustomerId = cust.id;
  });

  afterAll(async () => {
    await prisma.auditLog.deleteMany({
      where: {
        OR: [
          ...createdChargeCodeIds.map((id) => ({ description: { contains: id } })),
          ...createdTaxTypeIds.map((id) => ({ description: { contains: id } })),
          ...createdBillIds.map((id) => ({ description: { contains: id } })),
          ...createdJournalIds.map((id) => ({ description: { contains: id } })),
          ...createdCoaIds.map((id) => ({ description: { contains: id } })),
        ],
      },
    });
    if (createdJournalIds.length > 0) {
      await prisma.journalEntryLine.deleteMany({
        where: { journalEntryId: { in: createdJournalIds } },
      });
      await prisma.journalEntry.deleteMany({
        where: { id: { in: createdJournalIds } },
      });
    }
    if (createdBillIds.length > 0) {
      await prisma.apBillLine.deleteMany({
        where: { billId: { in: createdBillIds } },
      });
      await prisma.apBill.deleteMany({ where: { id: { in: createdBillIds } } });
    }
    if (createdJobAdditionalCostIds.length > 0) {
      await prisma.jobAdditionalCost.deleteMany({
        where: { id: { in: createdJobAdditionalCostIds } },
      });
    }
    if (createdJobBudgetLineIds.length > 0) {
      await prisma.jobBudgetLine.deleteMany({
        where: { id: { in: createdJobBudgetLineIds } },
      });
    }
    if (createdJobIds.length > 0) {
      await prisma.job.deleteMany({ where: { id: { in: createdJobIds } } });
    }
    if (createdBookingIds.length > 0) {
      await prisma.booking.deleteMany({ where: { id: { in: createdBookingIds } } });
    }
    if (createdQuotationLineIds.length > 0) {
      await prisma.quotationLine.deleteMany({
        where: { id: { in: createdQuotationLineIds } },
      });
    }
    if (createdQuotationVersionIds.length > 0) {
      await prisma.quotationVersion.deleteMany({
        where: { id: { in: createdQuotationVersionIds } },
      });
    }
    if (createdQuotationIds.length > 0) {
      await prisma.quotation.deleteMany({
        where: { id: { in: createdQuotationIds } },
      });
    }
    if (createdCostingLineIds.length > 0) {
      await prisma.costingLine.deleteMany({
        where: { id: { in: createdCostingLineIds } },
      });
    }
    if (createdCostingVersionIds.length > 0) {
      await prisma.costingVersion.deleteMany({
        where: { id: { in: createdCostingVersionIds } },
      });
    }
    if (createdCostingIds.length > 0) {
      await prisma.costing.deleteMany({ where: { id: { in: createdCostingIds } } });
    }
    if (createdRateRequestItemIds.length > 0) {
      await prisma.vendorRateRequestItem.deleteMany({
        where: { id: { in: createdRateRequestItemIds } },
      });
    }
    if (createdRateRequestIds.length > 0) {
      await prisma.vendorRateRequest.deleteMany({
        where: { id: { in: createdRateRequestIds } },
      });
    }
    if (createdEnquiryIds.length > 0) {
      await prisma.salesEnquiry.deleteMany({
        where: { id: { in: createdEnquiryIds } },
      });
    }
    if (createdRateCardIds.length > 0) {
      await prisma.vendorRateCard.deleteMany({
        where: { id: { in: createdRateCardIds } },
      });
    }
    if (createdChargeCodeIds.length > 0) {
      await prisma.chargeCode.deleteMany({
        where: { id: { in: createdChargeCodeIds } },
      });
    }
    if (createdTaxTypeIds.length > 0) {
      await prisma.taxType.deleteMany({ where: { id: { in: createdTaxTypeIds } } });
    }
    if (createdVendorId) {
      await prisma.vendor.delete({ where: { id: createdVendorId } });
    }
    if (createdCustomerId) {
      await prisma.customer.delete({ where: { id: createdCustomerId } });
    }
    if (createdCountryId) {
      await prisma.country.delete({ where: { id: createdCountryId } });
    }
    if (createdPeriodId) {
      await prisma.accountingPeriod.delete({ where: { id: createdPeriodId } });
    }
    if (createdFyId) {
      await prisma.fiscalYear.delete({ where: { id: createdFyId } });
    }
    if (createdAccountingConfigId) {
      await prisma.accountingConfig.delete({
        where: { id: createdAccountingConfigId },
      });
    }
    if (createdCoaIds.length > 0) {
      await prisma.chartOfAccount.deleteMany({
        where: { id: { in: createdCoaIds } },
      });
    }
    if (createdCurrencyIds.length > 0) {
      await prisma.currency.deleteMany({
        where: { id: { in: createdCurrencyIds } },
      });
    }
    await prisma.$disconnect();
    await prisma2.$disconnect();
  });

  it('persists ChargeCode, validates COA/TaxType, enforces COA safeguards, and rolls back on AuditLog failure', async () => {
    const tt = await taxTypesService.createTaxType(
      {
        code: `CCTX-${runSuffix}`,
        name: 'CC VAT 5%',
        percentage: '5.000',
        ledgerAccountId: taxAccountId,
      },
      actorId,
    );
    createdTaxTypeIds.push(tt.id);

    const cc = await chargeCodesService.createChargeCode(
      {
        code: ` ofrt-${runSuffix.toLowerCase()} `,
        name: 'Ocean Freight',
        category: ChargeCategory.FREIGHT,
        defaultTaxTypeId: tt.id,
        revenueAccountId: revAccountId,
        costAccountId: expAccountId,
      },
      actorId,
    );
    createdChargeCodeIds.push(cc.id);

    expect(cc.code).toBe(`OFRT-${runSuffix}`);
    expect(cc.revenueAccountId).toBe(revAccountId);
    expect(cc.costAccountId).toBe(expAccountId);

    // COA deactivateAccount & isPosting:false blocked by active ChargeCode
    await expect(coaService.deactivateAccount(revAccountId, actorId)).rejects.toThrow(
      ConflictException,
    );
    await expect(coaService.deactivateAccount(expAccountId, actorId)).rejects.toThrow(
      ConflictException,
    );
    await expect(
      coaService.updateAccount(revAccountId, { isPosting: false }, actorId),
    ).rejects.toThrow(ConflictException);
    await expect(
      coaService.updateAccount(taxAccountId, { isPosting: false }, actorId),
    ).rejects.toThrow(ConflictException);

    // AuditLog failure rolls back update
    const fnName = `fn_test_cc_audit_${runSuffix.toLowerCase()}`;
    const trgName = `trg_test_cc_audit_${runSuffix.toLowerCase()}`;
    try {
      await prisma.$executeRawUnsafe(`
        CREATE OR REPLACE FUNCTION "${fnName}"()
        RETURNS TRIGGER LANGUAGE plpgsql AS $$
        BEGIN
          RAISE EXCEPTION 'Simulated audit failure' USING ERRCODE = 'P0001';
        END; $$;
      `);
      await prisma.$executeRawUnsafe(`
        CREATE TRIGGER "${trgName}"
        BEFORE INSERT ON "audit_logs"
        FOR EACH ROW
        WHEN (NEW."user_id" = '${actorId}'::uuid AND NEW."action" = 'CHARGE_CODE_UPDATED')
        EXECUTE FUNCTION "${fnName}"();
      `);

      await expect(
        chargeCodesService.updateChargeCode(
          cc.id,
          { name: 'Should Roll Back' },
          actorId,
        ),
      ).rejects.toThrow();

      const persisted = await prisma.chargeCode.findUniqueOrThrow({
        where: { id: cc.id },
      });
      expect(persisted.name).toBe('Ocean Freight');
    } finally {
      await prisma.$executeRawUnsafe(
        `DROP TRIGGER IF EXISTS "${trgName}" ON "audit_logs";`,
      );
      await prisma.$executeRawUnsafe(`DROP FUNCTION IF EXISTS "${fnName}"();`);
    }
  });

  it('serializes ChargeCode deactivation vs AP Bill & Journal draft creation/update via pg_stat_activity', async () => {
    const cc = await chargeCodesService.createChargeCode(
      {
        code: `RACE-${runSuffix}`,
        name: 'Race Charge Code',
        category: ChargeCategory.HANDLING,
        costAccountId: expAccountId,
      },
      actorId,
    );
    createdChargeCodeIds.push(cc.id);

    // 1. ChargeCode FOR UPDATE blocks ApBillsService.createDraft (FOR SHARE on charge_codes)
    let releaseApHolder: (() => void) | undefined;
    let sawApLock = false;
    const apHolderReady = new Promise<void>((resolve) => {
      const waitHold = new Promise<void>((res) => {
        releaseApHolder = res;
      });
      prisma
        .$transaction(async (tx) => {
          await tx.$queryRaw`
            SELECT id FROM charge_codes WHERE id = ${cc.id}::uuid FOR UPDATE
          `;
          resolve();
          await waitHold;
          await tx.chargeCode.update({
            where: { id: cc.id },
            data: { isActive: false },
          });
        })
        .catch(() => {});
    });

    let blockedApCreate!: Promise<unknown>;
    try {
      await apHolderReady;
      blockedApCreate = apBillsService2.createDraft(
        {
          vendorId,
          vendorInvoiceNumber: `INV-CC-${runSuffix}`,
          invoiceDate: periodStartDate.toISOString().slice(0, 10),
          currencyId: baseCurrencyId,
          lines: [
            {
              chargeCodeId: cc.id,
              description: 'Blocked by CC deactivate',
              quantity: '1',
              unitPrice: '100',
            },
          ],
        },
        actorId,
      );

      for (let i = 0; i < 40; i += 1) {
        const waits = await prisma.$queryRaw<Array<{ pid: number }>>`
          SELECT pid
          FROM pg_stat_activity
          WHERE datname = current_database()
            AND wait_event_type = 'Lock'
            AND state = 'active'
            AND query ILIKE '%FROM charge_codes%'
            AND pid <> pg_backend_pid()
        `;
        if (waits.length > 0) {
          sawApLock = true;
          break;
        }
        await new Promise((r) => setTimeout(r, 25));
      }
      expect(sawApLock).toBe(true);
    } finally {
      releaseApHolder?.();
    }
    await expect(blockedApCreate).rejects.toThrow(UnprocessableEntityException);

    // Re-activate cc for Journal tests
    await prisma.chargeCode.update({
      where: { id: cc.id },
      data: { isActive: true },
    });

    // 2. Create draft journal with cc, then verify omitted-lines FX update locks charge_codes FOR SHARE before journal_entries FOR UPDATE
    const je = await journalsService.createDraft(
      {
        fiscalYearId: fyId,
        accountingPeriodId: periodId,
        entryDate: periodStartDate.toISOString().slice(0, 10),
        currencyId: fxCurrencyId,
        exchangeRate: '1.1',
        description: `CC JE ${runSuffix}`,
        lines: [
          {
            accountId: expAccountId,
            debitAmount: '50',
            creditAmount: '0',
            chargeCodeId: cc.id,
          },
          {
            accountId: apAccountId,
            debitAmount: '0',
            creditAmount: '50',
          },
        ],
      },
      actorId,
    );
    createdJournalIds.push(je.id);

    let releaseJeHolder: (() => void) | undefined;
    let sawJeLock = false;
    const jeHolderReady = new Promise<void>((resolve) => {
      const waitHold = new Promise<void>((res) => {
        releaseJeHolder = res;
      });
      prisma
        .$transaction(async (tx) => {
          await tx.$queryRaw`
            SELECT id FROM charge_codes WHERE id = ${cc.id}::uuid FOR UPDATE
          `;
          resolve();
          await waitHold;
          await tx.chargeCode.update({
            where: { id: cc.id },
            data: { isActive: false },
          });
        })
        .catch(() => {});
    });

    let blockedJeUpdate!: Promise<unknown>;
    try {
      await jeHolderReady;
      blockedJeUpdate = journalsService2.updateDraft(
        je.id,
        { exchangeRate: '1.2' },
        actorId,
      );

      for (let i = 0; i < 40; i += 1) {
        const waits = await prisma.$queryRaw<Array<{ pid: number }>>`
          SELECT pid
          FROM pg_stat_activity
          WHERE datname = current_database()
            AND wait_event_type = 'Lock'
            AND state = 'active'
            AND query ILIKE '%FROM charge_codes%'
            AND pid <> pg_backend_pid()
        `;
        if (waits.length > 0) {
          sawJeLock = true;
          break;
        }
        await new Promise((r) => setTimeout(r, 25));
      }
      expect(sawJeLock).toBe(true);
    } finally {
      releaseJeHolder?.();
    }
    await expect(blockedJeUpdate).rejects.toThrow(UnprocessableEntityException);

    // Historical POSTED journal with now-inactive ChargeCode can still be reversed
    const jeIdx = createdJournalIds.indexOf(je.id);
    if (jeIdx >= 0) createdJournalIds.splice(jeIdx, 1);
    const ccIdx = createdChargeCodeIds.indexOf(cc.id);
    if (ccIdx >= 0) createdChargeCodeIds.splice(ccIdx, 1);
    const expIdx = createdCoaIds.indexOf(expAccountId);
    if (expIdx >= 0) createdCoaIds.splice(expIdx, 1);
    const apIdx = createdCoaIds.indexOf(apAccountId);
    if (apIdx >= 0) createdCoaIds.splice(apIdx, 1);
    const fxIdx = createdCurrencyIds.indexOf(fxCurrencyId);
    if (fxIdx >= 0) createdCurrencyIds.splice(fxIdx, 1);
    const baseIdx = createdCurrencyIds.indexOf(baseCurrencyId);
    if (baseIdx >= 0) createdCurrencyIds.splice(baseIdx, 1);

    const postedJe = await prisma.journalEntry.update({
      where: { id: je.id },
      data: {
        status: JournalEntryStatus.POSTED,
        postingDate: periodStartDate,
        postedById: actorId,
        postedAt: new Date(),
        entryNumber: `JE-CC-${runSuffix}`,
      },
    });
    const rev = await journalsService.createReversalDraft(
      postedJe.id,
      {
        fiscalYearId: fyId,
        accountingPeriodId: periodId,
        entryDate: periodStartDate.toISOString().slice(0, 10),
        reversalReason: 'Reverse with inactive CC',
      },
      actorId,
    );
    expect(rev.lines.some((l) => l.chargeCodeId === cc.id)).toBe(true);
    createdJournalIds.push(rev.id);
  });

  it('blocks deactivation for active dependents and permits for historical/closed/cancelled', async () => {
    const cc = await chargeCodesService.createChargeCode(
      {
        code: `DEP-${runSuffix}`,
        name: 'Dependency Charge Code',
        category: ChargeCategory.SURCHARGE,
        costAccountId: expAccountId,
      },
      actorId,
    );
    createdChargeCodeIds.push(cc.id);

    // 1. Active VendorRateCard
    const rc = await prisma.vendorRateCard.create({
      data: {
        vendorId,
        chargeCodeId: cc.id,
        currencyId: baseCurrencyId,
        rate: 100,
        validFrom: new Date('2026-01-01T00:00:00Z'),
        isActive: true,
        createdById: actorId,
      },
    });
    createdRateCardIds.push(rc.id);
    await expect(
      chargeCodesService.deactivateChargeCode(cc.id, actorId),
    ).rejects.toThrow(ConflictException);
    await prisma.vendorRateCard.update({
      where: { id: rc.id },
      data: { isActive: false },
    });

    // 2. VendorRateRequestItem in DRAFT
    const enq = await prisma.salesEnquiry.create({
      data: {
        enquiryNo: `ENQ-CC-${runSuffix}`,
        customerId,
        mode: TransportMode.SEA,
        createdById: actorId,
      },
    });
    createdEnquiryIds.push(enq.id);
    const rr = await prisma.vendorRateRequest.create({
      data: {
        requestNo: `RR-CC-${runSuffix}`,
        enquiryId: enq.id,
        mode: TransportMode.SEA,
        status: RateRequestStatus.DRAFT,
        createdById: actorId,
      },
    });
    createdRateRequestIds.push(rr.id);
    const rri = await prisma.vendorRateRequestItem.create({
      data: {
        rateRequestId: rr.id,
        lineNo: 1,
        chargeCodeId: cc.id,
      },
    });
    createdRateRequestItemIds.push(rri.id);
    await expect(
      chargeCodesService.deactivateChargeCode(cc.id, actorId),
    ).rejects.toThrow(ConflictException);
    await prisma.vendorRateRequest.update({
      where: { id: rr.id },
      data: { status: RateRequestStatus.CLOSED },
    });

    // 3. CostingLine in DRAFT
    const costing = await prisma.costing.create({
      data: {
        costingNo: `CST-CC-${runSuffix}`,
        enquiryId: enq.id,
        createdById: actorId,
      },
    });
    createdCostingIds.push(costing.id);
    const cv = await prisma.costingVersion.create({
      data: {
        costingId: costing.id,
        versionNo: 1,
        currencyId: baseCurrencyId,
        exchangeRateSnapshot: 1,
        totalBuying: 100,
        marginAmount: 20,
        marginPercent: 20,
        totalSelling: 120,
        validUntil: new Date('2030-01-01T00:00:00Z'),
        status: CostingVersionStatus.DRAFT,
        createdById: actorId,
      },
    });
    createdCostingVersionIds.push(cv.id);
    const cl = await prisma.costingLine.create({
      data: {
        costingVersionId: cv.id,
        lineNo: 1,
        chargeCodeId: cc.id,
        buyingRate: 100,
        margin: 20,
        sellingRate: 120,
        currencyId: baseCurrencyId,
        exchangeRateSnapshot: 1,
      },
    });
    createdCostingLineIds.push(cl.id);
    await expect(
      chargeCodesService.deactivateChargeCode(cc.id, actorId),
    ).rejects.toThrow(ConflictException);
    await prisma.costingVersion.update({
      where: { id: cv.id },
      data: { status: CostingVersionStatus.SUPERSEDED },
    });

    // 4. QuotationLine in DRAFT
    const qtn = await prisma.quotation.create({
      data: {
        quotationNo: `QTN-CC-${runSuffix}`,
        enquiryId: enq.id,
        customerId,
        status: QuotationStatus.DRAFT,
        createdById: actorId,
      },
    });
    createdQuotationIds.push(qtn.id);
    const qv = await prisma.quotationVersion.create({
      data: {
        quotationId: qtn.id,
        versionNo: 1,
        currencyId: baseCurrencyId,
        exchangeRateSnapshot: 1,
        subtotal: 120,
        taxTotal: 0,
        totalAmount: 120,
        validUntil: new Date('2030-01-01T00:00:00Z'),
        status: QuotationVersionStatus.DRAFT,
        createdById: actorId,
      },
    });
    createdQuotationVersionIds.push(qv.id);
    const ql = await prisma.quotationLine.create({
      data: {
        quotationVersionId: qv.id,
        lineNo: 1,
        chargeCodeId: cc.id,
        unitPrice: 120,
        lineTotal: 120,
      },
    });
    createdQuotationLineIds.push(ql.id);
    await expect(
      chargeCodesService.deactivateChargeCode(cc.id, actorId),
    ).rejects.toThrow(ConflictException);
    await prisma.quotation.update({
      where: { id: qtn.id },
      data: { status: QuotationStatus.LOST },
    });

    // 5 & 6. JobBudgetLine + JobAdditionalCost on open Job
    const bkg = await prisma.booking.create({
      data: {
        bookingNo: `BKG-CC-${runSuffix}`,
        quotationVersionId: qv.id,
        customerId,
        mode: TransportMode.SEA,
        createdById: actorId,
      },
    });
    createdBookingIds.push(bkg.id);
    const job = await prisma.job.create({
      data: {
        jobNo: `JOB-CC-${runSuffix}`,
        bookingId: bkg.id,
        customerId,
        mode: TransportMode.SEA,
        currencyId: baseCurrencyId,
        exchangeRateSnapshot: 1,
        budgetRevenueTotal: 120,
        budgetCostTotal: 100,
        operationalStatus: JobOperationalStatus.IN_HANDLING,
        closureStatus: JobClosureStatus.OPEN,
        createdById: actorId,
      },
    });
    createdJobIds.push(job.id);
    const jbl = await prisma.jobBudgetLine.create({
      data: {
        jobId: job.id,
        chargeCodeId: cc.id,
        budgetCost: 100,
        budgetRevenue: 120,
        currencyId: baseCurrencyId,
        exchangeRateSnapshot: 1,
      },
    });
    createdJobBudgetLineIds.push(jbl.id);
    await expect(
      chargeCodesService.deactivateChargeCode(cc.id, actorId),
    ).rejects.toThrow(ConflictException);

    const jac = await prisma.jobAdditionalCost.create({
      data: {
        jobId: job.id,
        chargeCodeId: cc.id,
        amount: 25,
        currencyId: baseCurrencyId,
        exchangeRateSnapshot: 1,
        reason: 'Demurrage',
        createdById: actorId,
      },
    });
    createdJobAdditionalCostIds.push(jac.id);
    await prisma.job.update({
      where: { id: job.id },
      data: { closureStatus: JobClosureStatus.CLOSED },
    });

    // 7. ApBillLine in DRAFT
    const bill = await apBillsService.createDraft(
      {
        vendorId,
        vendorInvoiceNumber: `INV-DEP-${runSuffix}`,
        invoiceDate: periodStartDate.toISOString().slice(0, 10),
        currencyId: baseCurrencyId,
        lines: [
          {
            chargeCodeId: cc.id,
            description: 'Cost line',
            quantity: '1',
            unitPrice: '100',
          },
        ],
      },
      actorId,
    );
    createdBillIds.push(bill.id);
    await expect(
      chargeCodesService.deactivateChargeCode(cc.id, actorId),
    ).rejects.toThrow(ConflictException);

    // Delete DRAFT bill & line so ChargeCode can be deactivated and cleaned up cleanly
    await prisma.apBillLine.deleteMany({ where: { billId: bill.id } });
    await prisma.apBill.delete({ where: { id: bill.id } });
    const billIdx = createdBillIds.indexOf(bill.id);
    if (billIdx >= 0) createdBillIds.splice(billIdx, 1);

    // All historical/closed/deleted -> deactivation succeeds
    const deactivated = await chargeCodesService.deactivateChargeCode(
      cc.id,
      actorId,
    );
    expect(deactivated.isActive).toBe(false);
  });

  it('proves AP Bill addLine, updateLine, and updateDraft acquire ChargeCode FOR SHARE before ap_bills FOR UPDATE', async () => {
    const prisma3 = new PrismaClient({ datasources: { db: { url: testDbUrl } } });
    await prisma3.$connect();
    const chargeCodesService3 = new ChargeCodesService(
      prisma3 as unknown as PrismaService,
    );

    try {
      const cc1 = await chargeCodesService.createChargeCode(
        {
          code: `AP1-${runSuffix}`,
          name: 'AP CC 1',
          category: ChargeCategory.FREIGHT,
          costAccountId: expAccountId,
        },
        actorId,
      );
      const cc2 = await chargeCodesService.createChargeCode(
        {
          code: `AP2-${runSuffix}`,
          name: 'AP CC 2',
          category: ChargeCategory.HANDLING,
          costAccountId: expAccountId,
        },
        actorId,
      );
      const inactiveCc = await chargeCodesService.createChargeCode(
        {
          code: `APIN-${runSuffix}`,
          name: 'AP Inactive CC',
          category: ChargeCategory.OTHER,
          costAccountId: expAccountId,
        },
        actorId,
      );
      await chargeCodesService.deactivateChargeCode(inactiveCc.id, actorId);
      createdChargeCodeIds.push(cc1.id, cc2.id, inactiveCc.id);

      const bill = await apBillsService.createDraft(
        {
          vendorId,
          vendorInvoiceNumber: `INV-AP-LOCK-${runSuffix}`,
          invoiceDate: periodStartDate.toISOString().slice(0, 10),
          currencyId: baseCurrencyId,
          lines: [
            {
              chargeCodeId: cc1.id,
              description: 'Initial line',
              quantity: '1',
              unitPrice: '100',
            },
          ],
        },
        actorId,
      );
      createdBillIds.push(bill.id);
      const initialLineId = bill.lines[0].id;

      // Missing / inactive ChargeCode rejected by addLine & updateLine
      await expect(
        apBillsService.addLine(
          bill.id,
          {
            chargeCodeId: randomUUID(),
            description: 'Missing CC',
            quantity: '1',
            unitPrice: '50',
          },
          actorId,
        ),
      ).rejects.toThrow(UnprocessableEntityException);

      await expect(
        apBillsService.addLine(
          bill.id,
          {
            chargeCodeId: inactiveCc.id,
            description: 'Inactive CC',
            quantity: '1',
            unitPrice: '50',
          },
          actorId,
        ),
      ).rejects.toThrow(UnprocessableEntityException);

      await expect(
        apBillsService.updateLine(
          bill.id,
          initialLineId,
          { chargeCodeId: inactiveCc.id },
          actorId,
        ),
      ).rejects.toThrow(UnprocessableEntityException);

      // Helper: hold ap_bills FOR UPDATE on conn1 -> run AP op on conn2 (acquires ChargeCode FOR SHARE, blocks on ap_bills) ->
      //         run deactivateChargeCode on conn3 (blocks on ChargeCode FOR SHARE!) -> commit conn1 -> conn2 commits -> conn3 rejects 409.
      const verifyApBeforeBillLock = async (
        targetCcId: string,
        runApOp: () => Promise<unknown>,
      ) => {
        let releaseBillHolder: (() => void) | undefined;
        let sawBillLock = false;
        let sawCcLock = false;
        const holderReady = new Promise<void>((resolve) => {
          const waitHold = new Promise<void>((res) => {
            releaseBillHolder = res;
          });
          prisma
            .$transaction(async (tx) => {
              await tx.$queryRaw`
                SELECT id FROM ap_bills WHERE id = ${bill.id}::uuid FOR UPDATE
              `;
              resolve();
              await waitHold;
            })
            .catch(() => {});
        });

        let apOpPromise!: Promise<unknown>;
        let deactPromise!: Promise<unknown>;
        try {
          await holderReady;
          apOpPromise = runApOp();

          for (let i = 0; i < 40; i += 1) {
            const waits = await prisma.$queryRaw<Array<{ pid: number }>>`
              SELECT pid
              FROM pg_stat_activity
              WHERE datname = current_database()
                AND wait_event_type = 'Lock'
                AND state = 'active'
                AND query ILIKE '%FROM ap_bills%'
                AND pid <> pg_backend_pid()
            `;
            if (waits.length > 0) {
              sawBillLock = true;
              break;
            }
            await new Promise((r) => setTimeout(r, 25));
          }
          expect(sawBillLock).toBe(true);

          deactPromise = chargeCodesService3.deactivateChargeCode(targetCcId, actorId);
          for (let i = 0; i < 40; i += 1) {
            const waits = await prisma.$queryRaw<Array<{ pid: number }>>`
              SELECT pid
              FROM pg_stat_activity
              WHERE datname = current_database()
                AND wait_event_type = 'Lock'
                AND state = 'active'
                AND query ILIKE '%FROM charge_codes%'
                AND pid <> pg_backend_pid()
            `;
            if (waits.length > 0) {
              sawCcLock = true;
              break;
            }
            await new Promise((r) => setTimeout(r, 25));
          }
          expect(sawCcLock).toBe(true);
        } finally {
          releaseBillHolder?.();
        }

        await apOpPromise;
        await expect(deactPromise).rejects.toThrow(ConflictException);
      };

      // 1. addLine with cc2
      await verifyApBeforeBillLock(cc2.id, () =>
        apBillsService2.addLine(
          bill.id,
          {
            chargeCodeId: cc2.id,
            description: 'Added line',
            quantity: '1',
            unitPrice: '50',
          },
          actorId,
        ),
      );

      // 2. updateLine on initialLineId (retaining cc1)
      await verifyApBeforeBillLock(cc1.id, () =>
        apBillsService2.updateLine(
          bill.id,
          initialLineId,
          { unitPrice: '110' },
          actorId,
        ),
      );

      // 3. updateDraft (preserves existing cc1 & cc2)
      await verifyApBeforeBillLock(cc1.id, () =>
        apBillsService2.updateDraft(
          bill.id,
          { notes: 'Updated draft notes' },
          actorId,
        ),
      );

      // updateDraft rejects if an existing line's ChargeCode was deactivated directly in DB
      await prisma.chargeCode.update({
        where: { id: cc2.id },
        data: { isActive: false },
      });
      await expect(
        apBillsService.updateDraft(bill.id, { notes: 'Should reject' }, actorId),
      ).rejects.toThrow(UnprocessableEntityException);
    } finally {
      await prisma3.$disconnect();
    }
  });

  it('proves Journal explicit-lines locking, omitted-lines stale chargeCodeId drift, and voiding with inactive ChargeCode', async () => {
    const cc1 = await chargeCodesService.createChargeCode(
      {
        code: `JE1-${runSuffix}`,
        name: 'Journal CC 1',
        category: ChargeCategory.FREIGHT,
        costAccountId: expAccountId,
      },
      actorId,
    );
    const cc2 = await chargeCodesService.createChargeCode(
      {
        code: `JE2-${runSuffix}`,
        name: 'Journal CC 2',
        category: ChargeCategory.HANDLING,
        costAccountId: expAccountId,
      },
      actorId,
    );
    const inactiveCc = await chargeCodesService.createChargeCode(
      {
        code: `JEIN-${runSuffix}`,
        name: 'Journal Inactive CC',
        category: ChargeCategory.OTHER,
        costAccountId: expAccountId,
      },
      actorId,
    );
    await chargeCodesService.deactivateChargeCode(inactiveCc.id, actorId);
    createdChargeCodeIds.push(cc1.id, cc2.id, inactiveCc.id);

    // createDraft rejects missing & inactive ChargeCode
    await expect(
      journalsService.createDraft(
        {
          fiscalYearId: fyId,
          accountingPeriodId: periodId,
          entryDate: periodStartDate.toISOString().slice(0, 10),
          currencyId: fxCurrencyId,
          exchangeRate: '1.1',
          description: 'Missing CC',
          lines: [
            { accountId: expAccountId, debitAmount: '10', creditAmount: '0', chargeCodeId: randomUUID() },
            { accountId: apAccountId, debitAmount: '0', creditAmount: '10' },
          ],
        },
        actorId,
      ),
    ).rejects.toThrow(UnprocessableEntityException);

    await expect(
      journalsService.createDraft(
        {
          fiscalYearId: fyId,
          accountingPeriodId: periodId,
          entryDate: periodStartDate.toISOString().slice(0, 10),
          currencyId: fxCurrencyId,
          exchangeRate: '1.1',
          description: 'Inactive CC',
          lines: [
            { accountId: expAccountId, debitAmount: '10', creditAmount: '0', chargeCodeId: inactiveCc.id },
            { accountId: apAccountId, debitAmount: '0', creditAmount: '10' },
          ],
        },
        actorId,
      ),
    ).rejects.toThrow(UnprocessableEntityException);

    // ChargeCode FOR UPDATE blocks createDraft & updateDraft (explicit lines) via pg_stat_activity
    let releaseCcHolder: (() => void) | undefined;
    let sawCreateLock = false;
    const ccHolderReady = new Promise<void>((resolve) => {
      const waitHold = new Promise<void>((res) => {
        releaseCcHolder = res;
      });
      prisma
        .$transaction(async (tx) => {
          await tx.$queryRaw`
            SELECT id FROM charge_codes WHERE id = ${cc1.id}::uuid FOR UPDATE
          `;
          resolve();
          await waitHold;
        })
        .catch(() => {});
    });

    let createPromise!: Promise<{ id: string }>;
    try {
      await ccHolderReady;
      createPromise = journalsService2.createDraft(
        {
          fiscalYearId: fyId,
          accountingPeriodId: periodId,
          entryDate: periodStartDate.toISOString().slice(0, 10),
          currencyId: fxCurrencyId,
          exchangeRate: '1.1',
          description: `JE Explicit ${runSuffix}`,
          lines: [
            { accountId: expAccountId, debitAmount: '25', creditAmount: '0', chargeCodeId: cc1.id },
            { accountId: apAccountId, debitAmount: '0', creditAmount: '25' },
          ],
        },
        actorId,
      );

      for (let i = 0; i < 40; i += 1) {
        const waits = await prisma.$queryRaw<Array<{ pid: number }>>`
          SELECT pid
          FROM pg_stat_activity
          WHERE datname = current_database()
            AND wait_event_type = 'Lock'
            AND state = 'active'
            AND query ILIKE '%FROM charge_codes%'
            AND pid <> pg_backend_pid()
        `;
        if (waits.length > 0) {
          sawCreateLock = true;
          break;
        }
        await new Promise((r) => setTimeout(r, 25));
      }
      expect(sawCreateLock).toBe(true);
    } finally {
      releaseCcHolder?.();
    }
    const je = await createPromise;
    createdJournalIds.push(je.id);

    // updateDraft with explicit replacement lines rejects inactive ChargeCode
    await expect(
      journalsService.updateDraft(
        je.id,
        {
          lines: [
            { accountId: expAccountId, debitAmount: '30', creditAmount: '0', chargeCodeId: inactiveCc.id },
            { accountId: apAccountId, debitAmount: '0', creditAmount: '30' },
          ],
        },
        actorId,
      ),
    ).rejects.toThrow(UnprocessableEntityException);

    // updateDraft omitted-lines stale chargeCodeId drift:
    // Hold currencies FOR UPDATE on conn1 while conn2 pre-reads cc1.id and blocks on currencies FOR SHARE.
    // Conn1 updates line charge_code_id = cc2.id and commits; conn2 detects drift -> 409 ConflictException.
    let releaseCurrHolder: (() => void) | undefined;
    let sawCurrLock = false;
    const currHolderReady = new Promise<void>((resolve) => {
      const waitHold = new Promise<void>((res) => {
        releaseCurrHolder = res;
      });
      prisma
        .$transaction(async (tx) => {
          await tx.$queryRaw`
            SELECT id FROM currencies WHERE id = ${fxCurrencyId}::uuid FOR UPDATE
          `;
          resolve();
          await waitHold;
          await tx.journalEntryLine.updateMany({
            where: { journalEntryId: je.id, lineNumber: 1 },
            data: { chargeCodeId: cc2.id },
          });
        })
        .catch(() => {});
    });

    let staleJeUpdate!: Promise<unknown>;
    try {
      await currHolderReady;
      staleJeUpdate = journalsService2.updateDraft(
        je.id,
        { exchangeRate: '1.25' },
        actorId,
      );

      for (let i = 0; i < 40; i += 1) {
        const waits = await prisma.$queryRaw<Array<{ pid: number }>>`
          SELECT pid
          FROM pg_stat_activity
          WHERE datname = current_database()
            AND wait_event_type = 'Lock'
            AND state = 'active'
            AND query ILIKE '%FROM currencies%'
            AND pid <> pg_backend_pid()
        `;
        if (waits.length > 0) {
          sawCurrLock = true;
          break;
        }
        await new Promise((r) => setTimeout(r, 25));
      }
      expect(sawCurrLock).toBe(true);
    } finally {
      releaseCurrHolder?.();
    }
    await expect(staleJeUpdate).rejects.toThrow(ConflictException);

    const jeAfterStale = await prisma.journalEntry.findUniqueOrThrow({
      where: { id: je.id },
    });
    expect(jeAfterStale.exchangeRate.toString()).toBe('1.1');

    // voidJournal succeeds even if ChargeCode was subsequently deactivated
    await prisma.chargeCode.update({
      where: { id: cc2.id },
      data: { isActive: false },
    });
    const voided = await journalsService.voidJournal(
      je.id,
      { voidReason: 'Void with inactive CC' },
      actorId,
    );
    expect(voided.status).toBe(JournalEntryStatus.VOIDED);
  });

  it('proves ChargeCode stale mapping drift, COA concurrency via pg_stat_activity, and ascending UUID lock order', async () => {
    const prisma3 = new PrismaClient({ datasources: { db: { url: testDbUrl } } });
    await prisma3.$connect();
    const coaService3 = new ChartOfAccountsService(
      prisma3 as unknown as PrismaService,
    );

    try {
      const [coaA, coaB] = await Promise.all([
        prisma.chartOfAccount.create({
          data: {
            accountCode: `CC-ORD-A-${runSuffix}`,
            name: 'Order COA A',
            accountType: AccountType.REVENUE,
            isPosting: true,
            isActive: true,
          },
        }),
        prisma.chartOfAccount.create({
          data: {
            accountCode: `CC-ORD-B-${runSuffix}`,
            name: 'Order COA B',
            accountType: AccountType.EXPENSE,
            isPosting: true,
            isActive: true,
          },
        }),
      ]);
      createdCoaIds.push(coaA.id, coaB.id);
      const [lowCoaId, highCoaId] = [coaA.id, coaB.id].sort((a, b) =>
        a.localeCompare(b),
      );

      const tt = await taxTypesService.createTaxType(
        {
          code: `CCTT-${runSuffix}`,
          name: 'CC Lock Tax',
          percentage: '5.000',
          ledgerAccountId: taxAccountId,
        },
        actorId,
      );
      createdTaxTypeIds.push(tt.id);

      // 1. Ascending UUID lock order: pass [highCoaId, lowCoaId] while holding FOR UPDATE on highCoaId.
      //    Verify conn2 already holds RowShareLock on lowCoaId while waiting on highCoaId!
      let releaseHighCoa: (() => void) | undefined;
      let sawHighWait = false;
      let sawLowRowShare = false;
      const highCoaReady = new Promise<void>((resolve) => {
        const waitHold = new Promise<void>((res) => {
          releaseHighCoa = res;
        });
        prisma
          .$transaction(async (tx) => {
            await tx.$queryRaw`
              SELECT id FROM chart_of_accounts WHERE id = ${highCoaId}::uuid FOR UPDATE
            `;
            resolve();
            await waitHold;
          })
          .catch(() => {});
      });

      let orderedCreate!: Promise<{ id: string }>;
      try {
        await highCoaReady;
        orderedCreate = chargeCodesService2.createChargeCode(
          {
            code: `ORD-${runSuffix}`,
            name: 'Ordered COA Locks',
            category: ChargeCategory.FREIGHT,
            revenueAccountId: highCoaId,
            costAccountId: lowCoaId,
          },
          actorId,
        );

        for (let i = 0; i < 40; i += 1) {
          const waits = await prisma.$queryRaw<Array<{ pid: number }>>`
            SELECT pid
            FROM pg_stat_activity
            WHERE datname = current_database()
              AND wait_event_type = 'Lock'
              AND state = 'active'
              AND query ILIKE '%FROM chart_of_accounts%'
              AND pid <> pg_backend_pid()
          `;
          if (waits.length > 0) {
            sawHighWait = true;
            const waiterPid = waits[0].pid;
            const locks = await prisma.$queryRaw<Array<{ mode: string }>>`
              SELECT mode
              FROM pg_locks
              WHERE pid = ${waiterPid}
                AND relation = 'chart_of_accounts'::regclass
                AND granted = true
            `;
            if (locks.some((l) => l.mode === 'RowShareLock')) {
              sawLowRowShare = true;
            }
            break;
          }
          await new Promise((r) => setTimeout(r, 25));
        }
        expect(sawHighWait).toBe(true);
        expect(sawLowRowShare).toBe(true);
      } finally {
        releaseHighCoa?.();
      }
      const orderedCc = await orderedCreate;
      createdChargeCodeIds.push(orderedCc.id);

      // 2. ChargeCodesService.updateChargeCode stale mapping drift:
      //    Conn1 holds lowCoaId FOR UPDATE; conn2 pre-reads orderedCc (revenueAccountId = highCoaId) and blocks on lowCoaId FOR SHARE.
      //    Conn1 sets revenue_account_id = null and commits; conn2 detects drift -> 409 ConflictException.
      let releaseDriftCoa: (() => void) | undefined;
      let sawDriftWait = false;
      const driftReady = new Promise<void>((resolve) => {
        const waitHold = new Promise<void>((res) => {
          releaseDriftCoa = res;
        });
        prisma
          .$transaction(async (tx) => {
            await tx.$queryRaw`
              SELECT id FROM chart_of_accounts WHERE id = ${lowCoaId}::uuid FOR UPDATE
            `;
            resolve();
            await waitHold;
            await tx.chargeCode.update({
              where: { id: orderedCc.id },
              data: { revenueAccountId: null },
            });
          })
          .catch(() => {});
      });

      let staleCcUpdate!: Promise<unknown>;
      try {
        await driftReady;
        staleCcUpdate = chargeCodesService2.updateChargeCode(
          orderedCc.id,
          { name: 'Should Drift' },
          actorId,
        );
        for (let i = 0; i < 40; i += 1) {
          const waits = await prisma.$queryRaw<Array<{ pid: number }>>`
            SELECT pid
            FROM pg_stat_activity
            WHERE datname = current_database()
              AND wait_event_type = 'Lock'
              AND state = 'active'
              AND query ILIKE '%FROM chart_of_accounts%'
              AND pid <> pg_backend_pid()
          `;
          if (waits.length > 0) {
            sawDriftWait = true;
            break;
          }
          await new Promise((r) => setTimeout(r, 25));
        }
        expect(sawDriftWait).toBe(true);
      } finally {
        releaseDriftCoa?.();
      }
      await expect(staleCcUpdate).rejects.toThrow(ConflictException);
      const ccAfterDrift = await prisma.chargeCode.findUniqueOrThrow({
        where: { id: orderedCc.id },
      });
      expect(ccAfterDrift.name).toBe('Ordered COA Locks');

      // 3. COA concurrency: ChargeCode create/update holds COA FOR SHARE while blocking on tax_types FOR UPDATE;
      //    COA deactivateAccount & updateAccount({ isPosting: false }) wait on chart_of_accounts FOR UPDATE and reject 409.
      const coaTarget = await prisma.chartOfAccount.create({
        data: {
          accountCode: `CC-COA-T-${runSuffix}`,
          name: 'COA Concurrency Target',
          accountType: AccountType.REVENUE,
          isPosting: true,
          isActive: true,
        },
      });
      createdCoaIds.push(coaTarget.id);

      let releaseTaxHolder: (() => void) | undefined;
      let sawTaxWait = false;
      let sawCoaWait = false;
      const taxReady = new Promise<void>((resolve) => {
        const waitHold = new Promise<void>((res) => {
          releaseTaxHolder = res;
        });
        prisma
          .$transaction(async (tx) => {
            await tx.$queryRaw`
              SELECT id FROM tax_types WHERE id = ${tt.id}::uuid FOR UPDATE
            `;
            resolve();
            await waitHold;
          })
          .catch(() => {});
      });

      let ccCreatePromise!: Promise<{ id: string }>;
      let coaDeactPromise!: Promise<unknown>;
      try {
        await taxReady;
        ccCreatePromise = chargeCodesService2.createChargeCode(
          {
            code: `COAC-${runSuffix}`,
            name: 'COA Race CC',
            category: ChargeCategory.FREIGHT,
            revenueAccountId: coaTarget.id,
            defaultTaxTypeId: tt.id,
          },
          actorId,
        );

        for (let i = 0; i < 40; i += 1) {
          const waits = await prisma.$queryRaw<Array<{ pid: number }>>`
            SELECT pid
            FROM pg_stat_activity
            WHERE datname = current_database()
              AND wait_event_type = 'Lock'
              AND state = 'active'
              AND query ILIKE '%FROM tax_types%'
              AND pid <> pg_backend_pid()
          `;
          if (waits.length > 0) {
            sawTaxWait = true;
            break;
          }
          await new Promise((r) => setTimeout(r, 25));
        }
        expect(sawTaxWait).toBe(true);

        coaDeactPromise = coaService3.deactivateAccount(coaTarget.id, actorId);
        for (let i = 0; i < 40; i += 1) {
          const waits = await prisma.$queryRaw<Array<{ pid: number }>>`
            SELECT pid
            FROM pg_stat_activity
            WHERE datname = current_database()
              AND wait_event_type = 'Lock'
              AND state = 'active'
              AND query ILIKE '%FROM chart_of_accounts%'
              AND pid <> pg_backend_pid()
          `;
          if (waits.length > 0) {
            sawCoaWait = true;
            break;
          }
          await new Promise((r) => setTimeout(r, 25));
        }
        expect(sawCoaWait).toBe(true);
      } finally {
        releaseTaxHolder?.();
      }
      const createdCoaCc = await ccCreatePromise;
      createdChargeCodeIds.push(createdCoaCc.id);
      await expect(coaDeactPromise).rejects.toThrow(ConflictException);

      // Same for updateAccount({ isPosting: false }) vs updateChargeCode
      let releaseTaxHolder2: (() => void) | undefined;
      let sawTaxWait2 = false;
      let sawCoaWait2 = false;
      const taxReady2 = new Promise<void>((resolve) => {
        const waitHold = new Promise<void>((res) => {
          releaseTaxHolder2 = res;
        });
        prisma
          .$transaction(async (tx) => {
            await tx.$queryRaw`
              SELECT id FROM tax_types WHERE id = ${tt.id}::uuid FOR UPDATE
            `;
            resolve();
            await waitHold;
          })
          .catch(() => {});
      });

      let ccUpdatePromise!: Promise<unknown>;
      let coaNonPostPromise!: Promise<unknown>;
      try {
        await taxReady2;
        ccUpdatePromise = chargeCodesService2.updateChargeCode(
          createdCoaCc.id,
          { name: 'COA Race CC Updated' },
          actorId,
        );
        for (let i = 0; i < 40; i += 1) {
          const waits = await prisma.$queryRaw<Array<{ pid: number }>>`
            SELECT pid
            FROM pg_stat_activity
            WHERE datname = current_database()
              AND wait_event_type = 'Lock'
              AND state = 'active'
              AND query ILIKE '%FROM tax_types%'
              AND pid <> pg_backend_pid()
          `;
          if (waits.length > 0) {
            sawTaxWait2 = true;
            break;
          }
          await new Promise((r) => setTimeout(r, 25));
        }
        expect(sawTaxWait2).toBe(true);

        coaNonPostPromise = coaService3.updateAccount(
          coaTarget.id,
          { isPosting: false },
          actorId,
        );
        for (let i = 0; i < 40; i += 1) {
          const waits = await prisma.$queryRaw<Array<{ pid: number }>>`
            SELECT pid
            FROM pg_stat_activity
            WHERE datname = current_database()
              AND wait_event_type = 'Lock'
              AND state = 'active'
              AND query ILIKE '%FROM chart_of_accounts%'
              AND pid <> pg_backend_pid()
          `;
          if (waits.length > 0) {
            sawCoaWait2 = true;
            break;
          }
          await new Promise((r) => setTimeout(r, 25));
        }
        expect(sawCoaWait2).toBe(true);
      } finally {
        releaseTaxHolder2?.();
      }
      await ccUpdatePromise;
      await expect(coaNonPostPromise).rejects.toThrow(ConflictException);
    } finally {
      await prisma3.$disconnect();
    }
  });

  it('proves AP Bill createDraft locks multiple ChargeCodes in ascending UUID order when supplied in descending order', async () => {
    const prisma3 = new PrismaClient({ datasources: { db: { url: testDbUrl } } });
    await prisma3.$connect();

    try {
      const ccA = await chargeCodesService.createChargeCode(
        {
          code: `APMA-${runSuffix}`,
          name: 'AP Multi CC A',
          category: ChargeCategory.FREIGHT,
          costAccountId: expAccountId,
        },
        actorId,
      );
      const ccB = await chargeCodesService.createChargeCode(
        {
          code: `APMB-${runSuffix}`,
          name: 'AP Multi CC B',
          category: ChargeCategory.HANDLING,
          costAccountId: expAccountId,
        },
        actorId,
      );
      createdChargeCodeIds.push(ccA.id, ccB.id);

      const [lowCcId, highCcId] = [ccA.id, ccB.id].sort((a, b) =>
        a.localeCompare(b),
      );

      // Hold FOR UPDATE on highCcId only (conn1), then call createDraft with [highCcId, lowCcId] (descending order) on conn2.
      // Verify conn2 waits on charge_codes (pg_stat_activity) AND already holds FOR SHARE on lowCcId (conn3 FOR UPDATE NOWAIT fails with 55P03).
      let releaseHighHolder: (() => void) | undefined;
      let sawHighWait = false;
      let lowAlreadyLockedByConn2 = false;

      const highHolderReady = new Promise<void>((resolve) => {
        const waitHold = new Promise<void>((res) => {
          releaseHighHolder = res;
        });
        prisma
          .$transaction(async (tx) => {
            await tx.$queryRaw`
              SELECT id FROM charge_codes WHERE id = ${highCcId}::uuid FOR UPDATE
            `;
            resolve();
            await waitHold;
          })
          .catch(() => {});
      });

      let apCreatePromise!: Promise<{
        id: string;
        lines: Array<{ lineNumber: number; chargeCodeId: string | null }>;
      }>;
      try {
        await highHolderReady;
        apCreatePromise = apBillsService2.createDraft(
          {
            vendorId,
            vendorInvoiceNumber: `INV-MULTI-${runSuffix}`,
            invoiceDate: periodStartDate.toISOString().slice(0, 10),
            currencyId: baseCurrencyId,
            lines: [
              {
                chargeCodeId: highCcId,
                description: 'Line 1 high UUID',
                quantity: '1',
                unitPrice: '100',
              },
              {
                chargeCodeId: lowCcId,
                description: 'Line 2 low UUID',
                quantity: '1',
                unitPrice: '50',
              },
            ],
          },
          actorId,
        );

        for (let i = 0; i < 40; i += 1) {
          const waits = await prisma.$queryRaw<Array<{ pid: number }>>`
            SELECT pid
            FROM pg_stat_activity
            WHERE datname = current_database()
              AND wait_event_type = 'Lock'
              AND state = 'active'
              AND query ILIKE '%FROM charge_codes%'
              AND pid <> pg_backend_pid()
          `;
          if (waits.length > 0) {
            sawHighWait = true;
            try {
              await prisma3.$transaction(async (tx) => {
                await tx.$queryRaw`
                  SELECT id FROM charge_codes WHERE id = ${lowCcId}::uuid FOR UPDATE NOWAIT
                `;
              });
            } catch (err) {
              if (
                err instanceof Error &&
                (err.message.includes('55P03') ||
                  err.message.toLowerCase().includes('could not obtain lock'))
              ) {
                lowAlreadyLockedByConn2 = true;
              }
            }
            break;
          }
          await new Promise((r) => setTimeout(r, 25));
        }

        expect(sawHighWait).toBe(true);
        expect(lowAlreadyLockedByConn2).toBe(true);
      } finally {
        releaseHighHolder?.();
      }

      const createdBill = await apCreatePromise;
      createdBillIds.push(createdBill.id);

      const persistedBill = await prisma.apBill.findUniqueOrThrow({
        where: { id: createdBill.id },
        include: { lines: { orderBy: { lineNumber: 'asc' } } },
      });
      expect(persistedBill.lines).toHaveLength(2);
      expect(persistedBill.lines[0].chargeCodeId).toBe(highCcId);
      expect(persistedBill.lines[1].chargeCodeId).toBe(lowCcId);
    } finally {
      await prisma3.$disconnect();
    }
  });
});
