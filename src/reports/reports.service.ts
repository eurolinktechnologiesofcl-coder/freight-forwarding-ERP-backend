import { Injectable } from '@nestjs/common';
import {
  AccountType,
  ApAllocationStatus,
  ApBillStatus,
  ApPaymentStatus,
  ApprovalRequestStatus,
  ArAllocationStatus,
  ArInvoiceStatus,
  ArReceiptStatus,
  EnquiryStatus,
  JobAccrualStatus,
  JobArBillingStatus,
  JobClosureStatus,
  JobOperationalStatus,
  JournalEntryStatus,
  QuotationStatus,
} from '@prisma/client';
import { PrismaService } from '../database/prisma.service.js';
import type {
  AnalyticsFilterDto,
  FinancialReportFilterDto,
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

    const [
      config,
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

    const inflows = receipts.map((r) => ({
      id: r.id,
      reference: r.receiptNumber ?? r.id.slice(0, 8),
      date: r.receiptDate.toISOString().slice(0, 10),
      partyName: r.customer.name,
      paymentMethod: r.paymentMethod,
      currencyCode: r.currency.code,
      amount: Number(r.amount),
      amountBase: Number(r.amountBase),
    }));

    const outflows = payments.map((p) => ({
      id: p.id,
      reference: p.paymentNumber ?? p.id.slice(0, 8),
      date: p.paymentDate.toISOString().slice(0, 10),
      partyName: p.vendor.name,
      paymentMethod: p.paymentMethod,
      currencyCode: p.currency.code,
      amount: Number(p.amount),
      amountBase: Number(p.amountBase),
    }));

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
}
