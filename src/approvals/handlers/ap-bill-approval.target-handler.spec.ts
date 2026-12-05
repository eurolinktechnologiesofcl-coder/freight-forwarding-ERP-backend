import {
  ConflictException,
  ForbiddenException,
  UnprocessableEntityException,
} from '@nestjs/common';
import {
  AccountType,
  ApBillStatus,
  ApprovalEntityType,
  type ApprovalRequest,
  ApprovalRequestStatus,
  ApprovalStepStatus,
  Prisma,
} from '@prisma/client';
import { vi } from 'vitest';
import { ApBillApprovalTargetHandler } from './ap-bill-approval.target-handler.js';

describe('ApBillApprovalTargetHandler (Unit)', () => {
  const billId = '11111111-1111-4111-8111-111111111111';
  const vendorId = '22222222-2222-4222-8222-222222222222';
  const currencyId = '33333333-3333-4333-8333-333333333333';
  const baseCurrencyId = '44444444-4444-4444-8444-444444444444';
  const expenseAccountId = '55555555-5555-4555-8555-555555555555';
  const creatorId = '66666666-6666-4666-8666-666666666666';
  const approverId = '77777777-7777-4777-8777-777777777777';
  const requestId = '88888888-8888-4888-8888-888888888888';

  const handler = new ApBillApprovalTargetHandler();

  function makeSubmissionTx(overrides?: {
    status?: ApBillStatus;
    lineCount?: number;
    headerTotal?: string;
  }) {
    const lineCount = overrides?.lineCount ?? 1;
    const totalAmt = overrides?.headerTotal ?? '100.00';
    return {
      $queryRaw: vi.fn().mockImplementation(async (strings: TemplateStringsArray) => {
        const sql = strings.join(' ');
        if (sql.includes('FROM accounting_configs')) {
          return [{ id: 'cfg-1', base_currency_id: baseCurrencyId }];
        }
        if (sql.includes('FROM vendors')) {
          return [{ id: vendorId, is_active: true }];
        }
        if (sql.includes('FROM ap_bills')) {
          return [
            {
              id: billId,
              vendor_id: vendorId,
              currency_id: currencyId,
              base_currency_id: baseCurrencyId,
              exchange_rate: new Prisma.Decimal('3.6700'),
              invoice_date: new Date('2026-01-10'),
              due_date: null,
              job_id: null,
              subtotal_amount: new Prisma.Decimal(totalAmt),
              tax_amount: new Prisma.Decimal('0'),
              total_amount: new Prisma.Decimal(totalAmt),
              subtotal_base: new Prisma.Decimal('367.00'),
              tax_base: new Prisma.Decimal('0'),
              rounding_base: new Prisma.Decimal('0'),
              total_base: new Prisma.Decimal('367.00'),
              status: overrides?.status ?? ApBillStatus.DRAFT,
              created_by_id: creatorId,
            },
          ];
        }
        if (sql.includes('FROM ap_bill_lines')) {
          if (lineCount === 0) return [];
          return [
            {
              id: 'line-1',
              job_id: null,
              expense_account_id: expenseAccountId,
              tax_account_id: null,
              line_amount: new Prisma.Decimal('100.00'),
              tax_amount: new Prisma.Decimal('0'),
              line_base: new Prisma.Decimal('367.00'),
              tax_base: new Prisma.Decimal('0'),
            },
          ];
        }
        if (sql.includes('FROM chart_of_accounts')) {
          return [
            {
              id: expenseAccountId,
              account_type: AccountType.EXPENSE,
              is_posting: true,
              is_active: true,
            },
          ];
        }
        return [];
      }),
      apBill: {
        findUnique: vi.fn().mockResolvedValue({
          id: billId,
          vendorId,
          jobId: null,
          lines: [],
        }),
      },
      currency: {
        findUnique: vi.fn().mockResolvedValue({ id: currencyId, isActive: true }),
      },
    } as unknown as Prisma.TransactionClient;
  }

  it('builds ApprovalTargetContext from persisted bill totals on valid DRAFT submission', async () => {
    const tx = makeSubmissionTx();
    const ctx = await handler.lockAndValidateForSubmission(tx, billId, creatorId);

    expect(ctx.entityType).toBe(ApprovalEntityType.AP_BILL);
    expect(ctx.targetId).toBe(billId);
    expect(ctx.createdById).toBe(creatorId);
    expect(ctx.transactionAmount.eq(new Prisma.Decimal('100.00'))).toBe(true);
    expect(ctx.baseAmount.eq(new Prisma.Decimal('367.00'))).toBe(true);
  });

  it('rejects non-DRAFT bill, empty bill, and inconsistent totals', async () => {
    await expect(
      handler.lockAndValidateForSubmission(
        makeSubmissionTx({ status: ApBillStatus.PENDING_APPROVAL }),
        billId,
        creatorId,
      ),
    ).rejects.toThrow(ConflictException);

    await expect(
      handler.lockAndValidateForSubmission(
        makeSubmissionTx({ lineCount: 0 }),
        billId,
        creatorId,
      ),
    ).rejects.toThrow(UnprocessableEntityException);

    await expect(
      handler.lockAndValidateForSubmission(
        makeSubmissionTx({ headerTotal: '200.00' }),
        billId,
        creatorId,
      ),
    ).rejects.toThrow(UnprocessableEntityException);
  });

  it('attributes final approver on onRequestApproved and returns bill to DRAFT on onRequestRejected', async () => {
    const updateMock = vi.fn().mockResolvedValue({});
    const auditMock = vi.fn().mockResolvedValue({});
    const approvedAt = new Date('2026-01-15T10:00:00Z');

    const txApprove = {
      approvalRequestStep: {
        findUnique: vi.fn().mockResolvedValue({
          id: 'step-2',
          status: ApprovalStepStatus.APPROVED,
          actedById: approverId,
          actedAt: approvedAt,
        }),
      },
      apBill: { update: updateMock },
      auditLog: { create: auditMock },
    } as unknown as Prisma.TransactionClient;

    const req = {
      id: requestId,
      entityType: ApprovalEntityType.AP_BILL,
      requestedById: creatorId,
      currentStep: 2,
      totalSteps: 2,
      status: ApprovalRequestStatus.APPROVED,
    } as ApprovalRequest;

    const ctx = {
      entityType: ApprovalEntityType.AP_BILL,
      targetId: billId,
      createdById: creatorId,
      currencyId,
      baseCurrencyId,
      transactionAmount: new Prisma.Decimal('100.00'),
      baseAmount: new Prisma.Decimal('367.00'),
      workflowPolicySnapshot: null,
    };

    await handler.onRequestApproved(txApprove, ctx, req);
    expect(updateMock).toHaveBeenCalledWith({
      where: { id: billId },
      data: {
        status: ApBillStatus.APPROVED,
        approvedById: approverId,
        approvedAt,
      },
    });
    expect(auditMock).toHaveBeenCalledTimes(1);

    // Rejection returns bill to DRAFT and clears submission fields
    const rejectUpdateMock = vi.fn().mockResolvedValue({});
    const rejectAuditMock = vi.fn().mockResolvedValue({});
    const txReject = {
      approvalRequestStep: {
        findUnique: vi.fn().mockResolvedValue({
          actedById: approverId,
          actedAt: approvedAt,
        }),
      },
      apBill: { update: rejectUpdateMock },
      auditLog: { create: rejectAuditMock },
    } as unknown as Prisma.TransactionClient;

    await handler.onRequestRejected(txReject, ctx, req, 'Incorrect amount');
    expect(rejectUpdateMock).toHaveBeenCalledWith({
      where: { id: billId },
      data: {
        status: ApBillStatus.DRAFT,
        submittedById: null,
        submittedAt: null,
        approvedById: null,
        approvedAt: null,
      },
    });
    expect(rejectAuditMock).toHaveBeenCalledTimes(1);
  });

  it('enforces maker-checker against bill creator and submitter', () => {
    const ctx = {
      entityType: ApprovalEntityType.AP_BILL,
      targetId: billId,
      createdById: creatorId,
      currencyId,
      baseCurrencyId,
      transactionAmount: new Prisma.Decimal('100.00'),
      baseAmount: new Prisma.Decimal('367.00'),
      workflowPolicySnapshot: null,
    };
    const req = { id: requestId, requestedById: creatorId } as ApprovalRequest;

    expect(() => handler.validateMakerChecker(creatorId, ctx, req)).toThrow(
      ForbiddenException,
    );
    expect(() =>
      handler.validateMakerChecker(approverId, ctx, req),
    ).not.toThrow();
  });
});
