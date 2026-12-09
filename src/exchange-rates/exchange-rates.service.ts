import {
  ConflictException,
  Injectable,
  NotFoundException,
  UnprocessableEntityException,
} from '@nestjs/common';
import { Prisma } from '@prisma/client';
import { PrismaService } from '../database/prisma.service.js';
import type { CreateExchangeRateDto } from './dto/create-exchange-rate.dto.js';
import type { EffectiveExchangeRateQueryDto } from './dto/effective-exchange-rate-query.dto.js';
import type { ListExchangeRatesQueryDto } from './dto/list-exchange-rates-query.dto.js';
import type { UpdateExchangeRateDto } from './dto/update-exchange-rate.dto.js';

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

interface LockedExchangeRateRow {
  id: string;
  from_currency_id: string;
  to_currency_id: string;
  rate: Prisma.Decimal | string;
  effective_from: Date;
  effective_to: Date | null;
  source: string | null;
}

const EXCHANGE_RATE_SELECT = {
  id: true,
  fromCurrencyId: true,
  toCurrencyId: true,
  rate: true,
  effectiveFrom: true,
  effectiveTo: true,
  source: true,
  createdById: true,
  createdAt: true,
  fromCurrency: {
    select: { id: true, code: true, name: true, isActive: true },
  },
  toCurrency: {
    select: { id: true, code: true, name: true, isActive: true },
  },
} as const;

@Injectable()
export class ExchangeRatesService {
  constructor(private readonly prisma: PrismaService) {}

  async createExchangeRate(dto: CreateExchangeRateDto, actorId: string) {
    if (dto.fromCurrencyId === dto.toCurrencyId) {
      throw new UnprocessableEntityException(
        'fromCurrencyId and toCurrencyId must be distinct',
      );
    }

    const rate = new Prisma.Decimal(dto.rate);
    if (rate.lte(0)) {
      throw new UnprocessableEntityException('rate must be strictly positive');
    }

    const effectiveFrom = this.parseTimestamp(dto.effectiveFrom, 'effectiveFrom');
    const effectiveTo =
      dto.effectiveTo !== undefined && dto.effectiveTo !== null
        ? this.parseTimestamp(dto.effectiveTo, 'effectiveTo')
        : null;

    if (effectiveTo && effectiveTo <= effectiveFrom) {
      throw new UnprocessableEntityException(
        'effectiveTo must be strictly greater than effectiveFrom',
      );
    }

    try {
      return await this.prisma.$transaction(async (tx) => {
        // Canonical lock order: currencies (ORDER BY id ASC FOR SHARE) before exchange_rates
        await this.lockAndValidateActiveCurrencyPair(
          tx,
          dto.fromCurrencyId,
          dto.toCurrencyId,
        );

        const created = await tx.exchangeRate.create({
          data: {
            fromCurrencyId: dto.fromCurrencyId,
            toCurrencyId: dto.toCurrencyId,
            rate,
            effectiveFrom,
            effectiveTo,
            source: dto.source ?? null,
            createdById: actorId,
          },
          select: EXCHANGE_RATE_SELECT,
        });

        await this.writeAuditLog(tx, actorId, 'EXCHANGE_RATE_CREATED', {
          entityType: 'ExchangeRate',
          entityId: created.id,
          after: {
            fromCurrencyId: created.fromCurrencyId,
            toCurrencyId: created.toCurrencyId,
            rate: new Prisma.Decimal(created.rate).toFixed(6),
            effectiveFrom: created.effectiveFrom.toISOString(),
            effectiveTo: created.effectiveTo?.toISOString() ?? null,
            source: created.source,
          },
        });

        return created;
      });
    } catch (error) {
      this.rethrowDatabaseError(error);
    }
  }

  async listExchangeRates(
    query: ListExchangeRatesQueryDto,
  ): Promise<PaginatedResult<unknown>> {
    const page = query.page ?? 1;
    const limit = query.limit ?? 50;
    const skip = (page - 1) * limit;

    const where: Prisma.ExchangeRateWhereInput = {};
    if (query.fromCurrencyId !== undefined) {
      where.fromCurrencyId = query.fromCurrencyId;
    }
    if (query.toCurrencyId !== undefined) {
      where.toCurrencyId = query.toCurrencyId;
    }
    if (query.source !== undefined) {
      where.source = { contains: query.source, mode: 'insensitive' };
    }
    if (query.asOf !== undefined) {
      const asOf = this.parseTimestamp(query.asOf, 'asOf');
      where.effectiveFrom = { lte: asOf };
      where.OR = [{ effectiveTo: null }, { effectiveTo: { gt: asOf } }];
    }

    const [data, total] = await Promise.all([
      this.prisma.exchangeRate.findMany({
        where,
        select: EXCHANGE_RATE_SELECT,
        orderBy: [{ effectiveFrom: 'desc' }, { id: 'asc' }],
        skip,
        take: limit,
      }),
      this.prisma.exchangeRate.count({ where }),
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

  async getEffectiveExchangeRate(query: EffectiveExchangeRateQueryDto) {
    if (query.fromCurrencyId === query.toCurrencyId) {
      throw new UnprocessableEntityException(
        'fromCurrencyId and toCurrencyId must be distinct',
      );
    }
    const asOf = query.asOf
      ? this.parseTimestamp(query.asOf, 'asOf')
      : new Date();

    const rate = await this.prisma.exchangeRate.findFirst({
      where: {
        fromCurrencyId: query.fromCurrencyId,
        toCurrencyId: query.toCurrencyId,
        effectiveFrom: { lte: asOf },
        OR: [{ effectiveTo: null }, { effectiveTo: { gt: asOf } }],
      },
      select: EXCHANGE_RATE_SELECT,
      orderBy: [{ effectiveFrom: 'desc' }, { id: 'asc' }],
    });

    if (!rate) {
      throw new NotFoundException(
        `No effective exchange rate found from ${query.fromCurrencyId} to ${query.toCurrencyId} at ${asOf.toISOString()}`,
      );
    }
    return rate;
  }

  async findEffectiveRateInTx(
    tx: Prisma.TransactionClient,
    params: {
      fromCurrencyId: string;
      toCurrencyId: string;
      asOf: Date;
    },
  ) {
    if (params.fromCurrencyId === params.toCurrencyId) {
      return null;
    }
    return tx.exchangeRate.findFirst({
      where: {
        fromCurrencyId: params.fromCurrencyId,
        toCurrencyId: params.toCurrencyId,
        effectiveFrom: { lte: params.asOf },
        OR: [{ effectiveTo: null }, { effectiveTo: { gt: params.asOf } }],
      },
      select: EXCHANGE_RATE_SELECT,
      orderBy: [{ effectiveFrom: 'desc' }, { id: 'asc' }],
    });
  }

  async getExchangeRateById(id: string) {
    const rate = await this.prisma.exchangeRate.findUnique({
      where: { id },
      select: EXCHANGE_RATE_SELECT,
    });
    if (!rate) {
      throw new NotFoundException(`Exchange rate ${id} not found`);
    }
    return rate;
  }

  async updateExchangeRate(
    id: string,
    dto: UpdateExchangeRateDto,
    actorId: string,
  ) {
    try {
      return await this.prisma.$transaction(async (tx) => {
        const lockedRows = await tx.$queryRaw<LockedExchangeRateRow[]>`
          SELECT
            id,
            from_currency_id,
            to_currency_id,
            rate,
            effective_from,
            effective_to,
            source
          FROM exchange_rates
          WHERE id = ${id}::uuid
          FOR UPDATE
        `;
        const locked = lockedRows[0];
        if (!locked) {
          throw new NotFoundException(`Exchange rate ${id} not found`);
        }

        const [journalRefCount, fxLegRefCount] = await Promise.all([
          tx.journalEntry.count({ where: { exchangeRateId: id } }),
          tx.customerCreditCheckFxLeg.count({ where: { exchangeRateId: id } }),
        ]);
        const isReferenced = journalRefCount > 0 || fxLegRefCount > 0;

        let nextRate = new Prisma.Decimal(locked.rate);
        if (dto.rate !== undefined) {
          const parsedRate = new Prisma.Decimal(dto.rate);
          if (parsedRate.lte(0)) {
            throw new UnprocessableEntityException(
              'rate must be strictly positive',
            );
          }
          if (isReferenced && !parsedRate.eq(nextRate)) {
            throw new ConflictException(
              'Cannot modify rate on an exchange rate referenced by historical journals or credit checks',
            );
          }
          nextRate = parsedRate;
        }

        const nextEffectiveTo =
          dto.effectiveTo !== undefined
            ? dto.effectiveTo === null
              ? null
              : this.parseTimestamp(dto.effectiveTo, 'effectiveTo')
            : locked.effective_to;

        if (nextEffectiveTo && nextEffectiveTo <= locked.effective_from) {
          throw new UnprocessableEntityException(
            'effectiveTo must be strictly greater than effectiveFrom',
          );
        }

        if (isReferenced && dto.effectiveTo !== undefined && nextEffectiveTo) {
          const [violatingJournalCount, violatingFxLegCount] = await Promise.all([
            tx.journalEntry.count({
              where: {
                exchangeRateId: id,
                OR: [
                  { entryDate: { gte: nextEffectiveTo } },
                  { postingDate: { gte: nextEffectiveTo } },
                ],
              },
            }),
            tx.customerCreditCheckFxLeg.count({
              where: {
                exchangeRateId: id,
                OR: [
                  { rateEffectiveFrom: { gte: nextEffectiveTo } },
                  { createdAt: { gte: nextEffectiveTo } },
                ],
              },
            }),
          ]);
          if (violatingJournalCount > 0 || violatingFxLegCount > 0) {
            throw new ConflictException(
              'Cannot set effectiveTo to or before an existing historical journal or credit-check reference',
            );
          }
        }

        const data: Prisma.ExchangeRateUpdateInput = {};
        if (dto.rate !== undefined) data.rate = nextRate;
        if (dto.effectiveTo !== undefined) data.effectiveTo = nextEffectiveTo;
        if (dto.source !== undefined) data.source = dto.source;

        const updated = await tx.exchangeRate.update({
          where: { id },
          data,
          select: EXCHANGE_RATE_SELECT,
        });

        await this.writeAuditLog(tx, actorId, 'EXCHANGE_RATE_UPDATED', {
          entityType: 'ExchangeRate',
          entityId: updated.id,
          before: {
            rate: new Prisma.Decimal(locked.rate).toFixed(6),
            effectiveTo: locked.effective_to?.toISOString() ?? null,
            source: locked.source,
          },
          after: {
            rate: new Prisma.Decimal(updated.rate).toFixed(6),
            effectiveTo: updated.effectiveTo?.toISOString() ?? null,
            source: updated.source,
          },
        });

        return updated;
      });
    } catch (error) {
      this.rethrowDatabaseError(error);
    }
  }

  private async lockAndValidateActiveCurrencyPair(
    tx: Prisma.TransactionClient,
    fromCurrencyId: string,
    toCurrencyId: string,
  ): Promise<void> {
    const sortedIds = [fromCurrencyId, toCurrencyId].sort((a, b) =>
      a.localeCompare(b),
    );
    const rows = await tx.$queryRaw<Array<{ id: string; is_active: boolean }>>`
      SELECT id, is_active
      FROM currencies
      WHERE id = ANY(${sortedIds}::uuid[])
      ORDER BY id ASC
      FOR SHARE
    `;
    const byId = new Map(rows.map((r) => [r.id, r]));
    for (const id of sortedIds) {
      const row = byId.get(id);
      if (!row || !row.is_active) {
        throw new UnprocessableEntityException(
          `Currency ${id} does not exist or is inactive`,
        );
      }
    }
  }

  private parseTimestamp(raw: string, fieldName: string): Date {
    const parsed = new Date(raw);
    if (Number.isNaN(parsed.getTime())) {
      throw new UnprocessableEntityException(`Invalid ${fieldName}`);
    }
    return parsed;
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

  private rethrowDatabaseError(error: unknown): never {
    if (error instanceof Prisma.PrismaClientKnownRequestError) {
      if (error.code === 'P2002') {
        throw new ConflictException(
          'An exchange rate with this currency pair and effectiveFrom already exists',
        );
      }
      if (error.code === 'P2003') {
        throw new UnprocessableEntityException('Invalid currency reference');
      }
      const metaCode = (error.meta as { code?: string } | undefined)?.code;
      if (
        metaCode === '23P01' ||
        error.message.includes('23P01') ||
        error.message.includes('excl_exchange_rates_no_overlap')
      ) {
        throw new ConflictException(
          'Exchange rate effective interval overlaps an existing rate for this currency pair',
        );
      }
    }
    if (
      error instanceof Prisma.PrismaClientUnknownRequestError &&
      (error.message.includes('23P01') ||
        error.message.includes('excl_exchange_rates_no_overlap'))
    ) {
      throw new ConflictException(
        'Exchange rate effective interval overlaps an existing rate for this currency pair',
      );
    }
    if (
      error instanceof Prisma.PrismaClientUnknownRequestError &&
      error.message.includes('23514')
    ) {
      throw new UnprocessableEntityException(
        'Exchange rate rejected by database check constraint',
      );
    }
    throw error;
  }
}
