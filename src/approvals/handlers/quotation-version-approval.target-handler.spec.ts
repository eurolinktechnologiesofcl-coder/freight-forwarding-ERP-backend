import {
  ConflictException,
  ForbiddenException,
  UnprocessableEntityException,
} from '@nestjs/common';
import {
  ApprovalEntityType,
  type ApprovalRequest,
  ApprovalStepStatus,
  EnquiryStatus,
  Prisma,
  QuotationStatus,
  QuotationVersionStatus,
} from '@prisma/client';
import { vi } from 'vitest';
import { QuotationVersionApprovalTargetHandler } from './quotation-version-approval.target-handler.js';

describe('QuotationVersionApprovalTargetHandler Unit', () => {
  const actorId = '11111111-1111-4111-8111-111111111111';
  const approverId = '99999999-9999-4999-8999-999999999999';
  const quotationId = '22222222-2222-4222-8222-222222222222';
  const versionId = '33333333-3333-4333-8333-333333333333';
  const enquiryId = '44444444-4444-4444-8444-444444444444';
  const currencyId = '55555555-5555-4555-8555-555555555555';
  const chargeCodeId = '66666666-6666-4666-8666-666666666666';

  let handler: QuotationVersionApprovalTargetHandler;
  let txMock: {
    $queryRaw: ReturnType<typeof vi.fn>;
    currency: { findFirst: ReturnType<typeof vi.fn> };
    quotationVersion: {
      findUnique: ReturnType<typeof vi.fn>;
      update: ReturnType<typeof vi.fn>;
    };
    quotation: { update: ReturnType<typeof vi.fn> };
    quotationLine: { findMany: ReturnType<typeof vi.fn> };
    approvalRequestStep: { findUnique: ReturnType<typeof vi.fn> };
    auditLog: { create: ReturnType<typeof vi.fn> };
  };

  beforeEach(() => {
    handler = new QuotationVersionApprovalTargetHandler();
    txMock = {
      $queryRaw: vi.fn(),
      currency: { findFirst: vi.fn().mockResolvedValue(null) },
      quotationVersion: {
        findUnique: vi.fn().mockResolvedValue({
          id: versionId,
          quotationId,
          costingVersionId: null,
          documentTemplateId: null,
          currencyId,
          costingVersion: null,
          quotation: { enquiryId, customerId: null },
          lines: [{ chargeCodeId, taxTypeId: null }],
        }),
        update: vi.fn().mockResolvedValue({
          id: versionId,
          quotationId,
          quotation: {
            approvedVersionId: null,
            status: QuotationStatus.PENDING_APPROVAL,
          },
        }),
      },
      quotation: { update: vi.fn().mockResolvedValue({ id: quotationId }) },
      quotationLine: {
        findMany: vi.fn().mockResolvedValue([
          {
            lineNo: 1,
            quantity: new Prisma.Decimal(1),
            unitPrice: new Prisma.Decimal(100),
            taxAmount: new Prisma.Decimal(0),
            lineTotal: new Prisma.Decimal(100),
          },
        ]),
      },
      approvalRequestStep: { findUnique: vi.fn() },
      auditLog: { create: vi.fn().mockResolvedValue({ id: 'audit-1' }) },
    };
  });

  function mockSubmissionLocks(overrides?: {
    currentVersionId?: string;
    status?: QuotationVersionStatus;
    isLocked?: boolean;
  }) {
    txMock.$queryRaw
      .mockResolvedValueOnce([{ id: 'cfg-1', base_currency_id: currencyId }])
      .mockResolvedValueOnce([
        { id: enquiryId, status: EnquiryStatus.OPEN, customer_id: null },
      ])
      .mockResolvedValueOnce([
        { id: currencyId, decimal_places: 3, is_active: true },
      ])
      .mockResolvedValueOnce([{ id: chargeCodeId, is_active: true }])
      .mockResolvedValueOnce([
        {
          id: quotationId,
          quotation_no: 'QUO-1',
          enquiry_id: enquiryId,
          customer_id: null,
          current_version_id: overrides?.currentVersionId ?? versionId,
          approved_version_id: null,
          status: QuotationStatus.DRAFT,
        },
      ])
      .mockResolvedValueOnce([
        {
          id: versionId,
          quotation_id: quotationId,
          version_no: 1,
          costing_version_id: null,
          document_template_id: null,
          currency_id: currencyId,
          exchange_rate_snapshot: '1',
          subtotal: '100',
          tax_total: '0',
          total_amount: '100',
          valid_until: new Date('2026-12-31'),
          status: overrides?.status ?? QuotationVersionStatus.DRAFT,
          is_locked: overrides?.isLocked ?? false,
          created_by_id: actorId,
        },
      ]);
  }

  it('rejects non-current or locked QuotationVersion on submission', async () => {
    mockSubmissionLocks({
      currentVersionId: '99999999-9999-4999-8999-999999999999',
    });
    await expect(
      handler.lockAndValidateForSubmission(
        txMock as unknown as Prisma.TransactionClient,
        versionId,
        actorId,
      ),
    ).rejects.toThrow(ConflictException);

    mockSubmissionLocks({ isLocked: true });
    await expect(
      handler.lockAndValidateForSubmission(
        txMock as unknown as Prisma.TransactionClient,
        versionId,
        actorId,
      ),
    ).rejects.toThrow(ConflictException);
  });

  it('fails closed in onRequestSubmitted when policy defines minMarginPercent', async () => {
    await expect(
      handler.onRequestSubmitted(
        txMock as unknown as Prisma.TransactionClient,
        {
          entityType: ApprovalEntityType.QUOTATION_VERSION,
          targetId: versionId,
          createdById: actorId,
          currencyId,
          baseCurrencyId: currencyId,
          transactionAmount: new Prisma.Decimal(100),
          baseAmount: new Prisma.Decimal(100),
          workflowPolicySnapshot: null,
        },
        {
          id: 'req-1',
          policyId: 'pol-1',
          policyCodeSnapshot: 'Q-MARGIN-POL',
          minMarginPercentSnapshot: new Prisma.Decimal(15),
          requestedById: actorId,
        } as unknown as ApprovalRequest,
      ),
    ).rejects.toThrow(UnprocessableEntityException);
  });

  it('enforces maker-checker and updates QuotationVersion and Quotation on approval and rejection', async () => {
    expect(() =>
      handler.validateMakerChecker(
        actorId,
        {
          entityType: ApprovalEntityType.QUOTATION_VERSION,
          targetId: versionId,
          createdById: actorId,
          currencyId,
          baseCurrencyId: currencyId,
          transactionAmount: new Prisma.Decimal(100),
          baseAmount: new Prisma.Decimal(100),
          workflowPolicySnapshot: null,
        },
        { requestedById: actorId } as ApprovalRequest,
      ),
    ).toThrow(ForbiddenException);

    txMock.approvalRequestStep.findUnique.mockResolvedValueOnce({
      status: ApprovalStepStatus.APPROVED,
      actedById: approverId,
      actedAt: new Date('2026-12-05T00:00:00.000Z'),
    });

    await handler.onRequestApproved(
      txMock as unknown as Prisma.TransactionClient,
      {
        entityType: ApprovalEntityType.QUOTATION_VERSION,
        targetId: versionId,
        createdById: actorId,
        currencyId,
        baseCurrencyId: currencyId,
        transactionAmount: new Prisma.Decimal(100),
        baseAmount: new Prisma.Decimal(100),
        workflowPolicySnapshot: null,
      },
      { id: 'req-1', totalSteps: 1 } as ApprovalRequest,
    );
    expect(txMock.quotationVersion.update).toHaveBeenCalledWith(
      expect.objectContaining({
        where: { id: versionId },
        data: expect.objectContaining({
          status: QuotationVersionStatus.APPROVED,
          isLocked: true,
          approvedById: approverId,
        }),
      }),
    );
    expect(txMock.quotation.update).toHaveBeenCalledWith(
      expect.objectContaining({
        where: { id: quotationId },
        data: expect.objectContaining({
          approvedVersionId: versionId,
          status: QuotationStatus.APPROVED,
        }),
      }),
    );

    txMock.approvalRequestStep.findUnique.mockResolvedValueOnce({
      actedById: approverId,
      actedAt: new Date('2026-12-05T00:00:00.000Z'),
    });
    await handler.onRequestRejected(
      txMock as unknown as Prisma.TransactionClient,
      {
        entityType: ApprovalEntityType.QUOTATION_VERSION,
        targetId: versionId,
        createdById: actorId,
        currencyId,
        baseCurrencyId: currencyId,
        transactionAmount: new Prisma.Decimal(100),
        baseAmount: new Prisma.Decimal(100),
        workflowPolicySnapshot: null,
      },
      { id: 'req-1', currentStep: 1, requestedById: actorId } as ApprovalRequest,
      'Pricing rejected',
    );
    expect(txMock.quotationVersion.update).toHaveBeenCalledWith(
      expect.objectContaining({
        where: { id: versionId },
        data: expect.objectContaining({
          status: QuotationVersionStatus.REJECTED,
          isLocked: true,
        }),
      }),
    );
  });

  it('rejects approval decision when parent Quotation is in terminal status', async () => {
    txMock.$queryRaw
      .mockResolvedValueOnce([{ id: 'cfg-1', base_currency_id: currencyId }])
      .mockResolvedValueOnce([
        { id: enquiryId, status: EnquiryStatus.OPEN, customer_id: null },
      ])
      .mockResolvedValueOnce([
        { id: currencyId, decimal_places: 3, is_active: true },
      ])
      .mockResolvedValueOnce([{ id: chargeCodeId, is_active: true }])
      .mockResolvedValueOnce([
        {
          id: quotationId,
          quotation_no: 'QUO-1',
          enquiry_id: enquiryId,
          customer_id: null,
          current_version_id: versionId,
          approved_version_id: null,
          status: QuotationStatus.LOST,
        },
      ])
      .mockResolvedValueOnce([
        {
          id: versionId,
          quotation_id: quotationId,
          version_no: 1,
          costing_version_id: null,
          document_template_id: null,
          currency_id: currencyId,
          exchange_rate_snapshot: '1',
          subtotal: '100',
          tax_total: '0',
          total_amount: '100',
          valid_until: new Date('2026-12-31'),
          status: QuotationVersionStatus.PENDING_APPROVAL,
          is_locked: true,
          created_by_id: actorId,
        },
      ]);

    await expect(
      handler.lockTargetForDecision(
        txMock as unknown as Prisma.TransactionClient,
        versionId,
      ),
    ).rejects.toThrow(ConflictException);
  });
});
