import {
  ConflictException,
  Injectable,
  NotFoundException,
  UnprocessableEntityException,
} from '@nestjs/common';
import {
  AccountType,
  ApBillStatus,
  JournalEntryStatus,
  Prisma,
  QuotationStatus,
  QuotationVersionStatus,
  TaxScope,
} from '@prisma/client';
import { PrismaService } from '../database/prisma.service.js';
import type { CreateTaxTypeDto } from './dto/create-tax-type.dto.js';
import type { ListTaxTypesQueryDto } from './dto/list-tax-types-query.dto.js';
import type { UpdateTaxTypeDto } from './dto/update-tax-type.dto.js';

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

interface LockedTaxTypeRow {
  id: string;
  code: string;
  name: string;
  percentage: Prisma.Decimal | string;
  scope: TaxScope;
  ledger_account_id: string | null;
  is_active: boolean;
}

interface LockedAccountRow {
  id: string;
  account_type: AccountType;
  is_active: boolean;
  is_posting: boolean;
}

const TAX_TYPE_SELECT = {
  id: true,
  code: true,
  name: true,
  percentage: true,
  scope: true,
  ledgerAccountId: true,
  isActive: true,
  createdAt: true,
  updatedAt: true,
  ledgerAccount: {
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
export class TaxTypesService {
  constructor(private readonly prisma: PrismaService) {}

  async createTaxType(dto: CreateTaxTypeDto, actorId: string) {
    const scope = dto.scope ?? TaxScope.PER_CHARGE_CODE;
    if (scope !== TaxScope.PER_CHARGE_CODE) {
      throw new UnprocessableEntityException(
        'PER_DOCUMENT tax scope is not yet supported',
      );
    }

    const percentage = this.parseAndValidatePercentage(dto.percentage);

    try {
      return await this.prisma.$transaction(async (tx) => {
        if (dto.ledgerAccountId) {
          await this.lockAndValidateLedgerAccount(tx, dto.ledgerAccountId);
        }

        const created = await tx.taxType.create({
          data: {
            code: dto.code,
            name: dto.name,
            percentage,
            scope,
            ledgerAccountId: dto.ledgerAccountId ?? null,
            isActive: true,
          },
          select: TAX_TYPE_SELECT,
        });

        await this.writeAuditLog(tx, actorId, 'TAX_TYPE_CREATED', {
          entityType: 'TaxType',
          entityId: created.id,
          after: {
            code: created.code,
            name: created.name,
            percentage: new Prisma.Decimal(created.percentage).toFixed(3),
            scope: created.scope,
            ledgerAccountId: created.ledgerAccountId,
            isActive: created.isActive,
          },
        });

        return created;
      });
    } catch (error) {
      this.rethrowDatabaseError(
        error,
        'Tax type with this code already exists',
      );
    }
  }

  async listTaxTypes(
    query: ListTaxTypesQueryDto,
  ): Promise<PaginatedResult<Record<string, unknown>>> {
    const page = query.page ?? 1;
    const limit = query.limit ?? 50;
    const skip = (page - 1) * limit;

    const where: Prisma.TaxTypeWhereInput = {};
    if (query.isActive !== undefined) where.isActive = query.isActive;
    if (query.scope !== undefined) where.scope = query.scope;
    if (query.search) {
      where.OR = [
        { code: { contains: query.search, mode: 'insensitive' } },
        { name: { contains: query.search, mode: 'insensitive' } },
      ];
    }

    const [data, total] = await Promise.all([
      this.prisma.taxType.findMany({
        where,
        select: TAX_TYPE_SELECT,
        orderBy: [{ code: 'asc' }, { id: 'asc' }],
        skip,
        take: limit,
      }),
      this.prisma.taxType.count({ where }),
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

  async getTaxTypeById(id: string) {
    const taxType = await this.prisma.taxType.findUnique({
      where: { id },
      select: TAX_TYPE_SELECT,
    });
    if (!taxType) {
      throw new NotFoundException(`Tax type ${id} not found`);
    }
    return taxType;
  }

  async updateTaxType(id: string, dto: UpdateTaxTypeDto, actorId: string) {
    if (dto.scope !== undefined && dto.scope !== TaxScope.PER_CHARGE_CODE) {
      throw new UnprocessableEntityException(
        'PER_DOCUMENT tax scope is not yet supported',
      );
    }

    const nextPercentage =
      dto.percentage !== undefined
        ? this.parseAndValidatePercentage(dto.percentage)
        : undefined;

    try {
      return await this.prisma.$transaction(async (tx) => {
        // Canonical lock order: chart_of_accounts (FOR SHARE) before tax_types (FOR UPDATE)
        if (dto.ledgerAccountId) {
          await this.lockAndValidateLedgerAccount(tx, dto.ledgerAccountId);
        }

        const lockedRows = await tx.$queryRaw<LockedTaxTypeRow[]>`
          SELECT id, code, name, percentage, scope, ledger_account_id, is_active
          FROM tax_types
          WHERE id = ${id}::uuid
          FOR UPDATE
        `;
        const locked = lockedRows[0];
        if (!locked) {
          throw new NotFoundException(`Tax type ${id} not found`);
        }
        if (!locked.is_active) {
          throw new ConflictException(`Tax type ${id} is inactive`);
        }

        if (dto.scope !== undefined && dto.scope !== locked.scope) {
          const [ccCount, qlCount, apCount, jelCount] = await Promise.all([
            tx.chargeCode.count({ where: { defaultTaxTypeId: id } }),
            tx.quotationLine.count({ where: { taxTypeId: id } }),
            tx.apBillLine.count({ where: { taxTypeId: id } }),
            tx.journalEntryLine.count({ where: { taxTypeId: id } }),
          ]);
          if (ccCount > 0 || qlCount > 0 || apCount > 0 || jelCount > 0) {
            throw new ConflictException(
              'Cannot change scope on a tax type that is already referenced',
            );
          }
        }

        const data: Prisma.TaxTypeUpdateInput = {};
        if (dto.name !== undefined) data.name = dto.name;
        if (nextPercentage !== undefined) data.percentage = nextPercentage;
        if (dto.scope !== undefined) data.scope = dto.scope;
        if (dto.ledgerAccountId !== undefined) {
          data.ledgerAccount =
            dto.ledgerAccountId === null
              ? { disconnect: true }
              : { connect: { id: dto.ledgerAccountId } };
        }

        const updated = await tx.taxType.update({
          where: { id },
          data,
          select: TAX_TYPE_SELECT,
        });

        await this.writeAuditLog(tx, actorId, 'TAX_TYPE_UPDATED', {
          entityType: 'TaxType',
          entityId: updated.id,
          before: {
            name: locked.name,
            percentage: new Prisma.Decimal(locked.percentage).toFixed(3),
            scope: locked.scope,
            ledgerAccountId: locked.ledger_account_id,
          },
          after: {
            name: updated.name,
            percentage: new Prisma.Decimal(updated.percentage).toFixed(3),
            scope: updated.scope,
            ledgerAccountId: updated.ledgerAccountId,
          },
        });

        return updated;
      });
    } catch (error) {
      this.rethrowDatabaseError(
        error,
        'Tax type update conflicts with existing data',
      );
    }
  }

  async deactivateTaxType(id: string, actorId: string) {
    return this.prisma.$transaction(async (tx) => {
      const lockedRows = await tx.$queryRaw<LockedTaxTypeRow[]>`
        SELECT id, code, name, percentage, scope, ledger_account_id, is_active
        FROM tax_types
        WHERE id = ${id}::uuid
        FOR UPDATE
      `;
      const locked = lockedRows[0];
      if (!locked) {
        throw new NotFoundException(`Tax type ${id} not found`);
      }
      if (!locked.is_active) {
        throw new ConflictException(`Tax type ${id} is already inactive`);
      }

      const [
        activeChargeCodes,
        openQuotationLines,
        inFlightApBillLines,
        inFlightJournalLines,
      ] = await Promise.all([
        tx.chargeCode.count({
          where: { defaultTaxTypeId: id, isActive: true },
        }),
        tx.quotationLine.count({
          where: {
            taxTypeId: id,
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
        tx.apBillLine.count({
          where: {
            taxTypeId: id,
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
            taxTypeId: id,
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
        activeChargeCodes > 0 ||
        openQuotationLines > 0 ||
        inFlightApBillLines > 0 ||
        inFlightJournalLines > 0
      ) {
        throw new ConflictException(
          'Cannot deactivate tax type with active charge codes or in-flight quotations, AP bills, or journal entries',
        );
      }

      const deactivated = await tx.taxType.update({
        where: { id },
        data: { isActive: false },
        select: TAX_TYPE_SELECT,
      });

      await this.writeAuditLog(tx, actorId, 'TAX_TYPE_DEACTIVATED', {
        entityType: 'TaxType',
        entityId: deactivated.id,
        before: { isActive: true },
        after: { isActive: false },
      });

      return deactivated;
    });
  }

  private parseAndValidatePercentage(raw: string): Prisma.Decimal {
    let dec: Prisma.Decimal;
    try {
      dec = new Prisma.Decimal(raw);
    } catch {
      throw new UnprocessableEntityException('percentage must be a valid decimal');
    }
    if (!dec.isFinite() || dec.lt(0) || dec.gt(100)) {
      throw new UnprocessableEntityException(
        'percentage must be between 0 and 100',
      );
    }
    if (dec.decimalPlaces() > 3) {
      throw new UnprocessableEntityException(
        'percentage cannot have more than 3 decimal places',
      );
    }
    return dec;
  }

  private async lockAndValidateLedgerAccount(
    tx: Prisma.TransactionClient,
    accountId: string,
  ): Promise<void> {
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
    if (
      account.account_type !== AccountType.ASSET &&
      account.account_type !== AccountType.LIABILITY &&
      account.account_type !== AccountType.EXPENSE
    ) {
      throw new UnprocessableEntityException(
        `Ledger account ${accountId} must have account type ASSET, LIABILITY, or EXPENSE`,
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
        throw new UnprocessableEntityException('Invalid ledgerAccountId reference');
      }
    }
    if (
      error instanceof Prisma.PrismaClientUnknownRequestError &&
      error.message.includes('23514')
    ) {
      throw new UnprocessableEntityException(
        'Tax type rejected by database check constraint',
      );
    }
    throw error;
  }
}
