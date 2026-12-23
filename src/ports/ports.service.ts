import {
  ConflictException,
  Injectable,
  NotFoundException,
  UnprocessableEntityException,
} from '@nestjs/common';
import {
  BookingStatus,
  EnquiryStatus,
  JobClosureStatus,
  JobOperationalStatus,
  PortType,
  Prisma,
  RateRequestStatus,
} from '@prisma/client';
import { PrismaService } from '../database/prisma.service.js';
import type { CreatePortDto } from './dto/create-port.dto.js';
import type { ListPortsQueryDto } from './dto/list-ports-query.dto.js';
import type { UpdatePortDto } from './dto/update-port.dto.js';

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

interface LockedPortRow {
  id: string;
  code: string;
  name: string;
  port_type: PortType;
  country_id: string;
  city_id: string | null;
  is_active: boolean;
}

interface LockedCountryRow {
  id: string;
  is_active: boolean;
}

interface LockedCityRow {
  id: string;
  is_active: boolean;
  country_id: string;
}

const PORT_SELECT = {
  id: true,
  code: true,
  name: true,
  portType: true,
  countryId: true,
  cityId: true,
  isActive: true,
  createdAt: true,
  updatedAt: true,
  country: {
    select: {
      id: true,
      code: true,
      name: true,
      isActive: true,
    },
  },
  city: {
    select: {
      id: true,
      name: true,
      stateId: true,
      isActive: true,
    },
  },
} as const;

@Injectable()
export class PortsService {
  constructor(private readonly prisma: PrismaService) {}

  async createPort(dto: CreatePortDto, actorId: string) {
    const code = dto.code.trim().toUpperCase();
    const name = dto.name.trim();
    const cityId = dto.cityId ?? null;

    try {
      return await this.prisma.$transaction(async (tx) => {
        // Canonical lock order: Country (FOR SHARE) -> City (FOR SHARE)
        await this.lockAndValidateGeography(tx, dto.countryId, cityId);

        const existing = await tx.port.findUnique({
          where: { code },
          select: { id: true },
        });
        if (existing) {
          throw new ConflictException(`Port with code ${code} already exists`);
        }

        const created = await tx.port.create({
          data: {
            code,
            name,
            portType: dto.portType,
            countryId: dto.countryId,
            cityId,
            isActive: true,
          },
          select: PORT_SELECT,
        });

        await this.writeAuditLog(tx, actorId, 'PORT_CREATED', {
          entityType: 'Port',
          entityId: created.id,
          after: {
            code: created.code,
            name: created.name,
            portType: created.portType,
            countryId: created.countryId,
            cityId: created.cityId,
            isActive: created.isActive,
          },
        });

        return created;
      });
    } catch (error) {
      this.rethrowDatabaseError(error, `Port with code ${code} already exists`);
    }
  }

  async listPorts(
    query: ListPortsQueryDto,
  ): Promise<PaginatedResult<Record<string, unknown>>> {
    const page = query.page ?? 1;
    const limit = query.limit ?? 50;
    const skip = (page - 1) * limit;

    const where: Prisma.PortWhereInput = {};
    if (query.isActive !== undefined) where.isActive = query.isActive;
    if (query.portType !== undefined) where.portType = query.portType;
    if (query.countryId !== undefined) where.countryId = query.countryId;
    if (query.cityId !== undefined) where.cityId = query.cityId;
    if (query.search) {
      where.OR = [
        { code: { contains: query.search, mode: 'insensitive' } },
        { name: { contains: query.search, mode: 'insensitive' } },
      ];
    }

    const [data, total] = await Promise.all([
      this.prisma.port.findMany({
        where,
        select: PORT_SELECT,
        orderBy: [{ code: 'asc' }, { id: 'asc' }],
        skip,
        take: limit,
      }),
      this.prisma.port.count({ where }),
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

  async getPortById(id: string) {
    const port = await this.prisma.port.findUnique({
      where: { id },
      select: PORT_SELECT,
    });
    if (!port) {
      throw new NotFoundException(`Port ${id} not found`);
    }
    return port;
  }

  async updatePort(id: string, dto: UpdatePortDto, actorId: string) {
    const nextCode =
      dto.code !== undefined ? dto.code.trim().toUpperCase() : undefined;
    const nextName = dto.name !== undefined ? dto.name.trim() : undefined;

    const preRead = await this.prisma.port.findUnique({
      where: { id },
      select: { id: true, countryId: true, cityId: true },
    });
    if (!preRead) {
      throw new NotFoundException(`Port ${id} not found`);
    }

    const targetCountryId = dto.countryId ?? preRead.countryId;
    const targetCityId =
      dto.cityId !== undefined ? dto.cityId : preRead.cityId;

    try {
      return await this.prisma.$transaction(async (tx) => {
        // Canonical lock order: Country (FOR SHARE) -> City (FOR SHARE) -> Port (FOR UPDATE)
        await this.lockAndValidateGeography(tx, targetCountryId, targetCityId);

        const lockedRows = await tx.$queryRaw<LockedPortRow[]>`
          SELECT id, code, name, port_type, country_id, city_id, is_active
          FROM ports
          WHERE id = ${id}::uuid
          FOR UPDATE
        `;
        const locked = lockedRows[0];
        if (!locked) {
          throw new NotFoundException(`Port ${id} not found`);
        }
        if (!locked.is_active) {
          throw new ConflictException(`Port ${id} is inactive`);
        }

        if (
          (dto.countryId === undefined &&
            locked.country_id !== preRead.countryId) ||
          (dto.cityId === undefined && locked.city_id !== preRead.cityId)
        ) {
          throw new ConflictException(
            'Port geography references changed concurrently; please retry',
          );
        }

        if (nextCode !== undefined && nextCode !== locked.code) {
          const duplicate = await tx.port.findUnique({
            where: { code: nextCode },
            select: { id: true },
          });
          if (duplicate && duplicate.id !== id) {
            throw new ConflictException(
              `Port with code ${nextCode} already exists`,
            );
          }
        }

        const data: Prisma.PortUncheckedUpdateInput = {};
        if (nextCode !== undefined) data.code = nextCode;
        if (nextName !== undefined) data.name = nextName;
        if (dto.portType !== undefined) data.portType = dto.portType;
        if (dto.countryId !== undefined) data.countryId = dto.countryId;
        if (dto.cityId !== undefined) data.cityId = dto.cityId;

        const updated = await tx.port.update({
          where: { id },
          data,
          select: PORT_SELECT,
        });

        await this.writeAuditLog(tx, actorId, 'PORT_UPDATED', {
          entityType: 'Port',
          entityId: updated.id,
          before: {
            code: locked.code,
            name: locked.name,
            portType: locked.port_type,
            countryId: locked.country_id,
            cityId: locked.city_id,
          },
          after: {
            code: updated.code,
            name: updated.name,
            portType: updated.portType,
            countryId: updated.countryId,
            cityId: updated.cityId,
          },
        });

        return updated;
      });
    } catch (error) {
      this.rethrowDatabaseError(
        error,
        'Port code conflicts with an existing record',
      );
    }
  }

  async deactivatePort(id: string, actorId: string) {
    return this.prisma.$transaction(async (tx) => {
      const lockedRows = await tx.$queryRaw<LockedPortRow[]>`
        SELECT id, code, name, port_type, country_id, city_id, is_active
        FROM ports
        WHERE id = ${id}::uuid
        FOR UPDATE
      `;
      const locked = lockedRows[0];
      if (!locked) {
        throw new NotFoundException(`Port ${id} not found`);
      }
      if (!locked.is_active) {
        throw new ConflictException(`Port ${id} is already inactive`);
      }

      const [
        activeRateCards,
        activeChecklistRules,
        openEnquiries,
        openRateRequests,
        confirmedBookings,
        activeJobs,
      ] = await Promise.all([
        tx.vendorRateCard.count({
          where: {
            isActive: true,
            OR: [{ originPortId: id }, { destinationPortId: id }],
          },
        }),
        tx.documentChecklistRule.count({
          where: { destinationPortId: id, isActive: true },
        }),
        tx.salesEnquiry.count({
          where: {
            status: { in: [EnquiryStatus.OPEN, EnquiryStatus.QUOTED] },
            OR: [{ originPortId: id }, { destinationPortId: id }],
          },
        }),
        tx.vendorRateRequest.count({
          where: {
            status: { in: [RateRequestStatus.DRAFT, RateRequestStatus.SENT] },
            OR: [{ originPortId: id }, { destinationPortId: id }],
          },
        }),
        tx.booking.count({
          where: {
            status: BookingStatus.CONFIRMED,
            OR: [{ originPortId: id }, { destinationPortId: id }],
          },
        }),
        tx.job.count({
          where: {
            closureStatus: { not: JobClosureStatus.CLOSED },
            operationalStatus: { not: JobOperationalStatus.CANCELLED },
            OR: [{ originPortId: id }, { destinationPortId: id }],
          },
        }),
      ]);

      if (
        activeRateCards > 0 ||
        activeChecklistRules > 0 ||
        openEnquiries > 0 ||
        openRateRequests > 0 ||
        confirmedBookings > 0 ||
        activeJobs > 0
      ) {
        throw new ConflictException(
          'Cannot deactivate port referenced by active rate cards, checklist rules, enquiries, rate requests, bookings, or jobs',
        );
      }

      const deactivated = await tx.port.update({
        where: { id },
        data: { isActive: false },
        select: PORT_SELECT,
      });

      await this.writeAuditLog(tx, actorId, 'PORT_DEACTIVATED', {
        entityType: 'Port',
        entityId: deactivated.id,
        before: { isActive: true },
        after: { isActive: false },
      });

      return deactivated;
    });
  }

  async reactivatePort(id: string, actorId: string) {
    return this.prisma.$transaction(async (tx) => {
      const lockedRows = await tx.$queryRaw<LockedPortRow[]>`
        SELECT id, code, name, port_type, country_id, city_id, is_active
        FROM ports
        WHERE id = ${id}::uuid
        FOR UPDATE
      `;
      const locked = lockedRows[0];
      if (!locked) {
        throw new NotFoundException(`Port ${id} not found`);
      }
      if (locked.is_active) {
        throw new ConflictException(`Port ${id} is already active`);
      }

      const reactivated = await tx.port.update({
        where: { id },
        data: { isActive: true },
        select: PORT_SELECT,
      });

      await this.writeAuditLog(tx, actorId, 'PORT_REACTIVATED', {
        entityType: 'Port',
        entityId: reactivated.id,
        before: { isActive: false },
        after: { isActive: true },
      });

      return reactivated;
    });
  }

  private async lockAndValidateGeography(
    tx: Prisma.TransactionClient,
    countryId: string,
    cityId: string | null,
  ): Promise<void> {
    const countryRows = await tx.$queryRaw<LockedCountryRow[]>`
      SELECT id, is_active
      FROM countries
      WHERE id = ${countryId}::uuid
      FOR SHARE
    `;
    const country = countryRows[0];
    if (!country) {
      throw new NotFoundException(`Country ${countryId} not found`);
    }
    if (!country.is_active) {
      throw new ConflictException(`Country ${countryId} is inactive`);
    }

    if (cityId !== null) {
      const cityRows = await tx.$queryRaw<LockedCityRow[]>`
        SELECT c.id, c.is_active, s.country_id
        FROM cities c
        JOIN states s ON s.id = c.state_id
        WHERE c.id = ${cityId}::uuid
        FOR SHARE OF c
      `;
      const city = cityRows[0];
      if (!city) {
        throw new NotFoundException(`City ${cityId} not found`);
      }
      if (!city.is_active) {
        throw new ConflictException(`City ${cityId} is inactive`);
      }
      if (city.country_id !== countryId) {
        throw new UnprocessableEntityException(
          `City ${cityId} does not belong to country ${countryId}`,
        );
      }
    }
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
    if (error instanceof Prisma.PrismaClientKnownRequestError) {
      if (error.code === 'P2002') {
        throw new ConflictException(duplicateMessage);
      }
      if (error.code === 'P2003') {
        throw new UnprocessableEntityException('Invalid geography reference');
      }
    }
    throw error;
  }
}
