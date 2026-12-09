import {
  ConflictException,
  ForbiddenException,
  UnprocessableEntityException,
} from '@nestjs/common';
import {
  ApprovalEntityType,
  type ApprovalRequest,
  ApprovalStepStatus,
  CostingVersionStatus,
  EnquiryStatus,
  Prisma,
} from '@prisma/client';
import { vi } from 'vitest';
import { CostingVersionApprovalTargetHandler } from './costing-version-approval.target-handler.js';

describe('CostingVersionApprovalTargetHandler Unit', () => {
  const actorId = '11111111-1111-4111-8111-111111111111';
  const approverId = '99999999-9999-4999-8999-999999999999';
  const costingId = '22222222-2222-4222-8222-222222222222';
  const versionId = '33333333-3333-4333-8333-333333333333';
  const enquiryId = '44444444-4444-4444-8444-444444444444';
  const currencyId = '55555555-5555-4555-8555-555555555555';
  const chargeCodeId = '66666666-6666-4666-8666-666666666666';

  let handler: CostingVersionApprovalTargetHandler;
  let txMock: {
    $queryRaw: ReturnType<typeof vi.fn>;
    currency: { findFirst: ReturnType<typeof vi.fn> };
    costingVersion: {
      findUnique: ReturnType<typeof vi.fn>;
      update: ReturnType<typeof vi.fn>;
    };
    costingLine: { findMany: ReturnType<typeof vi.fn> };
    vendorRateResponse: { findFirst: ReturnType<typeof vi.fn> };
    approvalRequestStep: { findUnique: ReturnType<typeof vi.fn> };
    auditLog: { create: ReturnType<typeof vi.fn> };
  };

  beforeEach(() => {
    handler = new CostingVersionApprovalTargetHandler();
    txMock = {
      $queryRaw: vi.fn(),
      currency: { findFirst: vi.fn().mockResolvedValue(null) },
      costingVersion: {
        findUnique: vi.fn().mockResolvedValue({
          id: versionId,
          costingId,
          currencyId,
          costing: { enquiryId },
          lines: [{ chargeCodeId, vendorId: null, currencyId, vendorRateResponseLineId: null }],
        }),
        update: vi.fn().mockResolvedValue({ id: versionId }),
      },
      costingLine: {
        findMany: vi.fn().mockResolvedValue([
          {
            lineNo: 1,
            buyingRate: new Prisma.Decimal(100),
            margin: new Prisma.Decimal(20),
            sellingRate: new Prisma.Decimal(120),
            vendorRateResponseLineId: null,
          },
        ]),
      },
      vendorRateResponse: { findFirst: vi.fn() },
      approvalRequestStep: { findUnique: vi.fn() },
      auditLog: { create: vi.fn().mockResolvedValue({ id: 'audit-1' }) },
    };
  });

  function mockSubmissionLocks(overrides?: {
    currentVersionId?: string;
    status?: CostingVersionStatus;
    isLocked?: boolean;
  }) {
    txMock.$queryRaw
      .mockResolvedValueOnce([{ id: 'cfg-1', base_currency_id: currencyId }])
      .mockResolvedValueOnce([{ id: enquiryId, status: EnquiryStatus.OPEN }])
      .mockResolvedValueOnce([{ id: currencyId, decimal_places: 3, is_active: true }])
      .mockResolvedValueOnce([{ id: chargeCodeId, is_active: true }])
      .mockResolvedValueOnce([
        {
          id: costingId,
          costing_no: 'CST-1',
          enquiry_id: enquiryId,
          current_version_id: overrides?.currentVersionId ?? versionId,
        },
      ])
      .mockResolvedValueOnce([
        {
          id: versionId,
          costing_id: costingId,
          version_no: 1,
          currency_id: currencyId,
          exchange_rate_snapshot: '1',
          total_buying: '100',
          margin_amount: '20',
          margin_percent: '20',
          total_selling: '120',
          valid_until: new Date('2026-12-31'),
          status: overrides?.status ?? CostingVersionStatus.DRAFT,
          is_locked: overrides?.isLocked ?? false,
          created_by_id: actorId,
        },
      ]);
  }

  it('rejects non-current or locked CostingVersion on submission', async () => {
    mockSubmissionLocks({ currentVersionId: '99999999-9999-4999-8999-999999999999' });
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
          entityType: ApprovalEntityType.COSTING_VERSION,
          targetId: versionId,
          createdById: actorId,
          currencyId,
          baseCurrencyId: currencyId,
          transactionAmount: new Prisma.Decimal(120),
          baseAmount: new Prisma.Decimal(120),
          workflowPolicySnapshot: null,
        },
        {
          id: 'req-1',
          policyId: 'pol-1',
          policyCodeSnapshot: 'MARGIN-POL',
          minMarginPercentSnapshot: new Prisma.Decimal(10),
          requestedById: actorId,
        } as unknown as ApprovalRequest,
      ),
    ).rejects.toThrow(UnprocessableEntityException);
  });

  it('enforces maker-checker and updates CostingVersion on approval and rejection', async () => {
    expect(() =>
      handler.validateMakerChecker(
        actorId,
        {
          entityType: ApprovalEntityType.COSTING_VERSION,
          targetId: versionId,
          createdById: actorId,
          currencyId,
          baseCurrencyId: currencyId,
          transactionAmount: new Prisma.Decimal(120),
          baseAmount: new Prisma.Decimal(120),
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
        entityType: ApprovalEntityType.COSTING_VERSION,
        targetId: versionId,
        createdById: actorId,
        currencyId,
        baseCurrencyId: currencyId,
        transactionAmount: new Prisma.Decimal(120),
        baseAmount: new Prisma.Decimal(120),
        workflowPolicySnapshot: null,
      },
      { id: 'req-1', totalSteps: 1 } as ApprovalRequest,
    );
    expect(txMock.costingVersion.update).toHaveBeenCalledWith(
      expect.objectContaining({
        where: { id: versionId },
        data: expect.objectContaining({
          status: CostingVersionStatus.APPROVED,
          isLocked: true,
          approvedById: approverId,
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
        entityType: ApprovalEntityType.COSTING_VERSION,
        targetId: versionId,
        createdById: actorId,
        currencyId,
        baseCurrencyId: currencyId,
        transactionAmount: new Prisma.Decimal(120),
        baseAmount: new Prisma.Decimal(120),
        workflowPolicySnapshot: null,
      },
      { id: 'req-1', currentStep: 1, requestedById: actorId } as ApprovalRequest,
      'Margin too low',
    );
    expect(txMock.costingVersion.update).toHaveBeenCalledWith(
      expect.objectContaining({
        where: { id: versionId },
        data: expect.objectContaining({
          status: CostingVersionStatus.REJECTED,
          isLocked: true,
        }),
      }),
    );
  });
});
