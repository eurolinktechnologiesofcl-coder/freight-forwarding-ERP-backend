import {
  BadRequestException,
  ConflictException,
  Injectable,
  NotFoundException,
  UnprocessableEntityException,
} from '@nestjs/common';
import {
  BankReconciliationStatus,
  CashBookEntryType,
  CashBookStatus,
  JournalEntryStatus,
  JournalSourceType,
  Prisma,
} from '@prisma/client';
import { lockAndValidateOpenPeriodByDate } from '../accounting-periods/period-lock.util.js';
import { PrismaService } from '../database/prisma.service.js';
import type {
  CreateBankReconciliationDto,
  CreateCashBookEntryDto,
  ListCashBookQueryDto,
} from './dto/cash-book.dto.js';

const ENTRY_INCLUDE = {
  cashOrBankAccount: {
    select: { id: true, accountCode: true, name: true, accountType: true },
  },
  offsetAccount: {
    select: { id: true, accountCode: true, name: true, accountType: true },
  },
} as const;

const RECEIPT_TYPES = new Set<CashBookEntryType>([
  CashBookEntryType.CASH_RECEIPT,
  CashBookEntryType.BANK_RECEIPT,
  CashBookEntryType.PDC_RECEIPT,
]);

const PDC_TYPES = new Set<CashBookEntryType>([
  CashBookEntryType.PDC_RECEIPT,
  CashBookEntryType.PDC_PAYMENT,
]);

@Injectable()
export class CashBookService {
  constructor(private readonly prisma: PrismaService) {}

  async listEntries(query: ListCashBookQueryDto) {
    const where: Prisma.CashBookEntryWhereInput = {};
    if (query.entryType) where.entryType = query.entryType;
    if (query.status) where.status = query.status;
    if (query.cashOrBankGlAccountId) {
      where.cashOrBankGlAccountId = query.cashOrBankGlAccountId;
    }
    if (query.jobId) where.jobId = query.jobId;
    if (query.search?.trim()) {
      const s = query.search.trim();
      where.OR = [
        { entryNumber: { contains: s, mode: 'insensitive' } },
        { referenceNo: { contains: s, mode: 'insensitive' } },
        { chequeNo: { contains: s, mode: 'insensitive' } },
        { requisitionRef: { contains: s, mode: 'insensitive' } },
        { remarks: { contains: s, mode: 'insensitive' } },
      ];
    }

    const entries = await this.prisma.cashBookEntry.findMany({
      where,
      include: ENTRY_INCLUDE,
      orderBy: [{ entryDate: 'desc' }, { createdAt: 'desc' }],
    });

    const currencyIds = Array.from(new Set(entries.map((e) => e.currencyId)));
    const jobIds = Array.from(
      new Set(entries.map((e) => e.jobId).filter((x): x is string => Boolean(x))),
    );
    const [currencies, jobs] = await Promise.all([
      currencyIds.length > 0
        ? this.prisma.currency.findMany({
            where: { id: { in: currencyIds } },
            select: { id: true, code: true, symbol: true },
          })
        : [],
      jobIds.length > 0
        ? this.prisma.job.findMany({
            where: { id: { in: jobIds } },
            select: { id: true, jobNo: true },
          })
        : [],
    ]);
    const currMap = new Map(currencies.map((c) => [c.id, c]));
    const jobMap = new Map(jobs.map((j) => [j.id, j]));

    return entries.map((e) => ({
      ...e,
      currency: currMap.get(e.currencyId) ?? null,
      job: e.jobId ? (jobMap.get(e.jobId) ?? null) : null,
    }));
  }

  async createEntry(dto: CreateCashBookEntryDto, actorId: string) {
    if (dto.cashOrBankGlAccountId === dto.offsetGlAccountId) {
      throw new BadRequestException(
        'Cash/Bank GL account and Offset GL account must be different',
      );
    }

    return this.prisma.$transaction(async (tx) => {
      const [bankAcc, offsetAcc, config, currency] = await Promise.all([
        tx.chartOfAccount.findUnique({
          where: { id: dto.cashOrBankGlAccountId },
          select: { id: true, isActive: true, isPosting: true },
        }),
        tx.chartOfAccount.findUnique({
          where: { id: dto.offsetGlAccountId },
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

      if (!bankAcc?.isActive || !bankAcc.isPosting) {
        throw new UnprocessableEntityException(
          'Cash/Bank GL account must be active and posting',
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

      const entryNumber = await this.generateSequenceNumber(
        tx,
        'CB',
        'cash_book_entries',
        'entry_number',
      );

      const created = await tx.cashBookEntry.create({
        data: {
          entryNumber,
          entryType: dto.entryType,
          status: CashBookStatus.DRAFT,
          entryDate: new Date(dto.entryDate),
          valueDate: dto.valueDate ? new Date(dto.valueDate) : null,
          chequeNo: dto.chequeNo ?? null,
          bankName: dto.bankName ?? null,
          cashOrBankGlAccountId: dto.cashOrBankGlAccountId,
          offsetGlAccountId: dto.offsetGlAccountId,
          jobId: dto.jobId ?? null,
          requisitionRef: dto.requisitionRef ?? null,
          customerId: dto.customerId ?? null,
          vendorId: dto.vendorId ?? null,
          currencyId: dto.currencyId,
          baseCurrencyId,
          exchangeRate: new Prisma.Decimal(exchangeRate),
          amount: new Prisma.Decimal(dto.amount),
          amountBase: new Prisma.Decimal(amountBase),
          referenceNo: dto.referenceNo ?? null,
          remarks: dto.remarks ?? null,
          createdById: actorId,
        },
        include: ENTRY_INCLUDE,
      });

      await tx.auditLog.create({
        data: {
          userId: actorId,
          module: 'CASH_BOOK',
          action: 'CASH_BOOK_CREATED',
          description: JSON.stringify({
            id: created.id,
            entryNumber: created.entryNumber,
            entryType: created.entryType,
            amount: dto.amount,
          }),
        },
      });

      return created;
    });
  }

  async postEntry(id: string, actorId: string) {
    return this.prisma.$transaction(async (tx) => {
      const entry = await tx.cashBookEntry.findUnique({
        where: { id },
        include: ENTRY_INCLUDE,
      });
      if (!entry) {
        throw new NotFoundException(`CashBookEntry ${id} not found`);
      }
      if (entry.status !== CashBookStatus.DRAFT) {
        throw new ConflictException(
          `Only DRAFT entries can be posted (current: ${entry.status})`,
        );
      }

      const postDate = PDC_TYPES.has(entry.entryType)
        ? (entry.valueDate ?? entry.entryDate)
        : entry.entryDate;
      const period = await lockAndValidateOpenPeriodByDate(
        tx,
        postDate,
        'No open accounting period found for cash book entry date',
      );

      const journalNumber = await this.generateSequenceNumber(
        tx,
        'JE',
        'journal_entries',
        'entry_number',
      );
      const now = new Date();
      const isReceipt = RECEIPT_TYPES.has(entry.entryType);
      const debitAccountId = isReceipt
        ? entry.cashOrBankGlAccountId
        : entry.offsetGlAccountId;
      const creditAccountId = isReceipt
        ? entry.offsetGlAccountId
        : entry.cashOrBankGlAccountId;

      const journal = await this.createAndPostJournal(
        tx,
        {
          entryNumber: journalNumber,
          entryDate: postDate,
          postingDate: now,
          fiscalYearId: period.fiscalYearId,
          accountingPeriodId: period.id,
          sourceType: JournalSourceType.MANUAL,
          sourceEntityId: entry.id,
          sourceReference: entry.entryNumber,
          currencyId: entry.currencyId,
          baseCurrencyId: entry.baseCurrencyId,
          exchangeRate: entry.exchangeRate,
          description: `${entry.entryType} ${entry.entryNumber}${entry.remarks ? ` — ${entry.remarks}` : ''}`,
          totalDebitBase: entry.amountBase,
          totalCreditBase: entry.amountBase,
          createdById: actorId,
          lines: {
            create: [
              {
                lineNumber: 1,
                accountId: debitAccountId,
                jobId: entry.jobId,
                customerId: entry.customerId,
                vendorId: entry.vendorId,
                description: `${entry.entryType} ${entry.entryNumber}`,
                debitAmount: entry.amount,
                creditAmount: new Prisma.Decimal(0),
                debitBase: entry.amountBase,
                creditBase: new Prisma.Decimal(0),
              },
              {
                lineNumber: 2,
                accountId: creditAccountId,
                jobId: entry.jobId,
                customerId: entry.customerId,
                vendorId: entry.vendorId,
                description: `${entry.entryType} ${entry.entryNumber}`,
                debitAmount: new Prisma.Decimal(0),
                creditAmount: entry.amount,
                debitBase: new Prisma.Decimal(0),
                creditBase: entry.amountBase,
              },
            ],
          },
        },
        actorId,
        now,
      );

      return tx.cashBookEntry.update({
        where: { id: entry.id },
        data: {
          status: CashBookStatus.POSTED,
          journalEntryId: journal.id,
          postedById: actorId,
          postedAt: now,
        },
        include: ENTRY_INCLUDE,
      });
    });
  }

  async confirmPdc(id: string, actorId: string) {
    return this.prisma.$transaction(async (tx) => {
      const entry = await tx.cashBookEntry.findUnique({
        where: { id },
        include: ENTRY_INCLUDE,
      });
      if (!entry) {
        throw new NotFoundException(`CashBookEntry ${id} not found`);
      }
      if (!PDC_TYPES.has(entry.entryType)) {
        throw new BadRequestException(
          'Only PDC_RECEIPT or PDC_PAYMENT entries can be confirmed',
        );
      }
      if (
        entry.status !== CashBookStatus.DRAFT &&
        entry.status !== CashBookStatus.POSTED
      ) {
        throw new ConflictException(
          `PDC entry cannot be confirmed from status ${entry.status}`,
        );
      }

      if (entry.status === CashBookStatus.DRAFT) {
        // Post GL entry on confirmation if not already posted
        const postDate = entry.valueDate ?? entry.entryDate;
        const period = await lockAndValidateOpenPeriodByDate(
          tx,
          postDate,
          'No open accounting period found for PDC confirmation date',
        );
        const journalNumber = await this.generateSequenceNumber(
          tx,
          'JE',
          'journal_entries',
          'entry_number',
        );
        const now = new Date();
        const isReceipt = entry.entryType === CashBookEntryType.PDC_RECEIPT;
        const debitAccountId = isReceipt
          ? entry.cashOrBankGlAccountId
          : entry.offsetGlAccountId;
        const creditAccountId = isReceipt
          ? entry.offsetGlAccountId
          : entry.cashOrBankGlAccountId;

        const journal = await this.createAndPostJournal(
          tx,
          {
            entryNumber: journalNumber,
            entryDate: postDate,
            postingDate: now,
            fiscalYearId: period.fiscalYearId,
            accountingPeriodId: period.id,
            sourceType: JournalSourceType.MANUAL,
            sourceEntityId: entry.id,
            sourceReference: entry.entryNumber,
            currencyId: entry.currencyId,
            baseCurrencyId: entry.baseCurrencyId,
            exchangeRate: entry.exchangeRate,
            description: `PDC Confirmed ${entry.entryNumber} (${entry.chequeNo ?? 'Cheque'})`,
            totalDebitBase: entry.amountBase,
            totalCreditBase: entry.amountBase,
            createdById: actorId,
            lines: {
              create: [
                {
                  lineNumber: 1,
                  accountId: debitAccountId,
                  jobId: entry.jobId,
                  customerId: entry.customerId,
                  vendorId: entry.vendorId,
                  description: `PDC ${entry.chequeNo ?? entry.entryNumber}`,
                  debitAmount: entry.amount,
                  creditAmount: new Prisma.Decimal(0),
                  debitBase: entry.amountBase,
                  creditBase: new Prisma.Decimal(0),
                },
                {
                  lineNumber: 2,
                  accountId: creditAccountId,
                  jobId: entry.jobId,
                  customerId: entry.customerId,
                  vendorId: entry.vendorId,
                  description: `PDC ${entry.chequeNo ?? entry.entryNumber}`,
                  debitAmount: new Prisma.Decimal(0),
                  creditAmount: entry.amount,
                  debitBase: new Prisma.Decimal(0),
                  creditBase: entry.amountBase,
                },
              ],
            },
          },
          actorId,
          now,
        );

        return tx.cashBookEntry.update({
          where: { id: entry.id },
          data: {
            status: CashBookStatus.CONFIRMED,
            journalEntryId: journal.id,
            postedById: actorId,
            postedAt: now,
            confirmedById: actorId,
            confirmedAt: now,
          },
          include: ENTRY_INCLUDE,
        });
      }

      return tx.cashBookEntry.update({
        where: { id: entry.id },
        data: {
          status: CashBookStatus.CONFIRMED,
          confirmedById: actorId,
          confirmedAt: new Date(),
        },
        include: ENTRY_INCLUDE,
      });
    });
  }

  async reverseEntry(id: string, actorId: string) {
    return this.prisma.$transaction(async (tx) => {
      const entry = await tx.cashBookEntry.findUnique({
        where: { id },
        include: ENTRY_INCLUDE,
      });
      if (!entry) {
        throw new NotFoundException(`CashBookEntry ${id} not found`);
      }
      if (
        entry.status !== CashBookStatus.POSTED &&
        entry.status !== CashBookStatus.CONFIRMED
      ) {
        throw new ConflictException(
          `Only POSTED or CONFIRMED entries can be reversed (current: ${entry.status})`,
        );
      }

      const now = new Date();
      let reversalJournalId: string | null = null;

      if (entry.journalEntryId) {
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
          where: { journalEntryId: entry.journalEntryId },
          orderBy: { lineNumber: 'asc' },
        });
        const isReceipt = RECEIPT_TYPES.has(entry.entryType);
        const debitAccountId = isReceipt
          ? entry.offsetGlAccountId
          : entry.cashOrBankGlAccountId;
        const creditAccountId = isReceipt
          ? entry.cashOrBankGlAccountId
          : entry.offsetGlAccountId;

        const reversalLines =
          originalLines.length > 0
            ? originalLines.map((origLine, idx) => ({
                lineNumber: idx + 1,
                accountId: origLine.accountId,
                jobId: origLine.jobId,
                customerId: origLine.customerId,
                vendorId: origLine.vendorId,
                description: `Reversal ${entry.entryNumber}`,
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
                  description: `Reversal ${entry.entryNumber}`,
                  debitAmount: entry.amount,
                  creditAmount: new Prisma.Decimal(0),
                  debitBase: entry.amountBase,
                  creditBase: new Prisma.Decimal(0),
                },
                {
                  lineNumber: 2,
                  accountId: creditAccountId,
                  description: `Reversal ${entry.entryNumber}`,
                  debitAmount: new Prisma.Decimal(0),
                  creditAmount: entry.amount,
                  debitBase: new Prisma.Decimal(0),
                  creditBase: entry.amountBase,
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
            sourceEntityId: entry.id,
            sourceReference: entry.entryNumber,
            reversedEntryId: entry.journalEntryId,
            reversalReason: `Reversal of Cash Book entry ${entry.entryNumber}`,
            currencyId: entry.currencyId,
            baseCurrencyId: entry.baseCurrencyId,
            exchangeRate: entry.exchangeRate,
            description: `Reversal of ${entry.entryNumber}`,
            totalDebitBase: entry.amountBase,
            totalCreditBase: entry.amountBase,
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

      return tx.cashBookEntry.update({
        where: { id: entry.id },
        data: {
          status: CashBookStatus.REVERSED,
          reversalJournalEntryId: reversalJournalId,
        },
        include: ENTRY_INCLUDE,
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
    // Create as DRAFT with lines first so the DB immutability trigger allows inserting lines,
    // then transition the header to POSTED.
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

  async cancelEntry(id: string) {
    const entry = await this.prisma.cashBookEntry.findUnique({ where: { id } });
    if (!entry) {
      throw new NotFoundException(`CashBookEntry ${id} not found`);
    }
    if (entry.status !== CashBookStatus.DRAFT) {
      throw new ConflictException('Only DRAFT entries can be cancelled');
    }
    return this.prisma.cashBookEntry.update({
      where: { id },
      data: { status: CashBookStatus.CANCELLED },
      include: ENTRY_INCLUDE,
    });
  }

  async listReconciliations() {
    return this.prisma.bankReconciliation.findMany({
      include: {
        bankAccount: {
          select: { id: true, accountCode: true, name: true },
        },
        lines: { orderBy: { transactionDate: 'asc' } },
      },
      orderBy: [{ statementDate: 'desc' }, { createdAt: 'desc' }],
    });
  }

  async createReconciliation(
    dto: CreateBankReconciliationDto,
    actorId: string,
  ) {
    return this.prisma.$transaction(async (tx) => {
      const bankAcc = await tx.chartOfAccount.findUnique({
        where: { id: dto.bankGlAccountId },
        select: { id: true, isActive: true },
      });
      if (!bankAcc?.isActive) {
        throw new UnprocessableEntityException('Active Bank GL account not found');
      }

      const stmtDate = new Date(dto.statementDate);
      const futurePdcs =
        typeof tx.cashBookEntry?.findMany === 'function'
          ? await tx.cashBookEntry.findMany({
              where: {
                entryType: {
                  in: [
                    CashBookEntryType.PDC_RECEIPT,
                    CashBookEntryType.PDC_PAYMENT,
                  ],
                },
                valueDate: { gt: stmtDate },
                journalEntryId: { not: null },
              },
              select: { journalEntryId: true },
            })
          : [];
      const excludedJournalIds = new Set(
        futurePdcs
          .map((p) => p.journalEntryId)
          .filter((id): id is string => Boolean(id)),
      );

      const rawGlLines = await tx.journalEntryLine.findMany({
        where: {
          accountId: dto.bankGlAccountId,
          journalEntry: {
            status: JournalEntryStatus.POSTED,
            entryDate: { lte: stmtDate },
          },
        },
        include: {
          journalEntry: {
            select: {
              entryNumber: true,
              entryDate: true,
              sourceReference: true,
              description: true,
            },
          },
        },
        orderBy: { createdAt: 'asc' },
      });
      const glLines = rawGlLines.filter(
        (l) => !excludedJournalIds.has(l.journalEntryId),
      );

      let bookBalance = 0;
      const lineInputs = glLines.map((l) => {
        const net = Number(l.debitBase) - Number(l.creditBase);
        bookBalance += net;
        return {
          journalEntryLineId: l.id,
          transactionDate: l.journalEntry.entryDate,
          referenceNo:
            l.journalEntry.sourceReference ?? l.journalEntry.entryNumber,
          description: l.description ?? l.journalEntry.description,
          amount: new Prisma.Decimal(net.toFixed(4)),
          isCleared: false,
        };
      });

      const reconciliationNo = await this.generateSequenceNumber(
        tx,
        'BR',
        'bank_reconciliations',
        'reconciliation_no',
      );
      const difference = Number(
        (dto.statementClosingBalance - bookBalance).toFixed(4),
      );

      return tx.bankReconciliation.create({
        data: {
          reconciliationNo,
          bankGlAccountId: dto.bankGlAccountId,
          statementDate: stmtDate,
          statementClosingBalance: new Prisma.Decimal(
            dto.statementClosingBalance,
          ),
          bookBalance: new Prisma.Decimal(bookBalance.toFixed(4)),
          difference: new Prisma.Decimal(difference),
          status: BankReconciliationStatus.DRAFT,
          notes: dto.notes ?? null,
          createdById: actorId,
          ...(lineInputs.length > 0 ? { lines: { create: lineInputs } } : {}),
        },
        include: {
          bankAccount: {
            select: { id: true, accountCode: true, name: true },
          },
          lines: { orderBy: { transactionDate: 'asc' } },
        },
      });
    });
  }

  async toggleReconciliationLine(reconciliationId: string, lineId: string) {
    const rec = await this.prisma.bankReconciliation.findUnique({
      where: { id: reconciliationId },
    });
    if (!rec) {
      throw new NotFoundException('Bank reconciliation not found');
    }
    if (rec.status !== BankReconciliationStatus.DRAFT) {
      throw new ConflictException('Completed reconciliation cannot be modified');
    }
    const line = await this.prisma.bankReconciliationLine.findFirst({
      where: { id: lineId, reconciliationId },
    });
    if (!line) {
      throw new NotFoundException('Reconciliation line not found');
    }

    const nextCleared = !line.isCleared;
    await this.prisma.bankReconciliationLine.update({
      where: { id: line.id },
      data: {
        isCleared: nextCleared,
        clearedAt: nextCleared ? new Date() : null,
      },
    });

    return this.prisma.bankReconciliation.findUniqueOrThrow({
      where: { id: reconciliationId },
      include: {
        bankAccount: { select: { id: true, accountCode: true, name: true } },
        lines: { orderBy: { transactionDate: 'asc' } },
      },
    });
  }

  async completeReconciliation(id: string, actorId: string) {
    const rec = await this.prisma.bankReconciliation.findUnique({
      where: { id },
    });
    if (!rec) {
      throw new NotFoundException('Bank reconciliation not found');
    }
    if (rec.status !== BankReconciliationStatus.DRAFT) {
      throw new ConflictException('Bank reconciliation is already completed');
    }
    return this.prisma.bankReconciliation.update({
      where: { id },
      data: {
        status: BankReconciliationStatus.COMPLETED,
        completedById: actorId,
        completedAt: new Date(),
      },
      include: {
        bankAccount: { select: { id: true, accountCode: true, name: true } },
        lines: { orderBy: { transactionDate: 'asc' } },
      },
    });
  }

  private async generateSequenceNumber(
    tx: Prisma.TransactionClient,
    prefix: string,
    table: 'cash_book_entries' | 'bank_reconciliations' | 'journal_entries',
    column: 'entry_number' | 'reconciliation_no',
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
