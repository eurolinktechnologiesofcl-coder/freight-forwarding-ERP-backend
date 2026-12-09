import { UnprocessableEntityException } from '@nestjs/common';
import type { Prisma } from '@prisma/client';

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

/**
 * Resolves the open accounting period for `transactionDate` and acquires
 * `FOR SHARE` row locks in canonical order (`fiscal_years` -> `accounting_periods`)
 * so concurrent `closePeriod` transactions cannot commit a period closure
 * while a posting transaction is in flight.
 */
export async function lockAndValidateOpenPeriodByDate(
  tx: Prisma.TransactionClient,
  transactionDate: Date,
  errorMessage: string,
): Promise<{ id: string; fiscalYearId: string }> {
  const dateOnly = new Date(
    Date.UTC(
      transactionDate.getUTCFullYear(),
      transactionDate.getUTCMonth(),
      transactionDate.getUTCDate(),
    ),
  );

  const candidate = await tx.accountingPeriod.findFirst({
    where: {
      status: 'OPEN',
      startDate: { lte: dateOnly },
      endDate: { gte: dateOnly },
      fiscalYear: { status: 'OPEN' },
    },
    select: { id: true, fiscalYearId: true },
    orderBy: [{ startDate: 'asc' }],
  });

  if (!candidate) {
    throw new UnprocessableEntityException(errorMessage);
  }

  // Canonical lock order: fiscal_years (FOR SHARE) -> accounting_periods (FOR SHARE)
  const fyRows = await tx.$queryRaw<LockedFiscalYearRow[]>`
    SELECT id, status::text AS status, start_date, end_date
    FROM fiscal_years
    WHERE id = ${candidate.fiscalYearId}::uuid
    FOR SHARE
  `;
  if (
    fyRows.length === 0 ||
    fyRows[0].status !== 'OPEN' ||
    dateOnly < fyRows[0].start_date ||
    dateOnly > fyRows[0].end_date
  ) {
    throw new UnprocessableEntityException(errorMessage);
  }

  const apRows = await tx.$queryRaw<LockedAccountingPeriodRow[]>`
    SELECT id, fiscal_year_id, status::text AS status, start_date, end_date
    FROM accounting_periods
    WHERE id = ${candidate.id}::uuid
    FOR SHARE
  `;
  if (
    apRows.length === 0 ||
    apRows[0].fiscal_year_id !== candidate.fiscalYearId ||
    apRows[0].status !== 'OPEN' ||
    dateOnly < apRows[0].start_date ||
    dateOnly > apRows[0].end_date
  ) {
    throw new UnprocessableEntityException(errorMessage);
  }

  return {
    id: apRows[0].id,
    fiscalYearId: apRows[0].fiscal_year_id,
  };
}
