import {
  Injectable,
  NotFoundException,
  UnprocessableEntityException,
} from '@nestjs/common';
import { AccountType, Prisma } from '@prisma/client';
import { PrismaService } from '../database/prisma.service.js';
import type { AccountActivityQueryDto } from './dto/account-activity-query.dto.js';
import type { GeneralLedgerQueryDto } from './dto/general-ledger-query.dto.js';
import { LedgerDateBasis } from './dto/ledger-query-common.js';
import type { TrialBalanceQueryDto } from './dto/trial-balance-query.dto.js';

export interface ResolvedDateRange {
  dateBasis: LedgerDateBasis;
  effectiveFromDate: Date | null;
  effectiveToDate: Date | null;
  scopeType: 'CUSTOM_RANGE' | 'ACCOUNTING_PERIOD' | 'FISCAL_YEAR' | 'ALL_HISTORY';
  fiscalYear: {
    id: string;
    code: string;
    name: string;
    startDate: string;
    endDate: string;
  } | null;
  accountingPeriod: {
    id: string;
    fiscalYearId: string;
    periodCode: string;
    name: string;
    startDate: string;
    endDate: string;
  } | null;
}

export interface BaseCurrencyInfo {
  id: string;
  code: string;
  name: string;
  decimalPlaces: number;
}

interface GeneralLedgerLineRow {
  line_id: string;
  journal_entry_id: string;
  entry_number: string | null;
  entry_date: Date;
  posting_date: Date;
  posted_at: Date;
  journal_description: string;
  line_number: number;
  line_description: string | null;
  journal_status: string;
  source_type: string;
  source_reference: string | null;
  currency_id: string;
  currency_code: string;
  currency_decimal_places: number;
  exchange_rate: Prisma.Decimal | string;
  debit_amount: Prisma.Decimal | string;
  credit_amount: Prisma.Decimal | string;
  debit_base: Prisma.Decimal | string;
  credit_base: Prisma.Decimal | string;
  cumulative_movement_base: Prisma.Decimal | string;
  is_rounding_adjustment: boolean;
  reversed_entry_id: string | null;
  reversal_reason: string | null;
  branch_id: string | null;
  branch_code: string | null;
  branch_name: string | null;
  job_id: string | null;
  job_no: string | null;
  customer_id: string | null;
  customer_code: string | null;
  customer_name: string | null;
  vendor_id: string | null;
  vendor_code: string | null;
  vendor_name: string | null;
  tax_type_id: string | null;
  tax_type_code: string | null;
  tax_type_name: string | null;
  charge_code_id: string | null;
  charge_code_code: string | null;
  charge_code_name: string | null;
}

interface TrialBalanceSqlRow {
  account_id: string;
  account_code: string;
  account_name: string;
  account_type: AccountType;
  is_active: boolean;
  opening_net_base: Prisma.Decimal | string;
  period_debit_base: Prisma.Decimal | string;
  period_credit_base: Prisma.Decimal | string;
  movement_line_count: bigint;
}

interface AccountActivitySqlRow {
  opening_net_base: Prisma.Decimal | string;
  total_debit_base: Prisma.Decimal | string;
  total_credit_base: Prisma.Decimal | string;
  transaction_count: bigint;
}

@Injectable()
export class LedgerService {
  constructor(private readonly prisma: PrismaService) {}

  async getGeneralLedger(query: GeneralLedgerQueryDto) {
    return this.prisma.$transaction(
      async (tx) => {
        const account = await tx.chartOfAccount.findUnique({
          where: { id: query.accountId },
          select: {
            id: true,
            accountCode: true,
            name: true,
            accountType: true,
            isPosting: true,
            isActive: true,
          },
        });
        if (!account) {
          throw new NotFoundException(
            `Ledger account ${query.accountId} not found`,
          );
        }

        const baseCurrency = await this.getActiveBaseCurrency(tx);
        const range = await this.resolveEffectiveDateRange(tx, query);

        const dateExpr = this.getDateExpression(range.dateBasis);
        const orderExpr = this.getOrderExpression(range.dateBasis);
        const outerOrderExpr = this.getOuterOrderExpression(range.dateBasis);

        const baseFilterClauses: Prisma.Sql[] = [
          Prisma.sql`jel.account_id = ${account.id}::uuid`,
          Prisma.sql`je.status IN ('POSTED'::"JournalEntryStatus", 'REVERSED'::"JournalEntryStatus")`,
        ];
        if (query.branchId) {
          baseFilterClauses.push(
            Prisma.sql`je.branch_id = ${query.branchId}::uuid`,
          );
        }
        if (query.jobId) {
          baseFilterClauses.push(
            Prisma.sql`jel.job_id = ${query.jobId}::uuid`,
          );
        }
        if (query.customerId) {
          baseFilterClauses.push(
            Prisma.sql`jel.customer_id = ${query.customerId}::uuid`,
          );
        }
        if (query.vendorId) {
          baseFilterClauses.push(
            Prisma.sql`jel.vendor_id = ${query.vendorId}::uuid`,
          );
        }
        if (query.taxTypeId) {
          baseFilterClauses.push(
            Prisma.sql`jel.tax_type_id = ${query.taxTypeId}::uuid`,
          );
        }
        if (query.chargeCodeId) {
          baseFilterClauses.push(
            Prisma.sql`jel.charge_code_id = ${query.chargeCodeId}::uuid`,
          );
        }
        if (query.sourceType) {
          baseFilterClauses.push(
            Prisma.sql`je.source_type = ${query.sourceType}::"JournalSourceType"`,
          );
        }

        const baseWhere = Prisma.join(baseFilterClauses, ' AND ');

        let openingBalance = new Prisma.Decimal(0);
        if (range.effectiveFromDate) {
          const openingRows = await tx.$queryRaw<
            Array<{ opening_net: Prisma.Decimal | string }>
          >`
            SELECT COALESCE(SUM(jel.debit_base - jel.credit_base), 0) AS opening_net
            FROM journal_entry_lines jel
            INNER JOIN journal_entries je ON je.id = jel.journal_entry_id
            WHERE ${baseWhere}
              AND ${dateExpr} < ${range.effectiveFromDate}::date
          `;
          openingBalance = new Prisma.Decimal(
            openingRows[0]?.opening_net ?? 0,
          );
        }

        const movementClauses: Prisma.Sql[] = [baseWhere];
        if (range.effectiveFromDate) {
          movementClauses.push(
            Prisma.sql`${dateExpr} >= ${range.effectiveFromDate}::date`,
          );
        }
        if (range.effectiveToDate) {
          movementClauses.push(
            Prisma.sql`${dateExpr} <= ${range.effectiveToDate}::date`,
          );
        }
        const movementWhere = Prisma.join(movementClauses, ' AND ');

        const aggRows = await tx.$queryRaw<
          Array<{
            total_count: bigint;
            total_debit_base: Prisma.Decimal | string;
            total_credit_base: Prisma.Decimal | string;
          }>
        >`
          SELECT
            COUNT(*) AS total_count,
            COALESCE(SUM(jel.debit_base), 0) AS total_debit_base,
            COALESCE(SUM(jel.credit_base), 0) AS total_credit_base
          FROM journal_entry_lines jel
          INNER JOIN journal_entries je ON je.id = jel.journal_entry_id
          WHERE ${movementWhere}
        `;

        const total = Number(aggRows[0]?.total_count ?? 0n);
        const totalDebitBase = new Prisma.Decimal(
          aggRows[0]?.total_debit_base ?? 0,
        );
        const totalCreditBase = new Prisma.Decimal(
          aggRows[0]?.total_credit_base ?? 0,
        );
        const closingBalance = openingBalance
          .add(totalDebitBase)
          .sub(totalCreditBase);

        const page = query.page ?? 1;
        const pageSize = query.pageSize ?? 50;
        const offset = (page - 1) * pageSize;

        const lineRows = await tx.$queryRaw<GeneralLedgerLineRow[]>`
          WITH ordered_lines AS (
            SELECT
              jel.id AS line_id,
              je.id AS journal_entry_id,
              je.entry_number,
              je.entry_date,
              je.posting_date,
              je.posted_at,
              je.description AS journal_description,
              jel.line_number,
              jel.description AS line_description,
              je.status::text AS journal_status,
              je.source_type::text AS source_type,
              je.source_reference,
              je.currency_id,
              c.code AS currency_code,
              c.decimal_places AS currency_decimal_places,
              je.exchange_rate,
              jel.debit_amount,
              jel.credit_amount,
              jel.debit_base,
              jel.credit_base,
              SUM(jel.debit_base - jel.credit_base) OVER (
                ORDER BY ${orderExpr}
                ROWS BETWEEN UNBOUNDED PRECEDING AND CURRENT ROW
              ) AS cumulative_movement_base,
              jel.is_rounding_adjustment,
              je.reversed_entry_id,
              je.reversal_reason,
              je.branch_id,
              b.code AS branch_code,
              b.name AS branch_name,
              jel.job_id,
              j.job_no,
              jel.customer_id,
              cust.code AS customer_code,
              cust.name AS customer_name,
              jel.vendor_id,
              v.code AS vendor_code,
              v.name AS vendor_name,
              jel.tax_type_id,
              tt.code AS tax_type_code,
              tt.name AS tax_type_name,
              jel.charge_code_id,
              cc.code AS charge_code_code,
              cc.name AS charge_code_name
            FROM journal_entry_lines jel
            INNER JOIN journal_entries je ON je.id = jel.journal_entry_id
            INNER JOIN currencies c ON c.id = je.currency_id
            LEFT JOIN branches b ON b.id = je.branch_id
            LEFT JOIN jobs j ON j.id = jel.job_id
            LEFT JOIN customers cust ON cust.id = jel.customer_id
            LEFT JOIN vendors v ON v.id = jel.vendor_id
            LEFT JOIN tax_types tt ON tt.id = jel.tax_type_id
            LEFT JOIN charge_codes cc ON cc.id = jel.charge_code_id
            WHERE ${movementWhere}
          )
          SELECT *
          FROM ordered_lines
          ORDER BY ${outerOrderExpr}
          LIMIT ${pageSize} OFFSET ${offset}
        `;

        const baseDec = baseCurrency.decimalPlaces;
        const rows = lineRows.map((row) => {
          const runningBalance = openingBalance.add(
            new Prisma.Decimal(row.cumulative_movement_base),
          );
          return {
            lineId: row.line_id,
            journalEntryId: row.journal_entry_id,
            entryNumber: row.entry_number,
            entryDate: this.formatDateOnly(row.entry_date),
            postingDate: this.formatDateOnly(row.posting_date),
            journalDescription: row.journal_description,
            lineNumber: row.line_number,
            lineDescription: row.line_description,
            journalStatus: row.journal_status,
            sourceType: row.source_type,
            sourceReference: row.source_reference,
            currency: {
              id: row.currency_id,
              code: row.currency_code,
              decimalPlaces: row.currency_decimal_places,
            },
            exchangeRate: new Prisma.Decimal(row.exchange_rate).toFixed(6),
            debitAmount: new Prisma.Decimal(row.debit_amount).toFixed(
              row.currency_decimal_places,
            ),
            creditAmount: new Prisma.Decimal(row.credit_amount).toFixed(
              row.currency_decimal_places,
            ),
            debitBase: new Prisma.Decimal(row.debit_base).toFixed(baseDec),
            creditBase: new Prisma.Decimal(row.credit_base).toFixed(baseDec),
            runningBalanceBase: runningBalance.toFixed(baseDec),
            isRoundingAdjustment: row.is_rounding_adjustment,
            reversedEntryId: row.reversed_entry_id,
            reversalReason: row.reversal_reason,
            branch: row.branch_id
              ? {
                  id: row.branch_id,
                  code: row.branch_code,
                  name: row.branch_name,
                }
              : null,
            job: row.job_id ? { id: row.job_id, jobNo: row.job_no } : null,
            customer: row.customer_id
              ? {
                  id: row.customer_id,
                  code: row.customer_code,
                  name: row.customer_name,
                }
              : null,
            vendor: row.vendor_id
              ? {
                  id: row.vendor_id,
                  code: row.vendor_code,
                  name: row.vendor_name,
                }
              : null,
            taxType: row.tax_type_id
              ? {
                  id: row.tax_type_id,
                  code: row.tax_type_code,
                  name: row.tax_type_name,
                }
              : null,
            chargeCode: row.charge_code_id
              ? {
                  id: row.charge_code_id,
                  code: row.charge_code_code,
                  name: row.charge_code_name,
                }
              : null,
          };
        });

        return {
          account,
          baseCurrency,
          dateBasis: range.dateBasis,
          scopeType: range.scopeType,
          effectiveFromDate: range.effectiveFromDate
            ? this.formatDateOnly(range.effectiveFromDate)
            : null,
          effectiveToDate: range.effectiveToDate
            ? this.formatDateOnly(range.effectiveToDate)
            : null,
          fiscalYear: range.fiscalYear,
          accountingPeriod: range.accountingPeriod,
          openingBalanceBase: openingBalance.toFixed(baseDec),
          totalDebitBase: totalDebitBase.toFixed(baseDec),
          totalCreditBase: totalCreditBase.toFixed(baseDec),
          closingBalanceBase: closingBalance.toFixed(baseDec),
          rows,
          pagination: {
            page,
            pageSize,
            total,
            totalPages: total === 0 ? 0 : Math.ceil(total / pageSize),
          },
        };
      },
      { isolationLevel: Prisma.TransactionIsolationLevel.RepeatableRead },
    );
  }

  async getTrialBalance(query: TrialBalanceQueryDto) {
    return this.prisma.$transaction(
      async (tx) => {
        const baseCurrency = await this.getActiveBaseCurrency(tx);
        const range = await this.resolveEffectiveDateRange(tx, query);

        const dateExpr = this.getDateExpression(range.dateBasis);
        const includeZeroBalances = query.includeZeroBalances ?? false;
        const includeInactive = query.includeInactive ?? true;

        const movementPredicates: Prisma.Sql[] = [
          Prisma.sql`je.id IS NOT NULL`,
        ];
        if (range.effectiveFromDate) {
          movementPredicates.push(
            Prisma.sql`${dateExpr} >= ${range.effectiveFromDate}::date`,
          );
        }
        if (range.effectiveToDate) {
          movementPredicates.push(
            Prisma.sql`${dateExpr} <= ${range.effectiveToDate}::date`,
          );
        }
        const movementCondition = Prisma.join(movementPredicates, ' AND ');

        const openingSelect = range.effectiveFromDate
          ? Prisma.sql`COALESCE(SUM(CASE WHEN je.id IS NOT NULL AND ${dateExpr} < ${range.effectiveFromDate}::date THEN jel.debit_base - jel.credit_base ELSE 0 END), 0)`
          : Prisma.sql`0::numeric`;

        const joinFilterClauses: Prisma.Sql[] = [
          Prisma.sql`je.status IN ('POSTED'::"JournalEntryStatus", 'REVERSED'::"JournalEntryStatus")`,
        ];
        if (query.branchId) {
          joinFilterClauses.push(
            Prisma.sql`je.branch_id = ${query.branchId}::uuid`,
          );
        }
        const joinFilter = Prisma.join(joinFilterClauses, ' AND ');

        const accountFilterClauses: Prisma.Sql[] = [
          Prisma.sql`coa.is_posting = true`,
        ];
        if (!includeInactive) {
          accountFilterClauses.push(Prisma.sql`coa.is_active = true`);
        }
        const accountWhere = Prisma.join(accountFilterClauses, ' AND ');

        const rawRows = await tx.$queryRaw<TrialBalanceSqlRow[]>`
          SELECT
            coa.id AS account_id,
            coa.account_code,
            coa.name AS account_name,
            coa.account_type,
            coa.is_active,
            ${openingSelect} AS opening_net_base,
            COALESCE(SUM(CASE WHEN ${movementCondition} THEN jel.debit_base ELSE 0 END), 0) AS period_debit_base,
            COALESCE(SUM(CASE WHEN ${movementCondition} THEN jel.credit_base ELSE 0 END), 0) AS period_credit_base,
            COUNT(CASE WHEN ${movementCondition} THEN 1 END) AS movement_line_count
          FROM chart_of_accounts coa
          LEFT JOIN journal_entry_lines jel ON jel.account_id = coa.id
          LEFT JOIN journal_entries je ON je.id = jel.journal_entry_id AND ${joinFilter}
          WHERE ${accountWhere}
          GROUP BY coa.id, coa.account_code, coa.name, coa.account_type, coa.is_active
          ORDER BY coa.account_code ASC, coa.id ASC
        `;

        const baseDec = baseCurrency.decimalPlaces;
        let totalOpeningDebit = new Prisma.Decimal(0);
        let totalOpeningCredit = new Prisma.Decimal(0);
        let totalPeriodDebit = new Prisma.Decimal(0);
        let totalPeriodCredit = new Prisma.Decimal(0);
        let totalClosingDebit = new Prisma.Decimal(0);
        let totalClosingCredit = new Prisma.Decimal(0);

        const rows: Array<{
          accountId: string;
          accountCode: string;
          accountName: string;
          accountType: AccountType;
          isActive: boolean;
          hasActivity: boolean;
          openingDebitBase: string;
          openingCreditBase: string;
          periodDebitBase: string;
          periodCreditBase: string;
          closingDebitBase: string;
          closingCreditBase: string;
        }> = [];

        for (const row of rawRows) {
          const openingNet = new Prisma.Decimal(row.opening_net_base);
          const openingSplit = this.splitNetDebitCredit(openingNet);
          const periodDebit = new Prisma.Decimal(row.period_debit_base);
          const periodCredit = new Prisma.Decimal(row.period_credit_base);
          const closingNet = openingNet.add(periodDebit).sub(periodCredit);
          const closingSplit = this.splitNetDebitCredit(closingNet);
          const hasActivity = Number(row.movement_line_count) > 0;

          totalOpeningDebit = totalOpeningDebit.add(openingSplit.debit);
          totalOpeningCredit = totalOpeningCredit.add(openingSplit.credit);
          totalPeriodDebit = totalPeriodDebit.add(periodDebit);
          totalPeriodCredit = totalPeriodCredit.add(periodCredit);
          totalClosingDebit = totalClosingDebit.add(closingSplit.debit);
          totalClosingCredit = totalClosingCredit.add(closingSplit.credit);

          const isAllZero =
            openingNet.isZero() &&
            periodDebit.isZero() &&
            periodCredit.isZero() &&
            closingNet.isZero() &&
            !hasActivity;

          if (!includeZeroBalances && isAllZero) {
            continue;
          }

          rows.push({
            accountId: row.account_id,
            accountCode: row.account_code,
            accountName: row.account_name,
            accountType: row.account_type,
            isActive: row.is_active,
            hasActivity,
            openingDebitBase: openingSplit.debit.toFixed(baseDec),
            openingCreditBase: openingSplit.credit.toFixed(baseDec),
            periodDebitBase: periodDebit.toFixed(baseDec),
            periodCreditBase: periodCredit.toFixed(baseDec),
            closingDebitBase: closingSplit.debit.toFixed(baseDec),
            closingCreditBase: closingSplit.credit.toFixed(baseDec),
          });
        }

        return {
          baseCurrency,
          dateBasis: range.dateBasis,
          scopeType: range.scopeType,
          effectiveFromDate: range.effectiveFromDate
            ? this.formatDateOnly(range.effectiveFromDate)
            : null,
          effectiveToDate: range.effectiveToDate
            ? this.formatDateOnly(range.effectiveToDate)
            : null,
          fiscalYear: range.fiscalYear,
          accountingPeriod: range.accountingPeriod,
          isAnalyticalSubset: false,
          rows,
          totals: {
            openingDebitBase: totalOpeningDebit.toFixed(baseDec),
            openingCreditBase: totalOpeningCredit.toFixed(baseDec),
            periodDebitBase: totalPeriodDebit.toFixed(baseDec),
            periodCreditBase: totalPeriodCredit.toFixed(baseDec),
            closingDebitBase: totalClosingDebit.toFixed(baseDec),
            closingCreditBase: totalClosingCredit.toFixed(baseDec),
          },
        };
      },
      { isolationLevel: Prisma.TransactionIsolationLevel.RepeatableRead },
    );
  }

  async getAccountActivity(accountId: string, query: AccountActivityQueryDto) {
    return this.prisma.$transaction(
      async (tx) => {
        const account = await tx.chartOfAccount.findUnique({
          where: { id: accountId },
          select: {
            id: true,
            accountCode: true,
            name: true,
            accountType: true,
            isPosting: true,
            isActive: true,
          },
        });
        if (!account) {
          throw new NotFoundException(`Ledger account ${accountId} not found`);
        }

        const baseCurrency = await this.getActiveBaseCurrency(tx);
        const range = await this.resolveEffectiveDateRange(tx, query);

        const dateExpr = this.getDateExpression(range.dateBasis);

        const filterClauses: Prisma.Sql[] = [
          Prisma.sql`jel.account_id = ${account.id}::uuid`,
          Prisma.sql`je.status IN ('POSTED'::"JournalEntryStatus", 'REVERSED'::"JournalEntryStatus")`,
        ];
        if (query.branchId) {
          filterClauses.push(
            Prisma.sql`je.branch_id = ${query.branchId}::uuid`,
          );
        }
        const baseWhere = Prisma.join(filterClauses, ' AND ');

        const movementPredicates: Prisma.Sql[] = [Prisma.sql`1 = 1`];
        if (range.effectiveFromDate) {
          movementPredicates.push(
            Prisma.sql`${dateExpr} >= ${range.effectiveFromDate}::date`,
          );
        }
        if (range.effectiveToDate) {
          movementPredicates.push(
            Prisma.sql`${dateExpr} <= ${range.effectiveToDate}::date`,
          );
        }
        const movementCondition = Prisma.join(movementPredicates, ' AND ');

        const openingSelect = range.effectiveFromDate
          ? Prisma.sql`COALESCE(SUM(CASE WHEN ${dateExpr} < ${range.effectiveFromDate}::date THEN jel.debit_base - jel.credit_base ELSE 0 END), 0)`
          : Prisma.sql`0::numeric`;

        const aggRows = await tx.$queryRaw<AccountActivitySqlRow[]>`
          SELECT
            ${openingSelect} AS opening_net_base,
            COALESCE(SUM(CASE WHEN ${movementCondition} THEN jel.debit_base ELSE 0 END), 0) AS total_debit_base,
            COALESCE(SUM(CASE WHEN ${movementCondition} THEN jel.credit_base ELSE 0 END), 0) AS total_credit_base,
            COUNT(CASE WHEN ${movementCondition} THEN 1 END) AS transaction_count
          FROM journal_entry_lines jel
          INNER JOIN journal_entries je ON je.id = jel.journal_entry_id
          WHERE ${baseWhere}
        `;

        const baseDec = baseCurrency.decimalPlaces;
        const openingBalance = new Prisma.Decimal(
          aggRows[0]?.opening_net_base ?? 0,
        );
        const totalDebit = new Prisma.Decimal(
          aggRows[0]?.total_debit_base ?? 0,
        );
        const totalCredit = new Prisma.Decimal(
          aggRows[0]?.total_credit_base ?? 0,
        );
        const closingBalance = openingBalance.add(totalDebit).sub(totalCredit);
        const transactionCount = Number(aggRows[0]?.transaction_count ?? 0n);

        return {
          account,
          baseCurrency,
          dateBasis: range.dateBasis,
          scopeType: range.scopeType,
          effectiveFromDate: range.effectiveFromDate
            ? this.formatDateOnly(range.effectiveFromDate)
            : null,
          effectiveToDate: range.effectiveToDate
            ? this.formatDateOnly(range.effectiveToDate)
            : null,
          fiscalYear: range.fiscalYear,
          accountingPeriod: range.accountingPeriod,
          openingBalanceBase: openingBalance.toFixed(baseDec),
          totalDebitBase: totalDebit.toFixed(baseDec),
          totalCreditBase: totalCredit.toFixed(baseDec),
          closingBalanceBase: closingBalance.toFixed(baseDec),
          transactionCount,
        };
      },
      { isolationLevel: Prisma.TransactionIsolationLevel.RepeatableRead },
    );
  }

  private async getActiveBaseCurrency(
    tx: Prisma.TransactionClient,
  ): Promise<BaseCurrencyInfo> {
    const config = await tx.accountingConfig.findFirst({
      where: { isActive: true },
      orderBy: { id: 'asc' },
      select: {
        baseCurrency: {
          select: {
            id: true,
            code: true,
            name: true,
            decimalPlaces: true,
          },
        },
      },
    });
    if (!config) {
      throw new UnprocessableEntityException(
        'No active accounting configuration found',
      );
    }
    return config.baseCurrency;
  }

  async resolveEffectiveDateRange(
    tx: Prisma.TransactionClient,
    params: {
      fromDate?: string;
      toDate?: string;
      dateBasis?: LedgerDateBasis;
      fiscalYearId?: string;
      accountingPeriodId?: string;
    },
  ): Promise<ResolvedDateRange> {
    const dateBasis = params.dateBasis ?? LedgerDateBasis.POSTING_DATE;

    let fy: {
      id: string;
      code: string;
      name: string;
      startDate: Date;
      endDate: Date;
    } | null = null;
    if (params.fiscalYearId) {
      fy = await tx.fiscalYear.findUnique({
        where: { id: params.fiscalYearId },
        select: {
          id: true,
          code: true,
          name: true,
          startDate: true,
          endDate: true,
        },
      });
      if (!fy) {
        throw new NotFoundException(
          `Fiscal year ${params.fiscalYearId} not found`,
        );
      }
    }

    let ap: {
      id: string;
      fiscalYearId: string;
      periodCode: string;
      name: string;
      startDate: Date;
      endDate: Date;
    } | null = null;
    if (params.accountingPeriodId) {
      ap = await tx.accountingPeriod.findUnique({
        where: { id: params.accountingPeriodId },
        select: {
          id: true,
          fiscalYearId: true,
          periodCode: true,
          name: true,
          startDate: true,
          endDate: true,
        },
      });
      if (!ap) {
        throw new NotFoundException(
          `Accounting period ${params.accountingPeriodId} not found`,
        );
      }
    }

    if (fy && ap && ap.fiscalYearId !== fy.id) {
      throw new UnprocessableEntityException(
        `Accounting period ${ap.id} does not belong to fiscal year ${fy.id}`,
      );
    }

    let effectiveFromDate = params.fromDate
      ? this.parseDateOnly(params.fromDate, 'fromDate')
      : null;
    let effectiveToDate = params.toDate
      ? this.parseDateOnly(params.toDate, 'toDate')
      : null;

    let scopeType: ResolvedDateRange['scopeType'] = 'ALL_HISTORY';
    if (ap) {
      if (effectiveFromDate) {
        if (effectiveFromDate < ap.startDate || effectiveFromDate > ap.endDate) {
          throw new UnprocessableEntityException(
            'fromDate must fall within the selected accounting period',
          );
        }
      } else {
        effectiveFromDate = ap.startDate;
      }

      if (effectiveToDate) {
        if (effectiveToDate < ap.startDate || effectiveToDate > ap.endDate) {
          throw new UnprocessableEntityException(
            'toDate must fall within the selected accounting period',
          );
        }
      } else {
        effectiveToDate = ap.endDate;
      }

      scopeType =
        params.fromDate || params.toDate ? 'CUSTOM_RANGE' : 'ACCOUNTING_PERIOD';
    } else if (fy) {
      if (effectiveFromDate) {
        if (effectiveFromDate < fy.startDate || effectiveFromDate > fy.endDate) {
          throw new UnprocessableEntityException(
            'fromDate must fall within the selected fiscal year',
          );
        }
      } else {
        effectiveFromDate = fy.startDate;
      }

      if (effectiveToDate) {
        if (effectiveToDate < fy.startDate || effectiveToDate > fy.endDate) {
          throw new UnprocessableEntityException(
            'toDate must fall within the selected fiscal year',
          );
        }
      } else {
        effectiveToDate = fy.endDate;
      }

      scopeType =
        params.fromDate || params.toDate ? 'CUSTOM_RANGE' : 'FISCAL_YEAR';
    } else if (effectiveFromDate || effectiveToDate) {
      scopeType = 'CUSTOM_RANGE';
    }

    if (
      effectiveFromDate &&
      effectiveToDate &&
      effectiveFromDate > effectiveToDate
    ) {
      throw new UnprocessableEntityException(
        'fromDate must not be later than toDate',
      );
    }

    return {
      dateBasis,
      effectiveFromDate,
      effectiveToDate,
      scopeType,
      fiscalYear: fy
        ? {
            id: fy.id,
            code: fy.code,
            name: fy.name,
            startDate: this.formatDateOnly(fy.startDate),
            endDate: this.formatDateOnly(fy.endDate),
          }
        : null,
      accountingPeriod: ap
        ? {
            id: ap.id,
            fiscalYearId: ap.fiscalYearId,
            periodCode: ap.periodCode,
            name: ap.name,
            startDate: this.formatDateOnly(ap.startDate),
            endDate: this.formatDateOnly(ap.endDate),
          }
        : null,
    };
  }

  splitNetDebitCredit(net: Prisma.Decimal): {
    debit: Prisma.Decimal;
    credit: Prisma.Decimal;
  } {
    if (net.gte(0)) {
      return { debit: net, credit: new Prisma.Decimal(0) };
    }
    return { debit: new Prisma.Decimal(0), credit: net.abs() };
  }

  private getDateExpression(dateBasis: LedgerDateBasis): Prisma.Sql {
    return dateBasis === LedgerDateBasis.ENTRY_DATE
      ? Prisma.sql`je.entry_date`
      : Prisma.sql`je.posting_date`;
  }

  private getOrderExpression(dateBasis: LedgerDateBasis): Prisma.Sql {
    return dateBasis === LedgerDateBasis.ENTRY_DATE
      ? Prisma.sql`je.entry_date ASC, je.posted_at ASC, je.entry_number ASC, je.id ASC, jel.line_number ASC`
      : Prisma.sql`je.posting_date ASC, je.posted_at ASC, je.entry_number ASC, je.id ASC, jel.line_number ASC`;
  }

  private getOuterOrderExpression(dateBasis: LedgerDateBasis): Prisma.Sql {
    return dateBasis === LedgerDateBasis.ENTRY_DATE
      ? Prisma.sql`entry_date ASC, posted_at ASC, entry_number ASC, journal_entry_id ASC, line_number ASC`
      : Prisma.sql`posting_date ASC, posted_at ASC, entry_number ASC, journal_entry_id ASC, line_number ASC`;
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

  private formatDateOnly(date: Date): string {
    return date.toISOString().slice(0, 10);
  }
}
