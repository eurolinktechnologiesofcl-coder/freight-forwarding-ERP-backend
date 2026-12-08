import {
  ConflictException,
  Injectable,
  NotFoundException,
  UnprocessableEntityException,
} from '@nestjs/common';
import {
  ApBillStatus,
  ApPaymentBatchStatus,
  ApPaymentStatus,
  ApprovalRequestStatus,
  CostingVersionStatus,
  JobClosureStatus,
  JobOperationalStatus,
  JournalEntryStatus,
  Prisma,
  QuotationStatus,
  QuotationVersionStatus,
  RateRequestStatus,
} from '@prisma/client';
import { PrismaService } from '../database/prisma.service.js';
import type { CreateCurrencyDto } from './dto/create-currency.dto.js';
import type { ListCurrenciesQueryDto } from './dto/list-currencies-query.dto.js';
import type { UpdateCurrencyDto } from './dto/update-currency.dto.js';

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

interface LockedCurrencyRow {
  id: string;
  code: string;
  name: string;
  symbol: string | null;
  decimal_places: number;
  is_base: boolean;
  is_active: boolean;
}

const CURRENCY_SELECT = {
  id: true,
  code: true,
  name: true,
  symbol: true,
  decimalPlaces: true,
  isBase: true,
  isActive: true,
  createdAt: true,
  updatedAt: true,
} as const;

@Injectable()
export class CurrenciesService {
  constructor(private readonly prisma: PrismaService) {}

  async createCurrency(dto: CreateCurrencyDto, actorId: string) {
    try {
      return await this.prisma.$transaction(async (tx) => {
        const isBase = dto.isBase ?? false;
        if (isBase) {
          // Canonical lock order: accounting_configs (FOR SHARE) before currencies
          const activeConfigs = await tx.$queryRaw<Array<{ id: string }>>`
            SELECT id
            FROM accounting_configs
            WHERE is_active = true
            ORDER BY id ASC
            FOR SHARE
          `;
          if (activeConfigs.length > 0) {
            throw new ConflictException(
              'Cannot create a new base currency while an active accounting configuration exists',
            );
          }
        }

        const created = await tx.currency.create({
          data: {
            code: dto.code,
            name: dto.name,
            symbol: dto.symbol ?? null,
            decimalPlaces: dto.decimalPlaces ?? 2,
            isBase,
            isActive: true,
          },
          select: CURRENCY_SELECT,
        });

        await this.writeAuditLog(tx, actorId, 'CURRENCY_CREATED', {
          entityType: 'Currency',
          entityId: created.id,
          after: {
            code: created.code,
            name: created.name,
            symbol: created.symbol,
            decimalPlaces: created.decimalPlaces,
            isBase: created.isBase,
            isActive: created.isActive,
          },
        });

        return created;
      });
    } catch (error) {
      this.rethrowDatabaseError(
        error,
        'Currency code already exists or a base currency is already designated',
      );
    }
  }

  async listCurrencies(query: ListCurrenciesQueryDto): Promise<PaginatedResult<unknown>> {
    const page = query.page ?? 1;
    const limit = query.limit ?? 50;
    const skip = (page - 1) * limit;

    const where: Prisma.CurrencyWhereInput = {};
    if (query.isActive !== undefined) {
      where.isActive = query.isActive;
    }
    if (query.isBase !== undefined) {
      where.isBase = query.isBase;
    }
    if (query.search) {
      where.OR = [
        { code: { contains: query.search, mode: 'insensitive' } },
        { name: { contains: query.search, mode: 'insensitive' } },
      ];
    }

    const [data, total] = await Promise.all([
      this.prisma.currency.findMany({
        where,
        select: CURRENCY_SELECT,
        orderBy: [{ code: 'asc' }, { id: 'asc' }],
        skip,
        take: limit,
      }),
      this.prisma.currency.count({ where }),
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

  async getCurrencyById(id: string) {
    const currency = await this.prisma.currency.findUnique({
      where: { id },
      select: CURRENCY_SELECT,
    });
    if (!currency) {
      throw new NotFoundException(`Currency ${id} not found`);
    }
    return currency;
  }

  async updateCurrency(id: string, dto: UpdateCurrencyDto, actorId: string) {
    try {
      return await this.prisma.$transaction(async (tx) => {
        if (dto.decimalPlaces !== undefined) {
          // Canonical lock order: accounting_configs (FOR SHARE) before currencies (FOR UPDATE)
          await tx.$queryRaw<Array<{ id: string }>>`
            SELECT id
            FROM accounting_configs
            WHERE is_active = true
            ORDER BY id ASC
            FOR SHARE
          `;
        }

        const lockedRows = await tx.$queryRaw<LockedCurrencyRow[]>`
          SELECT id, code, name, symbol, decimal_places, is_base, is_active
          FROM currencies
          WHERE id = ${id}::uuid
          FOR UPDATE
        `;
        const locked = lockedRows[0];
        if (!locked) {
          throw new NotFoundException(`Currency ${id} not found`);
        }

        if (
          dto.decimalPlaces !== undefined &&
          dto.decimalPlaces !== locked.decimal_places
        ) {
          await this.assertDecimalPlacesMutable(tx, id);
        }

        const data: Prisma.CurrencyUpdateInput = {};
        if (dto.name !== undefined) data.name = dto.name;
        if (dto.symbol !== undefined) data.symbol = dto.symbol;
        if (dto.decimalPlaces !== undefined) data.decimalPlaces = dto.decimalPlaces;

        const updated = await tx.currency.update({
          where: { id },
          data,
          select: CURRENCY_SELECT,
        });

        await this.writeAuditLog(tx, actorId, 'CURRENCY_UPDATED', {
          entityType: 'Currency',
          entityId: updated.id,
          before: {
            name: locked.name,
            symbol: locked.symbol,
            decimalPlaces: locked.decimal_places,
          },
          after: {
            name: updated.name,
            symbol: updated.symbol,
            decimalPlaces: updated.decimalPlaces,
          },
        });

        return updated;
      });
    } catch (error) {
      this.rethrowDatabaseError(error, 'Currency update conflicts with existing data');
    }
  }

  async setBaseCurrency(id: string, actorId: string) {
    return this.prisma.$transaction(async (tx) => {
      const lockedRows = await tx.$queryRaw<LockedCurrencyRow[]>`
        SELECT id, code, name, symbol, decimal_places, is_base, is_active
        FROM currencies
        WHERE id = ${id}::uuid
        FOR UPDATE
      `;
      const locked = lockedRows[0];
      if (!locked) {
        throw new NotFoundException(`Currency ${id} not found`);
      }
      if (!locked.is_active) {
        throw new ConflictException(`Currency ${id} is inactive`);
      }
      if (locked.is_base) {
        return tx.currency.findUniqueOrThrow({
          where: { id },
          select: CURRENCY_SELECT,
        });
      }

      const existingBase = await tx.currency.findFirst({
        where: { isBase: true, id: { not: id } },
        select: { id: true, code: true },
      });
      if (existingBase) {
        throw new ConflictException(
          `Base currency ${existingBase.code} is already configured`,
        );
      }

      const updated = await tx.currency.update({
        where: { id },
        data: { isBase: true },
        select: CURRENCY_SELECT,
      });

      await this.writeAuditLog(tx, actorId, 'CURRENCY_SET_BASE', {
        entityType: 'Currency',
        entityId: updated.id,
        code: updated.code,
      });

      return updated;
    });
  }

  async deactivateCurrency(id: string, actorId: string) {
    return this.prisma.$transaction(async (tx) => {
      // Canonical lock order: accounting_configs (FOR SHARE) before currencies (FOR UPDATE)
      const activeConfigs = await tx.$queryRaw<
        Array<{ id: string; base_currency_id: string }>
      >`
        SELECT id, base_currency_id
        FROM accounting_configs
        WHERE is_active = true
        ORDER BY id ASC
        FOR SHARE
      `;

      const lockedRows = await tx.$queryRaw<LockedCurrencyRow[]>`
        SELECT id, code, name, symbol, decimal_places, is_base, is_active
        FROM currencies
        WHERE id = ${id}::uuid
        FOR UPDATE
      `;
      const locked = lockedRows[0];
      if (!locked) {
        throw new NotFoundException(`Currency ${id} not found`);
      }
      if (!locked.is_active) {
        throw new ConflictException(`Currency ${id} is already inactive`);
      }
      if (
        locked.is_base ||
        activeConfigs.some((cfg) => cfg.base_currency_id === id)
      ) {
        throw new ConflictException(
          'Cannot deactivate the base currency or a currency referenced by the active accounting configuration',
        );
      }

      const now = new Date();
      const [
        activeRates,
        activeCustomers,
        activeCreditProfiles,
        activeVendors,
        activeVendorCurrencies,
        activeRateCards,
        openRateResponses,
        openRateResponseLines,
        openCostingVersions,
        openCostingLines,
        openQuotations,
        activePolicies,
        pendingApprovals,
        openJobs,
        openJobBudgets,
        openCarrierBookings,
        openJobAddCosts,
        inFlightJournals,
        inFlightBills,
        inFlightPayments,
        inFlightBatchItems,
      ] = await Promise.all([
        tx.exchangeRate.count({
          where: {
            OR: [{ fromCurrencyId: id }, { toCurrencyId: id }],
            AND: [{ OR: [{ effectiveTo: null }, { effectiveTo: { gt: now } }] }],
          },
        }),
        tx.customer.count({ where: { defaultCurrencyId: id, isActive: true } }),
        tx.customerCreditProfile.count({
          where: { currencyId: id, customer: { isActive: true } },
        }),
        tx.vendor.count({ where: { defaultCurrencyId: id, isActive: true } }),
        tx.vendorCurrency.count({
          where: { currencyId: id, vendor: { isActive: true } },
        }),
        tx.vendorRateCard.count({
          where: { currencyId: id, isActive: true, vendor: { isActive: true } },
        }),
        tx.vendorRateResponse.count({
          where: {
            currencyId: id,
            recipient: {
              rateRequest: {
                status: {
                  in: [
                    RateRequestStatus.DRAFT,
                    RateRequestStatus.SENT,
                  ],
                },
              },
            },
          },
        }),
        tx.vendorRateResponseLine.count({
          where: {
            currencyId: id,
            rateResponse: {
              recipient: {
                rateRequest: {
                  status: {
                    in: [
                      RateRequestStatus.DRAFT,
                      RateRequestStatus.SENT,
                    ],
                  },
                },
              },
            },
          },
        }),
        tx.costingVersion.count({
          where: {
            currencyId: id,
            status: {
              in: [
                CostingVersionStatus.DRAFT,
                CostingVersionStatus.PENDING_APPROVAL,
              ],
            },
          },
        }),
        tx.costingLine.count({
          where: {
            currencyId: id,
            costingVersion: {
              status: {
                in: [
                  CostingVersionStatus.DRAFT,
                  CostingVersionStatus.PENDING_APPROVAL,
                ],
              },
            },
          },
        }),
        tx.quotationVersion.count({
          where: {
            currencyId: id,
            status: {
              in: [
                QuotationVersionStatus.DRAFT,
                QuotationVersionStatus.PENDING_APPROVAL,
                QuotationVersionStatus.APPROVED,
              ],
            },
            quotation: {
              status: {
                notIn: [
                  QuotationStatus.LOST,
                  QuotationStatus.EXPIRED,
                ],
              },
            },
          },
        }),
        tx.approvalPolicy.count({ where: { currencyId: id, isActive: true } }),
        tx.approvalRequest.count({
          where: { currencyId: id, status: ApprovalRequestStatus.PENDING },
        }),
        tx.job.count({
          where: {
            currencyId: id,
            operationalStatus: { not: JobOperationalStatus.CANCELLED },
            closureStatus: { not: JobClosureStatus.CLOSED },
          },
        }),
        tx.jobBudgetLine.count({
          where: {
            currencyId: id,
            job: {
              operationalStatus: { not: JobOperationalStatus.CANCELLED },
              closureStatus: { not: JobClosureStatus.CLOSED },
            },
          },
        }),
        tx.carrierBooking.count({
          where: {
            currencyId: id,
            job: {
              operationalStatus: { not: JobOperationalStatus.CANCELLED },
              closureStatus: { not: JobClosureStatus.CLOSED },
            },
          },
        }),
        tx.jobAdditionalCost.count({
          where: {
            currencyId: id,
            job: {
              operationalStatus: { not: JobOperationalStatus.CANCELLED },
              closureStatus: { not: JobClosureStatus.CLOSED },
            },
          },
        }),
        tx.journalEntry.count({
          where: {
            OR: [{ currencyId: id }, { baseCurrencyId: id }],
            status: {
              in: [
                JournalEntryStatus.DRAFT,
                JournalEntryStatus.PENDING_APPROVAL,
              ],
            },
          },
        }),
        tx.apBill.count({
          where: {
            OR: [{ currencyId: id }, { baseCurrencyId: id }],
            status: {
              in: [
                ApBillStatus.DRAFT,
                ApBillStatus.PENDING_APPROVAL,
                ApBillStatus.APPROVED,
              ],
            },
          },
        }),
        tx.apPayment.count({
          where: {
            OR: [{ currencyId: id }, { baseCurrencyId: id }],
            status: {
              in: [
                ApPaymentStatus.DRAFT,
                ApPaymentStatus.PENDING_APPROVAL,
                ApPaymentStatus.APPROVED,
              ],
            },
          },
        }),
        tx.apPaymentBatchItem.count({
          where: {
            currencyId: id,
            batch: {
              status: {
                in: [
                  ApPaymentBatchStatus.DRAFT,
                  ApPaymentBatchStatus.PENDING_APPROVAL,
                  ApPaymentBatchStatus.APPROVED,
                  ApPaymentBatchStatus.PROCESSING,
                  ApPaymentBatchStatus.AWAITING_APPROVAL,
                ],
              },
            },
          },
        }),
      ]);

      if (
        activeRates > 0 ||
        activeCustomers > 0 ||
        activeCreditProfiles > 0 ||
        activeVendors > 0 ||
        activeVendorCurrencies > 0 ||
        activeRateCards > 0 ||
        openRateResponses > 0 ||
        openRateResponseLines > 0 ||
        openCostingVersions > 0 ||
        openCostingLines > 0 ||
        openQuotations > 0 ||
        activePolicies > 0 ||
        pendingApprovals > 0 ||
        openJobs > 0 ||
        openJobBudgets > 0 ||
        openCarrierBookings > 0 ||
        openJobAddCosts > 0 ||
        inFlightJournals > 0 ||
        inFlightBills > 0 ||
        inFlightPayments > 0 ||
        inFlightBatchItems > 0
      ) {
        throw new ConflictException(
          'Cannot deactivate currency with active master references, open exchange rates, pending approvals, or in-flight operational/financial records',
        );
      }

      const deactivated = await tx.currency.update({
        where: { id },
        data: { isActive: false },
        select: CURRENCY_SELECT,
      });

      await this.writeAuditLog(tx, actorId, 'CURRENCY_DEACTIVATED', {
        entityType: 'Currency',
        entityId: deactivated.id,
        before: { isActive: true },
        after: { isActive: false },
      });

      return deactivated;
    });
  }

  private async assertDecimalPlacesMutable(
    tx: Prisma.TransactionClient,
    currencyId: string,
  ): Promise<void> {
    const [
      configs,
      journals,
      apBills,
      apPayments,
      apBatchItems,
      jobs,
      jobBudgets,
      carrierBookings,
      jobAddCosts,
      quotations,
      costings,
      creditChecks,
      creditCheckLines,
      creditCheckFxLegs,
      costingLines,
      rateResponses,
      rateResponseLines,
    ] = await Promise.all([
      tx.accountingConfig.count({ where: { baseCurrencyId: currencyId } }),
      tx.journalEntry.count({
        where: { OR: [{ currencyId }, { baseCurrencyId: currencyId }] },
      }),
      tx.apBill.count({
        where: { OR: [{ currencyId }, { baseCurrencyId: currencyId }] },
      }),
      tx.apPayment.count({
        where: { OR: [{ currencyId }, { baseCurrencyId: currencyId }] },
      }),
      tx.apPaymentBatchItem.count({ where: { currencyId } }),
      tx.job.count({ where: { currencyId } }),
      tx.jobBudgetLine.count({ where: { currencyId } }),
      tx.carrierBooking.count({ where: { currencyId } }),
      tx.jobAdditionalCost.count({ where: { currencyId } }),
      tx.quotationVersion.count({ where: { currencyId } }),
      tx.costingVersion.count({ where: { currencyId } }),
      tx.customerCreditCheck.count({ where: { currencyId } }),
      tx.customerCreditCheckLine.count({
        where: {
          OR: [
            { originalCurrencyId: currencyId },
            { targetCurrencyId: currencyId },
          ],
        },
      }),
      tx.customerCreditCheckFxLeg.count({
        where: {
          OR: [
            { fromCurrencyId: currencyId },
            { toCurrencyId: currencyId },
          ],
        },
      }),
      tx.costingLine.count({ where: { currencyId } }),
      tx.vendorRateResponse.count({ where: { currencyId } }),
      tx.vendorRateResponseLine.count({ where: { currencyId } }),
    ]);

    if (
      configs > 0 ||
      journals > 0 ||
      apBills > 0 ||
      apPayments > 0 ||
      apBatchItems > 0 ||
      jobs > 0 ||
      jobBudgets > 0 ||
      carrierBookings > 0 ||
      jobAddCosts > 0 ||
      quotations > 0 ||
      costings > 0 ||
      creditChecks > 0 ||
      creditCheckLines > 0 ||
      creditCheckFxLegs > 0 ||
      costingLines > 0 ||
      rateResponses > 0 ||
      rateResponseLines > 0
    ) {
      throw new ConflictException(
        'Cannot change decimalPlaces for a currency with existing accounting configuration, financial snapshots, or operational records',
      );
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
        throw new UnprocessableEntityException('Invalid foreign key reference');
      }
    }
    if (
      error instanceof Prisma.PrismaClientUnknownRequestError &&
      error.message.includes('23514')
    ) {
      throw new UnprocessableEntityException(
        'Currency rejected by database check constraint',
      );
    }
    throw error;
  }
}
