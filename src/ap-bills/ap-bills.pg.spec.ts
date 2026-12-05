import {
  ConflictException,
  NotFoundException,
  UnprocessableEntityException,
} from '@nestjs/common';
import {
  AccountType,
  ApBillStatus,
  JobApBillingStatus,
  JobArBillingStatus,
  JobClosureStatus,
  Prisma,
  PrismaClient,
  TransportMode,
} from '@prisma/client';
import { randomUUID } from 'node:crypto';
import { ApprovalWorkflowPolicyService } from '../approvals/approval-workflow-policy.service.js';
import { ApprovalsService } from '../approvals/approvals.service.js';
import { PrismaService } from '../database/prisma.service.js';
import { JournalsService } from '../journals/journals.service.js';
import { ApBillsService } from './ap-bills.service.js';

const testDbUrl = process.env.TEST_DATABASE_URL;

describe.skipIf(!testDbUrl)('ApBillsService PostgreSQL Integration (Phase 3B.3-A)', () => {
  let prisma: PrismaClient;
  let prisma2: PrismaClient;
  let service: ApBillsService;
  let service2: ApBillsService;

  const runSuffix = randomUUID().slice(0, 6).toUpperCase();

  let userId: string;
  let vendorId: string;
  let inactiveVendorId: string;
  let baseCurrencyId: string;
  let fxCurrencyId: string;
  let inactiveCurrencyId: string;
  let expenseAccountId: string;
  let inputTaxAccountId: string;
  let inputTaxAccount2Id: string;
  let outputTaxLiabilityAccountId: string;
  let taxTypeId: string;
  let taxType2Id: string;
  let customerId: string;
  let enquiryId: string;
  let quotationId: string;
  let qv1Id: string;
  let qv2Id: string;
  let bookingId: string;
  let booking2Id: string;
  let job1Id: string;
  let job2Id: string;
  let accountingConfigId: string;
  let prevBaseCurrencyId: string | null = null;
  let createdConfig = false;

  const createdBillIds: string[] = [];

  beforeAll(async () => {
    prisma = new PrismaClient({ datasources: { db: { url: testDbUrl } } });
    prisma2 = new PrismaClient({ datasources: { db: { url: testDbUrl } } });
    await Promise.all([prisma.$connect(), prisma2.$connect()]);

    const [dbRow] = await prisma.$queryRawUnsafe<Array<{ db: string }>>(
      'SELECT current_database() AS db',
    );
    if (dbRow?.db !== 'freight_forwarding_erp_test') {
      throw new Error(`Refusing to run PG tests against "${dbRow?.db}"`);
    }

    service = new ApBillsService(
      prisma as unknown as PrismaService,
      {} as ApprovalsService,
      {} as JournalsService,
      {} as ApprovalWorkflowPolicyService,
    );
    service2 = new ApBillsService(
      prisma2 as unknown as PrismaService,
      {} as ApprovalsService,
      {} as JournalsService,
      {} as ApprovalWorkflowPolicyService,
    );

    userId = (
      await prisma.user.create({
        data: {
          email: `apb-${runSuffix.toLowerCase()}@test.local`,
          passwordHash: 'test-hash',
          name: 'AP Bill Tester',
        },
      })
    ).id;

    let baseCurr = await prisma.currency.findFirst({ where: { isBase: true, isActive: true } });
    if (!baseCurr) {
      baseCurr = await prisma.currency.create({
        data: { code: `B${runSuffix.slice(0, 3)}`, name: 'Base APB', decimalPlaces: 2, isBase: true },
      });
    }
    baseCurrencyId = baseCurr.id;

    fxCurrencyId = (
      await prisma.currency.create({
        data: { code: `X${runSuffix.slice(0, 4)}`, name: `FX APB ${runSuffix}`, decimalPlaces: 2 },
      })
    ).id;
    inactiveCurrencyId = (
      await prisma.currency.create({
        data: {
          code: `I${runSuffix.slice(0, 4)}`,
          name: `Inactive ${runSuffix}`,
          decimalPlaces: 2,
          isActive: false,
        },
      })
    ).id;

    const makeCoa = (suffix: string, accountType: AccountType) =>
      prisma.chartOfAccount.create({
        data: {
          accountCode: `APB-${runSuffix}-${suffix}`,
          name: `APB Test ${suffix}`,
          accountType,
          isPosting: true,
          isActive: true,
        },
      });

    expenseAccountId = (await makeCoa('EXP', AccountType.EXPENSE)).id;
    inputTaxAccountId = (await makeCoa('ITX', AccountType.ASSET)).id;
    inputTaxAccount2Id = (await makeCoa('ITX2', AccountType.ASSET)).id;
    outputTaxLiabilityAccountId = (await makeCoa('OTX', AccountType.LIABILITY)).id;

    taxTypeId = (
      await prisma.taxType.create({
        data: {
          code: `TX-${runSuffix}`,
          name: `Input VAT 5% ${runSuffix}`,
          percentage: new Prisma.Decimal('5.000'),
          ledgerAccountId: inputTaxAccountId,
        },
      })
    ).id;
    taxType2Id = (
      await prisma.taxType.create({
        data: {
          code: `TX2-${runSuffix}`,
          name: `Input VAT 10% ${runSuffix}`,
          percentage: new Prisma.Decimal('10.000'),
          ledgerAccountId: inputTaxAccount2Id,
        },
      })
    ).id;

    const activeCfg = await prisma.accountingConfig.findFirst({ where: { isActive: true } });
    if (activeCfg) {
      accountingConfigId = activeCfg.id;
      prevBaseCurrencyId = activeCfg.baseCurrencyId;
      await prisma.accountingConfig.update({
        where: { id: activeCfg.id },
        data: { baseCurrencyId },
      });
    } else {
      createdConfig = true;
      accountingConfigId = (
        await prisma.accountingConfig.create({
          data: { baseCurrencyId, isActive: true },
        })
      ).id;
    }

    vendorId = (
      await prisma.vendor.create({
        data: { code: `VA-${runSuffix}`, name: `Active Vendor ${runSuffix}`, isActive: true },
      })
    ).id;
    inactiveVendorId = (
      await prisma.vendor.create({
        data: { code: `VI-${runSuffix}`, name: `Inactive Vendor ${runSuffix}`, isActive: false },
      })
    ).id;

    customerId = (
      await prisma.customer.create({
        data: { code: `CU-${runSuffix}`, name: `Cust ${runSuffix}`, defaultCurrencyId: baseCurrencyId },
      })
    ).id;
    const transportMode = Object.values(TransportMode)[0];
    enquiryId = (
      await prisma.salesEnquiry.create({
        data: { enquiryNo: `ENQ-${runSuffix}`, customerId, mode: transportMode },
      })
    ).id;
    quotationId = (
      await prisma.quotation.create({
        data: { quotationNo: `QT-${runSuffix}`, customerId, enquiryId },
      })
    ).id;
    qv1Id = (
      await prisma.quotationVersion.create({
        data: {
          quotationId,
          versionNo: 1,
          currencyId: baseCurrencyId,
          exchangeRateSnapshot: 1,
          subtotal: 100,
          taxTotal: 0,
          totalAmount: 100,
          validUntil: new Date('2027-01-01'),
        },
      })
    ).id;
    qv2Id = (
      await prisma.quotationVersion.create({
        data: {
          quotationId,
          versionNo: 2,
          currencyId: baseCurrencyId,
          exchangeRateSnapshot: 1,
          subtotal: 100,
          taxTotal: 0,
          totalAmount: 100,
          validUntil: new Date('2027-01-01'),
        },
      })
    ).id;
    bookingId = (
      await prisma.booking.create({
        data: {
          bookingNo: `BK-${runSuffix}`,
          quotationVersionId: qv1Id,
          customerId,
          mode: transportMode,
        },
      })
    ).id;
    booking2Id = (
      await prisma.booking.create({
        data: {
          bookingNo: `BK2-${runSuffix}`,
          quotationVersionId: qv2Id,
          customerId,
          mode: transportMode,
        },
      })
    ).id;

    job1Id = (
      await prisma.job.create({
        data: {
          jobNo: `JOB1-${runSuffix}`,
          bookingId,
          customerId,
          mode: transportMode,
          currencyId: baseCurrencyId,
          exchangeRateSnapshot: new Prisma.Decimal('1'),
          budgetRevenueTotal: new Prisma.Decimal('1000'),
          budgetCostTotal: new Prisma.Decimal('500'),
          apBillingStatus: JobApBillingStatus.PENDING,
          arBillingStatus: JobArBillingStatus.UNBILLED,
          closureStatus: JobClosureStatus.OPEN,
        },
      })
    ).id;

    job2Id = (
      await prisma.job.create({
        data: {
          jobNo: `JOB2-${runSuffix}`,
          bookingId: booking2Id,
          customerId,
          mode: transportMode,
          currencyId: baseCurrencyId,
          exchangeRateSnapshot: new Prisma.Decimal('1'),
          budgetRevenueTotal: new Prisma.Decimal('1000'),
          budgetCostTotal: new Prisma.Decimal('500'),
          apBillingStatus: JobApBillingStatus.PENDING,
          arBillingStatus: JobArBillingStatus.UNBILLED,
          closureStatus: JobClosureStatus.OPEN,
        },
      })
    ).id;
  });

  afterAll(async () => {
    try {
      if (accountingConfigId) {
        if (createdConfig) {
          await prisma.accountingConfig.delete({ where: { id: accountingConfigId } });
        } else if (prevBaseCurrencyId) {
          await prisma.accountingConfig.update({
            where: { id: accountingConfigId },
            data: { baseCurrencyId: prevBaseCurrencyId },
          });
        }
      }
      await prisma.auditLog.deleteMany({
        where: { userId, module: 'AP_BILLS' },
      });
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
      if (job1Id && job2Id) {
        await prisma.job.deleteMany({ where: { id: { in: [job1Id, job2Id] } } });
      }
      if (bookingId && booking2Id) {
        await prisma.booking.deleteMany({ where: { id: { in: [bookingId, booking2Id] } } });
      }
      if (qv1Id && qv2Id) {
        await prisma.quotationVersion.deleteMany({ where: { id: { in: [qv1Id, qv2Id] } } });
      }
      if (quotationId) await prisma.quotation.deleteMany({ where: { id: quotationId } });
      if (enquiryId) await prisma.salesEnquiry.deleteMany({ where: { id: enquiryId } });
      if (customerId) await prisma.customer.deleteMany({ where: { id: customerId } });
      await prisma.vendor.deleteMany({ where: { id: { in: [vendorId, inactiveVendorId] } } });
      if (taxTypeId || taxType2Id) {
        await prisma.taxType.deleteMany({
          where: { id: { in: [taxTypeId, taxType2Id].filter(Boolean) } },
        });
      }
      await prisma.chartOfAccount.deleteMany({
        where: {
          id: {
            in: [
              expenseAccountId,
              inputTaxAccountId,
              inputTaxAccount2Id,
              outputTaxLiabilityAccountId,
            ].filter(Boolean),
          },
        },
      });
      await prisma.currency.deleteMany({ where: { id: { in: [fxCurrencyId, inactiveCurrencyId] } } });
      if (userId) await prisma.user.deleteMany({ where: { id: userId } });
    } finally {
      await Promise.all([prisma.$disconnect(), prisma2.$disconnect()]);
    }
  });

  it('creates a DRAFT bill with server-calculated decimals, tax, roundingBase, and AuditLog', async () => {
    const bill = await service.createDraft(
      {
        vendorId,
        vendorInvoiceNumber: `INV-CALC-${runSuffix}`,
        invoiceDate: '2026-01-10',
        dueDate: '2026-02-10',
        currencyId: fxCurrencyId,
        exchangeRate: '3.6725',
        lines: [
          { expenseAccountId, jobId: job1Id, description: 'Freight 1', quantity: '1', unitPrice: '33.33' },
          { expenseAccountId, jobId: job2Id, description: 'Freight 2', quantity: '1', unitPrice: '33.33' },
          {
            expenseAccountId,
            taxTypeId,
            description: 'Handling + 5% VAT',
            quantity: '1',
            unitPrice: '33.34',
          },
        ],
      },
      userId,
    );
    createdBillIds.push(bill.id);

    expect(bill.status).toBe(ApBillStatus.DRAFT);
    expect(bill.jobId).toBeNull(); // Consolidated invoice across job1 and job2
    expect(new Prisma.Decimal(bill.subtotalAmount).toFixed(2)).toBe('100.00');
    expect(new Prisma.Decimal(bill.taxAmount).toFixed(2)).toBe('1.67'); // 33.34 * 5% = 1.667 -> 1.67
    expect(new Prisma.Decimal(bill.totalAmount).toFixed(2)).toBe('101.67');

    const audit = await prisma.auditLog.findFirst({
      where: { userId, module: 'AP_BILLS', action: 'AP_BILL_DRAFT_CREATED' },
      orderBy: { createdAt: 'desc' },
    });
    expect(audit).not.toBeNull();
  });

  it('rejects inactive vendor, inactive currency, and LIABILITY tax account without leaving partial rows or AuditLog', async () => {
    const invNo = `INV-ROLLBACK-${runSuffix}`;
    const auditBefore = await prisma.auditLog.count({
      where: { userId, module: 'AP_BILLS' },
    });
    await expect(
      service.createDraft(
        {
          vendorId: inactiveVendorId,
          vendorInvoiceNumber: invNo,
          invoiceDate: '2026-01-10',
          currencyId: fxCurrencyId,
          exchangeRate: '3.67',
          lines: [{ expenseAccountId, description: 'L1', quantity: '1', unitPrice: '10.00' }],
        },
        userId,
      ),
    ).rejects.toThrow(UnprocessableEntityException);

    await expect(
      service.createDraft(
        {
          vendorId,
          vendorInvoiceNumber: invNo,
          invoiceDate: '2026-01-10',
          currencyId: inactiveCurrencyId,
          exchangeRate: '3.67',
          lines: [{ expenseAccountId, description: 'L1', quantity: '1', unitPrice: '10.00' }],
        },
        userId,
      ),
    ).rejects.toThrow(UnprocessableEntityException);

    await expect(
      service.createDraft(
        {
          vendorId,
          vendorInvoiceNumber: invNo,
          invoiceDate: '2026-01-10',
          currencyId: fxCurrencyId,
          exchangeRate: '3.67',
          lines: [
            {
              expenseAccountId,
              taxTypeId,
              taxAccountId: outputTaxLiabilityAccountId,
              description: 'L1',
              quantity: '1',
              unitPrice: '100.00',
            },
          ],
        },
        userId,
      ),
    ).rejects.toThrow(UnprocessableEntityException);

    const rolledBack = await prisma.apBill.findFirst({
      where: { vendorId, normalizedInvoiceKey: invNo },
    });
    expect(rolledBack).toBeNull();
    const auditAfter = await prisma.auditLog.count({
      where: { userId, module: 'AP_BILLS' },
    });
    expect(auditAfter).toBe(auditBefore);
  });

  it('supports add, update, and delete lines on DRAFT and enforces DRAFT-only modification', async () => {
    const bill = await service.createDraft(
      {
        vendorId,
        vendorInvoiceNumber: `INV-LINES-${runSuffix}`,
        invoiceDate: '2026-01-10',
        currencyId: fxCurrencyId,
        exchangeRate: '3.6700',
        jobId: job1Id,
        lines: [{ expenseAccountId, description: 'Initial', quantity: '2', unitPrice: '25.00' }],
      },
      userId,
    );
    createdBillIds.push(bill.id);

    // Reject line with different jobId when header jobId is set
    await expect(
      service.addLine(
        bill.id,
        { expenseAccountId, jobId: job2Id, description: 'Wrong job', quantity: '1', unitPrice: '10.00' },
        userId,
      ),
    ).rejects.toThrow(UnprocessableEntityException);

    const afterAdd = await service.addLine(
      bill.id,
      { expenseAccountId, description: 'Added', quantity: '1', unitPrice: '30.00' },
      userId,
    );
    expect(afterAdd.lines).toHaveLength(2);
    expect(new Prisma.Decimal(afterAdd.totalAmount).toFixed(2)).toBe('80.00');

    const secondLineId = afterAdd.lines[1].id;
    const afterUpdate = await service.updateLine(
      bill.id,
      secondLineId,
      { unitPrice: '40.00' },
      userId,
    );
    expect(new Prisma.Decimal(afterUpdate.totalAmount).toFixed(2)).toBe('90.00');

    const afterDelete = await service.deleteLine(bill.id, secondLineId, userId);
    expect(afterDelete.lines).toHaveLength(1);
    expect(new Prisma.Decimal(afterDelete.totalAmount).eq(new Prisma.Decimal('50.00'))).toBe(true);

    // Cannot delete the last remaining line
    await expect(
      service.deleteLine(bill.id, afterDelete.lines[0].id, userId),
    ).rejects.toThrow(UnprocessableEntityException);

    // Cannot modify or delete a line belonging to another bill
    const otherBill = await service.createDraft(
      {
        vendorId,
        vendorInvoiceNumber: `INV-OTHER-${runSuffix}`,
        invoiceDate: '2026-01-10',
        currencyId: fxCurrencyId,
        exchangeRate: '3.6700',
        lines: [{ expenseAccountId, description: 'Other', quantity: '1', unitPrice: '20.00' }],
      },
      userId,
    );
    createdBillIds.push(otherBill.id);

    await expect(
      service.updateLine(bill.id, otherBill.lines[0].id, { unitPrice: '99.00' }, userId),
    ).rejects.toThrow(NotFoundException);
    await expect(
      service.deleteLine(bill.id, otherBill.lines[0].id, userId),
    ).rejects.toThrow(NotFoundException);

    // Recalculate header & lines when changing exchangeRate and currencyId
    const recalced = await service.updateDraft(
      bill.id,
      { exchangeRate: '3.7000' },
      userId,
    );
    expect(new Prisma.Decimal(recalced.totalBase).eq(new Prisma.Decimal('185.00'))).toBe(true);

    const switchedToBase = await service.updateDraft(
      bill.id,
      { currencyId: baseCurrencyId, exchangeRate: '1' },
      userId,
    );
    expect(new Prisma.Decimal(switchedToBase.totalBase).eq(new Prisma.Decimal('50.00'))).toBe(true);

    // Move bill to PENDING_APPROVAL and verify updates are blocked and bill remains unchanged
    await prisma.apBill.update({
      where: { id: bill.id },
      data: { status: ApBillStatus.PENDING_APPROVAL },
    });

    await expect(
      service.updateDraft(bill.id, { notes: 'Should fail' }, userId),
    ).rejects.toThrow(ConflictException);
    await expect(
      service.addLine(
        bill.id,
        { expenseAccountId, description: 'Blocked', quantity: '1', unitPrice: '10.00' },
        userId,
      ),
    ).rejects.toThrow(ConflictException);

    const unchanged = await service.getBillById(bill.id);
    expect(unchanged.notes).toBeNull();
    expect(unchanged.lines).toHaveLength(1);
  });

  it('prevents concurrent duplicate invoice creation across two DB connections', async () => {
    const dupInv = `INV-CONC-${runSuffix}`;
    const payload = {
      vendorId,
      vendorInvoiceNumber: dupInv,
      invoiceDate: '2026-01-10',
      currencyId: fxCurrencyId,
      exchangeRate: '3.6700',
      lines: [{ expenseAccountId, description: 'Concurrent', quantity: '1', unitPrice: '100.00' }],
    };

    const results = await Promise.allSettled([
      service.createDraft(payload, userId),
      service2.createDraft(payload, userId),
    ]);

    const fulfilled = results.filter((r) => r.status === 'fulfilled');
    const rejected = results.filter((r) => r.status === 'rejected');

    expect(fulfilled).toHaveLength(1);
    expect(rejected).toHaveLength(1);

    if (fulfilled[0].status === 'fulfilled') {
      createdBillIds.push(fulfilled[0].value.id);
    }
    if (rejected[0].status === 'rejected') {
      expect(rejected[0].reason).toBeInstanceOf(ConflictException);
    }
  });

  it('serializes concurrent line updates and concurrent header vs line updates without lost totals', async () => {
    const bill = await service.createDraft(
      {
        vendorId,
        vendorInvoiceNumber: `INV-CONCLINE-${runSuffix}`,
        invoiceDate: '2026-01-10',
        currencyId: fxCurrencyId,
        exchangeRate: '3.6700',
        lines: [
          { expenseAccountId, description: 'Line A', quantity: '1', unitPrice: '10.00' },
          { expenseAccountId, description: 'Line B', quantity: '1', unitPrice: '20.00' },
        ],
      },
      userId,
    );
    createdBillIds.push(bill.id);

    const lineAId = bill.lines[0].id;
    const lineBId = bill.lines[1].id;

    // 1. Concurrent line updates on different lines of the same bill
    const [resA, resB] = await Promise.all([
      service.updateLine(bill.id, lineAId, { unitPrice: '15.00' }, userId),
      service2.updateLine(bill.id, lineBId, { unitPrice: '25.00' }, userId),
    ]);
    expect(resA.id).toBe(bill.id);
    expect(resB.id).toBe(bill.id);

    const afterLines = await service.getBillById(bill.id);
    expect(new Prisma.Decimal(afterLines.totalAmount).eq(new Prisma.Decimal('40.00'))).toBe(true);
    expect(new Prisma.Decimal(afterLines.totalBase).eq(new Prisma.Decimal('146.80'))).toBe(true);

    // 2. Concurrent header exchangeRate update vs line update
    await Promise.all([
      service.updateDraft(bill.id, { exchangeRate: '3.7000' }, userId),
      service2.updateLine(bill.id, lineAId, { unitPrice: '35.00' }, userId),
    ]);

    const afterHeaderAndLine = await service.getBillById(bill.id);
    const expectedTotalAmt = afterHeaderAndLine.lines.reduce(
      (acc, l) => acc.add(l.lineAmount).add(l.taxAmount),
      new Prisma.Decimal(0),
    );
    const expectedTotalBase = expectedTotalAmt
      .mul(afterHeaderAndLine.exchangeRate)
      .toDecimalPlaces(2, Prisma.Decimal.ROUND_HALF_UP);
    expect(new Prisma.Decimal(afterHeaderAndLine.totalAmount).eq(expectedTotalAmt)).toBe(true);
    expect(new Prisma.Decimal(afterHeaderAndLine.totalBase).eq(expectedTotalBase)).toBe(true);
  });

  it('Test A — clears taxTypeId and taxAccountId to SQL NULL when taxTypeId is set to null with omitted taxAccountId', async () => {
    const bill = await service.createDraft(
      {
        vendorId,
        vendorInvoiceNumber: `INV-CLRTAX-${runSuffix}`,
        invoiceDate: '2026-01-10',
        currencyId: fxCurrencyId,
        exchangeRate: '3.6700',
        lines: [
          {
            expenseAccountId,
            taxTypeId,
            taxAccountId: inputTaxAccountId,
            description: 'Taxable line',
            quantity: '1',
            unitPrice: '100.00',
          },
        ],
      },
      userId,
    );
    createdBillIds.push(bill.id);
    const lineId = bill.lines[0].id;

    // Regression: omitting both tax fields preserves taxTypeId & taxAccountId
    await service.updateLine(bill.id, lineId, { description: 'Taxable line edited' }, userId);
    const preserved = await prisma.apBillLine.findUniqueOrThrow({ where: { id: lineId } });
    expect(preserved.taxTypeId).toBe(taxTypeId);
    expect(preserved.taxAccountId).toBe(inputTaxAccountId);

    // Regression: supplying taxAccountId while clearing taxTypeId is rejected
    await expect(
      service.updateLine(bill.id, lineId, { taxTypeId: null, taxAccountId: inputTaxAccountId }, userId),
    ).rejects.toThrow(UnprocessableEntityException);

    // Clear taxTypeId without supplying taxAccountId -> persists SQL NULL for both
    await service.updateLine(bill.id, lineId, { taxTypeId: null }, userId);

    const persisted = await prisma.apBillLine.findUniqueOrThrow({ where: { id: lineId } });
    expect(persisted.taxTypeId).toBeNull();
    expect(persisted.taxAccountId).toBeNull();
    expect(new Prisma.Decimal(persisted.taxAmount).eq(new Prisma.Decimal('0'))).toBe(true);
    expect(new Prisma.Decimal(persisted.taxBase).eq(new Prisma.Decimal('0'))).toBe(true);
  });

  it('Test B — resolves new TaxType ledgerAccountId when switching taxTypeId with omitted taxAccountId', async () => {
    const bill = await service.createDraft(
      {
        vendorId,
        vendorInvoiceNumber: `INV-SWTAX-${runSuffix}`,
        invoiceDate: '2026-01-10',
        currencyId: fxCurrencyId,
        exchangeRate: '3.6700',
        lines: [
          {
            expenseAccountId,
            taxTypeId,
            description: 'Switch tax line',
            quantity: '1',
            unitPrice: '100.00',
          },
        ],
      },
      userId,
    );
    createdBillIds.push(bill.id);
    const lineId = bill.lines[0].id;
    expect(bill.lines[0].taxAccountId).toBe(inputTaxAccountId);

    // Switch to taxType2 (10%, ledgerAccountId = inputTaxAccount2Id) omitting taxAccountId
    await service.updateLine(bill.id, lineId, { taxTypeId: taxType2Id }, userId);

    const persisted = await prisma.apBillLine.findUniqueOrThrow({ where: { id: lineId } });
    expect(persisted.taxTypeId).toBe(taxType2Id);
    expect(persisted.taxAccountId).toBe(inputTaxAccount2Id);
    expect(persisted.taxAccountId).not.toBe(inputTaxAccountId);
    expect(new Prisma.Decimal(persisted.taxAmount).eq(new Prisma.Decimal('10.00'))).toBe(true);
    expect(new Prisma.Decimal(persisted.taxBase).eq(new Prisma.Decimal('36.70'))).toBe(true);

    // Explicitly supplying taxAccountId with a TaxType retains the explicit account
    await service.updateLine(
      bill.id,
      lineId,
      { taxTypeId: taxTypeId, taxAccountId: inputTaxAccount2Id },
      userId,
    );
    const explicitPersisted = await prisma.apBillLine.findUniqueOrThrow({ where: { id: lineId } });
    expect(explicitPersisted.taxTypeId).toBe(taxTypeId);
    expect(explicitPersisted.taxAccountId).toBe(inputTaxAccount2Id);
  });

  it('rejects addLine, updateLine, and deleteLine with ConflictException when bill currency changes concurrently (2-connection pg_stat_activity proof)', async () => {
    const bill = await service.createDraft(
      {
        vendorId,
        vendorInvoiceNumber: `INV-CONC-LINE-${runSuffix}`,
        invoiceDate: '2026-01-10',
        currencyId: fxCurrencyId,
        exchangeRate: '3.6700',
        lines: [
          {
            expenseAccountId,
            description: 'Initial line 1',
            quantity: '1',
            unitPrice: '50.00',
          },
          {
            expenseAccountId,
            description: 'Initial line 2',
            quantity: '1',
            unitPrice: '50.00',
          },
        ],
      },
      userId,
    );
    createdBillIds.push(bill.id);
    const lineId = bill.lines[0].id;

    const runRaceCase = async (
      nextCurrencyId: string,
      invokeLineOp: () => Promise<unknown>,
    ) => {
      let releaseUpdater!: () => void;
      const updaterLocked = new Promise<void>((resolve) => {
        const hold = new Promise<void>((res) => {
          releaseUpdater = res;
        });
        prisma
          .$transaction(async (tx) => {
            await tx.$queryRaw`
              SELECT id FROM ap_bills WHERE id = ${bill.id}::uuid FOR UPDATE
            `;
            resolve();
            await hold;
            await tx.$executeRaw`
              UPDATE ap_bills
              SET currency_id = ${nextCurrencyId}::uuid
              WHERE id = ${bill.id}::uuid
            `;
          })
          .catch(() => {});
      });

      await updaterLocked;

      const opPromise = invokeLineOp();

      let sawWait = false;
      for (let i = 0; i < 40; i += 1) {
        const waits = await prisma.$queryRaw<Array<{ pid: number }>>`
          SELECT pid
          FROM pg_stat_activity
          WHERE datname = current_database()
            AND wait_event_type = 'Lock'
            AND query ILIKE '%FROM ap_bills%'
        `;
        if (waits.length > 0) {
          sawWait = true;
          break;
        }
        await new Promise((r) => setTimeout(r, 25));
      }
      expect(sawWait).toBe(true);

      releaseUpdater();
      await expect(opPromise).rejects.toThrow(ConflictException);
    };

    await runRaceCase(baseCurrencyId, () =>
      service2.addLine(
        bill.id,
        { expenseAccountId, description: 'Race add', quantity: '1', unitPrice: '10.00' },
        userId,
      ),
    );
    await runRaceCase(fxCurrencyId, () =>
      service2.updateLine(bill.id, lineId, { description: 'Race update' }, userId),
    );
    await runRaceCase(baseCurrencyId, () =>
      service2.deleteLine(bill.id, lineId, userId),
    );
  });
});
