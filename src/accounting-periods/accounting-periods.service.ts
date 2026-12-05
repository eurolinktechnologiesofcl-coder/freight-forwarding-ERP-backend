import {
  BadRequestException,
  ConflictException,
  Injectable,
  NotFoundException,
} from '@nestjs/common';
import { AccountingPeriodStatus, FiscalYearStatus, type Prisma } from '@prisma/client';
import { PrismaService } from '../database/prisma.service.js';
import type { CreateAccountingPeriodDto } from './dto/create-accounting-period.dto.js';
import type { GenerateMonthlyPeriodsDto } from './dto/generate-monthly-periods.dto.js';
import type { ListAccountingPeriodsQueryDto } from './dto/list-accounting-periods-query.dto.js';
import type { ReopenAccountingPeriodDto } from './dto/reopen-accounting-period.dto.js';
import type { UpdateAccountingPeriodDto } from './dto/update-accounting-period.dto.js';

interface LockedFiscalYearRow {
  id: string;
  code: string;
  start_date: Date;
  end_date: Date;
  status: FiscalYearStatus;
}

interface LockedAccountingPeriodRow {
  id: string;
  fiscal_year_id: string;
  period_code: string;
  name: string;
  start_date: Date;
  end_date: Date;
  status: AccountingPeriodStatus;
}

const MONTH_NAMES = [
  'January',
  'February',
  'March',
  'April',
  'May',
  'June',
  'July',
  'August',
  'September',
  'October',
  'November',
  'December',
] as const;

const PERIOD_SELECT = {
  id: true,
  fiscalYearId: true,
  periodCode: true,
  name: true,
  startDate: true,
  endDate: true,
  status: true,
  closedById: true,
  closedAt: true,
  reopenedById: true,
  reopenedAt: true,
  reopenedReason: true,
  createdAt: true,
  updatedAt: true,
  fiscalYear: {
    select: {
      id: true,
      code: true,
      name: true,
      startDate: true,
      endDate: true,
      status: true,
    },
  },
  closedBy: {
    select: {
      id: true,
      name: true,
    },
  },
  reopenedBy: {
    select: {
      id: true,
      name: true,
    },
  },
} as const;

export type AccountingPeriodView = Prisma.AccountingPeriodGetPayload<{
  select: typeof PERIOD_SELECT;
}>;

export interface PaginatedAccountingPeriods {
  data: AccountingPeriodView[];
  meta: {
    page: number;
    limit: number;
    total: number;
    totalPages: number;
  };
}

@Injectable()
export class AccountingPeriodsService {
  constructor(private readonly prisma: PrismaService) {}

  async createPeriod(
    dto: CreateAccountingPeriodDto,
    actorId: string,
  ): Promise<AccountingPeriodView> {
    const startDate = this.parseUtcDate(dto.startDate, 'startDate');
    const endDate = this.parseUtcDate(dto.endDate, 'endDate');

    if (endDate < startDate) {
      throw new BadRequestException('Accounting period endDate cannot be before startDate');
    }

    try {
      return await this.prisma.$transaction(async (tx) => {
        await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtext('accounting_periods:calendar'))`;

        // Canonical lock order: fiscal_years (FOR SHARE) BEFORE accounting_periods
        const fy = await this.lockFiscalYearForShare(tx, dto.fiscalYearId);
        if (fy.status !== FiscalYearStatus.OPEN) {
          throw new ConflictException('Cannot create accounting periods in a closed fiscal year');
        }

        this.assertWithinFiscalYear(startDate, endDate, fy);

        const overlapping = await tx.accountingPeriod.findFirst({
          where: {
            startDate: { lte: endDate },
            endDate: { gte: startDate },
          },
          select: { id: true, periodCode: true },
        });
        if (overlapping) {
          throw new ConflictException(
            `Accounting period dates overlap with existing period "${overlapping.periodCode}"`,
          );
        }

        const created = await tx.accountingPeriod.create({
          data: {
            fiscalYearId: dto.fiscalYearId,
            periodCode: dto.periodCode,
            name: dto.name,
            startDate,
            endDate,
            status: AccountingPeriodStatus.OPEN,
          },
          select: PERIOD_SELECT,
        });

        await tx.auditLog.create({
          data: {
            userId: actorId,
            module: 'ACCOUNTING_PERIODS',
            action: 'ACCOUNTING_PERIOD_CREATED',
            description: JSON.stringify({
              periodId: created.id,
              fiscalYearId: created.fiscalYearId,
              after: {
                periodCode: created.periodCode,
                name: created.name,
                startDate: this.formatUtcDate(created.startDate),
                endDate: this.formatUtcDate(created.endDate),
                status: created.status,
              },
            }),
          },
        });

        return created;
      });
    } catch (error) {
      this.rethrowKnownDbError(error, dto.periodCode);
    }
  }

  async generateMonthlyPeriods(
    dto: GenerateMonthlyPeriodsDto,
    actorId: string,
  ): Promise<AccountingPeriodView[]> {
    try {
      return await this.prisma.$transaction(async (tx) => {
        await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtext('accounting_periods:calendar'))`;

        // Canonical lock order: fiscal_years (FOR SHARE) BEFORE accounting_periods
        const fy = await this.lockFiscalYearForShare(tx, dto.fiscalYearId);
        if (fy.status !== FiscalYearStatus.OPEN) {
          throw new ConflictException('Cannot generate accounting periods for a closed fiscal year');
        }

        const existingCount = await tx.accountingPeriod.count({
          where: { fiscalYearId: dto.fiscalYearId },
        });
        if (existingCount > 0) {
          throw new ConflictException(
            'Accounting periods already exist for this fiscal year; cannot auto-generate duplicates',
          );
        }

        const prefix = (dto.codePrefix ?? fy.code).trim().toUpperCase().slice(0, 20);
        const slices = this.buildMonthlySlices(fy.start_date, fy.end_date, prefix);

        // Validate full proposed set before inserting any row
        for (const slice of slices) {
          this.assertWithinFiscalYear(slice.startDate, slice.endDate, fy);
        }

        const fyStart = fy.start_date;
        const fyEnd = fy.end_date;
        const globalOverlap = await tx.accountingPeriod.findFirst({
          where: {
            startDate: { lte: fyEnd },
            endDate: { gte: fyStart },
          },
          select: { id: true, periodCode: true },
        });
        if (globalOverlap) {
          throw new ConflictException(
            `Proposed periods overlap with existing period "${globalOverlap.periodCode}"`,
          );
        }

        const createdPeriods: AccountingPeriodView[] = [];
        for (const slice of slices) {
          const created = await tx.accountingPeriod.create({
            data: {
              fiscalYearId: dto.fiscalYearId,
              periodCode: slice.periodCode,
              name: slice.name,
              startDate: slice.startDate,
              endDate: slice.endDate,
              status: AccountingPeriodStatus.OPEN,
            },
            select: PERIOD_SELECT,
          });
          createdPeriods.push(created);
        }

        await tx.auditLog.create({
          data: {
            userId: actorId,
            module: 'ACCOUNTING_PERIODS',
            action: 'ACCOUNTING_PERIODS_MONTHLY_GENERATED',
            description: JSON.stringify({
              fiscalYearId: dto.fiscalYearId,
              count: createdPeriods.length,
              periodCodes: createdPeriods.map((p) => p.periodCode),
            }),
          },
        });

        return createdPeriods;
      });
    } catch (error) {
      this.rethrowKnownDbError(error);
    }
  }

  async listPeriods(query: ListAccountingPeriodsQueryDto): Promise<PaginatedAccountingPeriods> {
    const page = query.page ?? 1;
    const limit = query.limit ?? 50;
    const skip = (page - 1) * limit;

    const where: Prisma.AccountingPeriodWhereInput = {};
    if (query.fiscalYearId !== undefined) {
      where.fiscalYearId = query.fiscalYearId;
    }
    if (query.status !== undefined) {
      where.status = query.status;
    }

    const [data, total] = await Promise.all([
      this.prisma.accountingPeriod.findMany({
        where,
        select: PERIOD_SELECT,
        orderBy: [{ startDate: 'asc' }],
        skip,
        take: limit,
      }),
      this.prisma.accountingPeriod.count({ where }),
    ]);

    return {
      data,
      meta: {
        page,
        limit,
        total,
        totalPages: total === 0 ? 0 : Math.ceil(total / limit),
      },
    };
  }

  async getPeriodById(id: string): Promise<AccountingPeriodView> {
    const period = await this.prisma.accountingPeriod.findUnique({
      where: { id },
      select: PERIOD_SELECT,
    });

    if (!period) {
      throw new NotFoundException('Accounting period not found');
    }

    return period;
  }

  async updatePeriod(
    id: string,
    dto: UpdateAccountingPeriodDto,
    actorId: string,
  ): Promise<AccountingPeriodView> {
    try {
      return await this.prisma.$transaction(async (tx) => {
        await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtext('accounting_periods:calendar'))`;

        const existingLookup = await tx.accountingPeriod.findUnique({
          where: { id },
          select: { fiscalYearId: true },
        });
        if (!existingLookup) {
          throw new NotFoundException('Accounting period not found');
        }

        // Canonical lock order: fiscal_years (FOR SHARE) BEFORE accounting_periods (FOR UPDATE)
        const fy = await this.lockFiscalYearForShare(tx, existingLookup.fiscalYearId);
        const current = await this.lockPeriodForUpdate(tx, id);

        if (fy.status !== FiscalYearStatus.OPEN) {
          throw new ConflictException('Cannot update periods in a closed fiscal year');
        }
        if (current.status !== AccountingPeriodStatus.OPEN) {
          throw new ConflictException('Cannot modify a closed accounting period');
        }

        const nextStartDate =
          dto.startDate !== undefined
            ? this.parseUtcDate(dto.startDate, 'startDate')
            : current.start_date;
        const nextEndDate =
          dto.endDate !== undefined
            ? this.parseUtcDate(dto.endDate, 'endDate')
            : current.end_date;

        if (nextEndDate < nextStartDate) {
          throw new BadRequestException('Accounting period endDate cannot be before startDate');
        }

        const datesChanged =
          nextStartDate.getTime() !== current.start_date.getTime() ||
          nextEndDate.getTime() !== current.end_date.getTime();

        if (datesChanged) {
          this.assertWithinFiscalYear(nextStartDate, nextEndDate, fy);

          const overlapping = await tx.accountingPeriod.findFirst({
            where: {
              id: { not: id },
              startDate: { lte: nextEndDate },
              endDate: { gte: nextStartDate },
            },
            select: { id: true, periodCode: true },
          });
          if (overlapping) {
            throw new ConflictException(
              `Accounting period dates overlap with existing period "${overlapping.periodCode}"`,
            );
          }
        }

        const updateData: Prisma.AccountingPeriodUpdateInput = {};
        if (dto.periodCode !== undefined) updateData.periodCode = dto.periodCode;
        if (dto.name !== undefined) updateData.name = dto.name;
        if (dto.startDate !== undefined) updateData.startDate = nextStartDate;
        if (dto.endDate !== undefined) updateData.endDate = nextEndDate;

        const updated = await tx.accountingPeriod.update({
          where: { id },
          data: updateData,
          select: PERIOD_SELECT,
        });

        await tx.auditLog.create({
          data: {
            userId: actorId,
            module: 'ACCOUNTING_PERIODS',
            action: 'ACCOUNTING_PERIOD_UPDATED',
            description: JSON.stringify({
              periodId: updated.id,
              fiscalYearId: updated.fiscalYearId,
              before: {
                periodCode: current.period_code,
                name: current.name,
                startDate: this.formatUtcDate(current.start_date),
                endDate: this.formatUtcDate(current.end_date),
              },
              after: {
                periodCode: updated.periodCode,
                name: updated.name,
                startDate: this.formatUtcDate(updated.startDate),
                endDate: this.formatUtcDate(updated.endDate),
              },
            }),
          },
        });

        return updated;
      });
    } catch (error) {
      this.rethrowKnownDbError(error, dto.periodCode);
    }
  }

  async closePeriod(id: string, actorId: string): Promise<AccountingPeriodView> {
    return this.prisma.$transaction(async (tx) => {
      const existingLookup = await tx.accountingPeriod.findUnique({
        where: { id },
        select: { fiscalYearId: true },
      });
      if (!existingLookup) {
        throw new NotFoundException('Accounting period not found');
      }

      // Canonical lock order: fiscal_years (FOR SHARE) BEFORE accounting_periods (FOR UPDATE)
      await this.lockFiscalYearForShare(tx, existingLookup.fiscalYearId);
      const current = await this.lockPeriodForUpdate(tx, id);

      if (current.status !== AccountingPeriodStatus.OPEN) {
        throw new ConflictException('Accounting period is already closed');
      }

      const closedAt = new Date();
      const closed = await tx.accountingPeriod.update({
        where: { id },
        data: {
          status: AccountingPeriodStatus.CLOSED,
          closedById: actorId,
          closedAt,
        },
        select: PERIOD_SELECT,
      });

      await tx.auditLog.create({
        data: {
          userId: actorId,
          module: 'ACCOUNTING_PERIODS',
          action: 'ACCOUNTING_PERIOD_CLOSED',
          description: JSON.stringify({
            periodId: closed.id,
            fiscalYearId: closed.fiscalYearId,
            before: { status: current.status },
            after: { status: closed.status, closedAt: closedAt.toISOString() },
          }),
        },
      });

      return closed;
    });
  }

  async reopenPeriod(
    id: string,
    dto: ReopenAccountingPeriodDto,
    actorId: string,
  ): Promise<AccountingPeriodView> {
    return this.prisma.$transaction(async (tx) => {
      const existingLookup = await tx.accountingPeriod.findUnique({
        where: { id },
        select: { fiscalYearId: true },
      });
      if (!existingLookup) {
        throw new NotFoundException('Accounting period not found');
      }

      // Canonical lock order: fiscal_years (FOR SHARE) BEFORE accounting_periods (FOR UPDATE)
      const fy = await this.lockFiscalYearForShare(tx, existingLookup.fiscalYearId);
      const current = await this.lockPeriodForUpdate(tx, id);

      if (fy.status !== FiscalYearStatus.OPEN) {
        throw new ConflictException('Cannot reopen an accounting period in a closed fiscal year');
      }
      if (current.status !== AccountingPeriodStatus.CLOSED) {
        throw new ConflictException('Only closed accounting periods can be reopened');
      }

      const reopenedAt = new Date();
      const reopened = await tx.accountingPeriod.update({
        where: { id },
        data: {
          status: AccountingPeriodStatus.OPEN,
          reopenedById: actorId,
          reopenedAt,
          reopenedReason: dto.reason,
        },
        select: PERIOD_SELECT,
      });

      await tx.auditLog.create({
        data: {
          userId: actorId,
          module: 'ACCOUNTING_PERIODS',
          action: 'ACCOUNTING_PERIOD_REOPENED',
          description: JSON.stringify({
            periodId: reopened.id,
            fiscalYearId: reopened.fiscalYearId,
            reason: dto.reason,
            before: { status: current.status },
            after: { status: reopened.status, reopenedAt: reopenedAt.toISOString() },
          }),
        },
      });

      return reopened;
    });
  }

  private async lockFiscalYearForShare(
    tx: Prisma.TransactionClient,
    fiscalYearId: string,
  ): Promise<LockedFiscalYearRow> {
    const rows = await tx.$queryRaw<LockedFiscalYearRow[]>`
      SELECT id, code, start_date, end_date, status
      FROM fiscal_years
      WHERE id = ${fiscalYearId}::uuid
      FOR SHARE
    `;
    const fy = rows[0];
    if (!fy) {
      throw new NotFoundException('Referenced fiscal year does not exist');
    }
    return fy;
  }

  private async lockPeriodForUpdate(
    tx: Prisma.TransactionClient,
    periodId: string,
  ): Promise<LockedAccountingPeriodRow> {
    const rows = await tx.$queryRaw<LockedAccountingPeriodRow[]>`
      SELECT id, fiscal_year_id, period_code, name, start_date, end_date, status
      FROM accounting_periods
      WHERE id = ${periodId}::uuid
      FOR UPDATE
    `;
    const period = rows[0];
    if (!period) {
      throw new NotFoundException('Accounting period not found');
    }
    return period;
  }

  private assertWithinFiscalYear(
    startDate: Date,
    endDate: Date,
    fy: LockedFiscalYearRow,
  ): void {
    if (startDate < fy.start_date || endDate > fy.end_date) {
      throw new BadRequestException(
        `Accounting period dates (${this.formatUtcDate(startDate)} to ${this.formatUtcDate(endDate)}) must be contained within fiscal year "${fy.code}" (${this.formatUtcDate(fy.start_date)} to ${this.formatUtcDate(fy.end_date)})`,
      );
    }
  }

  private buildMonthlySlices(
    fyStart: Date,
    fyEnd: Date,
    prefix: string,
  ): Array<{ periodCode: string; name: string; startDate: Date; endDate: Date }> {
    const slices: Array<{ periodCode: string; name: string; startDate: Date; endDate: Date }> = [];
    let cursor = new Date(fyStart.getTime());

    while (cursor <= fyEnd) {
      const year = cursor.getUTCFullYear();
      const month = cursor.getUTCMonth();
      const monthEnd = new Date(Date.UTC(year, month + 1, 0));
      const sliceEnd = monthEnd <= fyEnd ? monthEnd : new Date(fyEnd.getTime());
      const mm = String(month + 1).padStart(2, '0');

      slices.push({
        periodCode: `${prefix}-${year}-${mm}`,
        name: `${MONTH_NAMES[month]} ${year}`,
        startDate: new Date(cursor.getTime()),
        endDate: sliceEnd,
      });

      cursor = new Date(Date.UTC(year, month + 1, 1));
    }

    return slices;
  }

  private parseUtcDate(value: string, fieldName: string): Date {
    const date = new Date(`${value}T00:00:00.000Z`);
    if (Number.isNaN(date.getTime()) || this.formatUtcDate(date) !== value) {
      throw new BadRequestException(`${fieldName} is not a valid calendar date`);
    }
    return date;
  }

  private formatUtcDate(date: Date): string {
    return date.toISOString().slice(0, 10);
  }

  private rethrowKnownDbError(error: unknown, periodCode?: string): never {
    if (typeof error === 'object' && error !== null) {
      const errCode = (error as { code?: unknown }).code;
      const metaCode = (error as { meta?: { code?: unknown } }).meta?.code;
      if (errCode === 'P2002') {
        throw new ConflictException(
          periodCode
            ? `Accounting period code "${periodCode}" already exists`
            : 'Duplicate accounting period code or name within fiscal year',
        );
      }
      if (errCode === '23P01' || metaCode === '23P01') {
        throw new ConflictException(
          'Accounting period dates overlap with an existing accounting period',
        );
      }
      if (errCode === '23514' || metaCode === '23514') {
        throw new BadRequestException(
          'Accounting period dates violate fiscal year containment or date range constraints',
        );
      }
    }
    throw error;
  }
}
