import {
  BadRequestException,
  ConflictException,
  Injectable,
  NotFoundException,
} from '@nestjs/common';
import { AccountType, type Prisma } from '@prisma/client';
import { PrismaService } from '../database/prisma.service.js';
import type { CreateAccountingConfigDto } from './dto/create-accounting-config.dto.js';
import type { UpdateAccountingConfigDto } from './dto/update-accounting-config.dto.js';

interface LockedAccountingConfigRow {
  id: string;
  base_currency_id: string;
  fiscal_year_start_month: number | null;
  ar_control_account_id: string | null;
  ap_control_account_id: string | null;
  fx_gain_loss_account_id: string | null;
  retained_earnings_account_id: string | null;
}

interface LockedAccountRow {
  id: string;
  account_code: string;
  name: string;
  account_type: AccountType;
  is_posting: boolean;
  is_active: boolean;
}

interface LockedCurrencyRow {
  id: string;
  code: string;
  is_active: boolean;
  is_base: boolean;
}

const ACCOUNT_SUMMARY_SELECT = {
  id: true,
  accountCode: true,
  name: true,
  accountType: true,
  isPosting: true,
  isActive: true,
} as const;

const CONFIG_SELECT = {
  id: true,
  baseCurrencyId: true,
  fiscalYearStartMonth: true,
  arControlAccountId: true,
  apControlAccountId: true,
  fxGainLossAccountId: true,
  retainedEarningsAccountId: true,
  isActive: true,
  effectiveFrom: true,
  effectiveTo: true,
  updatedById: true,
  createdAt: true,
  updatedAt: true,
  baseCurrency: {
    select: {
      id: true,
      code: true,
      name: true,
      symbol: true,
      decimalPlaces: true,
      isBase: true,
      isActive: true,
    },
  },
  arControlAccount: { select: ACCOUNT_SUMMARY_SELECT },
  apControlAccount: { select: ACCOUNT_SUMMARY_SELECT },
  fxGainLossAccount: { select: ACCOUNT_SUMMARY_SELECT },
  retainedEarningsAccount: { select: ACCOUNT_SUMMARY_SELECT },
  updatedBy: {
    select: {
      id: true,
      name: true,
    },
  },
} as const;

export type AccountingConfigView = Prisma.AccountingConfigGetPayload<{
  select: typeof CONFIG_SELECT;
}>;

@Injectable()
export class AccountingConfigService {
  constructor(private readonly prisma: PrismaService) {}

  async getActiveConfig(): Promise<AccountingConfigView> {
    const config = await this.prisma.accountingConfig.findFirst({
      where: { isActive: true },
      select: CONFIG_SELECT,
    });

    if (!config) {
      throw new NotFoundException('Active accounting configuration not found');
    }

    return config;
  }

  async createConfig(
    dto: CreateAccountingConfigDto,
    actorId: string,
  ): Promise<AccountingConfigView> {
    try {
      return await this.prisma.$transaction(async (tx) => {
        await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtext('accounting_configs:singleton'))`;

        const existingActive = await tx.$queryRaw<Array<{ id: string }>>`
          SELECT id
          FROM accounting_configs
          WHERE is_active = true
          ORDER BY id ASC
          FOR SHARE
        `;
        if (existingActive.length > 0) {
          throw new ConflictException('An active accounting configuration already exists');
        }

        // Canonical lock order: accounting_configs -> chart_of_accounts -> currencies
        await this.validateControlAccounts(tx, {
          arControlAccountId: dto.arControlAccountId,
          apControlAccountId: dto.apControlAccountId,
          fxGainLossAccountId: dto.fxGainLossAccountId,
          retainedEarningsAccountId: dto.retainedEarningsAccountId,
        });
        await this.validateBaseCurrency(tx, dto.baseCurrencyId);

        const created = await tx.accountingConfig.create({
          data: {
            baseCurrencyId: dto.baseCurrencyId,
            fiscalYearStartMonth: dto.fiscalYearStartMonth ?? null,
            arControlAccountId: dto.arControlAccountId,
            apControlAccountId: dto.apControlAccountId,
            fxGainLossAccountId: dto.fxGainLossAccountId,
            retainedEarningsAccountId: dto.retainedEarningsAccountId,
            isActive: true,
            updatedById: actorId,
          },
          select: CONFIG_SELECT,
        });

        await tx.auditLog.create({
          data: {
            userId: actorId,
            module: 'ACCOUNTING_CONFIG',
            action: 'ACCOUNTING_CONFIG_CREATED',
            description: JSON.stringify({
              configId: created.id,
              after: {
                baseCurrencyId: created.baseCurrencyId,
                fiscalYearStartMonth: created.fiscalYearStartMonth,
                arControlAccountId: created.arControlAccountId,
                apControlAccountId: created.apControlAccountId,
                fxGainLossAccountId: created.fxGainLossAccountId,
                retainedEarningsAccountId: created.retainedEarningsAccountId,
              },
            }),
          },
        });

        return created;
      });
    } catch (error) {
      if (this.isPrismaUniqueError(error)) {
        throw new ConflictException('An active accounting configuration already exists');
      }
      throw error;
    }
  }

  async updateConfig(
    dto: UpdateAccountingConfigDto,
    actorId: string,
  ): Promise<AccountingConfigView> {
    return this.prisma.$transaction(async (tx) => {
      // Canonical lock order: accounting_configs (FOR UPDATE) -> chart_of_accounts (FOR SHARE) -> currencies (FOR SHARE)
      const lockedConfigs = await tx.$queryRaw<LockedAccountingConfigRow[]>`
        SELECT
          id,
          base_currency_id,
          fiscal_year_start_month,
          ar_control_account_id,
          ap_control_account_id,
          fx_gain_loss_account_id,
          retained_earnings_account_id
        FROM accounting_configs
        WHERE is_active = true
        ORDER BY id ASC
        FOR UPDATE
      `;

      const current = lockedConfigs[0];
      if (!current) {
        throw new NotFoundException('Active accounting configuration not found');
      }

      const nextBaseCurrencyId = dto.baseCurrencyId ?? current.base_currency_id;
      const nextFiscalYearStartMonth =
        dto.fiscalYearStartMonth !== undefined
          ? dto.fiscalYearStartMonth
          : current.fiscal_year_start_month;
      const nextArControlAccountId = dto.arControlAccountId ?? current.ar_control_account_id;
      const nextApControlAccountId = dto.apControlAccountId ?? current.ap_control_account_id;
      const nextFxGainLossAccountId =
        dto.fxGainLossAccountId ?? current.fx_gain_loss_account_id;
      const nextRetainedEarningsAccountId =
        dto.retainedEarningsAccountId ?? current.retained_earnings_account_id;

      if (
        !nextArControlAccountId ||
        !nextApControlAccountId ||
        !nextFxGainLossAccountId ||
        !nextRetainedEarningsAccountId
      ) {
        throw new BadRequestException('All accounting control accounts must be configured');
      }

      const changedProtectedFields: string[] = [];
      if (nextBaseCurrencyId !== current.base_currency_id) {
        changedProtectedFields.push('baseCurrencyId');
      }
      if (nextArControlAccountId !== current.ar_control_account_id) {
        changedProtectedFields.push('arControlAccountId');
      }
      if (nextApControlAccountId !== current.ap_control_account_id) {
        changedProtectedFields.push('apControlAccountId');
      }
      if (nextFxGainLossAccountId !== current.fx_gain_loss_account_id) {
        changedProtectedFields.push('fxGainLossAccountId');
      }
      if (nextRetainedEarningsAccountId !== current.retained_earnings_account_id) {
        changedProtectedFields.push('retainedEarningsAccountId');
      }

      if (changedProtectedFields.length > 0) {
        const postedJournals = await tx.$queryRaw<Array<{ id: string }>>`
          SELECT id
          FROM journal_entries
          WHERE status IN ('POSTED'::"JournalEntryStatus", 'REVERSED'::"JournalEntryStatus")
          LIMIT 1
        `;
        if (postedJournals.length > 0) {
          throw new ConflictException(
            `Cannot modify critical accounting configuration (${changedProtectedFields.join(', ')}) after accounting transactions have been posted`,
          );
        }
      }

      await this.validateControlAccounts(tx, {
        arControlAccountId: nextArControlAccountId,
        apControlAccountId: nextApControlAccountId,
        fxGainLossAccountId: nextFxGainLossAccountId,
        retainedEarningsAccountId: nextRetainedEarningsAccountId,
      });
      await this.validateBaseCurrency(tx, nextBaseCurrencyId);

      const updated = await tx.accountingConfig.update({
        where: { id: current.id },
        data: {
          baseCurrencyId: nextBaseCurrencyId,
          fiscalYearStartMonth: nextFiscalYearStartMonth,
          arControlAccountId: nextArControlAccountId,
          apControlAccountId: nextApControlAccountId,
          fxGainLossAccountId: nextFxGainLossAccountId,
          retainedEarningsAccountId: nextRetainedEarningsAccountId,
          updatedById: actorId,
        },
        select: CONFIG_SELECT,
      });

      await tx.auditLog.create({
        data: {
          userId: actorId,
          module: 'ACCOUNTING_CONFIG',
          action: 'ACCOUNTING_CONFIG_UPDATED',
          description: JSON.stringify({
            configId: updated.id,
            before: {
              baseCurrencyId: current.base_currency_id,
              fiscalYearStartMonth: current.fiscal_year_start_month,
              arControlAccountId: current.ar_control_account_id,
              apControlAccountId: current.ap_control_account_id,
              fxGainLossAccountId: current.fx_gain_loss_account_id,
              retainedEarningsAccountId: current.retained_earnings_account_id,
            },
            after: {
              baseCurrencyId: updated.baseCurrencyId,
              fiscalYearStartMonth: updated.fiscalYearStartMonth,
              arControlAccountId: updated.arControlAccountId,
              apControlAccountId: updated.apControlAccountId,
              fxGainLossAccountId: updated.fxGainLossAccountId,
              retainedEarningsAccountId: updated.retainedEarningsAccountId,
            },
          }),
        },
      });

      return updated;
    });
  }

  private async validateBaseCurrency(
    tx: Prisma.TransactionClient,
    baseCurrencyId: string,
  ): Promise<void> {
    const rows = await tx.$queryRaw<LockedCurrencyRow[]>`
      SELECT id, code, is_active, is_base
      FROM currencies
      WHERE id = ${baseCurrencyId}::uuid
      FOR SHARE
    `;
    const currency = rows[0];

    if (!currency) {
      throw new BadRequestException('Referenced base currency does not exist');
    }
    if (!currency.is_active) {
      throw new BadRequestException(`Currency "${currency.code}" is inactive`);
    }
    if (!currency.is_base) {
      throw new BadRequestException(
        `Currency "${currency.code}" is not designated as the base currency`,
      );
    }
  }

  private async validateControlAccounts(
    tx: Prisma.TransactionClient,
    accounts: {
      arControlAccountId: string;
      apControlAccountId: string;
      fxGainLossAccountId: string;
      retainedEarningsAccountId: string;
    },
  ): Promise<void> {
    const uniqueIds = Array.from(
      new Set([
        accounts.arControlAccountId,
        accounts.apControlAccountId,
        accounts.fxGainLossAccountId,
        accounts.retainedEarningsAccountId,
      ]),
    ).sort();

    if (uniqueIds.length < 4) {
      throw new BadRequestException(
        'Control account purposes must reference distinct ledger accounts',
      );
    }

    const lockedAccounts = await tx.$queryRaw<LockedAccountRow[]>`
      SELECT id, account_code, name, account_type, is_posting, is_active
      FROM chart_of_accounts
      WHERE id = ANY(${uniqueIds}::uuid[])
      ORDER BY id ASC
      FOR SHARE
    `;

    const byId = new Map(lockedAccounts.map((acc) => [acc.id, acc]));

    this.assertAccountValid(
      byId.get(accounts.arControlAccountId),
      'AR control account',
      [AccountType.ASSET],
    );
    this.assertAccountValid(
      byId.get(accounts.apControlAccountId),
      'AP control account',
      [AccountType.LIABILITY],
    );
    this.assertAccountValid(
      byId.get(accounts.fxGainLossAccountId),
      'FX gain/loss account',
      [AccountType.REVENUE, AccountType.EXPENSE],
    );
    this.assertAccountValid(
      byId.get(accounts.retainedEarningsAccountId),
      'Retained earnings account',
      [AccountType.EQUITY],
    );
  }

  private assertAccountValid(
    account: LockedAccountRow | undefined,
    label: string,
    allowedTypes: AccountType[],
  ): void {
    if (!account) {
      throw new BadRequestException(`${label} does not exist`);
    }
    if (!account.is_active) {
      throw new BadRequestException(`${label} (${account.account_code}) is inactive`);
    }
    if (!account.is_posting) {
      throw new BadRequestException(
        `${label} (${account.account_code}) must be a posting account`,
      );
    }
    if (!allowedTypes.includes(account.account_type)) {
      throw new BadRequestException(
        `${label} (${account.account_code}) must have account type ${allowedTypes.join(' or ')}`,
      );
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
