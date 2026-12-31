import {
  BadRequestException,
  ConflictException,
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
  ArReceiptStatus,
  JobArSettlementStatus,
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
import { buildCustomerReceiptPdf } from './customer-receipt-pdf.util.js';
import type { CreateArReceiptDto } from './dto/ar.dto.js';

@Injectable()
export class ArReceiptsService {
  private readonly logger = new Logger(ArReceiptsService.name);

  constructor(
    private readonly prisma: PrismaService,
    @Optional() @Inject(EMAIL_PROVIDER) private readonly emailProvider?: EmailProvider,
  ) {}

  private async validateBankGlAccount(
    tx: Prisma.TransactionClient,
    bankGlAccountId: string,
  ): Promise<void> {
    const bankAccount = await tx.chartOfAccount.findUnique({
      where: { id: bankGlAccountId },
      select: { id: true, isActive: true, isPosting: true, accountType: true },
    });
    if (
      !bankAccount ||
      !bankAccount.isActive ||
      !bankAccount.isPosting ||
      bankAccount.accountType !== AccountType.ASSET
    ) {
      throw new BadRequestException(
        'Invalid, inactive, non-posting, or non-ASSET bank GL account',
      );
    }
  }

  async listReceipts(customerId?: string, status?: ArReceiptStatus) {
    return this.prisma.arReceipt.findMany({
      where: {
        ...(customerId ? { customerId } : {}),
        ...(status ? { status } : {}),
      },
      include: {
        customer: { select: { id: true, code: true, name: true } },
        currency: { select: { id: true, code: true, symbol: true } },
        bankGlAccount: { select: { id: true, accountCode: true, name: true } },
        allocations: {
          include: {
            invoice: {
              select: { id: true, invoiceNumber: true, totalAmount: true },
            },
          },
        },
      },
      orderBy: [{ receiptDate: 'desc' }, { createdAt: 'desc' }],
    });
  }

  async createReceipt(dto: CreateArReceiptDto, actorId: string) {
    const receiptAmount = Number(dto.amount);
    if (!Number.isFinite(receiptAmount) || receiptAmount <= 0) {
      throw new BadRequestException('Receipt amount must be greater than 0');
    }

    const totalAllocated = dto.allocations.reduce(
      (sum, a) => sum + Number(a.allocatedAmount),
      0,
    );
    if (totalAllocated <= 0 || Math.abs(totalAllocated - receiptAmount) > 0.01) {
      throw new BadRequestException(
        'Sum of invoice allocations must equal receipt amount',
      );
    }

    return this.prisma.$transaction(async (tx) => {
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
        select: { id: true, name: true },
      });
      if (!customer) {
        throw new NotFoundException(`Customer ${dto.customerId} not found`);
      }

      await this.validateBankGlAccount(tx, dto.bankGlAccountId);

      const exchangeRate = Number(dto.exchangeRate ?? '1');
      if (!Number.isFinite(exchangeRate) || exchangeRate <= 0) {
        throw new BadRequestException('Exchange rate must be greater than 0');
      }

      const invoiceIds = dto.allocations.map((a) => a.invoiceId);
      const invoices = await tx.arInvoice.findMany({
        where: { id: { in: invoiceIds } },
        include: {
          allocations: {
            where: { status: ArAllocationStatus.ACTIVE },
            select: { allocatedAmount: true },
          },
        },
      });
      const invMap = new Map(invoices.map((i) => [i.id, i]));

      for (const alloc of dto.allocations) {
        const inv = invMap.get(alloc.invoiceId);
        if (!inv) {
          throw new NotFoundException(`AR invoice ${alloc.invoiceId} not found`);
        }
        if (inv.customerId !== dto.customerId) {
          throw new BadRequestException(
            `AR invoice ${inv.invoiceNumber ?? inv.id} does not belong to this customer`,
          );
        }
        if (inv.currencyId !== dto.currencyId) {
          throw new BadRequestException(
            `AR invoice ${inv.invoiceNumber ?? inv.id} currency does not match receipt currency`,
          );
        }
        if (inv.status !== ArInvoiceStatus.POSTED && inv.status !== ArInvoiceStatus.SENT) {
          throw new ConflictException(
            `AR invoice ${inv.invoiceNumber ?? inv.id} must be POSTED or SENT before receipt allocation`,
          );
        }
        const alreadyAllocated = inv.allocations.reduce(
          (s, x) => s + Number(x.allocatedAmount),
          0,
        );
        const remaining = Number(inv.totalAmount) - alreadyAllocated;
        const allocAmt = Number(alloc.allocatedAmount);
        if (allocAmt <= 0 || allocAmt - remaining > 0.01) {
          throw new BadRequestException(
            `Allocation (${allocAmt}) exceeds remaining balance (${remaining.toFixed(2)}) for invoice ${inv.invoiceNumber ?? inv.id}`,
          );
        }
      }

      const receiptNumber = await this.generateSequenceNumber(
        tx,
        'RCT',
        'ar_receipts',
        'receipt_number',
      );
      const amountBase = Number((receiptAmount * exchangeRate).toFixed(6));

      const created = await tx.arReceipt.create({
        data: {
          receiptNumber,
          customerId: dto.customerId,
          currencyId: dto.currencyId,
          baseCurrencyId: config.baseCurrencyId,
          exchangeRate: new Prisma.Decimal(exchangeRate),
          receiptDate: new Date(dto.receiptDate),
          amount: new Prisma.Decimal(receiptAmount),
          amountBase: new Prisma.Decimal(amountBase),
          paymentMethod: dto.paymentMethod,
          referenceNo: dto.referenceNo ?? null,
          manualReceiptNo: dto.manualReceiptNo ?? null,
          checkNumber: dto.checkNumber ?? null,
          bankName: dto.bankName ?? null,
          bankGlAccountId: dto.bankGlAccountId,
          status: ArReceiptStatus.DRAFT,
          notes: dto.notes ?? null,
          createdById: actorId,
          allocations: {
            create: dto.allocations.map((a) => ({
              invoiceId: a.invoiceId,
              allocatedAmount: new Prisma.Decimal(a.allocatedAmount),
              allocatedBase: new Prisma.Decimal(
                (Number(a.allocatedAmount) * exchangeRate).toFixed(6),
              ),
              status: ArAllocationStatus.ACTIVE,
            })),
          },
        },
        include: {
          customer: { select: { id: true, code: true, name: true } },
          currency: { select: { id: true, code: true, symbol: true } },
          bankGlAccount: { select: { id: true, accountCode: true, name: true } },
          allocations: true,
        },
      });

      await tx.auditLog.create({
        data: {
          userId: actorId,
          module: 'AR_RECEIPTS',
          action: 'AR_RECEIPT_CREATED',
          description: `Created AR receipt ${receiptNumber} from ${customer.name} (${receiptAmount})`,
        },
      });

      return created;
    });
  }

  async postReceipt(id: string, actorId: string) {
    return this.prisma.$transaction(async (tx) => {
      const receipt = await tx.arReceipt.findUnique({
        where: { id },
        include: {
          customer: { select: { id: true, name: true } },
          allocations: {
            where: { status: ArAllocationStatus.ACTIVE },
            include: { invoice: { select: { id: true, jobId: true } } },
          },
        },
      });
      if (!receipt) {
        throw new NotFoundException(`AR receipt ${id} not found`);
      }
      if (receipt.status !== ArReceiptStatus.DRAFT) {
        throw new ConflictException(`Only DRAFT receipts can be posted`);
      }

      await this.validateBankGlAccount(tx, receipt.bankGlAccountId);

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
        receipt.receiptDate,
        'No open accounting period found for receipt date',
      );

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
          entryDate: receipt.receiptDate,
          postingDate: now,
          fiscalYearId: period.fiscalYearId,
          accountingPeriodId: period.id,
          sourceType: JournalSourceType.AR_RECEIPT,
          sourceEntityId: receipt.id,
          sourceReference: receipt.receiptNumber,
          currencyId: receipt.currencyId,
          baseCurrencyId: receipt.baseCurrencyId,
          exchangeRate: receipt.exchangeRate,
          description: `AR Receipt ${receipt.receiptNumber} from ${receipt.customer.name}`,
          status: JournalEntryStatus.DRAFT,
          totalDebitBase: receipt.amountBase,
          totalCreditBase: receipt.amountBase,
          createdById: actorId,
          lines: {
            create: [
              {
                lineNumber: 1,
                accountId: receipt.bankGlAccountId,
                description: `Customer receipt (${receipt.paymentMethod})`,
                debitAmount: receipt.amount,
                creditAmount: new Prisma.Decimal(0),
                debitBase: receipt.amountBase,
                creditBase: new Prisma.Decimal(0),
              },
              {
                lineNumber: 2,
                accountId: config.arControlAccountId,
                customerId: receipt.customerId,
                description: `Settle AR for ${receipt.customer.name}`,
                debitAmount: new Prisma.Decimal(0),
                creditAmount: receipt.amount,
                debitBase: new Prisma.Decimal(0),
                creditBase: receipt.amountBase,
              },
            ],
          },
        },
      });

      await tx.journalEntry.update({
        where: { id: journal.id },
        data: { status: JournalEntryStatus.POSTED, postedById: actorId, postedAt: now },
      });

      const posted = await tx.arReceipt.update({
        where: { id: receipt.id },
        data: {
          status: ArReceiptStatus.POSTED,
          journalEntryId: journal.id,
          postedById: actorId,
          postedAt: now,
        },
      });

      const affectedJobIds = Array.from(
        new Set(
          receipt.allocations
            .map((a) => a.invoice.jobId)
            .filter((jid): jid is string => Boolean(jid)),
        ),
      );
      for (const jobId of affectedJobIds) {
        await this.refreshJobArSettlementStatus(tx, jobId);
      }

      await tx.auditLog.create({
        data: {
          userId: actorId,
          module: 'AR_RECEIPTS',
          action: 'AR_RECEIPT_POSTED',
          description: `Posted AR receipt ${receipt.receiptNumber} (Journal ${entryNumber})`,
        },
      });

      return posted;
    });
  }

  private async refreshJobArSettlementStatus(
    tx: Prisma.TransactionClient,
    jobId: string,
  ) {
    const invoices = await tx.arInvoice.findMany({
      where: {
        jobId,
        status: { in: [ArInvoiceStatus.POSTED, ArInvoiceStatus.SENT] },
      },
      include: {
        allocations: {
          where: {
            status: ArAllocationStatus.ACTIVE,
            receipt: { status: ArReceiptStatus.POSTED },
          },
          select: { allocatedAmount: true },
        },
      },
    });
    if (invoices.length === 0) return;

    let totalBilled = 0;
    let totalSettled = 0;
    for (const inv of invoices) {
      totalBilled += Number(inv.totalAmount);
      totalSettled += inv.allocations.reduce(
        (s, a) => s + Number(a.allocatedAmount),
        0,
      );
    }

    let arSettlementStatus: JobArSettlementStatus = JobArSettlementStatus.UNPAID;
    if (totalSettled > 0 && totalSettled + 0.01 < totalBilled) {
      arSettlementStatus = JobArSettlementStatus.PARTIALLY_PAID;
    } else if (totalSettled + 0.01 >= totalBilled) {
      arSettlementStatus = JobArSettlementStatus.PAID;
    }

    await tx.job.update({
      where: { id: jobId },
      data: { arSettlementStatus },
    });
  }

  private async generateSequenceNumber(
    tx: Prisma.TransactionClient,
    prefix: string,
    table: 'ar_receipts' | 'journal_entries',
    column: 'receipt_number' | 'entry_number',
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

  private async loadReceiptForOutput(id: string) {
    const receipt = await this.prisma.arReceipt.findUnique({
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
        currency: { select: { id: true, code: true, symbol: true } },
        bankGlAccount: { select: { id: true, accountCode: true, name: true } },
        createdBy: { select: { id: true, name: true } },
        allocations: {
          include: {
            invoice: {
              select: {
                id: true,
                invoiceNumber: true,
                invoiceDate: true,
                totalAmount: true,
                job: { select: { jobNo: true } },
              },
            },
          },
        },
      },
    });
    if (!receipt) {
      throw new NotFoundException(`AR receipt ${id} not found`);
    }
    return receipt;
  }

  private buildReceiptPdfFromRecord(
    receipt: Awaited<ReturnType<ArReceiptsService['loadReceiptForOutput']>>,
  ): { receiptNo: string; buffer: Buffer } {
    const receiptNo = receipt.receiptNumber ?? `RCT-${receipt.id.slice(0, 8)}`;
    const currencyCode = receipt.currency?.code ?? 'USD';
    const bankAccountLabel = receipt.bankGlAccount
      ? `${receipt.bankGlAccount.accountCode} - ${receipt.bankGlAccount.name}`
      : '-';
    const buffer = buildCustomerReceiptPdf({
      receiptNumber: receiptNo,
      receiptDate: receipt.receiptDate.toISOString().slice(0, 10),
      status: receipt.status,
      paymentMethod: receipt.paymentMethod,
      referenceNo: receipt.referenceNo ?? undefined,
      manualReceiptNo: receipt.manualReceiptNo ?? undefined,
      checkNumber: receipt.checkNumber ?? undefined,
      bankName: receipt.bankName ?? undefined,
      currencyCode,
      totalAmount: Number(receipt.amount ?? 0).toFixed(2),
      bankAccountLabel,
      customerName: receipt.customer?.name ?? 'Customer',
      customerCode: receipt.customer?.code ?? undefined,
      customerAddress: receipt.customer?.billingAddress ?? undefined,
      contactPerson: receipt.customer?.contactPerson ?? undefined,
      customerEmail: receipt.customer?.email ?? undefined,
      customerPhone: receipt.customer?.phone ?? undefined,
      notes: receipt.notes ?? undefined,
      preparedBy: receipt.createdBy?.name ?? undefined,
      allocations: (receipt.allocations ?? []).map((a) => ({
        invoiceNumber: a.invoice?.invoiceNumber ?? a.invoiceId,
        jobNo: a.invoice?.job?.jobNo ?? '-',
        invoiceDate: a.invoice?.invoiceDate
          ? a.invoice.invoiceDate.toISOString().slice(0, 10)
          : '-',
        invoiceTotal: Number(a.invoice?.totalAmount ?? 0).toFixed(2),
        allocatedAmount: Number(a.allocatedAmount ?? 0).toFixed(2),
      })),
    });
    return { receiptNo, buffer };
  }

  async generateReceiptPdf(
    id: string,
  ): Promise<{ filename: string; buffer: Buffer }> {
    const receipt = await this.loadReceiptForOutput(id);
    const { receiptNo, buffer } = this.buildReceiptPdfFromRecord(receipt);
    const safeName = receiptNo.replace(/[^A-Za-z0-9_.-]/g, '_');
    return { filename: `${safeName}.pdf`, buffer };
  }

  async sendReceipt(id: string, actorId: string) {
    const receipt = await this.loadReceiptForOutput(id);
    if (receipt.status !== ArReceiptStatus.POSTED) {
      throw new ConflictException(
        `Only POSTED receipts can be sent to the customer`,
      );
    }

    const recipientEmail = receipt.customer?.email?.trim() ?? '';
    if (!isValidEmailAddress(recipientEmail)) {
      throw new BadRequestException(
        `Customer ${receipt.customer?.name ?? ''} does not have a valid email address`,
      );
    }

    const { receiptNo, buffer } = this.buildReceiptPdfFromRecord(receipt);
    const currencyCode = receipt.currency?.code ?? 'USD';
    const amountStr = Number(receipt.amount ?? 0).toFixed(2);
    const recipientName =
      receipt.customer?.contactPerson ?? receipt.customer?.name ?? 'Customer';

    if (this.emailProvider) {
      const res = await this.emailProvider.sendEmail({
        to: recipientEmail,
        recipientName,
        subject: `Payment Receipt ${receiptNo} - ${receipt.customer?.name ?? 'Apex Global Logistics'}`,
        body: [
          `Dear ${recipientName},`,
          '',
          `Thank you for your payment. Please find attached your official payment receipt ${receiptNo}.`,
          '',
          `Receipt Date: ${receipt.receiptDate.toISOString().slice(0, 10)}`,
          `Payment Method: ${receipt.paymentMethod}`,
          ...(receipt.manualReceiptNo
            ? [`Manual Receipt No: ${receipt.manualReceiptNo}`]
            : []),
          ...(receipt.checkNumber ? [`Check Number: ${receipt.checkNumber}`] : []),
          ...(receipt.bankName ? [`Bank Name: ${receipt.bankName}`] : []),
          ...(receipt.referenceNo ? [`Reference No: ${receipt.referenceNo}`] : []),
          `Amount Received: ${currencyCode} ${amountStr}`,
          '',
          'Please let us know if you have any questions.',
        ].join('\n'),
        idempotencyKey: `ar-receipt-send-${receipt.id}-${Date.now()}`,
        attachments: [
          {
            filename: `${receiptNo}.pdf`,
            contentType: 'application/pdf',
            content: buffer,
          },
        ],
      });

      if (res.status === 'FAILED') {
        this.logger.warn(
          `Receipt ${receiptNo} email delivery failed: ${res.errorMessage ?? 'unknown error'}`,
        );
        throw new BadRequestException(
          `Failed to email receipt ${receiptNo}: ${res.errorMessage ?? 'SMTP delivery error'}`,
        );
      }
    }

    await this.prisma.auditLog.create({
      data: {
        userId: actorId,
        module: 'AR_RECEIPTS',
        action: 'AR_RECEIPT_SENT',
        description: `Sent AR receipt ${receiptNo} to ${recipientEmail}`,
      },
    });

    return {
      id: receipt.id,
      receiptNumber: receiptNo,
      sentTo: recipientEmail,
      message: `Receipt ${receiptNo} sent to ${recipientEmail}.`,
    };
  }
}
