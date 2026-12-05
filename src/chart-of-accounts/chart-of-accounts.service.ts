import {
  BadRequestException,
  ConflictException,
  Injectable,
  NotFoundException,
} from '@nestjs/common';
import type { ChartOfAccount, Prisma } from '@prisma/client';
import { PrismaService } from '../database/prisma.service.js';
import type { CreateChartOfAccountDto } from './dto/create-chart-of-account.dto.js';
import type { ListChartOfAccountsQueryDto } from './dto/list-chart-of-accounts-query.dto.js';
import type { UpdateChartOfAccountDto } from './dto/update-chart-of-account.dto.js';

interface LockedAccountingConfigRow {
  id: string;
  ar_control_account_id: string;
  ap_control_account_id: string;
  fx_gain_loss_account_id: string;
  retained_earnings_account_id: string;
}

interface LockedAccountRow {
  id: string;
  account_code: string;
  name: string;
  is_active: boolean;
}

const ACCOUNT_SELECT = {
  id: true,
  accountCode: true,
  name: true,
  accountType: true,
  parentId: true,
  isPosting: true,
  isActive: true,
  createdAt: true,
  updatedAt: true,
  parent: {
    select: {
      id: true,
      accountCode: true,
      name: true,
      accountType: true,
      isActive: true,
    },
  },
  _count: {
    select: {
      children: true,
    },
  },
} as const;

export type ChartOfAccountView = Prisma.ChartOfAccountGetPayload<{
  select: typeof ACCOUNT_SELECT;
}>;

export interface PaginatedChartOfAccounts {
  data: ChartOfAccountView[];
  meta: {
    page: number;
    limit: number;
    total: number;
    totalPages: number;
  };
}

@Injectable()
export class ChartOfAccountsService {
  constructor(private readonly prisma: PrismaService) {}

  async createAccount(
    dto: CreateChartOfAccountDto,
    actorId: string,
  ): Promise<ChartOfAccountView> {
    try {
      return await this.prisma.$transaction(async (tx) => {
        if (dto.parentId) {
          await this.acquireHierarchyAdvisoryLock(tx);
          await this.assertValidActiveParent(tx, dto.parentId);
        }

        const created = await tx.chartOfAccount.create({
          data: {
            accountCode: dto.accountCode,
            name: dto.name,
            accountType: dto.accountType,
            parentId: dto.parentId ?? null,
            isPosting: dto.isPosting ?? true,
            isActive: dto.isActive ?? true,
          },
          select: ACCOUNT_SELECT,
        });

        await tx.auditLog.create({
          data: {
            userId: actorId,
            module: 'CHART_OF_ACCOUNTS',
            action: 'CHART_OF_ACCOUNT_CREATED',
            description: `Created chart of account ${created.accountCode} (${created.name})`,
          },
        });

        return created;
      });
    } catch (error) {
      if (this.isPrismaUniqueError(error)) {
        throw new ConflictException(`Account code "${dto.accountCode}" already exists`);
      }
      throw error;
    }
  }

  async getAccountById(id: string): Promise<ChartOfAccountView> {
    const account = await this.prisma.chartOfAccount.findUnique({
      where: { id },
      select: ACCOUNT_SELECT,
    });

    if (!account) {
      throw new NotFoundException('Chart of account not found');
    }

    return account;
  }

  async listAccounts(query: ListChartOfAccountsQueryDto): Promise<PaginatedChartOfAccounts> {
    const page = query.page ?? 1;
    const limit = query.limit ?? 50;
    const skip = (page - 1) * limit;

    if (query.parentId && query.rootOnly) {
      throw new BadRequestException('Cannot combine parentId and rootOnly filters');
    }

    const where: Prisma.ChartOfAccountWhereInput = {};
    if (query.accountType !== undefined) {
      where.accountType = query.accountType;
    }
    if (query.isActive !== undefined) {
      where.isActive = query.isActive;
    }
    if (query.parentId !== undefined) {
      where.parentId = query.parentId;
    } else if (query.rootOnly === true) {
      where.parentId = null;
    }
    if (query.search) {
      where.OR = [
        { accountCode: { contains: query.search, mode: 'insensitive' } },
        { name: { contains: query.search, mode: 'insensitive' } },
      ];
    }

    const [data, total] = await Promise.all([
      this.prisma.chartOfAccount.findMany({
        where,
        select: ACCOUNT_SELECT,
        orderBy: [{ accountCode: 'asc' }],
        skip,
        take: limit,
      }),
      this.prisma.chartOfAccount.count({ where }),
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

  async updateAccount(
    id: string,
    dto: UpdateChartOfAccountDto,
    actorId: string,
  ): Promise<ChartOfAccountView> {
    const hasHierarchyChange = dto.parentId !== undefined;

    try {
      return await this.prisma.$transaction(async (tx) => {
        if (hasHierarchyChange) {
          await this.acquireHierarchyAdvisoryLock(tx);
        }

        const lockedRows = await tx.$queryRaw<LockedAccountRow[]>`
          SELECT id, account_code, name, is_active
          FROM chart_of_accounts
          WHERE id = ${id}::uuid
          FOR UPDATE
        `;
        if (lockedRows.length === 0) {
          throw new NotFoundException('Chart of account not found');
        }

        if (dto.parentId !== undefined && dto.parentId !== null) {
          if (dto.parentId === id) {
            throw new BadRequestException('An account cannot be its own parent');
          }
          await this.assertValidActiveParent(tx, dto.parentId);
          await this.assertNoHierarchyCycle(tx, id, dto.parentId);
        }

        if (dto.isPosting === false) {
          const [activeTaxTypes, activeChargeCodes] = await Promise.all([
            tx.taxType.count({
              where: { ledgerAccountId: id, isActive: true },
            }),
            tx.chargeCode.count({
              where: {
                isActive: true,
                OR: [{ revenueAccountId: id }, { costAccountId: id }],
              },
            }),
          ]);
          if (activeTaxTypes > 0) {
            throw new ConflictException(
              'Cannot mark an account non-posting while referenced by an active tax type',
            );
          }
          if (activeChargeCodes > 0) {
            throw new ConflictException(
              'Cannot mark an account non-posting while referenced by an active charge code',
            );
          }
        }

        const updateData: Prisma.ChartOfAccountUncheckedUpdateInput = {};
        if (dto.accountCode !== undefined) updateData.accountCode = dto.accountCode;
        if (dto.name !== undefined) updateData.name = dto.name;
        if (dto.accountType !== undefined) updateData.accountType = dto.accountType;
        if (dto.parentId !== undefined) updateData.parentId = dto.parentId;
        if (dto.isPosting !== undefined) updateData.isPosting = dto.isPosting;

        const updated = await tx.chartOfAccount.update({
          where: { id },
          data: updateData,
          select: ACCOUNT_SELECT,
        });

        await tx.auditLog.create({
          data: {
            userId: actorId,
            module: 'CHART_OF_ACCOUNTS',
            action: 'CHART_OF_ACCOUNT_UPDATED',
            description: `Updated chart of account ${updated.accountCode} (${updated.name})`,
          },
        });

        return updated;
      });
    } catch (error) {
      if (this.isPrismaUniqueError(error)) {
        throw new ConflictException(`Account code "${dto.accountCode}" already exists`);
      }
      throw error;
    }
  }

  async deactivateAccount(id: string, actorId: string): Promise<ChartOfAccountView> {
    return this.prisma.$transaction(async (tx) => {
      await this.acquireHierarchyAdvisoryLock(tx);

      // Canonical lock order: accounting_configs BEFORE chart_of_accounts
      const activeConfigs = await tx.$queryRaw<LockedAccountingConfigRow[]>`
        SELECT
          id,
          ar_control_account_id,
          ap_control_account_id,
          fx_gain_loss_account_id,
          retained_earnings_account_id
        FROM accounting_configs
        WHERE is_active = true
        ORDER BY id ASC
        FOR SHARE
      `;

      const lockedRows = await tx.$queryRaw<LockedAccountRow[]>`
        SELECT id, account_code, name, is_active
        FROM chart_of_accounts
        WHERE id = ${id}::uuid
        FOR UPDATE
      `;

      const target = lockedRows[0];
      if (!target) {
        throw new NotFoundException('Chart of account not found');
      }

      const isReferencedControlAccount = activeConfigs.some(
        (cfg) =>
          cfg.ar_control_account_id === id ||
          cfg.ap_control_account_id === id ||
          cfg.fx_gain_loss_account_id === id ||
          cfg.retained_earnings_account_id === id,
      );
      if (isReferencedControlAccount) {
        throw new ConflictException(
          'Cannot deactivate an account referenced by the active accounting configuration',
        );
      }

      if (!target.is_active) {
        throw new ConflictException('Chart of account is already inactive');
      }

      const activeChildCount = await tx.chartOfAccount.count({
        where: {
          parentId: id,
          isActive: true,
        },
      });
      if (activeChildCount > 0) {
        throw new ConflictException(
          'Cannot deactivate an account that has active child accounts. Reassign or deactivate active children first.',
        );
      }

      const activeTaxTypeCount = await tx.taxType.count({
        where: {
          ledgerAccountId: id,
          isActive: true,
        },
      });
      if (activeTaxTypeCount > 0) {
        throw new ConflictException(
          'Cannot deactivate an account referenced by an active tax type',
        );
      }

      const activeChargeCodeCount = await tx.chargeCode.count({
        where: {
          isActive: true,
          OR: [{ revenueAccountId: id }, { costAccountId: id }],
        },
      });
      if (activeChargeCodeCount > 0) {
        throw new ConflictException(
          'Cannot deactivate an account referenced by an active charge code',
        );
      }

      const deactivated = await tx.chartOfAccount.update({
        where: { id },
        data: { isActive: false },
        select: ACCOUNT_SELECT,
      });

      await tx.auditLog.create({
        data: {
          userId: actorId,
          module: 'CHART_OF_ACCOUNTS',
          action: 'CHART_OF_ACCOUNT_DEACTIVATED',
          description: `Deactivated chart of account ${deactivated.accountCode} (${deactivated.name})`,
        },
      });

      return deactivated;
    });
  }

  private async acquireHierarchyAdvisoryLock(tx: Prisma.TransactionClient): Promise<void> {
    await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtext('chart_of_accounts:hierarchy'))`;
  }

  private async assertValidActiveParent(
    tx: Prisma.TransactionClient,
    parentId: string,
  ): Promise<Pick<ChartOfAccount, 'id' | 'isActive'>> {
    const parent = await tx.chartOfAccount.findUnique({
      where: { id: parentId },
      select: { id: true, isActive: true },
    });

    if (!parent) {
      throw new BadRequestException('Referenced parent account does not exist');
    }
    if (!parent.isActive) {
      throw new BadRequestException('Referenced parent account is inactive');
    }

    return parent;
  }

  private async assertNoHierarchyCycle(
    tx: Prisma.TransactionClient,
    accountId: string,
    proposedParentId: string,
  ): Promise<void> {
    const visited = new Set<string>([accountId]);
    let cursorId: string | null = proposedParentId;

    while (cursorId) {
      if (visited.has(cursorId)) {
        throw new BadRequestException('Circular account hierarchy is not allowed');
      }
      visited.add(cursorId);

      const ancestor: { parentId: string | null } | null =
        await tx.chartOfAccount.findUnique({
          where: { id: cursorId },
          select: { parentId: true },
        });
      cursorId = ancestor?.parentId ?? null;
    }
  }

  private isPrismaUniqueError(error: unknown): boolean {
    return (
      typeof error === 'object' &&
      error !== null &&
      'code' in error &&
      (error as { code?: unknown }).code === 'P2002'
    );
  }
}
