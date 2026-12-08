import {
  AccountType,
  ApBillStatus,
  ArInvoiceStatus,
  EnquiryStatus,
  JobArBillingStatus,
  JobClosureStatus,
  JobOperationalStatus,
  Prisma,
  QuotationStatus,
} from '@prisma/client';
import { vi } from 'vitest';
import type { PrismaService } from '../database/prisma.service.js';
import { ReportsService } from './reports.service.js';

describe('ReportsService', () => {
  it('aggregates commercial, operational, and financial analytics KPIs', async () => {
    const prismaMock = {
      accountingConfig: {
        findFirst: vi.fn().mockResolvedValue({ baseCurrency: { code: 'USD' } }),
      },
      salesEnquiry: {
        findMany: vi.fn().mockResolvedValue([
          { id: 'e1', status: EnquiryStatus.OPEN },
          { id: 'e2', status: EnquiryStatus.QUOTED },
        ]),
      },
      quotation: {
        findMany: vi.fn().mockResolvedValue([
          { id: 'q1', status: QuotationStatus.WON },
          { id: 'q2', status: QuotationStatus.LOST },
        ]),
      },
      approvalRequest: {
        count: vi.fn().mockResolvedValue(3),
      },
      job: {
        findMany: vi.fn().mockResolvedValue([
          {
            id: 'j1',
            jobNo: 'JOB-202612-00001',
            operationalStatus: JobOperationalStatus.DELIVERED,
            closureStatus: JobClosureStatus.OPEN,
            arBillingStatus: JobArBillingStatus.UNBILLED,
            customer: { id: 'c1', name: 'Test Customer' },
            branch: { id: 'b1', name: 'Dubai HQ' },
            currency: { id: 'cur1', code: 'USD' },
            apBills: [{ subtotalBase: new Prisma.Decimal('400.00') }],
            arInvoices: [{ subtotalBase: new Prisma.Decimal('1000.00') }],
            jobAccruals: [{ amountBase: new Prisma.Decimal('100.00') }],
          },
        ]),
      },
      apBill: {
        findMany: vi.fn().mockResolvedValue([
          {
            id: 'b1',
            status: ApBillStatus.POSTED,
            subtotalBase: new Prisma.Decimal('400.00'),
            totalBase: new Prisma.Decimal('420.00'),
          },
          {
            id: 'b2',
            status: ApBillStatus.DRAFT,
            subtotalBase: new Prisma.Decimal('50.00'),
            totalBase: new Prisma.Decimal('50.00'),
          },
        ]),
      },
      arInvoice: {
        findMany: vi.fn().mockResolvedValue([
          {
            id: 'i1',
            status: ArInvoiceStatus.SENT,
            subtotalBase: new Prisma.Decimal('1000.00'),
            totalAmount: new Prisma.Decimal('1050.00'),
            totalBase: new Prisma.Decimal('1050.00'),
            exchangeRate: new Prisma.Decimal('1'),
            allocations: [{ allocatedAmount: new Prisma.Decimal('600.00') }],
          },
        ]),
      },
    };

    const service = new ReportsService(prismaMock as unknown as PrismaService);
    const result = await service.getAnalyticsSummary({});

    expect(result.baseCurrencyCode).toBe('USD');
    expect(result.commercial).toEqual({
      totalEnquiries: 2,
      openEnquiries: 1,
      quotedEnquiries: 1,
      totalQuotations: 2,
      wonQuotations: 1,
      lostQuotations: 1,
      expiredQuotations: 0,
      pendingApprovals: 3,
    });
    expect(result.operations.totalJobs).toBe(1);
    expect(result.operations.deliveredJobs).toBe(1);
    expect(result.financial).toEqual({
      pendingVendorBillsCount: 1,
      postedApBillsTotalBase: 400,
      postedArRevenueTotalBase: 1000,
      postedAccrualsTotalBase: 100,
      outstandingCustomerInvoicesBase: 450,
      grossProfitBase: 500,
    });
    expect(result.jobs[0].grossProfitBase).toBe(500);
  });

  it('computes Profit & Loss and Balance Sheet from posted journal lines', async () => {
    const prismaMock = {
      accountingConfig: {
        findFirst: vi.fn().mockResolvedValue({ baseCurrency: { code: 'USD' } }),
      },
      journalEntryLine: {
        findMany: vi.fn().mockResolvedValue([
          {
            accountId: 'rev-1',
            debitBase: new Prisma.Decimal('0'),
            creditBase: new Prisma.Decimal('1500'),
            account: {
              id: 'rev-1',
              accountCode: '4000',
              name: 'Freight Revenue',
              accountType: AccountType.REVENUE,
            },
          },
          {
            accountId: 'exp-1',
            debitBase: new Prisma.Decimal('600'),
            creditBase: new Prisma.Decimal('0'),
            account: {
              id: 'exp-1',
              accountCode: '5000',
              name: 'Freight Cost',
              accountType: AccountType.EXPENSE,
            },
          },
          {
            accountId: 'ast-1',
            debitBase: new Prisma.Decimal('900'),
            creditBase: new Prisma.Decimal('0'),
            account: {
              id: 'ast-1',
              accountCode: '1010',
              name: 'Bank',
              accountType: AccountType.ASSET,
            },
          },
        ]),
      },
    };

    const service = new ReportsService(prismaMock as unknown as PrismaService);
    const pnl = await service.getProfitAndLoss({});
    expect(pnl.totalRevenueBase).toBe(1500);
    expect(pnl.totalExpenseBase).toBe(600);
    expect(pnl.netProfitBase).toBe(900);

    const bs = await service.getBalanceSheet({});
    expect(bs.totalAssetsBase).toBe(900);
    expect(bs.retainedEarningsBase).toBe(900);
    expect(bs.totalLiabilitiesAndEquityBase).toBe(900);
  });

  it('computes Cash Flow, AP Ageing, and Tax Ledger', async () => {
    const prismaMock = {
      accountingConfig: {
        findFirst: vi.fn().mockResolvedValue({ baseCurrency: { code: 'USD' } }),
      },
      arReceipt: {
        findMany: vi.fn().mockResolvedValue([
          {
            id: 'r1',
            receiptNumber: 'RCT-1',
            receiptDate: new Date('2026-12-01'),
            paymentMethod: 'BANK_TRANSFER',
            totalAmount: undefined,
            amount: new Prisma.Decimal('1000'),
            amountBase: new Prisma.Decimal('1000'),
            customer: { name: 'Cust A' },
            currency: { code: 'USD' },
          },
        ]),
      },
      apPayment: {
        findMany: vi.fn().mockResolvedValue([
          {
            id: 'p1',
            paymentNumber: 'PAY-1',
            paymentDate: new Date('2026-12-02'),
            paymentMethod: 'WIRE',
            amount: new Prisma.Decimal('400'),
            amountBase: new Prisma.Decimal('400'),
            vendor: { name: 'Vend A' },
            currency: { code: 'USD' },
          },
        ]),
      },
      apBill: {
        findMany: vi.fn().mockResolvedValue([
          {
            id: 'b1',
            billNumber: 'BILL-1',
            vendorInvoiceNumber: 'V-1',
            vendorId: 'v1',
            invoiceDate: new Date('2026-11-01'),
            dueDate: new Date('2026-11-15'),
            totalAmount: new Prisma.Decimal('500'),
            exchangeRate: new Prisma.Decimal('1'),
            vendor: { id: 'v1', name: 'Vend A' },
            currency: { code: 'USD' },
            allocations: [{ allocatedAmount: new Prisma.Decimal('200') }],
          },
        ]),
      },
      arInvoiceLine: {
        findMany: vi.fn().mockResolvedValue([
          {
            id: 'arl-1',
            taxAmount: new Prisma.Decimal('50'),
            taxType: { code: 'VAT5', name: 'VAT 5%', percentage: 5 },
            invoice: {
              invoiceNumber: 'INV-1',
              invoiceDate: new Date('2026-12-01'),
              exchangeRate: new Prisma.Decimal('1'),
              currency: { code: 'USD' },
              customer: { name: 'Cust A' },
            },
          },
        ]),
      },
      apBillLine: {
        findMany: vi.fn().mockResolvedValue([
          {
            id: 'apl-1',
            taxAmount: new Prisma.Decimal('20'),
            taxBase: new Prisma.Decimal('20'),
            taxType: { code: 'VAT5', name: 'VAT 5%', percentage: 5 },
            bill: {
              billNumber: 'BILL-1',
              vendorInvoiceNumber: 'V-1',
              invoiceDate: new Date('2026-12-02'),
              currency: { code: 'USD' },
              vendor: { name: 'Vend A' },
            },
          },
        ]),
      },
    };

    const service = new ReportsService(prismaMock as unknown as PrismaService);

    const cf = await service.getCashFlow({});
    expect(cf.totalInflowBase).toBe(1000);
    expect(cf.totalOutflowBase).toBe(400);
    expect(cf.netCashFlowBase).toBe(600);

    const apAge = await service.getApAgeing({ asOfDate: '2026-12-07' });
    expect(apAge.rows).toHaveLength(1);
    expect(apAge.rows[0].outstandingAmount).toBe(300);
    expect(apAge.rows[0].bucket).toBe('1_30');

    const tax = await service.getTaxLedger({});
    expect(tax.outputTaxBase).toBe(50);
    expect(tax.inputTaxBase).toBe(20);
    expect(tax.netTaxPayableBase).toBe(30);
  });
});
