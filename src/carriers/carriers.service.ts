import {
  ConflictException,
  Injectable,
  NotFoundException,
} from '@nestjs/common';
import { CarrierBookingStatus, CarrierType, Prisma } from '@prisma/client';
import { PrismaService } from '../database/prisma.service.js';
import type { CreateCarrierDto } from './dto/create-carrier.dto.js';
import type { ListCarriersQueryDto } from './dto/list-carriers-query.dto.js';
import type { UpdateCarrierDto } from './dto/update-carrier.dto.js';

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

interface LockedCarrierRow {
  id: string;
  code: string;
  name: string;
  carrier_type: CarrierType;
  scac_or_iata_code: string | null;
  contact_email: string | null;
  phone: string | null;
  is_active: boolean;
}

const CARRIER_SELECT = {
  id: true,
  code: true,
  name: true,
  carrierType: true,
  scacOrIataCode: true,
  contactEmail: true,
  phone: true,
  isActive: true,
  createdAt: true,
  updatedAt: true,
} as const;

@Injectable()
export class CarriersService {
  constructor(private readonly prisma: PrismaService) {}

  async createCarrier(dto: CreateCarrierDto, actorId: string) {
    const code = dto.code.trim().toUpperCase();
    const name = dto.name.trim();
    const scacOrIataCode =
      dto.scacOrIataCode === undefined || dto.scacOrIataCode === null
        ? null
        : dto.scacOrIataCode.trim().toUpperCase() || null;
    const contactEmail =
      dto.contactEmail === undefined || dto.contactEmail === null
        ? null
        : dto.contactEmail.trim().toLowerCase() || null;
    const phone =
      dto.phone === undefined || dto.phone === null
        ? null
        : dto.phone.trim() || null;

    try {
      return await this.prisma.$transaction(async (tx) => {
        const existing = await tx.carrier.findUnique({
          where: { code },
          select: { id: true },
        });
        if (existing) {
          throw new ConflictException(`Carrier with code ${code} already exists`);
        }

        const created = await tx.carrier.create({
          data: {
            code,
            name,
            carrierType: dto.carrierType,
            scacOrIataCode,
            contactEmail,
            phone,
            isActive: true,
          },
          select: CARRIER_SELECT,
        });

        await this.writeAuditLog(tx, actorId, 'CARRIER_CREATED', {
          entityType: 'Carrier',
          entityId: created.id,
          after: {
            code: created.code,
            name: created.name,
            carrierType: created.carrierType,
            scacOrIataCode: created.scacOrIataCode,
            contactEmail: created.contactEmail,
            phone: created.phone,
            isActive: created.isActive,
          },
        });

        return created;
      });
    } catch (error) {
      this.rethrowDatabaseError(
        error,
        `Carrier with code ${code} already exists`,
      );
    }
  }

  async listCarriers(
    query: ListCarriersQueryDto,
  ): Promise<PaginatedResult<Record<string, unknown>>> {
    const page = query.page ?? 1;
    const limit = query.limit ?? 50;
    const skip = (page - 1) * limit;

    const where: Prisma.CarrierWhereInput = {};
    if (query.isActive !== undefined) where.isActive = query.isActive;
    if (query.carrierType !== undefined) where.carrierType = query.carrierType;
    if (query.search) {
      where.OR = [
        { code: { contains: query.search, mode: 'insensitive' } },
        { name: { contains: query.search, mode: 'insensitive' } },
        { scacOrIataCode: { contains: query.search, mode: 'insensitive' } },
      ];
    }

    const [data, total] = await Promise.all([
      this.prisma.carrier.findMany({
        where,
        select: CARRIER_SELECT,
        orderBy: [{ code: 'asc' }, { id: 'asc' }],
        skip,
        take: limit,
      }),
      this.prisma.carrier.count({ where }),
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

  async getCarrierById(id: string) {
    const carrier = await this.prisma.carrier.findUnique({
      where: { id },
      select: CARRIER_SELECT,
    });
    if (!carrier) {
      throw new NotFoundException(`Carrier ${id} not found`);
    }
    return carrier;
  }

  async updateCarrier(id: string, dto: UpdateCarrierDto, actorId: string) {
    const nextCode =
      dto.code !== undefined ? dto.code.trim().toUpperCase() : undefined;
    const nextName = dto.name !== undefined ? dto.name.trim() : undefined;
    const nextScacOrIataCode =
      dto.scacOrIataCode === undefined
        ? undefined
        : dto.scacOrIataCode === null
          ? null
          : dto.scacOrIataCode.trim().toUpperCase() || null;
    const nextContactEmail =
      dto.contactEmail === undefined
        ? undefined
        : dto.contactEmail === null
          ? null
          : dto.contactEmail.trim().toLowerCase() || null;
    const nextPhone =
      dto.phone === undefined
        ? undefined
        : dto.phone === null
          ? null
          : dto.phone.trim() || null;

    try {
      return await this.prisma.$transaction(async (tx) => {
        const lockedRows = await tx.$queryRaw<LockedCarrierRow[]>`
          SELECT id, code, name, carrier_type, scac_or_iata_code, contact_email, phone, is_active
          FROM carriers
          WHERE id = ${id}::uuid
          FOR UPDATE
        `;
        const locked = lockedRows[0];
        if (!locked) {
          throw new NotFoundException(`Carrier ${id} not found`);
        }
        if (!locked.is_active) {
          throw new ConflictException(`Carrier ${id} is inactive`);
        }

        if (nextCode !== undefined && nextCode !== locked.code) {
          const duplicate = await tx.carrier.findUnique({
            where: { code: nextCode },
            select: { id: true },
          });
          if (duplicate && duplicate.id !== id) {
            throw new ConflictException(
              `Carrier with code ${nextCode} already exists`,
            );
          }
        }

        const data: Prisma.CarrierUpdateInput = {};
        if (nextCode !== undefined) data.code = nextCode;
        if (nextName !== undefined) data.name = nextName;
        if (dto.carrierType !== undefined) data.carrierType = dto.carrierType;
        if (nextScacOrIataCode !== undefined)
          data.scacOrIataCode = nextScacOrIataCode;
        if (nextContactEmail !== undefined) data.contactEmail = nextContactEmail;
        if (nextPhone !== undefined) data.phone = nextPhone;

        const updated = await tx.carrier.update({
          where: { id },
          data,
          select: CARRIER_SELECT,
        });

        await this.writeAuditLog(tx, actorId, 'CARRIER_UPDATED', {
          entityType: 'Carrier',
          entityId: updated.id,
          before: {
            code: locked.code,
            name: locked.name,
            carrierType: locked.carrier_type,
            scacOrIataCode: locked.scac_or_iata_code,
            contactEmail: locked.contact_email,
            phone: locked.phone,
          },
          after: {
            code: updated.code,
            name: updated.name,
            carrierType: updated.carrierType,
            scacOrIataCode: updated.scacOrIataCode,
            contactEmail: updated.contactEmail,
            phone: updated.phone,
          },
        });

        return updated;
      });
    } catch (error) {
      this.rethrowDatabaseError(
        error,
        'Carrier code conflicts with an existing record',
      );
    }
  }

  async deactivateCarrier(id: string, actorId: string) {
    return this.prisma.$transaction(async (tx) => {
      const lockedRows = await tx.$queryRaw<LockedCarrierRow[]>`
        SELECT id, code, name, carrier_type, scac_or_iata_code, contact_email, phone, is_active
        FROM carriers
        WHERE id = ${id}::uuid
        FOR UPDATE
      `;
      const locked = lockedRows[0];
      if (!locked) {
        throw new NotFoundException(`Carrier ${id} not found`);
      }
      if (!locked.is_active) {
        throw new ConflictException(`Carrier ${id} is already inactive`);
      }

      const activeBookings = await tx.carrierBooking.count({
        where: {
          carrierId: id,
          status: {
            in: [CarrierBookingStatus.BOOKED, CarrierBookingStatus.CONFIRMED],
          },
        },
      });

      if (activeBookings > 0) {
        throw new ConflictException(
          'Cannot deactivate carrier with active carrier bookings',
        );
      }

      const deactivated = await tx.carrier.update({
        where: { id },
        data: { isActive: false },
        select: CARRIER_SELECT,
      });

      await this.writeAuditLog(tx, actorId, 'CARRIER_DEACTIVATED', {
        entityType: 'Carrier',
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
        module: 'CARRIERS',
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
