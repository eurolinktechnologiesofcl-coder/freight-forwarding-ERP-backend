import {
  BadRequestException,
  ConflictException,
  ForbiddenException,
  Injectable,
  NotFoundException,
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
import type {
  CreateArInvoiceDto,
  CreateArNoteDto,
  RejectArInvoiceDto,
} from './dto/ar.dto.js';

@Injectable()
export class ArInvoicesService {
  constructor(private readonly prisma: PrismaService) {}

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

      const exchangeRate = Number(dto.exchangeRate ?? '1');
      if (!Number.isFinite(exchangeRate) || exchangeRate <= 0) {
        throw new BadRequestException('Exchange rate must be greater than 0');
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

      let subtotal = 0;
      let totalTax = 0;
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

        const qty = Number(l.quantity);
        const price = Number(l.unitPrice);
        if (!Number.isFinite(qty) || qty <= 0 || !Number.isFinite(price) || price < 0) {
          throw new BadRequestException(`Invalid quantity or unit price on line ${idx + 1}`);
        }
        const lineSub = Number((qty * price).toFixed(6));
        const taxType = l.taxTypeId ? taxMap.get(l.taxTypeId) : null;
        const pct = taxType ? Number(taxType.percentage) : 0;
        const lineTax = Number(((lineSub * pct) / 100).toFixed(6));
        const taxAccId = l.taxAccountId ?? taxType?.ledgerAccountId ?? null;
        if (lineTax > 0 && !taxAccId) {
          throw new BadRequestException(
            `Line ${idx + 1}: taxAccountId is required when taxAmount > 0`,
          );
        }
        const lineTot = Number((lineSub + lineTax).toFixed(6));
        subtotal += lineSub;
        totalTax += lineTax;

        preparedLines.push({
          lineNumber: idx + 1,
          chargeCodeId: l.chargeCodeId ?? null,
          revenueAccountId: l.revenueAccountId,
          jobId: l.jobId ?? dto.jobId ?? null,
          description: l.description,
          quantity: new Prisma.Decimal(qty),
          unitPrice: new Prisma.Decimal(price),
          taxTypeId: l.taxTypeId ?? null,
          taxAccountId: taxAccId,
          lineSubtotal: new Prisma.Decimal(lineSub),
          taxAmount: new Prisma.Decimal(lineTax),
          lineTotal: new Prisma.Decimal(lineTot),
        });
      }

      const totalAmount = Number((subtotal + totalTax).toFixed(6));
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
          exchangeRate: new Prisma.Decimal(exchangeRate),
          invoiceDate: invDate,
          dueDate,
          paymentTermsDays: termsDays,
          subtotalAmount: new Prisma.Decimal(subtotal),
          taxAmount: new Prisma.Decimal(totalTax),
          totalAmount: new Prisma.Decimal(totalAmount),
          subtotalBase: new Prisma.Decimal((subtotal * exchangeRate).toFixed(6)),
          taxBase: new Prisma.Decimal((totalTax * exchangeRate).toFixed(6)),
          totalBase: new Prisma.Decimal((totalAmount * exchangeRate).toFixed(6)),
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
          description: `Created draft AR invoice ${created.id} for ${customer.name} (${totalAmount})`,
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
      if (inv.createdById === actorId || inv.submittedById === actorId) {
        throw new ForbiddenException(
          'Creator or submitter cannot approve their own AR invoice',
        );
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

      const rate = Number(inv.exchangeRate);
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
      for (const l of inv.lines) {
        const sub = Number(l.lineSubtotal);
        if (sub > 0) {
          journalLines.push({
            lineNumber: lineNo++,
            accountId: l.revenueAccountId,
            customerId: inv.customerId,
            jobId: l.jobId ?? inv.jobId,
            description: l.description,
            debitAmount: new Prisma.Decimal(0),
            creditAmount: l.lineSubtotal,
            debitBase: new Prisma.Decimal(0),
            creditBase: new Prisma.Decimal((sub * rate).toFixed(6)),
          });
        }
        const tax = Number(l.taxAmount);
        if (tax > 0 && l.taxAccountId) {
          journalLines.push({
            lineNumber: lineNo++,
            accountId: l.taxAccountId,
            customerId: inv.customerId,
            jobId: l.jobId ?? inv.jobId,
            description: `Output Tax — ${l.description}`,
            debitAmount: new Prisma.Decimal(0),
            creditAmount: l.taxAmount,
            debitBase: new Prisma.Decimal(0),
            creditBase: new Prisma.Decimal((tax * rate).toFixed(6)),
          });
        }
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
    return this.prisma.$transaction(async (tx) => {
      const inv = await tx.arInvoice.findUnique({ where: { id } });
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

      return updated;
    });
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
