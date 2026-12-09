import {
  ConflictException,
  Injectable,
  NotFoundException,
  UnprocessableEntityException,
} from '@nestjs/common';
import { Prisma, TransportMode } from '@prisma/client';
import { PrismaService } from '../database/prisma.service.js';
import type { CreateVendorRateCardDto } from './dto/create-vendor-rate-card.dto.js';
import type { ListVendorRateCardsQueryDto } from './dto/list-vendor-rate-cards-query.dto.js';
import type { UpdateVendorRateCardDto } from './dto/update-vendor-rate-card.dto.js';
import type { PaginatedResult } from './vendors.service.js';

interface LockedActiveRow {
  id: string;
  is_active: boolean;
}

interface LockedRateCardRow {
  id: string;
  vendor_id: string;
  charge_code_id: string;
  currency_id: string;
  origin_port_id: string | null;
  destination_port_id: string | null;
  mode: TransportMode | null;
  container_type_id: string | null;
  rate: Prisma.Decimal | string;
  valid_from: Date;
  valid_to: Date | null;
  notes: string | null;
  is_active: boolean;
  updated_at: Date;
}

const RATE_CARD_SELECT = {
  id: true,
  vendorId: true,
  chargeCodeId: true,
  currencyId: true,
  originPortId: true,
  destinationPortId: true,
  mode: true,
  containerTypeId: true,
  rate: true,
  validFrom: true,
  validTo: true,
  notes: true,
  isActive: true,
  createdById: true,
  createdAt: true,
  updatedAt: true,
  vendor: {
    select: { id: true, code: true, name: true, email: true, vendorType: true, isActive: true },
  },
  chargeCode: {
    select: { id: true, code: true, name: true, category: true, isActive: true },
  },
  currency: {
    select: {
      id: true,
      code: true,
      name: true,
      symbol: true,
      decimalPlaces: true,
      isActive: true,
    },
  },
  originPort: {
    select: { id: true, code: true, name: true, portType: true, isActive: true },
  },
  destinationPort: {
    select: { id: true, code: true, name: true, portType: true, isActive: true },
  },
  containerType: {
    select: { id: true, code: true, name: true, lengthFeet: true, isActive: true },
  },
} as const;

@Injectable()
export class VendorRateCardsService {
  constructor(private readonly prisma: PrismaService) {}

  async createRateCard(dto: CreateVendorRateCardDto, actorId: string) {
    const validFrom = this.parseDateOnly(dto.validFrom);
    const validTo =
      dto.validTo !== undefined && dto.validTo !== null
        ? this.parseDateOnly(dto.validTo)
        : null;
    this.assertValidDateRange(validFrom, validTo);

    const rate = new Prisma.Decimal(dto.rate);
    const originPortId = dto.originPortId ?? null;
    const destinationPortId = dto.destinationPortId ?? null;
    const mode = dto.mode ?? null;
    const containerTypeId = dto.containerTypeId ?? null;
    const notes = dto.notes ?? null;

    return this.prisma.$transaction(async (tx) => {
      // Canonical lock order:
      // ChargeCode -> Currency -> Ports (ASC UUID) -> ContainerType -> Vendor -> VendorCurrency
      await this.lockAndValidateRateCardReferences(tx, {
        vendorId: dto.vendorId,
        chargeCodeId: dto.chargeCodeId,
        currencyId: dto.currencyId,
        originPortId,
        destinationPortId,
        containerTypeId,
      });

      const created = await tx.vendorRateCard.create({
        data: {
          vendorId: dto.vendorId,
          chargeCodeId: dto.chargeCodeId,
          currencyId: dto.currencyId,
          originPortId,
          destinationPortId,
          mode,
          containerTypeId,
          rate,
          validFrom,
          validTo,
          notes,
          isActive: true,
          createdById: actorId,
        },
        select: RATE_CARD_SELECT,
      });

      await tx.auditLog.create({
        data: {
          userId: actorId,
          module: 'VENDOR_RATE_CARDS',
          action: 'VENDOR_RATE_CARD_CREATED',
          description: JSON.stringify({
            entityType: 'VendorRateCard',
            entityId: created.id,
            after: {
              vendorId: created.vendorId,
              chargeCodeId: created.chargeCodeId,
              currencyId: created.currencyId,
              originPortId: created.originPortId,
              destinationPortId: created.destinationPortId,
              mode: created.mode,
              containerTypeId: created.containerTypeId,
              rate: created.rate.toString(),
              validFrom: this.formatDateOnly(created.validFrom),
              validTo: created.validTo
                ? this.formatDateOnly(created.validTo)
                : null,
              notes: created.notes,
              isActive: created.isActive,
            },
          }),
        },
      });

      return created;
    });
  }

  async listRateCards(
    query: ListVendorRateCardsQueryDto,
  ): Promise<PaginatedResult<unknown>> {
    const page = query.page ?? 1;
    const limit = query.limit ?? 50;
    const skip = (page - 1) * limit;

    const where: Prisma.VendorRateCardWhereInput = {};
    if (query.vendorId !== undefined) where.vendorId = query.vendorId;
    if (query.chargeCodeId !== undefined) where.chargeCodeId = query.chargeCodeId;
    if (query.currencyId !== undefined) where.currencyId = query.currencyId;
    if (query.originPortId !== undefined) where.originPortId = query.originPortId;
    if (query.destinationPortId !== undefined) {
      where.destinationPortId = query.destinationPortId;
    }
    if (query.mode !== undefined) where.mode = query.mode;
    if (query.containerTypeId !== undefined) {
      where.containerTypeId = query.containerTypeId;
    }
    if (query.isActive !== undefined) where.isActive = query.isActive;
    if (query.effectiveOn !== undefined) {
      const effectiveDate = this.parseDateOnly(query.effectiveOn);
      where.validFrom = { lte: effectiveDate };
      where.OR = [{ validTo: null }, { validTo: { gte: effectiveDate } }];
    }

    const [data, total] = await Promise.all([
      this.prisma.vendorRateCard.findMany({
        where,
        select: RATE_CARD_SELECT,
        orderBy: [
          { vendorId: 'asc' },
          { chargeCodeId: 'asc' },
          { validFrom: 'desc' },
          { id: 'asc' },
        ],
        skip,
        take: limit,
      }),
      this.prisma.vendorRateCard.count({ where }),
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

  async getRateCardById(id: string) {
    const rateCard = await this.prisma.vendorRateCard.findUnique({
      where: { id },
      select: RATE_CARD_SELECT,
    });
    if (!rateCard) {
      throw new NotFoundException(`Vendor rate card ${id} not found`);
    }
    return rateCard;
  }

  async updateRateCard(
    id: string,
    dto: UpdateVendorRateCardDto,
    actorId: string,
  ) {
    return this.prisma.$transaction(async (tx) => {
      const preRead = await tx.vendorRateCard.findUnique({
        where: { id },
        select: {
          id: true,
          vendorId: true,
          chargeCodeId: true,
          currencyId: true,
          originPortId: true,
          destinationPortId: true,
          containerTypeId: true,
          isActive: true,
          updatedAt: true,
        },
      });
      if (!preRead) {
        throw new NotFoundException(`Vendor rate card ${id} not found`);
      }

      const nextVendorId = dto.vendorId ?? preRead.vendorId;
      const nextChargeCodeId = dto.chargeCodeId ?? preRead.chargeCodeId;
      const nextCurrencyId = dto.currencyId ?? preRead.currencyId;
      const nextOriginPortId =
        dto.originPortId !== undefined ? dto.originPortId : preRead.originPortId;
      const nextDestinationPortId =
        dto.destinationPortId !== undefined
          ? dto.destinationPortId
          : preRead.destinationPortId;
      const nextContainerTypeId =
        dto.containerTypeId !== undefined
          ? dto.containerTypeId
          : preRead.containerTypeId;

      // Canonical lock order before VendorRateCard FOR UPDATE
      await this.lockAndValidateRateCardReferences(tx, {
        vendorId: nextVendorId,
        chargeCodeId: nextChargeCodeId,
        currencyId: nextCurrencyId,
        originPortId: nextOriginPortId,
        destinationPortId: nextDestinationPortId,
        containerTypeId: nextContainerTypeId,
      });

      const lockedRows = await tx.$queryRaw<LockedRateCardRow[]>`
        SELECT
          id,
          vendor_id,
          charge_code_id,
          currency_id,
          origin_port_id,
          destination_port_id,
          mode,
          container_type_id,
          rate,
          valid_from,
          valid_to,
          notes,
          is_active,
          updated_at
        FROM vendor_rate_cards
        WHERE id = ${id}::uuid
        FOR UPDATE
      `;
      const locked = lockedRows[0];
      if (!locked) {
        throw new NotFoundException(`Vendor rate card ${id} not found`);
      }

      if (
        locked.vendor_id !== preRead.vendorId ||
        locked.charge_code_id !== preRead.chargeCodeId ||
        locked.currency_id !== preRead.currencyId ||
        locked.origin_port_id !== preRead.originPortId ||
        locked.destination_port_id !== preRead.destinationPortId ||
        locked.container_type_id !== preRead.containerTypeId ||
        locked.is_active !== preRead.isActive ||
        locked.updated_at.getTime() !== preRead.updatedAt.getTime()
      ) {
        throw new ConflictException(
          `Vendor rate card ${id} changed concurrently during update`,
        );
      }

      if (!locked.is_active) {
        throw new ConflictException(
          `Cannot update inactive vendor rate card ${id}`,
        );
      }

      const nextValidFrom =
        dto.validFrom !== undefined
          ? this.parseDateOnly(dto.validFrom)
          : locked.valid_from;
      const nextValidTo =
        dto.validTo !== undefined
          ? dto.validTo === null
            ? null
            : this.parseDateOnly(dto.validTo)
          : locked.valid_to;
      this.assertValidDateRange(nextValidFrom, nextValidTo);

      const nextRate =
        dto.rate !== undefined
          ? new Prisma.Decimal(dto.rate)
          : new Prisma.Decimal(locked.rate);
      const nextMode = dto.mode !== undefined ? dto.mode : locked.mode;
      const nextNotes = dto.notes !== undefined ? dto.notes : locked.notes;

      const beforeDiff: Record<string, unknown> = {};
      const afterDiff: Record<string, unknown> = {};

      const track = (key: string, prev: unknown, next: unknown) => {
        if (prev !== next) {
          beforeDiff[key] = prev;
          afterDiff[key] = next;
        }
      };

      track('vendorId', locked.vendor_id, nextVendorId);
      track('chargeCodeId', locked.charge_code_id, nextChargeCodeId);
      track('currencyId', locked.currency_id, nextCurrencyId);
      track('originPortId', locked.origin_port_id, nextOriginPortId);
      track(
        'destinationPortId',
        locked.destination_port_id,
        nextDestinationPortId,
      );
      track('mode', locked.mode, nextMode);
      track('containerTypeId', locked.container_type_id, nextContainerTypeId);

      const prevRateDec = new Prisma.Decimal(locked.rate);
      if (!prevRateDec.equals(nextRate)) {
        beforeDiff.rate = prevRateDec.toString();
        afterDiff.rate = nextRate.toString();
      }

      const prevFromStr = this.formatDateOnly(locked.valid_from);
      const nextFromStr = this.formatDateOnly(nextValidFrom);
      if (prevFromStr !== nextFromStr) {
        beforeDiff.validFrom = prevFromStr;
        afterDiff.validFrom = nextFromStr;
      }

      const prevToStr = locked.valid_to
        ? this.formatDateOnly(locked.valid_to)
        : null;
      const nextToStr = nextValidTo ? this.formatDateOnly(nextValidTo) : null;
      if (prevToStr !== nextToStr) {
        beforeDiff.validTo = prevToStr;
        afterDiff.validTo = nextToStr;
      }

      track('notes', locked.notes, nextNotes);

      if (Object.keys(afterDiff).length === 0) {
        return tx.vendorRateCard.findUniqueOrThrow({
          where: { id },
          select: RATE_CARD_SELECT,
        });
      }

      const updated = await tx.vendorRateCard.update({
        where: { id },
        data: {
          vendorId: nextVendorId,
          chargeCodeId: nextChargeCodeId,
          currencyId: nextCurrencyId,
          originPortId: nextOriginPortId,
          destinationPortId: nextDestinationPortId,
          mode: nextMode,
          containerTypeId: nextContainerTypeId,
          rate: nextRate,
          validFrom: nextValidFrom,
          validTo: nextValidTo,
          notes: nextNotes,
        },
        select: RATE_CARD_SELECT,
      });

      await tx.auditLog.create({
        data: {
          userId: actorId,
          module: 'VENDOR_RATE_CARDS',
          action: 'VENDOR_RATE_CARD_UPDATED',
          description: JSON.stringify({
            entityType: 'VendorRateCard',
            entityId: updated.id,
            before: beforeDiff,
            after: afterDiff,
          }),
        },
      });

      return updated;
    });
  }

  async deactivateRateCard(id: string, actorId: string) {
    return this.prisma.$transaction(async (tx) => {
      const lockedRows = await tx.$queryRaw<Array<{ id: string; is_active: boolean }>>`
        SELECT id, is_active
        FROM vendor_rate_cards
        WHERE id = ${id}::uuid
        FOR UPDATE
      `;
      const locked = lockedRows[0];
      if (!locked) {
        throw new NotFoundException(`Vendor rate card ${id} not found`);
      }
      if (!locked.is_active) {
        throw new ConflictException(
          `Vendor rate card ${id} is already inactive`,
        );
      }

      const deactivated = await tx.vendorRateCard.update({
        where: { id },
        data: { isActive: false },
        select: RATE_CARD_SELECT,
      });

      await tx.auditLog.create({
        data: {
          userId: actorId,
          module: 'VENDOR_RATE_CARDS',
          action: 'VENDOR_RATE_CARD_DEACTIVATED',
          description: JSON.stringify({
            entityType: 'VendorRateCard',
            entityId: deactivated.id,
            before: { isActive: true },
            after: { isActive: false },
          }),
        },
      });

      return deactivated;
    });
  }

  private async lockAndValidateRateCardReferences(
    tx: Prisma.TransactionClient,
    refs: {
      vendorId: string;
      chargeCodeId: string;
      currencyId: string;
      originPortId: string | null;
      destinationPortId: string | null;
      containerTypeId: string | null;
    },
  ) {
    // 1. ChargeCode (FOR SHARE)
    const ccRows = await tx.$queryRaw<LockedActiveRow[]>`
      SELECT id, is_active FROM charge_codes WHERE id = ${refs.chargeCodeId}::uuid FOR SHARE
    `;
    const cc = ccRows[0];
    if (!cc) {
      throw new NotFoundException(`Charge code ${refs.chargeCodeId} not found`);
    }
    if (!cc.is_active) {
      throw new UnprocessableEntityException(
        `Charge code ${refs.chargeCodeId} is inactive`,
      );
    }

    // 2. Currency (FOR SHARE)
    const currRows = await tx.$queryRaw<LockedActiveRow[]>`
      SELECT id, is_active FROM currencies WHERE id = ${refs.currencyId}::uuid FOR SHARE
    `;
    const curr = currRows[0];
    if (!curr) {
      throw new NotFoundException(`Currency ${refs.currencyId} not found`);
    }
    if (!curr.is_active) {
      throw new UnprocessableEntityException(
        `Currency ${refs.currencyId} is inactive`,
      );
    }

    // 3. Ports sorted by UUID (FOR SHARE)
    const portIds = Array.from(
      new Set(
        [refs.originPortId, refs.destinationPortId].filter(
          (v): v is string => Boolean(v),
        ),
      ),
    ).sort();
    for (const portId of portIds) {
      const portRows = await tx.$queryRaw<LockedActiveRow[]>`
        SELECT id, is_active FROM ports WHERE id = ${portId}::uuid FOR SHARE
      `;
      const port = portRows[0];
      if (!port) {
        throw new NotFoundException(`Port ${portId} not found`);
      }
      if (!port.is_active) {
        throw new UnprocessableEntityException(`Port ${portId} is inactive`);
      }
    }

    // 4. ContainerType (FOR SHARE)
    if (refs.containerTypeId) {
      const ctRows = await tx.$queryRaw<LockedActiveRow[]>`
        SELECT id, is_active FROM container_types WHERE id = ${refs.containerTypeId}::uuid FOR SHARE
      `;
      const ct = ctRows[0];
      if (!ct) {
        throw new NotFoundException(
          `Container type ${refs.containerTypeId} not found`,
        );
      }
      if (!ct.is_active) {
        throw new UnprocessableEntityException(
          `Container type ${refs.containerTypeId} is inactive`,
        );
      }
    }

    // 5. Vendor (FOR SHARE)
    const vendorRows = await tx.$queryRaw<LockedActiveRow[]>`
      SELECT id, is_active FROM vendors WHERE id = ${refs.vendorId}::uuid FOR SHARE
    `;
    const vendor = vendorRows[0];
    if (!vendor) {
      throw new NotFoundException(`Vendor ${refs.vendorId} not found`);
    }
    if (!vendor.is_active) {
      throw new UnprocessableEntityException(
        `Vendor ${refs.vendorId} is inactive`,
      );
    }

    // 6. Currency must be present in Vendor's active VendorCurrency records
    const vcRows = await tx.$queryRaw<LockedActiveRow[]>`
      SELECT id, is_active
      FROM vendor_currencies
      WHERE vendor_id = ${refs.vendorId}::uuid
        AND currency_id = ${refs.currencyId}::uuid
      FOR SHARE
    `;
    const vc = vcRows[0];
    if (!vc || !vc.is_active) {
      throw new UnprocessableEntityException(
        `Currency ${refs.currencyId} is not an active supported currency for vendor ${refs.vendorId}`,
      );
    }
  }

  private parseDateOnly(input: string): Date {
    const datePart = input.slice(0, 10);
    const parsed = new Date(`${datePart}T00:00:00.000Z`);
    if (Number.isNaN(parsed.getTime())) {
      throw new UnprocessableEntityException(`Invalid date: ${input}`);
    }
    return parsed;
  }

  private formatDateOnly(date: Date): string {
    return date.toISOString().slice(0, 10);
  }

  private assertValidDateRange(validFrom: Date, validTo: Date | null) {
    if (validTo !== null && validTo.getTime() < validFrom.getTime()) {
      throw new UnprocessableEntityException(
        'validTo cannot be earlier than validFrom',
      );
    }
  }
}
