import {
  AccountType,
  ApprovalActionType,
  ApprovalEntityType,
  ApprovalRequestStatus,
  ApprovalStepStatus,
  ApAllocationStatus,
  ApBillStatus,
  ApPaymentMethod,
  ApPaymentStatus,
  JournalEntryStatus,
  JournalSourceType,
  Prisma,
  PrismaClient,
} from '@prisma/client';
import { randomUUID } from 'node:crypto';

const testDbUrl = process.env.TEST_DATABASE_URL;

describe.skipIf(!testDbUrl)('AP Schema, Constraints & FX Reversal (Phase 3B.2-E)', () => {
  let prisma: PrismaClient;
  const runSuffix = randomUUID().slice(0, 6).toUpperCase();

  let userId: string;
  let vendor1Id: string;
  let vendor2Id: string;
  let baseCurrencyId: string;
  let fxCurrencyId: string;
  let apControlAccountId: string;
  let bankGlAccountId: string;
  let expenseAccountId: string;
  let inputTaxAssetAccountId: string;
  let outputTaxLiabilityAccountId: string;
  let fxAccountAId: string;
  let fxAccountBId: string;
  let fyOpenId: string;
  let periodOpenId: string;
  let testPostingDate: Date;
  let accountingConfigId: string;
  let prevFxAccountId: string | null = null;
  let createdConfig = false;

  const createdBillIds: string[] = [];
  const createdPaymentIds: string[] = [];
  const createdBatchIds: string[] = [];
  const createdJournalIds: string[] = [];
  const createdApprovalIds: string[] = [];

  beforeAll(async () => {
    prisma = new PrismaClient({ datasources: { db: { url: testDbUrl } } });
    await prisma.$connect();

    const [dbRow] = await prisma.$queryRawUnsafe<Array<{ db: string }>>(
      'SELECT current_database() AS db',
    );
    if (dbRow?.db !== 'freight_forwarding_erp_test') {
      throw new Error(`Refusing to run PG tests against "${dbRow?.db}"`);
    }

    const user = await prisma.user.create({
      data: {
        email: `ap-schema-${runSuffix.toLowerCase()}@test.local`,
        passwordHash: 'test-hash',
        name: 'AP Tester',
      },
    });
    userId = user.id;

    let baseCurr = await prisma.currency.findFirst({ where: { isBase: true, isActive: true } });
    if (!baseCurr) {
      baseCurr = await prisma.currency.create({
        data: { code: `B${runSuffix.slice(0, 3)}`, name: 'Base Test', decimalPlaces: 2, isBase: true },
      });
    }
    baseCurrencyId = baseCurr.id;

    const fxCurr = await prisma.currency.create({
      data: { code: `F${runSuffix.slice(0, 4)}`, name: `FX ${runSuffix}`, decimalPlaces: 2, isBase: false },
    });
    fxCurrencyId = fxCurr.id;

    const makeCoa = (suffix: string, accountType: AccountType) =>
      prisma.chartOfAccount.create({
        data: {
          accountCode: `AP-${runSuffix}-${suffix}`,
          name: `AP Test ${suffix} ${runSuffix}`,
          accountType,
          isPosting: true,
          isActive: true,
        },
      });

    apControlAccountId = (await makeCoa('AP', AccountType.LIABILITY)).id;
    bankGlAccountId = (await makeCoa('BNK', AccountType.ASSET)).id;
    expenseAccountId = (await makeCoa('EXP', AccountType.EXPENSE)).id;
    inputTaxAssetAccountId = (await makeCoa('ITX', AccountType.ASSET)).id;
    outputTaxLiabilityAccountId = (await makeCoa('OTX', AccountType.LIABILITY)).id;
    fxAccountAId = (await makeCoa('FXA', AccountType.EXPENSE)).id;
    fxAccountBId = (await makeCoa('FXB', AccountType.EXPENSE)).id;

    const activeCfg = await prisma.accountingConfig.findFirst({ where: { isActive: true } });
    if (activeCfg) {
      accountingConfigId = activeCfg.id;
      prevFxAccountId = activeCfg.fxGainLossAccountId;
      await prisma.accountingConfig.update({
        where: { id: activeCfg.id },
        data: { fxGainLossAccountId: fxAccountAId },
      });
    } else {
      createdConfig = true;
      const cfg = await prisma.accountingConfig.create({
        data: {
          baseCurrencyId,
          apControlAccountId,
          fxGainLossAccountId: fxAccountAId,
          isActive: true,
        },
      });
      accountingConfigId = cfg.id;
    }

    const existingPeriod = await prisma.accountingPeriod.findFirst({
      where: { status: 'OPEN', fiscalYear: { status: 'OPEN' } },
      include: { fiscalYear: true },
    });
    if (existingPeriod) {
      fyOpenId = existingPeriod.fiscalYearId;
      periodOpenId = existingPeriod.id;
      testPostingDate = existingPeriod.startDate;
    } else {
      const fy = await prisma.fiscalYear.create({
        data: {
          code: `FY-AP-${runSuffix}`,
          name: `FY AP ${runSuffix}`,
          startDate: new Date('2026-01-01'),
          endDate: new Date('2026-12-31'),
          status: 'OPEN',
          periods: {
            create: {
              periodNumber: 1,
              code: `P01-AP-${runSuffix}`,
              name: 'Jan 2026',
              startDate: new Date('2026-01-01'),
              endDate: new Date('2026-01-31'),
              status: 'OPEN',
            },
          },
        },
        include: { periods: true },
      });
      fyOpenId = fy.id;
      periodOpenId = fy.periods[0].id;
      testPostingDate = new Date('2026-01-10');
    }

    vendor1Id = (
      await prisma.vendor.create({
        data: { code: `V1-${runSuffix}`, name: `Vendor 1 ${runSuffix}` },
      })
    ).id;
    vendor2Id = (
      await prisma.vendor.create({
        data: { code: `V2-${runSuffix}`, name: `Vendor 2 ${runSuffix}` },
      })
    ).id;
  });

  afterAll(async () => {
    try {
      if (accountingConfigId) {
        if (createdConfig) {
          await prisma.accountingConfig.delete({ where: { id: accountingConfigId } });
        } else {
          await prisma.accountingConfig.update({
            where: { id: accountingConfigId },
            data: { fxGainLossAccountId: prevFxAccountId },
          });
        }
      }
      if (createdApprovalIds.length > 0) {
        await prisma.$executeRawUnsafe(
          `ALTER TABLE approval_requests DISABLE TRIGGER trg_approval_requests_immutability`,
        );
        await prisma.$executeRawUnsafe(
          `ALTER TABLE approval_requests DISABLE TRIGGER trg_approval_requests_validate_commit`,
        );
        await prisma.$executeRawUnsafe(
          `ALTER TABLE approval_request_steps DISABLE TRIGGER trg_approval_request_steps_immutability`,
        );
        await prisma.$executeRawUnsafe(
          `ALTER TABLE approval_request_steps DISABLE TRIGGER trg_approval_request_steps_validate_commit`,
        );
        await prisma.$executeRawUnsafe(
          `ALTER TABLE approval_actions DISABLE TRIGGER trg_approval_actions_immutability`,
        );
        await prisma.approvalAction.deleteMany({ where: { approvalRequestId: { in: createdApprovalIds } } });
        await prisma.approvalRequestStep.deleteMany({ where: { approvalRequestId: { in: createdApprovalIds } } });
        await prisma.approvalRequest.deleteMany({ where: { id: { in: createdApprovalIds } } });
        await prisma.$executeRawUnsafe(
          `ALTER TABLE approval_actions ENABLE TRIGGER trg_approval_actions_immutability`,
        );
        await prisma.$executeRawUnsafe(
          `ALTER TABLE approval_request_steps ENABLE TRIGGER trg_approval_request_steps_validate_commit`,
        );
        await prisma.$executeRawUnsafe(
          `ALTER TABLE approval_request_steps ENABLE TRIGGER trg_approval_request_steps_immutability`,
        );
        await prisma.$executeRawUnsafe(
          `ALTER TABLE approval_requests ENABLE TRIGGER trg_approval_requests_validate_commit`,
        );
        await prisma.$executeRawUnsafe(
          `ALTER TABLE approval_requests ENABLE TRIGGER trg_approval_requests_immutability`,
        );
      }
      if (createdBatchIds.length > 0) {
        await prisma.$executeRawUnsafe(
          `ALTER TABLE ap_payment_batch_items DISABLE TRIGGER trg_ap_payment_batch_items_validate_commit`,
        );
        await prisma.apPaymentBatchItem.deleteMany({ where: { batchId: { in: createdBatchIds } } });
        await prisma.$executeRawUnsafe(
          `ALTER TABLE ap_payment_batch_items ENABLE TRIGGER trg_ap_payment_batch_items_validate_commit`,
        );
      }
      if (createdPaymentIds.length > 0) {
        await prisma.$executeRawUnsafe(`ALTER TABLE ap_payments DISABLE TRIGGER trg_ap_payments_immutability`);
        await prisma.$executeRawUnsafe(
          `ALTER TABLE ap_payment_allocations DISABLE TRIGGER trg_ap_payment_allocations_immutability`,
        );
        await prisma.$executeRawUnsafe(
          `ALTER TABLE ap_payment_allocations DISABLE TRIGGER trg_ap_payment_allocations_validate_commit`,
        );
        await prisma.apPaymentAllocation.deleteMany({ where: { paymentId: { in: createdPaymentIds } } });
        await prisma.apPayment.deleteMany({ where: { id: { in: createdPaymentIds } } });
        await prisma.$executeRawUnsafe(
          `ALTER TABLE ap_payment_allocations ENABLE TRIGGER trg_ap_payment_allocations_validate_commit`,
        );
        await prisma.$executeRawUnsafe(
          `ALTER TABLE ap_payment_allocations ENABLE TRIGGER trg_ap_payment_allocations_immutability`,
        );
        await prisma.$executeRawUnsafe(`ALTER TABLE ap_payments ENABLE TRIGGER trg_ap_payments_immutability`);
      }
      if (createdBatchIds.length > 0) {
        await prisma.apPaymentBatch.deleteMany({ where: { id: { in: createdBatchIds } } });
      }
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
        await prisma.$executeRawUnsafe(`ALTER TABLE journal_entries DISABLE TRIGGER trg_journal_entries_immutability`);
        await prisma.$executeRawUnsafe(
          `ALTER TABLE journal_entry_lines DISABLE TRIGGER trg_journal_entry_lines_immutability`,
        );
        await prisma.$executeRawUnsafe(
          `ALTER TABLE journal_entry_lines DISABLE TRIGGER trg_journal_entry_lines_validate_commit`,
        );
        await prisma.journalEntryLine.deleteMany({ where: { journalEntryId: { in: createdJournalIds } } });
        await prisma.journalEntry.deleteMany({ where: { id: { in: createdJournalIds } } });
        await prisma.$executeRawUnsafe(
          `ALTER TABLE journal_entry_lines ENABLE TRIGGER trg_journal_entry_lines_validate_commit`,
        );
        await prisma.$executeRawUnsafe(
          `ALTER TABLE journal_entry_lines ENABLE TRIGGER trg_journal_entry_lines_immutability`,
        );
        await prisma.$executeRawUnsafe(`ALTER TABLE journal_entries ENABLE TRIGGER trg_journal_entries_immutability`);
      }
      const vendorIds = [vendor1Id, vendor2Id].filter(Boolean);
      if (vendorIds.length > 0) {
        await prisma.vendor.deleteMany({ where: { id: { in: vendorIds } } });
      }
      const coaIds = [
        apControlAccountId,
        bankGlAccountId,
        expenseAccountId,
        inputTaxAssetAccountId,
        outputTaxLiabilityAccountId,
        fxAccountAId,
        fxAccountBId,
      ].filter(Boolean);
      if (coaIds.length > 0) {
        await prisma.chartOfAccount.deleteMany({ where: { id: { in: coaIds } } });
      }
      if (fxCurrencyId) {
        await prisma.currency.deleteMany({ where: { id: fxCurrencyId } });
      }
      if (userId) {
        await prisma.user.deleteMany({ where: { id: userId } });
      }
    } finally {
      await prisma.$disconnect();
    }
  });

  async function createPostedBill(params: {
    invoiceNo: string;
    vendorId?: string;
    currencyId?: string;
    amount: string;
    rate: string;
    baseAmount: string;
  }) {
    const vId = params.vendorId ?? vendor1Id;
    const cId = params.currencyId ?? fxCurrencyId;
    const je = await prisma.$transaction(async (tx) => {
      const draftJe = await tx.journalEntry.create({
        data: {
          entryNumber: `JE-APB-${runSuffix}-${randomUUID().slice(0, 6)}`,
          entryDate: testPostingDate,
          postingDate: testPostingDate,
          fiscalYearId: fyOpenId,
          accountingPeriodId: periodOpenId,
          sourceType: JournalSourceType.AP_BILL,
          currencyId: cId,
          baseCurrencyId,
          exchangeRate: new Prisma.Decimal(params.rate),
          description: `Bill ${params.invoiceNo}`,
          status: JournalEntryStatus.DRAFT,
          totalDebitBase: new Prisma.Decimal(params.baseAmount),
          totalCreditBase: new Prisma.Decimal(params.baseAmount),
          createdById: userId,
          lines: {
            create: [
              {
                lineNumber: 1,
                accountId: expenseAccountId,
                debitAmount: new Prisma.Decimal(params.amount),
                debitBase: new Prisma.Decimal(params.baseAmount),
              },
              {
                lineNumber: 2,
                accountId: apControlAccountId,
                creditAmount: new Prisma.Decimal(params.amount),
                creditBase: new Prisma.Decimal(params.baseAmount),
                vendorId: vId,
              },
            ],
          },
        },
      });
      return tx.journalEntry.update({
        where: { id: draftJe.id },
        data: {
          status: JournalEntryStatus.POSTED,
          postedById: userId,
          postedAt: new Date(),
        },
      });
    });
    createdJournalIds.push(je.id);

    const bill = await prisma.$transaction(async (tx) => {
      const draftBill = await tx.apBill.create({
        data: {
          billNumber: `BILL-${runSuffix}-${randomUUID().slice(0, 6)}`,
          vendorId: vId,
          vendorInvoiceNumber: params.invoiceNo,
          normalizedInvoiceKey: params.invoiceNo.trim().toUpperCase(),
          invoiceDate: new Date('2026-01-10'),
          postingDate: new Date('2026-01-10'),
          currencyId: cId,
          baseCurrencyId,
          exchangeRate: new Prisma.Decimal(params.rate),
          subtotalAmount: new Prisma.Decimal(params.amount),
          taxAmount: new Prisma.Decimal('0'),
          totalAmount: new Prisma.Decimal(params.amount),
          subtotalBase: new Prisma.Decimal(params.baseAmount),
          taxBase: new Prisma.Decimal('0'),
          roundingBase: new Prisma.Decimal('0'),
          totalBase: new Prisma.Decimal(params.baseAmount),
          status: ApBillStatus.DRAFT,
          createdById: userId,
          lines: {
            create: [
              {
                lineNumber: 1,
                expenseAccountId,
                description: 'Freight cost',
                quantity: new Prisma.Decimal('1'),
                unitPrice: new Prisma.Decimal(params.amount),
                lineAmount: new Prisma.Decimal(params.amount),
                lineBase: new Prisma.Decimal(params.baseAmount),
              },
            ],
          },
        },
      });
      await tx.apBill.update({
        where: { id: draftBill.id },
        data: { status: ApBillStatus.PENDING_APPROVAL },
      });
      await tx.apBill.update({
        where: { id: draftBill.id },
        data: { status: ApBillStatus.APPROVED },
      });
      return tx.apBill.update({
        where: { id: draftBill.id },
        data: {
          status: ApBillStatus.POSTED,
          journalEntryId: je.id,
          postedById: userId,
          postedAt: new Date(),
        },
      });
    });
    createdBillIds.push(bill.id);
    return bill;
  }

  it('rejects LIABILITY output tax account on PENDING_APPROVAL ApBill', async () => {
    await expect(
      prisma.$transaction(async (tx) => {
        const draft = await tx.apBill.create({
          data: {
            vendorId: vendor1Id,
            vendorInvoiceNumber: `INV-TAX-${runSuffix}`,
            normalizedInvoiceKey: `INV-TAX-${runSuffix}`,
            invoiceDate: new Date('2026-01-10'),
            currencyId: fxCurrencyId,
            baseCurrencyId,
            exchangeRate: new Prisma.Decimal('3.6700'),
            subtotalAmount: new Prisma.Decimal('100.00'),
            taxAmount: new Prisma.Decimal('5.00'),
            totalAmount: new Prisma.Decimal('105.00'),
            subtotalBase: new Prisma.Decimal('367.00'),
            taxBase: new Prisma.Decimal('18.35'),
            roundingBase: new Prisma.Decimal('0'),
            totalBase: new Prisma.Decimal('385.35'),
            status: ApBillStatus.DRAFT,
            createdById: userId,
            lines: {
              create: [
                {
                  lineNumber: 1,
                  expenseAccountId,
                  description: 'Line with output tax account',
                  quantity: new Prisma.Decimal('1'),
                  unitPrice: new Prisma.Decimal('100.00'),
                  lineAmount: new Prisma.Decimal('100.00'),
                  lineBase: new Prisma.Decimal('367.00'),
                  taxAccountId: outputTaxLiabilityAccountId,
                  taxAmount: new Prisma.Decimal('5.00'),
                  taxBase: new Prisma.Decimal('18.35'),
                },
              ],
            },
          },
        });
        await tx.apBill.update({
          where: { id: draft.id },
          data: { status: ApBillStatus.PENDING_APPROVAL },
        });
      }),
    ).rejects.toThrow(/invalid expense or input-tax ledger account/i);
  });

  it('enforces interim invoice-number uniqueness (blocks duplicate active, allows reuse after VOIDED)', async () => {
    const invKey = `INV-DUP-${runSuffix}`;
    const b1 = await prisma.apBill.create({
      data: {
        vendorId: vendor1Id,
        vendorInvoiceNumber: invKey,
        normalizedInvoiceKey: invKey,
        invoiceDate: new Date('2026-01-10'),
        currencyId: fxCurrencyId,
        baseCurrencyId,
        exchangeRate: new Prisma.Decimal('3.6700'),
        subtotalAmount: new Prisma.Decimal('50.00'),
        totalAmount: new Prisma.Decimal('50.00'),
        subtotalBase: new Prisma.Decimal('183.50'),
        totalBase: new Prisma.Decimal('183.50'),
        status: ApBillStatus.DRAFT,
        createdById: userId,
      },
    });
    createdBillIds.push(b1.id);

    await expect(
      prisma.apBill.create({
        data: {
          vendorId: vendor1Id,
          vendorInvoiceNumber: invKey,
          normalizedInvoiceKey: invKey,
          invoiceDate: new Date('2026-01-10'),
          currencyId: fxCurrencyId,
          baseCurrencyId,
          exchangeRate: new Prisma.Decimal('3.6700'),
          subtotalAmount: new Prisma.Decimal('50.00'),
          totalAmount: new Prisma.Decimal('50.00'),
          subtotalBase: new Prisma.Decimal('183.50'),
          totalBase: new Prisma.Decimal('183.50'),
          status: ApBillStatus.DRAFT,
          createdById: userId,
        },
      }),
    ).rejects.toThrow(/Unique constraint|uq_ap_bills_vendor_invoice_active/i);

    await prisma.apBill.update({
      where: { id: b1.id },
      data: { status: ApBillStatus.VOIDED },
    });

    const b2 = await prisma.apBill.create({
      data: {
        vendorId: vendor1Id,
        vendorInvoiceNumber: invKey,
        normalizedInvoiceKey: invKey,
        invoiceDate: new Date('2026-01-10'),
        currencyId: fxCurrencyId,
        baseCurrencyId,
        exchangeRate: new Prisma.Decimal('3.6700'),
        subtotalAmount: new Prisma.Decimal('50.00'),
        totalAmount: new Prisma.Decimal('50.00'),
        subtotalBase: new Prisma.Decimal('183.50'),
        totalBase: new Prisma.Decimal('183.50'),
        status: ApBillStatus.DRAFT,
        createdById: userId,
      },
    });
    createdBillIds.push(b2.id);
    expect(b2.id).not.toBe(b1.id);
  });

  it('rejects is_fx_settlement_line on MANUAL journals and supports AP_PAYMENT FX + historical REVERSAL after config change', async () => {
    const bill = await createPostedBill({
      invoiceNo: `INV-FX-${runSuffix}`,
      amount: '100.00',
      rate: '3.6800',
      baseAmount: '368.00',
    });

    // 1. MANUAL journal cannot use is_fx_settlement_line = true
    await expect(
      prisma.$transaction(async (tx) => {
        const draftMan = await tx.journalEntry.create({
          data: {
            entryNumber: `JE-MAN-${runSuffix}`,
            entryDate: testPostingDate,
            postingDate: testPostingDate,
            fiscalYearId: fyOpenId,
            accountingPeriodId: periodOpenId,
            sourceType: JournalSourceType.MANUAL,
            currencyId: fxCurrencyId,
            baseCurrencyId,
            exchangeRate: new Prisma.Decimal('3.6700'),
            description: 'Invalid manual FX line',
            status: JournalEntryStatus.DRAFT,
            totalDebitBase: new Prisma.Decimal('368.00'),
            totalCreditBase: new Prisma.Decimal('368.00'),
            createdById: userId,
            lines: {
              create: [
                {
                  lineNumber: 1,
                  accountId: apControlAccountId,
                  debitAmount: new Prisma.Decimal('100.00'),
                  debitBase: new Prisma.Decimal('368.00'),
                },
                {
                  lineNumber: 2,
                  accountId: bankGlAccountId,
                  creditAmount: new Prisma.Decimal('100.00'),
                  creditBase: new Prisma.Decimal('367.00'),
                },
                {
                  lineNumber: 3,
                  accountId: fxAccountAId,
                  creditBase: new Prisma.Decimal('1.00'),
                  isFxSettlementLine: true,
                },
              ],
            },
          },
        });
        await tx.journalEntry.update({
          where: { id: draftMan.id },
          data: { status: JournalEntryStatus.POSTED, postedById: userId, postedAt: new Date() },
        });
      }),
    ).rejects.toThrow(/only permitted for AP_PAYMENT, AR_RECEIPT, or REVERSAL/i);

    // 2. Post AP_PAYMENT journal using Account A
    const payJe = await prisma.$transaction(async (tx) => {
      const draftPayJe = await tx.journalEntry.create({
        data: {
          entryNumber: `JE-APP-${runSuffix}`,
          entryDate: testPostingDate,
          postingDate: testPostingDate,
          fiscalYearId: fyOpenId,
          accountingPeriodId: periodOpenId,
          sourceType: JournalSourceType.AP_PAYMENT,
          currencyId: fxCurrencyId,
          baseCurrencyId,
          exchangeRate: new Prisma.Decimal('3.6700'),
          description: 'Payment FX gain',
          status: JournalEntryStatus.DRAFT,
          totalDebitBase: new Prisma.Decimal('368.00'),
          totalCreditBase: new Prisma.Decimal('368.00'),
          createdById: userId,
          lines: {
            create: [
              {
                lineNumber: 1,
                accountId: apControlAccountId,
                debitAmount: new Prisma.Decimal('100.00'),
                debitBase: new Prisma.Decimal('368.00'),
                vendorId: vendor1Id,
              },
              {
                lineNumber: 2,
                accountId: bankGlAccountId,
                creditAmount: new Prisma.Decimal('100.00'),
                creditBase: new Prisma.Decimal('367.00'),
              },
              {
                lineNumber: 3,
                accountId: fxAccountAId,
                creditBase: new Prisma.Decimal('1.00'),
                isFxSettlementLine: true,
              },
            ],
          },
        },
        include: { lines: { orderBy: { lineNumber: 'asc' } } },
      });
      await tx.journalEntry.update({
        where: { id: draftPayJe.id },
        data: { status: JournalEntryStatus.POSTED, postedById: userId, postedAt: new Date() },
      });
      return draftPayJe;
    });
    createdJournalIds.push(payJe.id);

    const payment = await prisma.$transaction(async (tx) => {
      const draftPay = await tx.apPayment.create({
        data: {
          paymentNumber: `PAY-${runSuffix}`,
          vendorId: vendor1Id,
          currencyId: fxCurrencyId,
          baseCurrencyId,
          exchangeRate: new Prisma.Decimal('3.6700'),
          paymentDate: new Date('2026-01-15'),
          amount: new Prisma.Decimal('100.00'),
          amountBase: new Prisma.Decimal('367.00'),
          paymentMethod: ApPaymentMethod.BANK_TRANSFER,
          bankGlAccountId,
          status: ApPaymentStatus.DRAFT,
          createdById: userId,
          allocations: {
            create: [
              {
                billId: bill.id,
                allocatedAmount: new Prisma.Decimal('100.00'),
                allocatedBillBase: new Prisma.Decimal('368.00'),
                allocatedPaymentBase: new Prisma.Decimal('367.00'),
                rateFxBase: new Prisma.Decimal('1.00'),
                allocationResidualBase: new Prisma.Decimal('0.00'),
                fxGainLossBase: new Prisma.Decimal('1.00'),
                status: ApAllocationStatus.ACTIVE,
              },
            ],
          },
        },
        include: { allocations: true },
      });
      await tx.apPayment.update({ where: { id: draftPay.id }, data: { status: ApPaymentStatus.PENDING_APPROVAL } });
      await tx.apPayment.update({ where: { id: draftPay.id }, data: { status: ApPaymentStatus.APPROVED } });
      await tx.apPayment.update({
        where: { id: draftPay.id },
        data: {
          status: ApPaymentStatus.POSTED,
          journalEntryId: payJe.id,
          postedById: userId,
          postedAt: new Date(),
        },
      });
      return draftPay;
    });
    createdPaymentIds.push(payment.id);

    // 3. Change active AccountingConfig FX account from A to B
    await prisma.accountingConfig.update({
      where: { id: accountingConfigId },
      data: { fxGainLossAccountId: fxAccountBId },
    });

    // 4. Reverse the AP_PAYMENT journal mirroring historical Account A — must SUCCEED
    const revJe = await prisma.$transaction(async (tx) => {
      const draftRev = await tx.journalEntry.create({
        data: {
          entryNumber: `JE-REV-${runSuffix}`,
          entryDate: testPostingDate,
          postingDate: testPostingDate,
          fiscalYearId: fyOpenId,
          accountingPeriodId: periodOpenId,
          sourceType: JournalSourceType.REVERSAL,
          reversedEntryId: payJe.id,
          reversalReason: 'Historical FX reversal test',
          currencyId: fxCurrencyId,
          baseCurrencyId,
          exchangeRate: new Prisma.Decimal('3.6700'),
          description: 'Reversal of payment',
          status: JournalEntryStatus.DRAFT,
          totalDebitBase: new Prisma.Decimal('368.00'),
          totalCreditBase: new Prisma.Decimal('368.00'),
          createdById: userId,
          lines: {
            create: [
              {
                lineNumber: 1,
                accountId: apControlAccountId,
                creditAmount: new Prisma.Decimal('100.00'),
                creditBase: new Prisma.Decimal('368.00'),
                vendorId: vendor1Id,
                reversedLineId: payJe.lines[0].id,
              },
              {
                lineNumber: 2,
                accountId: bankGlAccountId,
                debitAmount: new Prisma.Decimal('100.00'),
                debitBase: new Prisma.Decimal('367.00'),
                reversedLineId: payJe.lines[1].id,
              },
              {
                lineNumber: 3,
                accountId: fxAccountAId,
                debitBase: new Prisma.Decimal('1.00'),
                isFxSettlementLine: true,
                reversedLineId: payJe.lines[2].id,
              },
            ],
          },
        },
      });
      const createdRev = await tx.journalEntry.update({
        where: { id: draftRev.id },
        data: { status: JournalEntryStatus.POSTED, postedById: userId, postedAt: new Date() },
      });
      await tx.journalEntry.update({
        where: { id: payJe.id },
        data: { status: JournalEntryStatus.REVERSED },
      });
      await tx.apPaymentAllocation.update({
        where: { id: payment.allocations[0].id },
        data: { status: ApAllocationStatus.REVERSED },
      });
      await tx.apPayment.update({
        where: { id: payment.id },
        data: {
          status: ApPaymentStatus.REVERSED,
          reversalJournalEntryId: createdRev.id,
          reversedById: userId,
          reversedAt: new Date(),
          reversalReason: 'Historical FX reversal test',
        },
      });
      return createdRev;
    });
    createdJournalIds.push(revJe.id);
    expect(revJe.status).toBe(JournalEntryStatus.POSTED);
  });

  it('enforces batch-item composite FKs, reassignment immutability, and strict batch allocation matching', async () => {
    const bill = await createPostedBill({
      invoiceNo: `INV-BAT-${runSuffix}`,
      amount: '50.00',
      rate: '3.6700',
      baseAmount: '183.50',
    });

    const batch = await prisma.apPaymentBatch.create({
      data: {
        batchNumber: `BAT-${runSuffix}`,
        paymentDate: new Date('2026-01-20'),
        paymentMethod: ApPaymentMethod.WIRE,
        createdById: userId,
      },
    });
    createdBatchIds.push(batch.id);

    // Composite FK rejects bill belonging to vendor1 when batch item specifies vendor2
    await expect(
      prisma.apPaymentBatchItem.create({
        data: {
          batchId: batch.id,
          billId: bill.id,
          vendorId: vendor2Id,
          currencyId: fxCurrencyId,
          bankGlAccountId,
          paymentMethod: ApPaymentMethod.WIRE,
          scheduledAmount: new Prisma.Decimal('50.00'),
        },
      }),
    ).rejects.toThrow(/Foreign key constraint/i);

    const pay = await prisma.apPayment.create({
      data: {
        vendorId: vendor1Id,
        currencyId: fxCurrencyId,
        baseCurrencyId,
        exchangeRate: new Prisma.Decimal('3.6700'),
        paymentDate: new Date('2026-01-20'),
        amount: new Prisma.Decimal('50.00'),
        amountBase: new Prisma.Decimal('183.50'),
        paymentMethod: ApPaymentMethod.WIRE,
        bankGlAccountId,
        batchId: batch.id,
        status: ApPaymentStatus.DRAFT,
        createdById: userId,
      },
    });
    createdPaymentIds.push(pay.id);

    const item = await prisma.apPaymentBatchItem.create({
      data: {
        batchId: batch.id,
        billId: bill.id,
        vendorId: vendor1Id,
        currencyId: fxCurrencyId,
        bankGlAccountId,
        paymentMethod: ApPaymentMethod.WIRE,
        scheduledAmount: new Prisma.Decimal('50.00'),
        generatedPaymentId: pay.id,
      },
    });

    // Cannot reassign generatedPaymentId once set
    const pay2 = await prisma.apPayment.create({
      data: {
        vendorId: vendor1Id,
        currencyId: fxCurrencyId,
        baseCurrencyId,
        exchangeRate: new Prisma.Decimal('3.6700'),
        paymentDate: new Date('2026-01-20'),
        amount: new Prisma.Decimal('50.00'),
        amountBase: new Prisma.Decimal('183.50'),
        paymentMethod: ApPaymentMethod.WIRE,
        bankGlAccountId,
        batchId: batch.id,
        status: ApPaymentStatus.DRAFT,
        createdById: userId,
      },
    });
    createdPaymentIds.push(pay2.id);

    await expect(
      prisma.apPaymentBatchItem.update({
        where: { id: item.id },
        data: { generatedPaymentId: pay2.id },
      }),
    ).rejects.toThrow(/Cannot reassign ApPaymentBatchItem/i);

    // Submitting pay2 with an allocation to bill (which belongs to pay, not pay2) fails deferred trigger
    await expect(
      prisma.$transaction(async (tx) => {
        await tx.apPaymentAllocation.create({
          data: {
            paymentId: pay2.id,
            billId: bill.id,
            allocatedAmount: new Prisma.Decimal('50.00'),
          },
        });
        await tx.apPayment.update({
          where: { id: pay2.id },
          data: { status: ApPaymentStatus.PENDING_APPROVAL },
        });
      }),
    ).rejects.toThrow(/allocations missing matching batch item assignment/i);
  });

  it('supports typed ApprovalRequest for AP_BILL and CANCELLED transition with SKIPPED steps', async () => {
    const bill = await createPostedBill({
      invoiceNo: `INV-APR-${runSuffix}`,
      amount: '40.00',
      rate: '3.6700',
      baseAmount: '146.80',
    });

    const role = await prisma.role.findFirstOrThrow();
    const req1 = await prisma.approvalRequest.create({
      data: {
        entityType: ApprovalEntityType.AP_BILL,
        apBillId: bill.id,
        requestedById: userId,
        amount: new Prisma.Decimal('40.00'),
        currencyId: fxCurrencyId,
        totalSteps: 1,
        status: ApprovalRequestStatus.PENDING,
        steps: {
          create: { stepOrder: 1, requiredRoleId: role.id, isRequired: true, status: ApprovalStepStatus.PENDING },
        },
        actions: {
          create: { stepOrder: 1, actorId: userId, action: ApprovalActionType.SUBMITTED },
        },
      },
      include: { steps: true },
    });
    createdApprovalIds.push(req1.id);

    await prisma.$transaction(async (tx) => {
      await tx.approvalRequest.update({
        where: { id: req1.id },
        data: { status: ApprovalRequestStatus.CANCELLED },
      });
      await tx.approvalRequestStep.update({
        where: { id: req1.steps[0].id },
        data: { status: ApprovalStepStatus.SKIPPED, actedById: userId, actedAt: new Date() },
      });
      await tx.approvalAction.create({
        data: { approvalRequestId: req1.id, stepOrder: 1, actorId: userId, action: ApprovalActionType.CANCELLED },
      });
    });

    const req2 = await prisma.approvalRequest.create({
      data: {
        entityType: ApprovalEntityType.AP_BILL,
        apBillId: bill.id,
        requestedById: userId,
        amount: new Prisma.Decimal('40.00'),
        currencyId: fxCurrencyId,
        totalSteps: 1,
        status: ApprovalRequestStatus.PENDING,
        steps: {
          create: { stepOrder: 1, requiredRoleId: role.id, isRequired: true, status: ApprovalStepStatus.PENDING },
        },
      },
    });
    createdApprovalIds.push(req2.id);
    expect(req2.status).toBe(ApprovalRequestStatus.PENDING);
  });
});
