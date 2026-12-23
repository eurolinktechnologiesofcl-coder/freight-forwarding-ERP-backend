import {
  BadRequestException,
  ConflictException,
  Injectable,
  NotFoundException,
  UnprocessableEntityException,
} from '@nestjs/common';
import {
  ApBillStatus,
  ArInvoiceStatus,
  ArNoteType,
  JobAccrualStatus,
  JournalEntryStatus,
  JournalSourceType,
  Prisma,
} from '@prisma/client';
import { PrismaService } from '../database/prisma.service.js';
import type { CreateJobAccrualDto, ReverseJobAccrualDto } from './dto/job-costing.dto.js';

@Injectable()
export class JobCostingService {
  constructor(private readonly prisma: PrismaService) {}

  async getAllJobProfitability() {
    const jobs = await this.prisma.job.findMany({
      include: {
        customer: { select: { id: true, name: true } },
        currency: { select: { id: true, code: true } },
        budgetLines: {
          where: { deletedAt: null },
          select: {
            budgetCost: true,
            budgetRevenue: true,
            currencyId: true,
            exchangeRateSnapshot: true,
          },
        },
        apBills: {
          where: { status: ApBillStatus.POSTED },
          select: { subtotalBase: true, totalBase: true },
        },
        arInvoices: {
          where: { status: { in: [ArInvoiceStatus.POSTED, ArInvoiceStatus.SENT] } },
          select: {
            id: true,
            subtotalBase: true,
            totalBase: true,
            notesList: {
              where: { status: 'POSTED' },
              select: { noteType: true, amountBase: true },
            },
          },
        },
        jobAccruals: {
          where: { status: JobAccrualStatus.POSTED },
          select: { amountBase: true },
        },
      },
      orderBy: { createdAt: 'desc' },
    });

    const config = await this.prisma.accountingConfig.findFirst({
      where: { isActive: true },
      include: {
        baseCurrency: { select: { id: true, code: true, decimalPlaces: true } },
      },
    });
    const baseCurrencyId =
      (config as { baseCurrencyId?: string } | null)?.baseCurrencyId ??
      config?.baseCurrency?.id ??
      null;
    const baseCurrencyCode = config?.baseCurrency?.code ?? 'USD';
    const baseDecimalPlaces = config?.baseCurrency?.decimalPlaces ?? 2;

    return jobs.map((job) => {
      let budgetRevenueDec = new Prisma.Decimal(0);
      let budgetCostDec = new Prisma.Decimal(0);
      let budgetRevenueBaseDec = new Prisma.Decimal(0);
      let budgetCostBaseDec = new Prisma.Decimal(0);
      let budgetConversionIncomplete = false;

      for (const l of job.budgetLines) {
        const lineRevDec = new Prisma.Decimal(l.budgetRevenue ?? 0);
        const lineCostDec = new Prisma.Decimal(l.budgetCost ?? 0);
        budgetRevenueDec = budgetRevenueDec.add(lineRevDec);
        budgetCostDec = budgetCostDec.add(lineCostDec);

        const isBaseCurrencyLine = Boolean(
          baseCurrencyId && l.currencyId === baseCurrencyId,
        );
        let rateDec: Prisma.Decimal | null = null;
        if (isBaseCurrencyLine) {
          rateDec = new Prisma.Decimal(1);
        } else if (
          l.exchangeRateSnapshot !== null &&
          l.exchangeRateSnapshot !== undefined
        ) {
          try {
            const parsed = new Prisma.Decimal(l.exchangeRateSnapshot);
            if (parsed.isFinite() && parsed.gt(0)) {
              rateDec = parsed;
            }
          } catch {
            rateDec = null;
          }
        }

        if (!rateDec) {
          budgetConversionIncomplete = true;
        } else {
          budgetRevenueBaseDec = budgetRevenueBaseDec.add(
            lineRevDec
              .mul(rateDec)
              .toDecimalPlaces(baseDecimalPlaces, Prisma.Decimal.ROUND_HALF_UP),
          );
          budgetCostBaseDec = budgetCostBaseDec.add(
            lineCostDec
              .mul(rateDec)
              .toDecimalPlaces(baseDecimalPlaces, Prisma.Decimal.ROUND_HALF_UP),
          );
        }
      }

      let revenueBaseDec = new Prisma.Decimal(0);
      for (const inv of job.arInvoices) {
        revenueBaseDec = revenueBaseDec.add(
          new Prisma.Decimal(inv.subtotalBase ?? 0),
        );
        for (const n of inv.notesList) {
          const amtDec = new Prisma.Decimal(n.amountBase ?? 0);
          revenueBaseDec =
            n.noteType === ArNoteType.DEBIT_NOTE
              ? revenueBaseDec.add(amtDec)
              : revenueBaseDec.sub(amtDec);
        }
      }

      let directCostBaseDec = new Prisma.Decimal(0);
      for (const b of job.apBills) {
        directCostBaseDec = directCostBaseDec.add(
          new Prisma.Decimal(b.subtotalBase ?? 0),
        );
      }

      let accrualCostBaseDec = new Prisma.Decimal(0);
      for (const a of job.jobAccruals) {
        accrualCostBaseDec = accrualCostBaseDec.add(
          new Prisma.Decimal(a.amountBase ?? 0),
        );
      }

      const revenueBaseRounded = revenueBaseDec.toDecimalPlaces(
        baseDecimalPlaces,
        Prisma.Decimal.ROUND_HALF_UP,
      );
      const directCostBaseRounded = directCostBaseDec.toDecimalPlaces(
        baseDecimalPlaces,
        Prisma.Decimal.ROUND_HALF_UP,
      );
      const accrualCostBaseRounded = accrualCostBaseDec.toDecimalPlaces(
        baseDecimalPlaces,
        Prisma.Decimal.ROUND_HALF_UP,
      );
      const totalCostBaseRounded = directCostBaseRounded
        .add(accrualCostBaseRounded)
        .toDecimalPlaces(baseDecimalPlaces, Prisma.Decimal.ROUND_HALF_UP);
      const grossProfitBaseRounded = revenueBaseRounded
        .sub(totalCostBaseRounded)
        .toDecimalPlaces(baseDecimalPlaces, Prisma.Decimal.ROUND_HALF_UP);

      const marginPercent = revenueBaseRounded.gt(0)
        ? Number(
            grossProfitBaseRounded
              .div(revenueBaseRounded)
              .mul(100)
              .toDecimalPlaces(2, Prisma.Decimal.ROUND_HALF_UP),
          )
        : 0;

      return {
        jobId: job.id,
        jobNo: job.jobNo,
        customerId: job.customerId,
        customerName: job.customer.name,
        operationalStatus: job.operationalStatus,
        closureStatus: job.closureStatus,
        baseCurrencyCode,
        baseCurrencyDecimalPlaces: baseDecimalPlaces,
        budgetRevenue: Number(budgetRevenueDec),
        budgetCost: Number(budgetCostDec),
        budgetRevenueBase: budgetConversionIncomplete
          ? null
          : Number(
              budgetRevenueBaseDec.toDecimalPlaces(
                baseDecimalPlaces,
                Prisma.Decimal.ROUND_HALF_UP,
              ),
            ),
        budgetCostBase: budgetConversionIncomplete
          ? null
          : Number(
              budgetCostBaseDec.toDecimalPlaces(
                baseDecimalPlaces,
                Prisma.Decimal.ROUND_HALF_UP,
              ),
            ),
        budgetConversionIncomplete,
        revenueBase: Number(revenueBaseRounded),
        directCostBase: Number(directCostBaseRounded),
        accrualCostBase: Number(accrualCostBaseRounded),
        totalCostBase: Number(totalCostBaseRounded),
        grossProfitBase: Number(grossProfitBaseRounded),
        marginPercent,
      };
    });
  }

  async getJobProfitabilityDetail(jobId: string) {
    const job = await this.prisma.job.findUnique({
      where: { id: jobId },
      include: {
        customer: { select: { id: true, name: true } },
        arInvoices: {
          where: { status: { in: [ArInvoiceStatus.POSTED, ArInvoiceStatus.SENT] } },
          select: {
            id: true,
            invoiceNumber: true,
            invoiceDate: true,
            subtotalBase: true,
            totalBase: true,
            status: true,
          },
        },
        apBills: {
          where: { status: ApBillStatus.POSTED },
          include: { vendor: { select: { name: true } } },
        },
        jobAccruals: {
          orderBy: { createdAt: 'desc' },
        },
      },
    });
    if (!job) {
      throw new NotFoundException(`Job ${jobId} not found`);
    }

    const summaryList = await this.getAllJobProfitability();
    const summary = summaryList.find((s) => s.jobId === jobId);

    return {
      summary,
      arInvoices: job.arInvoices,
      apBills: job.apBills.map((b) => ({
        id: b.id,
        billNumber: b.billNumber,
        vendorInvoiceNumber: b.vendorInvoiceNumber,
        vendorName: b.vendor.name,
        subtotalBase: Number(b.subtotalBase),
        totalBase: Number(b.totalBase),
      })),
      accruals: job.jobAccruals.map((a) => ({
        id: a.id,
        accrualNumber: a.accrualNumber,
        accrualDate: a.accrualDate,
        amount: Number(a.amount),
        amountBase: Number(a.amountBase),
        reason: a.reason,
        status: a.status,
      })),
    };
  }

  async listAccruals(jobId?: string) {
    return this.prisma.jobAccrual.findMany({
      where: jobId ? { jobId } : undefined,
      include: {
        job: { select: { id: true, jobNo: true } },
        currency: { select: { id: true, code: true } },
        expenseAccount: { select: { id: true, accountCode: true, name: true } },
        accrualAccount: { select: { id: true, accountCode: true, name: true } },
      },
      orderBy: [{ accrualDate: 'desc' }, { createdAt: 'desc' }],
    });
  }

  async createAccrual(dto: CreateJobAccrualDto, actorId: string) {
    const amount = Number(dto.amount);
    if (!Number.isFinite(amount) || amount <= 0) {
      throw new BadRequestException('Accrual amount must be greater than 0');
    }

    return this.prisma.$transaction(async (tx) => {
      const config = await tx.accountingConfig.findFirst({
        where: { isActive: true },
        orderBy: { createdAt: 'asc' },
      });
      if (!config) {
        throw new UnprocessableEntityException('No active accounting configuration found');
      }

      const job = await tx.job.findUnique({
        where: { id: dto.jobId },
        select: { id: true, jobNo: true, isReadOnly: true, closureStatus: true },
      });
      if (!job) {
        throw new NotFoundException(`Job ${dto.jobId} not found`);
      }
      if (job.isReadOnly || job.closureStatus === 'CLOSED') {
        throw new ConflictException('Closed or read-only jobs cannot be modified');
      }

      const rate = Number(dto.exchangeRate ?? '1');
      if (!Number.isFinite(rate) || rate <= 0) {
        throw new BadRequestException('Exchange rate must be greater than 0');
      }

      const accrualNumber = await this.generateSequenceNumber(
        tx,
        'ACR',
        'job_accruals',
        'accrual_number',
      );
      const amountBase = Number((amount * rate).toFixed(6));

      const created = await tx.jobAccrual.create({
        data: {
          accrualNumber,
          jobId: dto.jobId,
          currencyId: dto.currencyId,
          baseCurrencyId: config.baseCurrencyId,
          exchangeRate: new Prisma.Decimal(rate),
          accrualDate: new Date(dto.accrualDate),
          amount: new Prisma.Decimal(amount),
          amountBase: new Prisma.Decimal(amountBase),
          expenseAccountId: dto.expenseAccountId,
          accrualAccountId: dto.accrualAccountId,
          reason: dto.reason,
          status: JobAccrualStatus.DRAFT,
          createdById: actorId,
        },
        include: {
          job: { select: { id: true, jobNo: true } },
          currency: { select: { id: true, code: true } },
        },
      });

      await tx.auditLog.create({
        data: {
          userId: actorId,
          module: 'JOB_COSTING',
          action: 'JOB_ACCRUAL_CREATED',
          description: `Created accrual ${accrualNumber} for job ${job.jobNo} (${amount})`,
        },
      });

      return created;
    });
  }

  async postAccrual(id: string, actorId: string) {
    return this.prisma.$transaction(async (tx) => {
      const accrual = await tx.jobAccrual.findUnique({
        where: { id },
        include: { job: { select: { id: true, jobNo: true } } },
      });
      if (!accrual) {
        throw new NotFoundException(`Accrual ${id} not found`);
      }
      if (accrual.status !== JobAccrualStatus.DRAFT) {
        throw new ConflictException(`Only DRAFT accruals can be posted`);
      }

      const period = await tx.accountingPeriod.findFirst({
        where: {
          status: 'OPEN',
          startDate: { lte: accrual.accrualDate },
          endDate: { gte: accrual.accrualDate },
          fiscalYear: { status: 'OPEN' },
        },
      });
      if (!period) {
        throw new UnprocessableEntityException('No open accounting period for accrual date');
      }

      const entryNumber = await this.generateSequenceNumber(
        tx,
        'JE',
        'journal_entries',
        'entry_number',
      );
      const now = new Date();
      const journal = await tx.journalEntry.create({
        data: {
          entryNumber,
          entryDate: accrual.accrualDate,
          postingDate: now,
          fiscalYearId: period.fiscalYearId,
          accountingPeriodId: period.id,
          sourceType: JournalSourceType.ACCRUAL,
          sourceEntityId: accrual.id,
          sourceReference: accrual.accrualNumber,
          currencyId: accrual.currencyId,
          baseCurrencyId: accrual.baseCurrencyId,
          exchangeRate: accrual.exchangeRate,
          description: `Job Accrual ${accrual.accrualNumber} (${accrual.job.jobNo}): ${accrual.reason}`,
          status: JournalEntryStatus.DRAFT,
          totalDebitBase: accrual.amountBase,
          totalCreditBase: accrual.amountBase,
          createdById: actorId,
          lines: {
            create: [
              {
                lineNumber: 1,
                accountId: accrual.expenseAccountId,
                jobId: accrual.jobId,
                description: accrual.reason,
                debitAmount: accrual.amount,
                creditAmount: new Prisma.Decimal(0),
                debitBase: accrual.amountBase,
                creditBase: new Prisma.Decimal(0),
              },
              {
                lineNumber: 2,
                accountId: accrual.accrualAccountId,
                jobId: accrual.jobId,
                description: `Accrued Liability — ${accrual.accrualNumber}`,
                debitAmount: new Prisma.Decimal(0),
                creditAmount: accrual.amount,
                debitBase: new Prisma.Decimal(0),
                creditBase: accrual.amountBase,
              },
            ],
          },
        },
      });

      await tx.journalEntry.update({
        where: { id: journal.id },
        data: { status: JournalEntryStatus.POSTED, postedById: actorId, postedAt: now },
      });

      const posted = await tx.jobAccrual.update({
        where: { id },
        data: {
          status: JobAccrualStatus.POSTED,
          journalEntryId: journal.id,
          postedById: actorId,
          postedAt: now,
        },
      });

      await tx.auditLog.create({
        data: {
          userId: actorId,
          module: 'JOB_COSTING',
          action: 'JOB_ACCRUAL_POSTED',
          description: `Posted accrual ${accrual.accrualNumber} (Journal ${entryNumber})`,
        },
      });

      return posted;
    });
  }

  async reverseAccrual(id: string, dto: ReverseJobAccrualDto, actorId: string) {
    return this.prisma.$transaction(async (tx) => {
      const accrual = await tx.jobAccrual.findUnique({
        where: { id },
        include: { job: { select: { id: true, jobNo: true } } },
      });
      if (!accrual) {
        throw new NotFoundException(`Accrual ${id} not found`);
      }
      if (accrual.status !== JobAccrualStatus.POSTED) {
        throw new ConflictException(`Only POSTED accruals can be reversed`);
      }

      const now = new Date();
      const period = await tx.accountingPeriod.findFirst({
        where: {
          status: 'OPEN',
          startDate: { lte: now },
          endDate: { gte: now },
          fiscalYear: { status: 'OPEN' },
        },
      });
      if (!period) {
        throw new UnprocessableEntityException('No open accounting period for reversal date');
      }

      const entryNumber = await this.generateSequenceNumber(
        tx,
        'JE',
        'journal_entries',
        'entry_number',
      );
      const journal = await tx.journalEntry.create({
        data: {
          entryNumber,
          entryDate: now,
          postingDate: now,
          fiscalYearId: period.fiscalYearId,
          accountingPeriodId: period.id,
          sourceType: JournalSourceType.ACCRUAL_REVERSAL,
          sourceEntityId: accrual.id,
          sourceReference: accrual.accrualNumber,
          currencyId: accrual.currencyId,
          baseCurrencyId: accrual.baseCurrencyId,
          exchangeRate: accrual.exchangeRate,
          description: `Reverse Accrual ${accrual.accrualNumber}: ${dto.reason}`,
          status: JournalEntryStatus.DRAFT,
          totalDebitBase: accrual.amountBase,
          totalCreditBase: accrual.amountBase,
          createdById: actorId,
          lines: {
            create: [
              {
                lineNumber: 1,
                accountId: accrual.accrualAccountId,
                jobId: accrual.jobId,
                description: `Reverse ${accrual.accrualNumber}`,
                debitAmount: accrual.amount,
                creditAmount: new Prisma.Decimal(0),
                debitBase: accrual.amountBase,
                creditBase: new Prisma.Decimal(0),
              },
              {
                lineNumber: 2,
                accountId: accrual.expenseAccountId,
                jobId: accrual.jobId,
                description: `Reverse ${accrual.accrualNumber}`,
                debitAmount: new Prisma.Decimal(0),
                creditAmount: accrual.amount,
                debitBase: new Prisma.Decimal(0),
                creditBase: accrual.amountBase,
              },
            ],
          },
        },
      });

      await tx.journalEntry.update({
        where: { id: journal.id },
        data: { status: JournalEntryStatus.POSTED, postedById: actorId, postedAt: now },
      });

      const reversed = await tx.jobAccrual.update({
        where: { id },
        data: {
          status: JobAccrualStatus.REVERSED,
          reversalJournalEntryId: journal.id,
          reversedById: actorId,
          reversedAt: now,
          reversalReason: dto.reason,
        },
      });

      await tx.auditLog.create({
        data: {
          userId: actorId,
          module: 'JOB_COSTING',
          action: 'JOB_ACCRUAL_REVERSED',
          description: `Reversed accrual ${accrual.accrualNumber}: ${dto.reason}`,
        },
      });

      return reversed;
    });
  }

  private async generateSequenceNumber(
    tx: Prisma.TransactionClient,
    prefix: string,
    table: 'job_accruals' | 'journal_entries',
    column: 'accrual_number' | 'entry_number',
  ): Promise<string> {
    const now = new Date();
    const ym = `${now.getFullYear()}${String(now.getMonth() + 1).padStart(2, '0')}`;
    const likePrefix = `${prefix}-${ym}-`;
    const rows = await tx.$queryRawUnsafe<{ count: bigint }[]>(
      `SELECT COUNT(*)::bigint AS count FROM ${table} WHERE ${column} LIKE $1`,
      `${likePrefix}%`,
    );
    const seq = Number(rows[0]?.count ?? 0) + 1;
    return `${likePrefix}${String(seq).padStart(6, '0')}`;
  }
}
