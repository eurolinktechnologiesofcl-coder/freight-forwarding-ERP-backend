import {
  ConflictException,
  UnprocessableEntityException,
} from '@nestjs/common';
import {
  AccountType,
  ApBillStatus,
  JournalEntryStatus,
  Prisma,
  PrismaClient,
  TaxScope,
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
import { TaxTypesService } from './tax-types.service.js';

const testDbUrl = process.env.TEST_DATABASE_URL;

describe.skipIf(!testDbUrl)('TaxTypes PostgreSQL Integration', () => {
  let prisma: PrismaClient;
  let prisma2: PrismaClient;
  let taxTypesService: TaxTypesService;
  let taxTypesService2: TaxTypesService;
  let coaService: ChartOfAccountsService;
  let coaService2: ChartOfAccountsService;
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
  let expAccountId: string;
  let taxAssetAccountId: string;
  let taxAssetAccount2Id: string;
  let vendorId: string;

  const createdTaxTypeIds: string[] = [];
  const createdBillIds: string[] = [];
  const createdJournalIds: string[] = [];
  const createdCoaIds: string[] = [];
  const createdCurrencyIds: string[] = [];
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

    taxTypesService = new TaxTypesService(prisma as unknown as PrismaService);
    taxTypesService2 = new TaxTypesService(prisma2 as unknown as PrismaService);
    coaService = new ChartOfAccountsService(prisma as unknown as PrismaService);
    coaService2 = new ChartOfAccountsService(prisma2 as unknown as PrismaService);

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
    const makeApBills = (client: PrismaClient, jSvc: JournalsService) =>
      new ApBillsService(
        client as unknown as PrismaService,
        new ApprovalsService(
          client as unknown as PrismaService,
          new ApprovalPolicyService(client as unknown as PrismaService),
          new ApprovalTargetHandlerRegistry(),
        ),
        jSvc,
        new ApprovalWorkflowPolicyService(),
      );

    journalsService = makeJournals(prisma);
    journalsService2 = makeJournals(prisma2);
    apBillsService = makeApBills(prisma, journalsService);
    apBillsService2 = makeApBills(prisma2, journalsService2);

    const user = await prisma.user.create({
      data: {
        name: `Tax PG User ${runSuffix}`,
        email: `tax-pg-${runSuffix.toLowerCase()}@example.com`,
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
          code: `TB${runSuffix.slice(0, 4)}`,
          name: `Tax Base ${runSuffix}`,
          isBase: true,
        },
      });
      createdCurrencyIds.push(baseCurr.id);
    }
    baseCurrencyId = baseCurr.id;

    const fxCurr = await prisma.currency.create({
      data: {
        code: `TF${runSuffix.slice(0, 4)}`,
        name: `Tax FX ${runSuffix}`,
        decimalPlaces: 2,
        isBase: false,
      },
    });
    fxCurrencyId = fxCurr.id;
    createdCurrencyIds.push(fxCurrencyId);

    const [arAcc, apAcc, expAcc, taxAcc1, taxAcc2] = await Promise.all([
      prisma.chartOfAccount.create({
        data: {
          accountCode: `TX-AR-${runSuffix}`,
          name: `Tax AR ${runSuffix}`,
          accountType: AccountType.ASSET,
          isPosting: true,
          isActive: true,
        },
      }),
      prisma.chartOfAccount.create({
        data: {
          accountCode: `TX-AP-${runSuffix}`,
          name: `Tax AP ${runSuffix}`,
          accountType: AccountType.LIABILITY,
          isPosting: true,
          isActive: true,
        },
      }),
      prisma.chartOfAccount.create({
        data: {
          accountCode: `TX-EX-${runSuffix}`,
          name: `Tax EXP ${runSuffix}`,
          accountType: AccountType.EXPENSE,
          isPosting: true,
          isActive: true,
        },
      }),
      prisma.chartOfAccount.create({
        data: {
          accountCode: `TX-IN1-${runSuffix}`,
          name: `Input VAT 1 ${runSuffix}`,
          accountType: AccountType.ASSET,
          isPosting: true,
          isActive: true,
        },
      }),
      prisma.chartOfAccount.create({
        data: {
          accountCode: `TX-IN2-${runSuffix}`,
          name: `Input VAT 2 ${runSuffix}`,
          accountType: AccountType.ASSET,
          isPosting: true,
          isActive: true,
        },
      }),
    ]);
    arAccountId = arAcc.id;
    apAccountId = apAcc.id;
    expAccountId = expAcc.id;
    taxAssetAccountId = taxAcc1.id;
    taxAssetAccount2Id = taxAcc2.id;
    createdCoaIds.push(
      arAccountId,
      apAccountId,
      expAccountId,
      taxAssetAccountId,
      taxAssetAccount2Id,
    );

    const activeCfg = await prisma.accountingConfig.findFirst({
      where: { isActive: true },
    });
    if (!activeCfg) {
      const retAcc = await prisma.chartOfAccount.create({
        data: {
          accountCode: `TX-RE-${runSuffix}`,
          name: `Tax RE ${runSuffix}`,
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

    const vendor = await prisma.vendor.create({
      data: {
        code: `VTX-${runSuffix}`,
        name: `Vendor Tax ${runSuffix}`,
        defaultCurrencyId: baseCurrencyId,
        isActive: true,
      },
    });
    vendorId = vendor.id;

    const fyResult = await prisma.$transaction(async (tx) => {
      await tx.$executeRawUnsafe('SELECT pg_advisory_xact_lock(998877663)');
      const [maxRow] = await tx.$queryRawUnsafe<Array<{ max_year: number | null }>>(
        'SELECT MAX(EXTRACT(YEAR FROM end_date))::int AS max_year FROM fiscal_years',
      );
      const nextYear = Math.max((maxRow?.max_year ?? 2025) + 1, 2040);
      const start = new Date(Date.UTC(nextYear, 0, 1));
      const end = new Date(Date.UTC(nextYear, 11, 31));
      const fy = await tx.fiscalYear.create({
        data: {
          code: `FY-TX-${nextYear}-${runSuffix}`,
          name: `FY Tax ${nextYear}`,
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
    if (createdBillIds.length > 0) {
      await prisma.$executeRawUnsafe(`ALTER TABLE ap_bills DISABLE TRIGGER trg_ap_bills_immutability`);
      await prisma.$executeRawUnsafe(`ALTER TABLE ap_bill_lines DISABLE TRIGGER trg_ap_bill_lines_immutability`);
      await prisma.$executeRawUnsafe(`ALTER TABLE ap_bill_lines DISABLE TRIGGER trg_ap_bill_lines_validate_commit`);
      await prisma.apBillLine.deleteMany({ where: { billId: { in: createdBillIds } } });
      await prisma.apBill.deleteMany({ where: { id: { in: createdBillIds } } });
      await prisma.$executeRawUnsafe(`ALTER TABLE ap_bill_lines ENABLE TRIGGER trg_ap_bill_lines_validate_commit`);
      await prisma.$executeRawUnsafe(`ALTER TABLE ap_bill_lines ENABLE TRIGGER trg_ap_bill_lines_immutability`);
      await prisma.$executeRawUnsafe(`ALTER TABLE ap_bills ENABLE TRIGGER trg_ap_bills_immutability`);
    }
    if (createdJournalIds.length > 0) {
      await prisma.$executeRawUnsafe(`ALTER TABLE journal_entries DISABLE TRIGGER ALL`);
      await prisma.$executeRawUnsafe(`ALTER TABLE journal_entry_lines DISABLE TRIGGER ALL`);
      await prisma.journalEntryLine.deleteMany({ where: { journalEntryId: { in: createdJournalIds } } });
      await prisma.journalEntry.deleteMany({ where: { id: { in: createdJournalIds } } });
      await prisma.$executeRawUnsafe(`ALTER TABLE journal_entry_lines ENABLE TRIGGER ALL`);
      await prisma.$executeRawUnsafe(`ALTER TABLE journal_entries ENABLE TRIGGER ALL`);
    }
    if (createdTaxTypeIds.length > 0) {
      await prisma.taxType.deleteMany({ where: { id: { in: createdTaxTypeIds } } });
    }
    if (vendorId) {
      await prisma.vendor.deleteMany({ where: { id: vendorId } });
    }
    if (createdPeriodId) {
      await prisma.accountingPeriod.deleteMany({ where: { id: createdPeriodId } });
    }
    if (createdFyId) {
      await prisma.fiscalYear.deleteMany({ where: { id: createdFyId } });
    }
    if (createdAccountingConfigId) {
      await prisma.accountingConfig.deleteMany({ where: { id: createdAccountingConfigId } });
    }
    if (createdCurrencyIds.length > 0) {
      await prisma.currency.deleteMany({ where: { id: { in: createdCurrencyIds } } });
    }
    if (createdCoaIds.length > 0) {
      await prisma.chartOfAccount.deleteMany({ where: { id: { in: createdCoaIds } } });
    }
    if (actorId) {
      await prisma.user.deleteMany({ where: { id: actorId } });
    }
    await prisma.$disconnect();
    await prisma2.$disconnect();
  });

  it('enforces unique code, percentage check constraints, AuditLog rollback, and COA deactivation guard', async () => {
    const tt = await taxTypesService.createTaxType(
      {
        code: `VAT-${runSuffix}`,
        name: `VAT 5 ${runSuffix}`,
        percentage: '5.000',
        scope: TaxScope.PER_CHARGE_CODE,
        ledgerAccountId: taxAssetAccountId,
      },
      actorId,
    );
    createdTaxTypeIds.push(tt.id);

    // Duplicate code -> 409
    await expect(
      taxTypesService.createTaxType(
        { code: `VAT-${runSuffix}`, name: 'Dup', percentage: '5' },
        actorId,
      ),
    ).rejects.toBeInstanceOf(ConflictException);

    // DB check constraint chk_tax_types_percentage_range
    await expect(
      prisma.$executeRawUnsafe(
        `INSERT INTO tax_types (id, code, name, percentage, scope, is_active) VALUES (gen_random_uuid(), 'BAD-${runSuffix}', 'Bad', 100.001, 'PER_CHARGE_CODE', true)`,
      ),
    ).rejects.toThrow();

    // Active TaxType blocks ChartOfAccountsService.deactivateAccount (409)
    await expect(
      coaService.deactivateAccount(taxAssetAccountId, actorId),
    ).rejects.toBeInstanceOf(ConflictException);

    // AuditLog rollback on failed deactivation
    const auditBefore = await prisma.auditLog.count({
      where: { userId: actorId, action: 'TAX_TYPE_DEACTIVATED' },
    });
    await expect(
      taxTypesService.deactivateTaxType(tt.id, actorId),
    ).resolves.toMatchObject({ isActive: false });
    await expect(
      taxTypesService.deactivateTaxType(tt.id, actorId),
    ).rejects.toBeInstanceOf(ConflictException);
    const auditAfter = await prisma.auditLog.count({
      where: { userId: actorId, action: 'TAX_TYPE_DEACTIVATED' },
    });
    expect(auditAfter).toBe(auditBefore + 1);

    // Inactive TaxType no longer blocks ChartOfAccount deactivation
    const deactivatedAcc = await coaService.deactivateAccount(
      taxAssetAccountId,
      actorId,
    );
    expect(deactivatedAcc.isActive).toBe(false);
    await prisma.chartOfAccount.update({
      where: { id: taxAssetAccountId },
      data: { isActive: true },
    });
  });

  it('captures AP Bill taxPercentageSnapshot, preserves it across FX edits and POSTED state, while new lines use updated percentage', async () => {
    const tt = await taxTypesService.createTaxType(
      {
        code: `SNAP-${runSuffix}`,
        name: `Snap VAT ${runSuffix}`,
        percentage: '5.000',
        ledgerAccountId: taxAssetAccountId,
      },
      actorId,
    );
    createdTaxTypeIds.push(tt.id);

    // 1. Create DRAFT bill at 5%
    const draftBill = await apBillsService.createDraft(
      {
        vendorId,
        vendorInvoiceNumber: `INV-SNAP-${runSuffix}`,
        invoiceDate: periodStartDate.toISOString(),
        currencyId: fxCurrencyId,
        exchangeRate: '2.00',
        lines: [
          {
            expenseAccountId: expAccountId,
            taxTypeId: tt.id,
            description: 'Initial 5% line',
            quantity: '1',
            unitPrice: '100.00',
          },
        ],
      },
      actorId,
    );
    createdBillIds.push(draftBill.id);
    const firstLineId = draftBill.lines[0].id;
    expect(new Prisma.Decimal(draftBill.lines[0].taxPercentageSnapshot!).toFixed(3)).toBe('5.000');
    expect(new Prisma.Decimal(draftBill.lines[0].taxAmount).toFixed(2)).toBe('5.00');

    // 2. Update TaxType percentage to 10% and ledgerAccountId to taxAssetAccount2Id
    await taxTypesService.updateTaxType(
      tt.id,
      { percentage: '10.000', ledgerAccountId: taxAssetAccount2Id },
      actorId,
    );

    // 3. Edit exchangeRate on DRAFT bill -> first line preserves 5.000% snapshot!
    const afterFxEdit = await apBillsService.updateDraft(
      draftBill.id,
      { exchangeRate: '3.00' },
      actorId,
    );
    const line1AfterFx = afterFxEdit.lines.find((l) => l.id === firstLineId)!;
    expect(new Prisma.Decimal(line1AfterFx.taxPercentageSnapshot!).toFixed(3)).toBe('5.000');
    expect(new Prisma.Decimal(line1AfterFx.taxAmount).toFixed(2)).toBe('5.00');
    expect(new Prisma.Decimal(line1AfterFx.taxBase).toFixed(2)).toBe('15.00');

    // 4. Add a new line -> uses new 10.000% rate!
    const afterAdd = await apBillsService.addLine(
      draftBill.id,
      {
        expenseAccountId: expAccountId,
        taxTypeId: tt.id,
        description: 'New 10% line',
        quantity: '1',
        unitPrice: '100.00',
      },
      actorId,
    );
    const line2 = afterAdd.lines.find((l) => l.id !== firstLineId)!;
    expect(new Prisma.Decimal(line2.taxPercentageSnapshot!).toFixed(3)).toBe('10.000');
    expect(new Prisma.Decimal(line2.taxAmount).toFixed(2)).toBe('10.00');

    // 5. Transition DRAFT -> PENDING_APPROVAL -> APPROVED & post bill, then change TaxType to 15%
    await prisma.apBill.update({
      where: { id: draftBill.id },
      data: {
        status: ApBillStatus.PENDING_APPROVAL,
        submittedById: actorId,
        submittedAt: new Date(),
      },
    });
    await prisma.apBill.update({
      where: { id: draftBill.id },
      data: {
        status: ApBillStatus.APPROVED,
        approvedById: actorId,
        approvedAt: new Date(),
      },
    });
    const posted = await apBillsService.postBill(
      draftBill.id,
      {
        fiscalYearId: fyId,
        accountingPeriodId: periodId,
        postingDate: periodStartDate.toISOString(),
      },
      actorId,
    );
    if (posted.journalEntryId) createdJournalIds.push(posted.journalEntryId);

    await taxTypesService.updateTaxType(tt.id, { percentage: '15.000' }, actorId);

    const persistedBill = await prisma.apBill.findUniqueOrThrow({
      where: { id: draftBill.id },
      include: { lines: { orderBy: { lineNumber: 'asc' } } },
    });
    expect(new Prisma.Decimal(persistedBill.lines[0].taxPercentageSnapshot!).toFixed(3)).toBe('5.000');
    expect(new Prisma.Decimal(persistedBill.lines[0].taxAmount).toFixed(2)).toBe('5.00');
    expect(new Prisma.Decimal(persistedBill.lines[1].taxPercentageSnapshot!).toFixed(3)).toBe('10.000');
    expect(new Prisma.Decimal(persistedBill.lines[1].taxAmount).toFixed(2)).toBe('10.00');
  });

  it('rejects inactive/nonexistent TaxType on manual journal and serializes TaxType deactivation vs AP Bill & Journal creation (pg_stat_activity)', async () => {
    const inactiveTt = await taxTypesService.createTaxType(
      { code: `INJ-${runSuffix}`, name: 'Inactive J', percentage: '5' },
      actorId,
    );
    createdTaxTypeIds.push(inactiveTt.id);
    await taxTypesService.deactivateTaxType(inactiveTt.id, actorId);

    await expect(
      journalsService.createDraft(
        {
          fiscalYearId: fyId,
          accountingPeriodId: periodId,
          entryDate: periodStartDate.toISOString(),
          currencyId: baseCurrencyId,
          description: 'Inactive TaxType JE',
          lines: [
            { accountId: arAccountId, debitAmount: '50.00', creditAmount: '0', taxTypeId: inactiveTt.id },
            { accountId: expAccountId, debitAmount: '0', creditAmount: '50.00' },
          ],
        },
        actorId,
      ),
    ).rejects.toBeInstanceOf(UnprocessableEntityException);

    // 2-connection pg_stat_activity proof: TaxType FOR UPDATE blocks ApBillsService.createDraft FOR SHARE
    const raceTt = await taxTypesService.createTaxType(
      {
        code: `RC-${runSuffix}`,
        name: `Race Tax ${runSuffix}`,
        percentage: '5',
        ledgerAccountId: taxAssetAccountId,
      },
      actorId,
    );
    createdTaxTypeIds.push(raceTt.id);

    let releaseHolder!: () => void;
    const holderReady = new Promise<void>((resolve) => {
      const waitHold = new Promise<void>((res) => {
        releaseHolder = res;
      });
      prisma
        .$transaction(async (tx) => {
          await tx.$queryRaw`
            SELECT id FROM tax_types WHERE id = ${raceTt.id}::uuid FOR UPDATE
          `;
          resolve();
          await waitHold;
        })
        .catch(() => {});
    });
    await holderReady;

    const blockedBillPromise = apBillsService2.createDraft(
      {
        vendorId,
        vendorInvoiceNumber: `INV-WAIT-${runSuffix}`,
        invoiceDate: periodStartDate.toISOString(),
        currencyId: baseCurrencyId,
        exchangeRate: '1',
        lines: [
          {
            expenseAccountId: expAccountId,
            taxTypeId: raceTt.id,
            description: 'Lock wait line',
            quantity: '1',
            unitPrice: '100.00',
          },
        ],
      },
      actorId,
    );

    let sawWait = false;
    for (let i = 0; i < 40; i += 1) {
      const waits = await prisma2.$queryRaw<Array<{ pid: number }>>`
        SELECT pid
        FROM pg_stat_activity
        WHERE datname = current_database()
          AND wait_event_type = 'Lock'
          AND query ILIKE '%FROM tax_types%'
      `;
      if (waits.length > 0) {
        sawWait = true;
        break;
      }
      await new Promise((r) => setTimeout(r, 25));
    }
    expect(sawWait).toBe(true);

    releaseHolder();
    const createdBill = await blockedBillPromise;
    createdBillIds.push(createdBill.id);
    await prisma.apBillLine.deleteMany({ where: { billId: createdBill.id } });
    await prisma.apBill.delete({ where: { id: createdBill.id } });
    createdBillIds.pop();

    // Race: deactivateTaxType vs JournalsService.createDraft
    const [deactRes, jeRes] = await Promise.allSettled([
      taxTypesService.deactivateTaxType(raceTt.id, actorId),
      journalsService2.createDraft(
        {
          fiscalYearId: fyId,
          accountingPeriodId: periodId,
          entryDate: periodStartDate.toISOString(),
          currencyId: baseCurrencyId,
          description: `Race JE ${runSuffix}`,
          lines: [
            { accountId: arAccountId, debitAmount: '25.00', creditAmount: '0', taxTypeId: raceTt.id },
            { accountId: expAccountId, debitAmount: '0', creditAmount: '25.00' },
          ],
        },
        actorId,
      ),
    ]);
    if (jeRes.status === 'fulfilled') {
      createdJournalIds.push(jeRes.value.id);
    }
    expect(deactRes.status === 'fulfilled' && jeRes.status === 'fulfilled').toBe(false);

    // Race: TaxTypesService.updateTaxType (COA FOR SHARE -> tax_types FOR UPDATE) vs COA.deactivateAccount (COA FOR UPDATE)
    if (deactRes.status === 'fulfilled') {
      await prisma.taxType.update({ where: { id: raceTt.id }, data: { isActive: true } });
    }
    const [updTtRes, deactCoaRes] = await Promise.allSettled([
      taxTypesService.updateTaxType(
        raceTt.id,
        { ledgerAccountId: taxAssetAccount2Id },
        actorId,
      ),
      coaService2.deactivateAccount(taxAssetAccount2Id, actorId),
    ]);
    expect(updTtRes.status === 'fulfilled' && deactCoaRes.status === 'fulfilled').toBe(false);
    if (deactCoaRes.status === 'fulfilled') {
      await prisma.chartOfAccount.update({
        where: { id: taxAssetAccount2Id },
        data: { isActive: true },
      });
    }
  });
});
