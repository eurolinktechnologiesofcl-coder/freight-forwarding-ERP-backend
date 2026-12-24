import {
  BadRequestException,
  ConflictException,
  ForbiddenException,
  Inject,
  Injectable,
  Logger,
  NotFoundException,
  Optional,
  UnprocessableEntityException,
} from '@nestjs/common';
import {
  AccountType,
  ArAllocationStatus,
  ArInvoiceStatus,
  ArNoteType,
  ArReceiptStatus,
  JobArBillingStatus,
  JobBudgetLineApprovalStatus,
  JournalEntryStatus,
  JournalSourceType,
  Prisma,
} from '@prisma/client';
import { PrismaService } from '../database/prisma.service.js';
import { lockAndValidateOpenPeriodByDate } from '../accounting-periods/period-lock.util.js';
import {
  EMAIL_PROVIDER,
  type EmailProvider,
} from '../notifications/email-provider.interface.js';
import { isValidEmailAddress } from '../notifications/template-renderer.js';
import { buildCustomerInvoicePdf } from './customer-invoice-pdf.util.js';
import type {
  CreateArInvoiceDto,
  CreateArNoteDto,
  RejectArInvoiceDto,
} from './dto/ar.dto.js';

@Injectable()
export class ArInvoicesService {
  private readonly logger = new Logger(ArInvoicesService.name);

  constructor(
    private readonly prisma: PrismaService,
    @Optional() @Inject(EMAIL_PROVIDER) private readonly emailProvider?: EmailProvider,
  ) {}

  async listInvoices(customerId?: string, status?: ArInvoiceStatus) {
    return this.prisma.arInvoice.findMany({
      where: {
        ...(customerId ? { customerId } : {}),
        ...(status ? { status } : {}),
      },
      include: {
        customer: { select: { id: true, code: true, name: true } },
        job: { select: { id: true, jobNo: true } },
        currency: { select: { id: true, code: true, symbol: true } },
        baseCurrency: { select: { id: true, code: true, symbol: true } },
        lines: { orderBy: { lineNumber: 'asc' } },
        allocations: {
          where: {
            status: ArAllocationStatus.ACTIVE,
            receipt: { status: ArReceiptStatus.POSTED },
          },
          select: { allocatedAmount: true },
        },
      },
      orderBy: [{ invoiceDate: 'desc' }, { createdAt: 'desc' }],
    });
  }

  async getInvoiceById(id: string) {
    const inv = await this.prisma.arInvoice.findUnique({
      where: { id },
      include: {
        customer: { select: { id: true, code: true, name: true } },
        job: { select: { id: true, jobNo: true } },
        currency: { select: { id: true, code: true, symbol: true } },
        lines: {
          include: {
            chargeCode: { select: { id: true, code: true, name: true } },
            revenueAccount: { select: { id: true, accountCode: true, name: true } },
            taxType: { select: { id: true, code: true, percentage: true } },
          },
          orderBy: { lineNumber: 'asc' },
        },
        allocations: {
          where: { status: ArAllocationStatus.ACTIVE },
          include: {
            receipt: {
              select: { id: true, receiptNumber: true, receiptDate: true, status: true },
            },
          },
        },
      },
    });
    if (!inv) {
      throw new NotFoundException(`AR invoice ${id} not found`);
    }
    return inv;
  }

  async getJobBillableCharges(jobId: string) {
    const job = await this.prisma.job.findUnique({
      where: { id: jobId },
      include: {
        customer: { select: { id: true, name: true, paymentTermsDays: true } },
        currency: { select: { id: true, code: true } },
        budgetLines: {
          where: {
            deletedAt: null,
            approvalStatus: JobBudgetLineApprovalStatus.APPROVED,
            budgetRevenue: { gt: new Prisma.Decimal(0) },
          },
          orderBy: { createdAt: 'asc' },
          include: {
            chargeCode: {
              select: { id: true, code: true, name: true, revenueAccountId: true },
            },
          },
        },
      },
    });
    if (!job) {
      throw new NotFoundException(`Job ${jobId} not found`);
    }
    return {
      jobId: job.id,
      jobNo: job.jobNo,
      customerId: job.customerId,
      customerName: job.customer.name,
      paymentTermsDays: job.customer.paymentTermsDays ?? 30,
      currencyId: job.currencyId,
      currencyCode: job.currency.code,
      exchangeRateSnapshot:
        job.exchangeRateSnapshot !== null &&
        job.exchangeRateSnapshot !== undefined
          ? job.exchangeRateSnapshot.toString()
          : null,
      quotationCarrierCharges:
        job.quotationCarrierCharges !== null &&
        job.quotationCarrierCharges !== undefined
          ? job.quotationCarrierCharges.toString()
          : null,
      charges: job.budgetLines.map((bl) => ({
        chargeCodeId: bl.chargeCodeId,
        chargeCode: bl.chargeCode.code,
        description: bl.chargeCode.name,
        revenueAccountId: bl.chargeCode.revenueAccountId,
        quantity: '1',
        unitPrice: String(Number(bl.budgetRevenue ?? 0)),
      })),
    };
  }

  async createDraft(
    dto: CreateArInvoiceDto,
    actorId: string,
    actorRoles?: string[],
  ) {
    return this.prisma.$transaction(async (tx) => {
      await this.assertNotSalesInvoiceMutation(tx, actorId, actorRoles);

      await tx.$executeRaw`
        SELECT id
        FROM accounting_configs
        WHERE is_active = true
        ORDER BY id ASC
        FOR SHARE
      `;

      const config = await tx.accountingConfig.findFirst({
        where: { isActive: true },
        orderBy: { createdAt: 'asc' },
      });
      if (!config) {
        throw new UnprocessableEntityException('No active accounting configuration found');
      }

      const customer = await tx.customer.findUnique({
        where: { id: dto.customerId },
        select: { id: true, name: true, paymentTermsDays: true },
      });
      if (!customer) {
        throw new NotFoundException(`Customer ${dto.customerId} not found`);
      }

      if (dto.jobId) {
        const job = await tx.job.findUnique({
          where: { id: dto.jobId },
          select: { id: true, customerId: true, isReadOnly: true, closureStatus: true },
        });
        if (!job) {
          throw new NotFoundException(`Job ${dto.jobId} not found`);
        }
        if (job.isReadOnly || job.closureStatus === 'CLOSED') {
          throw new ConflictException('Closed or read-only jobs cannot be billed');
        }
      }

      let txDecimalPlaces = 2;
      let baseDecimalPlaces = 3;
      if (typeof tx.currency?.findMany === 'function') {
        const currencyRows = await tx.currency.findMany({
          where: { id: { in: [dto.currencyId, config.baseCurrencyId] } },
          select: { id: true, code: true, decimalPlaces: true, isActive: true },
        });
        const currMap = new Map(currencyRows.map((c) => [c.id, c]));
        const txCurr = currMap.get(dto.currencyId);
        const baseCurr = currMap.get(config.baseCurrencyId);
        if (txCurr && !txCurr.isActive) {
          throw new BadRequestException(`Currency ${txCurr.code} is inactive`);
        }
        if (txCurr) txDecimalPlaces = txCurr.decimalPlaces;
        if (baseCurr) baseDecimalPlaces = baseCurr.decimalPlaces;
      }

      const isBaseCurrency = dto.currencyId === config.baseCurrencyId;
      let exchangeRateDec: Prisma.Decimal;
      if (isBaseCurrency) {
        if (dto.exchangeRate !== undefined && dto.exchangeRate.trim() !== '') {
          let parsedBaseRate: Prisma.Decimal;
          try {
            parsedBaseRate = new Prisma.Decimal(dto.exchangeRate);
          } catch {
            throw new BadRequestException('Invalid exchange rate format');
          }
          if (!parsedBaseRate.eq(1)) {
            throw new BadRequestException(
              'Base-currency AR invoice must have exchangeRate = 1',
            );
          }
        }
        exchangeRateDec = new Prisma.Decimal(1);
      } else {
        if (dto.exchangeRate === undefined || dto.exchangeRate.trim() === '') {
          throw new BadRequestException(
            'Exchange rate is required for foreign-currency AR invoices',
          );
        }
        try {
          exchangeRateDec = new Prisma.Decimal(dto.exchangeRate);
        } catch {
          throw new BadRequestException('Invalid exchange rate format');
        }
        if (!exchangeRateDec.isFinite() || exchangeRateDec.lte(0)) {
          throw new BadRequestException('Exchange rate must be greater than 0');
        }
      }

      const revenueAccountIds = Array.from(
        new Set(
          dto.lines
            .map((l) => l.revenueAccountId)
            .filter((id): id is string => Boolean(id)),
        ),
      );
      const revenueAccounts =
        revenueAccountIds.length > 0
          ? await tx.chartOfAccount.findMany({
              where: { id: { in: revenueAccountIds } },
              select: {
                id: true,
                accountCode: true,
                accountType: true,
                isActive: true,
                isPosting: true,
              },
            })
          : [];
      const revenueAccountMap = new Map(revenueAccounts.map((a) => [a.id, a]));

      const chargeCodeIds = Array.from(
        new Set(
          dto.lines
            .map((l) => l.chargeCodeId)
            .filter((id): id is string => Boolean(id)),
        ),
      );
      const chargeCodes =
        chargeCodeIds.length > 0
          ? await tx.chargeCode.findMany({
              where: { id: { in: chargeCodeIds } },
              select: {
                id: true,
                code: true,
                isActive: true,
                revenueAccount: {
                  select: {
                    id: true,
                    accountCode: true,
                    accountType: true,
                    isActive: true,
                    isPosting: true,
                  },
                },
              },
            })
          : [];
      const chargeCodeMap = new Map(chargeCodes.map((c) => [c.id, c]));

      const taxTypeIds = dto.lines
        .map((l) => l.taxTypeId)
        .filter((id): id is string => Boolean(id));
      const taxTypes =
        taxTypeIds.length > 0
          ? await tx.taxType.findMany({ where: { id: { in: taxTypeIds } } })
          : [];
      const taxMap = new Map(taxTypes.map((t) => [t.id, t]));

      let subtotalDec = new Prisma.Decimal(0);
      let totalTaxDec = new Prisma.Decimal(0);
      const preparedLines: Array<{
        lineNumber: number;
        chargeCodeId: string | null;
        revenueAccountId: string;
        jobId: string | null;
        description: string;
        quantity: Prisma.Decimal;
        unitPrice: Prisma.Decimal;
        taxTypeId: string | null;
        taxAccountId: string | null;
        lineSubtotal: Prisma.Decimal;
        taxAmount: Prisma.Decimal;
        lineTotal: Prisma.Decimal;
      }> = [];

      for (let idx = 0; idx < dto.lines.length; idx++) {
        const l = dto.lines[idx];
        if (!l.revenueAccountId) {
          throw new BadRequestException(
            `Line ${idx + 1}: revenueAccountId is required`,
          );
        }
        const revAccount = revenueAccountMap.get(l.revenueAccountId);
        if (!revAccount) {
          throw new BadRequestException(
            `Line ${idx + 1}: revenueAccountId ${l.revenueAccountId} not found`,
          );
        }
        if (!revAccount.isActive) {
          throw new BadRequestException(
            `Line ${idx + 1}: revenue GL account ${revAccount.accountCode} is inactive`,
          );
        }
        if (!revAccount.isPosting) {
          throw new BadRequestException(
            `Line ${idx + 1}: revenue GL account ${revAccount.accountCode} is not postable`,
          );
        }
        if (revAccount.accountType !== AccountType.REVENUE) {
          throw new BadRequestException(
            `Line ${idx + 1}: GL account ${revAccount.accountCode} must have account type REVENUE`,
          );
        }

        if (l.chargeCodeId) {
          const cc = chargeCodeMap.get(l.chargeCodeId);
          if (!cc) {
            throw new BadRequestException(
              `Line ${idx + 1}: chargeCodeId ${l.chargeCodeId} not found`,
            );
          }
          if (!cc.isActive) {
            throw new BadRequestException(
              `Line ${idx + 1}: charge code ${cc.code} is inactive`,
            );
          }
          if (cc.revenueAccount) {
            if (
              !cc.revenueAccount.isActive ||
              !cc.revenueAccount.isPosting ||
              cc.revenueAccount.accountType !== AccountType.REVENUE
            ) {
              throw new BadRequestException(
                `Line ${idx + 1}: charge code ${cc.code} has an invalid or inactive revenue GL mapping`,
              );
            }
          }
        }

        if (l.taxTypeId) {
          const tt = taxMap.get(l.taxTypeId);
          if (!tt) {
            throw new BadRequestException(
              `Line ${idx + 1}: taxTypeId ${l.taxTypeId} not found`,
            );
          }
          if (!tt.isActive) {
            throw new BadRequestException(
              `Line ${idx + 1}: tax type ${tt.code} is inactive`,
            );
          }
        }

        const qtyDec = new Prisma.Decimal(l.quantity);
        const priceDec = new Prisma.Decimal(l.unitPrice);
        if (
          !qtyDec.isFinite() ||
          qtyDec.lte(0) ||
          !priceDec.isFinite() ||
          priceDec.lt(0)
        ) {
          throw new BadRequestException(
            `Invalid quantity or unit price on line ${idx + 1}`,
          );
        }
        const lineSubDec = qtyDec
          .mul(priceDec)
          .toDecimalPlaces(txDecimalPlaces, Prisma.Decimal.ROUND_HALF_UP);
        const taxType = l.taxTypeId ? taxMap.get(l.taxTypeId) : null;
        const pctDec = taxType
          ? new Prisma.Decimal(taxType.percentage)
          : new Prisma.Decimal(0);
        const lineTaxDec = lineSubDec
          .mul(pctDec)
          .div(100)
          .toDecimalPlaces(txDecimalPlaces, Prisma.Decimal.ROUND_HALF_UP);
        const taxAccId = l.taxAccountId ?? taxType?.ledgerAccountId ?? null;
        if (lineTaxDec.gt(0) && !taxAccId) {
          throw new BadRequestException(
            `Line ${idx + 1}: taxAccountId is required when taxAmount > 0`,
          );
        }
        const lineTotDec = lineSubDec.add(lineTaxDec);
        subtotalDec = subtotalDec.add(lineSubDec);
        totalTaxDec = totalTaxDec.add(lineTaxDec);

        preparedLines.push({
          lineNumber: idx + 1,
          chargeCodeId: l.chargeCodeId ?? null,
          revenueAccountId: l.revenueAccountId,
          jobId: l.jobId ?? dto.jobId ?? null,
          description: l.description,
          quantity: qtyDec,
          unitPrice: priceDec,
          taxTypeId: l.taxTypeId ?? null,
          taxAccountId: taxAccId,
          lineSubtotal: lineSubDec,
          taxAmount: lineTaxDec,
          lineTotal: lineTotDec,
        });
      }

      const totalAmountDec = subtotalDec.add(totalTaxDec);
      const subtotalBaseDec = subtotalDec
        .mul(exchangeRateDec)
        .toDecimalPlaces(baseDecimalPlaces, Prisma.Decimal.ROUND_HALF_UP);
      const taxBaseDec = totalTaxDec
        .mul(exchangeRateDec)
        .toDecimalPlaces(baseDecimalPlaces, Prisma.Decimal.ROUND_HALF_UP);
      const totalBaseDec = totalAmountDec
        .mul(exchangeRateDec)
        .toDecimalPlaces(baseDecimalPlaces, Prisma.Decimal.ROUND_HALF_UP);
      const invDate = new Date(dto.invoiceDate);
      const termsDays = dto.paymentTermsDays ?? customer.paymentTermsDays ?? 30;
      const dueDate = dto.dueDate
        ? new Date(dto.dueDate)
        : new Date(invDate.getTime() + termsDays * 86400000);

      const created = await tx.arInvoice.create({
        data: {
          jobId: dto.jobId ?? null,
          customerId: dto.customerId,
          currencyId: dto.currencyId,
          baseCurrencyId: config.baseCurrencyId,
          exchangeRate: exchangeRateDec,
          invoiceDate: invDate,
          dueDate,
          paymentTermsDays: termsDays,
          subtotalAmount: subtotalDec,
          taxAmount: totalTaxDec,
          totalAmount: totalAmountDec,
          subtotalBase: subtotalBaseDec,
          taxBase: taxBaseDec,
          totalBase: totalBaseDec,
          status: ArInvoiceStatus.DRAFT,
          notes: dto.notes ?? null,
          createdById: actorId,
          lines: { create: preparedLines },
        },
        include: {
          customer: { select: { id: true, code: true, name: true } },
          job: { select: { id: true, jobNo: true } },
          currency: { select: { id: true, code: true, symbol: true } },
          lines: true,
        },
      });

      await tx.auditLog.create({
        data: {
          userId: actorId,
          module: 'AR_INVOICES',
          action: 'AR_INVOICE_CREATED',
          description: `Created draft AR invoice ${created.id} for ${customer.name} (${totalAmountDec.toFixed(txDecimalPlaces)})`,
        },
      });

      return created;
    });
  }

  async submitInvoice(id: string, actorId: string) {
    return this.prisma.$transaction(async (tx) => {
      const inv = await tx.arInvoice.findUnique({ where: { id } });
      if (!inv) {
        throw new NotFoundException(`AR invoice ${id} not found`);
      }
      if (inv.status !== ArInvoiceStatus.DRAFT && inv.status !== ArInvoiceStatus.REJECTED) {
        throw new ConflictException(`Only DRAFT or REJECTED invoices can be submitted`);
      }

      const invoiceNumber =
        inv.invoiceNumber ??
        (await this.generateSequenceNumber(tx, 'INV', 'ar_invoices', 'invoice_number'));

      const updated = await tx.arInvoice.update({
        where: { id },
        data: {
          invoiceNumber,
          status: ArInvoiceStatus.PENDING_APPROVAL,
          submittedById: actorId,
          submittedAt: new Date(),
          rejectionReason: null,
        },
      });

      await tx.auditLog.create({
        data: {
          userId: actorId,
          module: 'AR_INVOICES',
          action: 'AR_INVOICE_SUBMITTED',
          description: `Submitted AR invoice ${invoiceNumber} for approval`,
        },
      });

      return updated;
    });
  }

  async approveInvoice(id: string, actorId: string) {
    return this.prisma.$transaction(async (tx) => {
      const inv = await tx.arInvoice.findUnique({ where: { id } });
      if (!inv) {
        throw new NotFoundException(`AR invoice ${id} not found`);
      }
      if (inv.status !== ArInvoiceStatus.PENDING_APPROVAL) {
        throw new ConflictException(`Only PENDING_APPROVAL invoices can be approved`);
      }

      const updated = await tx.arInvoice.update({
        where: { id },
        data: {
          status: ArInvoiceStatus.APPROVED,
          approvedById: actorId,
          approvedAt: new Date(),
        },
      });

      await tx.auditLog.create({
        data: {
          userId: actorId,
          module: 'AR_INVOICES',
          action: 'AR_INVOICE_APPROVED',
          description: `Approved AR invoice ${inv.invoiceNumber ?? id}`,
        },
      });

      return updated;
    });
  }

  async rejectInvoice(id: string, dto: RejectArInvoiceDto, actorId: string) {
    return this.prisma.$transaction(async (tx) => {
      const inv = await tx.arInvoice.findUnique({ where: { id } });
      if (!inv) {
        throw new NotFoundException(`AR invoice ${id} not found`);
      }
      if (inv.status !== ArInvoiceStatus.PENDING_APPROVAL) {
        throw new ConflictException(`Only PENDING_APPROVAL invoices can be rejected`);
      }
      if (inv.createdById === actorId || inv.submittedById === actorId) {
        throw new ForbiddenException(
          'Creator or submitter cannot reject their own AR invoice',
        );
      }

      const updated = await tx.arInvoice.update({
        where: { id },
        data: {
          status: ArInvoiceStatus.REJECTED,
          rejectionReason: dto.reason,
        },
      });

      await tx.auditLog.create({
        data: {
          userId: actorId,
          module: 'AR_INVOICES',
          action: 'AR_INVOICE_REJECTED',
          description: `Rejected AR invoice ${inv.invoiceNumber ?? id}: ${dto.reason}`,
        },
      });

      return updated;
    });
  }

  async postInvoice(id: string, actorId: string) {
    return this.prisma.$transaction(async (tx) => {
      const inv = await tx.arInvoice.findUnique({
        where: { id },
        include: {
          customer: { select: { id: true, name: true } },
          lines: true,
        },
      });
      if (!inv) {
        throw new NotFoundException(`AR invoice ${id} not found`);
      }
      if (inv.status !== ArInvoiceStatus.APPROVED) {
        throw new ConflictException(`Only APPROVED invoices can be posted to GL`);
      }

      await tx.$executeRaw`
        SELECT id
        FROM accounting_configs
        WHERE is_active = true
        ORDER BY id ASC
        FOR SHARE
      `;

      const config = await tx.accountingConfig.findFirst({
        where: { isActive: true },
        orderBy: { createdAt: 'asc' },
      });
      if (!config?.arControlAccountId) {
        throw new UnprocessableEntityException(
          'Active accounting configuration is missing arControlAccountId',
        );
      }

      const period = await lockAndValidateOpenPeriodByDate(
        tx,
        inv.invoiceDate,
        'No open accounting period found for invoice date',
      );

      const rateDec = new Prisma.Decimal(inv.exchangeRate);
      let baseDecimalPlaces = 3;
      if (typeof tx.currency?.findUnique === 'function') {
        const baseCurr = await tx.currency.findUnique({
          where: { id: inv.baseCurrencyId },
          select: { decimalPlaces: true },
        });
        if (baseCurr) baseDecimalPlaces = baseCurr.decimalPlaces;
      }

      const journalLines: Array<{
        lineNumber: number;
        accountId: string;
        customerId?: string;
        jobId?: string | null;
        description: string;
        debitAmount: Prisma.Decimal;
        creditAmount: Prisma.Decimal;
        debitBase: Prisma.Decimal;
        creditBase: Prisma.Decimal;
      }> = [
        {
          lineNumber: 1,
          accountId: config.arControlAccountId,
          customerId: inv.customerId,
          jobId: inv.jobId,
          description: `AR Receivable — ${inv.customer.name} (${inv.invoiceNumber})`,
          debitAmount: inv.totalAmount,
          creditAmount: new Prisma.Decimal(0),
          debitBase: inv.totalBase,
          creditBase: new Prisma.Decimal(0),
        },
      ];

      let lineNo = 2;
      let sumCreditBase = new Prisma.Decimal(0);
      for (const l of inv.lines) {
        const subDec = new Prisma.Decimal(l.lineSubtotal);
        if (subDec.gt(0)) {
          const lineCreditBase = subDec
            .mul(rateDec)
            .toDecimalPlaces(baseDecimalPlaces, Prisma.Decimal.ROUND_HALF_UP);
          sumCreditBase = sumCreditBase.add(lineCreditBase);
          journalLines.push({
            lineNumber: lineNo++,
            accountId: l.revenueAccountId,
            customerId: inv.customerId,
            jobId: l.jobId ?? inv.jobId,
            description: l.description,
            debitAmount: new Prisma.Decimal(0),
            creditAmount: l.lineSubtotal,
            debitBase: new Prisma.Decimal(0),
            creditBase: lineCreditBase,
          });
        }
        const taxDec = new Prisma.Decimal(l.taxAmount);
        if (taxDec.gt(0) && l.taxAccountId) {
          const taxCreditBase = taxDec
            .mul(rateDec)
            .toDecimalPlaces(baseDecimalPlaces, Prisma.Decimal.ROUND_HALF_UP);
          sumCreditBase = sumCreditBase.add(taxCreditBase);
          journalLines.push({
            lineNumber: lineNo++,
            accountId: l.taxAccountId,
            customerId: inv.customerId,
            jobId: l.jobId ?? inv.jobId,
            description: `Output Tax — ${l.description}`,
            debitAmount: new Prisma.Decimal(0),
            creditAmount: l.taxAmount,
            debitBase: new Prisma.Decimal(0),
            creditBase: taxCreditBase,
          });
        }
      }

      const invTotalBaseDec = new Prisma.Decimal(inv.totalBase);
      const roundingDelta = invTotalBaseDec.sub(sumCreditBase);
      if (!roundingDelta.eq(0) && journalLines.length > 1) {
        const lastCreditLine = journalLines[journalLines.length - 1];
        lastCreditLine.creditBase = lastCreditLine.creditBase.add(roundingDelta);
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
          entryDate: inv.invoiceDate,
          postingDate: now,
          fiscalYearId: period.fiscalYearId,
          accountingPeriodId: period.id,
          sourceType: JournalSourceType.AR_INVOICE,
          sourceEntityId: inv.id,
          sourceReference: inv.invoiceNumber,
          currencyId: inv.currencyId,
          baseCurrencyId: inv.baseCurrencyId,
          exchangeRate: inv.exchangeRate,
          description: `AR Invoice ${inv.invoiceNumber} — ${inv.customer.name}`,
          status: JournalEntryStatus.DRAFT,
          totalDebitBase: inv.totalBase,
          totalCreditBase: inv.totalBase,
          createdById: actorId,
          lines: { create: journalLines },
        },
      });

      await tx.journalEntry.update({
        where: { id: journal.id },
        data: {
          status: JournalEntryStatus.POSTED,
          postedById: actorId,
          postedAt: now,
        },
      });

      const posted = await tx.arInvoice.update({
        where: { id: inv.id },
        data: {
          status: ArInvoiceStatus.POSTED,
          journalEntryId: journal.id,
          postingDate: now,
          postedById: actorId,
          postedAt: now,
        },
      });

      if (inv.jobId) {
        await tx.job.update({
          where: { id: inv.jobId },
          data: { arBillingStatus: JobArBillingStatus.FULLY_BILLED },
        });
      }

      await tx.auditLog.create({
        data: {
          userId: actorId,
          module: 'AR_INVOICES',
          action: 'AR_INVOICE_POSTED',
          description: `Posted AR invoice ${inv.invoiceNumber} (Journal ${entryNumber})`,
        },
      });

      return posted;
    });
  }

  async sendInvoice(id: string, actorId: string) {
    const txResult = await this.prisma.$transaction(async (tx) => {
      const inv = await tx.arInvoice.findUnique({
        where: { id },
        include: {
          customer: {
            select: {
              id: true,
              code: true,
              name: true,
              contactPerson: true,
              email: true,
              phone: true,
              billingAddress: true,
            },
          },
          currency: { select: { id: true, code: true } },
          createdBy: { select: { name: true } },
          lines: {
            orderBy: { lineNumber: 'asc' },
            include: { chargeCode: { select: { code: true, name: true } } },
          },
          allocations: {
            where: {
              status: ArAllocationStatus.ACTIVE,
              receipt: { status: ArReceiptStatus.POSTED },
            },
            select: { allocatedAmount: true },
          },
          job: {
            select: {
              jobNo: true,
              mode: true,
              originPort: { select: { code: true, name: true } },
              destinationPort: { select: { code: true, name: true } },
              carrierBookings: {
                orderBy: { createdAt: 'desc' },
                take: 1,
                select: { carrierBookingRef: true },
              },
              additionalCosts: {
                where: { vendorId: { not: null } },
                orderBy: { createdAt: 'asc' },
                take: 1,
                select: { vendor: { select: { name: true } } },
              },
              transports: {
                where: { vendorId: { not: null } },
                orderBy: { createdAt: 'asc' },
                take: 1,
                select: { vendor: { select: { name: true } } },
              },
              booking: {
                select: {
                  quotationVersion: {
                    select: {
                      quotation: {
                        select: {
                          enquiry: {
                            select: {
                              weight: true,
                              packageCount: true,
                            },
                          },
                        },
                      },
                    },
                  },
                },
              },
            },
          },
        },
      });
      if (!inv) {
        throw new NotFoundException(`AR invoice ${id} not found`);
      }
      if (inv.status !== ArInvoiceStatus.POSTED) {
        throw new ConflictException(`Only POSTED invoices can be marked SENT`);
      }

      const updated = await tx.arInvoice.update({
        where: { id },
        data: { status: ArInvoiceStatus.SENT, sentAt: new Date() },
      });

      await tx.auditLog.create({
        data: {
          userId: actorId,
          module: 'AR_INVOICES',
          action: 'AR_INVOICE_SENT',
          description: `Marked AR invoice ${inv.invoiceNumber ?? id} as SENT`,
        },
      });

      return { updated, inv };
    });

    const { updated, inv } = txResult;
    const recipientEmail = inv.customer?.email?.trim() ?? '';
    if (this.emailProvider && isValidEmailAddress(recipientEmail)) {
      try {
        const currencyCode = inv.currency?.code ?? 'USD';
        const totalNum = Number(inv.totalAmount ?? 0);
        const advanceNum = (inv.allocations ?? []).reduce(
          (s, a) => s + Number(a.allocatedAmount ?? 0),
          0,
        );
        const remainingNum = Math.max(0, totalNum - advanceNum);
        const enquiry = inv.job?.booking?.quotationVersion?.quotation?.enquiry;
        const originLabel = inv.job?.originPort
          ? `${inv.job.originPort.code} - ${inv.job.originPort.name}`
          : '-';
        const destLabel = inv.job?.destinationPort
          ? `${inv.job.destinationPort.code} - ${inv.job.destinationPort.name}`
          : '-';

        const pdfBuffer = buildCustomerInvoicePdf({
          invoiceNumber: inv.invoiceNumber ?? id,
          invoiceDate: inv.invoiceDate.toISOString().slice(0, 10),
          dueDate: inv.dueDate ? inv.dueDate.toISOString().slice(0, 10) : '',
          currencyCode,
          customerName: inv.customer?.name ?? 'Customer',
          customerAccountNo: inv.customer?.code ?? '',
          customerAddress: inv.customer?.billingAddress ?? '',
          contactPerson: inv.customer?.contactPerson ?? inv.customer?.name ?? '',
          customerEmail: recipientEmail,
          customerPhone: inv.customer?.phone ?? '',
          jobNo: inv.job?.jobNo ?? '-',
          carrierRefNo: inv.job?.carrierBookings?.[0]?.carrierBookingRef ?? '-',
          shipperName:
            inv.job?.additionalCosts?.[0]?.vendor?.name ??
            inv.job?.transports?.[0]?.vendor?.name ??
            '-',
          consigneeName: inv.customer?.name ?? '',
          originPort: originLabel,
          destinationPort: destLabel,
          mode: inv.job?.mode ?? '-',
          chargeableWeight: enquiry?.weight ? `${Number(enquiry.weight)} KG` : '-',
          packageCount: enquiry?.packageCount != null ? String(enquiry.packageCount) : '-',
          packageType: '-',
          executive: inv.createdBy?.name ?? '-',
          preparedBy: inv.createdBy?.name ?? '-',
          subtotal: Number(inv.subtotalAmount ?? 0).toFixed(2),
          taxTotal: Number(inv.taxAmount ?? 0).toFixed(2),
          grandTotal: totalNum.toFixed(2),
          advanceAmount: advanceNum > 0 ? advanceNum.toFixed(2) : '',
          remainingBalance: remainingNum.toFixed(2),
          lines: (inv.lines ?? []).map((l) => ({
            lineNumber: l.lineNumber,
            chargeCode: l.chargeCode?.code ?? '',
            description: l.description || l.chargeCode?.name || '',
            quantity: Number(l.quantity ?? 1).toString(),
            unitPrice: Number(l.unitPrice ?? 0).toFixed(2),
            taxAmount: Number(l.taxAmount ?? 0).toFixed(2),
            lineTotal: Number(l.lineTotal ?? 0).toFixed(2),
          })),
        });

        const invoiceNo = inv.invoiceNumber ?? id;
        const recipientName = inv.customer?.contactPerson ?? inv.customer?.name ?? 'Customer';
        const res = await this.emailProvider.sendEmail({
          to: recipientEmail,
          recipientName,
          subject: `Customer Invoice ${invoiceNo} - ${inv.customer?.name ?? 'Apex Global Logistics'}`,
          body: [
            `Dear ${recipientName},`,
            '',
            `Please find attached our invoice ${invoiceNo}${inv.job?.jobNo ? ` for Job ${inv.job.jobNo}` : ''}.`,
            '',
            `Total Amount: ${currencyCode} ${totalNum.toFixed(2)}`,
            ...(inv.dueDate ? [`Due Date: ${inv.dueDate.toISOString().slice(0, 10)}`] : []),
            '',
            'Please let us know if you have any questions.',
          ].join('\n'),
          idempotencyKey: `ar-invoice-send-${updated.id}`,
          attachments: [
            {
              filename: `${invoiceNo}.pdf`,
              contentType: 'application/pdf',
              content: pdfBuffer,
            },
          ],
        });

        if (res.status === 'FAILED') {
          this.logger.warn(
            `Invoice ${invoiceNo} marked SENT, but email delivery failed: ${res.errorMessage ?? 'unknown error'}`,
          );
        }
      } catch (err) {
        const msg = err instanceof Error ? err.message : String(err);
        this.logger.warn(
          `Invoice ${inv.invoiceNumber ?? id} marked SENT, but email/PDF dispatch failed: ${msg}`,
        );
      }
    }

    return updated;
  }

  async listNotes(customerId?: string) {
    return this.prisma.arCreditDebitNote.findMany({
      where: customerId ? { customerId } : undefined,
      include: {
        customer: { select: { id: true, name: true } },
        invoice: { select: { id: true, invoiceNumber: true } },
        currency: { select: { id: true, code: true } },
        glAccount: { select: { id: true, accountCode: true, name: true } },
      },
      orderBy: [{ noteDate: 'desc' }, { createdAt: 'desc' }],
    });
  }

  async createNote(dto: CreateArNoteDto, actorId: string) {
    const amount = Number(dto.amount);
    if (!Number.isFinite(amount) || amount <= 0) {
      throw new BadRequestException('Note amount must be greater than 0');
    }

    return this.prisma.$transaction(async (tx) => {
      const inv = await tx.arInvoice.findUnique({ where: { id: dto.invoiceId } });
      if (!inv) {
        throw new NotFoundException(`AR invoice ${dto.invoiceId} not found`);
      }
      if (inv.status !== ArInvoiceStatus.POSTED && inv.status !== ArInvoiceStatus.SENT) {
        throw new ConflictException('Credit/Debit notes require a POSTED or SENT invoice');
      }

      const prefix = dto.noteType === ArNoteType.CREDIT_NOTE ? 'CRN' : 'DBN';
      const noteNumber = await this.generateSequenceNumber(
        tx,
        prefix,
        'ar_credit_debit_notes',
        'note_number',
      );
      const rate = Number(inv.exchangeRate);

      const note = await tx.arCreditDebitNote.create({
        data: {
          noteNumber,
          noteType: dto.noteType,
          invoiceId: inv.id,
          customerId: inv.customerId,
          currencyId: inv.currencyId,
          baseCurrencyId: inv.baseCurrencyId,
          exchangeRate: inv.exchangeRate,
          noteDate: new Date(dto.noteDate),
          amount: new Prisma.Decimal(amount),
          amountBase: new Prisma.Decimal((amount * rate).toFixed(6)),
          glAccountId: dto.glAccountId,
          reason: dto.reason,
          status: 'DRAFT',
          createdById: actorId,
        },
      });

      await tx.auditLog.create({
        data: {
          userId: actorId,
          module: 'AR_NOTES',
          action: 'AR_NOTE_CREATED',
          description: `Created ${dto.noteType} ${noteNumber} (${amount})`,
        },
      });

      return note;
    });
  }

  async postNote(noteId: string, actorId: string) {
    return this.prisma.$transaction(async (tx) => {
      const note = await tx.arCreditDebitNote.findUnique({
        where: { id: noteId },
        include: { customer: { select: { id: true, name: true } } },
      });
      if (!note) {
        throw new NotFoundException(`Note ${noteId} not found`);
      }
      if (note.status === 'POSTED') {
        throw new ConflictException('Note is already posted');
      }

      await tx.$executeRaw`
        SELECT id
        FROM accounting_configs
        WHERE is_active = true
        ORDER BY id ASC
        FOR SHARE
      `;

      const config = await tx.accountingConfig.findFirst({
        where: { isActive: true },
        orderBy: { createdAt: 'asc' },
      });
      if (!config?.arControlAccountId) {
        throw new UnprocessableEntityException('Missing arControlAccountId');
      }

      const period = await lockAndValidateOpenPeriodByDate(
        tx,
        note.noteDate,
        'No open accounting period for note date',
      );

      const isCredit = note.noteType === ArNoteType.CREDIT_NOTE;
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
          entryDate: note.noteDate,
          postingDate: now,
          fiscalYearId: period.fiscalYearId,
          accountingPeriodId: period.id,
          sourceType: JournalSourceType.AR_INVOICE,
          sourceEntityId: note.id,
          sourceReference: note.noteNumber,
          currencyId: note.currencyId,
          baseCurrencyId: note.baseCurrencyId,
          exchangeRate: note.exchangeRate,
          description: `${note.noteType} ${note.noteNumber} — ${note.customer.name}`,
          status: JournalEntryStatus.DRAFT,
          totalDebitBase: note.amountBase,
          totalCreditBase: note.amountBase,
          createdById: actorId,
          lines: {
            create: [
              {
                lineNumber: 1,
                accountId: isCredit ? note.glAccountId : config.arControlAccountId,
                customerId: note.customerId,
                description: note.reason,
                debitAmount: note.amount,
                creditAmount: new Prisma.Decimal(0),
                debitBase: note.amountBase,
                creditBase: new Prisma.Decimal(0),
              },
              {
                lineNumber: 2,
                accountId: isCredit ? config.arControlAccountId : note.glAccountId,
                customerId: note.customerId,
                description: note.reason,
                debitAmount: new Prisma.Decimal(0),
                creditAmount: note.amount,
                debitBase: new Prisma.Decimal(0),
                creditBase: note.amountBase,
              },
            ],
          },
        },
      });

      await tx.journalEntry.update({
        where: { id: journal.id },
        data: { status: JournalEntryStatus.POSTED, postedById: actorId, postedAt: now },
      });

      return tx.arCreditDebitNote.update({
        where: { id: note.id },
        data: {
          status: 'POSTED',
          journalEntryId: journal.id,
          postedById: actorId,
          postedAt: now,
        },
      });
    });
  }

  async getReceivableAgeing() {
    const invoices = await this.prisma.arInvoice.findMany({
      where: { status: { in: [ArInvoiceStatus.POSTED, ArInvoiceStatus.SENT] } },
      include: {
        customer: { select: { id: true, name: true } },
        currency: { select: { code: true } },
        allocations: {
          where: {
            status: ArAllocationStatus.ACTIVE,
            receipt: { status: ArReceiptStatus.POSTED },
          },
          select: { allocatedAmount: true },
        },
      },
    });

    const todayMs = Date.now();
    return invoices
      .map((inv) => {
        const total = Number(inv.totalAmount);
        const paid = inv.allocations.reduce((s, a) => s + Number(a.allocatedAmount), 0);
        const outstanding = Math.max(0, Number((total - paid).toFixed(2)));
        const dueMs = inv.dueDate ? inv.dueDate.getTime() : inv.invoiceDate.getTime();
        const daysOverdue = Math.max(0, Math.floor((todayMs - dueMs) / 86400000));
        const bucket =
          daysOverdue === 0
            ? 'Current'
            : daysOverdue <= 30
              ? '1-30 Days'
              : daysOverdue <= 60
                ? '31-60 Days'
                : daysOverdue <= 90
                  ? '61-90 Days'
                  : '90+ Days';
        return {
          invoiceId: inv.id,
          invoiceNumber: inv.invoiceNumber,
          customerId: inv.customerId,
          customerName: inv.customer.name,
          currencyCode: inv.currency.code,
          invoiceDate: inv.invoiceDate,
          dueDate: inv.dueDate,
          totalAmount: total,
          paidAmount: paid,
          outstandingAmount: outstanding,
          daysOverdue,
          bucket,
        };
      })
      .filter((r) => r.outstandingAmount > 0);
  }

  private async generateSequenceNumber(
    tx: Prisma.TransactionClient,
    prefix: string,
    table: 'ar_invoices' | 'ar_credit_debit_notes' | 'journal_entries',
    column: 'invoice_number' | 'note_number' | 'entry_number',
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

  private async assertNotSalesInvoiceMutation(
    tx: Prisma.TransactionClient,
    actorId: string,
    actorRoles?: string[],
  ): Promise<void> {
    const roleNames = new Set<string>(
      (actorRoles ?? []).map((r) => r.trim().toLowerCase()),
    );

    if (typeof tx.user?.findUnique === 'function') {
      const user = await tx.user.findUnique({
        where: { id: actorId },
        select: {
          isActive: true,
          userRoles: {
            select: {
              role: { select: { name: true } },
            },
          },
        },
      });
      if (user && !user.isActive) {
        throw new ForbiddenException('Access denied');
      }
      for (const ur of user?.userRoles ?? []) {
        if (ur.role?.name) {
          roleNames.add(ur.role.name.trim().toLowerCase());
        }
      }
    }

    if (roleNames.has('sales / customer service')) {
      throw new ForbiddenException(
        'Sales / Customer Service users are not permitted to create or change customer invoice amounts',
      );
    }
  }
}
