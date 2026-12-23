import {
  ConflictException,
  ForbiddenException,
  Injectable,
  NotFoundException,
  Optional,
  UnprocessableEntityException,
} from '@nestjs/common';
import {
  AccountType,
  ApBillStatus,
  ApprovalEntityType,
  JobClosureStatus,
  JournalSourceType,
  Prisma,
} from '@prisma/client';
import { ApprovalWorkflowPolicyService } from '../approvals/approval-workflow-policy.service.js';
import { ApprovalsService } from '../approvals/approvals.service.js';
import { PrismaService } from '../database/prisma.service.js';
import { ExchangeRatesService } from '../exchange-rates/exchange-rates.service.js';
import {
  JournalsService,
  type SystemJournalLineInput,
} from '../journals/journals.service.js';
import type { ApBillFxRateQueryDto } from './dto/ap-bill-fx-rate-query.dto.js';
import type {
  CreateApBillLineDto,
  UpdateApBillLineDto,
} from './dto/ap-bill-line-input.dto.js';
import type { CreateApBillDto } from './dto/create-ap-bill.dto.js';
import type { ListApBillsDto } from './dto/list-ap-bills.dto.js';
import { lockAndValidateJobBudgetAllocations } from './ap-job-budget-allocation.util.js';
import type { PostApBillDto } from './dto/post-ap-bill.dto.js';
import type { UpdateApBillDto } from './dto/update-ap-bill.dto.js';
import type { VoidApBillDto } from './dto/void-ap-bill.dto.js';

interface LockedAccountingConfigRow {
  id: string;
  base_currency_id: string;
  ap_control_account_id: string | null;
  fx_gain_loss_account_id: string | null;
}

interface LockedCalendarRow {
  id: string;
  fiscal_year_id?: string;
  status: string;
  start_date: Date;
  end_date: Date;
}

interface LockedJobRow {
  id: string;
  is_read_only: boolean;
  closure_status: JobClosureStatus;
}

interface LockedVendorRow {
  id: string;
  is_active: boolean;
}

interface LockedApBillRow {
  id: string;
  vendor_id: string;
  vendor_invoice_number: string;
  normalized_invoice_key: string;
  invoice_date: Date;
  due_date: Date | null;
  currency_id: string;
  base_currency_id: string;
  exchange_rate: Prisma.Decimal | string;
  fx_rate_source: string | null;
  fx_original_master_rate: Prisma.Decimal | string | null;
  fx_override_reason: string | null;
  fx_overridden_by_id: string | null;
  fx_overridden_at: Date | null;
  job_id: string | null;
  status: ApBillStatus;
  notes: string | null;
}

interface LockedAccountRow {
  id: string;
  account_type: AccountType;
  is_posting: boolean;
  is_active: boolean;
}

interface LockedTaxTypeRow {
  id: string;
  percentage: Prisma.Decimal | string;
  ledger_account_id: string | null;
  is_active: boolean;
}

interface LockedChargeCodeRow {
  id: string;
  is_active: boolean;
  cost_account_id: string | null;
}

interface PreparedLineData {
  lineNumber: number;
  chargeCodeId: string | null;
  expenseAccountId: string;
  jobId: string | null;
  jobBudgetLineId: string | null;
  description: string;
  quantity: Prisma.Decimal;
  unitPrice: Prisma.Decimal;
  lineAmount: Prisma.Decimal;
  lineBase: Prisma.Decimal;
  taxTypeId: string | null;
  taxPercentageSnapshot: Prisma.Decimal | null;
  taxAccountId: string | null;
  taxAmount: Prisma.Decimal;
  taxBase: Prisma.Decimal;
}

const AP_BILL_INCLUDE = {
  vendor: { select: { id: true, code: true, name: true } },
  currency: { select: { id: true, code: true, decimalPlaces: true } },
  baseCurrency: { select: { id: true, code: true, decimalPlaces: true } },
  job: { select: { id: true, jobNo: true } },
  lines: {
    orderBy: { lineNumber: 'asc' as const },
    include: {
      chargeCode: { select: { id: true, code: true, name: true } },
      expenseAccount: { select: { id: true, accountCode: true, name: true } },
      taxType: { select: { id: true, code: true, name: true, percentage: true } },
      taxAccount: { select: { id: true, accountCode: true, name: true } },
      job: { select: { id: true, jobNo: true } },
      jobBudgetLine: {
        select: {
          id: true,
          chargeCodeId: true,
          vendorId: true,
          currencyId: true,
          budgetCost: true,
        },
      },
    },
  },
  allocations: {
    select: {
      id: true,
      paymentId: true,
      allocatedAmount: true,
      status: true,
    },
  },
} satisfies Prisma.ApBillInclude;

@Injectable()
export class ApBillsService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly approvalsService: ApprovalsService,
    private readonly journalsService: JournalsService,
    private readonly workflowPolicyService: ApprovalWorkflowPolicyService,
    @Optional() private readonly exchangeRatesService?: ExchangeRatesService,
  ) {}

  async previewFxRate(query: ApBillFxRateQueryDto, actorId: string) {
    const invoiceDate = this.parseDateOnly(query.invoiceDate, 'invoiceDate');
    return this.prisma.$transaction(async (tx) => {
      const activeConfig = await this.lockActiveAccountingConfig(tx);
      const byId = await this.lockAndValidateActiveCurrencies(tx, [
        query.currencyId,
        activeConfig.base_currency_id,
      ]);
      const txCur = byId.get(query.currencyId)!;
      const baseCur = byId.get(activeConfig.base_currency_id)!;
      const canOverrideFx = await this.userHasFxOverridePermission(tx, actorId);

      if (query.currencyId === activeConfig.base_currency_id) {
        return {
          currencyId: query.currencyId,
          currencyCode: txCur.code ?? '',
          baseCurrencyId: activeConfig.base_currency_id,
          baseCurrencyCode: baseCur.code ?? 'KWD',
          invoiceDate: invoiceDate.toISOString().slice(0, 10),
          rate: '1.000000',
          fxRateSource: 'SAME_CURRENCY' as const,
          effectiveFrom: null,
          effectiveTo: null,
          rateAvailable: true,
          canOverrideFx,
        };
      }

      const masterRate = this.exchangeRatesService
        ? await this.exchangeRatesService.findEffectiveRateInTx(tx, {
            fromCurrencyId: query.currencyId,
            toCurrencyId: activeConfig.base_currency_id,
            asOf: invoiceDate,
          })
        : null;

      return {
        currencyId: query.currencyId,
        currencyCode: txCur.code ?? '',
        baseCurrencyId: activeConfig.base_currency_id,
        baseCurrencyCode: baseCur.code ?? 'KWD',
        invoiceDate: invoiceDate.toISOString().slice(0, 10),
        rate: masterRate ? new Prisma.Decimal(masterRate.rate).toFixed(6) : null,
        fxRateSource: masterRate ? ('EXCHANGE_RATE_MASTER' as const) : null,
        effectiveFrom: masterRate?.effectiveFrom?.toISOString() ?? null,
        effectiveTo: masterRate?.effectiveTo?.toISOString() ?? null,
        rateAvailable: Boolean(masterRate),
        canOverrideFx,
      };
    });
  }

  async getEligibleJobCosts(params: {
    jobId: string;
    vendorId: string;
    currencyId?: string;
  }) {
    const job = await this.prisma.job.findUnique({
      where: { id: params.jobId },
      select: {
        id: true,
        jobNo: true,
        isReadOnly: true,
        closureStatus: true,
      },
    });
    if (!job) {
      throw new NotFoundException(`Job ${params.jobId} not found`);
    }

    const lines = await this.prisma.jobBudgetLine.findMany({
      where: {
        jobId: params.jobId,
        vendorId: params.vendorId,
        approvalStatus: 'APPROVED',
        deletedAt: null,
        budgetCost: { gt: 0 },
        ...(params.currencyId ? { currencyId: params.currencyId } : {}),
      },
      orderBy: { createdAt: 'asc' },
      select: {
        id: true,
        jobId: true,
        chargeCodeId: true,
        vendorId: true,
        currencyId: true,
        quantity: true,
        unitRate: true,
        budgetCost: true,
        notes: true,
        job: {
          select: {
            id: true,
            jobNo: true,
            closureStatus: true,
            isReadOnly: true,
          },
        },
        chargeCode: {
          select: {
            id: true,
            code: true,
            name: true,
            costAccountId: true,
          },
        },
        vendor: {
          select: {
            id: true,
            code: true,
            name: true,
          },
        },
        currency: {
          select: {
            id: true,
            code: true,
            name: true,
            decimalPlaces: true,
          },
        },
        apBillLines: {
          select: {
            lineAmount: true,
            bill: { select: { status: true } },
          },
        },
      },
    });

    const items = [];
    for (const line of lines) {
      const scale = Math.min(line.currency.decimalPlaces ?? 2, 4);
      const plannedCost = new Prisma.Decimal(line.budgetCost);
      let reservedAmount = new Prisma.Decimal(0);
      let postedAmount = new Prisma.Decimal(0);

      for (const abl of line.apBillLines) {
        const amt = new Prisma.Decimal(abl.lineAmount);
        if (abl.bill.status === ApBillStatus.POSTED) {
          postedAmount = postedAmount.add(amt);
        } else if (
          abl.bill.status === ApBillStatus.DRAFT ||
          abl.bill.status === ApBillStatus.PENDING_APPROVAL ||
          abl.bill.status === ApBillStatus.APPROVED
        ) {
          reservedAmount = reservedAmount.add(amt);
        }
      }

      const remainingRaw = plannedCost.sub(reservedAmount).sub(postedAmount);
      const remainingAmount = remainingRaw.gt(0)
        ? remainingRaw.toDecimalPlaces(scale, Prisma.Decimal.ROUND_HALF_UP)
        : new Prisma.Decimal(0);

      if (remainingAmount.lte(0)) {
        continue;
      }

      items.push({
        id: line.id,
        jobId: line.jobId,
        job: line.job,
        chargeCodeId: line.chargeCodeId,
        chargeCode: line.chargeCode,
        vendorId: line.vendorId,
        vendor: line.vendor,
        currencyId: line.currencyId,
        currency: line.currency,
        quantity: line.quantity.toFixed(4),
        unitRate: line.unitRate.toFixed(4),
        plannedCost: plannedCost.toFixed(scale),
        reservedAmount: reservedAmount.toFixed(scale),
        postedAmount: postedAmount.toFixed(scale),
        remainingAmount: remainingAmount.toFixed(scale),
        notes: line.notes,
      });
    }

    return { data: items };
  }

  async submitDraft(id: string, actorId: string) {
    return this.approvalsService.submitTargetApproval(
      ApprovalEntityType.AP_BILL,
      id,
      actorId,
    );
  }

  async voidDraft(
    id: string,
    dto: VoidApBillDto | undefined,
    actorId: string,
  ) {
    const reason = dto?.reason?.trim() ? dto.reason.trim() : null;

    return this.prisma.$transaction(async (tx) => {
      const bill = await this.lockDraftBillForUpdate(tx, id);
      const voidedAt = new Date();

      const updated = await tx.apBill.update({
        where: { id: bill.id },
        data: {
          status: ApBillStatus.VOIDED,
          updatedById: actorId,
        },
        include: AP_BILL_INCLUDE,
      });

      await this.writeAuditLog(tx, actorId, 'AP_BILL_VOIDED', {
        apBillId: updated.id,
        vendorId: updated.vendorId,
        vendorInvoiceNumber: updated.vendorInvoiceNumber,
        previousStatus: bill.status,
        resultingStatus: ApBillStatus.VOIDED,
        reason,
        voidedAt: voidedAt.toISOString(),
      });

      return updated;
    });
  }

  async postBill(id: string, dto: PostApBillDto, actorId: string) {
    try {
      return await this.prisma.$transaction(async (tx) => {
        // 1. system_settings (shared advisory lock + FOR SHARE)
        await this.workflowPolicyService.readAndSnapshotJournalWorkflowPolicy(tx);

        // 2. accounting_configs (ORDER BY id ASC FOR SHARE)
        const activeConfig = await this.lockActiveAccountingConfig(tx);
        if (!activeConfig.ap_control_account_id) {
          throw new UnprocessableEntityException(
            'Active accounting configuration is missing apControlAccountId',
          );
        }

        // Non-locking pre-read for invoiceDate, vendorId, currencyId, and jobIds
        const preRead = await tx.apBill.findUnique({
          where: { id },
          select: {
            id: true,
            vendorId: true,
            currencyId: true,
            invoiceDate: true,
            jobId: true,
            lines: { select: { jobId: true } },
          },
        });
        if (!preRead) {
          throw new NotFoundException(`AP bill ${id} not found`);
        }

        const postingDate = dto.postingDate
          ? this.parseDateOnly(dto.postingDate, 'postingDate')
          : preRead.invoiceDate;

        // 3. fiscal_years (FOR SHARE) & 4. accounting_periods (FOR SHARE)
        const fyRows = await tx.$queryRaw<LockedCalendarRow[]>`
          SELECT id, status::text AS status, start_date, end_date
          FROM fiscal_years
          WHERE id = ${dto.fiscalYearId}::uuid
          FOR SHARE
        `;
        if (
          fyRows.length === 0 ||
          fyRows[0].status !== 'OPEN' ||
          postingDate < fyRows[0].start_date ||
          postingDate > fyRows[0].end_date
        ) {
          throw new UnprocessableEntityException(
            'Fiscal year must be OPEN and contain postingDate',
          );
        }

        const apRows = await tx.$queryRaw<LockedCalendarRow[]>`
          SELECT id, fiscal_year_id, status::text AS status, start_date, end_date
          FROM accounting_periods
          WHERE id = ${dto.accountingPeriodId}::uuid
          FOR SHARE
        `;
        if (
          apRows.length === 0 ||
          apRows[0].fiscal_year_id !== dto.fiscalYearId ||
          apRows[0].status !== 'OPEN' ||
          postingDate < apRows[0].start_date ||
          postingDate > apRows[0].end_date
        ) {
          throw new UnprocessableEntityException(
            'Accounting period must be OPEN, belong to fiscalYearId, and contain postingDate',
          );
        }

        // 5. currencies (ORDER BY id ASC FOR SHARE) before jobs, vendors, and ap_bills
        await this.lockAndValidateActiveCurrencies(tx, [
          preRead.currencyId,
          activeConfig.base_currency_id,
        ]);

        // 6. jobs (ORDER BY id ASC FOR SHARE)
        const allJobIds = this.collectAndValidateJobIds(
          preRead.jobId,
          preRead.lines.map((l) => l.jobId),
        );
        await this.lockAndValidateJobs(tx, allJobIds);

        // 7. vendors (FOR SHARE)
        await this.lockAndValidateVendor(tx, preRead.vendorId);

        // 8. ap_bills (FOR UPDATE)
        const billRows = await tx.$queryRaw<
          Array<{
            id: string;
            bill_number: string | null;
            vendor_id: string;
            vendor_invoice_number: string;
            invoice_date: Date;
            currency_id: string;
            base_currency_id: string;
            exchange_rate: Prisma.Decimal | string;
            job_id: string | null;
            subtotal_amount: Prisma.Decimal | string;
            tax_amount: Prisma.Decimal | string;
            total_amount: Prisma.Decimal | string;
            subtotal_base: Prisma.Decimal | string;
            tax_base: Prisma.Decimal | string;
            rounding_base: Prisma.Decimal | string;
            total_base: Prisma.Decimal | string;
            status: ApBillStatus;
            journal_entry_id: string | null;
          }>
        >`
          SELECT
            id,
            bill_number,
            vendor_id,
            vendor_invoice_number,
            invoice_date,
            currency_id,
            base_currency_id,
            exchange_rate,
            job_id,
            subtotal_amount,
            tax_amount,
            total_amount,
            subtotal_base,
            tax_base,
            rounding_base,
            total_base,
            status,
            journal_entry_id
          FROM ap_bills
          WHERE id = ${id}::uuid
          FOR UPDATE
        `;
        if (billRows.length === 0) {
          throw new NotFoundException(`AP bill ${id} not found`);
        }
        const bill = billRows[0];
        if (bill.currency_id !== preRead.currencyId) {
          throw new ConflictException(
            `AP bill ${id} currency changed concurrently; please retry`,
          );
        }

        if (bill.status !== ApBillStatus.APPROVED) {
          throw new ConflictException(
            `AP bill ${id} is in status ${bill.status}; only APPROVED bills can be posted`,
          );
        }
        if (bill.journal_entry_id) {
          throw new ConflictException(
            `AP bill ${id} is already posted to journal ${bill.journal_entry_id}`,
          );
        }
        if (bill.base_currency_id !== activeConfig.base_currency_id) {
          throw new UnprocessableEntityException(
            'AP bill baseCurrencyId does not match active accounting configuration',
          );
        }

        const effectivePostingDate = dto.postingDate
          ? postingDate
          : bill.invoice_date;
        if (
          effectivePostingDate < fyRows[0].start_date ||
          effectivePostingDate > fyRows[0].end_date ||
          effectivePostingDate < apRows[0].start_date ||
          effectivePostingDate > apRows[0].end_date
        ) {
          throw new UnprocessableEntityException(
            'Effective postingDate is outside the locked fiscal year or accounting period',
          );
        }

        const exchangeRate = new Prisma.Decimal(bill.exchange_rate);
        await this.validateCurrencyAndRate(tx, {
          currencyId: bill.currency_id,
          baseCurrencyId: bill.base_currency_id,
          exchangeRateInput: exchangeRate.toString(),
        });

        // 8. ap_bill_lines (ORDER BY id ASC FOR SHARE)
        const lines = await tx.$queryRaw<
          Array<{
            id: string;
            line_number: number;
            charge_code_id: string | null;
            expense_account_id: string;
            job_id: string | null;
            description: string;
            line_amount: Prisma.Decimal | string;
            line_base: Prisma.Decimal | string;
            tax_type_id: string | null;
            tax_account_id: string | null;
            tax_amount: Prisma.Decimal | string;
            tax_base: Prisma.Decimal | string;
          }>
        >`
          SELECT
            id,
            line_number,
            charge_code_id,
            expense_account_id,
            job_id,
            description,
            line_amount,
            line_base,
            tax_type_id,
            tax_account_id,
            tax_amount,
            tax_base
          FROM ap_bill_lines
          WHERE bill_id = ${bill.id}::uuid
          ORDER BY id ASC
          FOR SHARE
        `;
        if (lines.length === 0) {
          throw new UnprocessableEntityException(
            `AP bill ${id} must contain at least 1 line before posting`,
          );
        }

        let sumLineAmt = new Prisma.Decimal(0);
        let sumTaxAmt = new Prisma.Decimal(0);
        let sumLineBase = new Prisma.Decimal(0);
        let sumTaxBase = new Prisma.Decimal(0);
        const journalLines: SystemJournalLineInput[] = [];

        for (const line of lines) {
          if (bill.job_id && line.job_id && line.job_id !== bill.job_id) {
            throw new UnprocessableEntityException(
              'AP bill line job_id does not match header job_id',
            );
          }
          const lineAmt = new Prisma.Decimal(line.line_amount);
          const taxAmt = new Prisma.Decimal(line.tax_amount);
          const lineBase = new Prisma.Decimal(line.line_base);
          const taxBase = new Prisma.Decimal(line.tax_base);

          sumLineAmt = sumLineAmt.add(lineAmt);
          sumTaxAmt = sumTaxAmt.add(taxAmt);
          sumLineBase = sumLineBase.add(lineBase);
          sumTaxBase = sumTaxBase.add(taxBase);

          const effectiveJobId = line.job_id ?? bill.job_id;
          journalLines.push({
            accountId: line.expense_account_id,
            description: line.description,
            debitAmount: lineAmt,
            creditAmount: new Prisma.Decimal(0),
            debitBase: lineBase,
            creditBase: new Prisma.Decimal(0),
            jobId: effectiveJobId,
            vendorId: bill.vendor_id,
            chargeCodeId: line.charge_code_id,
          });

          if (taxAmt.gt(0)) {
            if (!line.tax_account_id) {
              throw new UnprocessableEntityException(
                `Line ${line.line_number}: taxAccountId is required when taxAmount > 0`,
              );
            }
            journalLines.push({
              accountId: line.tax_account_id,
              description: `Input Tax - ${line.description}`,
              debitAmount: taxAmt,
              creditAmount: new Prisma.Decimal(0),
              debitBase: taxBase,
              creditBase: new Prisma.Decimal(0),
              jobId: effectiveJobId,
              vendorId: bill.vendor_id,
              taxTypeId: line.tax_type_id,
            });
          }
        }

        const subtotalAmount = new Prisma.Decimal(bill.subtotal_amount);
        const taxAmount = new Prisma.Decimal(bill.tax_amount);
        const totalAmount = new Prisma.Decimal(bill.total_amount);
        const subtotalBase = new Prisma.Decimal(bill.subtotal_base);
        const taxBase = new Prisma.Decimal(bill.tax_base);
        const roundingBase = new Prisma.Decimal(bill.rounding_base);
        const totalBase = new Prisma.Decimal(bill.total_base);

        if (
          !sumLineAmt.eq(subtotalAmount) ||
          !sumTaxAmt.eq(taxAmount) ||
          !subtotalAmount.add(taxAmount).eq(totalAmount) ||
          !sumLineBase.eq(subtotalBase) ||
          !sumTaxBase.eq(taxBase) ||
          !subtotalBase.add(taxBase).add(roundingBase).eq(totalBase) ||
          totalAmount.lte(0) ||
          totalBase.lte(0)
        ) {
          throw new UnprocessableEntityException(
            `AP bill ${id} financial totals are inconsistent with its lines`,
          );
        }

        // Credit AP Control for total bill amount
        journalLines.push({
          accountId: activeConfig.ap_control_account_id,
          description: `AP Control - ${bill.vendor_invoice_number}`,
          debitAmount: new Prisma.Decimal(0),
          creditAmount: totalAmount,
          debitBase: new Prisma.Decimal(0),
          creditBase: totalBase,
          vendorId: bill.vendor_id,
          allowedAccountTypes: [AccountType.LIABILITY],
        });

        // Optional base-only rounding line when roundingBase !== 0
        if (!roundingBase.eq(0)) {
          if (!activeConfig.fx_gain_loss_account_id) {
            throw new UnprocessableEntityException(
              'Base-currency rounding requires fxGainLossAccountId on active accounting configuration',
            );
          }
          journalLines.push({
            accountId: activeConfig.fx_gain_loss_account_id,
            description: `AP Bill base rounding - ${bill.vendor_invoice_number}`,
            debitAmount: new Prisma.Decimal(0),
            creditAmount: new Prisma.Decimal(0),
            debitBase: roundingBase.gt(0) ? roundingBase : new Prisma.Decimal(0),
            creditBase: roundingBase.lt(0)
              ? roundingBase.abs()
              : new Prisma.Decimal(0),
            isRoundingAdjustment: true,
            allowedAccountTypes: [AccountType.REVENUE, AccountType.EXPENSE],
          });
        }

        // 9. Create & post system journal (creates header, locks chart_of_accounts ASC FOR SHARE, inserts lines, allocates ON_POST number, posts)
        const postedJournal = await this.journalsService.createAndPostSystemJournalInTx(
          tx,
          {
            fiscalYearId: dto.fiscalYearId,
            accountingPeriodId: dto.accountingPeriodId,
            entryDate: bill.invoice_date,
            postingDate: effectivePostingDate,
            sourceType: JournalSourceType.AP_BILL,
            sourceEntityId: bill.id,
            sourceEventType: 'POST',
            sourceReference: bill.bill_number ?? bill.vendor_invoice_number,
            currencyId: bill.currency_id,
            baseCurrencyId: bill.base_currency_id,
            exchangeRate,
            description: `AP Bill ${bill.vendor_invoice_number}`,
            fxGainLossAccountId: activeConfig.fx_gain_loss_account_id,
            lines: journalLines,
            locksAlreadyAcquired: true,
          },
          actorId,
        );

        const now = new Date();
        const postedBillNumber =
          bill.bill_number ??
          `APB-${effectivePostingDate.toISOString().slice(0, 7).replace('-', '')}-${bill.id.slice(0, 6).toUpperCase()}`;
        const postedBill = await tx.apBill.update({
          where: { id: bill.id },
          data: {
            billNumber: postedBillNumber,
            status: ApBillStatus.POSTED,
            journalEntryId: postedJournal.id,
            postingDate: effectivePostingDate,
            postedById: actorId,
            postedAt: now,
          },
          include: AP_BILL_INCLUDE,
        });

        await this.writeAuditLog(tx, actorId, 'AP_BILL_POSTED', {
          apBillId: postedBill.id,
          journalEntryId: postedJournal.id,
          journalEntryNumber: postedJournal.entryNumber,
          vendorId: postedBill.vendorId,
          vendorInvoiceNumber: postedBill.vendorInvoiceNumber,
          postingDate: effectivePostingDate.toISOString(),
          totalAmount: totalAmount.toFixed(6),
          totalBase: totalBase.toFixed(6),
        });

        return postedBill;
      });
    } catch (err) {
      this.rethrowDatabaseError(err);
    }
  }

  async createDraft(dto: CreateApBillDto, actorId: string) {
    try {
      return await this.prisma.$transaction(async (tx) => {
        // 1. accounting_configs (FOR SHARE)
        const activeConfig = await this.lockActiveAccountingConfig(tx);

        const invoiceDate = this.parseDateOnly(dto.invoiceDate, 'invoiceDate');
        const dueDate = dto.dueDate
          ? this.parseDateOnly(dto.dueDate, 'dueDate')
          : null;
        if (dueDate && dueDate < invoiceDate) {
          throw new UnprocessableEntityException(
            'dueDate cannot be earlier than invoiceDate',
          );
        }

        // 2. Currency & exchange-rate resolution (locks currencies FOR SHARE)
        const fx = await this.resolveDraftFxRate(tx, {
          currencyId: dto.currencyId,
          baseCurrencyId: activeConfig.base_currency_id,
          invoiceDate,
          requestedExchangeRate: dto.exchangeRate,
          fxOverrideReason: dto.fxOverrideReason,
          actorId,
        });
        const { txDecimalPlaces, baseDecimalPlaces, exchangeRate } = fx;

        // 3. tax_types & charge_codes (ORDER BY id ASC FOR SHARE) before jobs, vendors, and ap_bills
        const lockedTaxTypeMap = await this.lockAndValidateActiveTaxTypes(
          tx,
          dto.lines.map((l) => l.taxTypeId).filter(Boolean) as string[],
        );
        const lockedChargeCodeMap = await this.lockAndValidateActiveChargeCodes(
          tx,
          dto.lines.map((l) => l.chargeCodeId).filter(Boolean) as string[],
        );

        // 4. jobs (ORDER BY id ASC FOR SHARE)
        const headerJobId = dto.jobId ?? null;
        const allJobIds = this.collectAndValidateJobIds(
          headerJobId,
          dto.lines.map((l) => l.jobId ?? null),
        );
        await this.lockAndValidateJobs(tx, allJobIds);

        // 5. vendors (FOR SHARE)
        await this.lockAndValidateVendor(tx, dto.vendorId);

        // Duplicate invoice check (DB partial unique index uq_ap_bills_vendor_invoice_active is final guard)
        const normalizedInvoiceKey = this.normalizeInvoiceNumber(
          dto.vendorInvoiceNumber,
        );
        await this.ensureInvoiceNotReserved(tx, {
          vendorId: dto.vendorId,
          normalizedInvoiceKey,
        });

        // 6. Prepare & validate lines (locks chart_of_accounts ORDER BY id ASC FOR SHARE)
        const preparedLines = await this.prepareAndValidateLines(tx, {
          lines: dto.lines,
          exchangeRate,
          txDecimalPlaces,
          baseDecimalPlaces,
          lockedTaxTypeMap,
          lockedChargeCodeMap,
        });

        await lockAndValidateJobBudgetAllocations(tx, {
          vendorId: dto.vendorId,
          currencyId: dto.currencyId,
          headerJobId,
          lines: preparedLines,
        });

        const totals = this.computeHeaderTotals(
          preparedLines,
          exchangeRate,
          baseDecimalPlaces,
        );

        const created = await tx.apBill.create({
          data: {
            vendorId: dto.vendorId,
            vendorInvoiceNumber: dto.vendorInvoiceNumber.trim(),
            normalizedInvoiceKey,
            invoiceDate,
            dueDate,
            currencyId: dto.currencyId,
            baseCurrencyId: activeConfig.base_currency_id,
            exchangeRate,
            fxRateSource: fx.fxRateSource,
            fxOriginalMasterRate: fx.fxOriginalMasterRate,
            fxOverrideReason: fx.fxOverrideReason,
            fxOverriddenById: fx.fxOverriddenById,
            fxOverriddenAt: fx.fxOverriddenAt,
            jobId: headerJobId,
            subtotalAmount: totals.subtotalAmount,
            taxAmount: totals.taxAmount,
            totalAmount: totals.totalAmount,
            subtotalBase: totals.subtotalBase,
            taxBase: totals.taxBase,
            roundingBase: totals.roundingBase,
            totalBase: totals.totalBase,
            status: ApBillStatus.DRAFT,
            notes: dto.notes ?? null,
            createdById: actorId,
            lines: {
              create: preparedLines,
            },
          },
          include: AP_BILL_INCLUDE,
        });

        await this.writeAuditLog(tx, actorId, 'AP_BILL_DRAFT_CREATED', {
          apBillId: created.id,
          vendorId: created.vendorId,
          vendorInvoiceNumber: created.vendorInvoiceNumber,
          currencyId: created.currencyId,
          exchangeRate: exchangeRate.toFixed(6),
          fxRateSource: fx.fxRateSource,
          totalAmount: totals.totalAmount.toFixed(6),
          totalBase: totals.totalBase.toFixed(6),
          lineCount: preparedLines.length,
        });

        if (fx.didOverride) {
          await this.writeAuditLog(tx, actorId, 'AP_BILL_FX_OVERRIDDEN', {
            apBillId: created.id,
            vendorInvoiceNumber: created.vendorInvoiceNumber,
            currencyId: created.currencyId,
            baseCurrencyId: activeConfig.base_currency_id,
            invoiceDate: invoiceDate.toISOString().slice(0, 10),
            originalMasterRate: fx.fxOriginalMasterRate
              ? fx.fxOriginalMasterRate.toFixed(6)
              : null,
            overriddenRate: exchangeRate.toFixed(6),
            reason: fx.fxOverrideReason,
          });
        }

        return created;
      });
    } catch (err) {
      this.rethrowDatabaseError(err);
    }
  }

  async listBills(query: ListApBillsDto) {
    const page = query.page ?? 1;
    const pageSize = query.pageSize ?? 25;
    const skip = (page - 1) * pageSize;

    const where: Prisma.ApBillWhereInput = {
      ...(query.status ? { status: query.status } : {}),
      ...(query.vendorId ? { vendorId: query.vendorId } : {}),
      ...(query.jobId ? { jobId: query.jobId } : {}),
      ...(query.currencyId ? { currencyId: query.currencyId } : {}),
      ...(query.search
        ? {
            OR: [
              {
                vendorInvoiceNumber: {
                  contains: query.search,
                  mode: 'insensitive',
                },
              },
              {
                billNumber: {
                  contains: query.search,
                  mode: 'insensitive',
                },
              },
            ],
          }
        : {}),
    };

    const [items, total] = await Promise.all([
      this.prisma.apBill.findMany({
        where,
        skip,
        take: pageSize,
        orderBy: [{ createdAt: 'desc' }, { id: 'desc' }],
        include: {
          vendor: { select: { id: true, code: true, name: true } },
          currency: { select: { id: true, code: true, decimalPlaces: true } },
          baseCurrency: { select: { id: true, code: true, decimalPlaces: true } },
          job: { select: { id: true, jobNo: true } },
          allocations: {
            select: {
              id: true,
              paymentId: true,
              allocatedAmount: true,
              status: true,
            },
          },
          _count: { select: { lines: true } },
        },
      }),
      this.prisma.apBill.count({ where }),
    ]);

    return {
      items,
      total,
      page,
      pageSize,
    };
  }

  async getBillById(id: string) {
    const bill = await this.prisma.apBill.findUnique({
      where: { id },
      include: AP_BILL_INCLUDE,
    });
    if (!bill) {
      throw new NotFoundException(`AP bill ${id} not found`);
    }
    return bill;
  }

  async updateDraft(id: string, dto: UpdateApBillDto, actorId: string) {
    try {
      return await this.prisma.$transaction(async (tx) => {
        // 1. accounting_configs (FOR SHARE)
        const activeConfig = await this.lockActiveAccountingConfig(tx);

        // Pre-read for lock order (currencies -> tax_types -> jobs -> vendors -> ap_bills)
        const preRead = await tx.apBill.findUnique({
          where: { id },
          select: {
            id: true,
            vendorId: true,
            currencyId: true,
            jobId: true,
            lines: {
              select: { id: true, jobId: true, taxTypeId: true, chargeCodeId: true },
              orderBy: { lineNumber: 'asc' },
            },
          },
        });
        if (!preRead) {
          throw new NotFoundException(`AP bill ${id} not found`);
        }

        const nextCurrencyPreId = dto.currencyId ?? preRead.currencyId;
        await this.lockAndValidateActiveCurrencies(tx, [
          nextCurrencyPreId,
          activeConfig.base_currency_id,
        ]);

        const preTaxTypeIds = preRead.lines
          .map((l) => l.taxTypeId)
          .filter(Boolean) as string[];
        const lockedTaxTypeMap = await this.lockAndValidateActiveTaxTypes(
          tx,
          preTaxTypeIds,
        );
        const preChargeCodeIds = preRead.lines
          .map((l) => l.chargeCodeId)
          .filter(Boolean) as string[];
        await this.lockAndValidateActiveChargeCodes(tx, preChargeCodeIds);

        const nextHeaderJobId =
          dto.jobId !== undefined ? dto.jobId : preRead.jobId;
        const nextVendorId = dto.vendorId ?? preRead.vendorId;

        const allJobIds = this.collectAndValidateJobIds(
          nextHeaderJobId,
          preRead.lines.map((l) => l.jobId),
        );
        await this.lockAndValidateJobs(tx, allJobIds);
        await this.lockAndValidateVendor(tx, nextVendorId);

        // 2. Lock ap_bills FOR UPDATE and ap_bill_lines FOR UPDATE
        const bill = await this.lockDraftBillForUpdate(tx, id);
        if (dto.currencyId === undefined && bill.currency_id !== preRead.currencyId) {
          throw new ConflictException(
            `AP bill ${id} currency changed concurrently; please retry`,
          );
        }
        const existingLines = await tx.apBillLine.findMany({
          where: { billId: id },
          orderBy: { lineNumber: 'asc' },
        });
        const linesChangedConcurrently =
          existingLines.length !== preRead.lines.length ||
          existingLines.some(
            (l, idx) =>
              (l.taxTypeId ?? null) !== (preRead.lines[idx]?.taxTypeId ?? null) ||
              (l.chargeCodeId ?? null) !== (preRead.lines[idx]?.chargeCodeId ?? null),
          );
        if (linesChangedConcurrently) {
          throw new ConflictException(
            `AP bill ${id} lines or tax types changed concurrently; please retry`,
          );
        }

        const nextCurrencyId = dto.currencyId ?? bill.currency_id;
        const nextInvoiceDate = dto.invoiceDate
          ? this.parseDateOnly(dto.invoiceDate, 'invoiceDate')
          : bill.invoice_date;
        const nextDueDate =
          dto.dueDate !== undefined
            ? dto.dueDate
              ? this.parseDateOnly(dto.dueDate, 'dueDate')
              : null
            : bill.due_date;

        if (nextDueDate && nextDueDate < nextInvoiceDate) {
          throw new UnprocessableEntityException(
            'dueDate cannot be earlier than invoiceDate',
          );
        }

        const fx = await this.resolveDraftFxRate(tx, {
          currencyId: nextCurrencyId,
          baseCurrencyId: activeConfig.base_currency_id,
          invoiceDate: nextInvoiceDate,
          requestedExchangeRate: dto.exchangeRate,
          fxOverrideReason: dto.fxOverrideReason,
          actorId,
          existingBill:
            dto.currencyId === undefined &&
            dto.invoiceDate === undefined &&
            dto.exchangeRate === undefined
              ? bill
              : undefined,
        });
        const { txDecimalPlaces, baseDecimalPlaces, exchangeRate } = fx;

        const nextVendorInvoiceNumber =
          dto.vendorInvoiceNumber !== undefined
            ? dto.vendorInvoiceNumber.trim()
            : bill.vendor_invoice_number;
        const nextNormalizedKey = this.normalizeInvoiceNumber(
          nextVendorInvoiceNumber,
        );

        if (
          nextVendorId !== bill.vendor_id ||
          nextNormalizedKey !== bill.normalized_invoice_key
        ) {
          await this.ensureInvoiceNotReserved(tx, {
            vendorId: nextVendorId,
            normalizedInvoiceKey: nextNormalizedKey,
            excludeBillId: id,
          });
        }

        // Recompute line amounts & bases deterministically when currency or rate changed,
        // preserving each line's snapshotted tax percentage (TAX-05).
        const updatedLines = existingLines.map((line) => {
          const lineAmount = line.quantity
            .mul(line.unitPrice)
            .toDecimalPlaces(txDecimalPlaces, Prisma.Decimal.ROUND_HALF_UP);
          const tt = line.taxTypeId ? lockedTaxTypeMap.get(line.taxTypeId) : null;
          const effectivePct =
            line.taxPercentageSnapshot !== null
              ? new Prisma.Decimal(line.taxPercentageSnapshot)
              : tt
                ? new Prisma.Decimal(tt.percentage)
                : null;
          const taxAmount =
            effectivePct !== null
              ? lineAmount
                  .mul(effectivePct)
                  .div(100)
                  .toDecimalPlaces(txDecimalPlaces, Prisma.Decimal.ROUND_HALF_UP)
              : line.taxAmount.toDecimalPlaces(
                  txDecimalPlaces,
                  Prisma.Decimal.ROUND_HALF_UP,
                );
          const lineBase = lineAmount
            .mul(exchangeRate)
            .toDecimalPlaces(baseDecimalPlaces, Prisma.Decimal.ROUND_HALF_UP);
          const taxBase = taxAmount
            .mul(exchangeRate)
            .toDecimalPlaces(baseDecimalPlaces, Prisma.Decimal.ROUND_HALF_UP);
          return {
            id: line.id,
            lineAmount,
            taxAmount,
            lineBase,
            taxBase,
          };
        });

        await lockAndValidateJobBudgetAllocations(tx, {
          vendorId: nextVendorId,
          currencyId: nextCurrencyId,
          headerJobId: nextHeaderJobId,
          lines: existingLines.map((l, idx) => ({
            jobBudgetLineId: l.jobBudgetLineId ?? null,
            jobId: l.jobId,
            lineAmount: updatedLines[idx].lineAmount,
          })),
          excludeBillId: id,
        });

        for (const l of updatedLines) {
          await tx.apBillLine.update({
            where: { id: l.id },
            data: {
              lineAmount: l.lineAmount,
              taxAmount: l.taxAmount,
              lineBase: l.lineBase,
              taxBase: l.taxBase,
            },
          });
        }

        const totals = this.computeHeaderTotals(
          updatedLines,
          exchangeRate,
          baseDecimalPlaces,
        );

        const updated = await tx.apBill.update({
          where: { id },
          data: {
            vendorId: nextVendorId,
            vendorInvoiceNumber: nextVendorInvoiceNumber,
            normalizedInvoiceKey: nextNormalizedKey,
            invoiceDate: nextInvoiceDate,
            dueDate: nextDueDate,
            currencyId: nextCurrencyId,
            baseCurrencyId: activeConfig.base_currency_id,
            exchangeRate,
            fxRateSource: fx.fxRateSource,
            fxOriginalMasterRate: fx.fxOriginalMasterRate,
            fxOverrideReason: fx.fxOverrideReason,
            fxOverriddenById: fx.fxOverriddenById,
            fxOverriddenAt: fx.fxOverriddenAt,
            jobId: nextHeaderJobId,
            notes: dto.notes !== undefined ? dto.notes : bill.notes,
            subtotalAmount: totals.subtotalAmount,
            taxAmount: totals.taxAmount,
            totalAmount: totals.totalAmount,
            subtotalBase: totals.subtotalBase,
            taxBase: totals.taxBase,
            roundingBase: totals.roundingBase,
            totalBase: totals.totalBase,
            updatedById: actorId,
          },
          include: AP_BILL_INCLUDE,
        });

        await this.writeAuditLog(tx, actorId, 'AP_BILL_DRAFT_UPDATED', {
          apBillId: updated.id,
          vendorId: updated.vendorId,
          vendorInvoiceNumber: updated.vendorInvoiceNumber,
          currencyId: updated.currencyId,
          exchangeRate: exchangeRate.toFixed(6),
          fxRateSource: fx.fxRateSource,
          totalAmount: totals.totalAmount.toFixed(6),
          totalBase: totals.totalBase.toFixed(6),
        });

        if (fx.didOverride) {
          await this.writeAuditLog(tx, actorId, 'AP_BILL_FX_OVERRIDDEN', {
            apBillId: updated.id,
            vendorInvoiceNumber: updated.vendorInvoiceNumber,
            currencyId: updated.currencyId,
            baseCurrencyId: activeConfig.base_currency_id,
            invoiceDate: nextInvoiceDate.toISOString().slice(0, 10),
            originalMasterRate: fx.fxOriginalMasterRate
              ? fx.fxOriginalMasterRate.toFixed(6)
              : null,
            overriddenRate: exchangeRate.toFixed(6),
            reason: fx.fxOverrideReason,
          });
        }

        return updated;
      });
    } catch (err) {
      this.rethrowDatabaseError(err);
    }
  }

  async addLine(billId: string, dto: CreateApBillLineDto, actorId: string) {
    try {
      return await this.prisma.$transaction(async (tx) => {
        const activeConfig = await this.lockActiveAccountingConfig(tx);

        const preRead = await tx.apBill.findUnique({
          where: { id: billId },
          select: { id: true, currencyId: true, jobId: true },
        });
        if (!preRead) {
          throw new NotFoundException(`AP bill ${billId} not found`);
        }

        await this.lockAndValidateActiveCurrencies(tx, [
          preRead.currencyId,
          activeConfig.base_currency_id,
        ]);

        const lockedTaxTypeMap = await this.lockAndValidateActiveTaxTypes(
          tx,
          dto.taxTypeId ? [dto.taxTypeId] : [],
        );
        const lockedChargeCodeMap = await this.lockAndValidateActiveChargeCodes(
          tx,
          dto.chargeCodeId ? [dto.chargeCodeId] : [],
        );

        const allJobIds = this.collectAndValidateJobIds(preRead.jobId, [
          dto.jobId ?? null,
        ]);
        await this.lockAndValidateJobs(tx, allJobIds);

        const bill = await this.lockDraftBillForUpdate(tx, billId);
        if (bill.currency_id !== preRead.currencyId) {
          throw new ConflictException(
            `AP bill ${billId} currency changed concurrently; please retry`,
          );
        }
        const existingLines = await tx.apBillLine.findMany({
          where: { billId },
          orderBy: { lineNumber: 'asc' },
        });

        const { txDecimalPlaces, baseDecimalPlaces, exchangeRate } =
          await this.validateCurrencyAndRate(tx, {
            currencyId: bill.currency_id,
            baseCurrencyId: activeConfig.base_currency_id,
            exchangeRateInput: new Prisma.Decimal(bill.exchange_rate).toString(),
          });

        const nextLineNumber =
          existingLines.length > 0
            ? existingLines[existingLines.length - 1].lineNumber + 1
            : 1;

        const [prepared] = await this.prepareAndValidateLines(tx, {
          lines: [dto],
          exchangeRate,
          txDecimalPlaces,
          baseDecimalPlaces,
          startingLineNumber: nextLineNumber,
          lockedTaxTypeMap,
          lockedChargeCodeMap,
        });

        await lockAndValidateJobBudgetAllocations(tx, {
          vendorId: bill.vendor_id,
          currencyId: bill.currency_id,
          headerJobId: bill.job_id,
          lines: [
            ...existingLines.map((l) => ({
              jobBudgetLineId: l.jobBudgetLineId ?? null,
              jobId: l.jobId,
              lineAmount: new Prisma.Decimal(l.lineAmount),
            })),
            prepared,
          ],
          excludeBillId: billId,
        });

        const createdLine = await tx.apBillLine.create({
          data: {
            billId,
            ...prepared,
          },
        });

        const allLines = [
          ...existingLines.map((l) => ({
            lineAmount: l.lineAmount,
            taxAmount: l.taxAmount,
            lineBase: l.lineBase,
            taxBase: l.taxBase,
          })),
          prepared,
        ];

        const updatedBill = await this.persistHeaderTotals(
          tx,
          billId,
          activeConfig.base_currency_id,
          allLines,
          exchangeRate,
          baseDecimalPlaces,
          actorId,
        );

        await this.writeAuditLog(tx, actorId, 'AP_BILL_LINE_ADDED', {
          apBillId: billId,
          lineId: createdLine.id,
          lineNumber: createdLine.lineNumber,
          lineAmount: prepared.lineAmount.toFixed(6),
          taxAmount: prepared.taxAmount.toFixed(6),
        });

        return updatedBill;
      });
    } catch (err) {
      this.rethrowDatabaseError(err);
    }
  }

  async updateLine(
    billId: string,
    lineId: string,
    dto: UpdateApBillLineDto,
    actorId: string,
  ) {
    try {
      return await this.prisma.$transaction(async (tx) => {
        const activeConfig = await this.lockActiveAccountingConfig(tx);

        const preRead = await tx.apBill.findUnique({
          where: { id: billId },
          select: {
            id: true,
            currencyId: true,
            jobId: true,
            lines: {
              where: { id: lineId },
              select: { id: true, taxTypeId: true, chargeCodeId: true },
            },
          },
        });
        if (!preRead) {
          throw new NotFoundException(`AP bill ${billId} not found`);
        }

        await this.lockAndValidateActiveCurrencies(tx, [
          preRead.currencyId,
          activeConfig.base_currency_id,
        ]);

        const preTargetTaxTypeId = preRead.lines[0]?.taxTypeId ?? null;
        const nextTaxTypePreId =
          dto.taxTypeId !== undefined ? dto.taxTypeId : preTargetTaxTypeId;
        const lockedTaxTypeMap = await this.lockAndValidateActiveTaxTypes(
          tx,
          nextTaxTypePreId ? [nextTaxTypePreId] : [],
        );
        const preTargetChargeCodeId = preRead.lines[0]?.chargeCodeId ?? null;
        const nextChargeCodePreId =
          dto.chargeCodeId !== undefined
            ? dto.chargeCodeId
            : preTargetChargeCodeId;
        const lockedChargeCodeMap = await this.lockAndValidateActiveChargeCodes(
          tx,
          nextChargeCodePreId ? [nextChargeCodePreId] : [],
        );

        if (dto.jobId !== undefined) {
          const allJobIds = this.collectAndValidateJobIds(preRead.jobId, [
            dto.jobId,
          ]);
          await this.lockAndValidateJobs(tx, allJobIds);
        }

        const bill = await this.lockDraftBillForUpdate(tx, billId);
        if (bill.currency_id !== preRead.currencyId) {
          throw new ConflictException(
            `AP bill ${billId} currency changed concurrently; please retry`,
          );
        }
        const existingLines = await tx.apBillLine.findMany({
          where: { billId },
          orderBy: { lineNumber: 'asc' },
        });

        const targetLine = existingLines.find((l) => l.id === lineId);
        if (!targetLine) {
          throw new NotFoundException(
            `AP bill line ${lineId} not found on bill ${billId}`,
          );
        }
        if (
          dto.taxTypeId === undefined &&
          (targetLine.taxTypeId ?? null) !== preTargetTaxTypeId
        ) {
          throw new ConflictException(
            `AP bill line ${lineId} tax type changed concurrently; please retry`,
          );
        }
        if (
          dto.chargeCodeId === undefined &&
          (targetLine.chargeCodeId ?? null) !== preTargetChargeCodeId
        ) {
          throw new ConflictException(
            `AP bill line ${lineId} charge code changed concurrently; please retry`,
          );
        }

        const { txDecimalPlaces, baseDecimalPlaces, exchangeRate } =
          await this.validateCurrencyAndRate(tx, {
            currencyId: bill.currency_id,
            baseCurrencyId: activeConfig.base_currency_id,
            exchangeRateInput: new Prisma.Decimal(bill.exchange_rate).toString(),
          });

        const mergedDto: CreateApBillLineDto = {
          chargeCodeId:
            dto.chargeCodeId !== undefined
              ? (dto.chargeCodeId ?? undefined)
              : (targetLine.chargeCodeId ?? undefined),
          expenseAccountId:
            dto.expenseAccountId !== undefined
              ? dto.expenseAccountId
              : targetLine.expenseAccountId,
          jobId:
            dto.jobId !== undefined
              ? (dto.jobId ?? undefined)
              : (targetLine.jobId ?? undefined),
          jobBudgetLineId:
            dto.jobBudgetLineId !== undefined
              ? dto.jobBudgetLineId
              : (targetLine.jobBudgetLineId ?? null),
          description: dto.description ?? targetLine.description,
          quantity: dto.quantity ?? targetLine.quantity.toString(),
          unitPrice: dto.unitPrice ?? targetLine.unitPrice.toString(),
          taxTypeId:
            dto.taxTypeId !== undefined
              ? (dto.taxTypeId ?? undefined)
              : (targetLine.taxTypeId ?? undefined),
          taxAccountId:
            dto.taxAccountId !== undefined
              ? (dto.taxAccountId ?? undefined)
              : dto.taxTypeId === null ||
                  (dto.taxTypeId !== undefined &&
                    dto.taxTypeId !== targetLine.taxTypeId)
                ? undefined
                : (targetLine.taxAccountId ?? undefined),
        };

        const isSameTaxType =
          dto.taxTypeId === undefined || dto.taxTypeId === targetLine.taxTypeId;
        const preservedPercentageByIndex =
          isSameTaxType && targetLine.taxPercentageSnapshot !== null
            ? new Map<number, Prisma.Decimal>([
                [0, new Prisma.Decimal(targetLine.taxPercentageSnapshot)],
              ])
            : undefined;

        const [prepared] = await this.prepareAndValidateLines(tx, {
          lines: [mergedDto],
          exchangeRate,
          txDecimalPlaces,
          baseDecimalPlaces,
          startingLineNumber: targetLine.lineNumber,
          lockedTaxTypeMap,
          lockedChargeCodeMap,
          preservedPercentageByIndex,
        });

        await lockAndValidateJobBudgetAllocations(tx, {
          vendorId: bill.vendor_id,
          currencyId: bill.currency_id,
          headerJobId: bill.job_id,
          lines: existingLines.map((l) =>
            l.id === lineId
              ? prepared
              : {
                  jobBudgetLineId: l.jobBudgetLineId ?? null,
                  jobId: l.jobId,
                  lineAmount: new Prisma.Decimal(l.lineAmount),
                },
          ),
          excludeBillId: billId,
        });

        await tx.apBillLine.update({
          where: { id: lineId },
          data: {
            chargeCodeId: prepared.chargeCodeId,
            expenseAccountId: prepared.expenseAccountId,
            jobId: prepared.jobId,
            jobBudgetLineId: prepared.jobBudgetLineId,
            description: prepared.description,
            quantity: prepared.quantity,
            unitPrice: prepared.unitPrice,
            lineAmount: prepared.lineAmount,
            lineBase: prepared.lineBase,
            taxTypeId: prepared.taxTypeId,
            taxPercentageSnapshot: prepared.taxPercentageSnapshot,
            taxAccountId: prepared.taxAccountId,
            taxAmount: prepared.taxAmount,
            taxBase: prepared.taxBase,
          },
        });

        const allLines = existingLines.map((l) =>
          l.id === lineId
            ? prepared
            : {
                lineAmount: l.lineAmount,
                taxAmount: l.taxAmount,
                lineBase: l.lineBase,
                taxBase: l.taxBase,
              },
        );

        const updatedBill = await this.persistHeaderTotals(
          tx,
          billId,
          activeConfig.base_currency_id,
          allLines,
          exchangeRate,
          baseDecimalPlaces,
          actorId,
        );

        await this.writeAuditLog(tx, actorId, 'AP_BILL_LINE_UPDATED', {
          apBillId: billId,
          lineId,
          lineAmount: prepared.lineAmount.toFixed(6),
          taxAmount: prepared.taxAmount.toFixed(6),
        });

        return updatedBill;
      });
    } catch (err) {
      this.rethrowDatabaseError(err);
    }
  }

  async deleteLine(billId: string, lineId: string, actorId: string) {
    try {
      return await this.prisma.$transaction(async (tx) => {
        const activeConfig = await this.lockActiveAccountingConfig(tx);
        const preRead = await tx.apBill.findUnique({
          where: { id: billId },
          select: { id: true, currencyId: true },
        });
        if (!preRead) {
          throw new NotFoundException(`AP bill ${billId} not found`);
        }
        await this.lockAndValidateActiveCurrencies(tx, [
          preRead.currencyId,
          activeConfig.base_currency_id,
        ]);
        const bill = await this.lockDraftBillForUpdate(tx, billId);
        if (bill.currency_id !== preRead.currencyId) {
          throw new ConflictException(
            `AP bill ${billId} currency changed concurrently; please retry`,
          );
        }

        const existingLines = await tx.apBillLine.findMany({
          where: { billId },
          orderBy: { lineNumber: 'asc' },
        });
        const targetLine = existingLines.find((l) => l.id === lineId);
        if (!targetLine) {
          throw new NotFoundException(
            `AP bill line ${lineId} not found on bill ${billId}`,
          );
        }
        if (existingLines.length <= 1) {
          throw new UnprocessableEntityException(
            'AP bill must retain at least one line',
          );
        }

        const { baseDecimalPlaces, exchangeRate } =
          await this.validateCurrencyAndRate(tx, {
            currencyId: bill.currency_id,
            baseCurrencyId: activeConfig.base_currency_id,
            exchangeRateInput: new Prisma.Decimal(bill.exchange_rate).toString(),
          });

        await tx.apBillLine.delete({ where: { id: lineId } });

        const remainingLines = existingLines
          .filter((l) => l.id !== lineId)
          .map((l) => ({
            lineAmount: l.lineAmount,
            taxAmount: l.taxAmount,
            lineBase: l.lineBase,
            taxBase: l.taxBase,
          }));

        const updatedBill = await this.persistHeaderTotals(
          tx,
          billId,
          activeConfig.base_currency_id,
          remainingLines,
          exchangeRate,
          baseDecimalPlaces,
          actorId,
        );

        await this.writeAuditLog(tx, actorId, 'AP_BILL_LINE_DELETED', {
          apBillId: billId,
          deletedLineId: lineId,
          deletedLineNumber: targetLine.lineNumber,
        });

        return updatedBill;
      });
    } catch (err) {
      this.rethrowDatabaseError(err);
    }
  }

  private async lockActiveAccountingConfig(
    tx: Prisma.TransactionClient,
  ): Promise<LockedAccountingConfigRow> {
    const rows = await tx.$queryRaw<LockedAccountingConfigRow[]>`
      SELECT id, base_currency_id, ap_control_account_id, fx_gain_loss_account_id
      FROM accounting_configs
      WHERE is_active = true
      ORDER BY id ASC
      FOR SHARE
    `;
    if (rows.length === 0) {
      throw new UnprocessableEntityException(
        'No active accounting configuration found',
      );
    }
    return rows[0];
  }

  private async lockAndValidateActiveCurrencies(
    tx: Prisma.TransactionClient,
    currencyIds: string[],
  ): Promise<
    Map<string, { id: string; code?: string; is_active: boolean; decimal_places: number }>
  > {
    const uniqueIds = Array.from(new Set(currencyIds)).sort((a, b) =>
      a.localeCompare(b),
    );
    const rows = await tx.$queryRaw<
      Array<{ id: string; code?: string; is_active: boolean; decimal_places: number }>
    >`
      SELECT id, code, is_active, decimal_places
      FROM currencies
      WHERE id = ANY(${uniqueIds}::uuid[])
      ORDER BY id ASC
      FOR SHARE
    `;
    const byId = new Map(rows.map((r) => [r.id, r]));
    for (const id of uniqueIds) {
      const row = byId.get(id);
      if (!row || !row.is_active) {
        throw new UnprocessableEntityException(
          `Currency ${id} is missing or inactive`,
        );
      }
    }
    return byId;
  }

  private async userHasFxOverridePermission(
    tx: Prisma.TransactionClient,
    userId: string,
  ): Promise<boolean> {
    const userRoleDelegate = (
      tx as unknown as {
        userRole?: { findFirst: (args: unknown) => Promise<unknown> };
      }
    ).userRole;
    if (!userRoleDelegate?.findFirst) {
      return false;
    }
    const found = await userRoleDelegate.findFirst({
      where: {
        userId,
        role: {
          rolePermissions: {
            some: {
              permission: { name: 'ap_bills.override_fx' },
            },
          },
        },
      },
      select: { id: true },
    });
    return Boolean(found);
  }

  private async resolveDraftFxRate(
    tx: Prisma.TransactionClient,
    params: {
      currencyId: string;
      baseCurrencyId: string;
      invoiceDate: Date;
      requestedExchangeRate?: string;
      fxOverrideReason?: string;
      actorId: string;
      existingBill?: LockedApBillRow;
    },
  ): Promise<{
    txDecimalPlaces: number;
    baseDecimalPlaces: number;
    exchangeRate: Prisma.Decimal;
    fxRateSource: string;
    fxOriginalMasterRate: Prisma.Decimal | null;
    fxOverrideReason: string | null;
    fxOverriddenById: string | null;
    fxOverriddenAt: Date | null;
    didOverride: boolean;
  }> {
    const byId = await this.lockAndValidateActiveCurrencies(tx, [
      params.currencyId,
      params.baseCurrencyId,
    ]);
    const txCur = byId.get(params.currencyId)!;
    const baseCur = byId.get(params.baseCurrencyId)!;

    if (params.currencyId === params.baseCurrencyId) {
      if (params.requestedExchangeRate !== undefined) {
        const reqRate = new Prisma.Decimal(params.requestedExchangeRate);
        if (!reqRate.eq(1)) {
          throw new UnprocessableEntityException(
            'Base-currency AP bill must have exchangeRate = 1',
          );
        }
      }
      if (params.fxOverrideReason && params.fxOverrideReason.trim().length > 0) {
        throw new UnprocessableEntityException(
          'FX override is not allowed for base-currency AP bills',
        );
      }
      return {
        txDecimalPlaces: txCur.decimal_places,
        baseDecimalPlaces: baseCur.decimal_places,
        exchangeRate: new Prisma.Decimal(1),
        fxRateSource: 'SAME_CURRENCY',
        fxOriginalMasterRate: null,
        fxOverrideReason: null,
        fxOverriddenById: null,
        fxOverriddenAt: null,
        didOverride: false,
      };
    }

    // When updating a draft without touching currencyId, invoiceDate, or exchangeRate,
    // preserve the bill's saved FX snapshot.
    if (params.existingBill) {
      return {
        txDecimalPlaces: txCur.decimal_places,
        baseDecimalPlaces: baseCur.decimal_places,
        exchangeRate: new Prisma.Decimal(params.existingBill.exchange_rate),
        fxRateSource:
          params.existingBill.fx_rate_source ?? 'EXCHANGE_RATE_MASTER',
        fxOriginalMasterRate:
          params.existingBill.fx_original_master_rate !== null
            ? new Prisma.Decimal(params.existingBill.fx_original_master_rate)
            : null,
        fxOverrideReason: params.existingBill.fx_override_reason,
        fxOverriddenById: params.existingBill.fx_overridden_by_id,
        fxOverriddenAt: params.existingBill.fx_overridden_at,
        didOverride: false,
      };
    }

    // Legacy fallback only when ExchangeRatesService is not injected (unrelated 4-arg module specs).
    if (!this.exchangeRatesService) {
      const fallbackRate = params.requestedExchangeRate
        ? new Prisma.Decimal(params.requestedExchangeRate)
        : new Prisma.Decimal(1);
      if (fallbackRate.lte(0)) {
        throw new UnprocessableEntityException('exchangeRate must be positive');
      }
      return {
        txDecimalPlaces: txCur.decimal_places,
        baseDecimalPlaces: baseCur.decimal_places,
        exchangeRate: fallbackRate,
        fxRateSource: 'EXCHANGE_RATE_MASTER',
        fxOriginalMasterRate: fallbackRate,
        fxOverrideReason: null,
        fxOverriddenById: null,
        fxOverriddenAt: null,
        didOverride: false,
      };
    }

    const masterRateRecord =
      await this.exchangeRatesService.findEffectiveRateInTx(tx, {
        fromCurrencyId: params.currencyId,
        toCurrencyId: params.baseCurrencyId,
        asOf: params.invoiceDate,
      });
    const masterRate = masterRateRecord
      ? new Prisma.Decimal(masterRateRecord.rate)
      : null;

    if (params.requestedExchangeRate === undefined) {
      if (!masterRate) {
        throw new UnprocessableEntityException(
          `No effective exchange rate found for currency ${txCur.code ?? params.currencyId} on ${params.invoiceDate.toISOString().slice(0, 10)}`,
        );
      }
      return {
        txDecimalPlaces: txCur.decimal_places,
        baseDecimalPlaces: baseCur.decimal_places,
        exchangeRate: masterRate,
        fxRateSource: 'EXCHANGE_RATE_MASTER',
        fxOriginalMasterRate: masterRate,
        fxOverrideReason: null,
        fxOverriddenById: null,
        fxOverriddenAt: null,
        didOverride: false,
      };
    }

    const requestedRate = new Prisma.Decimal(params.requestedExchangeRate);
    if (requestedRate.lte(0)) {
      throw new UnprocessableEntityException('exchangeRate must be positive');
    }

    if (masterRate && requestedRate.eq(masterRate)) {
      return {
        txDecimalPlaces: txCur.decimal_places,
        baseDecimalPlaces: baseCur.decimal_places,
        exchangeRate: masterRate,
        fxRateSource: 'EXCHANGE_RATE_MASTER',
        fxOriginalMasterRate: masterRate,
        fxOverrideReason: null,
        fxOverriddenById: null,
        fxOverriddenAt: null,
        didOverride: false,
      };
    }

    // When no Master Exchange Rate exists, allow ordinary AP create/update users
    // to enter a transaction-level rate directly without ap_bills.override_fx.
    if (!masterRate) {
      return {
        txDecimalPlaces: txCur.decimal_places,
        baseDecimalPlaces: baseCur.decimal_places,
        exchangeRate: requestedRate,
        fxRateSource: 'MANUAL',
        fxOriginalMasterRate: null,
        fxOverrideReason: null,
        fxOverriddenById: null,
        fxOverriddenAt: null,
        didOverride: false,
      };
    }

    const hasOverridePerm = await this.userHasFxOverridePermission(
      tx,
      params.actorId,
    );
    if (!hasOverridePerm) {
      throw new ForbiddenException(
        'Insufficient permissions to override FX rate (requires ap_bills.override_fx)',
      );
    }

    const trimmedReason = params.fxOverrideReason?.trim() || null;

    return {
      txDecimalPlaces: txCur.decimal_places,
      baseDecimalPlaces: baseCur.decimal_places,
      exchangeRate: requestedRate,
      fxRateSource: 'MANUAL_OVERRIDE',
      fxOriginalMasterRate: masterRate,
      fxOverrideReason: trimmedReason,
      fxOverriddenById: params.actorId,
      fxOverriddenAt: new Date(),
      didOverride: true,
    };
  }

  private async validateCurrencyAndRate(
    tx: Prisma.TransactionClient,
    params: {
      currencyId: string;
      baseCurrencyId: string;
      exchangeRateInput?: string;
    },
  ): Promise<{
    txDecimalPlaces: number;
    baseDecimalPlaces: number;
    exchangeRate: Prisma.Decimal;
  }> {
    const byId = await this.lockAndValidateActiveCurrencies(tx, [
      params.currencyId,
      params.baseCurrencyId,
    ]);
    const txCur = byId.get(params.currencyId)!;
    const baseCur = byId.get(params.baseCurrencyId)!;

    const exchangeRate = params.exchangeRateInput
      ? new Prisma.Decimal(params.exchangeRateInput)
      : new Prisma.Decimal(1);

    if (exchangeRate.lte(0)) {
      throw new UnprocessableEntityException('exchangeRate must be positive');
    }

    if (params.currencyId === params.baseCurrencyId && !exchangeRate.eq(1)) {
      throw new UnprocessableEntityException(
        'Base-currency AP bill must have exchangeRate = 1',
      );
    }

    return {
      txDecimalPlaces: txCur.decimal_places,
      baseDecimalPlaces: baseCur.decimal_places,
      exchangeRate,
    };
  }

  private async lockAndValidateVendor(
    tx: Prisma.TransactionClient,
    vendorId: string,
  ): Promise<void> {
    const rows = await tx.$queryRaw<LockedVendorRow[]>`
      SELECT id, is_active
      FROM vendors
      WHERE id = ${vendorId}::uuid
      FOR SHARE
    `;
    if (rows.length === 0 || !rows[0].is_active) {
      throw new UnprocessableEntityException(
        `Vendor ${vendorId} is missing or inactive`,
      );
    }
  }

  private collectAndValidateJobIds(
    headerJobId: string | null,
    lineJobIds: Array<string | null>,
  ): string[] {
    const unique = new Set<string>();
    if (headerJobId) {
      unique.add(headerJobId);
    }
    for (const lineJobId of lineJobIds) {
      if (lineJobId) {
        if (headerJobId && lineJobId !== headerJobId) {
          throw new UnprocessableEntityException(
            'Line jobId must match header jobId when header jobId is specified',
          );
        }
        unique.add(lineJobId);
      }
    }
    return Array.from(unique).sort((a, b) => a.localeCompare(b));
  }

  private async lockAndValidateJobs(
    tx: Prisma.TransactionClient,
    sortedJobIds: string[],
  ): Promise<void> {
    if (sortedJobIds.length === 0) {
      return;
    }
    const rows = await tx.$queryRaw<LockedJobRow[]>`
      SELECT id, is_read_only, closure_status
      FROM jobs
      WHERE id = ANY(${sortedJobIds}::uuid[])
      ORDER BY id ASC
      FOR SHARE
    `;
    if (rows.length !== sortedJobIds.length) {
      throw new UnprocessableEntityException(
        'One or more referenced jobs do not exist',
      );
    }
    for (const job of rows) {
      if (job.is_read_only || job.closure_status === JobClosureStatus.CLOSED) {
        throw new ConflictException(
          `Job ${job.id} is closed or read-only and cannot be linked to an AP bill`,
        );
      }
    }
  }

  private async lockDraftBillForUpdate(
    tx: Prisma.TransactionClient,
    billId: string,
  ): Promise<LockedApBillRow> {
    const rows = await tx.$queryRaw<LockedApBillRow[]>`
      SELECT
        id,
        vendor_id,
        vendor_invoice_number,
        normalized_invoice_key,
        invoice_date,
        due_date,
        currency_id,
        base_currency_id,
        exchange_rate,
        fx_rate_source,
        fx_original_master_rate,
        fx_override_reason,
        fx_overridden_by_id,
        fx_overridden_at,
        job_id,
        status,
        notes
      FROM ap_bills
      WHERE id = ${billId}::uuid
      FOR UPDATE
    `;
    if (rows.length === 0) {
      throw new NotFoundException(`AP bill ${billId} not found`);
    }
    const bill = rows[0];
    if (bill.status !== ApBillStatus.DRAFT) {
      throw new ConflictException(
        `AP bill ${billId} is in status ${bill.status}; only DRAFT bills can be modified`,
      );
    }
    return bill;
  }

  private async ensureInvoiceNotReserved(
    tx: Prisma.TransactionClient,
    params: {
      vendorId: string;
      normalizedInvoiceKey: string;
      excludeBillId?: string;
    },
  ): Promise<void> {
    const existing = await tx.apBill.findFirst({
      where: {
        vendorId: params.vendorId,
        normalizedInvoiceKey: params.normalizedInvoiceKey,
        status: { not: ApBillStatus.VOIDED },
        ...(params.excludeBillId ? { id: { not: params.excludeBillId } } : {}),
      },
      select: { id: true, status: true },
    });
    if (existing) {
      throw new ConflictException(
        'Vendor invoice number is already reserved for this vendor',
      );
    }
  }

  private async lockAndValidateActiveTaxTypes(
    tx: Prisma.TransactionClient,
    taxTypeIds: string[],
  ): Promise<Map<string, LockedTaxTypeRow>> {
    const uniqueIds = Array.from(new Set(taxTypeIds)).sort((a, b) =>
      a.localeCompare(b),
    );
    const byId = new Map<string, LockedTaxTypeRow>();
    if (uniqueIds.length === 0) {
      return byId;
    }

    const rows = await tx.$queryRaw<LockedTaxTypeRow[]>`
      SELECT id, percentage, ledger_account_id, is_active
      FROM tax_types
      WHERE id = ANY(${uniqueIds}::uuid[])
      ORDER BY id ASC
      FOR SHARE
    `;
    for (const row of rows) {
      byId.set(row.id, row);
    }
    for (const id of uniqueIds) {
      const row = byId.get(id);
      if (!row || !row.is_active) {
        throw new UnprocessableEntityException(
          `taxType ${id} is missing or inactive`,
        );
      }
    }
    return byId;
  }

  private async lockAndValidateActiveChargeCodes(
    tx: Prisma.TransactionClient,
    chargeCodeIds: string[],
  ): Promise<Map<string, LockedChargeCodeRow>> {
    const uniqueIds = Array.from(new Set(chargeCodeIds)).sort((a, b) =>
      a.localeCompare(b),
    );
    const byId = new Map<string, LockedChargeCodeRow>();
    if (uniqueIds.length === 0) {
      return byId;
    }

    const rows = await tx.$queryRaw<LockedChargeCodeRow[]>`
      SELECT id, is_active, cost_account_id
      FROM charge_codes
      WHERE id = ANY(${uniqueIds}::uuid[])
      ORDER BY id ASC
      FOR SHARE
    `;
    for (const row of rows) {
      byId.set(row.id, row);
    }
    for (const id of uniqueIds) {
      const row = byId.get(id);
      if (!row || !row.is_active) {
        throw new UnprocessableEntityException(
          `chargeCode ${id} is missing or inactive`,
        );
      }
    }
    return byId;
  }

  private async prepareAndValidateLines(
    tx: Prisma.TransactionClient,
    params: {
      lines: CreateApBillLineDto[];
      exchangeRate: Prisma.Decimal;
      txDecimalPlaces: number;
      baseDecimalPlaces: number;
      startingLineNumber?: number;
      lockedTaxTypeMap?: Map<string, LockedTaxTypeRow>;
      lockedChargeCodeMap?: Map<string, LockedChargeCodeRow>;
      preservedPercentageByIndex?: Map<number, Prisma.Decimal>;
    },
  ): Promise<PreparedLineData[]> {
    const chargeCodeIds = Array.from(
      new Set(
        params.lines.map((l) => l.chargeCodeId).filter(Boolean) as string[],
      ),
    );
    const taxTypeIds = Array.from(
      new Set(params.lines.map((l) => l.taxTypeId).filter(Boolean) as string[]),
    );

    const chargeCodeMap =
      params.lockedChargeCodeMap ??
      (await this.lockAndValidateActiveChargeCodes(tx, chargeCodeIds));
    const taxTypeMap =
      params.lockedTaxTypeMap ??
      (await this.lockAndValidateActiveTaxTypes(tx, taxTypeIds));

    const expenseAccountIds: string[] = [];
    const taxAccountIds: string[] = [];
    const prepared: PreparedLineData[] = [];

    const startNo = params.startingLineNumber ?? 1;
    for (let i = 0; i < params.lines.length; i += 1) {
      const line = params.lines[i];
      const quantity = new Prisma.Decimal(line.quantity);
      const unitPrice = new Prisma.Decimal(line.unitPrice);

      if (quantity.lte(0)) {
        throw new UnprocessableEntityException(
          `Line ${startNo + i}: quantity must be positive`,
        );
      }
      if (unitPrice.lt(0)) {
        throw new UnprocessableEntityException(
          `Line ${startNo + i}: unitPrice cannot be negative`,
        );
      }

      const lineAmount = quantity
        .mul(unitPrice)
        .toDecimalPlaces(params.txDecimalPlaces, Prisma.Decimal.ROUND_HALF_UP);
      if (lineAmount.lte(0)) {
        throw new UnprocessableEntityException(
          `Line ${startNo + i}: lineAmount must be positive`,
        );
      }

      let resolvedExpenseAccountId = line.expenseAccountId ?? null;
      if (line.chargeCodeId) {
        const cc = chargeCodeMap.get(line.chargeCodeId);
        if (!cc || !cc.is_active) {
          throw new UnprocessableEntityException(
            `Line ${startNo + i}: chargeCode ${line.chargeCodeId} is missing or inactive`,
          );
        }
        if (!resolvedExpenseAccountId) {
          resolvedExpenseAccountId = cc.cost_account_id;
        }
      }
      if (!resolvedExpenseAccountId) {
        throw new UnprocessableEntityException(
          `Line ${startNo + i}: expenseAccountId is required`,
        );
      }
      expenseAccountIds.push(resolvedExpenseAccountId);

      let taxAmount = new Prisma.Decimal(0);
      let taxPercentageSnapshot: Prisma.Decimal | null = null;
      let resolvedTaxAccountId: string | null = null;
      if (line.taxTypeId) {
        const tt = taxTypeMap.get(line.taxTypeId);
        if (!tt || !tt.is_active) {
          throw new UnprocessableEntityException(
            `Line ${startNo + i}: taxType ${line.taxTypeId} is missing or inactive`,
          );
        }
        const effectivePct =
          params.preservedPercentageByIndex?.get(i) ??
          new Prisma.Decimal(tt.percentage);
        taxPercentageSnapshot = effectivePct;
        taxAmount = lineAmount
          .mul(effectivePct)
          .div(100)
          .toDecimalPlaces(
            params.txDecimalPlaces,
            Prisma.Decimal.ROUND_HALF_UP,
          );
        if (taxAmount.gt(0)) {
          resolvedTaxAccountId = line.taxAccountId ?? tt.ledger_account_id;
          if (!resolvedTaxAccountId) {
            throw new UnprocessableEntityException(
              `Line ${startNo + i}: taxAccountId is required when taxAmount > 0`,
            );
          }
          taxAccountIds.push(resolvedTaxAccountId);
        }
      } else if (line.taxAccountId) {
        throw new UnprocessableEntityException(
          `Line ${startNo + i}: taxAccountId cannot be specified without taxTypeId`,
        );
      }

      const lineBase = lineAmount
        .mul(params.exchangeRate)
        .toDecimalPlaces(
          params.baseDecimalPlaces,
          Prisma.Decimal.ROUND_HALF_UP,
        );
      const taxBase = taxAmount
        .mul(params.exchangeRate)
        .toDecimalPlaces(
          params.baseDecimalPlaces,
          Prisma.Decimal.ROUND_HALF_UP,
        );

      prepared.push({
        lineNumber: startNo + i,
        chargeCodeId: line.chargeCodeId ?? null,
        expenseAccountId: resolvedExpenseAccountId,
        jobId: line.jobId ?? null,
        jobBudgetLineId: line.jobBudgetLineId ?? null,
        description: line.description.trim(),
        quantity,
        unitPrice,
        lineAmount,
        lineBase,
        taxTypeId: line.taxTypeId ?? null,
        taxPercentageSnapshot,
        taxAccountId: resolvedTaxAccountId,
        taxAmount,
        taxBase,
      });
    }

    await this.lockAndValidateBillAccounts(
      tx,
      expenseAccountIds,
      taxAccountIds,
    );

    return prepared;
  }

  private async lockAndValidateBillAccounts(
    tx: Prisma.TransactionClient,
    expenseAccountIds: string[],
    taxAccountIds: string[],
  ): Promise<void> {
    const allIds = Array.from(
      new Set([...expenseAccountIds, ...taxAccountIds]),
    ).sort((a, b) => a.localeCompare(b));

    if (allIds.length === 0) {
      return;
    }

    const rows = await tx.$queryRaw<LockedAccountRow[]>`
      SELECT id, account_type, is_posting, is_active
      FROM chart_of_accounts
      WHERE id = ANY(${allIds}::uuid[])
      ORDER BY id ASC
      FOR SHARE
    `;
    const accountMap = new Map(rows.map((r) => [r.id, r]));

    for (const id of expenseAccountIds) {
      const acc = accountMap.get(id);
      if (
        !acc ||
        !acc.is_active ||
        !acc.is_posting ||
        (acc.account_type !== AccountType.EXPENSE &&
          acc.account_type !== AccountType.ASSET)
      ) {
        throw new UnprocessableEntityException(
          `Expense account ${id} must be an active posting EXPENSE or ASSET account`,
        );
      }
    }

    for (const id of taxAccountIds) {
      const acc = accountMap.get(id);
      if (
        !acc ||
        !acc.is_active ||
        !acc.is_posting ||
        (acc.account_type !== AccountType.ASSET &&
          acc.account_type !== AccountType.EXPENSE)
      ) {
        throw new UnprocessableEntityException(
          `Input tax account ${id} must be an active posting ASSET or EXPENSE account`,
        );
      }
    }
  }

  private computeHeaderTotals(
    lines: Array<{
      lineAmount: Prisma.Decimal;
      taxAmount: Prisma.Decimal;
      lineBase: Prisma.Decimal;
      taxBase: Prisma.Decimal;
    }>,
    exchangeRate: Prisma.Decimal,
    baseDecimalPlaces: number,
  ) {
    let subtotalAmount = new Prisma.Decimal(0);
    let taxAmount = new Prisma.Decimal(0);
    let subtotalBase = new Prisma.Decimal(0);
    let taxBase = new Prisma.Decimal(0);

    for (const l of lines) {
      subtotalAmount = subtotalAmount.add(l.lineAmount);
      taxAmount = taxAmount.add(l.taxAmount);
      subtotalBase = subtotalBase.add(l.lineBase);
      taxBase = taxBase.add(l.taxBase);
    }

    const totalAmount = subtotalAmount.add(taxAmount);
    const totalBase = totalAmount
      .mul(exchangeRate)
      .toDecimalPlaces(baseDecimalPlaces, Prisma.Decimal.ROUND_HALF_UP);
    const roundingBase = totalBase.sub(subtotalBase.add(taxBase));

    return {
      subtotalAmount,
      taxAmount,
      totalAmount,
      subtotalBase,
      taxBase,
      roundingBase,
      totalBase,
    };
  }

  private async persistHeaderTotals(
    tx: Prisma.TransactionClient,
    billId: string,
    baseCurrencyId: string,
    lines: Array<{
      lineAmount: Prisma.Decimal;
      taxAmount: Prisma.Decimal;
      lineBase: Prisma.Decimal;
      taxBase: Prisma.Decimal;
    }>,
    exchangeRate: Prisma.Decimal,
    baseDecimalPlaces: number,
    actorId: string,
  ) {
    const totals = this.computeHeaderTotals(
      lines,
      exchangeRate,
      baseDecimalPlaces,
    );
    return tx.apBill.update({
      where: { id: billId },
      data: {
        baseCurrencyId,
        subtotalAmount: totals.subtotalAmount,
        taxAmount: totals.taxAmount,
        totalAmount: totals.totalAmount,
        subtotalBase: totals.subtotalBase,
        taxBase: totals.taxBase,
        roundingBase: totals.roundingBase,
        totalBase: totals.totalBase,
        updatedById: actorId,
      },
      include: AP_BILL_INCLUDE,
    });
  }

  private normalizeInvoiceNumber(raw: string): string {
    return raw.trim().toUpperCase();
  }

  private parseDateOnly(raw: string, fieldName: string): Date {
    const parsed = new Date(raw);
    if (Number.isNaN(parsed.getTime())) {
      throw new UnprocessableEntityException(`Invalid ${fieldName}`);
    }
    return new Date(
      Date.UTC(
        parsed.getUTCFullYear(),
        parsed.getUTCMonth(),
        parsed.getUTCDate(),
      ),
    );
  }

  private async writeAuditLog(
    tx: Prisma.TransactionClient,
    actorId: string,
    action: string,
    payload: Record<string, unknown>,
  ): Promise<void> {
    await tx.auditLog.create({
      data: {
        userId: actorId,
        module: 'AP_BILLS',
        action,
        description: JSON.stringify({
          ...payload,
          timestamp: new Date().toISOString(),
        }),
      },
    });
  }

  private rethrowDatabaseError(err: unknown): never {
    if (err instanceof Prisma.PrismaClientKnownRequestError) {
      if (err.code === 'P2002') {
        throw new ConflictException(
          'Vendor invoice number is already reserved for this vendor',
        );
      }
      if (err.code === 'P2003') {
        throw new UnprocessableEntityException(
          'Invalid foreign key reference in AP bill',
        );
      }
    }
    if (
      err instanceof Prisma.PrismaClientUnknownRequestError &&
      err.message.includes('23514')
    ) {
      throw new UnprocessableEntityException(
        'AP bill rejected by database integrity constraint',
      );
    }
    throw err;
  }
}
