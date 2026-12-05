import {
  ConflictException,
  ForbiddenException,
  Injectable,
  NotFoundException,
  UnprocessableEntityException,
} from '@nestjs/common';
import {
  AccountType,
  ApprovalActionType,
  ApprovalEntityType,
  ApprovalRequestStatus,
  ApprovalStepStatus,
  JournalEntryStatus,
  JournalSourceType,
  Prisma,
} from '@prisma/client';
import { ApprovalWorkflowPolicyService } from '../approvals/approval-workflow-policy.service.js';
import { ApprovalsService } from '../approvals/approvals.service.js';
import { PrismaService } from '../database/prisma.service.js';
import type { CreateJournalDto, JournalLineInputDto } from './dto/create-journal.dto.js';
import type { ListJournalsDto } from './dto/list-journals.dto.js';
import type { PostJournalDto } from './dto/post-journal.dto.js';
import type { ReverseJournalDto } from './dto/reverse-journal.dto.js';
import type { UpdateJournalDto } from './dto/update-journal.dto.js';
import type { VoidJournalDto } from './dto/void-journal.dto.js';

interface LockedAccountingConfigRow {
  id: string;
  base_currency_id: string;
  fx_gain_loss_account_id: string | null;
}

interface LockedFiscalYearRow {
  id: string;
  status: string;
  start_date: Date;
  end_date: Date;
}

interface LockedAccountingPeriodRow {
  id: string;
  fiscal_year_id: string;
  status: string;
  start_date: Date;
  end_date: Date;
}

interface LockedJournalHeaderRow {
  id: string;
  entry_number: string | null;
  entry_date: Date;
  posting_date: Date | null;
  fiscal_year_id: string;
  accounting_period_id: string;
  branch_id: string | null;
  source_type: JournalSourceType;
  currency_id: string;
  base_currency_id: string;
  exchange_rate: Prisma.Decimal | string;
  exchange_rate_id: string | null;
  is_manual_rate_override: boolean;
  description: string;
  status: JournalEntryStatus;
  total_debit_base: Prisma.Decimal | string;
  total_credit_base: Prisma.Decimal | string;
  reversed_entry_id: string | null;
  reversal_reason: string | null;
  created_by_id: string;
}

interface LockedAccountRow {
  id: string;
  account_type: AccountType;
  is_posting: boolean;
  is_active: boolean;
}

interface LockedLineRow {
  id: string;
  line_number: number;
  account_id: string;
  description: string | null;
  debit_amount: Prisma.Decimal | string;
  credit_amount: Prisma.Decimal | string;
  debit_base: Prisma.Decimal | string;
  credit_base: Prisma.Decimal | string;
  is_rounding_adjustment: boolean;
  is_fx_settlement_line?: boolean;
  job_id: string | null;
  customer_id: string | null;
  vendor_id: string | null;
  tax_type_id: string | null;
  charge_code_id: string | null;
  reversed_line_id?: string | null;
}

const JOURNAL_INCLUDE = {
  lines: { orderBy: { lineNumber: 'asc' as const } },
  approvalRequests: {
    orderBy: { createdAt: 'desc' as const },
    include: {
      steps: { orderBy: { stepOrder: 'asc' as const } },
      actions: { orderBy: [{ createdAt: 'asc' as const }, { stepOrder: 'asc' as const }] },
    },
  },
};

export interface SystemJournalLineInput {
  accountId: string;
  description?: string | null;
  debitAmount: Prisma.Decimal;
  creditAmount: Prisma.Decimal;
  debitBase: Prisma.Decimal;
  creditBase: Prisma.Decimal;
  isRoundingAdjustment?: boolean;
  isFxSettlementLine?: boolean;
  jobId?: string | null;
  customerId?: string | null;
  vendorId?: string | null;
  taxTypeId?: string | null;
  chargeCodeId?: string | null;
  allowedAccountTypes?: AccountType[];
}

export interface CreateAndPostSystemJournalParams {
  fiscalYearId: string;
  accountingPeriodId: string;
  entryDate: Date;
  postingDate: Date;
  sourceType: JournalSourceType;
  sourceEntityId: string;
  sourceEventType: string;
  sourceReference?: string | null;
  currencyId: string;
  baseCurrencyId: string;
  exchangeRate: Prisma.Decimal;
  description: string;
  fxGainLossAccountId: string | null;
  lines: SystemJournalLineInput[];
  locksAlreadyAcquired: true;
}

@Injectable()
export class JournalsService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly workflowPolicyService: ApprovalWorkflowPolicyService,
    private readonly approvalsService: ApprovalsService,
  ) {}

  /**
   * Creates and posts a system-generated journal inside the caller's existing transaction.
   * Caller MUST have already acquired system_settings, accounting_configs, fiscal_years,
   * accounting_periods, and source-entity locks in canonical order.
   */
  async createAndPostSystemJournalInTx(
    tx: Prisma.TransactionClient,
    params: CreateAndPostSystemJournalParams,
    actorId: string,
  ) {
    if (!params.locksAlreadyAcquired) {
      throw new UnprocessableEntityException(
        'createAndPostSystemJournalInTx requires caller-acquired calendar and source locks',
      );
    }
    if (params.lines.length < 2) {
      throw new UnprocessableEntityException(
        'System journal entry must contain at least 2 lines',
      );
    }

    let sumTxDebit = new Prisma.Decimal(0);
    let sumTxCredit = new Prisma.Decimal(0);
    let sumBaseDebit = new Prisma.Decimal(0);
    let sumBaseCredit = new Prisma.Decimal(0);

    const accountIdsToLock = new Set<string>();
    const preparedLines = params.lines.map((line, idx) => {
      const isRounding = Boolean(line.isRoundingAdjustment);
      const isFx = Boolean(line.isFxSettlementLine);
      if (isRounding && isFx) {
        throw new UnprocessableEntityException(
          `Line ${idx + 1}: cannot be both rounding adjustment and FX settlement line`,
        );
      }
      if (
        line.debitAmount.lt(0) ||
        line.creditAmount.lt(0) ||
        line.debitBase.lt(0) ||
        line.creditBase.lt(0)
      ) {
        throw new UnprocessableEntityException(
          `Line ${idx + 1}: monetary amounts cannot be negative`,
        );
      }

      if (isRounding || isFx) {
        if (
          !line.debitAmount.eq(0) ||
          !line.creditAmount.eq(0) ||
          !(
            (line.debitBase.gt(0) && line.creditBase.eq(0)) ||
            (line.creditBase.gt(0) && line.debitBase.eq(0))
          )
        ) {
          throw new UnprocessableEntityException(
            `Line ${idx + 1}: rounding/FX line must have 0 transaction amounts and one positive base side`,
          );
        }
        if (
          !params.fxGainLossAccountId ||
          line.accountId !== params.fxGainLossAccountId
        ) {
          throw new UnprocessableEntityException(
            `Line ${idx + 1}: rounding/FX line must use active fxGainLossAccountId`,
          );
        }
      } else {
        const isDebitOnly =
          line.debitAmount.gt(0) &&
          line.creditAmount.eq(0) &&
          line.creditBase.eq(0);
        const isCreditOnly =
          line.creditAmount.gt(0) &&
          line.debitAmount.eq(0) &&
          line.debitBase.eq(0);
        if (!isDebitOnly && !isCreditOnly) {
          throw new UnprocessableEntityException(
            `Line ${idx + 1}: must have strictly positive debitAmount OR creditAmount`,
          );
        }
      }

      sumTxDebit = sumTxDebit.add(line.debitAmount);
      sumTxCredit = sumTxCredit.add(line.creditAmount);
      sumBaseDebit = sumBaseDebit.add(line.debitBase);
      sumBaseCredit = sumBaseCredit.add(line.creditBase);
      accountIdsToLock.add(line.accountId);

      return {
        lineNumber: idx + 1,
        accountId: line.accountId,
        description: line.description ?? null,
        debitAmount: line.debitAmount,
        creditAmount: line.creditAmount,
        debitBase: line.debitBase,
        creditBase: line.creditBase,
        isRoundingAdjustment: isRounding,
        isFxSettlementLine: isFx,
        jobId: line.jobId ?? null,
        customerId: line.customerId ?? null,
        vendorId: line.vendorId ?? null,
        taxTypeId: line.taxTypeId ?? null,
        chargeCodeId: line.chargeCodeId ?? null,
      };
    });

    if (sumTxDebit.lte(0) || !sumTxDebit.eq(sumTxCredit)) {
      throw new UnprocessableEntityException(
        'System journal transaction-currency debits must be positive and equal credits',
      );
    }
    if (sumBaseDebit.lt(0) || !sumBaseDebit.eq(sumBaseCredit)) {
      throw new UnprocessableEntityException(
        'System journal base-currency debits must equal credits',
      );
    }

    // 1. Create DRAFT header first (entryNumber = null, preserving ON_POST numbering)
    const draftHeader = await tx.journalEntry.create({
      data: {
        entryNumber: null,
        entryDate: params.entryDate,
        postingDate: params.postingDate,
        fiscalYearId: params.fiscalYearId,
        accountingPeriodId: params.accountingPeriodId,
        sourceType: params.sourceType,
        sourceEntityId: params.sourceEntityId,
        sourceEventType: params.sourceEventType,
        sourceReference: params.sourceReference ?? null,
        currencyId: params.currencyId,
        baseCurrencyId: params.baseCurrencyId,
        exchangeRate: params.exchangeRate,
        description: params.description,
        status: JournalEntryStatus.DRAFT,
        totalDebitBase: sumBaseDebit,
        totalCreditBase: sumBaseCredit,
        createdById: actorId,
      },
    });

    // 2. Lock ChartOfAccount rows in ascending ID order FOR SHARE (after journal_entries)
    const sortedAccountIds = Array.from(accountIdsToLock).sort((a, b) =>
      a.localeCompare(b),
    );
    const lockedAccounts = await this.lockAndValidatePostingAccounts(
      tx,
      sortedAccountIds,
      true,
    );

    for (let i = 0; i < params.lines.length; i++) {
      const allowedTypes = params.lines[i].allowedAccountTypes;
      if (allowedTypes && allowedTypes.length > 0) {
        const locked = lockedAccounts.get(params.lines[i].accountId);
        if (!locked || !allowedTypes.includes(locked.account_type)) {
          throw new UnprocessableEntityException(
            `Line ${i + 1}: ledger account ${params.lines[i].accountId} must have account type ${allowedTypes.join(' or ')}`,
          );
        }
      }
    }

    // 3. Insert lines while header is DRAFT (required by trg_journal_entry_lines_immutability)
    await tx.journalEntryLine.createMany({
      data: preparedLines.map((l) => ({
        journalEntryId: draftHeader.id,
        ...l,
      })),
    });

    // 4. Allocate journal entry number immediately before DRAFT -> POSTED (ON_POST policy)
    const entryNumber = await this.allocateJournalEntryNumber(tx);
    const now = new Date();

    const posted = await tx.journalEntry.update({
      where: { id: draftHeader.id },
      data: {
        entryNumber,
        status: JournalEntryStatus.POSTED,
        postedById: actorId,
        postedAt: now,
      },
      include: { lines: { orderBy: { lineNumber: 'asc' } } },
    });

    await tx.auditLog.create({
      data: {
        userId: actorId,
        module: 'GENERAL_LEDGER',
        action: 'JOURNAL_SYSTEM_POSTED',
        description: JSON.stringify({
          journalEntryId: posted.id,
          entryNumber: posted.entryNumber,
          sourceType: posted.sourceType,
          sourceEntityId: posted.sourceEntityId,
          sourceEventType: posted.sourceEventType,
          totalDebitBase: sumBaseDebit.toFixed(6),
          totalCreditBase: sumBaseCredit.toFixed(6),
          lineCount: preparedLines.length,
          timestamp: now.toISOString(),
        }),
      },
    });

    return posted;
  }

  async createDraft(dto: CreateJournalDto, actorId: string) {
    try {
      return await this.prisma.$transaction(async (tx) => {
        // 1. system_settings (shared advisory lock + FOR SHARE)
        const workflowPolicy =
          await this.workflowPolicyService.readAndSnapshotJournalWorkflowPolicy(tx);

        // 2. accounting_configs (FOR SHARE)
        const activeConfig = await this.lockActiveAccountingConfig(tx);

        // 3. fiscal_years (FOR SHARE) & 4. accounting_periods (FOR SHARE)
        const entryDate = this.parseDateOnly(dto.entryDate, 'entryDate');
        await this.lockAndValidateOpenCalendar(
          tx,
          dto.fiscalYearId,
          dto.accountingPeriodId,
          entryDate,
        );

        // Currency & FX validation
        const { baseDecimalPlaces, exchangeRate, isManualOverride } =
          await this.validateCurrencyAndFx(tx, {
            currencyId: dto.currencyId,
            baseCurrencyId: activeConfig.base_currency_id,
            exchangeRateInput: dto.exchangeRate,
            exchangeRateId: dto.exchangeRateId ?? null,
            isManualRateOverride: dto.isManualRateOverride ?? false,
            allowManualFxOverride: workflowPolicy.allowManualFxOverride,
          });

        // 5. branches (FOR SHARE) & optional exchange rate validation (before tax_types, chart_of_accounts & journal_entries)
        await this.validateOptionalHeaderReferences(tx, {
          branchId: dto.branchId ?? null,
          exchangeRateId: dto.exchangeRateId ?? null,
        });

        // 6. tax_types & charge_codes (ORDER BY id ASC FOR SHARE) before chart_of_accounts & journal_entries
        await this.lockAndValidateActiveTaxTypes(
          tx,
          dto.lines.map((l) => l.taxTypeId).filter(Boolean) as string[],
        );
        await this.lockAndValidateActiveChargeCodes(
          tx,
          dto.lines.map((l) => l.chargeCodeId).filter(Boolean) as string[],
        );

        // 7. chart_of_accounts (FOR SHARE ORDER BY id ASC) + line preparation
        const prepared = await this.prepareAndValidateLines(tx, {
          lines: dto.lines,
          exchangeRate,
          baseDecimalPlaces,
          fxGainLossAccountId: activeConfig.fx_gain_loss_account_id,
        });

        const entryNumber =
          workflowPolicy.entryNumberAllocationTiming === 'ON_CREATE'
            ? await this.allocateJournalEntryNumber(tx)
            : null;

        const created = await tx.journalEntry.create({
          data: {
            entryNumber,
            entryDate,
            fiscalYearId: dto.fiscalYearId,
            accountingPeriodId: dto.accountingPeriodId,
            branchId: dto.branchId ?? null,
            sourceType: JournalSourceType.MANUAL,
            currencyId: dto.currencyId,
            baseCurrencyId: activeConfig.base_currency_id,
            exchangeRate,
            exchangeRateId: dto.exchangeRateId ?? null,
            isManualRateOverride: isManualOverride,
            description: dto.description,
            status: JournalEntryStatus.DRAFT,
            totalDebitBase: prepared.totalDebitBase,
            totalCreditBase: prepared.totalCreditBase,
            createdById: actorId,
            lines: {
              create: prepared.lines,
            },
          },
        });

        await tx.auditLog.create({
          data: {
            userId: actorId,
            module: 'GENERAL_LEDGER',
            action: 'JOURNAL_DRAFT_CREATED',
            description: JSON.stringify({
              journalEntryId: created.id,
              entryNumber: created.entryNumber,
              status: created.status,
              totalDebitBase: prepared.totalDebitBase.toFixed(6),
              totalCreditBase: prepared.totalCreditBase.toFixed(6),
              lineCount: prepared.lines.length,
              timestamp: new Date().toISOString(),
            }),
          },
        });

        return tx.journalEntry.findUniqueOrThrow({
          where: { id: created.id },
          include: JOURNAL_INCLUDE,
        });
      });
    } catch (err) {
      this.rethrowDatabaseError(err);
    }
  }

  async listJournals(query: ListJournalsDto) {
    const page = query.page ?? 1;
    const pageSize = query.pageSize ?? 25;
    const where: Prisma.JournalEntryWhereInput = {
      ...(query.status ? { status: query.status } : {}),
      ...(query.fiscalYearId ? { fiscalYearId: query.fiscalYearId } : {}),
      ...(query.accountingPeriodId
        ? { accountingPeriodId: query.accountingPeriodId }
        : {}),
    };

    const [items, total] = await Promise.all([
      this.prisma.journalEntry.findMany({
        where,
        include: JOURNAL_INCLUDE,
        orderBy: [{ entryDate: 'desc' }, { createdAt: 'desc' }, { id: 'asc' }],
        skip: (page - 1) * pageSize,
        take: pageSize,
      }),
      this.prisma.journalEntry.count({ where }),
    ]);

    return { items, total, page, pageSize };
  }

  async getJournalById(id: string) {
    const je = await this.prisma.journalEntry.findUnique({
      where: { id },
      include: JOURNAL_INCLUDE,
    });
    if (!je) {
      throw new NotFoundException(`Journal entry ${id} not found`);
    }
    return je;
  }

  async updateDraft(id: string, dto: UpdateJournalDto, actorId: string) {
    try {
      return await this.prisma.$transaction(async (tx) => {
        // 1. system_settings (FOR SHARE)
        const workflowPolicy =
          await this.workflowPolicyService.readAndSnapshotJournalWorkflowPolicy(tx);

        // Non-locking discovery for fiscal_year_id / accounting_period_id / branch_id / currency_id
        const preRead = await tx.$queryRaw<
          Array<{
            fiscal_year_id: string;
            accounting_period_id: string;
            branch_id: string | null;
            currency_id: string;
          }>
        >`
          SELECT fiscal_year_id, accounting_period_id, branch_id, currency_id
          FROM journal_entries
          WHERE id = ${id}::uuid
        `;
        if (preRead.length === 0) {
          throw new NotFoundException(`Journal entry ${id} not found`);
        }

        const preReadLineRefRows = await tx.$queryRaw<
          Array<{ tax_type_id: string | null; charge_code_id: string | null }>
        >`
          SELECT tax_type_id, charge_code_id
          FROM journal_entry_lines
          WHERE journal_entry_id = ${id}::uuid
          ORDER BY line_number ASC
        `;
        const preReadTaxTypeIds = preReadLineRefRows.map(
          (r) => r.tax_type_id ?? null,
        );
        const preReadChargeCodeIds = preReadLineRefRows.map(
          (r) => r.charge_code_id ?? null,
        );

        const targetFyId = dto.fiscalYearId ?? preRead[0].fiscal_year_id;
        const targetApId =
          dto.accountingPeriodId ?? preRead[0].accounting_period_id;
        const targetBranchId =
          dto.branchId !== undefined ? dto.branchId : preRead[0].branch_id;
        const targetCurrencyPreId = dto.currencyId ?? preRead[0].currency_id;

        // 2. accounting_configs (FOR SHARE)
        const activeConfig = await this.lockActiveAccountingConfig(tx);

        // 3. fiscal_years (FOR SHARE) & 4. accounting_periods (FOR SHARE)
        const fyRows = await tx.$queryRaw<LockedFiscalYearRow[]>`
          SELECT id, status::text AS status, start_date, end_date
          FROM fiscal_years
          WHERE id = ${targetFyId}::uuid
          FOR SHARE
        `;
        const apRows = await tx.$queryRaw<LockedAccountingPeriodRow[]>`
          SELECT id, fiscal_year_id, status::text AS status, start_date, end_date
          FROM accounting_periods
          WHERE id = ${targetApId}::uuid
          FOR SHARE
        `;

        // 5. currencies (ORDER BY id ASC FOR SHARE) before branches & journal_entries (FOR UPDATE)
        await this.lockAndValidateActiveCurrencies(tx, [
          targetCurrencyPreId,
          activeConfig.base_currency_id,
        ]);

        // 6. branches (FOR SHARE) before tax_types & journal_entries (FOR UPDATE)
        await this.validateOptionalHeaderReferences(tx, {
          branchId: targetBranchId,
          exchangeRateId: null,
        });

        // 7. tax_types & charge_codes (ORDER BY id ASC FOR SHARE) before journal_entries (FOR UPDATE)
        const taxTypeIdsToLock = dto.lines
          ? (dto.lines.map((l) => l.taxTypeId).filter(Boolean) as string[])
          : dto.currencyId !== undefined || dto.exchangeRate !== undefined
            ? (preReadTaxTypeIds.filter(Boolean) as string[])
            : [];
        await this.lockAndValidateActiveTaxTypes(tx, taxTypeIdsToLock);
        const chargeCodeIdsToLock = dto.lines
          ? (dto.lines.map((l) => l.chargeCodeId).filter(Boolean) as string[])
          : dto.currencyId !== undefined || dto.exchangeRate !== undefined
            ? (preReadChargeCodeIds.filter(Boolean) as string[])
            : [];
        await this.lockAndValidateActiveChargeCodes(tx, chargeCodeIdsToLock);

        // 8. journal_entries (FOR UPDATE)
        const jeRows = await tx.$queryRaw<LockedJournalHeaderRow[]>`
          SELECT *
          FROM journal_entries
          WHERE id = ${id}::uuid
          FOR UPDATE
        `;
        if (jeRows.length === 0) {
          throw new NotFoundException(`Journal entry ${id} not found`);
        }
        const je = jeRows[0];

        if (
          (dto.fiscalYearId === undefined &&
            je.fiscal_year_id !== preRead[0].fiscal_year_id) ||
          (dto.accountingPeriodId === undefined &&
            je.accounting_period_id !== preRead[0].accounting_period_id) ||
          (dto.branchId === undefined && je.branch_id !== preRead[0].branch_id) ||
          (dto.currencyId === undefined &&
            je.currency_id !== preRead[0].currency_id)
        ) {
          throw new ConflictException(
            `Journal entry ${id} calendar, branch, or currency changed concurrently; please retry`,
          );
        }

        if (je.status !== JournalEntryStatus.DRAFT) {
          throw new ConflictException(
            `Only DRAFT journal entries can be edited (current status: ${je.status})`,
          );
        }

        const currentLineRefRows = await tx.$queryRaw<
          Array<{ tax_type_id: string | null; charge_code_id: string | null }>
        >`
          SELECT tax_type_id, charge_code_id
          FROM journal_entry_lines
          WHERE journal_entry_id = ${id}::uuid
          ORDER BY line_number ASC
        `;
        const refsChangedConcurrently =
          currentLineRefRows.length !== preReadTaxTypeIds.length ||
          currentLineRefRows.some(
            (r, idx) =>
              (r.tax_type_id ?? null) !== preReadTaxTypeIds[idx] ||
              (r.charge_code_id ?? null) !== preReadChargeCodeIds[idx],
          );
        if (refsChangedConcurrently) {
          throw new ConflictException(
            `Journal entry ${id} lines, tax types, or charge codes changed concurrently; please retry`,
          );
        }

        if (je.source_type === JournalSourceType.REVERSAL) {
          throw new ConflictException(
            `Reversal journal ${id} cannot be edited; void and create a new reversal instead`,
          );
        }

        const effectiveEntryDate = dto.entryDate
          ? this.parseDateOnly(dto.entryDate, 'entryDate')
          : je.entry_date;

        if (
          fyRows.length === 0 ||
          fyRows[0].status !== 'OPEN' ||
          effectiveEntryDate < fyRows[0].start_date ||
          effectiveEntryDate > fyRows[0].end_date
        ) {
          throw new UnprocessableEntityException(
            'Fiscal year must be OPEN and contain entryDate',
          );
        }
        if (
          apRows.length === 0 ||
          apRows[0].fiscal_year_id !== targetFyId ||
          apRows[0].status !== 'OPEN' ||
          effectiveEntryDate < apRows[0].start_date ||
          effectiveEntryDate > apRows[0].end_date
        ) {
          throw new UnprocessableEntityException(
            'Accounting period must be OPEN, belong to fiscalYearId, and contain entryDate',
          );
        }

        const targetCurrencyId = dto.currencyId ?? je.currency_id;
        const targetExchangeRateId =
          dto.exchangeRateId !== undefined
            ? dto.exchangeRateId
            : je.exchange_rate_id;
        const targetIsManualOverride =
          dto.isManualRateOverride !== undefined
            ? dto.isManualRateOverride
            : je.is_manual_rate_override;
        const targetExchangeRateInput =
          dto.exchangeRate ?? new Prisma.Decimal(je.exchange_rate).toString();

        const { baseDecimalPlaces, exchangeRate, isManualOverride } =
          await this.validateCurrencyAndFx(tx, {
            currencyId: targetCurrencyId,
            baseCurrencyId: activeConfig.base_currency_id,
            exchangeRateInput: targetExchangeRateInput,
            exchangeRateId: targetExchangeRateId,
            isManualRateOverride: targetIsManualOverride,
            allowManualFxOverride: workflowPolicy.allowManualFxOverride,
          });

        await this.validateOptionalHeaderReferences(tx, {
          branchId: null,
          exchangeRateId: targetExchangeRateId,
        });

        let totalDebitBase = new Prisma.Decimal(je.total_debit_base);
        let totalCreditBase = new Prisma.Decimal(je.total_credit_base);

        if (dto.lines) {
          // 6. chart_of_accounts (FOR SHARE ORDER BY id ASC)
          const prepared = await this.prepareAndValidateLines(tx, {
            lines: dto.lines,
            exchangeRate,
            baseDecimalPlaces,
            fxGainLossAccountId: activeConfig.fx_gain_loss_account_id,
          });
          totalDebitBase = prepared.totalDebitBase;
          totalCreditBase = prepared.totalCreditBase;

          await tx.journalEntryLine.deleteMany({
            where: { journalEntryId: je.id },
          });
          await tx.journalEntryLine.createMany({
            data: prepared.lines.map((l) => ({
              ...l,
              journalEntryId: je.id,
            })),
          });
        } else if (
          dto.currencyId !== undefined ||
          dto.exchangeRate !== undefined
        ) {
          // Recompute base amounts on existing lines when currency or FX rate changes,
          // preserving all existing line descriptions and business references.
          const existingLines = await tx.$queryRaw<LockedLineRow[]>`
            SELECT id, line_number, account_id, description, debit_amount, credit_amount,
                   debit_base, credit_base, is_rounding_adjustment, is_fx_settlement_line,
                   job_id, customer_id, vendor_id, tax_type_id, charge_code_id, reversed_line_id
            FROM journal_entry_lines
            WHERE journal_entry_id = ${je.id}::uuid
            ORDER BY line_number ASC
          `;
          const nonRoundingLines = existingLines.filter(
            (l) => !l.is_rounding_adjustment,
          );
          const prepared = await this.prepareAndValidateLines(tx, {
            lines: nonRoundingLines.map((l) => ({
              accountId: l.account_id,
              description: l.description ?? undefined,
              debitAmount: new Prisma.Decimal(l.debit_amount).toString(),
              creditAmount: new Prisma.Decimal(l.credit_amount).toString(),
              jobId: l.job_id ?? undefined,
              customerId: l.customer_id ?? undefined,
              vendorId: l.vendor_id ?? undefined,
              taxTypeId: l.tax_type_id ?? undefined,
              chargeCodeId: l.charge_code_id ?? undefined,
            })),
            exchangeRate,
            baseDecimalPlaces,
            fxGainLossAccountId: activeConfig.fx_gain_loss_account_id,
          });
          totalDebitBase = prepared.totalDebitBase;
          totalCreditBase = prepared.totalCreditBase;

          await tx.journalEntryLine.deleteMany({
            where: { journalEntryId: je.id },
          });
          await tx.journalEntryLine.createMany({
            data: prepared.lines.map((l, idx) => {
              const orig = !l.isRoundingAdjustment ? nonRoundingLines[idx] : undefined;
              return {
                ...l,
                isFxSettlementLine: orig?.is_fx_settlement_line ?? false,
                reversedLineId: orig?.reversed_line_id ?? null,
                journalEntryId: je.id,
              };
            }),
          });
        }

        await tx.journalEntry.update({
          where: { id: je.id },
          data: {
            entryDate: effectiveEntryDate,
            fiscalYearId: targetFyId,
            accountingPeriodId: targetApId,
            branchId: targetBranchId,
            currencyId: targetCurrencyId,
            baseCurrencyId: activeConfig.base_currency_id,
            exchangeRate,
            exchangeRateId: targetExchangeRateId,
            isManualRateOverride: isManualOverride,
            description: dto.description ?? je.description,
            totalDebitBase,
            totalCreditBase,
          },
        });

        await tx.auditLog.create({
          data: {
            userId: actorId,
            module: 'GENERAL_LEDGER',
            action: 'JOURNAL_DRAFT_UPDATED',
            description: JSON.stringify({
              journalEntryId: je.id,
              status: JournalEntryStatus.DRAFT,
              totalDebitBase: totalDebitBase.toFixed(6),
              totalCreditBase: totalCreditBase.toFixed(6),
              linesReplaced: Boolean(dto.lines),
              timestamp: new Date().toISOString(),
            }),
          },
        });

        return tx.journalEntry.findUniqueOrThrow({
          where: { id: je.id },
          include: JOURNAL_INCLUDE,
        });
      });
    } catch (err) {
      this.rethrowDatabaseError(err);
    }
  }

  async submitDraft(id: string, actorId: string) {
    await this.approvalsService.submitTargetApproval(
      ApprovalEntityType.JOURNAL_ENTRY,
      id,
      actorId,
    );
    return this.getJournalById(id);
  }

  async postJournal(id: string, dto: PostJournalDto, actorId: string) {
    try {
      return await this.prisma.$transaction(async (tx) => {
        // 1. system_settings (shared advisory lock + FOR SHARE)
        const liveWorkflowPolicy =
          await this.workflowPolicyService.readAndSnapshotJournalWorkflowPolicy(tx);

        // Non-locking discovery for fiscal_year_id / accounting_period_id / reversed_entry_id
        const preRead = await tx.$queryRaw<
          Array<{
            fiscal_year_id: string;
            accounting_period_id: string;
            reversed_entry_id: string | null;
          }>
        >`
          SELECT fiscal_year_id, accounting_period_id, reversed_entry_id
          FROM journal_entries
          WHERE id = ${id}::uuid
        `;
        if (preRead.length === 0) {
          throw new NotFoundException(`Journal entry ${id} not found`);
        }

        const preReadLineRefRows = await tx.$queryRaw<
          Array<{ tax_type_id: string | null; charge_code_id: string | null }>
        >`
          SELECT tax_type_id, charge_code_id
          FROM journal_entry_lines
          WHERE journal_entry_id = ${id}::uuid
          ORDER BY line_number ASC
        `;
        const preReadTaxTypeIds = preReadLineRefRows.map(
          (r) => r.tax_type_id ?? null,
        );
        const preReadChargeCodeIds = preReadLineRefRows.map(
          (r) => r.charge_code_id ?? null,
        );

        // 2. accounting_configs (FOR SHARE)
        const activeConfig = await this.lockActiveAccountingConfig(tx);

        // 3. fiscal_years (FOR SHARE) & 4. accounting_periods (FOR SHARE)
        const fyRows = await tx.$queryRaw<LockedFiscalYearRow[]>`
          SELECT id, status::text AS status, start_date, end_date
          FROM fiscal_years
          WHERE id = ${preRead[0].fiscal_year_id}::uuid
          FOR SHARE
        `;
        const apRows = await tx.$queryRaw<LockedAccountingPeriodRow[]>`
          SELECT id, fiscal_year_id, status::text AS status, start_date, end_date
          FROM accounting_periods
          WHERE id = ${preRead[0].accounting_period_id}::uuid
          FOR SHARE
        `;

        // 5. journal_entries (FOR UPDATE in ascending UUID order to prevent AB-BA deadlocks)
        const journalIdsToLock = Array.from(
          new Set(
            preRead[0].reversed_entry_id
              ? [id, preRead[0].reversed_entry_id]
              : [id],
          ),
        ).sort((a, b) => a.localeCompare(b));

        const lockedJournalRows = await tx.$queryRaw<LockedJournalHeaderRow[]>`
          SELECT *
          FROM journal_entries
          WHERE id = ANY(${journalIdsToLock}::uuid[])
          ORDER BY id ASC
          FOR UPDATE
        `;
        const je = lockedJournalRows.find((row) => row.id === id);
        if (!je) {
          throw new NotFoundException(`Journal entry ${id} not found`);
        }
        if (je.reversed_entry_id !== preRead[0].reversed_entry_id) {
          throw new ConflictException(
            `Journal entry ${id} reversal reference changed concurrently; please retry`,
          );
        }

        if (
          fyRows.length === 0 ||
          apRows.length === 0 ||
          fyRows[0].id !== je.fiscal_year_id ||
          apRows[0].id !== je.accounting_period_id ||
          apRows[0].fiscal_year_id !== je.fiscal_year_id
        ) {
          throw new ConflictException(
            `Journal entry ${id} calendar changed concurrently; please retry`,
          );
        }

        if (
          je.status !== JournalEntryStatus.DRAFT &&
          je.status !== JournalEntryStatus.PENDING_APPROVAL
        ) {
          throw new ConflictException(
            `Journal entry ${id} cannot be posted from status ${je.status}`,
          );
        }

        if (
          je.source_type !== JournalSourceType.MANUAL &&
          je.source_type !== JournalSourceType.REVERSAL
        ) {
          throw new UnprocessableEntityException(
            `Post endpoint only supports MANUAL or REVERSAL journals (got ${je.source_type})`,
          );
        }

        let originalJournal: LockedJournalHeaderRow | null = null;
        if (je.source_type === JournalSourceType.REVERSAL) {
          if (!je.reversed_entry_id) {
            throw new UnprocessableEntityException(
              `Reversal journal ${id} is missing reversedEntryId`,
            );
          }
          if (je.reversed_entry_id === je.id) {
            throw new UnprocessableEntityException(
              `Journal entry ${id} cannot reverse itself`,
            );
          }
          originalJournal =
            lockedJournalRows.find((row) => row.id === je.reversed_entry_id) ??
            null;
          if (!originalJournal) {
            throw new NotFoundException(
              `Original journal entry ${je.reversed_entry_id} not found`,
            );
          }
          if (originalJournal.source_type === JournalSourceType.REVERSAL) {
            throw new UnprocessableEntityException(
              'A reversal journal entry cannot reverse another reversal journal',
            );
          }
          if (originalJournal.status !== JournalEntryStatus.POSTED) {
            throw new ConflictException(
              `Original journal ${originalJournal.id} must be POSTED to post reversal (current status: ${originalJournal.status})`,
            );
          }
          const otherPostedReversal = await tx.journalEntry.findFirst({
            where: {
              reversedEntryId: originalJournal.id,
              status: JournalEntryStatus.POSTED,
              id: { not: je.id },
            },
            select: { id: true },
          });
          if (otherPostedReversal) {
            throw new ConflictException(
              `Original journal ${originalJournal.id} is already reversed by ${otherPostedReversal.id}`,
            );
          }
        }

        // 6. approval_requests (FOR SHARE)
        let allowCreatorToPost = liveWorkflowPolicy.allowCreatorToPost;
        let approvalRequestIdUsed: string | null = null;

        if (je.status === JournalEntryStatus.DRAFT) {
          const requiresApproval =
            je.source_type === JournalSourceType.REVERSAL
              ? liveWorkflowPolicy.requireApprovalForReversal
              : liveWorkflowPolicy.requireApprovalForManualPost;
          if (requiresApproval) {
            throw new UnprocessableEntityException(
              'Journal entry requires approval before posting',
            );
          }
        } else {
          // PENDING_APPROVAL: must have an APPROVED ApprovalRequest; use its immutable snapshot
          const reqRows = await tx.$queryRaw<
            Array<{
              id: string;
              status: ApprovalRequestStatus;
              workflow_policy_snapshot: unknown;
            }>
          >`
            SELECT id, status, workflow_policy_snapshot
            FROM approval_requests
            WHERE journal_entry_id = ${je.id}::uuid
              AND entity_type = 'JOURNAL_ENTRY'::"ApprovalEntityType"
            ORDER BY created_at DESC
            LIMIT 1
            FOR SHARE
          `;

          if (
            reqRows.length === 0 ||
            reqRows[0].status !== ApprovalRequestStatus.APPROVED
          ) {
            throw new UnprocessableEntityException(
              `Journal entry ${id} does not have an APPROVED approval request`,
            );
          }

          const snapshot = this.workflowPolicyService.validateWorkflowPolicySnapshot(
            reqRows[0].workflow_policy_snapshot,
          );
          allowCreatorToPost = snapshot.allowCreatorToPost;
          approvalRequestIdUsed = reqRows[0].id;
        }

        if (!allowCreatorToPost && actorId === je.created_by_id) {
          throw new ForbiddenException(
            'Creator cannot post their own journal entry under the applicable workflow policy',
          );
        }

        const postingDate = dto.postingDate
          ? this.parseDateOnly(dto.postingDate, 'postingDate')
          : je.entry_date;

        if (
          fyRows.length === 0 ||
          fyRows[0].status !== 'OPEN' ||
          je.entry_date < fyRows[0].start_date ||
          je.entry_date > fyRows[0].end_date ||
          postingDate < fyRows[0].start_date ||
          postingDate > fyRows[0].end_date
        ) {
          throw new UnprocessableEntityException(
            'Fiscal year must be OPEN and contain entryDate and postingDate',
          );
        }
        if (
          apRows.length === 0 ||
          apRows[0].fiscal_year_id !== je.fiscal_year_id ||
          apRows[0].status !== 'OPEN' ||
          je.entry_date < apRows[0].start_date ||
          je.entry_date > apRows[0].end_date ||
          postingDate < apRows[0].start_date ||
          postingDate > apRows[0].end_date
        ) {
          throw new UnprocessableEntityException(
            'Accounting period must be OPEN, belong to fiscalYear, and contain entryDate and postingDate',
          );
        }

        // Load lines & lock chart_of_accounts (FOR SHARE ORDER BY id ASC)
        const lines = await tx.$queryRaw<LockedLineRow[]>`
          SELECT id, line_number, account_id, debit_amount, credit_amount, debit_base, credit_base, is_rounding_adjustment
          FROM journal_entry_lines
          WHERE journal_entry_id = ${je.id}::uuid
          ORDER BY line_number ASC
        `;
        if (lines.length < 2) {
          throw new UnprocessableEntityException(
            `Journal entry ${id} must contain at least 2 lines`,
          );
        }

        const accountIds = Array.from(
          new Set(lines.map((l) => l.account_id)),
        ).sort((a, b) => a.localeCompare(b));
        await this.lockAndValidatePostingAccounts(
          tx,
          accountIds,
          je.source_type !== JournalSourceType.REVERSAL,
        );

        let sumDebitAmt = new Prisma.Decimal(0);
        let sumCreditAmt = new Prisma.Decimal(0);
        let sumDebitBase = new Prisma.Decimal(0);
        let sumCreditBase = new Prisma.Decimal(0);

        for (const line of lines) {
          if (
            line.is_rounding_adjustment &&
            line.account_id !== activeConfig.fx_gain_loss_account_id
          ) {
            throw new UnprocessableEntityException(
              'Rounding adjustment line must use active fxGainLossAccountId',
            );
          }
          sumDebitAmt = sumDebitAmt.add(new Prisma.Decimal(line.debit_amount));
          sumCreditAmt = sumCreditAmt.add(new Prisma.Decimal(line.credit_amount));
          sumDebitBase = sumDebitBase.add(new Prisma.Decimal(line.debit_base));
          sumCreditBase = sumCreditBase.add(new Prisma.Decimal(line.credit_base));
        }

        if (sumDebitAmt.lte(0) || !sumDebitAmt.eq(sumCreditAmt)) {
          throw new UnprocessableEntityException(
            'Transaction currency debits must be positive and equal credits',
          );
        }
        if (sumDebitBase.lt(0) || !sumDebitBase.eq(sumCreditBase)) {
          throw new UnprocessableEntityException(
            'Base currency debits must equal credits',
          );
        }
        if (
          !sumDebitBase.eq(new Prisma.Decimal(je.total_debit_base)) ||
          !sumCreditBase.eq(new Prisma.Decimal(je.total_credit_base))
        ) {
          throw new UnprocessableEntityException(
            'Header base totals do not match line base totals',
          );
        }

        const entryNumber =
          je.entry_number ?? (await this.allocateJournalEntryNumber(tx));
        const now = new Date();

        await tx.journalEntry.update({
          where: { id: je.id },
          data: {
            entryNumber,
            postingDate,
            status: JournalEntryStatus.POSTED,
            postedById: actorId,
            postedAt: now,
          },
        });

        if (originalJournal) {
          await tx.journalEntry.update({
            where: { id: originalJournal.id },
            data: {
              status: JournalEntryStatus.REVERSED,
            },
          });
        }

        await tx.auditLog.create({
          data: {
            userId: actorId,
            module: 'GENERAL_LEDGER',
            action: 'JOURNAL_POSTED',
            description: JSON.stringify({
              journalEntryId: je.id,
              entryNumber,
              sourceType: je.source_type,
              reversedEntryId: je.reversed_entry_id,
              postingDate: postingDate.toISOString().slice(0, 10),
              previousStatus: je.status,
              resultingStatus: JournalEntryStatus.POSTED,
              approvalRequestId: approvalRequestIdUsed,
              totalDebitBase: sumDebitBase.toFixed(6),
              totalCreditBase: sumCreditBase.toFixed(6),
              timestamp: now.toISOString(),
            }),
          },
        });

        if (originalJournal) {
          await tx.auditLog.create({
            data: {
              userId: actorId,
              module: 'GENERAL_LEDGER',
              action: 'JOURNAL_REVERSED',
              description: JSON.stringify({
                journalEntryId: originalJournal.id,
                entryNumber: originalJournal.entry_number,
                reversalJournalEntryId: je.id,
                reversalEntryNumber: entryNumber,
                reversalReason: je.reversal_reason,
                previousStatus: originalJournal.status,
                resultingStatus: JournalEntryStatus.REVERSED,
                timestamp: now.toISOString(),
              }),
            },
          });
        }

        return tx.journalEntry.findUniqueOrThrow({
          where: { id: je.id },
          include: JOURNAL_INCLUDE,
        });
      });
    } catch (err) {
      this.rethrowDatabaseError(err);
    }
  }

  async voidJournal(id: string, dto: VoidJournalDto, actorId: string) {
    try {
      return await this.prisma.$transaction(async (tx) => {
        // 1. system_settings (FOR SHARE)
        const liveWorkflowPolicy =
          await this.workflowPolicyService.readAndSnapshotJournalWorkflowPolicy(tx);

        // 2. journal_entries (FOR UPDATE)
        const jeRows = await tx.$queryRaw<LockedJournalHeaderRow[]>`
          SELECT *
          FROM journal_entries
          WHERE id = ${id}::uuid
          FOR UPDATE
        `;
        if (jeRows.length === 0) {
          throw new NotFoundException(`Journal entry ${id} not found`);
        }
        const je = jeRows[0];

        if (
          je.status !== JournalEntryStatus.DRAFT &&
          je.status !== JournalEntryStatus.PENDING_APPROVAL
        ) {
          throw new ConflictException(
            `Journal entry ${id} cannot be voided from status ${je.status}`,
          );
        }

        const trimmedReason =
          dto.voidReason && dto.voidReason.trim().length > 0
            ? dto.voidReason.trim()
            : null;

        // 3. approval_requests (FOR UPDATE) if PENDING_APPROVAL
        const pendingReqRows = await tx.$queryRaw<
          Array<{
            id: string;
            status: ApprovalRequestStatus;
            current_step: number;
            workflow_policy_snapshot: unknown;
          }>
        >`
          SELECT id, status, current_step, workflow_policy_snapshot
          FROM approval_requests
          WHERE journal_entry_id = ${je.id}::uuid
            AND status = 'PENDING'::"ApprovalRequestStatus"
          FOR UPDATE
        `;

        let requireVoidReason = liveWorkflowPolicy.requireVoidReason;
        if (
          pendingReqRows.length > 0 &&
          pendingReqRows[0].workflow_policy_snapshot
        ) {
          const snapshot = this.workflowPolicyService.validateWorkflowPolicySnapshot(
            pendingReqRows[0].workflow_policy_snapshot,
          );
          requireVoidReason = snapshot.requireVoidReason;
        }

        if (requireVoidReason && !trimmedReason) {
          throw new UnprocessableEntityException(
            'Void reason is required by workflow policy',
          );
        }

        const now = new Date();
        let cancelledApprovalRequestId: string | null = null;

        if (pendingReqRows.length > 0) {
          const pendingReq = pendingReqRows[0];
          cancelledApprovalRequestId = pendingReq.id;

          // 4. approval_request_steps (FOR UPDATE ORDER BY step_order ASC)
          const pendingSteps = await tx.$queryRaw<
            Array<{
              id: string;
              step_order: number;
              is_required: boolean;
              status: ApprovalStepStatus;
            }>
          >`
            SELECT id, step_order, is_required, status
            FROM approval_request_steps
            WHERE approval_request_id = ${pendingReq.id}::uuid
              AND status = 'PENDING'::"ApprovalStepStatus"
            ORDER BY step_order ASC
            FOR UPDATE
          `;

          const cancelComment = `Cancelled: ${trimmedReason ?? 'Journal voided'}`;
          for (const step of pendingSteps) {
            const nextStatus = step.is_required
              ? ApprovalStepStatus.REJECTED
              : ApprovalStepStatus.SKIPPED;
            const nextAction = step.is_required
              ? ApprovalActionType.REJECTED
              : ApprovalActionType.SKIPPED;

            await tx.approvalRequestStep.update({
              where: { id: step.id },
              data: {
                status: nextStatus,
                actedById: actorId,
                actedAt: now,
                comment: cancelComment,
              },
            });

            await tx.approvalAction.create({
              data: {
                approvalRequestId: pendingReq.id,
                stepOrder: step.step_order,
                actorId,
                action: nextAction,
                comment: cancelComment,
              },
            });
          }

          await tx.approvalRequest.update({
            where: { id: pendingReq.id },
            data: { status: ApprovalRequestStatus.CANCELLED },
          });

          await tx.auditLog.create({
            data: {
              userId: actorId,
              module: 'APPROVALS',
              action: 'APPROVAL_REQUEST_CANCELLED',
              description: JSON.stringify({
                approvalRequestId: pendingReq.id,
                entityType: ApprovalEntityType.JOURNAL_ENTRY,
                targetId: je.id,
                reason: trimmedReason,
                previousStatus: ApprovalRequestStatus.PENDING,
                resultingStatus: ApprovalRequestStatus.CANCELLED,
                timestamp: now.toISOString(),
              }),
            },
          });
        }

        await tx.journalEntry.update({
          where: { id: je.id },
          data: {
            status: JournalEntryStatus.VOIDED,
            voidedById: actorId,
            voidedAt: now,
            voidReason: trimmedReason,
          },
        });

        await tx.auditLog.create({
          data: {
            userId: actorId,
            module: 'GENERAL_LEDGER',
            action: 'JOURNAL_VOIDED',
            description: JSON.stringify({
              journalEntryId: je.id,
              previousStatus: je.status,
              resultingStatus: JournalEntryStatus.VOIDED,
              voidReason: trimmedReason,
              cancelledApprovalRequestId,
              timestamp: now.toISOString(),
            }),
          },
        });

        return tx.journalEntry.findUniqueOrThrow({
          where: { id: je.id },
          include: JOURNAL_INCLUDE,
        });
      });
    } catch (err) {
      this.rethrowDatabaseError(err);
    }
  }

  async createReversalDraft(
    originalId: string,
    dto: ReverseJournalDto,
    actorId: string,
  ) {
    const reversalReason = dto.reversalReason.trim();
    if (!reversalReason) {
      throw new UnprocessableEntityException('reversalReason must not be empty');
    }
    const entryDate = this.parseDateOnly(dto.entryDate, 'entryDate');

    try {
      return await this.prisma.$transaction(async (tx) => {
        // 1. system_settings (workflow policy)
        const workflowPolicy =
          await this.workflowPolicyService.readAndSnapshotJournalWorkflowPolicy(
            tx,
          );

        // 2. accounting_configs (FOR SHARE)
        await this.lockActiveAccountingConfig(tx);

        // 3 & 4. fiscal_years (FOR SHARE) -> accounting_periods (FOR SHARE)
        await this.lockAndValidateOpenCalendar(
          tx,
          dto.fiscalYearId,
          dto.accountingPeriodId,
          entryDate,
        );

        // 5. original journal_entries (FOR UPDATE)
        const origRows = await tx.$queryRaw<LockedJournalHeaderRow[]>`
          SELECT id, entry_number, entry_date, posting_date, fiscal_year_id,
                 accounting_period_id, branch_id, source_type, currency_id,
                 base_currency_id, exchange_rate, exchange_rate_id,
                 is_manual_rate_override, description, status,
                 total_debit_base, total_credit_base, created_by_id
          FROM journal_entries
          WHERE id = ${originalId}::uuid
          FOR UPDATE
        `;
        if (origRows.length === 0) {
          throw new NotFoundException(`Journal entry ${originalId} not found`);
        }

        const original = origRows[0];
        if (original.source_type === JournalSourceType.REVERSAL) {
          throw new UnprocessableEntityException(
            'A reversal journal entry cannot itself be reversed',
          );
        }
        if (original.status !== JournalEntryStatus.POSTED) {
          throw new ConflictException(
            `Only POSTED journal entries can be reversed (current status: ${original.status})`,
          );
        }

        const existingReversal = await tx.journalEntry.findFirst({
          where: {
            reversedEntryId: original.id,
            status: { not: JournalEntryStatus.VOIDED },
          },
          select: { id: true, status: true },
        });
        if (existingReversal) {
          throw new ConflictException(
            `Journal entry ${original.id} already has an active reversal (${existingReversal.id})`,
          );
        }

        const origLines = await tx.$queryRaw<LockedLineRow[]>`
          SELECT id, line_number, account_id, description,
                 debit_amount, credit_amount, debit_base, credit_base,
                 is_rounding_adjustment, job_id, customer_id, vendor_id,
                 tax_type_id, charge_code_id
          FROM journal_entry_lines
          WHERE journal_entry_id = ${original.id}::uuid
          ORDER BY line_number ASC
        `;
        if (origLines.length < 2) {
          throw new UnprocessableEntityException(
            'Original journal entry must have at least two lines to reverse',
          );
        }

        // 6. chart_of_accounts (FOR SHARE ORDER BY id ASC) - allow deactivated posting accounts for REVERSAL
        const sortedAccountIds = Array.from(
          new Set(origLines.map((line) => line.account_id)),
        ).sort();
        const accountRows = await tx.$queryRaw<LockedAccountRow[]>`
          SELECT id, is_posting, is_active
          FROM chart_of_accounts
          WHERE id = ANY(${sortedAccountIds}::uuid[])
          ORDER BY id ASC
          FOR SHARE
        `;
        const accountMap = new Map(accountRows.map((a) => [a.id, a]));
        for (const accountId of sortedAccountIds) {
          const account = accountMap.get(accountId);
          if (!account || !account.is_posting) {
            throw new UnprocessableEntityException(
              `Account ${accountId} must be a posting account`,
            );
          }
        }

        const entryNumber =
          workflowPolicy.entryNumberAllocationTiming === 'ON_CREATE'
            ? await this.allocateJournalEntryNumber(tx)
            : null;

        const totalDebitBase = new Prisma.Decimal(original.total_credit_base);
        const totalCreditBase = new Prisma.Decimal(original.total_debit_base);

        const created = await tx.journalEntry.create({
          data: {
            entryNumber,
            entryDate,
            fiscalYearId: dto.fiscalYearId,
            accountingPeriodId: dto.accountingPeriodId,
            branchId: original.branch_id,
            sourceType: JournalSourceType.REVERSAL,
            currencyId: original.currency_id,
            baseCurrencyId: original.base_currency_id,
            exchangeRate: new Prisma.Decimal(original.exchange_rate),
            exchangeRateId: original.exchange_rate_id,
            isManualRateOverride: original.is_manual_rate_override,
            description: `Reversal of ${original.entry_number ?? original.id}: ${reversalReason}`,
            status: JournalEntryStatus.DRAFT,
            totalDebitBase,
            totalCreditBase,
            reversedEntryId: original.id,
            reversalReason,
            createdById: actorId,
            lines: {
              create: origLines.map((line) => ({
                lineNumber: line.line_number,
                accountId: line.account_id,
                description: line.description,
                debitAmount: new Prisma.Decimal(line.credit_amount),
                creditAmount: new Prisma.Decimal(line.debit_amount),
                debitBase: new Prisma.Decimal(line.credit_base),
                creditBase: new Prisma.Decimal(line.debit_base),
                isRoundingAdjustment: line.is_rounding_adjustment,
                jobId: line.job_id,
                customerId: line.customer_id,
                vendorId: line.vendor_id,
                taxTypeId: line.tax_type_id,
                chargeCodeId: line.charge_code_id,
                reversedLineId: line.id,
              })),
            },
          },
        });

        await tx.auditLog.create({
          data: {
            userId: actorId,
            module: 'GENERAL_LEDGER',
            action: 'JOURNAL_REVERSAL_DRAFT_CREATED',
            description: JSON.stringify({
              journalEntryId: created.id,
              reversedEntryId: original.id,
              entryNumber: created.entryNumber,
              status: created.status,
              reversalReason,
              totalDebitBase: totalDebitBase.toFixed(6),
              totalCreditBase: totalCreditBase.toFixed(6),
              lineCount: origLines.length,
              timestamp: new Date().toISOString(),
            }),
          },
        });

        return tx.journalEntry.findUniqueOrThrow({
          where: { id: created.id },
          include: JOURNAL_INCLUDE,
        });
      });
    } catch (err) {
      this.rethrowDatabaseError(err);
    }
  }

  private async lockActiveAccountingConfig(
    tx: Prisma.TransactionClient,
  ): Promise<LockedAccountingConfigRow> {
    const rows = await tx.$queryRaw<LockedAccountingConfigRow[]>`
      SELECT id, base_currency_id, fx_gain_loss_account_id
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

  private async lockAndValidateOpenCalendar(
    tx: Prisma.TransactionClient,
    fiscalYearId: string,
    accountingPeriodId: string,
    entryDate: Date,
  ): Promise<void> {
    const fyRows = await tx.$queryRaw<LockedFiscalYearRow[]>`
      SELECT id, status::text AS status, start_date, end_date
      FROM fiscal_years
      WHERE id = ${fiscalYearId}::uuid
      FOR SHARE
    `;
    if (fyRows.length === 0) {
      throw new UnprocessableEntityException(
        `Fiscal year ${fiscalYearId} not found`,
      );
    }
    if (
      fyRows[0].status !== 'OPEN' ||
      entryDate < fyRows[0].start_date ||
      entryDate > fyRows[0].end_date
    ) {
      throw new UnprocessableEntityException(
        'Fiscal year must be OPEN and contain entryDate',
      );
    }

    const apRows = await tx.$queryRaw<LockedAccountingPeriodRow[]>`
      SELECT id, fiscal_year_id, status::text AS status, start_date, end_date
      FROM accounting_periods
      WHERE id = ${accountingPeriodId}::uuid
      FOR SHARE
    `;
    if (apRows.length === 0) {
      throw new UnprocessableEntityException(
        `Accounting period ${accountingPeriodId} not found`,
      );
    }
    if (
      apRows[0].fiscal_year_id !== fiscalYearId ||
      apRows[0].status !== 'OPEN' ||
      entryDate < apRows[0].start_date ||
      entryDate > apRows[0].end_date
    ) {
      throw new UnprocessableEntityException(
        'Accounting period must be OPEN, belong to fiscalYearId, and contain entryDate',
      );
    }
  }

  private async lockAndValidateActiveTaxTypes(
    tx: Prisma.TransactionClient,
    taxTypeIds: string[],
  ): Promise<void> {
    const uniqueIds = Array.from(new Set(taxTypeIds)).sort((a, b) =>
      a.localeCompare(b),
    );
    if (uniqueIds.length === 0) {
      return;
    }

    const rows = await tx.$queryRaw<Array<{ id: string; is_active: boolean }>>`
      SELECT id, is_active
      FROM tax_types
      WHERE id = ANY(${uniqueIds}::uuid[])
      ORDER BY id ASC
      FOR SHARE
    `;
    const byId = new Map(rows.map((r) => [r.id, r]));
    for (const id of uniqueIds) {
      const row = byId.get(id);
      if (!row || !row.is_active) {
        throw new UnprocessableEntityException(
          `TaxType ${id} is missing or inactive`,
        );
      }
    }
  }

  private async lockAndValidateActiveChargeCodes(
    tx: Prisma.TransactionClient,
    chargeCodeIds: string[],
  ): Promise<void> {
    const uniqueIds = Array.from(new Set(chargeCodeIds)).sort((a, b) =>
      a.localeCompare(b),
    );
    if (uniqueIds.length === 0) {
      return;
    }

    const rows = await tx.$queryRaw<Array<{ id: string; is_active: boolean }>>`
      SELECT id, is_active
      FROM charge_codes
      WHERE id = ANY(${uniqueIds}::uuid[])
      ORDER BY id ASC
      FOR SHARE
    `;
    const byId = new Map(rows.map((r) => [r.id, r]));
    for (const id of uniqueIds) {
      const row = byId.get(id);
      if (!row || !row.is_active) {
        throw new UnprocessableEntityException(
          `ChargeCode ${id} is missing or inactive`,
        );
      }
    }
  }

  private async lockAndValidateActiveCurrencies(
    tx: Prisma.TransactionClient,
    currencyIds: string[],
  ): Promise<
    Map<string, { id: string; is_active: boolean; decimal_places: number }>
  > {
    const uniqueIds = Array.from(new Set(currencyIds)).sort((a, b) =>
      a.localeCompare(b),
    );
    const rows = await tx.$queryRaw<
      Array<{ id: string; is_active: boolean; decimal_places: number }>
    >`
      SELECT id, is_active, decimal_places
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

  private async validateCurrencyAndFx(
    tx: Prisma.TransactionClient,
    params: {
      currencyId: string;
      baseCurrencyId: string;
      exchangeRateInput?: string;
      exchangeRateId: string | null;
      isManualRateOverride: boolean;
      allowManualFxOverride: boolean;
    },
  ): Promise<{
    baseDecimalPlaces: number;
    exchangeRate: Prisma.Decimal;
    isManualOverride: boolean;
  }> {
    const byId = await this.lockAndValidateActiveCurrencies(tx, [
      params.currencyId,
      params.baseCurrencyId,
    ]);
    const baseCur = byId.get(params.baseCurrencyId)!;

    const exchangeRate = params.exchangeRateInput
      ? new Prisma.Decimal(params.exchangeRateInput)
      : new Prisma.Decimal(1);

    if (exchangeRate.lte(0)) {
      throw new UnprocessableEntityException('exchangeRate must be positive');
    }

    if (params.currencyId === params.baseCurrencyId) {
      if (!exchangeRate.eq(1)) {
        throw new UnprocessableEntityException(
          'Base-currency journal must have exchangeRate = 1',
        );
      }
      if (params.isManualRateOverride) {
        throw new UnprocessableEntityException(
          'Base-currency journal cannot set isManualRateOverride',
        );
      }
    } else if (
      params.isManualRateOverride &&
      !params.allowManualFxOverride
    ) {
      throw new UnprocessableEntityException(
        'Manual FX rate override is disabled by workflow policy',
      );
    }

    return {
      baseDecimalPlaces: baseCur.decimal_places,
      exchangeRate,
      isManualOverride: params.isManualRateOverride,
    };
  }

  private async validateOptionalHeaderReferences(
    tx: Prisma.TransactionClient,
    params: { branchId: string | null; exchangeRateId: string | null },
  ): Promise<void> {
    if (params.branchId) {
      const branchRows = await tx.$queryRaw<
        Array<{ id: string; is_active: boolean }>
      >`
        SELECT id, is_active
        FROM branches
        WHERE id = ${params.branchId}::uuid
        FOR SHARE
      `;
      if (branchRows.length === 0 || !branchRows[0].is_active) {
        throw new UnprocessableEntityException(
          `Branch ${params.branchId} is missing or inactive`,
        );
      }
    }
    if (params.exchangeRateId) {
      const rate = await tx.exchangeRate.findUnique({
        where: { id: params.exchangeRateId },
        select: { id: true },
      });
      if (!rate) {
        throw new UnprocessableEntityException(
          `ExchangeRate ${params.exchangeRateId} not found`,
        );
      }
    }
  }

  private async lockAndValidatePostingAccounts(
    tx: Prisma.TransactionClient,
    sortedAccountIds: string[],
    requireActive = true,
  ): Promise<Map<string, LockedAccountRow>> {
    const lockedMap = new Map<string, LockedAccountRow>();
    for (const accountId of sortedAccountIds) {
      const rows = await tx.$queryRaw<LockedAccountRow[]>`
        SELECT id, account_type, is_posting, is_active
        FROM chart_of_accounts
        WHERE id = ${accountId}::uuid
        FOR SHARE
      `;
      if (rows.length === 0) {
        throw new UnprocessableEntityException(
          `Ledger account ${accountId} not found`,
        );
      }
      if (!rows[0].is_posting || (requireActive && !rows[0].is_active)) {
        throw new UnprocessableEntityException(
          `Ledger account ${accountId} must be ${requireActive ? 'active and ' : ''}a posting account`,
        );
      }
      lockedMap.set(accountId, rows[0]);
    }
    return lockedMap;
  }

  private async prepareAndValidateLines(
    tx: Prisma.TransactionClient,
    params: {
      lines: JournalLineInputDto[];
      exchangeRate: Prisma.Decimal;
      baseDecimalPlaces: number;
      fxGainLossAccountId: string | null;
    },
  ) {
    if (params.lines.length < 2) {
      throw new UnprocessableEntityException(
        'Journal entry must contain at least 2 lines',
      );
    }

    const accountIdsToLock = new Set<string>(
      params.lines.map((l) => l.accountId),
    );
    if (params.fxGainLossAccountId) {
      accountIdsToLock.add(params.fxGainLossAccountId);
    }
    const sortedAccountIds = Array.from(accountIdsToLock).sort((a, b) =>
      a.localeCompare(b),
    );
    await this.lockAndValidatePostingAccounts(tx, sortedAccountIds);

    let sumTxDebit = new Prisma.Decimal(0);
    let sumTxCredit = new Prisma.Decimal(0);
    let sumBaseDebit = new Prisma.Decimal(0);
    let sumBaseCredit = new Prisma.Decimal(0);

    const preparedLines: Array<{
      lineNumber: number;
      accountId: string;
      description: string | null;
      debitAmount: Prisma.Decimal;
      creditAmount: Prisma.Decimal;
      debitBase: Prisma.Decimal;
      creditBase: Prisma.Decimal;
      isRoundingAdjustment: boolean;
      jobId: string | null;
      customerId: string | null;
      vendorId: string | null;
      taxTypeId: string | null;
      chargeCodeId: string | null;
    }> = [];

    for (let i = 0; i < params.lines.length; i += 1) {
      const line = params.lines[i];
      const debitAmt = new Prisma.Decimal(line.debitAmount);
      const creditAmt = new Prisma.Decimal(line.creditAmount);

      if (debitAmt.lt(0) || creditAmt.lt(0)) {
        throw new UnprocessableEntityException(
          `Line ${i + 1}: monetary amounts cannot be negative`,
        );
      }
      const isDebitOnly = debitAmt.gt(0) && creditAmt.eq(0);
      const isCreditOnly = creditAmt.gt(0) && debitAmt.eq(0);
      if (!isDebitOnly && !isCreditOnly) {
        throw new UnprocessableEntityException(
          `Line ${i + 1}: must have strictly positive debitAmount OR creditAmount (not both or zero)`,
        );
      }

      const debitBase = isDebitOnly
        ? debitAmt
            .mul(params.exchangeRate)
            .toDecimalPlaces(
              params.baseDecimalPlaces,
              Prisma.Decimal.ROUND_HALF_UP,
            )
        : new Prisma.Decimal(0);
      const creditBase = isCreditOnly
        ? creditAmt
            .mul(params.exchangeRate)
            .toDecimalPlaces(
              params.baseDecimalPlaces,
              Prisma.Decimal.ROUND_HALF_UP,
            )
        : new Prisma.Decimal(0);

      sumTxDebit = sumTxDebit.add(debitAmt);
      sumTxCredit = sumTxCredit.add(creditAmt);
      sumBaseDebit = sumBaseDebit.add(debitBase);
      sumBaseCredit = sumBaseCredit.add(creditBase);

      preparedLines.push({
        lineNumber: i + 1,
        accountId: line.accountId,
        description: line.description ?? null,
        debitAmount: debitAmt,
        creditAmount: creditAmt,
        debitBase,
        creditBase,
        isRoundingAdjustment: false,
        jobId: line.jobId ?? null,
        customerId: line.customerId ?? null,
        vendorId: line.vendorId ?? null,
        taxTypeId: line.taxTypeId ?? null,
        chargeCodeId: line.chargeCodeId ?? null,
      });
    }

    if (sumTxDebit.lte(0) || !sumTxDebit.eq(sumTxCredit)) {
      throw new UnprocessableEntityException(
        'Transaction currency debits must be positive and equal credits',
      );
    }

    if (!sumBaseDebit.eq(sumBaseCredit)) {
      if (!params.fxGainLossAccountId) {
        throw new UnprocessableEntityException(
          'Base currency rounding difference requires fxGainLossAccountId on active accounting config',
        );
      }
      const diff = sumBaseDebit.sub(sumBaseCredit);
      const adjDebit = diff.lt(0) ? diff.abs() : new Prisma.Decimal(0);
      const adjCredit = diff.gt(0) ? diff : new Prisma.Decimal(0);
      sumBaseDebit = sumBaseDebit.add(adjDebit);
      sumBaseCredit = sumBaseCredit.add(adjCredit);

      preparedLines.push({
        lineNumber: preparedLines.length + 1,
        accountId: params.fxGainLossAccountId,
        description: 'FX base currency rounding adjustment',
        debitAmount: new Prisma.Decimal(0),
        creditAmount: new Prisma.Decimal(0),
        debitBase: adjDebit,
        creditBase: adjCredit,
        isRoundingAdjustment: true,
        jobId: null,
        customerId: null,
        vendorId: null,
        taxTypeId: null,
        chargeCodeId: null,
      });
    }

    return {
      lines: preparedLines,
      totalDebitBase: sumBaseDebit,
      totalCreditBase: sumBaseCredit,
    };
  }

  private async allocateJournalEntryNumber(
    tx: Prisma.TransactionClient,
  ): Promise<string> {
    const rows = await tx.$queryRaw<Array<{ seq: bigint }>>`
      SELECT nextval('seq_journal_entry_number') AS seq
    `;
    return `JE-${String(rows[0].seq).padStart(6, '0')}`;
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

  private rethrowDatabaseError(err: unknown): never {
    if (err instanceof Prisma.PrismaClientKnownRequestError) {
      if (err.code === 'P2002') {
        throw new ConflictException(
          'Journal state or sequence uniqueness conflict',
        );
      }
      if (err.code === 'P2003') {
        throw new UnprocessableEntityException(
          'Invalid foreign key reference in journal entry',
        );
      }
    }
    if (
      err instanceof Prisma.PrismaClientUnknownRequestError &&
      err.message.includes('23514')
    ) {
      throw new UnprocessableEntityException(
        'Journal entry rejected by database integrity constraint',
      );
    }
    throw err;
  }
}
