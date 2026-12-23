import {
  ConflictException,
  Injectable,
  NotFoundException,
  UnprocessableEntityException,
} from '@nestjs/common';
import {
  AccountType,
  ApBillStatus,
  ApprovalEntityType,
  type ApprovalRequest,
  ApprovalStepStatus,
  JobClosureStatus,
  Prisma,
} from '@prisma/client';
import type {
  ApprovalTargetContext,
  ApprovalTargetHandler,
} from '../approval-target-handler.interface.js';
import { lockAndValidateJobBudgetAllocations } from '../../ap-bills/ap-job-budget-allocation.util.js';

interface LockedAccountingConfigRow {
  id: string;
  base_currency_id: string;
}

interface LockedApBillRow {
  id: string;
  vendor_id: string;
  currency_id: string;
  base_currency_id: string;
  exchange_rate: Prisma.Decimal | string;
  invoice_date: Date;
  due_date: Date | null;
  job_id: string | null;
  subtotal_amount: Prisma.Decimal | string;
  tax_amount: Prisma.Decimal | string;
  total_amount: Prisma.Decimal | string;
  subtotal_base: Prisma.Decimal | string;
  tax_base: Prisma.Decimal | string;
  rounding_base: Prisma.Decimal | string;
  total_base: Prisma.Decimal | string;
  status: ApBillStatus;
  created_by_id: string;
}

interface LockedApBillLineRow {
  id: string;
  job_id: string | null;
  job_budget_line_id: string | null;
  expense_account_id: string;
  tax_account_id: string | null;
  line_amount: Prisma.Decimal | string;
  tax_amount: Prisma.Decimal | string;
  line_base: Prisma.Decimal | string;
  tax_base: Prisma.Decimal | string;
}

interface LockedAccountRow {
  id: string;
  account_type: AccountType;
  is_posting: boolean;
  is_active: boolean;
}

@Injectable()
export class ApBillApprovalTargetHandler implements ApprovalTargetHandler {
  readonly entityType = ApprovalEntityType.AP_BILL;

  async lockAndValidateForSubmission(
    tx: Prisma.TransactionClient,
    targetId: string,
    _actorId: string,
  ): Promise<ApprovalTargetContext> {
    // 1. accounting_configs (FOR SHARE)
    const cfgRows = await tx.$queryRaw<LockedAccountingConfigRow[]>`
      SELECT id, base_currency_id
      FROM accounting_configs
      WHERE is_active = true
      ORDER BY id ASC
      FOR SHARE
    `;
    if (cfgRows.length === 0) {
      throw new UnprocessableEntityException(
        'No active accounting configuration found',
      );
    }
    const activeConfig = cfgRows[0];

    // Non-locking discovery of vendor_id and job_ids for canonical lock ordering:
    // accounting_configs -> jobs (ASC) -> vendors -> ap_bills -> ap_bill_lines (ASC) -> chart_of_accounts (ASC)
    const preRead = await tx.apBill.findUnique({
      where: { id: targetId },
      select: {
        id: true,
        vendorId: true,
        jobId: true,
        lines: { select: { jobId: true } },
      },
    });
    if (!preRead) {
      throw new NotFoundException(`AP bill ${targetId} not found`);
    }

    // 2. jobs (ORDER BY id ASC FOR SHARE)
    const jobIds = Array.from(
      new Set(
        [
          preRead.jobId,
          ...preRead.lines.map((l) => l.jobId),
        ].filter((v): v is string => Boolean(v)),
      ),
    ).sort((a, b) => a.localeCompare(b));

    if (jobIds.length > 0) {
      const jobRows = await tx.$queryRaw<
        Array<{ id: string; is_read_only: boolean; closure_status: JobClosureStatus }>
      >`
        SELECT id, is_read_only, closure_status
        FROM jobs
        WHERE id = ANY(${jobIds}::uuid[])
        ORDER BY id ASC
        FOR SHARE
      `;
      if (jobRows.length !== jobIds.length) {
        throw new UnprocessableEntityException(
          'AP bill references one or more missing jobs',
        );
      }
      for (const job of jobRows) {
        if (job.is_read_only || job.closure_status === JobClosureStatus.CLOSED) {
          throw new ConflictException(
            `Job ${job.id} is closed or read-only`,
          );
        }
      }
    }

    // 3. vendors (FOR SHARE)
    const vendorRows = await tx.$queryRaw<Array<{ id: string; is_active: boolean }>>`
      SELECT id, is_active
      FROM vendors
      WHERE id = ${preRead.vendorId}::uuid
      FOR SHARE
    `;
    if (vendorRows.length === 0 || !vendorRows[0].is_active) {
      throw new UnprocessableEntityException(
        `Vendor ${preRead.vendorId} is missing or inactive`,
      );
    }

    // 4. ap_bills (FOR UPDATE)
    const billRows = await tx.$queryRaw<LockedApBillRow[]>`
      SELECT
        id,
        vendor_id,
        currency_id,
        base_currency_id,
        exchange_rate,
        invoice_date,
        due_date,
        job_id,
        subtotal_amount,
        tax_amount,
        total_amount,
        subtotal_base,
        tax_base,
        rounding_base,
        total_base,
        status,
        created_by_id
      FROM ap_bills
      WHERE id = ${targetId}::uuid
      FOR UPDATE
    `;
    if (billRows.length === 0) {
      throw new NotFoundException(`AP bill ${targetId} not found`);
    }
    const bill = billRows[0];

    if (bill.status !== ApBillStatus.DRAFT) {
      throw new ConflictException(
        `AP bill ${targetId} is in status ${bill.status}; only DRAFT bills can be submitted`,
      );
    }
    if (bill.base_currency_id !== activeConfig.base_currency_id) {
      throw new UnprocessableEntityException(
        'AP bill baseCurrencyId does not match active accounting configuration',
      );
    }

    const [txCur, baseCur] = await Promise.all([
      tx.currency.findUnique({
        where: { id: bill.currency_id },
        select: { id: true, isActive: true },
      }),
      tx.currency.findUnique({
        where: { id: bill.base_currency_id },
        select: { id: true, isActive: true },
      }),
    ]);
    if (!txCur?.isActive || !baseCur?.isActive) {
      throw new UnprocessableEntityException(
        'AP bill currency or base currency is inactive',
      );
    }

    // 5. ap_bill_lines (ORDER BY id ASC FOR SHARE)
    const lines = await tx.$queryRaw<LockedApBillLineRow[]>`
      SELECT
        id,
        job_id,
        job_budget_line_id,
        expense_account_id,
        tax_account_id,
        line_amount,
        tax_amount,
        line_base,
        tax_base
      FROM ap_bill_lines
      WHERE bill_id = ${bill.id}::uuid
      ORDER BY id ASC
      FOR SHARE
    `;
    if (lines.length === 0) {
      throw new UnprocessableEntityException(
        `AP bill ${targetId} must contain at least 1 line before submission`,
      );
    }

    let sumLineAmt = new Prisma.Decimal(0);
    let sumTaxAmt = new Prisma.Decimal(0);
    let sumLineBase = new Prisma.Decimal(0);
    let sumTaxBase = new Prisma.Decimal(0);
    const expenseAccountIds: string[] = [];
    const taxAccountIds: string[] = [];

    for (const l of lines) {
      if (bill.job_id && l.job_id && l.job_id !== bill.job_id) {
        throw new UnprocessableEntityException(
          'AP bill line job_id does not match header job_id',
        );
      }
      const lineAmt = new Prisma.Decimal(l.line_amount);
      const taxAmt = new Prisma.Decimal(l.tax_amount);
      sumLineAmt = sumLineAmt.add(lineAmt);
      sumTaxAmt = sumTaxAmt.add(taxAmt);
      sumLineBase = sumLineBase.add(new Prisma.Decimal(l.line_base));
      sumTaxBase = sumTaxBase.add(new Prisma.Decimal(l.tax_base));

      expenseAccountIds.push(l.expense_account_id);
      if (taxAmt.gt(0)) {
        if (!l.tax_account_id) {
          throw new UnprocessableEntityException(
            'AP bill line with positive taxAmount must reference taxAccountId',
          );
        }
        taxAccountIds.push(l.tax_account_id);
      }
    }

    const subtotalAmount = new Prisma.Decimal(bill.subtotal_amount);
    const taxAmount = new Prisma.Decimal(bill.tax_amount);
    const totalAmount = new Prisma.Decimal(bill.total_amount);
    const subtotalBase = new Prisma.Decimal(bill.subtotal_base);
    const taxBase = new Prisma.Decimal(bill.tax_base);
    const roundingBase = new Prisma.Decimal(bill.rounding_base);
    const totalBase = new Prisma.Decimal(bill.total_base);

    if (
      !sumLineAmt.eq(subtotalAmount) ||
      !sumTaxAmt.eq(taxAmount) ||
      !subtotalAmount.add(taxAmount).eq(totalAmount) ||
      !sumLineBase.eq(subtotalBase) ||
      !sumTaxBase.eq(taxBase) ||
      !subtotalBase.add(taxBase).add(roundingBase).eq(totalBase) ||
      totalAmount.lte(0) ||
      totalBase.lte(0)
    ) {
      throw new UnprocessableEntityException(
        `AP bill ${targetId} financial totals are inconsistent with its lines`,
      );
    }

    // 6. Validate and lock any linked JobBudgetLine allocations inside the submission transaction
    await lockAndValidateJobBudgetAllocations(tx, {
      vendorId: bill.vendor_id,
      currencyId: bill.currency_id,
      headerJobId: bill.job_id,
      lines: lines.map((l) => ({
        jobBudgetLineId: l.job_budget_line_id ?? null,
        jobId: l.job_id,
        lineAmount: new Prisma.Decimal(l.line_amount),
      })),
      excludeBillId: bill.id,
    });

    // 7. chart_of_accounts (ORDER BY id ASC FOR SHARE)
    const allAccountIds = Array.from(
      new Set([...expenseAccountIds, ...taxAccountIds]),
    ).sort((a, b) => a.localeCompare(b));
    const accounts = await tx.$queryRaw<LockedAccountRow[]>`
      SELECT id, account_type, is_posting, is_active
      FROM chart_of_accounts
      WHERE id = ANY(${allAccountIds}::uuid[])
      ORDER BY id ASC
      FOR SHARE
    `;
    const accountMap = new Map(accounts.map((a) => [a.id, a]));
    for (const id of expenseAccountIds) {
      const acc = accountMap.get(id);
      if (
        !acc ||
        !acc.is_active ||
        !acc.is_posting ||
        (acc.account_type !== AccountType.EXPENSE &&
          acc.account_type !== AccountType.ASSET)
      ) {
        throw new UnprocessableEntityException(
          `Expense account ${id} must be active, posting, and EXPENSE or ASSET`,
        );
      }
    }
    for (const id of taxAccountIds) {
      const acc = accountMap.get(id);
      if (
        !acc ||
        !acc.is_active ||
        !acc.is_posting ||
        (acc.account_type !== AccountType.ASSET &&
          acc.account_type !== AccountType.EXPENSE)
      ) {
        throw new UnprocessableEntityException(
          `Input tax account ${id} must be active, posting, and ASSET or EXPENSE`,
        );
      }
    }

    return {
      entityType: ApprovalEntityType.AP_BILL,
      targetId: bill.id,
      createdById: bill.created_by_id,
      currencyId: bill.currency_id,
      baseCurrencyId: bill.base_currency_id,
      transactionAmount: totalAmount,
      baseAmount: totalBase,
      workflowPolicySnapshot: null,
    };
  }

  async lockTargetForDecision(
    tx: Prisma.TransactionClient,
    targetId: string,
  ): Promise<ApprovalTargetContext> {
    const preRead = await tx.apBill.findUnique({
      where: { id: targetId },
      select: { id: true, vendorId: true },
    });
    if (!preRead) {
      throw new NotFoundException(`AP bill ${targetId} not found`);
    }

    await tx.$queryRaw`
      SELECT id
      FROM vendors
      WHERE id = ${preRead.vendorId}::uuid
      FOR SHARE
    `;

    const billRows = await tx.$queryRaw<LockedApBillRow[]>`
      SELECT
        id,
        vendor_id,
        currency_id,
        base_currency_id,
        exchange_rate,
        invoice_date,
        due_date,
        job_id,
        subtotal_amount,
        tax_amount,
        total_amount,
        subtotal_base,
        tax_base,
        rounding_base,
        total_base,
        status,
        created_by_id
      FROM ap_bills
      WHERE id = ${targetId}::uuid
      FOR UPDATE
    `;
    if (billRows.length === 0) {
      throw new NotFoundException(`AP bill ${targetId} not found`);
    }
    const bill = billRows[0];

    if (bill.status !== ApBillStatus.PENDING_APPROVAL) {
      throw new ConflictException(
        `AP bill ${targetId} is in status ${bill.status}, expected PENDING_APPROVAL`,
      );
    }

    return {
      entityType: ApprovalEntityType.AP_BILL,
      targetId: bill.id,
      createdById: bill.created_by_id,
      currencyId: bill.currency_id,
      baseCurrencyId: bill.base_currency_id,
      transactionAmount: new Prisma.Decimal(bill.total_amount),
      baseAmount: new Prisma.Decimal(bill.total_base),
      workflowPolicySnapshot: null,
    };
  }

  async onRequestSubmitted(
    tx: Prisma.TransactionClient,
    context: ApprovalTargetContext,
    request: ApprovalRequest,
  ): Promise<void> {
    const now = new Date();
    await tx.apBill.update({
      where: { id: context.targetId },
      data: {
        status: ApBillStatus.PENDING_APPROVAL,
        submittedById: request.requestedById,
        submittedAt: now,
      },
    });

    await tx.auditLog.create({
      data: {
        userId: request.requestedById,
        module: 'AP_BILLS',
        action: 'AP_BILL_SUBMITTED',
        description: JSON.stringify({
          apBillId: context.targetId,
          approvalRequestId: request.id,
          transactionAmount: context.transactionAmount.toFixed(6),
          baseAmount: context.baseAmount.toFixed(6),
          currencyId: context.currencyId,
          previousStatus: ApBillStatus.DRAFT,
          resultingStatus: ApBillStatus.PENDING_APPROVAL,
          timestamp: now.toISOString(),
        }),
      },
    });
  }

  async onRequestApproved(
    tx: Prisma.TransactionClient,
    context: ApprovalTargetContext,
    request: ApprovalRequest,
  ): Promise<void> {
    const finalStep = await tx.approvalRequestStep.findUnique({
      where: {
        approvalRequestId_stepOrder: {
          approvalRequestId: request.id,
          stepOrder: request.totalSteps,
        },
      },
      select: {
        id: true,
        status: true,
        actedById: true,
        actedAt: true,
      },
    });

    if (
      !finalStep ||
      finalStep.status !== ApprovalStepStatus.APPROVED ||
      !finalStep.actedById
    ) {
      throw new ConflictException(
        `Approval request ${request.id} final step is not APPROVED`,
      );
    }

    const approvedAt = finalStep.actedAt ?? new Date();
    await tx.apBill.update({
      where: { id: context.targetId },
      data: {
        status: ApBillStatus.APPROVED,
        approvedById: finalStep.actedById,
        approvedAt,
      },
    });

    await tx.auditLog.create({
      data: {
        userId: finalStep.actedById,
        module: 'AP_BILLS',
        action: 'AP_BILL_APPROVED',
        description: JSON.stringify({
          apBillId: context.targetId,
          approvalRequestId: request.id,
          approvedById: finalStep.actedById,
          previousStatus: ApBillStatus.PENDING_APPROVAL,
          resultingStatus: ApBillStatus.APPROVED,
          timestamp: approvedAt.toISOString(),
        }),
      },
    });
  }

  async onRequestRejected(
    tx: Prisma.TransactionClient,
    context: ApprovalTargetContext,
    request: ApprovalRequest,
    reason: string,
  ): Promise<void> {
    const rejectedStep = await tx.approvalRequestStep.findUnique({
      where: {
        approvalRequestId_stepOrder: {
          approvalRequestId: request.id,
          stepOrder: request.currentStep,
        },
      },
      select: { actedById: true, actedAt: true },
    });

    const actorId = rejectedStep?.actedById ?? request.requestedById;
    const now = rejectedStep?.actedAt ?? new Date();

    await tx.apBill.update({
      where: { id: context.targetId },
      data: {
        status: ApBillStatus.DRAFT,
        submittedById: null,
        submittedAt: null,
        approvedById: null,
        approvedAt: null,
      },
    });

    await tx.auditLog.create({
      data: {
        userId: actorId,
        module: 'AP_BILLS',
        action: 'AP_BILL_REJECTED_TO_DRAFT',
        description: JSON.stringify({
          apBillId: context.targetId,
          approvalRequestId: request.id,
          reason,
          previousStatus: ApBillStatus.PENDING_APPROVAL,
          resultingStatus: ApBillStatus.DRAFT,
          timestamp: now.toISOString(),
        }),
      },
    });
  }

  validateMakerChecker(
    _actorId: string,
    _context: ApprovalTargetContext,
    _request: ApprovalRequest,
  ): void {
    // Creator/submitter is permitted to approve, reject, or skip AP bill approval requests.
  }

  buildTargetCreateFields(
    targetId: string,
  ): Partial<Prisma.ApprovalRequestUncheckedCreateInput> {
    return { apBillId: targetId };
  }

  buildPendingTargetWhere(targetId: string): Prisma.ApprovalRequestWhereInput {
    return { apBillId: targetId };
  }
}
