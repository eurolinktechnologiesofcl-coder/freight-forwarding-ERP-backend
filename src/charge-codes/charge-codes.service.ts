import {
  ConflictException,
  Injectable,
  NotFoundException,
  UnprocessableEntityException,
} from '@nestjs/common';
import {
  AccountType,
  ApBillStatus,
  ChargeCategory,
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
import type { CreateChargeCodeDto } from './dto/create-charge-code.dto.js';
import type { ListChargeCodesQueryDto } from './dto/list-charge-codes-query.dto.js';
import type { UpdateChargeCodeDto } from './dto/update-charge-code.dto.js';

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

interface LockedChargeCodeRow {
  id: string;
  code: string;
  name: string;
  category: ChargeCategory;
  default_tax_type_id: string | null;
  revenue_account_id: string | null;
  cost_account_id: string | null;
  is_active: boolean;
}

interface LockedAccountRow {
  id: string;
  account_type: AccountType;
  is_active: boolean;
  is_posting: boolean;
}

interface LockedTaxTypeRow {
  id: string;
  is_active: boolean;
}

const CHARGE_CODE_SELECT = {
  id: true,
  code: true,
  name: true,
  category: true,
  defaultTaxTypeId: true,
  revenueAccountId: true,
  costAccountId: true,
  isActive: true,
  createdAt: true,
  updatedAt: true,
  defaultTaxType: {
    select: {
      id: true,
      code: true,
      name: true,
      percentage: true,
      isActive: true,
    },
  },
  revenueAccount: {
    select: {
      id: true,
      accountCode: true,
      name: true,
      accountType: true,
      isPosting: true,
      isActive: true,
    },
  },
  costAccount: {
    select: {
      id: true,
      accountCode: true,
      name: true,
      accountType: true,
      isPosting: true,
      isActive: true,
    },
  },
} as const;

@Injectable()
export class ChargeCodesService {
  constructor(private readonly prisma: PrismaService) {}

  async createChargeCode(dto: CreateChargeCodeDto, actorId: string) {
    const code = dto.code.trim().toUpperCase();
    const name = dto.name.trim();
    const defaultTaxTypeId = dto.defaultTaxTypeId ?? null;
    const revenueAccountId = dto.revenueAccountId ?? null;
    const costAccountId = dto.costAccountId ?? null;

    try {
      return await this.prisma.$transaction(async (tx) => {
        // Canonical lock order: chart_of_accounts (ASC UUID FOR SHARE) -> tax_types (FOR SHARE)
        await this.lockAndValidateMappingReferences(tx, {
          revenueAccountId,
          costAccountId,
          taxTypeId: defaultTaxTypeId,
        });

        const existing = await tx.chargeCode.findUnique({
          where: { code },
          select: { id: true },
        });
        if (existing) {
          throw new ConflictException(
            `Charge code with code ${code} already exists`,
          );
        }

        const created = await tx.chargeCode.create({
          data: {
            code,
            name,
            category: dto.category,
            defaultTaxTypeId,
            revenueAccountId,
            costAccountId,
            isActive: true,
          },
          select: CHARGE_CODE_SELECT,
        });

        await this.writeAuditLog(tx, actorId, 'CHARGE_CODE_CREATED', {
          entityType: 'ChargeCode',
          entityId: created.id,
          after: {
            code: created.code,
            name: created.name,
            category: created.category,
            defaultTaxTypeId: created.defaultTaxTypeId,
            revenueAccountId: created.revenueAccountId,
            costAccountId: created.costAccountId,
            isActive: created.isActive,
          },
        });

        return created;
      });
    } catch (error) {
      this.rethrowDatabaseError(
        error,
        `Charge code with code ${code} already exists`,
      );
    }
  }

  async listChargeCodes(
    query: ListChargeCodesQueryDto,
  ): Promise<PaginatedResult<Record<string, unknown>>> {
    const page = query.page ?? 1;
    const limit = query.limit ?? 50;
    const skip = (page - 1) * limit;

    const where: Prisma.ChargeCodeWhereInput = {};
    if (query.isActive !== undefined) where.isActive = query.isActive;
    if (query.category !== undefined) where.category = query.category;
    if (query.defaultTaxTypeId !== undefined) {
      where.defaultTaxTypeId = query.defaultTaxTypeId;
    }
    if (query.search) {
      where.OR = [
        { code: { contains: query.search, mode: 'insensitive' } },
        { name: { contains: query.search, mode: 'insensitive' } },
      ];
    }

    const [data, total] = await Promise.all([
      this.prisma.chargeCode.findMany({
        where,
        select: CHARGE_CODE_SELECT,
        orderBy: [{ code: 'asc' }, { id: 'asc' }],
        skip,
        take: limit,
      }),
      this.prisma.chargeCode.count({ where }),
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

  async getChargeCodeById(id: string) {
    const chargeCode = await this.prisma.chargeCode.findUnique({
      where: { id },
      select: CHARGE_CODE_SELECT,
    });
    if (!chargeCode) {
      throw new NotFoundException(`Charge code ${id} not found`);
    }
    return chargeCode;
  }

  async updateChargeCode(
    id: string,
    dto: UpdateChargeCodeDto,
    actorId: string,
  ) {
    const nextCode =
      dto.code !== undefined ? dto.code.trim().toUpperCase() : undefined;
    const nextName = dto.name !== undefined ? dto.name.trim() : undefined;

    const preRead = await this.prisma.chargeCode.findUnique({
      where: { id },
      select: {
        id: true,
        defaultTaxTypeId: true,
        revenueAccountId: true,
        costAccountId: true,
      },
    });
    if (!preRead) {
      throw new NotFoundException(`Charge code ${id} not found`);
    }

    const targetTaxTypeId =
      dto.defaultTaxTypeId !== undefined
        ? dto.defaultTaxTypeId
        : preRead.defaultTaxTypeId;
    const targetRevenueAccountId =
      dto.revenueAccountId !== undefined
        ? dto.revenueAccountId
        : preRead.revenueAccountId;
    const targetCostAccountId =
      dto.costAccountId !== undefined
        ? dto.costAccountId
        : preRead.costAccountId;

    try {
      return await this.prisma.$transaction(async (tx) => {
        // Canonical lock order: chart_of_accounts (ASC UUID FOR SHARE) -> tax_types (FOR SHARE) -> charge_codes (FOR UPDATE)
        await this.lockAndValidateMappingReferences(tx, {
          revenueAccountId: targetRevenueAccountId,
          costAccountId: targetCostAccountId,
          taxTypeId: targetTaxTypeId,
        });

        const lockedRows = await tx.$queryRaw<LockedChargeCodeRow[]>`
          SELECT id, code, name, category, default_tax_type_id, revenue_account_id, cost_account_id, is_active
          FROM charge_codes
          WHERE id = ${id}::uuid
          FOR UPDATE
        `;
        const locked = lockedRows[0];
        if (!locked) {
          throw new NotFoundException(`Charge code ${id} not found`);
        }
        if (!locked.is_active) {
          throw new ConflictException(`Charge code ${id} is inactive`);
        }

        if (
          (dto.defaultTaxTypeId === undefined &&
            locked.default_tax_type_id !== preRead.defaultTaxTypeId) ||
          (dto.revenueAccountId === undefined &&
            locked.revenue_account_id !== preRead.revenueAccountId) ||
          (dto.costAccountId === undefined &&
            locked.cost_account_id !== preRead.costAccountId)
        ) {
          throw new ConflictException(
            'Charge code mappings changed concurrently; please retry',
          );
        }

        if (nextCode !== undefined && nextCode !== locked.code) {
          const duplicate = await tx.chargeCode.findUnique({
            where: { code: nextCode },
            select: { id: true },
          });
          if (duplicate && duplicate.id !== id) {
            throw new ConflictException(
              `Charge code with code ${nextCode} already exists`,
            );
          }
        }

        const data: Prisma.ChargeCodeUncheckedUpdateInput = {};
        if (nextCode !== undefined) data.code = nextCode;
        if (nextName !== undefined) data.name = nextName;
        if (dto.category !== undefined) data.category = dto.category;
        if (dto.defaultTaxTypeId !== undefined) {
          data.defaultTaxTypeId = dto.defaultTaxTypeId;
        }
        if (dto.revenueAccountId !== undefined) {
          data.revenueAccountId = dto.revenueAccountId;
        }
        if (dto.costAccountId !== undefined) {
          data.costAccountId = dto.costAccountId;
        }

        const updated = await tx.chargeCode.update({
          where: { id },
          data,
          select: CHARGE_CODE_SELECT,
        });

        await this.writeAuditLog(tx, actorId, 'CHARGE_CODE_UPDATED', {
          entityType: 'ChargeCode',
          entityId: updated.id,
          before: {
            code: locked.code,
            name: locked.name,
            category: locked.category,
            defaultTaxTypeId: locked.default_tax_type_id,
            revenueAccountId: locked.revenue_account_id,
            costAccountId: locked.cost_account_id,
          },
          after: {
            code: updated.code,
            name: updated.name,
            category: updated.category,
            defaultTaxTypeId: updated.defaultTaxTypeId,
            revenueAccountId: updated.revenueAccountId,
            costAccountId: updated.costAccountId,
          },
        });

        return updated;
      });
    } catch (error) {
      this.rethrowDatabaseError(
        error,
        'Charge code conflicts with an existing record',
      );
    }
  }

  async deactivateChargeCode(id: string, actorId: string) {
    return this.prisma.$transaction(async (tx) => {
      const lockedRows = await tx.$queryRaw<LockedChargeCodeRow[]>`
        SELECT id, code, name, category, default_tax_type_id, revenue_account_id, cost_account_id, is_active
        FROM charge_codes
        WHERE id = ${id}::uuid
        FOR UPDATE
      `;
      const locked = lockedRows[0];
      if (!locked) {
        throw new NotFoundException(`Charge code ${id} not found`);
      }
      if (!locked.is_active) {
        throw new ConflictException(`Charge code ${id} is already inactive`);
      }

      const [
        activeRateCards,
        openRateRequestItems,
        openCostingLines,
        openQuotationLines,
        activeJobBudgetLines,
        activeJobAdditionalCosts,
        inFlightApBillLines,
        inFlightJournalLines,
      ] = await Promise.all([
        tx.vendorRateCard.count({
          where: { chargeCodeId: id, isActive: true },
        }),
        tx.vendorRateRequestItem.count({
          where: {
            chargeCodeId: id,
            rateRequest: {
              status: {
                in: [RateRequestStatus.DRAFT, RateRequestStatus.SENT],
              },
            },
          },
        }),
        tx.costingLine.count({
          where: {
            chargeCodeId: id,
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
        tx.quotationLine.count({
          where: {
            chargeCodeId: id,
            quotationVersion: {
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
                    QuotationStatus.WON,
                    QuotationStatus.LOST,
                    QuotationStatus.EXPIRED,
                  ],
                },
              },
            },
          },
        }),
        tx.jobBudgetLine.count({
          where: {
            chargeCodeId: id,
            job: {
              closureStatus: { not: JobClosureStatus.CLOSED },
              operationalStatus: { not: JobOperationalStatus.CANCELLED },
            },
          },
        }),
        tx.jobAdditionalCost.count({
          where: {
            chargeCodeId: id,
            job: {
              closureStatus: { not: JobClosureStatus.CLOSED },
              operationalStatus: { not: JobOperationalStatus.CANCELLED },
            },
          },
        }),
        tx.apBillLine.count({
          where: {
            chargeCodeId: id,
            bill: {
              status: {
                in: [
                  ApBillStatus.DRAFT,
                  ApBillStatus.PENDING_APPROVAL,
                  ApBillStatus.APPROVED,
                ],
              },
            },
          },
        }),
        tx.journalEntryLine.count({
          where: {
            chargeCodeId: id,
            journalEntry: {
              status: {
                in: [
                  JournalEntryStatus.DRAFT,
                  JournalEntryStatus.PENDING_APPROVAL,
                ],
              },
            },
          },
        }),
      ]);

      if (
        activeRateCards > 0 ||
        openRateRequestItems > 0 ||
        openCostingLines > 0 ||
        openQuotationLines > 0 ||
        activeJobBudgetLines > 0 ||
        activeJobAdditionalCosts > 0 ||
        inFlightApBillLines > 0 ||
        inFlightJournalLines > 0
      ) {
        throw new ConflictException(
          'Cannot deactivate charge code referenced by active rate cards or in-flight requests, costings, quotations, jobs, AP bills, or journals',
        );
      }

      const deactivated = await tx.chargeCode.update({
        where: { id },
        data: { isActive: false },
        select: CHARGE_CODE_SELECT,
      });

      await this.writeAuditLog(tx, actorId, 'CHARGE_CODE_DEACTIVATED', {
        entityType: 'ChargeCode',
        entityId: deactivated.id,
        before: { isActive: true },
        after: { isActive: false },
      });

      return deactivated;
    });
  }

  private async lockAndValidateMappingReferences(
    tx: Prisma.TransactionClient,
    params: {
      revenueAccountId: string | null;
      costAccountId: string | null;
      taxTypeId: string | null;
    },
  ): Promise<void> {
    const sortedAccountIds = Array.from(
      new Set(
        [params.revenueAccountId, params.costAccountId].filter(
          (id): id is string => Boolean(id),
        ),
      ),
    ).sort((a, b) => a.localeCompare(b));

    const accountMap = new Map<string, LockedAccountRow>();
    for (const accountId of sortedAccountIds) {
      const rows = await tx.$queryRaw<LockedAccountRow[]>`
        SELECT id, account_type, is_active, is_posting
        FROM chart_of_accounts
        WHERE id = ${accountId}::uuid
        FOR SHARE
      `;
      const account = rows[0];
      if (!account) {
        throw new UnprocessableEntityException(
          `Ledger account ${accountId} not found`,
        );
      }
      if (!account.is_active || !account.is_posting) {
        throw new UnprocessableEntityException(
          `Ledger account ${accountId} must be an active posting account`,
        );
      }
      accountMap.set(accountId, account);
    }

    if (params.revenueAccountId) {
      const revAccount = accountMap.get(params.revenueAccountId);
      if (!revAccount || revAccount.account_type !== AccountType.REVENUE) {
        throw new UnprocessableEntityException(
          `Revenue account ${params.revenueAccountId} must have account type REVENUE`,
        );
      }
    }

    if (params.costAccountId) {
      const costAccount = accountMap.get(params.costAccountId);
      if (!costAccount || costAccount.account_type !== AccountType.EXPENSE) {
        throw new UnprocessableEntityException(
          `Cost account ${params.costAccountId} must have account type EXPENSE`,
        );
      }
    }

    if (params.taxTypeId) {
      const taxRows = await tx.$queryRaw<LockedTaxTypeRow[]>`
        SELECT id, is_active
        FROM tax_types
        WHERE id = ${params.taxTypeId}::uuid
        FOR SHARE
      `;
      const taxType = taxRows[0];
      if (!taxType) {
        throw new UnprocessableEntityException(
          `Tax type ${params.taxTypeId} not found`,
        );
      }
      if (!taxType.is_active) {
        throw new UnprocessableEntityException(
          `Tax type ${params.taxTypeId} is inactive`,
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
        throw new UnprocessableEntityException(
          'Invalid COA account or tax type reference',
        );
      }
    }
    throw error;
  }
}
