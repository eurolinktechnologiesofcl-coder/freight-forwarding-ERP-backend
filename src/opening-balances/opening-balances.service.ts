import {
  BadRequestException,
  ConflictException,
  Injectable,
  NotFoundException,
  UnprocessableEntityException,
} from '@nestjs/common';
import {
  JournalEntryStatus,
  JournalSourceType,
  OpeningBalanceDirection,
  OpeningBalanceStatus,
  OpeningBalanceType,
  Prisma,
} from '@prisma/client';
import { lockAndValidateOpenPeriodByDate } from '../accounting-periods/period-lock.util.js';
import { PrismaService } from '../database/prisma.service.js';
import type {
  CreateOpeningBalanceDto,
  ListOpeningBalancesQueryDto,
  UpdateOpeningBalanceDto,
} from './dto/opening-balances.dto.js';

const OB_INCLUDE = {
  glAccount: {
    select: { id: true, accountCode: true, name: true, accountType: true },
  },
  offsetAccount: {
    select: { id: true, accountCode: true, name: true, accountType: true },
  },
} as const;

@Injectable()
export class OpeningBalancesService {
  constructor(private readonly prisma: PrismaService) {}

  async listOpeningBalances(query: ListOpeningBalancesQueryDto) {
    const where: Prisma.OpeningBalanceWhereInput = {};
    if (query.balanceType) where.balanceType = query.balanceType;
    if (query.status) where.status = query.status;
    if (query.search?.trim()) {
      const s = query.search.trim();
      where.OR = [
        { entryNumber: { contains: s, mode: 'insensitive' } },
        { referenceNo: { contains: s, mode: 'insensitive' } },
        { notes: { contains: s, mode: 'insensitive' } },
      ];
    }

    const rows = await this.prisma.openingBalance.findMany({
      where,
      include: OB_INCLUDE,
      orderBy: [{ asOfDate: 'desc' }, { createdAt: 'desc' }],
    });

    const currencyIds = Array.from(new Set(rows.map((r) => r.currencyId)));
    const customerIds = Array.from(
      new Set(rows.map((r) => r.customerId).filter((x): x is string => Boolean(x))),
    );
    const vendorIds = Array.from(
      new Set(rows.map((r) => r.vendorId).filter((x): x is string => Boolean(x))),
    );

    const [currencies, customers, vendors] = await Promise.all([
      currencyIds.length > 0
        ? this.prisma.currency.findMany({
            where: { id: { in: currencyIds } },
            select: { id: true, code: true, symbol: true },
          })
        : [],
      customerIds.length > 0
        ? this.prisma.customer.findMany({
            where: { id: { in: customerIds } },
            select: { id: true, code: true, name: true },
          })
        : [],
      vendorIds.length > 0
        ? this.prisma.vendor.findMany({
            where: { id: { in: vendorIds } },
            select: { id: true, code: true, name: true },
          })
        : [],
    ]);

    const currMap = new Map(currencies.map((c) => [c.id, c]));
    const custMap = new Map(customers.map((c) => [c.id, c]));
    const vendMap = new Map(vendors.map((v) => [v.id, v]));

    return rows.map((r) => ({
      ...r,
      currency: currMap.get(r.currencyId) ?? null,
      customer: r.customerId ? (custMap.get(r.customerId) ?? null) : null,
      vendor: r.vendorId ? (vendMap.get(r.vendorId) ?? null) : null,
    }));
  }

  async createOpeningBalance(dto: CreateOpeningBalanceDto, actorId: string) {
    if (dto.glAccountId === dto.offsetAccountId) {
      throw new BadRequestException(
        'GL Account and Offset Account must be different',
      );
    }
    if (dto.balanceType === OpeningBalanceType.AR && !dto.customerId) {
      throw new BadRequestException(
        'Customer is required for A/R Opening Balance',
      );
    }
    if (dto.balanceType === OpeningBalanceType.AP && !dto.vendorId) {
      throw new BadRequestException(
        'Vendor is required for A/P Opening Balance',
      );
    }

    return this.prisma.$transaction(async (tx) => {
      const [glAcc, offsetAcc, config, currency] = await Promise.all([
        tx.chartOfAccount.findUnique({
          where: { id: dto.glAccountId },
          select: { id: true, isActive: true, isPosting: true },
        }),
        tx.chartOfAccount.findUnique({
          where: { id: dto.offsetAccountId },
          select: { id: true, isActive: true, isPosting: true },
        }),
        tx.accountingConfig.findFirst({
          where: { isActive: true },
          orderBy: { createdAt: 'asc' },
          select: { baseCurrencyId: true },
        }),
        tx.currency.findUnique({
          where: { id: dto.currencyId },
          select: { id: true, isActive: true },
        }),
      ]);

      if (!glAcc?.isActive || !glAcc.isPosting) {
        throw new UnprocessableEntityException(
          'GL account must be active and posting',
        );
      }
      if (!offsetAcc?.isActive || !offsetAcc.isPosting) {
        throw new UnprocessableEntityException(
          'Offset GL account must be active and posting',
        );
      }
      if (!currency?.isActive) {
        throw new UnprocessableEntityException('Active currency not found');
      }

      const baseCurrencyId = config?.baseCurrencyId ?? dto.currencyId;
      const exchangeRate = dto.exchangeRate ?? 1;
      const amountBase = Number((dto.amount * exchangeRate).toFixed(4));
      const defaultDirection =
        dto.balanceType === OpeningBalanceType.AP
          ? OpeningBalanceDirection.CREDIT
          : OpeningBalanceDirection.DEBIT;
      const entryNumber = await this.generateSequenceNumber(
        tx,
        'OB',
        'opening_balances',
        'entry_number',
      );

      return tx.openingBalance.create({
        data: {
          entryNumber,
          balanceType: dto.balanceType,
          status: OpeningBalanceStatus.DRAFT,
          asOfDate: new Date(dto.asOfDate),
          dueDate: dto.dueDate ? new Date(dto.dueDate) : null,
          glAccountId: dto.glAccountId,
          offsetAccountId: dto.offsetAccountId,
          customerId: dto.customerId ?? null,
          vendorId: dto.vendorId ?? null,
          referenceNo: dto.referenceNo ?? null,
          direction: dto.direction ?? defaultDirection,
          currencyId: dto.currencyId,
          baseCurrencyId,
          exchangeRate: new Prisma.Decimal(exchangeRate),
          amount: new Prisma.Decimal(dto.amount),
          amountBase: new Prisma.Decimal(amountBase),
          notes: dto.notes ?? null,
          createdById: actorId,
        },
        include: OB_INCLUDE,
      });
    });
  }

  async updateOpeningBalance(id: string, dto: UpdateOpeningBalanceDto) {
    const existing = await this.prisma.openingBalance.findUnique({
      where: { id },
    });
    if (!existing) {
      throw new NotFoundException(`OpeningBalance ${id} not found`);
    }
    if (existing.status !== OpeningBalanceStatus.DRAFT) {
      throw new ConflictException(
        'Only DRAFT opening balances can be updated',
      );
    }

    const nextAmount =
      dto.amount !== undefined ? dto.amount : Number(existing.amount);
    const nextRate =
      dto.exchangeRate !== undefined
        ? dto.exchangeRate
        : Number(existing.exchangeRate);
    const nextAmountBase = Number((nextAmount * nextRate).toFixed(4));

    return this.prisma.openingBalance.update({
      where: { id },
      data: {
        ...(dto.asOfDate !== undefined
          ? { asOfDate: new Date(dto.asOfDate) }
          : {}),
        ...(dto.dueDate !== undefined
          ? { dueDate: dto.dueDate ? new Date(dto.dueDate) : null }
          : {}),
        ...(dto.glAccountId !== undefined ? { glAccountId: dto.glAccountId } : {}),
        ...(dto.offsetAccountId !== undefined
          ? { offsetAccountId: dto.offsetAccountId }
          : {}),
        ...(dto.customerId !== undefined ? { customerId: dto.customerId } : {}),
        ...(dto.vendorId !== undefined ? { vendorId: dto.vendorId } : {}),
        ...(dto.referenceNo !== undefined
          ? { referenceNo: dto.referenceNo }
          : {}),
        ...(dto.direction !== undefined ? { direction: dto.direction } : {}),
        ...(dto.currencyId !== undefined ? { currencyId: dto.currencyId } : {}),
        ...(dto.exchangeRate !== undefined
          ? { exchangeRate: new Prisma.Decimal(nextRate) }
          : {}),
        ...(dto.amount !== undefined
          ? { amount: new Prisma.Decimal(nextAmount) }
          : {}),
        amountBase: new Prisma.Decimal(nextAmountBase),
        ...(dto.notes !== undefined ? { notes: dto.notes } : {}),
      },
      include: OB_INCLUDE,
    });
  }

  async postOpeningBalance(id: string, actorId: string) {
    return this.prisma.$transaction(async (tx) => {
      const ob = await tx.openingBalance.findUnique({
        where: { id },
        include: OB_INCLUDE,
      });
      if (!ob) {
        throw new NotFoundException(`OpeningBalance ${id} not found`);
      }
      if (ob.status !== OpeningBalanceStatus.DRAFT) {
        throw new ConflictException(
          `Only DRAFT opening balances can be posted (current: ${ob.status})`,
        );
      }

      const period = await lockAndValidateOpenPeriodByDate(
        tx,
        ob.asOfDate,
        'No open accounting period found for opening balance date',
      );
      const journalNumber = await this.generateSequenceNumber(
        tx,
        'JE',
        'journal_entries',
        'entry_number',
      );
      const now = new Date();
      const isDebit = ob.direction === OpeningBalanceDirection.DEBIT;
      const debitAccountId = isDebit ? ob.glAccountId : ob.offsetAccountId;
      const creditAccountId = isDebit ? ob.offsetAccountId : ob.glAccountId;

      const journal = await this.createAndPostJournal(
        tx,
        {
          entryNumber: journalNumber,
          entryDate: ob.asOfDate,
          postingDate: now,
          fiscalYearId: period.fiscalYearId,
          accountingPeriodId: period.id,
          sourceType: JournalSourceType.MANUAL,
          sourceEntityId: ob.id,
          sourceReference: ob.entryNumber,
          currencyId: ob.currencyId,
          baseCurrencyId: ob.baseCurrencyId,
          exchangeRate: ob.exchangeRate,
          description: `${ob.balanceType} Opening Balance ${ob.entryNumber}${ob.referenceNo ? ` (${ob.referenceNo})` : ''}`,
          totalDebitBase: ob.amountBase,
          totalCreditBase: ob.amountBase,
          createdById: actorId,
          lines: {
            create: [
              {
                lineNumber: 1,
                accountId: debitAccountId,
                customerId: ob.customerId,
                vendorId: ob.vendorId,
                description: `Opening Balance ${ob.entryNumber}`,
                debitAmount: ob.amount,
                creditAmount: new Prisma.Decimal(0),
                debitBase: ob.amountBase,
                creditBase: new Prisma.Decimal(0),
              },
              {
                lineNumber: 2,
                accountId: creditAccountId,
                customerId: ob.customerId,
                vendorId: ob.vendorId,
                description: `Opening Balance ${ob.entryNumber}`,
                debitAmount: new Prisma.Decimal(0),
                creditAmount: ob.amount,
                debitBase: new Prisma.Decimal(0),
                creditBase: ob.amountBase,
              },
            ],
          },
        },
        actorId,
        now,
      );

      return tx.openingBalance.update({
        where: { id: ob.id },
        data: {
          status: OpeningBalanceStatus.POSTED,
          journalEntryId: journal.id,
          postedById: actorId,
          postedAt: now,
        },
        include: OB_INCLUDE,
      });
    });
  }

  async reverseOpeningBalance(id: string, actorId: string) {
    return this.prisma.$transaction(async (tx) => {
      const ob = await tx.openingBalance.findUnique({ where: { id } });
      if (!ob) {
        throw new NotFoundException(`OpeningBalance ${id} not found`);
      }
      if (ob.status !== OpeningBalanceStatus.POSTED) {
        throw new ConflictException(
          'Only POSTED opening balances can be reversed',
        );
      }

      const now = new Date();
      let reversalJournalId: string | null = null;
      if (ob.journalEntryId) {
        const period = await lockAndValidateOpenPeriodByDate(
          tx,
          now,
          'No open accounting period found for reversal',
        );
        const journalNumber = await this.generateSequenceNumber(
          tx,
          'JE',
          'journal_entries',
          'entry_number',
        );
        const originalLines = await tx.journalEntryLine.findMany({
          where: { journalEntryId: ob.journalEntryId },
          orderBy: { lineNumber: 'asc' },
        });
        const isDebit = ob.direction === OpeningBalanceDirection.DEBIT;
        const debitAccountId = isDebit ? ob.offsetAccountId : ob.glAccountId;
        const creditAccountId = isDebit ? ob.glAccountId : ob.offsetAccountId;
        const reversalLines =
          originalLines.length > 0
            ? originalLines.map((origLine, idx) => ({
                lineNumber: idx + 1,
                accountId: origLine.accountId,
                customerId: origLine.customerId,
                vendorId: origLine.vendorId,
                description: `Reversal ${ob.entryNumber}`,
                debitAmount: origLine.creditAmount,
                creditAmount: origLine.debitAmount,
                debitBase: origLine.creditBase,
                creditBase: origLine.debitBase,
                reversedLineId: origLine.id,
              }))
            : [
                {
                  lineNumber: 1,
                  accountId: debitAccountId,
                  customerId: ob.customerId,
                  vendorId: ob.vendorId,
                  description: `Reversal ${ob.entryNumber}`,
                  debitAmount: ob.amount,
                  creditAmount: new Prisma.Decimal(0),
                  debitBase: ob.amountBase,
                  creditBase: new Prisma.Decimal(0),
                },
                {
                  lineNumber: 2,
                  accountId: creditAccountId,
                  customerId: ob.customerId,
                  vendorId: ob.vendorId,
                  description: `Reversal ${ob.entryNumber}`,
                  debitAmount: new Prisma.Decimal(0),
                  creditAmount: ob.amount,
                  debitBase: new Prisma.Decimal(0),
                  creditBase: ob.amountBase,
                },
              ];

        const rev = await this.createAndPostJournal(
          tx,
          {
            entryNumber: journalNumber,
            entryDate: now,
            postingDate: now,
            fiscalYearId: period.fiscalYearId,
            accountingPeriodId: period.id,
            sourceType: JournalSourceType.REVERSAL,
            sourceEntityId: ob.id,
            sourceReference: ob.entryNumber,
            reversedEntryId: ob.journalEntryId,
            reversalReason: `Reversal of Opening Balance ${ob.entryNumber}`,
            currencyId: ob.currencyId,
            baseCurrencyId: ob.baseCurrencyId,
            exchangeRate: ob.exchangeRate,
            description: `Reversal of Opening Balance ${ob.entryNumber}`,
            totalDebitBase: ob.amountBase,
            totalCreditBase: ob.amountBase,
            createdById: actorId,
            lines: {
              create: reversalLines,
            },
          },
          actorId,
          now,
        );
        reversalJournalId = rev.id;
      }

      return tx.openingBalance.update({
        where: { id: ob.id },
        data: {
          status: OpeningBalanceStatus.REVERSED,
          reversalJournalEntryId: reversalJournalId,
        },
        include: OB_INCLUDE,
      });
    });
  }

  private async createAndPostJournal(
    tx: Prisma.TransactionClient,
    data: Omit<
      Prisma.JournalEntryUncheckedCreateInput,
      'status' | 'postedById' | 'postedAt'
    >,
    actorId: string,
    postedAt: Date,
  ) {
    const draft = await tx.journalEntry.create({
      data: {
        ...data,
        status: JournalEntryStatus.DRAFT,
      },
    });
    if (typeof data.reversedEntryId === 'string' && data.reversedEntryId) {
      await tx.journalEntry.update({
        where: { id: data.reversedEntryId },
        data: { status: JournalEntryStatus.REVERSED },
      });
    }
    return tx.journalEntry.update({
      where: { id: draft.id },
      data: {
        status: JournalEntryStatus.POSTED,
        postedById: actorId,
        postedAt,
      },
    });
  }

  private async generateSequenceNumber(
    tx: Prisma.TransactionClient,
    prefix: string,
    table: 'opening_balances' | 'journal_entries',
    column: 'entry_number',
  ): Promise<string> {
    const yearMonth = new Date().toISOString().slice(0, 7).replace('-', '');
    const likePrefix = `${prefix}-${yearMonth}-%`;
    const rows = await tx.$queryRawUnsafe<Array<{ seq: number }>>(
      `SELECT COALESCE(MAX(CAST(SPLIT_PART(${column}, '-', 3) AS INTEGER)), 0) AS seq FROM ${table} WHERE ${column} LIKE $1`,
      likePrefix,
    );
    const nextSeq = (rows[0]?.seq ?? 0) + 1;
    return `${prefix}-${yearMonth}-${String(nextSeq).padStart(5, '0')}`;
  }
}
