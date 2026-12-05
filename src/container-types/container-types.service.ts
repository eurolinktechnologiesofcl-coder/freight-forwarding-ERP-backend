import {
  ConflictException,
  Injectable,
  NotFoundException,
  UnprocessableEntityException,
} from '@nestjs/common';
import {
  JobClosureStatus,
  JobOperationalStatus,
  Prisma,
  RateRequestStatus,
} from '@prisma/client';
import { PrismaService } from '../database/prisma.service.js';
import type { CreateContainerTypeDto } from './dto/create-container-type.dto.js';
import type { ListContainerTypesQueryDto } from './dto/list-container-types-query.dto.js';
import type { UpdateContainerTypeDto } from './dto/update-container-type.dto.js';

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

interface LockedContainerTypeRow {
  id: string;
  code: string;
  name: string;
  length_feet: number | null;
  is_active: boolean;
}

const CONTAINER_TYPE_SELECT = {
  id: true,
  code: true,
  name: true,
  lengthFeet: true,
  isActive: true,
  createdAt: true,
  updatedAt: true,
} as const;

@Injectable()
export class ContainerTypesService {
  constructor(private readonly prisma: PrismaService) {}

  async createContainerType(dto: CreateContainerTypeDto, actorId: string) {
    const code = dto.code.trim().toUpperCase();
    const name = dto.name.trim();
    const lengthFeet =
      dto.lengthFeet === undefined || dto.lengthFeet === null
        ? null
        : this.validateLengthFeet(dto.lengthFeet);

    try {
      return await this.prisma.$transaction(async (tx) => {
        const existing = await tx.containerType.findUnique({
          where: { code },
          select: { id: true },
        });
        if (existing) {
          throw new ConflictException(
            `Container type with code ${code} already exists`,
          );
        }

        const created = await tx.containerType.create({
          data: {
            code,
            name,
            lengthFeet,
            isActive: true,
          },
          select: CONTAINER_TYPE_SELECT,
        });

        await this.writeAuditLog(tx, actorId, 'CONTAINER_TYPE_CREATED', {
          entityType: 'ContainerType',
          entityId: created.id,
          after: {
            code: created.code,
            name: created.name,
            lengthFeet: created.lengthFeet,
            isActive: created.isActive,
          },
        });

        return created;
      });
    } catch (error) {
      this.rethrowDatabaseError(
        error,
        `Container type with code ${code} already exists`,
      );
    }
  }

  async listContainerTypes(
    query: ListContainerTypesQueryDto,
  ): Promise<PaginatedResult<Record<string, unknown>>> {
    const page = query.page ?? 1;
    const limit = query.limit ?? 50;
    const skip = (page - 1) * limit;

    const where: Prisma.ContainerTypeWhereInput = {};
    if (query.isActive !== undefined) where.isActive = query.isActive;
    if (query.search) {
      where.OR = [
        { code: { contains: query.search, mode: 'insensitive' } },
        { name: { contains: query.search, mode: 'insensitive' } },
      ];
    }

    const [data, total] = await Promise.all([
      this.prisma.containerType.findMany({
        where,
        select: CONTAINER_TYPE_SELECT,
        orderBy: [{ code: 'asc' }, { id: 'asc' }],
        skip,
        take: limit,
      }),
      this.prisma.containerType.count({ where }),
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

  async getContainerTypeById(id: string) {
    const containerType = await this.prisma.containerType.findUnique({
      where: { id },
      select: CONTAINER_TYPE_SELECT,
    });
    if (!containerType) {
      throw new NotFoundException(`Container type ${id} not found`);
    }
    return containerType;
  }

  async updateContainerType(
    id: string,
    dto: UpdateContainerTypeDto,
    actorId: string,
  ) {
    const nextCode =
      dto.code !== undefined ? dto.code.trim().toUpperCase() : undefined;
    const nextName = dto.name !== undefined ? dto.name.trim() : undefined;
    const nextLengthFeet =
      dto.lengthFeet === undefined
        ? undefined
        : dto.lengthFeet === null
          ? null
          : this.validateLengthFeet(dto.lengthFeet);

    try {
      return await this.prisma.$transaction(async (tx) => {
        const lockedRows = await tx.$queryRaw<LockedContainerTypeRow[]>`
          SELECT id, code, name, length_feet, is_active
          FROM container_types
          WHERE id = ${id}::uuid
          FOR UPDATE
        `;
        const locked = lockedRows[0];
        if (!locked) {
          throw new NotFoundException(`Container type ${id} not found`);
        }
        if (!locked.is_active) {
          throw new ConflictException(`Container type ${id} is inactive`);
        }

        if (nextCode !== undefined && nextCode !== locked.code) {
          const duplicate = await tx.containerType.findUnique({
            where: { code: nextCode },
            select: { id: true },
          });
          if (duplicate && duplicate.id !== id) {
            throw new ConflictException(
              `Container type with code ${nextCode} already exists`,
            );
          }
        }

        const data: Prisma.ContainerTypeUpdateInput = {};
        if (nextCode !== undefined) data.code = nextCode;
        if (nextName !== undefined) data.name = nextName;
        if (nextLengthFeet !== undefined) data.lengthFeet = nextLengthFeet;

        const updated = await tx.containerType.update({
          where: { id },
          data,
          select: CONTAINER_TYPE_SELECT,
        });

        await this.writeAuditLog(tx, actorId, 'CONTAINER_TYPE_UPDATED', {
          entityType: 'ContainerType',
          entityId: updated.id,
          before: {
            code: locked.code,
            name: locked.name,
            lengthFeet: locked.length_feet,
          },
          after: {
            code: updated.code,
            name: updated.name,
            lengthFeet: updated.lengthFeet,
          },
        });

        return updated;
      });
    } catch (error) {
      this.rethrowDatabaseError(
        error,
        'Container type code conflicts with an existing record',
      );
    }
  }

  async deactivateContainerType(id: string, actorId: string) {
    return this.prisma.$transaction(async (tx) => {
      const lockedRows = await tx.$queryRaw<LockedContainerTypeRow[]>`
        SELECT id, code, name, length_feet, is_active
        FROM container_types
        WHERE id = ${id}::uuid
        FOR UPDATE
      `;
      const locked = lockedRows[0];
      if (!locked) {
        throw new NotFoundException(`Container type ${id} not found`);
      }
      if (!locked.is_active) {
        throw new ConflictException(`Container type ${id} is already inactive`);
      }

      const [activeRateCards, openRateRequestItems, activeJobTransports] =
        await Promise.all([
          tx.vendorRateCard.count({
            where: { containerTypeId: id, isActive: true },
          }),
          tx.vendorRateRequestItem.count({
            where: {
              containerTypeId: id,
              rateRequest: {
                status: {
                  in: [RateRequestStatus.DRAFT, RateRequestStatus.SENT],
                },
              },
            },
          }),
          tx.jobTransport.count({
            where: {
              containerTypeId: id,
              job: {
                closureStatus: { not: JobClosureStatus.CLOSED },
                operationalStatus: { not: JobOperationalStatus.CANCELLED },
              },
            },
          }),
        ]);

      if (
        activeRateCards > 0 ||
        openRateRequestItems > 0 ||
        activeJobTransports > 0
      ) {
        throw new ConflictException(
          'Cannot deactivate container type with active rate cards, open rate requests, or active jobs',
        );
      }

      const deactivated = await tx.containerType.update({
        where: { id },
        data: { isActive: false },
        select: CONTAINER_TYPE_SELECT,
      });

      await this.writeAuditLog(tx, actorId, 'CONTAINER_TYPE_DEACTIVATED', {
        entityType: 'ContainerType',
        entityId: deactivated.id,
        before: { isActive: true },
        after: { isActive: false },
      });

      return deactivated;
    });
  }

  private validateLengthFeet(value: number): number {
    if (!Number.isInteger(value) || value <= 0) {
      throw new UnprocessableEntityException(
        'lengthFeet must be a positive integer greater than zero',
      );
    }
    return value;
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
