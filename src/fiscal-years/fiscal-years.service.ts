import {
  BadRequestException,
  ConflictException,
  Injectable,
  NotFoundException,
} from '@nestjs/common';
import { FiscalYearStatus, type Prisma } from '@prisma/client';
import { PrismaService } from '../database/prisma.service.js';
import type { CreateFiscalYearDto } from './dto/create-fiscal-year.dto.js';
import type { ListFiscalYearsQueryDto } from './dto/list-fiscal-years-query.dto.js';
import type { UpdateFiscalYearDto } from './dto/update-fiscal-year.dto.js';

interface LockedFiscalYearRow {
  id: string;
  code: string;
  name: string;
  start_date: Date;
  end_date: Date;
  status: FiscalYearStatus;
}

interface LockedChildPeriodRow {
  id: string;
  start_date: Date;
  end_date: Date;
}

const FISCAL_YEAR_SELECT = {
  id: true,
  code: true,
  name: true,
  startDate: true,
  endDate: true,
  status: true,
  createdAt: true,
  updatedAt: true,
  _count: {
    select: {
      periods: true,
    },
  },
} as const;

export type FiscalYearView = Prisma.FiscalYearGetPayload<{
  select: typeof FISCAL_YEAR_SELECT;
}>;

export interface PaginatedFiscalYears {
  data: FiscalYearView[];
  meta: {
    page: number;
    limit: number;
    total: number;
    totalPages: number;
  };
}

@Injectable()
export class FiscalYearsService {
  constructor(private readonly prisma: PrismaService) {}

  async createFiscalYear(
    dto: CreateFiscalYearDto,
    actorId: string,
  ): Promise<FiscalYearView> {
    const startDate = this.parseUtcDate(dto.startDate, 'startDate');
    const endDate = this.parseUtcDate(dto.endDate, 'endDate');

    if (endDate <= startDate) {
      throw new BadRequestException('Fiscal year endDate must be after startDate');
    }

    try {
      return await this.prisma.$transaction(async (tx) => {
        await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtext('fiscal_years:calendar'))`;

        const overlapping = await tx.fiscalYear.findFirst({
          where: {
            startDate: { lte: endDate },
            endDate: { gte: startDate },
          },
          select: { id: true, code: true },
        });
        if (overlapping) {
          throw new ConflictException(
            `Fiscal year dates overlap with existing fiscal year "${overlapping.code}"`,
          );
        }

        const created = await tx.fiscalYear.create({
          data: {
            code: dto.code,
            name: dto.name,
            startDate,
            endDate,
            status: FiscalYearStatus.OPEN,
          },
          select: FISCAL_YEAR_SELECT,
        });

        await tx.auditLog.create({
          data: {
            userId: actorId,
            module: 'FISCAL_YEARS',
            action: 'FISCAL_YEAR_CREATED',
            description: JSON.stringify({
              fiscalYearId: created.id,
              after: {
                code: created.code,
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
      this.rethrowKnownDbError(error, dto.code);
    }
  }

  async listFiscalYears(query: ListFiscalYearsQueryDto): Promise<PaginatedFiscalYears> {
    const page = query.page ?? 1;
    const limit = query.limit ?? 50;
    const skip = (page - 1) * limit;

    const where: Prisma.FiscalYearWhereInput = {};
    if (query.status !== undefined) {
      where.status = query.status;
    }

    const [data, total] = await Promise.all([
      this.prisma.fiscalYear.findMany({
        where,
        select: FISCAL_YEAR_SELECT,
        orderBy: [{ startDate: 'asc' }],
        skip,
        take: limit,
      }),
      this.prisma.fiscalYear.count({ where }),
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

  async getFiscalYearById(id: string): Promise<FiscalYearView> {
    const fiscalYear = await this.prisma.fiscalYear.findUnique({
      where: { id },
      select: FISCAL_YEAR_SELECT,
    });

    if (!fiscalYear) {
      throw new NotFoundException('Fiscal year not found');
    }

    return fiscalYear;
  }

  async updateFiscalYear(
    id: string,
    dto: UpdateFiscalYearDto,
    actorId: string,
  ): Promise<FiscalYearView> {
    try {
      return await this.prisma.$transaction(async (tx) => {
        await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtext('fiscal_years:calendar'))`;

        // Canonical lock order: fiscal_years (FOR UPDATE) BEFORE accounting_periods (FOR SHARE)
        const lockedRows = await tx.$queryRaw<LockedFiscalYearRow[]>`
          SELECT id, code, name, start_date, end_date, status
          FROM fiscal_years
          WHERE id = ${id}::uuid
          FOR UPDATE
        `;
        const current = lockedRows[0];
        if (!current) {
          throw new NotFoundException('Fiscal year not found');
        }
        if (current.status !== FiscalYearStatus.OPEN) {
          throw new ConflictException('Cannot modify a closed fiscal year');
        }

        const nextStartDate =
          dto.startDate !== undefined
            ? this.parseUtcDate(dto.startDate, 'startDate')
            : current.start_date;
        const nextEndDate =
          dto.endDate !== undefined
            ? this.parseUtcDate(dto.endDate, 'endDate')
            : current.end_date;

        if (nextEndDate <= nextStartDate) {
          throw new BadRequestException('Fiscal year endDate must be after startDate');
        }

        const datesChanged =
          nextStartDate.getTime() !== current.start_date.getTime() ||
          nextEndDate.getTime() !== current.end_date.getTime();

        if (datesChanged) {
          const childPeriods = await tx.$queryRaw<LockedChildPeriodRow[]>`
            SELECT id, start_date, end_date
            FROM accounting_periods
            WHERE fiscal_year_id = ${id}::uuid
            ORDER BY id ASC
            FOR SHARE
          `;

          const invalidChild = childPeriods.find(
            (p) => p.start_date < nextStartDate || p.end_date > nextEndDate,
          );
          if (invalidChild) {
            throw new ConflictException(
              'Cannot update fiscal year dates because existing accounting periods would fall outside the new range',
            );
          }

          const overlapping = await tx.fiscalYear.findFirst({
            where: {
              id: { not: id },
              startDate: { lte: nextEndDate },
              endDate: { gte: nextStartDate },
            },
            select: { id: true, code: true },
          });
          if (overlapping) {
            throw new ConflictException(
              `Fiscal year dates overlap with existing fiscal year "${overlapping.code}"`,
            );
          }
        }

        const updateData: Prisma.FiscalYearUpdateInput = {};
        if (dto.code !== undefined) updateData.code = dto.code;
        if (dto.name !== undefined) updateData.name = dto.name;
        if (dto.startDate !== undefined) updateData.startDate = nextStartDate;
        if (dto.endDate !== undefined) updateData.endDate = nextEndDate;

        const updated = await tx.fiscalYear.update({
          where: { id },
          data: updateData,
          select: FISCAL_YEAR_SELECT,
        });

        await tx.auditLog.create({
          data: {
            userId: actorId,
            module: 'FISCAL_YEARS',
            action: 'FISCAL_YEAR_UPDATED',
            description: JSON.stringify({
              fiscalYearId: updated.id,
              before: {
                code: current.code,
                name: current.name,
                startDate: this.formatUtcDate(current.start_date),
                endDate: this.formatUtcDate(current.end_date),
              },
              after: {
                code: updated.code,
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
      this.rethrowKnownDbError(error, dto.code);
    }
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

  private rethrowKnownDbError(error: unknown, code?: string): never {
    if (typeof error === 'object' && error !== null) {
      const errCode = (error as { code?: unknown }).code;
      const metaCode = (error as { meta?: { code?: unknown } }).meta?.code;
      if (errCode === 'P2002') {
        throw new ConflictException(`Fiscal year code "${code ?? ''}" already exists`);
      }
      if (errCode === '23P01' || metaCode === '23P01') {
        throw new ConflictException('Fiscal year dates overlap with an existing fiscal year');
      }
      if (errCode === '23514' || metaCode === '23514') {
        throw new ConflictException('Fiscal year date constraint violation');
      }
    }
    throw error;
  }
}
