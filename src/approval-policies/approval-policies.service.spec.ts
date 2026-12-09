import {
  BadRequestException,
  ConflictException,
  NotFoundException,
  UnprocessableEntityException,
} from '@nestjs/common';
import { ApprovalEntityType, Prisma } from '@prisma/client';
import { vi } from 'vitest';
import type { PrismaService } from '../database/prisma.service.js';
import { ApprovalPoliciesService } from './approval-policies.service.js';

describe('ApprovalPoliciesService Unit', () => {
  const actorId = '11111111-1111-4111-8111-111111111111';
  const policyId = '22222222-2222-4222-8222-222222222222';
  const roleId = '33333333-3333-4333-8333-333333333333';
  const currencyId = '44444444-4444-4444-8444-444444444444';

  let txMock: {
    $executeRaw: ReturnType<typeof vi.fn>;
    $queryRaw: ReturnType<typeof vi.fn>;
    approvalPolicy: {
      findUnique: ReturnType<typeof vi.fn>;
      findFirst: ReturnType<typeof vi.fn>;
      create: ReturnType<typeof vi.fn>;
      update: ReturnType<typeof vi.fn>;
    };
    approvalPolicyStep: {
      deleteMany: ReturnType<typeof vi.fn>;
      createMany: ReturnType<typeof vi.fn>;
    };
    auditLog: { create: ReturnType<typeof vi.fn> };
  };
  let prismaMock: {
    $transaction: ReturnType<typeof vi.fn>;
    approvalPolicy: {
      findMany: ReturnType<typeof vi.fn>;
      count: ReturnType<typeof vi.fn>;
      findUnique: ReturnType<typeof vi.fn>;
    };
  };
  let service: ApprovalPoliciesService;

  beforeEach(() => {
    txMock = {
      $executeRaw: vi.fn().mockResolvedValue(1),
      $queryRaw: vi.fn(),
      approvalPolicy: {
        findUnique: vi.fn().mockResolvedValue(null),
        findFirst: vi.fn().mockResolvedValue(null),
        create: vi.fn().mockResolvedValue({
          id: policyId,
          code: 'AP-POL-1',
          name: 'Policy 1',
          entityType: ApprovalEntityType.AP_BILL,
          currencyId: null,
          minAmount: new Prisma.Decimal(0),
          maxAmount: new Prisma.Decimal(1000),
          minMarginPercent: null,
          priority: 100,
          isActive: true,
          steps: [{ id: 's1', stepOrder: 1, roleId, isRequired: true }],
        }),
        update: vi.fn().mockResolvedValue({
          id: policyId,
          code: 'AP-POL-1',
          isActive: false,
          steps: [],
        }),
      },
      approvalPolicyStep: {
        deleteMany: vi.fn().mockResolvedValue({ count: 1 }),
        createMany: vi.fn().mockResolvedValue({ count: 1 }),
      },
      auditLog: { create: vi.fn().mockResolvedValue({ id: 'audit-1' }) },
    };

    prismaMock = {
      $transaction: vi.fn((cb: (tx: unknown) => unknown) => cb(txMock)),
      approvalPolicy: {
        findMany: vi.fn().mockResolvedValue([]),
        count: vi.fn().mockResolvedValue(0),
        findUnique: vi.fn().mockResolvedValue(null),
      },
    };

    service = new ApprovalPoliciesService(
      prismaMock as unknown as PrismaService,
    );
  });

  it('rejects non-contiguous steps, all-optional steps, invalid amount range, and out-of-bounds minMarginPercent', async () => {
    await expect(
      service.createPolicy(
        {
          code: 'P1',
          name: 'Bad Steps',
          entityType: ApprovalEntityType.AP_BILL,
          steps: [{ stepOrder: 2, roleId, isRequired: true }],
        },
        actorId,
      ),
    ).rejects.toThrow(UnprocessableEntityException);

    await expect(
      service.createPolicy(
        {
          code: 'P2',
          name: 'No Required',
          entityType: ApprovalEntityType.AP_BILL,
          steps: [{ stepOrder: 1, roleId, isRequired: false }],
        },
        actorId,
      ),
    ).rejects.toThrow(UnprocessableEntityException);

    await expect(
      service.createPolicy(
        {
          code: 'P3',
          name: 'Bad Range',
          entityType: ApprovalEntityType.AP_BILL,
          minAmount: 500,
          maxAmount: 100,
          steps: [{ stepOrder: 1, roleId, isRequired: true }],
        },
        actorId,
      ),
    ).rejects.toThrow(UnprocessableEntityException);

    await expect(
      service.createPolicy(
        {
          code: 'P4',
          name: 'Bad Margin',
          entityType: ApprovalEntityType.COSTING_VERSION,
          minMarginPercent: 1000,
          steps: [{ stepOrder: 1, roleId, isRequired: true }],
        },
        actorId,
      ),
    ).rejects.toThrow(BadRequestException);
  });

  it('creates policy with normalized code and writes AuditLog', async () => {
    txMock.$queryRaw
      .mockResolvedValueOnce([{ id: currencyId, is_active: true }])
      .mockResolvedValueOnce([{ id: roleId }])
      .mockResolvedValueOnce([{ id: actorId }]);

    const res = await service.createPolicy(
      {
        code: ' ap-pol-1 ',
        name: ' Policy 1 ',
        entityType: ApprovalEntityType.AP_BILL,
        currencyId,
        minAmount: 0,
        maxAmount: 1000,
        steps: [{ stepOrder: 1, roleId }],
      },
      actorId,
    );

    expect(res.code).toBe('AP-POL-1');
    expect(txMock.auditLog.create).toHaveBeenCalledWith(
      expect.objectContaining({
        data: expect.objectContaining({
          module: 'APPROVAL_POLICIES',
          action: 'APPROVAL_POLICY_CREATED',
        }),
      }),
    );
  });

  it('rejects already-inactive deactivation and missing policy on detail', async () => {
    prismaMock.approvalPolicy.findUnique.mockResolvedValueOnce({
      id: policyId,
      entityType: ApprovalEntityType.AP_BILL,
    });
    txMock.$queryRaw.mockResolvedValueOnce([
      {
        id: policyId,
        code: 'AP-POL-1',
        name: 'Policy 1',
        entity_type: ApprovalEntityType.AP_BILL,
        currency_id: null,
        min_amount: null,
        max_amount: null,
        min_margin_percent: null,
        priority: 100,
        is_active: false,
      },
    ]);

    await expect(service.deactivatePolicy(policyId, actorId)).rejects.toThrow(
      ConflictException,
    );

    prismaMock.approvalPolicy.findUnique.mockResolvedValueOnce(null);
    await expect(service.getPolicyById(policyId)).rejects.toThrow(
      NotFoundException,
    );
  });
});
