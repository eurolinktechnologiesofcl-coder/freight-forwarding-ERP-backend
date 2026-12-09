import {
  BadRequestException,
  ConflictException,
  Injectable,
  NotFoundException,
  UnprocessableEntityException,
} from '@nestjs/common';
import {
  AccountType,
  ApAllocationStatus,
  ApBillStatus,
  ApPaymentBatchItemStatus,
  ApPaymentBatchStatus,
  ApPaymentStatus,
  JobApSettlementStatus,
  JournalEntryStatus,
  JournalSourceType,
  Prisma,
} from '@prisma/client';
import { PrismaService } from '../database/prisma.service.js';
import { lockAndValidateOpenPeriodByDate } from '../accounting-periods/period-lock.util.js';
import type {
  CreateApPaymentBatchDto,
  CreateApPaymentDto,
  ReconcileVendorStatementDto,
} from './dto/ap-payment.dto.js';

@Injectable()
export class ApPaymentsService {
  constructor(private readonly prisma: PrismaService) {}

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

  async listPayments(vendorId?: string, status?: ApPaymentStatus) {
    return this.prisma.apPayment.findMany({
      where: {
        ...(vendorId ? { vendorId } : {}),
        ...(status ? { status } : {}),
      },
      include: {
        vendor: { select: { id: true, code: true, name: true } },
        currency: { select: { id: true, code: true, symbol: true } },
        bankGlAccount: { select: { id: true, accountCode: true, name: true } },
        allocations: {
          include: {
            bill: {
              select: {
                id: true,
                billNumber: true,
                vendorInvoiceNumber: true,
                totalAmount: true,
              },
            },
          },
        },
      },
      orderBy: [{ paymentDate: 'desc' }, { createdAt: 'desc' }],
    });
  }

  async getPaymentById(id: string) {
    const payment = await this.prisma.apPayment.findUnique({
      where: { id },
      include: {
        vendor: { select: { id: true, code: true, name: true } },
        currency: { select: { id: true, code: true, symbol: true } },
        bankGlAccount: { select: { id: true, accountCode: true, name: true } },
        allocations: {
          include: {
            bill: {
              select: {
                id: true,
                billNumber: true,
                vendorInvoiceNumber: true,
                totalAmount: true,
              },
            },
          },
        },
      },
    });
    if (!payment) {
      throw new NotFoundException(`AP payment ${id} not found`);
    }
    return payment;
  }

  async createPayment(dto: CreateApPaymentDto, actorId: string) {
    const paymentAmount = Number(dto.amount);
    if (!Number.isFinite(paymentAmount) || paymentAmount <= 0) {
      throw new BadRequestException('Payment amount must be greater than 0');
    }

    const totalAllocated = dto.allocations.reduce(
      (sum, a) => sum + Number(a.allocatedAmount),
      0,
    );
    if (totalAllocated <= 0 || Math.abs(totalAllocated - paymentAmount) > 0.01) {
      throw new BadRequestException(
        'Sum of bill allocations must equal payment amount',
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

      const vendor = await tx.vendor.findUnique({
        where: { id: dto.vendorId },
        select: { id: true, name: true },
      });
      if (!vendor) {
        throw new NotFoundException(`Vendor ${dto.vendorId} not found`);
      }

      await this.validateBankGlAccount(tx, dto.bankGlAccountId);

      const exchangeRate = Number(dto.exchangeRate ?? '1');
      if (!Number.isFinite(exchangeRate) || exchangeRate <= 0) {
        throw new BadRequestException('Exchange rate must be greater than 0');
      }

      const billIds = dto.allocations.map((a) => a.billId);
      const bills = await tx.apBill.findMany({
        where: { id: { in: billIds } },
        include: {
          allocations: {
            where: { status: ApAllocationStatus.ACTIVE },
            select: { allocatedAmount: true },
          },
        },
      });
      const billMap = new Map(bills.map((b) => [b.id, b]));

      for (const alloc of dto.allocations) {
        const bill = billMap.get(alloc.billId);
        if (!bill) {
          throw new NotFoundException(`AP bill ${alloc.billId} not found`);
        }
        if (bill.vendorId !== dto.vendorId) {
          throw new BadRequestException(
            `AP bill ${bill.billNumber ?? bill.id} does not belong to this vendor`,
          );
        }
        if (bill.currencyId !== dto.currencyId) {
          throw new BadRequestException(
            `AP bill ${bill.billNumber ?? bill.id} currency does not match payment currency`,
          );
        }
        if (bill.status !== ApBillStatus.POSTED) {
          throw new ConflictException(
            `AP bill ${bill.billNumber ?? bill.id} must be POSTED before payment`,
          );
        }
        const alreadyAllocated = bill.allocations.reduce(
          (sum, x) => sum + Number(x.allocatedAmount),
          0,
        );
        const remaining = Number(bill.totalAmount) - alreadyAllocated;
        const allocAmt = Number(alloc.allocatedAmount);
        if (allocAmt <= 0 || allocAmt - remaining > 0.01) {
          throw new BadRequestException(
            `Allocation (${allocAmt}) exceeds remaining balance (${remaining.toFixed(2)}) for bill ${bill.billNumber ?? bill.id}`,
          );
        }
      }

      const paymentNumber = await this.generateSequenceNumber(tx, 'APP', 'ap_payments', 'payment_number');
      const amountBase = Number((paymentAmount * exchangeRate).toFixed(6));

      const created = await tx.apPayment.create({
        data: {
          paymentNumber,
          vendorId: dto.vendorId,
          currencyId: dto.currencyId,
          baseCurrencyId: config.baseCurrencyId,
          exchangeRate: new Prisma.Decimal(exchangeRate),
          paymentDate: new Date(dto.paymentDate),
          amount: new Prisma.Decimal(paymentAmount),
          amountBase: new Prisma.Decimal(amountBase),
          paymentMethod: dto.paymentMethod,
          referenceNo: dto.referenceNo ?? null,
          bankGlAccountId: dto.bankGlAccountId,
          status: ApPaymentStatus.DRAFT,
          notes: dto.notes ?? null,
          createdById: actorId,
          allocations: {
            create: dto.allocations.map((a) => ({
              billId: a.billId,
              allocatedAmount: new Prisma.Decimal(a.allocatedAmount),
              status: ApAllocationStatus.ACTIVE,
            })),
          },
        },
        include: {
          vendor: { select: { id: true, code: true, name: true } },
          currency: { select: { id: true, code: true, symbol: true } },
          bankGlAccount: { select: { id: true, accountCode: true, name: true } },
          allocations: true,
        },
      });

      await tx.auditLog.create({
        data: {
          userId: actorId,
          module: 'AP_PAYMENTS',
          action: 'AP_PAYMENT_CREATED',
          description: `Created AP payment ${paymentNumber} for vendor ${vendor.name} (${paymentAmount})`,
        },
      });

      return created;
    });
  }

  async postPayment(id: string, actorId: string) {
    return this.prisma.$transaction(async (tx) => {
      return this.postPaymentInTx(tx, id, actorId);
    });
  }

  private async postPaymentInTx(
    tx: Prisma.TransactionClient,
    id: string,
    actorId: string,
  ) {
    const payment = await tx.apPayment.findUnique({
      where: { id },
      include: {
        vendor: { select: { id: true, name: true } },
        allocations: {
          where: { status: ApAllocationStatus.ACTIVE },
          include: {
            bill: { select: { id: true, jobId: true, exchangeRate: true } },
          },
        },
      },
    });
    if (!payment) {
      throw new NotFoundException(`AP payment ${id} not found`);
    }
    if (
      payment.status !== ApPaymentStatus.DRAFT &&
      payment.status !== ApPaymentStatus.PENDING_APPROVAL &&
      payment.status !== ApPaymentStatus.APPROVED
    ) {
      throw new ConflictException(
        `AP payment ${payment.paymentNumber ?? id} cannot be posted from status ${payment.status}`,
      );
    }

    await this.validateBankGlAccount(tx, payment.bankGlAccountId);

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
    if (!config?.apControlAccountId) {
      throw new UnprocessableEntityException(
        'Active accounting configuration is missing apControlAccountId',
      );
    }

    const period = await lockAndValidateOpenPeriodByDate(
      tx,
      payment.paymentDate,
      'No open accounting period found for payment date',
    );

    const entryNumber = await this.generateSequenceNumber(tx, 'JE', 'journal_entries', 'entry_number');
    const now = new Date();
    const journal = await tx.journalEntry.create({
      data: {
        entryNumber,
        entryDate: payment.paymentDate,
        postingDate: now,
        fiscalYearId: period.fiscalYearId,
        accountingPeriodId: period.id,
        sourceType: JournalSourceType.AP_PAYMENT,
        sourceEntityId: payment.id,
        sourceReference: payment.paymentNumber,
        currencyId: payment.currencyId,
        baseCurrencyId: payment.baseCurrencyId,
        exchangeRate: payment.exchangeRate,
        description: `AP Payment ${payment.paymentNumber ?? payment.id} to ${payment.vendor.name}`,
        status: JournalEntryStatus.DRAFT,
        totalDebitBase: payment.amountBase,
        totalCreditBase: payment.amountBase,
        createdById: actorId,
        lines: {
          create: [
            {
              lineNumber: 1,
              accountId: config.apControlAccountId,
              vendorId: payment.vendorId,
              description: `Settle AP for ${payment.vendor.name}`,
              debitAmount: payment.amount,
              creditAmount: new Prisma.Decimal(0),
              debitBase: payment.amountBase,
              creditBase: new Prisma.Decimal(0),
            },
            {
              lineNumber: 2,
              accountId: payment.bankGlAccountId,
              description: `Bank disbursement (${payment.paymentMethod})`,
              debitAmount: new Prisma.Decimal(0),
              creditAmount: payment.amount,
              debitBase: new Prisma.Decimal(0),
              creditBase: payment.amountBase,
            },
          ],
        },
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

    if (payment.status === ApPaymentStatus.DRAFT) {
      await tx.apPayment.update({
        where: { id: payment.id },
        data: {
          status: ApPaymentStatus.PENDING_APPROVAL,
          submittedById: actorId,
          submittedAt: now,
        },
      });
    }

    if (
      payment.status === ApPaymentStatus.DRAFT ||
      payment.status === ApPaymentStatus.PENDING_APPROVAL
    ) {
      await tx.apPayment.update({
        where: { id: payment.id },
        data: {
          status: ApPaymentStatus.APPROVED,
          approvedById: actorId,
          approvedAt: now,
        },
      });
    }

    for (const alloc of payment.allocations) {
      const allocAmt = Number(alloc.allocatedAmount);
      const billRate = Number(alloc.bill.exchangeRate ?? 1);
      const payRate = Number(payment.exchangeRate ?? 1);
      const allocatedBillBase = Number((allocAmt * billRate).toFixed(6));
      const allocatedPaymentBase = Number((allocAmt * payRate).toFixed(6));
      const rateFxBase = Number(
        (allocatedBillBase - allocatedPaymentBase).toFixed(6),
      );
      await tx.apPaymentAllocation.update({
        where: { id: alloc.id },
        data: {
          allocatedBillBase: new Prisma.Decimal(allocatedBillBase),
          allocatedPaymentBase: new Prisma.Decimal(allocatedPaymentBase),
          rateFxBase: new Prisma.Decimal(rateFxBase),
          allocationResidualBase: new Prisma.Decimal(0),
          fxGainLossBase: new Prisma.Decimal(rateFxBase),
        },
      });
    }

    const posted = await tx.apPayment.update({
      where: { id: payment.id },
      data: {
        status: ApPaymentStatus.POSTED,
        journalEntryId: journal.id,
        postedById: actorId,
        postedAt: now,
      },
      include: {
        vendor: { select: { id: true, code: true, name: true } },
        currency: { select: { id: true, code: true, symbol: true } },
        bankGlAccount: { select: { id: true, accountCode: true, name: true } },
        allocations: true,
      },
    });

    // Update Job AP settlement status for affected jobs
    const affectedJobIds = Array.from(
      new Set(
        payment.allocations
          .map((a) => a.bill.jobId)
          .filter((jid): jid is string => Boolean(jid)),
      ),
    );
    for (const jobId of affectedJobIds) {
      await this.refreshJobApSettlementStatus(tx, jobId);
    }

    await tx.auditLog.create({
      data: {
        userId: actorId,
        module: 'AP_PAYMENTS',
        action: 'AP_PAYMENT_POSTED',
        description: `Posted AP payment ${posted.paymentNumber ?? posted.id} (Journal ${entryNumber})`,
      },
    });

    return posted;
  }

  async listBatches() {
    return this.prisma.apPaymentBatch.findMany({
      include: {
        items: {
          include: {
            vendor: { select: { id: true, code: true, name: true } },
            currency: { select: { id: true, code: true, symbol: true } },
            bill: {
              select: {
                id: true,
                billNumber: true,
                vendorInvoiceNumber: true,
                totalAmount: true,
              },
            },
          },
        },
      },
      orderBy: [{ paymentDate: 'desc' }, { createdAt: 'desc' }],
    });
  }

  async createBatch(dto: CreateApPaymentBatchDto, actorId: string) {
    return this.prisma.$transaction(async (tx) => {
      await this.validateBankGlAccount(tx, dto.bankGlAccountId);

      const billIds = dto.items.map((i) => i.billId);
      const bills = await tx.apBill.findMany({
        where: { id: { in: billIds } },
      });
      const billMap = new Map(bills.map((b) => [b.id, b]));

      for (const item of dto.items) {
        const bill = billMap.get(item.billId);
        if (!bill) {
          throw new NotFoundException(`AP bill ${item.billId} not found`);
        }
        if (bill.status !== ApBillStatus.POSTED) {
          throw new ConflictException(
            `AP bill ${bill.billNumber ?? bill.id} must be POSTED to include in a payment batch`,
          );
        }
        if (Number(item.scheduledAmount) <= 0) {
          throw new BadRequestException('Scheduled amount must be greater than 0');
        }
      }

      const batchNumber = await this.generateSequenceNumber(
        tx,
        'APB',
        'ap_payment_batches',
        'batch_number',
      );

      const batch = await tx.apPaymentBatch.create({
        data: {
          batchNumber,
          paymentDate: new Date(dto.paymentDate),
          paymentMethod: dto.paymentMethod,
          status: ApPaymentBatchStatus.DRAFT,
          notes: dto.notes ?? null,
          createdById: actorId,
          items: {
            create: dto.items.map((i) => {
              const bill = billMap.get(i.billId)!;
              return {
                billId: bill.id,
                vendorId: bill.vendorId,
                currencyId: bill.currencyId,
                bankGlAccountId: dto.bankGlAccountId,
                paymentMethod: dto.paymentMethod,
                scheduledAmount: new Prisma.Decimal(i.scheduledAmount),
                itemStatus: ApPaymentBatchItemStatus.PENDING,
              };
            }),
          },
        },
        include: {
          items: {
            include: {
              vendor: { select: { id: true, code: true, name: true } },
              currency: { select: { id: true, code: true, symbol: true } },
              bill: {
                select: {
                  id: true,
                  billNumber: true,
                  vendorInvoiceNumber: true,
                  totalAmount: true,
                },
              },
            },
          },
        },
      });

      await tx.auditLog.create({
        data: {
          userId: actorId,
          module: 'AP_PAYMENTS',
          action: 'AP_PAYMENT_BATCH_CREATED',
          description: `Created AP payment batch ${batchNumber} with ${dto.items.length} item(s)`,
        },
      });

      return batch;
    });
  }

  async executeBatch(batchId: string, actorId: string) {
    return this.prisma.$transaction(async (tx) => {
      const batch = await tx.apPaymentBatch.findUnique({
        where: { id: batchId },
        include: { items: true },
      });
      if (!batch) {
        throw new NotFoundException(`AP payment batch ${batchId} not found`);
      }
      if (batch.status === ApPaymentBatchStatus.COMPLETED) {
        throw new ConflictException(`Batch ${batch.batchNumber} is already completed`);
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
      if (!config) {
        throw new UnprocessableEntityException('No active accounting configuration found');
      }

      for (const item of batch.items) {
        if (item.itemStatus === ApPaymentBatchItemStatus.POSTED) {
          continue;
        }
        const paymentNumber = await this.generateSequenceNumber(
          tx,
          'APP',
          'ap_payments',
          'payment_number',
        );
        const amount = Number(item.scheduledAmount);
        const createdPayment = await tx.apPayment.create({
          data: {
            paymentNumber,
            vendorId: item.vendorId,
            currencyId: item.currencyId,
            baseCurrencyId: config.baseCurrencyId,
            exchangeRate: new Prisma.Decimal(1),
            paymentDate: batch.paymentDate,
            amount: new Prisma.Decimal(amount),
            amountBase: new Prisma.Decimal(amount),
            paymentMethod: item.paymentMethod,
            bankGlAccountId: item.bankGlAccountId,
            batchId: batch.id,
            status: ApPaymentStatus.DRAFT,
            notes: `Generated from batch ${batch.batchNumber}`,
            createdById: actorId,
            allocations: {
              create: [
                {
                  billId: item.billId,
                  allocatedAmount: new Prisma.Decimal(amount),
                  status: ApAllocationStatus.ACTIVE,
                },
              ],
            },
          },
        });

        await this.postPaymentInTx(tx, createdPayment.id, actorId);

        await tx.apPaymentBatchItem.update({
          where: { id: item.id },
          data: {
            generatedPaymentId: createdPayment.id,
            itemStatus: ApPaymentBatchItemStatus.POSTED,
          },
        });
      }

      const completed = await tx.apPaymentBatch.update({
        where: { id: batch.id },
        data: {
          status: ApPaymentBatchStatus.COMPLETED,
          executedById: actorId,
          executedAt: new Date(),
        },
        include: {
          items: {
            include: {
              vendor: { select: { id: true, code: true, name: true } },
              currency: { select: { id: true, code: true, symbol: true } },
              bill: {
                select: {
                  id: true,
                  billNumber: true,
                  vendorInvoiceNumber: true,
                  totalAmount: true,
                },
              },
            },
          },
        },
      });

      await tx.auditLog.create({
        data: {
          userId: actorId,
          module: 'AP_PAYMENTS',
          action: 'AP_PAYMENT_BATCH_EXECUTED',
          description: `Executed AP payment batch ${batch.batchNumber}`,
        },
      });

      return completed;
    });
  }

  async getVendorStatement(vendorId: string) {
    const vendor = await this.prisma.vendor.findUnique({
      where: { id: vendorId },
      select: { id: true, code: true, name: true },
    });
    if (!vendor) {
      throw new NotFoundException(`Vendor ${vendorId} not found`);
    }

    const bills = await this.prisma.apBill.findMany({
      where: { vendorId, status: ApBillStatus.POSTED },
      include: {
        currency: { select: { id: true, code: true, symbol: true } },
        allocations: {
          where: {
            status: ApAllocationStatus.ACTIVE,
            payment: { status: ApPaymentStatus.POSTED },
          },
          select: { allocatedAmount: true },
        },
      },
      orderBy: { invoiceDate: 'asc' },
    });

    const payments = await this.prisma.apPayment.findMany({
      where: { vendorId, status: ApPaymentStatus.POSTED },
      include: { currency: { select: { id: true, code: true, symbol: true } } },
      orderBy: { paymentDate: 'asc' },
    });

    const billRows = bills.map((b) => {
      const totalAmount = Number(b.totalAmount);
      const allocatedAmount = b.allocations.reduce(
        (sum, a) => sum + Number(a.allocatedAmount),
        0,
      );
      const outstandingAmount = Math.max(0, totalAmount - allocatedAmount);
      return {
        billId: b.id,
        billNumber: b.billNumber,
        vendorInvoiceNumber: b.vendorInvoiceNumber,
        invoiceDate: b.invoiceDate,
        dueDate: b.dueDate,
        currencyCode: b.currency.code,
        totalAmount,
        allocatedAmount,
        outstandingAmount,
      };
    });

    const totalBilled = billRows.reduce((s, r) => s + r.totalAmount, 0);
    const totalPaid = payments.reduce((s, p) => s + Number(p.amount), 0);
    const totalOutstanding = billRows.reduce((s, r) => s + r.outstandingAmount, 0);

    return {
      vendor,
      bills: billRows,
      payments: payments.map((p) => ({
        paymentId: p.id,
        paymentNumber: p.paymentNumber,
        paymentDate: p.paymentDate,
        paymentMethod: p.paymentMethod,
        referenceNo: p.referenceNo,
        currencyCode: p.currency.code,
        amount: Number(p.amount),
      })),
      summary: {
        totalBilled,
        totalPaid,
        totalOutstanding,
      },
    };
  }

  async reconcileVendorStatement(
    vendorId: string,
    dto: ReconcileVendorStatementDto,
  ) {
    const statement = await this.getVendorStatement(vendorId);
    const systemBillsByInv = new Map(
      statement.bills.map((b) => [
        b.vendorInvoiceNumber.trim().toUpperCase(),
        b,
      ]),
    );

    const matched: Array<{
      vendorInvoiceNumber: string;
      statementAmount: number;
      systemAmount: number;
      billNumber: string | null;
    }> = [];
    const discrepancies: Array<{
      vendorInvoiceNumber: string;
      statementAmount: number;
      systemAmount: number;
      difference: number;
      billNumber: string | null;
    }> = [];
    const missingInSystem: Array<{
      vendorInvoiceNumber: string;
      statementAmount: number;
      invoiceDate?: string;
    }> = [];

    const seenKeys = new Set<string>();
    for (const line of dto.statementLines) {
      const key = line.vendorInvoiceNumber.trim().toUpperCase();
      seenKeys.add(key);
      const sysBill = systemBillsByInv.get(key);
      if (!sysBill) {
        missingInSystem.push({
          vendorInvoiceNumber: line.vendorInvoiceNumber,
          statementAmount: line.amount,
          invoiceDate: line.invoiceDate,
        });
        continue;
      }
      const diff = Number((line.amount - sysBill.totalAmount).toFixed(2));
      if (Math.abs(diff) <= 0.01) {
        matched.push({
          vendorInvoiceNumber: line.vendorInvoiceNumber,
          statementAmount: line.amount,
          systemAmount: sysBill.totalAmount,
          billNumber: sysBill.billNumber,
        });
      } else {
        discrepancies.push({
          vendorInvoiceNumber: line.vendorInvoiceNumber,
          statementAmount: line.amount,
          systemAmount: sysBill.totalAmount,
          difference: diff,
          billNumber: sysBill.billNumber,
        });
      }
    }

    const missingOnStatement = statement.bills
      .filter((b) => !seenKeys.has(b.vendorInvoiceNumber.trim().toUpperCase()))
      .map((b) => ({
        billNumber: b.billNumber,
        vendorInvoiceNumber: b.vendorInvoiceNumber,
        systemAmount: b.totalAmount,
        outstandingAmount: b.outstandingAmount,
      }));

    return {
      vendor: statement.vendor,
      matched,
      discrepancies,
      missingInSystem,
      missingOnStatement,
      summary: {
        matchedCount: matched.length,
        discrepancyCount: discrepancies.length,
        missingInSystemCount: missingInSystem.length,
        missingOnStatementCount: missingOnStatement.length,
      },
    };
  }

  private async refreshJobApSettlementStatus(
    tx: Prisma.TransactionClient,
    jobId: string,
  ) {
    const bills = await tx.apBill.findMany({
      where: { jobId, status: ApBillStatus.POSTED },
      include: {
        allocations: {
          where: {
            status: ApAllocationStatus.ACTIVE,
            payment: { status: ApPaymentStatus.POSTED },
          },
          select: { allocatedAmount: true },
        },
      },
    });
    if (bills.length === 0) return;

    let totalBilled = 0;
    let totalSettled = 0;
    for (const b of bills) {
      totalBilled += Number(b.totalAmount);
      totalSettled += b.allocations.reduce(
        (s, a) => s + Number(a.allocatedAmount),
        0,
      );
    }

    let apSettlementStatus: JobApSettlementStatus = JobApSettlementStatus.UNPAID;
    if (totalSettled > 0 && totalSettled + 0.01 < totalBilled) {
      apSettlementStatus = JobApSettlementStatus.PARTIALLY_PAID;
    } else if (totalSettled + 0.01 >= totalBilled) {
      apSettlementStatus = JobApSettlementStatus.PAID;
    }

    await tx.job.update({
      where: { id: jobId },
      data: { apSettlementStatus },
    });
  }

  private async generateSequenceNumber(
    tx: Prisma.TransactionClient,
    prefix: string,
    table: 'ap_payments' | 'ap_payment_batches' | 'journal_entries',
    column: 'payment_number' | 'batch_number' | 'entry_number',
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
