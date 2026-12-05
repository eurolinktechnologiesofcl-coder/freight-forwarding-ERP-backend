import {
  ConflictException,
  Injectable,
  NotFoundException,
} from '@nestjs/common';
import { BookingStatus, EnquiryStatus, Prisma } from '@prisma/client';
import { PrismaService } from '../database/prisma.service.js';
import type { CreateIncotermDto } from './dto/create-incoterm.dto.js';
import type { ListIncotermsQueryDto } from './dto/list-incoterms-query.dto.js';
import type { UpdateIncotermDto } from './dto/update-incoterm.dto.js';

export interface PaginationMeta {
  page: number;
  limit: number;
  total: number;
  totalPages: number;
}

export interface PaginatedResult<T> {
  data: T[];
  meta: PaginationMeta;
}

interface LockedIncotermRow {
  id: string;
  code: string;
  name: string;
  description: string | null;
  is_active: boolean;
}

const INCOTERM_SELECT = {
  id: true,
  code: true,
  name: true,
  description: true,
  isActive: true,
  createdAt: true,
  updatedAt: true,
} as const;

@Injectable()
export class IncotermsService {
  constructor(private readonly prisma: PrismaService) {}

  async createIncoterm(dto: CreateIncotermDto, actorId: string) {
    const code = dto.code.trim().toUpperCase();
    const name = dto.name.trim();
    const description =
      dto.description === undefined || dto.description === null
        ? null
        : dto.description.trim() || null;

    try {
      return await this.prisma.$transaction(async (tx) => {
        const existing = await tx.incoterm.findUnique({
          where: { code },
          select: { id: true },
        });
        if (existing) {
          throw new ConflictException(`Incoterm with code ${code} already exists`);
        }

        const created = await tx.incoterm.create({
          data: {
            code,
            name,
            description,
            isActive: true,
          },
          select: INCOTERM_SELECT,
        });

        await this.writeAuditLog(tx, actorId, 'INCOTERM_CREATED', {
          entityType: 'Incoterm',
          entityId: created.id,
          after: {
            code: created.code,
            name: created.name,
            description: created.description,
            isActive: created.isActive,
          },
        });

        return created;
      });
    } catch (error) {
      this.rethrowDatabaseError(
        error,
        `Incoterm with code ${code} already exists`,
      );
    }
  }

  async listIncoterms(
    query: ListIncotermsQueryDto,
  ): Promise<PaginatedResult<Record<string, unknown>>> {
    const page = query.page ?? 1;
    const limit = query.limit ?? 50;
    const skip = (page - 1) * limit;

    const where: Prisma.IncotermWhereInput = {};
    if (query.isActive !== undefined) where.isActive = query.isActive;
    if (query.search) {
      where.OR = [
        { code: { contains: query.search, mode: 'insensitive' } },
        { name: { contains: query.search, mode: 'insensitive' } },
      ];
    }

    const [data, total] = await Promise.all([
      this.prisma.incoterm.findMany({
        where,
        select: INCOTERM_SELECT,
        orderBy: [{ code: 'asc' }, { id: 'asc' }],
        skip,
        take: limit,
      }),
      this.prisma.incoterm.count({ where }),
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

  async getIncotermById(id: string) {
    const incoterm = await this.prisma.incoterm.findUnique({
      where: { id },
      select: INCOTERM_SELECT,
    });
    if (!incoterm) {
      throw new NotFoundException(`Incoterm ${id} not found`);
    }
    return incoterm;
  }

  async updateIncoterm(id: string, dto: UpdateIncotermDto, actorId: string) {
    const nextCode = dto.code !== undefined ? dto.code.trim().toUpperCase() : undefined;
    const nextName = dto.name !== undefined ? dto.name.trim() : undefined;
    const nextDescription =
      dto.description === undefined
        ? undefined
        : dto.description === null
          ? null
          : dto.description.trim() || null;

    try {
      return await this.prisma.$transaction(async (tx) => {
        const lockedRows = await tx.$queryRaw<LockedIncotermRow[]>`
          SELECT id, code, name, description, is_active
          FROM incoterms
          WHERE id = ${id}::uuid
          FOR UPDATE
        `;
        const locked = lockedRows[0];
        if (!locked) {
          throw new NotFoundException(`Incoterm ${id} not found`);
        }
        if (!locked.is_active) {
          throw new ConflictException(`Incoterm ${id} is inactive`);
        }

        if (nextCode !== undefined && nextCode !== locked.code) {
          const duplicate = await tx.incoterm.findUnique({
            where: { code: nextCode },
            select: { id: true },
          });
          if (duplicate && duplicate.id !== id) {
            throw new ConflictException(
              `Incoterm with code ${nextCode} already exists`,
            );
          }
        }

        const data: Prisma.IncotermUpdateInput = {};
        if (nextCode !== undefined) data.code = nextCode;
        if (nextName !== undefined) data.name = nextName;
        if (nextDescription !== undefined) data.description = nextDescription;

        const updated = await tx.incoterm.update({
          where: { id },
          data,
          select: INCOTERM_SELECT,
        });

        await this.writeAuditLog(tx, actorId, 'INCOTERM_UPDATED', {
          entityType: 'Incoterm',
          entityId: updated.id,
          before: {
            code: locked.code,
            name: locked.name,
            description: locked.description,
          },
          after: {
            code: updated.code,
            name: updated.name,
            description: updated.description,
          },
        });

        return updated;
      });
    } catch (error) {
      this.rethrowDatabaseError(
        error,
        'Incoterm code conflicts with an existing record',
      );
    }
  }

  async deactivateIncoterm(id: string, actorId: string) {
    return this.prisma.$transaction(async (tx) => {
      const lockedRows = await tx.$queryRaw<LockedIncotermRow[]>`
        SELECT id, code, name, description, is_active
        FROM incoterms
        WHERE id = ${id}::uuid
        FOR UPDATE
      `;
      const locked = lockedRows[0];
      if (!locked) {
        throw new NotFoundException(`Incoterm ${id} not found`);
      }
      if (!locked.is_active) {
        throw new ConflictException(`Incoterm ${id} is already inactive`);
      }

      const [openEnquiries, confirmedBookings] = await Promise.all([
        tx.salesEnquiry.count({
          where: {
            incotermId: id,
            status: { in: [EnquiryStatus.OPEN, EnquiryStatus.QUOTED] },
          },
        }),
        tx.booking.count({
          where: {
            incotermId: id,
            status: BookingStatus.CONFIRMED,
          },
        }),
      ]);

      if (openEnquiries > 0 || confirmedBookings > 0) {
        throw new ConflictException(
          'Cannot deactivate incoterm referenced by open sales enquiries or confirmed bookings',
        );
      }

      const deactivated = await tx.incoterm.update({
        where: { id },
        data: { isActive: false },
        select: INCOTERM_SELECT,
      });

      await this.writeAuditLog(tx, actorId, 'INCOTERM_DEACTIVATED', {
        entityType: 'Incoterm',
        entityId: deactivated.id,
        before: { isActive: true },
        after: { isActive: false },
      });

      return deactivated;
    });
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
        module: 'MASTER_DATA',
        action,
        description: JSON.stringify(payload),
      },
    });
  }

  private rethrowDatabaseError(error: unknown, duplicateMessage: string): never {
    if (
      error instanceof Prisma.PrismaClientKnownRequestError &&
      error.code === 'P2002'
    ) {
      throw new ConflictException(duplicateMessage);
    }
    throw error;
  }
}
