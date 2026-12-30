import { Injectable } from '@nestjs/common';
import {
  AccountType,
  ApAllocationStatus,
  ApBillStatus,
  ApPaymentStatus,
  ApprovalRequestStatus,
  ArAllocationStatus,
  ArInvoiceStatus,
  ArNoteType,
  ArReceiptStatus,
  CashBookEntryType,
  CashBookStatus,
  EnquiryStatus,
  JobAccrualStatus,
  JobArBillingStatus,
  JobClosureStatus,
  JobOperationalStatus,
  JournalEntryStatus,
  OpeningBalanceDirection,
  OpeningBalanceStatus,
  OpeningBalanceType,
  QuotationStatus,
} from '@prisma/client';
import { PrismaService } from '../database/prisma.service.js';
import {
  ApAgeingMode,
  ApReportType,
  ArAgeingMode,
  ArReportType,
  type AnalyticsFilterDto,
  type ApReportFilterDto,
  type ArReportFilterDto,
  type FinancialReportFilterDto,
} from './dto/reports.dto.js';

@Injectable()
export class ReportsService {
  constructor(private readonly prisma: PrismaService) {}

  async getAnalyticsSummary(filters: AnalyticsFilterDto) {
    const dateRange =
      filters.fromDate || filters.toDate
        ? {
            ...(filters.fromDate ? { gte: new Date(filters.fromDate) } : {}),
            ...(filters.toDate
              ? { lte: new Date(`${filters.toDate.slice(0, 10)}T23:59:59.999Z`) }
              : {}),
          }
        : undefined;

    const enquiryWhere = {
      ...(dateRange ? { createdAt: dateRange } : {}),
      ...(filters.customerId ? { customerId: filters.customerId } : {}),
    };

    const quotationWhere = {
      ...(dateRange ? { createdAt: dateRange } : {}),
      ...(filters.customerId ? { customerId: filters.customerId } : {}),
    };

    const jobWhere = {
      ...(dateRange ? { createdAt: dateRange } : {}),
      ...(filters.branchId ? { branchId: filters.branchId } : {}),
      ...(filters.customerId ? { customerId: filters.customerId } : {}),
      ...(filters.jobStatus ? { operationalStatus: filters.jobStatus } : {}),
      ...(filters.currencyId ? { currencyId: filters.currencyId } : {}),
      ...(filters.vendorId
        ? { apBills: { some: { vendorId: filters.vendorId } } }
        : {}),
    };

    const apBillWhere = {
      ...(dateRange ? { invoiceDate: dateRange } : {}),
      ...(filters.vendorId ? { vendorId: filters.vendorId } : {}),
      ...(filters.currencyId ? { currencyId: filters.currencyId } : {}),
      ...(filters.branchId || filters.customerId || filters.jobStatus
        ? {
            job: {
              ...(filters.branchId ? { branchId: filters.branchId } : {}),
              ...(filters.customerId ? { customerId: filters.customerId } : {}),
              ...(filters.jobStatus
                ? { operationalStatus: filters.jobStatus }
                : {}),
            },
          }
        : {}),
    };

    const arInvoiceWhere = {
      ...(dateRange ? { invoiceDate: dateRange } : {}),
      ...(filters.customerId ? { customerId: filters.customerId } : {}),
      ...(filters.currencyId ? { currencyId: filters.currencyId } : {}),
      ...(filters.branchId || filters.jobStatus
        ? {
            job: {
              ...(filters.branchId ? { branchId: filters.branchId } : {}),
              ...(filters.jobStatus
                ? { operationalStatus: filters.jobStatus }
                : {}),
            },
          }
        : {}),
    };

    const leadWhere = {
      ...(dateRange ? { createdAt: dateRange } : {}),
      ...(filters.customerId
        ? { enquiry: { customerId: filters.customerId } }
        : {}),
    };

    const [
      config,
      leads,
      enquiries,
      quotations,
      pendingApprovals,
      jobs,
      apBills,
      arInvoices,
    ] = await Promise.all([
      this.prisma.accountingConfig.findFirst({
        where: { isActive: true },
        include: { baseCurrency: { select: { code: true } } },
      }),
      this.prisma.lead.findMany({
        where: leadWhere,
        select: { id: true, status: true },
      }),
      this.prisma.salesEnquiry.findMany({
        where: enquiryWhere,
        select: { id: true, status: true },
      }),
      this.prisma.quotation.findMany({
        where: quotationWhere,
        select: { id: true, status: true },
      }),
      this.prisma.approvalRequest.count({
        where: {
          status: ApprovalRequestStatus.PENDING,
          ...(dateRange ? { createdAt: dateRange } : {}),
        },
      }),
      this.prisma.job.findMany({
        where: jobWhere,
        include: {
          customer: { select: { id: true, name: true } },
          branch: { select: { id: true, name: true } },
          currency: { select: { id: true, code: true } },
          apBills: {
            where: { status: ApBillStatus.POSTED },
            select: { subtotalBase: true },
          },
          arInvoices: {
            where: {
              status: { in: [ArInvoiceStatus.POSTED, ArInvoiceStatus.SENT] },
            },
            select: { subtotalBase: true },
          },
          jobAccruals: {
            where: { status: JobAccrualStatus.POSTED },
            select: { amountBase: true },
          },
        },
        orderBy: { createdAt: 'desc' },
      }),
      this.prisma.apBill.findMany({
        where: apBillWhere,
        select: {
          id: true,
          status: true,
          subtotalBase: true,
          totalBase: true,
        },
      }),
      this.prisma.arInvoice.findMany({
        where: arInvoiceWhere,
        select: {
          id: true,
          status: true,
          subtotalBase: true,
          totalAmount: true,
          totalBase: true,
          exchangeRate: true,
          allocations: {
            where: { status: ArAllocationStatus.ACTIVE },
            select: { allocatedAmount: true },
          },
        },
      }),
    ]);

    const baseCurrencyCode = config?.baseCurrency.code ?? 'USD';

    const openLeads = leads.filter(
      (l) => l.status !== 'CONVERTED' && l.status !== 'ARCHIVED',
    ).length;
    const convertedLeads = leads.filter(
      (l) => l.status === 'CONVERTED',
    ).length;

    const openEnquiries = enquiries.filter(
      (e) => e.status === EnquiryStatus.OPEN,
    ).length;
    const quotedEnquiries = enquiries.filter(
      (e) => e.status === EnquiryStatus.QUOTED,
    ).length;

    const wonQuotations = quotations.filter(
      (q) => q.status === QuotationStatus.WON,
    ).length;
    const lostQuotations = quotations.filter(
      (q) => q.status === QuotationStatus.LOST,
    ).length;
    const expiredQuotations = quotations.filter(
      (q) => q.status === QuotationStatus.EXPIRED,
    ).length;

    const activeJobs = jobs.filter(
      (j) =>
        j.operationalStatus !== JobOperationalStatus.CANCELLED &&
        j.closureStatus !== JobClosureStatus.CLOSED,
    ).length;
    const inTransitJobs = jobs.filter(
      (j) => j.operationalStatus === JobOperationalStatus.IN_TRANSIT,
    ).length;
    const deliveredJobs = jobs.filter(
      (j) => j.operationalStatus === JobOperationalStatus.DELIVERED,
    ).length;
    const closedJobs = jobs.filter(
      (j) => j.closureStatus === JobClosureStatus.CLOSED,
    ).length;
    const uninvoicedJobs = jobs.filter(
      (j) => j.arBillingStatus === JobArBillingStatus.UNBILLED,
    ).length;

    const jobStatusMap = new Map<string, number>();
    for (const j of jobs) {
      jobStatusMap.set(
        j.operationalStatus,
        (jobStatusMap.get(j.operationalStatus) ?? 0) + 1,
      );
    }

    const pendingVendorBillsCount = apBills.filter((b) =>
      (
        [
          ApBillStatus.DRAFT,
          ApBillStatus.PENDING_APPROVAL,
          ApBillStatus.APPROVED,
        ] as ApBillStatus[]
      ).includes(b.status),
    ).length;

    const postedApBillsTotalBase = apBills
      .filter((b) => b.status === ApBillStatus.POSTED)
      .reduce((sum, b) => sum + Number(b.subtotalBase ?? 0), 0);

    const postedArInvoices = arInvoices.filter(
      (i) =>
        i.status === ArInvoiceStatus.POSTED ||
        i.status === ArInvoiceStatus.SENT,
    );

    const postedArRevenueTotalBase = postedArInvoices.reduce(
      (sum, i) => sum + Number(i.subtotalBase ?? 0),
      0,
    );

    const outstandingCustomerInvoicesBase = postedArInvoices.reduce((sum, i) => {
      const allocated = i.allocations.reduce(
        (s, a) => s + Number(a.allocatedAmount ?? 0),
        0,
      );
      const remaining = Math.max(0, Number(i.totalAmount ?? 0) - allocated);
      return sum + remaining * Number(i.exchangeRate ?? 1);
    }, 0);

    const jobBreakdown = jobs.map((job) => {
      const revenueBase = job.arInvoices.reduce(
        (s, i) => s + Number(i.subtotalBase ?? 0),
        0,
      );
      const directCostBase = job.apBills.reduce(
        (s, b) => s + Number(b.subtotalBase ?? 0),
        0,
      );
      const accrualCostBase = job.jobAccruals.reduce(
        (s, a) => s + Number(a.amountBase ?? 0),
        0,
      );
      const totalCostBase = directCostBase + accrualCostBase;
      const grossProfitBase = revenueBase - totalCostBase;
      return {
        jobId: job.id,
        jobNo: job.jobNo,
        customerName: job.customer.name,
        branchName: job.branch?.name ?? '—',
        currencyCode: job.currency.code,
        operationalStatus: job.operationalStatus,
        closureStatus: job.closureStatus,
        revenueBase: Number(revenueBase.toFixed(2)),
        totalCostBase: Number(totalCostBase.toFixed(2)),
        grossProfitBase: Number(grossProfitBase.toFixed(2)),
      };
    });

    const postedAccrualsTotalBase = jobs.reduce(
      (sum, j) =>
        sum +
        j.jobAccruals.reduce((s, a) => s + Number(a.amountBase ?? 0), 0),
      0,
    );

    const grossProfitBase =
      postedArRevenueTotalBase -
      (postedApBillsTotalBase + postedAccrualsTotalBase);

    return {
      baseCurrencyCode,
      commercial: {
        totalLeads: leads.length,
        openLeads,
        convertedLeads,
        totalEnquiries: enquiries.length,
        openEnquiries,
        quotedEnquiries,
        totalQuotations: quotations.length,
        wonQuotations,
        lostQuotations,
        expiredQuotations,
        pendingApprovals,
      },
      operations: {
        totalJobs: jobs.length,
        activeJobs,
        inTransitJobs,
        deliveredJobs,
        closedJobs,
        uninvoicedJobs,
        statusBreakdown: Array.from(jobStatusMap.entries()).map(
          ([status, count]) => ({ status, count }),
        ),
      },
      financial: {
        pendingVendorBillsCount,
        postedApBillsTotalBase: Number(postedApBillsTotalBase.toFixed(2)),
        postedArRevenueTotalBase: Number(postedArRevenueTotalBase.toFixed(2)),
        postedAccrualsTotalBase: Number(postedAccrualsTotalBase.toFixed(2)),
        outstandingCustomerInvoicesBase: Number(
          outstandingCustomerInvoicesBase.toFixed(2),
        ),
        grossProfitBase: Number(grossProfitBase.toFixed(2)),
      },
      jobs: jobBreakdown,
    };
  }

  private async getBaseCurrencyCode(): Promise<string> {
    const config = await this.prisma.accountingConfig.findFirst({
      where: { isActive: true },
      include: { baseCurrency: { select: { code: true } } },
    });
    return config?.baseCurrency.code ?? 'USD';
  }

  private buildPostingDateRange(fromDate?: string, toDate?: string) {
    if (!fromDate && !toDate) return undefined;
    return {
      ...(fromDate ? { gte: new Date(fromDate) } : {}),
      ...(toDate
        ? { lte: new Date(`${toDate.slice(0, 10)}T23:59:59.999Z`) }
        : {}),
    };
  }

  async getProfitAndLoss(filters: FinancialReportFilterDto) {
    const baseCurrencyCode = await this.getBaseCurrencyCode();
    const postingDate = this.buildPostingDateRange(
      filters.fromDate,
      filters.toDate,
    );

    const lines = await this.prisma.journalEntryLine.findMany({
      where: {
        account: {
          accountType: { in: [AccountType.REVENUE, AccountType.EXPENSE] },
        },
        journalEntry: {
          status: JournalEntryStatus.POSTED,
          ...(filters.fiscalYearId
            ? { fiscalYearId: filters.fiscalYearId }
            : {}),
          ...(filters.accountingPeriodId
            ? { accountingPeriodId: filters.accountingPeriodId }
            : {}),
          ...(postingDate ? { postingDate } : {}),
          ...(filters.branchId ? { branchId: filters.branchId } : {}),
          ...(filters.currencyId ? { currencyId: filters.currencyId } : {}),
        },
      },
      include: {
        account: {
          select: {
            id: true,
            accountCode: true,
            name: true,
            accountType: true,
          },
        },
      },
    });

    const grouped = new Map<
      string,
      {
        accountId: string;
        accountCode: string;
        accountName: string;
        accountType: AccountType;
        amountBase: number;
      }
    >();

    for (const line of lines) {
      const existing = grouped.get(line.accountId) ?? {
        accountId: line.account.id,
        accountCode: line.account.accountCode,
        accountName: line.account.name,
        accountType: line.account.accountType,
        amountBase: 0,
      };
      const debit = Number(line.debitBase ?? 0);
      const credit = Number(line.creditBase ?? 0);
      existing.amountBase +=
        line.account.accountType === AccountType.REVENUE
          ? credit - debit
          : debit - credit;
      grouped.set(line.accountId, existing);
    }

    const allRows = Array.from(grouped.values())
      .map((r) => ({ ...r, amountBase: Number(r.amountBase.toFixed(2)) }))
      .sort((a, b) => a.accountCode.localeCompare(b.accountCode));

    const revenueLines = allRows.filter(
      (r) => r.accountType === AccountType.REVENUE,
    );
    const expenseLines = allRows.filter(
      (r) => r.accountType === AccountType.EXPENSE,
    );
    const totalRevenueBase = Number(
      revenueLines.reduce((s, r) => s + r.amountBase, 0).toFixed(2),
    );
    const totalExpenseBase = Number(
      expenseLines.reduce((s, r) => s + r.amountBase, 0).toFixed(2),
    );
    const netProfitBase = Number(
      (totalRevenueBase - totalExpenseBase).toFixed(2),
    );

    return {
      baseCurrencyCode,
      revenueLines,
      expenseLines,
      totalRevenueBase,
      totalExpenseBase,
      netProfitBase,
    };
  }

  async getBalanceSheet(filters: FinancialReportFilterDto) {
    const baseCurrencyCode = await this.getBaseCurrencyCode();
    const cutoff = filters.asOfDate ?? filters.toDate;
    const postingDate = cutoff
      ? { lte: new Date(`${cutoff.slice(0, 10)}T23:59:59.999Z`) }
      : undefined;

    const lines = await this.prisma.journalEntryLine.findMany({
      where: {
        journalEntry: {
          status: JournalEntryStatus.POSTED,
          ...(postingDate ? { postingDate } : {}),
          ...(filters.branchId ? { branchId: filters.branchId } : {}),
          ...(filters.currencyId ? { currencyId: filters.currencyId } : {}),
        },
      },
      include: {
        account: {
          select: {
            id: true,
            accountCode: true,
            name: true,
            accountType: true,
          },
        },
      },
    });

    const grouped = new Map<
      string,
      {
        accountId: string;
        accountCode: string;
        accountName: string;
        accountType: AccountType;
        balanceBase: number;
      }
    >();

    let currentEarningsBase = 0;

    for (const line of lines) {
      const debit = Number(line.debitBase ?? 0);
      const credit = Number(line.creditBase ?? 0);

      if (line.account.accountType === AccountType.REVENUE) {
        currentEarningsBase += credit - debit;
        continue;
      }
      if (line.account.accountType === AccountType.EXPENSE) {
        currentEarningsBase -= debit - credit;
        continue;
      }

      const existing = grouped.get(line.accountId) ?? {
        accountId: line.account.id,
        accountCode: line.account.accountCode,
        accountName: line.account.name,
        accountType: line.account.accountType,
        balanceBase: 0,
      };
      existing.balanceBase +=
        line.account.accountType === AccountType.ASSET
          ? debit - credit
          : credit - debit;
      grouped.set(line.accountId, existing);
    }

    const allRows = Array.from(grouped.values())
      .map((r) => ({ ...r, balanceBase: Number(r.balanceBase.toFixed(2)) }))
      .sort((a, b) => a.accountCode.localeCompare(b.accountCode));

    const assets = allRows.filter((r) => r.accountType === AccountType.ASSET);
    const liabilities = allRows.filter(
      (r) => r.accountType === AccountType.LIABILITY,
    );
    const equity = allRows.filter((r) => r.accountType === AccountType.EQUITY);

    const totalAssetsBase = Number(
      assets.reduce((s, r) => s + r.balanceBase, 0).toFixed(2),
    );
    const totalLiabilitiesBase = Number(
      liabilities.reduce((s, r) => s + r.balanceBase, 0).toFixed(2),
    );
    const retainedEarningsBase = Number(currentEarningsBase.toFixed(2));
    const totalEquityBase = Number(
      (
        equity.reduce((s, r) => s + r.balanceBase, 0) + retainedEarningsBase
      ).toFixed(2),
    );

    return {
      baseCurrencyCode,
      asOfDate: cutoff ? cutoff.slice(0, 10) : new Date().toISOString().slice(0, 10),
      assets,
      liabilities,
      equity,
      retainedEarningsBase,
      totalAssetsBase,
      totalLiabilitiesBase,
      totalEquityBase,
      totalLiabilitiesAndEquityBase: Number(
        (totalLiabilitiesBase + totalEquityBase).toFixed(2),
      ),
    };
  }

  async getCashFlow(filters: FinancialReportFilterDto) {
    const baseCurrencyCode = await this.getBaseCurrencyCode();
    const dateRange = this.buildPostingDateRange(
      filters.fromDate,
      filters.toDate,
    );

    const [receipts, payments] = await Promise.all([
      this.prisma.arReceipt.findMany({
        where: {
          status: ArReceiptStatus.POSTED,
          ...(dateRange ? { receiptDate: dateRange } : {}),
          ...(filters.currencyId ? { currencyId: filters.currencyId } : {}),
        },
        include: {
          customer: { select: { name: true } },
          currency: { select: { code: true } },
        },
        orderBy: { receiptDate: 'desc' },
      }),
      this.prisma.apPayment.findMany({
        where: {
          status: ApPaymentStatus.POSTED,
          ...(dateRange ? { paymentDate: dateRange } : {}),
          ...(filters.currencyId ? { currencyId: filters.currencyId } : {}),
        },
        include: {
          vendor: { select: { name: true } },
          currency: { select: { code: true } },
        },
        orderBy: { paymentDate: 'desc' },
      }),
    ]);

    const cashBookEntries =
      typeof this.prisma.cashBookEntry?.findMany === 'function'
        ? await this.prisma.cashBookEntry.findMany({
            where: {
              status: { in: [CashBookStatus.POSTED, CashBookStatus.CONFIRMED] },
              ...(dateRange ? { entryDate: dateRange } : {}),
              ...(filters.currencyId ? { currencyId: filters.currencyId } : {}),
            },
            include: {
              offsetAccount: { select: { accountCode: true, name: true } },
            },
            orderBy: { entryDate: 'desc' },
          })
        : [];

    const cbCurrencyIds = Array.from(
      new Set(cashBookEntries.map((cb) => cb.currencyId).filter(Boolean)),
    );
    const cbCurrencies =
      cbCurrencyIds.length > 0 &&
      typeof this.prisma.currency?.findMany === 'function'
        ? await this.prisma.currency.findMany({
            where: { id: { in: cbCurrencyIds } },
            select: { id: true, code: true },
          })
        : [];
    const cbCurrencyMap = new Map(cbCurrencies.map((c) => [c.id, c.code]));

    const cashBookReceiptTypes = new Set<CashBookEntryType>([
      CashBookEntryType.CASH_RECEIPT,
      CashBookEntryType.BANK_RECEIPT,
      CashBookEntryType.PDC_RECEIPT,
    ]);

    const cbInflows = cashBookEntries
      .filter((cb) => cashBookReceiptTypes.has(cb.entryType))
      .map((cb) => ({
        id: cb.id,
        reference: cb.entryNumber,
        date: (cb.valueDate ?? cb.entryDate).toISOString().slice(0, 10),
        partyName: cb.offsetAccount
          ? `${cb.offsetAccount.accountCode} — ${cb.offsetAccount.name}`
          : 'Cash Book',
        paymentMethod: cb.entryType,
        currencyCode: cbCurrencyMap.get(cb.currencyId) ?? baseCurrencyCode,
        amount: Number(cb.amount),
        amountBase: Number(cb.amountBase),
      }));

    const cbOutflows = cashBookEntries
      .filter((cb) => !cashBookReceiptTypes.has(cb.entryType))
      .map((cb) => ({
        id: cb.id,
        reference: cb.entryNumber,
        date: (cb.valueDate ?? cb.entryDate).toISOString().slice(0, 10),
        partyName: cb.offsetAccount
          ? `${cb.offsetAccount.accountCode} — ${cb.offsetAccount.name}`
          : 'Cash Book',
        paymentMethod: cb.entryType,
        currencyCode: cbCurrencyMap.get(cb.currencyId) ?? baseCurrencyCode,
        amount: Number(cb.amount),
        amountBase: Number(cb.amountBase),
      }));

    const inflows = [
      ...receipts.map((r) => ({
        id: r.id,
        reference: r.receiptNumber ?? r.id.slice(0, 8),
        date: r.receiptDate.toISOString().slice(0, 10),
        partyName: r.customer.name,
        paymentMethod: r.paymentMethod,
        currencyCode: r.currency.code,
        amount: Number(r.amount),
        amountBase: Number(r.amountBase),
      })),
      ...cbInflows,
    ].sort((a, b) => b.date.localeCompare(a.date));

    const outflows = [
      ...payments.map((p) => ({
        id: p.id,
        reference: p.paymentNumber ?? p.id.slice(0, 8),
        date: p.paymentDate.toISOString().slice(0, 10),
        partyName: p.vendor.name,
        paymentMethod: p.paymentMethod,
        currencyCode: p.currency.code,
        amount: Number(p.amount),
        amountBase: Number(p.amountBase),
      })),
      ...cbOutflows,
    ].sort((a, b) => b.date.localeCompare(a.date));

    const totalInflowBase = Number(
      inflows.reduce((s, r) => s + r.amountBase, 0).toFixed(2),
    );
    const totalOutflowBase = Number(
      outflows.reduce((s, p) => s + p.amountBase, 0).toFixed(2),
    );

    return {
      baseCurrencyCode,
      inflows,
      outflows,
      totalInflowBase,
      totalOutflowBase,
      netCashFlowBase: Number((totalInflowBase - totalOutflowBase).toFixed(2)),
    };
  }

  async getApAgeing(filters: FinancialReportFilterDto) {
    const baseCurrencyCode = await this.getBaseCurrencyCode();
    const bills = await this.prisma.apBill.findMany({
      where: {
        status: ApBillStatus.POSTED,
        ...(filters.currencyId ? { currencyId: filters.currencyId } : {}),
        ...(filters.branchId ? { job: { branchId: filters.branchId } } : {}),
      },
      include: {
        vendor: { select: { id: true, name: true } },
        currency: { select: { code: true } },
        allocations: {
          where: { status: ApAllocationStatus.ACTIVE },
          select: { allocatedAmount: true },
        },
      },
      orderBy: { dueDate: 'asc' },
    });

    const today = filters.asOfDate ? new Date(filters.asOfDate) : new Date();
    const rows = bills
      .map((bill) => {
        const allocated = bill.allocations.reduce(
          (s, a) => s + Number(a.allocatedAmount ?? 0),
          0,
        );
        const outstandingAmount = Number(
          Math.max(0, Number(bill.totalAmount ?? 0) - allocated).toFixed(2),
        );
        const refDate = bill.dueDate ?? bill.invoiceDate;
        const diffDays = Math.floor(
          (today.getTime() - refDate.getTime()) / (1000 * 60 * 60 * 24),
        );
        const daysOverdue = Math.max(0, diffDays);
        const bucket =
          daysOverdue === 0
            ? 'CURRENT'
            : daysOverdue <= 30
              ? '1_30'
              : daysOverdue <= 60
                ? '31_60'
                : daysOverdue <= 90
                  ? '61_90'
                  : '90_PLUS';

        return {
          billId: bill.id,
          billNumber: bill.billNumber ?? bill.vendorInvoiceNumber,
          vendorId: bill.vendorId,
          vendorName: bill.vendor.name,
          invoiceDate: bill.invoiceDate.toISOString().slice(0, 10),
          dueDate: bill.dueDate ? bill.dueDate.toISOString().slice(0, 10) : null,
          currencyCode: bill.currency.code,
          totalAmount: Number(bill.totalAmount),
          outstandingAmount,
          outstandingBase: Number(
            (outstandingAmount * Number(bill.exchangeRate ?? 1)).toFixed(2),
          ),
          daysOverdue,
          bucket,
        };
      })
      .filter((r) => r.outstandingAmount > 0);

    return {
      baseCurrencyCode,
      rows,
      totalOutstandingBase: Number(
        rows.reduce((s, r) => s + r.outstandingBase, 0).toFixed(2),
      ),
    };
  }

  async getTaxLedger(filters: FinancialReportFilterDto) {
    const baseCurrencyCode = await this.getBaseCurrencyCode();
    const dateRange = this.buildPostingDateRange(
      filters.fromDate,
      filters.toDate,
    );

    const [arTaxLines, apTaxLines] = await Promise.all([
      this.prisma.arInvoiceLine.findMany({
        where: {
          taxAmount: { gt: 0 },
          invoice: {
            status: { in: [ArInvoiceStatus.POSTED, ArInvoiceStatus.SENT] },
            ...(dateRange ? { invoiceDate: dateRange } : {}),
            ...(filters.currencyId ? { currencyId: filters.currencyId } : {}),
            ...(filters.branchId
              ? { job: { branchId: filters.branchId } }
              : {}),
          },
        },
        include: {
          taxType: { select: { code: true, name: true, percentage: true } },
          invoice: {
            select: {
              invoiceNumber: true,
              invoiceDate: true,
              exchangeRate: true,
              currency: { select: { code: true } },
              customer: { select: { name: true } },
            },
          },
        },
      }),
      this.prisma.apBillLine.findMany({
        where: {
          taxAmount: { gt: 0 },
          bill: {
            status: ApBillStatus.POSTED,
            ...(dateRange ? { invoiceDate: dateRange } : {}),
            ...(filters.currencyId ? { currencyId: filters.currencyId } : {}),
            ...(filters.branchId
              ? { job: { branchId: filters.branchId } }
              : {}),
          },
        },
        include: {
          taxType: { select: { code: true, name: true, percentage: true } },
          bill: {
            select: {
              billNumber: true,
              vendorInvoiceNumber: true,
              invoiceDate: true,
              currency: { select: { code: true } },
              vendor: { select: { name: true } },
            },
          },
        },
      }),
    ]);

    const entries = [
      ...arTaxLines.map((l) => {
        const taxAmount = Number(l.taxAmount);
        const taxBase = Number(
          (taxAmount * Number(l.invoice.exchangeRate ?? 1)).toFixed(2),
        );
        return {
          id: l.id,
          direction: 'OUTPUT' as const,
          documentNumber: l.invoice.invoiceNumber ?? '—',
          date: l.invoice.invoiceDate.toISOString().slice(0, 10),
          partyName: l.invoice.customer.name,
          taxCode: l.taxType?.code ?? 'TAX',
          taxName: l.taxType?.name ?? 'Output Tax',
          currencyCode: l.invoice.currency.code,
          taxAmount,
          taxBase,
        };
      }),
      ...apTaxLines.map((l) => ({
        id: l.id,
        direction: 'INPUT' as const,
        documentNumber:
          l.bill.billNumber ?? l.bill.vendorInvoiceNumber,
        date: l.bill.invoiceDate.toISOString().slice(0, 10),
        partyName: l.bill.vendor.name,
        taxCode: l.taxType?.code ?? 'TAX',
        taxName: l.taxType?.name ?? 'Input Tax',
        currencyCode: l.bill.currency.code,
        taxAmount: Number(l.taxAmount),
        taxBase: Number(l.taxBase),
      })),
    ].sort((a, b) => b.date.localeCompare(a.date));

    const outputTaxBase = Number(
      entries
        .filter((e) => e.direction === 'OUTPUT')
        .reduce((s, e) => s + e.taxBase, 0)
        .toFixed(2),
    );
    const inputTaxBase = Number(
      entries
        .filter((e) => e.direction === 'INPUT')
        .reduce((s, e) => s + e.taxBase, 0)
        .toFixed(2),
    );

    return {
      baseCurrencyCode,
      entries,
      outputTaxBase,
      inputTaxBase,
      netTaxPayableBase: Number((outputTaxBase - inputTaxBase).toFixed(2)),
    };
  }

  async getArReport(filters: ArReportFilterDto) {
    const isPostedOrSentInvoice = (status: ArInvoiceStatus): boolean =>
      status === ArInvoiceStatus.POSTED || status === ArInvoiceStatus.SENT;
    const reportType = filters.reportType ?? ArReportType.MASTER_LISTING;
    const asOfDate = filters.asOfDate
      ? new Date(filters.asOfDate)
      : filters.toDate
        ? new Date(filters.toDate)
        : new Date();
    const fromDate = filters.fromDate ? new Date(filters.fromDate) : undefined;
    const toDate = filters.toDate ? new Date(filters.toDate) : undefined;

    const baseConfig = await this.prisma.accountingConfig.findFirst({
      where: { isActive: true },
      orderBy: { createdAt: 'asc' },
      select: { baseCurrency: { select: { code: true } } },
    });
    const baseCurrencyCode = baseConfig?.baseCurrency?.code ?? 'USD';

    const customerWhere = filters.customerId
      ? { id: filters.customerId }
      : undefined;

    const [customers, invoices, receipts, notes, openingBalances] =
      await Promise.all([
        this.prisma.customer.findMany({
          where: customerWhere,
          select: {
            id: true,
            code: true,
            name: true,
            paymentTermsDays: true,
            isActive: true,
            defaultCurrency: { select: { code: true } },
            creditProfile: { select: { creditLimit: true, isOnHold: true } },
          },
          orderBy: { name: 'asc' },
        }),
        this.prisma.arInvoice.findMany({
          where: {
            ...(filters.customerId ? { customerId: filters.customerId } : {}),
            ...(filters.currencyId ? { currencyId: filters.currencyId } : {}),
          },
          include: {
            customer: { select: { id: true, code: true, name: true } },
            currency: { select: { code: true } },
            allocations: {
              where: { status: ArAllocationStatus.ACTIVE },
              select: { allocatedAmount: true, allocatedBase: true },
            },
          },
          orderBy: { invoiceDate: 'asc' },
        }),
        this.prisma.arReceipt.findMany({
          where: {
            ...(filters.customerId ? { customerId: filters.customerId } : {}),
            ...(filters.currencyId ? { currencyId: filters.currencyId } : {}),
          },
          include: {
            customer: { select: { id: true, code: true, name: true } },
            currency: { select: { code: true } },
          },
          orderBy: { receiptDate: 'asc' },
        }),
        this.prisma.arCreditDebitNote.findMany({
          where: {
            ...(filters.customerId ? { customerId: filters.customerId } : {}),
            ...(filters.currencyId ? { currencyId: filters.currencyId } : {}),
          },
          include: {
            customer: { select: { id: true, code: true, name: true } },
            currency: { select: { code: true } },
          },
          orderBy: { noteDate: 'asc' },
        }),
        this.prisma.openingBalance.findMany({
          where: {
            balanceType: OpeningBalanceType.AR,
            status: OpeningBalanceStatus.POSTED,
            ...(filters.customerId ? { customerId: filters.customerId } : {}),
            ...(filters.currencyId ? { currencyId: filters.currencyId } : {}),
          },
          orderBy: { asOfDate: 'asc' },
        }),
      ]);

    const inDateRange = (d: Date) => {
      if (fromDate && d < fromDate) return false;
      if (toDate && d > toDate) return false;
      return true;
    };

    if (reportType === ArReportType.CANCELLED_SAME_DAY) {
      const sameDay = (a: Date, b: Date) =>
        a.toISOString().slice(0, 10) === b.toISOString().slice(0, 10);
      const rows = [
        ...invoices
          .filter(
            (inv) =>
              inv.status === ArInvoiceStatus.CANCELLED &&
              sameDay(inv.createdAt, inv.updatedAt) &&
              inDateRange(inv.invoiceDate),
          )
          .map((inv) => ({
            docType: 'AR_INVOICE',
            docNumber: inv.invoiceNumber ?? inv.id,
            date: inv.invoiceDate.toISOString().slice(0, 10),
            customerCode: inv.customer.code,
            customerName: inv.customer.name,
            currency: inv.currency.code,
            amount: Number(inv.totalAmount),
            amountBase: Number(inv.totalBase),
            status: inv.status,
          })),
        ...receipts
          .filter(
            (r) =>
              r.status === ArReceiptStatus.REVERSED &&
              sameDay(r.createdAt, r.updatedAt) &&
              inDateRange(r.receiptDate),
          )
          .map((r) => ({
            docType: 'AR_RECEIPT',
            docNumber: r.receiptNumber ?? r.id,
            date: r.receiptDate.toISOString().slice(0, 10),
            customerCode: r.customer.code,
            customerName: r.customer.name,
            currency: r.currency.code,
            amount: Number(r.amount),
            amountBase: Number(r.amountBase),
            status: r.status,
          })),
        ...notes
          .filter(
            (n) =>
              n.status === 'CANCELLED' &&
              sameDay(n.createdAt, n.updatedAt) &&
              inDateRange(n.noteDate),
          )
          .map((n) => ({
            docType: n.noteType,
            docNumber: n.noteNumber,
            date: n.noteDate.toISOString().slice(0, 10),
            customerCode: n.customer.code,
            customerName: n.customer.name,
            currency: n.currency.code,
            amount: Number(n.amount),
            amountBase: Number(n.amountBase),
            status: n.status,
          })),
      ];
      return {
        reportType,
        baseCurrencyCode,
        asOfDate: asOfDate.toISOString().slice(0, 10),
        rows,
        summary: { count: rows.length },
      };
    }

    if (reportType === ArReportType.TRANSACTIONS_LIST) {
      const rows = [
        ...invoices
          .filter((inv) => inDateRange(inv.invoiceDate))
          .map((inv) => ({
            docType: 'INVOICE',
            docNumber: inv.invoiceNumber ?? inv.id,
            date: inv.invoiceDate.toISOString().slice(0, 10),
            customerCode: inv.customer.code,
            customerName: inv.customer.name,
            currency: inv.currency.code,
            debitBase: Number(inv.totalBase),
            creditBase: 0,
            status: inv.status,
          })),
        ...notes
          .filter((n) => inDateRange(n.noteDate))
          .map((n) => ({
            docType: n.noteType,
            docNumber: n.noteNumber,
            date: n.noteDate.toISOString().slice(0, 10),
            customerCode: n.customer.code,
            customerName: n.customer.name,
            currency: n.currency.code,
            debitBase:
              n.noteType === ArNoteType.DEBIT_NOTE
                ? Number(n.amountBase)
                : 0,
            creditBase:
              n.noteType === ArNoteType.CREDIT_NOTE
                ? Number(n.amountBase)
                : 0,
            status: n.status,
          })),
        ...receipts
          .filter((r) => inDateRange(r.receiptDate))
          .map((r) => ({
            docType: 'RECEIPT',
            docNumber: r.receiptNumber ?? r.id,
            date: r.receiptDate.toISOString().slice(0, 10),
            customerCode: r.customer.code,
            customerName: r.customer.name,
            currency: r.currency.code,
            debitBase: 0,
            creditBase: Number(r.amountBase),
            status: r.status,
          })),
      ].sort((a, b) => a.date.localeCompare(b.date));

      return {
        reportType,
        baseCurrencyCode,
        asOfDate: asOfDate.toISOString().slice(0, 10),
        rows,
        summary: {
          count: rows.length,
          totalDebitBase: Number(
            rows.reduce((s, r) => s + r.debitBase, 0).toFixed(2),
          ),
          totalCreditBase: Number(
            rows.reduce((s, r) => s + r.creditBase, 0).toFixed(2),
          ),
        },
      };
    }

    if (
      reportType === ArReportType.DETAILED_LEDGER ||
      reportType === ArReportType.SOA_CURRENCY
    ) {
      const custById = new Map(customers.map((c) => [c.id, c]));
      const rawEntries: Array<{
        customerId: string;
        customerCode: string;
        customerName: string;
        date: string;
        docType: string;
        docNumber: string;
        currency: string;
        debitTx: number;
        creditTx: number;
        debitBase: number;
        creditBase: number;
      }> = [];

      for (const ob of openingBalances) {
        if (!ob.customerId || !inDateRange(ob.asOfDate)) continue;
        const c = custById.get(ob.customerId);
        const isDr = ob.direction === OpeningBalanceDirection.DEBIT;
        rawEntries.push({
          customerId: ob.customerId,
          customerCode: c?.code ?? '',
          customerName: c?.name ?? 'Customer',
          date: ob.asOfDate.toISOString().slice(0, 10),
          docType: 'OPENING_BAL',
          docNumber: ob.entryNumber,
          currency: baseCurrencyCode,
          debitTx: isDr ? Number(ob.amount) : 0,
          creditTx: isDr ? 0 : Number(ob.amount),
          debitBase: isDr ? Number(ob.amountBase) : 0,
          creditBase: isDr ? 0 : Number(ob.amountBase),
        });
      }

      for (const inv of invoices) {
        if (
          !isPostedOrSentInvoice(inv.status) ||
          !inDateRange(inv.invoiceDate)
        ) {
          continue;
        }
        rawEntries.push({
          customerId: inv.customerId,
          customerCode: inv.customer.code,
          customerName: inv.customer.name,
          date: inv.invoiceDate.toISOString().slice(0, 10),
          docType: 'AR_INVOICE',
          docNumber: inv.invoiceNumber ?? inv.id,
          currency: inv.currency.code,
          debitTx: Number(inv.totalAmount),
          creditTx: 0,
          debitBase: Number(inv.totalBase),
          creditBase: 0,
        });
      }

      for (const n of notes) {
        if (
          n.status !== 'POSTED' ||
          !inDateRange(n.noteDate)
        ) {
          continue;
        }
        const isDr = n.noteType === ArNoteType.DEBIT_NOTE;
        rawEntries.push({
          customerId: n.customerId,
          customerCode: n.customer.code,
          customerName: n.customer.name,
          date: n.noteDate.toISOString().slice(0, 10),
          docType: n.noteType,
          docNumber: n.noteNumber,
          currency: n.currency.code,
          debitTx: isDr ? Number(n.amount) : 0,
          creditTx: isDr ? 0 : Number(n.amount),
          debitBase: isDr ? Number(n.amountBase) : 0,
          creditBase: isDr ? 0 : Number(n.amountBase),
        });
      }

      for (const r of receipts) {
        if (
          r.status !== ArReceiptStatus.POSTED ||
          !inDateRange(r.receiptDate)
        ) {
          continue;
        }
        rawEntries.push({
          customerId: r.customerId,
          customerCode: r.customer.code,
          customerName: r.customer.name,
          date: r.receiptDate.toISOString().slice(0, 10),
          docType: 'AR_RECEIPT',
          docNumber: r.receiptNumber ?? r.id,
          currency: r.currency.code,
          debitTx: 0,
          creditTx: Number(r.amount),
          debitBase: 0,
          creditBase: Number(r.amountBase),
        });
      }

      rawEntries.sort(
        (a, b) =>
          a.customerName.localeCompare(b.customerName) ||
          a.date.localeCompare(b.date),
      );
      const runningByCust = new Map<string, number>();
      const rows = rawEntries.map((r) => {
        const nextBal =
          (runningByCust.get(r.customerId) ?? 0) + r.debitBase - r.creditBase;
        runningByCust.set(r.customerId, nextBal);
        return { ...r, runningBalanceBase: Number(nextBal.toFixed(2)) };
      });

      return {
        reportType,
        baseCurrencyCode,
        asOfDate: asOfDate.toISOString().slice(0, 10),
        rows,
        summary: {
          count: rows.length,
          totalDebitBase: Number(
            rows.reduce((s, r) => s + r.debitBase, 0).toFixed(2),
          ),
          totalCreditBase: Number(
            rows.reduce((s, r) => s + r.creditBase, 0).toFixed(2),
          ),
        },
      };
    }

    if (reportType === ArReportType.SOA_OUTSTANDING) {
      const rows = invoices
        .filter((inv) => isPostedOrSentInvoice(inv.status))
        .map((inv) => {
          const allocatedTx = inv.allocations.reduce(
            (s, a) => s + Number(a.allocatedAmount),
            0,
          );
          const allocatedBase = inv.allocations.reduce(
            (s, a) => s + Number(a.allocatedBase),
            0,
          );
          const outstandingTx = Number(
            (Number(inv.totalAmount) - allocatedTx).toFixed(2),
          );
          const outstandingBase = Number(
            (Number(inv.totalBase) - allocatedBase).toFixed(2),
          );
          const refDate = inv.dueDate ?? inv.invoiceDate;
          const daysOverdue = Math.max(
            0,
            Math.floor(
              (asOfDate.getTime() - refDate.getTime()) / 86400000,
            ),
          );
          return {
            docNumber: inv.invoiceNumber ?? inv.id,
            invoiceDate: inv.invoiceDate.toISOString().slice(0, 10),
            dueDate: inv.dueDate ? inv.dueDate.toISOString().slice(0, 10) : '—',
            customerCode: inv.customer.code,
            customerName: inv.customer.name,
            currency: inv.currency.code,
            totalTx: Number(inv.totalAmount),
            outstandingTx,
            outstandingBase,
            daysOverdue,
          };
        })
        .filter((r) => r.outstandingBase > 0.005);

      return {
        reportType,
        baseCurrencyCode,
        asOfDate: asOfDate.toISOString().slice(0, 10),
        rows,
        summary: {
          count: rows.length,
          totalOutstandingBase: Number(
            rows.reduce((s, r) => s + r.outstandingBase, 0).toFixed(2),
          ),
        },
      };
    }

    if (reportType === ArReportType.AGE_ANALYSIS) {
      const mode = filters.ageingMode ?? ArAgeingMode.CURRENT;
      const byCust = new Map<
        string,
        {
          customerCode: string;
          customerName: string;
          current: number;
          days1To30: number;
          days31To60: number;
          days61To90: number;
          days90Plus: number;
          total: number;
        }
      >();

      for (const inv of invoices) {
        if (!isPostedOrSentInvoice(inv.status)) continue;
        if (mode === ArAgeingMode.AS_ON_DATE && inv.invoiceDate > asOfDate) {
          continue;
        }
        const allocatedBase = inv.allocations.reduce(
          (s, a) => s + Number(a.allocatedBase),
          0,
        );
        const outstanding = Number(inv.totalBase) - allocatedBase;
        if (outstanding <= 0.005) continue;

        const bucket = byCust.get(inv.customerId) ?? {
          customerCode: inv.customer.code,
          customerName: inv.customer.name,
          current: 0,
          days1To30: 0,
          days31To60: 0,
          days61To90: 0,
          days90Plus: 0,
          total: 0,
        };
        const refDate = inv.dueDate ?? inv.invoiceDate;
        const days = Math.floor(
          (asOfDate.getTime() - refDate.getTime()) / 86400000,
        );
        if (days <= 0) bucket.current += outstanding;
        else if (days <= 30) bucket.days1To30 += outstanding;
        else if (days <= 60) bucket.days31To60 += outstanding;
        else if (days <= 90) bucket.days61To90 += outstanding;
        else bucket.days90Plus += outstanding;
        bucket.total += outstanding;
        byCust.set(inv.customerId, bucket);
      }

      const rows = Array.from(byCust.values()).map((b) => ({
        customerCode: b.customerCode,
        customerName: b.customerName,
        current: Number(b.current.toFixed(2)),
        days1To30: Number(b.days1To30.toFixed(2)),
        days31To60: Number(b.days31To60.toFixed(2)),
        days61To90: Number(b.days61To90.toFixed(2)),
        days90Plus: Number(b.days90Plus.toFixed(2)),
        total: Number(b.total.toFixed(2)),
      }));

      return {
        reportType,
        ageingMode: mode,
        baseCurrencyCode,
        asOfDate: asOfDate.toISOString().slice(0, 10),
        rows,
        summary: {
          count: rows.length,
          totalOutstandingBase: Number(
            rows.reduce((s, r) => s + r.total, 0).toFixed(2),
          ),
        },
      };
    }

    // MASTER_LISTING or CREDIT_BALANCE
    const stats = new Map<
      string,
      { invoiced: number; received: number; opening: number; notesNet: number }
    >();
    const ensure = (id: string) => {
      let s = stats.get(id);
      if (!s) {
        s = { invoiced: 0, received: 0, opening: 0, notesNet: 0 };
        stats.set(id, s);
      }
      return s;
    };

    for (const inv of invoices) {
      if (isPostedOrSentInvoice(inv.status)) {
        ensure(inv.customerId).invoiced += Number(inv.totalBase);
      }
    }
    for (const r of receipts) {
      if (r.status === ArReceiptStatus.POSTED) {
        ensure(r.customerId).received += Number(r.amountBase);
      }
    }
    for (const n of notes) {
      if (n.status === 'POSTED') {
        const sign = n.noteType === ArNoteType.DEBIT_NOTE ? 1 : -1;
        ensure(n.customerId).notesNet += sign * Number(n.amountBase);
      }
    }
    for (const ob of openingBalances) {
      if (!ob.customerId) continue;
      const sign = ob.direction === OpeningBalanceDirection.DEBIT ? 1 : -1;
      ensure(ob.customerId).opening += sign * Number(ob.amountBase);
    }

    let rows = customers.map((c) => {
      const s = stats.get(c.id) ?? {
        invoiced: 0,
        received: 0,
        opening: 0,
        notesNet: 0,
      };
      const netBalance = Number(
        (s.opening + s.invoiced + s.notesNet - s.received).toFixed(2),
      );
      return {
        customerCode: c.code,
        customerName: c.name,
        currency: c.defaultCurrency?.code ?? baseCurrencyCode,
        paymentTermsDays: c.paymentTermsDays ?? 0,
        creditLimit: Number(c.creditProfile?.creditLimit ?? 0),
        isOnHold: Boolean(c.creditProfile?.isOnHold),
        totalInvoicedBase: Number(s.invoiced.toFixed(2)),
        totalReceivedBase: Number(s.received.toFixed(2)),
        netBalanceBase: netBalance,
        isActive: c.isActive,
      };
    });

    if (reportType === ArReportType.CREDIT_BALANCE) {
      rows = rows.filter((r) => r.netBalanceBase < -0.005);
    }

    return {
      reportType,
      baseCurrencyCode,
      asOfDate: asOfDate.toISOString().slice(0, 10),
      rows,
      summary: {
        count: rows.length,
        totalBalanceBase: Number(
          rows.reduce((s, r) => s + r.netBalanceBase, 0).toFixed(2),
        ),
      },
    };
  }

  async getApReport(filters: ApReportFilterDto): Promise<{
    reportType: ApReportType;
    ageingMode?: ApAgeingMode;
    baseCurrencyCode: string;
    asOfDate: string;
    rows: Array<Record<string, unknown>>;
    summary: Record<string, number>;
  }> {
    const reportType = filters.reportType ?? ApReportType.MASTER_LISTING;
    const asOfDate = filters.asOfDate
      ? new Date(filters.asOfDate)
      : filters.toDate
        ? new Date(filters.toDate)
        : new Date();
    const fromDate = filters.fromDate ? new Date(filters.fromDate) : undefined;
    const toDate = filters.toDate ? new Date(filters.toDate) : undefined;

    const baseConfig = await this.prisma.accountingConfig.findFirst({
      where: { isActive: true },
      orderBy: { createdAt: 'asc' },
      select: { baseCurrency: { select: { code: true } } },
    });
    const baseCurrencyCode = baseConfig?.baseCurrency?.code ?? 'USD';

    const [vendors, bills, payments, openingBalances] = await Promise.all([
      this.prisma.vendor.findMany({
        where: filters.vendorId ? { id: filters.vendorId } : undefined,
        select: {
          id: true,
          code: true,
          name: true,
          vendorType: true,
          paymentTermsDays: true,
          isActive: true,
          defaultCurrency: { select: { code: true } },
        },
        orderBy: { name: 'asc' },
      }),
      this.prisma.apBill.findMany({
        where: {
          ...(filters.vendorId ? { vendorId: filters.vendorId } : {}),
          ...(filters.currencyId ? { currencyId: filters.currencyId } : {}),
        },
        include: {
          vendor: { select: { id: true, code: true, name: true } },
          currency: { select: { code: true } },
          allocations: {
            where: { status: ApAllocationStatus.ACTIVE },
            select: { allocatedAmount: true, allocatedBillBase: true },
          },
        },
        orderBy: { invoiceDate: 'asc' },
      }),
      this.prisma.apPayment.findMany({
        where: {
          ...(filters.vendorId ? { vendorId: filters.vendorId } : {}),
          ...(filters.currencyId ? { currencyId: filters.currencyId } : {}),
        },
        include: {
          vendor: { select: { id: true, code: true, name: true } },
          currency: { select: { code: true } },
        },
        orderBy: { paymentDate: 'asc' },
      }),
      this.prisma.openingBalance.findMany({
        where: {
          balanceType: OpeningBalanceType.AP,
          status: OpeningBalanceStatus.POSTED,
          ...(filters.vendorId ? { vendorId: filters.vendorId } : {}),
          ...(filters.currencyId ? { currencyId: filters.currencyId } : {}),
        },
        orderBy: { asOfDate: 'asc' },
      }),
    ]);

    const inDateRange = (d: Date) => {
      if (fromDate && d < fromDate) return false;
      if (toDate && d > toDate) return false;
      return true;
    };

    if (reportType === ApReportType.CONSOLIDATED_SOA) {
      const [arSummary, apSummary] = await Promise.all([
        this.getArReport({
          reportType: ArReportType.MASTER_LISTING,
          fromDate: filters.fromDate,
          toDate: filters.toDate,
          asOfDate: filters.asOfDate,
        }),
        this.getApReport({
          ...filters,
          reportType: ApReportType.MASTER_LISTING,
        }),
      ]);
      const rows = [
        ...arSummary.rows.map((r: Record<string, unknown>) => ({
          partyType: 'CUSTOMER (AR)',
          code: r.customerCode,
          name: r.customerName,
          currency: r.currency,
          totalBilledOrInvoicedBase: r.totalInvoicedBase,
          totalSettledBase: r.totalReceivedBase,
          netBalanceBase: r.netBalanceBase,
        })),
        ...apSummary.rows.map((r: Record<string, unknown>) => ({
          partyType: 'VENDOR (AP)',
          code: r.vendorCode,
          name: r.vendorName,
          currency: r.currency,
          totalBilledOrInvoicedBase: r.totalBilledBase,
          totalSettledBase: r.totalPaidBase,
          netBalanceBase: r.netBalanceBase,
        })),
      ];
      const totalAr = Number(
        (arSummary.summary as Record<string, unknown>).totalBalanceBase ?? 0,
      );
      const totalAp = Number(
        (apSummary.summary as Record<string, unknown>).totalBalanceBase ?? 0,
      );
      return {
        reportType,
        baseCurrencyCode,
        asOfDate: asOfDate.toISOString().slice(0, 10),
        rows,
        summary: {
          count: rows.length,
          totalArReceivableBase: totalAr,
          totalApPayableBase: totalAp,
          netPositionBase: Number((totalAr - totalAp).toFixed(2)),
        },
      };
    }

    if (reportType === ApReportType.TRANSACTIONS_LIST) {
      const rows = [
        ...bills
          .filter((b) => inDateRange(b.invoiceDate))
          .map((b) => ({
            docType: 'AP_BILL',
            docNumber: b.billNumber ?? b.vendorInvoiceNumber,
            date: b.invoiceDate.toISOString().slice(0, 10),
            vendorCode: b.vendor.code,
            vendorName: b.vendor.name,
            currency: b.currency.code,
            creditBase: Number(b.totalBase),
            debitBase: 0,
            status: b.status,
          })),
        ...payments
          .filter((p) => inDateRange(p.paymentDate))
          .map((p) => ({
            docType: 'AP_PAYMENT',
            docNumber: p.paymentNumber ?? p.id,
            date: p.paymentDate.toISOString().slice(0, 10),
            vendorCode: p.vendor.code,
            vendorName: p.vendor.name,
            currency: p.currency.code,
            creditBase: 0,
            debitBase: Number(p.amountBase),
            status: p.status,
          })),
      ].sort((a, b) => a.date.localeCompare(b.date));

      return {
        reportType,
        baseCurrencyCode,
        asOfDate: asOfDate.toISOString().slice(0, 10),
        rows,
        summary: {
          count: rows.length,
          totalBilledBase: Number(
            rows.reduce((s, r) => s + r.creditBase, 0).toFixed(2),
          ),
          totalPaidBase: Number(
            rows.reduce((s, r) => s + r.debitBase, 0).toFixed(2),
          ),
        },
      };
    }

    if (
      reportType === ApReportType.DETAILED_LEDGER ||
      reportType === ApReportType.SOA_DAILY_CURRENCY
    ) {
      const vendById = new Map(vendors.map((v) => [v.id, v]));
      const rawEntries: Array<{
        vendorId: string;
        vendorCode: string;
        vendorName: string;
        date: string;
        docType: string;
        docNumber: string;
        currency: string;
        debitTx: number;
        creditTx: number;
        debitBase: number;
        creditBase: number;
      }> = [];

      for (const ob of openingBalances) {
        if (!ob.vendorId || !inDateRange(ob.asOfDate)) continue;
        const v = vendById.get(ob.vendorId);
        const isCr = ob.direction === OpeningBalanceDirection.CREDIT;
        rawEntries.push({
          vendorId: ob.vendorId,
          vendorCode: v?.code ?? '',
          vendorName: v?.name ?? 'Vendor',
          date: ob.asOfDate.toISOString().slice(0, 10),
          docType: 'OPENING_BAL',
          docNumber: ob.entryNumber,
          currency: baseCurrencyCode,
          debitTx: isCr ? 0 : Number(ob.amount),
          creditTx: isCr ? Number(ob.amount) : 0,
          debitBase: isCr ? 0 : Number(ob.amountBase),
          creditBase: isCr ? Number(ob.amountBase) : 0,
        });
      }

      for (const b of bills) {
        if (b.status !== ApBillStatus.POSTED || !inDateRange(b.invoiceDate)) {
          continue;
        }
        rawEntries.push({
          vendorId: b.vendorId,
          vendorCode: b.vendor.code,
          vendorName: b.vendor.name,
          date: b.invoiceDate.toISOString().slice(0, 10),
          docType: 'AP_BILL',
          docNumber: b.billNumber ?? b.vendorInvoiceNumber,
          currency: b.currency.code,
          debitTx: 0,
          creditTx: Number(b.totalAmount),
          debitBase: 0,
          creditBase: Number(b.totalBase),
        });
      }

      for (const p of payments) {
        if (
          p.status !== ApPaymentStatus.POSTED ||
          !inDateRange(p.paymentDate)
        ) {
          continue;
        }
        rawEntries.push({
          vendorId: p.vendorId,
          vendorCode: p.vendor.code,
          vendorName: p.vendor.name,
          date: p.paymentDate.toISOString().slice(0, 10),
          docType: 'AP_PAYMENT',
          docNumber: p.paymentNumber ?? p.id,
          currency: p.currency.code,
          debitTx: Number(p.amount),
          creditTx: 0,
          debitBase: Number(p.amountBase),
          creditBase: 0,
        });
      }

      rawEntries.sort(
        (a, b) =>
          a.vendorName.localeCompare(b.vendorName) ||
          a.date.localeCompare(b.date),
      );
      const runningByVend = new Map<string, number>();
      const rows = rawEntries.map((r) => {
        const nextBal =
          (runningByVend.get(r.vendorId) ?? 0) + r.creditBase - r.debitBase;
        runningByVend.set(r.vendorId, nextBal);
        return { ...r, runningBalanceBase: Number(nextBal.toFixed(2)) };
      });

      return {
        reportType,
        baseCurrencyCode,
        asOfDate: asOfDate.toISOString().slice(0, 10),
        rows,
        summary: {
          count: rows.length,
          totalBilledBase: Number(
            rows.reduce((s, r) => s + r.creditBase, 0).toFixed(2),
          ),
          totalPaidBase: Number(
            rows.reduce((s, r) => s + r.debitBase, 0).toFixed(2),
          ),
        },
      };
    }

    if (reportType === ApReportType.AGE_ANALYSIS) {
      const mode = filters.ageingMode ?? ApAgeingMode.AUDIT;
      const byVend = new Map<
        string,
        {
          vendorCode: string;
          vendorName: string;
          currency: string;
          current: number;
          days1To30: number;
          days31To60: number;
          days61To90: number;
          days90Plus: number;
          total: number;
        }
      >();

      for (const b of bills) {
        if (b.status !== ApBillStatus.POSTED) continue;
        const allocated =
          mode === ApAgeingMode.CURRENCY_CONVERSION
            ? b.allocations.reduce((s, a) => s + Number(a.allocatedBillBase), 0)
            : b.allocations.reduce((s, a) => s + Number(a.allocatedAmount), 0);
        const totalAmt =
          mode === ApAgeingMode.CURRENCY_CONVERSION
            ? Number(b.totalBase)
            : Number(b.totalAmount);
        const outstanding = totalAmt - allocated;
        if (outstanding <= 0.005) continue;

        const key =
          mode === ApAgeingMode.CURRENCY_CONVERSION
            ? b.vendorId
            : `${b.vendorId}:${b.currency.code}`;
        const bucket = byVend.get(key) ?? {
          vendorCode: b.vendor.code,
          vendorName: b.vendor.name,
          currency:
            mode === ApAgeingMode.CURRENCY_CONVERSION
              ? baseCurrencyCode
              : b.currency.code,
          current: 0,
          days1To30: 0,
          days31To60: 0,
          days61To90: 0,
          days90Plus: 0,
          total: 0,
        };
        const refDate = b.dueDate ?? b.invoiceDate;
        const days = Math.floor(
          (asOfDate.getTime() - refDate.getTime()) / 86400000,
        );
        if (days <= 0) bucket.current += outstanding;
        else if (days <= 30) bucket.days1To30 += outstanding;
        else if (days <= 60) bucket.days31To60 += outstanding;
        else if (days <= 90) bucket.days61To90 += outstanding;
        else bucket.days90Plus += outstanding;
        bucket.total += outstanding;
        byVend.set(key, bucket);
      }

      const rows = Array.from(byVend.values()).map((b) => ({
        vendorCode: b.vendorCode,
        vendorName: b.vendorName,
        currency: b.currency,
        current: Number(b.current.toFixed(2)),
        days1To30: Number(b.days1To30.toFixed(2)),
        days31To60: Number(b.days31To60.toFixed(2)),
        days61To90: Number(b.days61To90.toFixed(2)),
        days90Plus: Number(b.days90Plus.toFixed(2)),
        total: Number(b.total.toFixed(2)),
      }));

      return {
        reportType,
        ageingMode: mode,
        baseCurrencyCode,
        asOfDate: asOfDate.toISOString().slice(0, 10),
        rows,
        summary: {
          count: rows.length,
          totalPayableOutstanding: Number(
            rows.reduce((s, r) => s + r.total, 0).toFixed(2),
          ),
        },
      };
    }

    // MASTER_LISTING or DEBIT_BALANCE
    const stats = new Map<
      string,
      { billed: number; paid: number; opening: number }
    >();
    const ensure = (id: string) => {
      let s = stats.get(id);
      if (!s) {
        s = { billed: 0, paid: 0, opening: 0 };
        stats.set(id, s);
      }
      return s;
    };

    for (const b of bills) {
      if (b.status === ApBillStatus.POSTED) {
        ensure(b.vendorId).billed += Number(b.totalBase);
      }
    }
    for (const p of payments) {
      if (p.status === ApPaymentStatus.POSTED) {
        ensure(p.vendorId).paid += Number(p.amountBase);
      }
    }
    for (const ob of openingBalances) {
      if (!ob.vendorId) continue;
      const sign = ob.direction === OpeningBalanceDirection.CREDIT ? 1 : -1;
      ensure(ob.vendorId).opening += sign * Number(ob.amountBase);
    }

    let rows = vendors.map((v) => {
      const s = stats.get(v.id) ?? { billed: 0, paid: 0, opening: 0 };
      const netBalance = Number((s.opening + s.billed - s.paid).toFixed(2));
      return {
        vendorCode: v.code,
        vendorName: v.name,
        vendorType: v.vendorType,
        currency: v.defaultCurrency?.code ?? baseCurrencyCode,
        paymentTermsDays: v.paymentTermsDays ?? 0,
        totalBilledBase: Number(s.billed.toFixed(2)),
        totalPaidBase: Number(s.paid.toFixed(2)),
        netBalanceBase: netBalance,
        isActive: v.isActive,
      };
    });

    if (reportType === ApReportType.DEBIT_BALANCE) {
      rows = rows.filter((r) => r.netBalanceBase < -0.005);
    }

    return {
      reportType,
      baseCurrencyCode,
      asOfDate: asOfDate.toISOString().slice(0, 10),
      rows,
      summary: {
        count: rows.length,
        totalPayableBase: Number(
          rows.reduce((s, r) => s + r.netBalanceBase, 0).toFixed(2),
        ),
      },
    };
  }
}
