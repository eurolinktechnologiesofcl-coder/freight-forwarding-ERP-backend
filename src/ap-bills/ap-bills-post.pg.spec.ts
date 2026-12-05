import {
  ConflictException,
  UnprocessableEntityException,
} from '@nestjs/common';
import {
  AccountType,
  AccountingPeriodStatus,
  ApBillStatus,
  ApprovalEntityType,
  ChargeCategory,
  JobApBillingStatus,
  JobArBillingStatus,
  JobClosureStatus,
  JournalEntryStatus,
  JournalSourceType,
  Prisma,
  PrismaClient,
  TransportMode,
} from '@prisma/client';
import { randomUUID } from 'node:crypto';
import { ApprovalPolicyService } from '../approvals/approval-policy.service.js';
import { ApprovalTargetHandlerRegistry } from '../approvals/approval-target-handler.registry.js';
import { ApprovalWorkflowPolicyService } from '../approvals/approval-workflow-policy.service.js';
import { ApprovalsService } from '../approvals/approvals.service.js';
import { ApBillApprovalTargetHandler } from '../approvals/handlers/ap-bill-approval.target-handler.js';
import { PrismaService } from '../database/prisma.service.js';
import { JournalsService } from '../journals/journals.service.js';
import { LedgerDateBasis } from '../ledger/dto/ledger-query-common.js';
import { LedgerService } from '../ledger/ledger.service.js';
import { ApBillsService } from './ap-bills.service.js';

const testDbUrl = process.env.TEST_DATABASE_URL;

describe.skipIf(!testDbUrl)('ApBills Posting PostgreSQL Integration (Phase 3B.3-C2)', () => {
  let prisma: PrismaClient;
  let prisma2: PrismaClient;
  let apBillsService: ApBillsService;
  let apBillsService2: ApBillsService;
  let approvalsService: ApprovalsService;
  let ledgerService: LedgerService;

  const runSuffix = randomUUID().slice(0, 6).toUpperCase();

  let creatorId: string;
  let approverId: string;
  let posterId: string;
  let roleId: string;
  let vendorId: string;
  let baseCurrencyId: string;
  let fxCurrencyId: string;
  let apControlAccountId: string;
  let fxGainLossAccountId: string;
  let expense1AccountId: string;
  let expense2AccountId: string;
  let inputTaxAccountId: string;
  let taxTypeId: string;
  let chargeCodeId: string;
  let customerId: string;
  let enquiryId: string;
  let quotationId: string;
  let qv1Id: string;
  let qv2Id: string;
  let booking1Id: string;
  let booking2Id: string;
  let job1Id: string;
  let job2Id: string;
  let fyOpenId: string;
  let periodOpenId: string;
  let periodClosedId: string;
  let testPostingDate: Date;
  let closedPostingDate: Date;
  let accountingConfigId: string;
  let prevCfg: {
    baseCurrencyId: string;
    apControlAccountId: string | null;
    fxGainLossAccountId: string | null;
  } | null = null;
  let createdConfig = false;

  const createdBillIds: string[] = [];
  const createdPolicyIds: string[] = [];
  const createdJournalIds: string[] = [];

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

    const wfPolicy = new ApprovalWorkflowPolicyService();

    const reg1 = new ApprovalTargetHandlerRegistry();
    reg1.register(new ApBillApprovalTargetHandler());
    approvalsService = new ApprovalsService(
      prisma as unknown as PrismaService,
      reg1,
      new ApprovalPolicyService(),
    );
    const journals1 = new JournalsService(
      prisma as unknown as PrismaService,
      wfPolicy,
      approvalsService,
    );
    apBillsService = new ApBillsService(
      prisma as unknown as PrismaService,
      approvalsService,
      journals1,
      wfPolicy,
    );

    const reg2 = new ApprovalTargetHandlerRegistry();
    reg2.register(new ApBillApprovalTargetHandler());
    const approvals2 = new ApprovalsService(
      prisma2 as unknown as PrismaService,
      reg2,
      new ApprovalPolicyService(),
    );
    const journals2 = new JournalsService(
      prisma2 as unknown as PrismaService,
      wfPolicy,
      approvals2,
    );
    apBillsService2 = new ApBillsService(
      prisma2 as unknown as PrismaService,
      approvals2,
      journals2,
      wfPolicy,
    );

    ledgerService = new LedgerService(prisma as unknown as PrismaService);

    roleId = (await prisma.role.create({ data: { name: `APC2_${runSuffix}` } })).id;
    creatorId = (
      await prisma.user.create({
        data: {
          email: `apc2-cr-${runSuffix.toLowerCase()}@test.local`,
          passwordHash: 'h',
          name: 'AP C2 Creator',
        },
      })
    ).id;
    approverId = (
      await prisma.user.create({
        data: {
          email: `apc2-ap-${runSuffix.toLowerCase()}@test.local`,
          passwordHash: 'h',
          name: 'AP C2 Approver',
          userRoles: { create: [{ roleId }] },
        },
      })
    ).id;
    posterId = (
      await prisma.user.create({
        data: {
          email: `apc2-po-${runSuffix.toLowerCase()}@test.local`,
          passwordHash: 'h',
          name: 'AP C2 Poster',
        },
      })
    ).id;

    let baseCurr = await prisma.currency.findFirst({ where: { isBase: true, isActive: true } });
    if (!baseCurr) {
      baseCurr = await prisma.currency.create({
        data: { code: `B${runSuffix.slice(0, 3)}`, name: 'Base C2', decimalPlaces: 2, isBase: true },
      });
    }
    baseCurrencyId = baseCurr.id;

    fxCurrencyId = (
      await prisma.currency.create({
        data: { code: `U${runSuffix.slice(0, 4)}`, name: `FX C2 ${runSuffix}`, decimalPlaces: 2 },
      })
    ).id;

    const makeCoa = (suffix: string, accountType: AccountType) =>
      prisma.chartOfAccount.create({
        data: {
          accountCode: `APC2-${runSuffix}-${suffix}`,
          name: `AP C2 ${suffix}`,
          accountType,
          isPosting: true,
          isActive: true,
        },
      });

    apControlAccountId = (await makeCoa('AP', AccountType.LIABILITY)).id;
    fxGainLossAccountId = (await makeCoa('FX', AccountType.EXPENSE)).id;
    expense1AccountId = (await makeCoa('EX1', AccountType.EXPENSE)).id;
    expense2AccountId = (await makeCoa('EX2', AccountType.ASSET)).id;
    inputTaxAccountId = (await makeCoa('ITX', AccountType.ASSET)).id;

    taxTypeId = (
      await prisma.taxType.create({
        data: {
          code: `TXC2-${runSuffix}`,
          name: `Input VAT 5% ${runSuffix}`,
          percentage: new Prisma.Decimal('5.000'),
          ledgerAccountId: inputTaxAccountId,
        },
      })
    ).id;

    chargeCodeId = (
      await prisma.chargeCode.create({
        data: {
          code: `CHC2-${runSuffix}`,
          name: `Freight Charge ${runSuffix}`,
          category: ChargeCategory.FREIGHT,
          costAccountId: expense1AccountId,
        },
      })
    ).id;

    const activeCfg = await prisma.accountingConfig.findFirst({ where: { isActive: true } });
    if (activeCfg) {
      accountingConfigId = activeCfg.id;
      prevCfg = {
        baseCurrencyId: activeCfg.baseCurrencyId,
        apControlAccountId: activeCfg.apControlAccountId,
        fxGainLossAccountId: activeCfg.fxGainLossAccountId,
      };
      await prisma.accountingConfig.update({
        where: { id: activeCfg.id },
        data: {
          baseCurrencyId,
          apControlAccountId,
          fxGainLossAccountId,
        },
      });
    } else {
      createdConfig = true;
      accountingConfigId = (
        await prisma.accountingConfig.create({
          data: {
            baseCurrencyId,
            apControlAccountId,
            fxGainLossAccountId,
            isActive: true,
          },
        })
      ).id;
    }

    // Create dedicated FY with one OPEN and one CLOSED period beyond all existing fiscal years
    const [maxYrRow] = await prisma.$queryRawUnsafe<Array<{ max_yr: number | null }>>(
      `SELECT MAX(EXTRACT(YEAR FROM end_date))::int AS max_yr FROM fiscal_years`,
    );
    const fyYear = Math.max(4000, (maxYrRow?.max_yr ?? 4000) + 2);
    const fy = await prisma.fiscalYear.create({
      data: {
        code: `FY-C2-${runSuffix}`,
        name: `FY C2 ${runSuffix}`,
        startDate: new Date(Date.UTC(fyYear, 0, 1)),
        endDate: new Date(Date.UTC(fyYear, 11, 31)),
        status: 'OPEN',
        periods: {
          create: [
            {
              periodCode: `P01-C2-${runSuffix}`,
              name: 'P01 Open',
              startDate: new Date(Date.UTC(fyYear, 0, 1)),
              endDate: new Date(Date.UTC(fyYear, 0, 31)),
              status: AccountingPeriodStatus.OPEN,
            },
            {
              periodCode: `P02-C2-${runSuffix}`,
              name: 'P02 Closed',
              startDate: new Date(Date.UTC(fyYear, 1, 1)),
              endDate: new Date(Date.UTC(fyYear, 1, 28)),
              status: AccountingPeriodStatus.CLOSED,
            },
          ],
        },
      },
      include: { periods: { orderBy: { startDate: 'asc' } } },
    });
    fyOpenId = fy.id;
    periodOpenId = fy.periods[0].id;
    periodClosedId = fy.periods[1].id;
    testPostingDate = new Date(Date.UTC(fyYear, 0, 15));
    closedPostingDate = new Date(Date.UTC(fyYear, 1, 15));

    vendorId = (
      await prisma.vendor.create({
        data: { code: `VC2-${runSuffix}`, name: `Vendor C2 ${runSuffix}`, isActive: true },
      })
    ).id;

    customerId = (
      await prisma.customer.create({
        data: { code: `CC2-${runSuffix}`, name: `Cust C2 ${runSuffix}`, defaultCurrencyId: baseCurrencyId },
      })
    ).id;
    const mode = Object.values(TransportMode)[0];
    enquiryId = (
      await prisma.salesEnquiry.create({
        data: { enquiryNo: `EC2-${runSuffix}`, customerId, mode },
      })
    ).id;
    quotationId = (
      await prisma.quotation.create({
        data: { quotationNo: `QC2-${runSuffix}`, customerId, enquiryId },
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
          validUntil: new Date('2030-01-01'),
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
          validUntil: new Date('2030-01-01'),
        },
      })
    ).id;
    booking1Id = (
      await prisma.booking.create({
        data: { bookingNo: `BC21-${runSuffix}`, quotationVersionId: qv1Id, customerId, mode },
      })
    ).id;
    booking2Id = (
      await prisma.booking.create({
        data: { bookingNo: `BC22-${runSuffix}`, quotationVersionId: qv2Id, customerId, mode },
      })
    ).id;
    job1Id = (
      await prisma.job.create({
        data: {
          jobNo: `JC21-${runSuffix}`,
          bookingId: booking1Id,
          customerId,
          mode,
          currencyId: baseCurrencyId,
          exchangeRateSnapshot: 1,
          budgetRevenueTotal: 1000,
          budgetCostTotal: 500,
          apBillingStatus: JobApBillingStatus.PENDING,
          arBillingStatus: JobArBillingStatus.UNBILLED,
          closureStatus: JobClosureStatus.OPEN,
        },
      })
    ).id;
    job2Id = (
      await prisma.job.create({
        data: {
          jobNo: `JC22-${runSuffix}`,
          bookingId: booking2Id,
          customerId,
          mode,
          currencyId: baseCurrencyId,
          exchangeRateSnapshot: 1,
          budgetRevenueTotal: 1000,
          budgetCostTotal: 500,
          apBillingStatus: JobApBillingStatus.PENDING,
          arBillingStatus: JobArBillingStatus.UNBILLED,
          closureStatus: JobClosureStatus.OPEN,
        },
      })
    ).id;

    await prisma.approvalPolicy.updateMany({
      where: { entityType: ApprovalEntityType.AP_BILL, isActive: true },
      data: { isActive: false },
    });
    const policy = await prisma.approvalPolicy.create({
      data: {
        code: `POL-C2-${runSuffix}`,
        name: `AP Bill C2 Policy ${runSuffix}`,
        entityType: ApprovalEntityType.AP_BILL,
        currencyId: null,
        priority: 1,
        isActive: true,
        steps: {
          create: [{ stepOrder: 1, roleId, isRequired: true }],
        },
      },
    });
    createdPolicyIds.push(policy.id);
  });

  afterAll(async () => {
    try {
      if (accountingConfigId) {
        if (createdConfig) {
          await prisma.accountingConfig.delete({ where: { id: accountingConfigId } });
        } else if (prevCfg) {
          await prisma.accountingConfig.update({
            where: { id: accountingConfigId },
            data: prevCfg,
          });
        }
      }
      if (createdBillIds.length > 0) {
        const reqs = await prisma.approvalRequest.findMany({
          where: { apBillId: { in: createdBillIds } },
          select: { id: true },
        });
        const reqIds = reqs.map((r) => r.id);
        if (reqIds.length > 0) {
          await prisma.$executeRawUnsafe(`ALTER TABLE approval_requests DISABLE TRIGGER trg_approval_requests_immutability`);
          await prisma.$executeRawUnsafe(`ALTER TABLE approval_requests DISABLE TRIGGER trg_approval_requests_validate_commit`);
          await prisma.$executeRawUnsafe(`ALTER TABLE approval_request_steps DISABLE TRIGGER trg_approval_request_steps_immutability`);
          await prisma.$executeRawUnsafe(`ALTER TABLE approval_request_steps DISABLE TRIGGER trg_approval_request_steps_validate_commit`);
          await prisma.$executeRawUnsafe(`ALTER TABLE approval_actions DISABLE TRIGGER trg_approval_actions_immutability`);
          await prisma.approvalAction.deleteMany({ where: { approvalRequestId: { in: reqIds } } });
          await prisma.approvalRequestStep.deleteMany({ where: { approvalRequestId: { in: reqIds } } });
          await prisma.approvalRequest.deleteMany({ where: { id: { in: reqIds } } });
          await prisma.$executeRawUnsafe(`ALTER TABLE approval_actions ENABLE TRIGGER trg_approval_actions_immutability`);
          await prisma.$executeRawUnsafe(`ALTER TABLE approval_request_steps ENABLE TRIGGER trg_approval_request_steps_validate_commit`);
          await prisma.$executeRawUnsafe(`ALTER TABLE approval_request_steps ENABLE TRIGGER trg_approval_request_steps_immutability`);
          await prisma.$executeRawUnsafe(`ALTER TABLE approval_requests ENABLE TRIGGER trg_approval_requests_validate_commit`);
          await prisma.$executeRawUnsafe(`ALTER TABLE approval_requests ENABLE TRIGGER trg_approval_requests_immutability`);
        }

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
        await prisma.$executeRawUnsafe(`ALTER TABLE journal_entry_lines DISABLE TRIGGER trg_journal_entry_lines_immutability`);
        await prisma.$executeRawUnsafe(`ALTER TABLE journal_entry_lines DISABLE TRIGGER trg_journal_entry_lines_validate_commit`);
        await prisma.journalEntryLine.deleteMany({ where: { journalEntryId: { in: createdJournalIds } } });
        await prisma.journalEntry.deleteMany({ where: { id: { in: createdJournalIds } } });
        await prisma.$executeRawUnsafe(`ALTER TABLE journal_entry_lines ENABLE TRIGGER trg_journal_entry_lines_validate_commit`);
        await prisma.$executeRawUnsafe(`ALTER TABLE journal_entry_lines ENABLE TRIGGER trg_journal_entry_lines_immutability`);
        await prisma.$executeRawUnsafe(`ALTER TABLE journal_entries ENABLE TRIGGER trg_journal_entries_immutability`);
      }
      if (createdPolicyIds.length > 0) {
        await prisma.approvalPolicyStep.deleteMany({ where: { policyId: { in: createdPolicyIds } } });
        await prisma.approvalPolicy.deleteMany({ where: { id: { in: createdPolicyIds } } });
      }
      await prisma.auditLog.deleteMany({
        where: { userId: { in: [creatorId, approverId, posterId].filter(Boolean) } },
      });
      if (job1Id && job2Id) await prisma.job.deleteMany({ where: { id: { in: [job1Id, job2Id] } } });
      if (booking1Id && booking2Id) await prisma.booking.deleteMany({ where: { id: { in: [booking1Id, booking2Id] } } });
      if (qv1Id && qv2Id) await prisma.quotationVersion.deleteMany({ where: { id: { in: [qv1Id, qv2Id] } } });
      if (quotationId) await prisma.quotation.deleteMany({ where: { id: quotationId } });
      if (enquiryId) await prisma.salesEnquiry.deleteMany({ where: { id: enquiryId } });
      if (customerId) await prisma.customer.deleteMany({ where: { id: customerId } });
      if (vendorId) await prisma.vendor.deleteMany({ where: { id: vendorId } });
      if (chargeCodeId) await prisma.chargeCode.deleteMany({ where: { id: chargeCodeId } });
      if (taxTypeId) await prisma.taxType.deleteMany({ where: { id: taxTypeId } });
      if (fyOpenId) {
        await prisma.accountingPeriod.deleteMany({ where: { fiscalYearId: fyOpenId } });
        await prisma.fiscalYear.deleteMany({ where: { id: fyOpenId } });
      }
      const coaIds = [
        apControlAccountId,
        fxGainLossAccountId,
        expense1AccountId,
        expense2AccountId,
        inputTaxAccountId,
      ].filter(Boolean);
      if (coaIds.length > 0) await prisma.chartOfAccount.deleteMany({ where: { id: { in: coaIds } } });
      if (fxCurrencyId) await prisma.currency.deleteMany({ where: { id: fxCurrencyId } });
      const uIds = [creatorId, approverId, posterId].filter(Boolean);
      if (uIds.length > 0) await prisma.user.deleteMany({ where: { id: { in: uIds } } });
      if (roleId) await prisma.role.deleteMany({ where: { id: roleId } });
    } finally {
      await Promise.all([prisma.$disconnect(), prisma2.$disconnect()]);
    }
  });

  async function createAndApproveBill(
    suffix: string,
    lines: Array<{
      expenseAccountId: string;
      chargeCodeId?: string;
      jobId?: string;
      taxTypeId?: string;
      taxAccountId?: string;
      description: string;
      quantity: string;
      unitPrice: string;
    }>,
    exchangeRate = '3.6725',
  ) {
    const draft = await apBillsService.createDraft(
      {
        vendorId,
        vendorInvoiceNumber: `INV-C2-${runSuffix}-${suffix}`,
        invoiceDate: testPostingDate.toISOString().slice(0, 10),
        currencyId: fxCurrencyId,
        exchangeRate,
        lines,
      },
      creatorId,
    );
    createdBillIds.push(draft.id);
    const req = await apBillsService.submitDraft(draft.id, creatorId);
    await approvalsService.approveRequest(req.id, { comment: 'approved' }, approverId);
    return draft;
  }

  it('posts APPROVED multi-job, multi-account, taxed bill with positive roundingBase, ON_POST number, dimensions, AuditLogs, and Ledger reporting', async () => {
    // 3 lines: 33.33 (job1, chargeCode), 33.33 (job2, asset acct), 33.34 (job1, 5% VAT) @ 3.6725
    const approved = await createAndApproveBill('POSRND', [
      {
        expenseAccountId: expense1AccountId,
        chargeCodeId,
        jobId: job1Id,
        description: 'Ocean freight',
        quantity: '1',
        unitPrice: '33.33',
      },
      {
        expenseAccountId: expense2AccountId,
        jobId: job2Id,
        description: 'Disbursement',
        quantity: '1',
        unitPrice: '33.33',
      },
      {
        expenseAccountId: expense1AccountId,
        jobId: job1Id,
        taxTypeId,
        taxAccountId: inputTaxAccountId,
        description: 'Taxable handling',
        quantity: '1',
        unitPrice: '33.34',
      },
    ]);

    const posted = await apBillsService.postBill(
      approved.id,
      {
        fiscalYearId: fyOpenId,
        accountingPeriodId: periodOpenId,
        postingDate: testPostingDate.toISOString().slice(0, 10),
      },
      posterId,
    );
    expect(posted.status).toBe(ApBillStatus.POSTED);
    expect(posted.journalEntryId).not.toBeNull();
    expect(posted.postedById).toBe(posterId);
    createdJournalIds.push(posted.journalEntryId!);

    const je = await prisma.journalEntry.findUniqueOrThrow({
      where: { id: posted.journalEntryId! },
      include: { lines: { orderBy: { lineNumber: 'asc' } } },
    });
    expect(je.status).toBe(JournalEntryStatus.POSTED);
    expect(je.entryNumber).toMatch(/^JE-\d+$/);
    expect(je.sourceType).toBe(JournalSourceType.AP_BILL);
    expect(je.sourceEntityId).toBe(approved.id);
    expect(je.sourceEventType).toBe('POST');

    // Verify tx & base totals balance
    const sumTxDr = je.lines.reduce((s, l) => s.add(l.debitAmount), new Prisma.Decimal(0));
    const sumTxCr = je.lines.reduce((s, l) => s.add(l.creditAmount), new Prisma.Decimal(0));
    const sumBaseDr = je.lines.reduce((s, l) => s.add(l.debitBase), new Prisma.Decimal(0));
    const sumBaseCr = je.lines.reduce((s, l) => s.add(l.creditBase), new Prisma.Decimal(0));
    expect(sumTxDr.eq(sumTxCr)).toBe(true);
    expect(sumBaseDr.eq(sumBaseCr)).toBe(true);
    expect(sumTxCr.eq(new Prisma.Decimal(posted.totalAmount))).toBe(true);
    expect(sumBaseCr.eq(new Prisma.Decimal(posted.totalBase))).toBe(true);

    // Verify dimensions & rounding line
    const apLine = je.lines.find((l) => l.accountId === apControlAccountId);
    expect(apLine).toBeDefined();
    expect(apLine!.vendorId).toBe(vendorId);
    expect(new Prisma.Decimal(apLine!.creditBase).eq(new Prisma.Decimal(posted.totalBase))).toBe(true);

    const taxLine = je.lines.find((l) => l.accountId === inputTaxAccountId);
    expect(taxLine).toBeDefined();
    expect(taxLine!.taxTypeId).toBe(taxTypeId);
    expect(taxLine!.jobId).toBe(job1Id);

    expect(new Prisma.Decimal(posted.roundingBase).eq(new Prisma.Decimal('0.01'))).toBe(true);
    const roundLine = je.lines.find((l) => l.isRoundingAdjustment);
    expect(roundLine).toBeDefined();
    expect(roundLine!.accountId).toBe(fxGainLossAccountId);
    expect(roundLine!.isRoundingAdjustment).toBe(true);
    expect(roundLine!.isFxSettlementLine).toBe(false);
    expect(new Prisma.Decimal(roundLine!.debitAmount).eq(0)).toBe(true);
    expect(new Prisma.Decimal(roundLine!.creditAmount).eq(0)).toBe(true);
    expect(new Prisma.Decimal(roundLine!.debitBase).eq(new Prisma.Decimal('0.01'))).toBe(true);
    expect(new Prisma.Decimal(roundLine!.creditBase).eq(0)).toBe(true);

    // Both AP_BILL_POSTED and JOURNAL_SYSTEM_POSTED audit logs present
    const audits = await prisma.auditLog.findMany({
      where: { userId: posterId, action: { in: ['AP_BILL_POSTED', 'JOURNAL_SYSTEM_POSTED'] } },
    });
    expect(audits.some((a) => a.action === 'AP_BILL_POSTED')).toBe(true);
    expect(audits.some((a) => a.action === 'JOURNAL_SYSTEM_POSTED')).toBe(true);

    // Verify LedgerService reflects Vendor & Job Cost
    const vendorGl = await ledgerService.getGeneralLedger({
      dateBasis: LedgerDateBasis.POSTING_DATE,
      fiscalYearId: fyOpenId,
      vendorId,
      accountId: apControlAccountId,
    });
    expect(vendorGl.rows.some((r) => r.journalEntryId === je.id)).toBe(true);

    const job1Gl = await ledgerService.getGeneralLedger({
      dateBasis: LedgerDateBasis.POSTING_DATE,
      fiscalYearId: fyOpenId,
      accountId: expense1AccountId,
      jobId: job1Id,
    });
    expect(job1Gl.rows.some((r) => r.journalEntryId === je.id)).toBe(true);
  });

  it('posts negative roundingBase as base-only credit adjustment', async () => {
    // 2 lines: 10.01 + 10.01 = 20.02 @ 3.6725 -> lineBases: 36.76 + 36.76 = 73.52; totalBase = ROUND(20.02*3.6725)=73.52?
    // Try 10.005? Let's use 0.14 + 0.14 = 0.28 @ 1.05 -> 0.14*1.05=0.147->0.15 + 0.15 = 0.30 vs totalBase = 0.28*1.05=0.294->0.29 => roundingBase = -0.01!
    const approved = await createAndApproveBill(
      'NEGRND',
      [
        {
          expenseAccountId: expense1AccountId,
          description: 'Neg round 1',
          quantity: '1',
          unitPrice: '0.14',
        },
        {
          expenseAccountId: expense1AccountId,
          description: 'Neg round 2',
          quantity: '1',
          unitPrice: '0.14',
        },
      ],
      '1.0500',
    );
    expect(new Prisma.Decimal(approved.roundingBase).eq(new Prisma.Decimal('-0.01'))).toBe(true);

    const posted = await apBillsService.postBill(
      approved.id,
      {
        fiscalYearId: fyOpenId,
        accountingPeriodId: periodOpenId,
        postingDate: testPostingDate.toISOString().slice(0, 10),
      },
      posterId,
    );
    createdJournalIds.push(posted.journalEntryId!);

    const je = await prisma.journalEntry.findUniqueOrThrow({
      where: { id: posted.journalEntryId! },
      include: { lines: true },
    });
    const roundLine = je.lines.find((l) => l.isRoundingAdjustment);
    expect(roundLine).toBeDefined();
    expect(roundLine!.accountId).toBe(fxGainLossAccountId);
    expect(roundLine!.isFxSettlementLine).toBe(false);
    expect(new Prisma.Decimal(roundLine!.debitBase).eq(0)).toBe(true);
    expect(new Prisma.Decimal(roundLine!.creditBase).eq(new Prisma.Decimal('0.01'))).toBe(true);
  });

  it('prevents duplicate and 2-connection concurrent posting of the same APPROVED bill', async () => {
    const approved = await createAndApproveBill('CONC', [
      {
        expenseAccountId: expense1AccountId,
        description: 'Concurrent post',
        quantity: '1',
        unitPrice: '50.00',
      },
    ]);

    const dto = {
      fiscalYearId: fyOpenId,
      accountingPeriodId: periodOpenId,
      postingDate: testPostingDate.toISOString().slice(0, 10),
    };
    const results = await Promise.allSettled([
      apBillsService.postBill(approved.id, dto, posterId),
      apBillsService2.postBill(approved.id, dto, posterId),
    ]);

    const fulfilled = results.filter((r) => r.status === 'fulfilled');
    const rejected = results.filter((r) => r.status === 'rejected');
    expect(fulfilled).toHaveLength(1);
    expect(rejected).toHaveLength(1);

    if (fulfilled[0].status === 'fulfilled') {
      createdJournalIds.push(fulfilled[0].value.journalEntryId!);
    }
    if (rejected[0].status === 'rejected') {
      expect(rejected[0].reason).toBeInstanceOf(ConflictException);
    }

    // Sequential retry also rejected
    await expect(apBillsService.postBill(approved.id, dto, posterId)).rejects.toThrow(
      ConflictException,
    );

    const jeCount = await prisma.journalEntry.count({
      where: { sourceType: JournalSourceType.AP_BILL, sourceEntityId: approved.id },
    });
    expect(jeCount).toBe(1);
  });

  it('rejects non-APPROVED bills, closed period, inactive account, and rolls back atomically on failure', async () => {
    const draft = await apBillsService.createDraft(
      {
        vendorId,
        vendorInvoiceNumber: `INV-C2-ELIG-${runSuffix}`,
        invoiceDate: testPostingDate.toISOString().slice(0, 10),
        currencyId: fxCurrencyId,
        exchangeRate: '3.6700',
        lines: [{ expenseAccountId: expense1AccountId, description: 'Draft', quantity: '1', unitPrice: '20.00' }],
      },
      creatorId,
    );
    createdBillIds.push(draft.id);

    await expect(
      apBillsService.postBill(
        draft.id,
        {
          fiscalYearId: fyOpenId,
          accountingPeriodId: periodOpenId,
          postingDate: testPostingDate.toISOString().slice(0, 10),
        },
        posterId,
      ),
    ).rejects.toThrow(ConflictException);

    // Approved bill into closed period -> rejected & no journal created
    const approvedClosed = await createAndApproveBill('CLOSED', [
      { expenseAccountId: expense1AccountId, description: 'Closed period', quantity: '1', unitPrice: '25.00' },
    ]);
    await expect(
      apBillsService.postBill(
        approvedClosed.id,
        {
          fiscalYearId: fyOpenId,
          accountingPeriodId: periodClosedId,
          postingDate: closedPostingDate.toISOString().slice(0, 10),
        },
        posterId,
      ),
    ).rejects.toThrow(UnprocessableEntityException);

    expect(
      await prisma.journalEntry.count({
        where: { sourceType: JournalSourceType.AP_BILL, sourceEntityId: approvedClosed.id },
      }),
    ).toBe(0);

    // Deactivated expense account after approval -> rejected & transaction rolls back cleanly
    const approvedInactiveAcct = await createAndApproveBill('INACT', [
      { expenseAccountId: expense2AccountId, description: 'Inactive acct', quantity: '1', unitPrice: '30.00' },
    ]);
    await prisma.chartOfAccount.update({
      where: { id: expense2AccountId },
      data: { isActive: false },
    });
    await expect(
      apBillsService.postBill(
        approvedInactiveAcct.id,
        {
          fiscalYearId: fyOpenId,
          accountingPeriodId: periodOpenId,
          postingDate: testPostingDate.toISOString().slice(0, 10),
        },
        posterId,
      ),
    ).rejects.toThrow(UnprocessableEntityException);

    await prisma.chartOfAccount.update({
      where: { id: expense2AccountId },
      data: { isActive: true },
    });

    const stillApproved = await prisma.apBill.findUniqueOrThrow({
      where: { id: approvedInactiveAcct.id },
    });
    expect(stillApproved.status).toBe(ApBillStatus.APPROVED);
    expect(stillApproved.journalEntryId).toBeNull();
    expect(
      await prisma.journalEntry.count({
        where: { sourceType: JournalSourceType.AP_BILL, sourceEntityId: approvedInactiveAcct.id },
      }),
    ).toBe(0);
  });

  it('rejects posting when AP Control or FX Gain/Loss account type is mutated to an invalid type and allows posting once valid', async () => {
    const dto = {
      fiscalYearId: fyOpenId,
      accountingPeriodId: periodOpenId,
      postingDate: testPostingDate.toISOString().slice(0, 10),
    };

    // 1) AP Control account mutated to EXPENSE -> rejected atomically
    const billForApCtl = await createAndApproveBill('APCTL', [
      {
        expenseAccountId: expense1AccountId,
        description: 'AP control type check',
        quantity: '1',
        unitPrice: '40.00',
      },
    ]);
    const origApCtl = await prisma.chartOfAccount.findUniqueOrThrow({
      where: { id: apControlAccountId },
      select: { accountType: true },
    });

    try {
      await prisma.chartOfAccount.update({
        where: { id: apControlAccountId },
        data: { accountType: AccountType.EXPENSE },
      });

      await expect(
        apBillsService.postBill(billForApCtl.id, dto, posterId),
      ).rejects.toThrow(UnprocessableEntityException);

      const unchangedApCtlBill = await prisma.apBill.findUniqueOrThrow({
        where: { id: billForApCtl.id },
      });
      expect(unchangedApCtlBill.status).toBe(ApBillStatus.APPROVED);
      expect(unchangedApCtlBill.journalEntryId).toBeNull();
      expect(
        await prisma.journalEntry.count({
          where: { sourceType: JournalSourceType.AP_BILL, sourceEntityId: billForApCtl.id },
        }),
      ).toBe(0);
    } finally {
      await prisma.chartOfAccount.update({
        where: { id: apControlAccountId },
        data: { accountType: origApCtl.accountType },
      });
    }

    const postedApCtl = await apBillsService.postBill(billForApCtl.id, dto, posterId);
    expect(postedApCtl.status).toBe(ApBillStatus.POSTED);
    createdJournalIds.push(postedApCtl.journalEntryId!);

    // 2) FX Gain/Loss account mutated to LIABILITY on a rounding bill -> rejected atomically
    const billForFx = await createAndApproveBill(
      'FXTYP',
      [
        {
          expenseAccountId: expense1AccountId,
          description: 'FX round 1',
          quantity: '1',
          unitPrice: '0.14',
        },
        {
          expenseAccountId: expense1AccountId,
          description: 'FX round 2',
          quantity: '1',
          unitPrice: '0.14',
        },
      ],
      '1.0500',
    );
    expect(new Prisma.Decimal(billForFx.roundingBase).eq(0)).toBe(false);

    const origFx = await prisma.chartOfAccount.findUniqueOrThrow({
      where: { id: fxGainLossAccountId },
      select: { accountType: true },
    });

    try {
      await prisma.chartOfAccount.update({
        where: { id: fxGainLossAccountId },
        data: { accountType: AccountType.LIABILITY },
      });

      await expect(
        apBillsService.postBill(billForFx.id, dto, posterId),
      ).rejects.toThrow(UnprocessableEntityException);

      const unchangedFxBill = await prisma.apBill.findUniqueOrThrow({
        where: { id: billForFx.id },
      });
      expect(unchangedFxBill.status).toBe(ApBillStatus.APPROVED);
      expect(unchangedFxBill.journalEntryId).toBeNull();
      expect(
        await prisma.journalEntry.count({
          where: { sourceType: JournalSourceType.AP_BILL, sourceEntityId: billForFx.id },
        }),
      ).toBe(0);
    } finally {
      await prisma.chartOfAccount.update({
        where: { id: fxGainLossAccountId },
        data: { accountType: origFx.accountType },
      });
    }

    // 3) Concurrent account-type update waits behind FOR SHARE lock or forces rejection before commit
    let releaseBlocker!: () => void;
    const blockerReady = new Promise<void>((resolve) => {
      releaseBlocker = resolve;
    });
    let lockerEntered!: () => void;
    const lockerEnteredPromise = new Promise<void>((resolve) => {
      lockerEntered = resolve;
    });

    const txUpdate = prisma2.$transaction(async (tx) => {
      await tx.$executeRaw`
        UPDATE chart_of_accounts
        SET account_type = 'LIABILITY'::"AccountType"
        WHERE id = ${fxGainLossAccountId}::uuid
      `;
      lockerEntered();
      await blockerReady;
    });

    await lockerEnteredPromise;
    const pendingPost = apBillsService.postBill(billForFx.id, dto, posterId);
    releaseBlocker();
    await txUpdate;

    await expect(pendingPost).rejects.toThrow(UnprocessableEntityException);
    await prisma.chartOfAccount.update({
      where: { id: fxGainLossAccountId },
      data: { accountType: origFx.accountType },
    });

    const postedFx = await apBillsService.postBill(billForFx.id, dto, posterId);
    expect(postedFx.status).toBe(ApBillStatus.POSTED);
    createdJournalIds.push(postedFx.journalEntryId!);
  });

  it('rolls back journal, lines, and both audit logs atomically if AP Bill update fails after journal transitions to POSTED', async () => {
    const bill = await createAndApproveBill('MIDRB', [
      {
        expenseAccountId: expense1AccountId,
        description: 'Mid-tx rollback check',
        quantity: '1',
        unitPrice: '75.00',
      },
    ]);

    const dto = {
      fiscalYearId: fyOpenId,
      accountingPeriodId: periodOpenId,
      postingDate: testPostingDate.toISOString().slice(0, 10),
    };

    const fnName = `fn_test_fail_ap_bill_post_${runSuffix.toLowerCase()}`;
    const trgName = `trg_test_fail_ap_bill_post_${runSuffix.toLowerCase()}`;

    try {
      await prisma.$executeRawUnsafe(`
        CREATE OR REPLACE FUNCTION "${fnName}"()
        RETURNS TRIGGER
        LANGUAGE plpgsql
        AS $$
        BEGIN
          RAISE EXCEPTION 'Simulated post-journal failure for %', NEW."id"
            USING ERRCODE = 'P0001';
        END;
        $$;
      `);
      await prisma.$executeRawUnsafe(`
        CREATE TRIGGER "${trgName}"
        BEFORE UPDATE ON "ap_bills"
        FOR EACH ROW
        WHEN (NEW."id" = '${bill.id}'::uuid AND NEW."status" = 'POSTED')
        EXECUTE FUNCTION "${fnName}"();
      `);

      await expect(apBillsService.postBill(bill.id, dto, posterId)).rejects.toThrow();

      const rolledBackBill = await prisma.apBill.findUniqueOrThrow({
        where: { id: bill.id },
      });
      expect(rolledBackBill.status).toBe(ApBillStatus.APPROVED);
      expect(rolledBackBill.journalEntryId).toBeNull();

      expect(
        await prisma.journalEntry.count({
          where: { sourceType: JournalSourceType.AP_BILL, sourceEntityId: bill.id },
        }),
      ).toBe(0);

      expect(
        await prisma.auditLog.count({
          where: {
            action: 'JOURNAL_SYSTEM_POSTED',
            description: { contains: bill.id },
          },
        }),
      ).toBe(0);

      expect(
        await prisma.auditLog.count({
          where: {
            action: 'AP_BILL_POSTED',
            description: { contains: bill.id },
          },
        }),
      ).toBe(0);
    } finally {
      await prisma.$executeRawUnsafe(
        `DROP TRIGGER IF EXISTS "${trgName}" ON "ap_bills";`,
      );
      await prisma.$executeRawUnsafe(`DROP FUNCTION IF EXISTS "${fnName}"();`);
    }

    // Retry after removing trigger succeeds cleanly
    const postedAfterRetry = await apBillsService.postBill(bill.id, dto, posterId);
    expect(postedAfterRetry.status).toBe(ApBillStatus.POSTED);
    expect(postedAfterRetry.journalEntryId).not.toBeNull();
    createdJournalIds.push(postedAfterRetry.journalEntryId!);
  });
});
