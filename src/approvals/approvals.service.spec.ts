import {
  ForbiddenException,
  UnprocessableEntityException,
} from '@nestjs/common';
import {
  ApprovalEntityType,
  ApprovalRequestStatus,
  ApprovalStepStatus,
  Prisma,
} from '@prisma/client';
import { vi } from 'vitest';
import { ApprovalPolicyService } from './approval-policy.service.js';
import type { ApprovalTargetContext } from './approval-target-handler.interface.js';
import { ApprovalTargetHandlerRegistry } from './approval-target-handler.registry.js';
import {
  ApprovalWorkflowPolicyService,
  DEFAULT_JOURNAL_WORKFLOW_POLICY,
} from './approval-workflow-policy.service.js';
import { ApprovalsService } from './approvals.service.js';
import { ApBillApprovalTargetHandler } from './handlers/ap-bill-approval.target-handler.js';
import { CostingVersionApprovalTargetHandler } from './handlers/costing-version-approval.target-handler.js';
import { JobCreditHoldApprovalTargetHandler } from './handlers/job-credit-hold-approval.target-handler.js';
import { JournalApprovalTargetHandler } from './handlers/journal-approval.target-handler.js';
import { QuotationVersionApprovalTargetHandler } from './handlers/quotation-version-approval.target-handler.js';

describe('ApprovalsModule Unit Tests', () => {
  const workflowService = new ApprovalWorkflowPolicyService();
  const policyService = new ApprovalPolicyService();

  describe('ApprovalWorkflowPolicyService', () => {
    it('returns conservative defaults when system_settings row is absent', async () => {
      const txMock = {
        $executeRaw: vi.fn().mockResolvedValue(1),
        $queryRaw: vi.fn().mockResolvedValue([]),
      } as unknown as Prisma.TransactionClient;

      const snapshot = await workflowService.readAndSnapshotJournalWorkflowPolicy(txMock);
      expect(snapshot.requireApprovalForManualPost).toBe(true);
      expect(snapshot.requireApprovalForReversal).toBe(true);
      expect(snapshot.allowCreatorToApprove).toBe(false);
      expect(snapshot.allowCreatorToPost).toBe(false);
      expect(snapshot.allowManualFxOverride).toBe(false);
      expect(snapshot.requireVoidReason).toBe(true);
      expect(snapshot.entryNumberAllocationTiming).toBe('ON_POST');
      expect(typeof snapshot.capturedAt).toBe('string');
      expect(DEFAULT_JOURNAL_WORKFLOW_POLICY.allowCreatorToApprove).toBe(false);
    });

    it('rejects partial, malformed, wrong-type, invalid-enum, and unknown-field configs with 422', () => {
      expect(() => workflowService.validateWorkflowPolicyConfig(null)).toThrow(
        UnprocessableEntityException,
      );
      expect(() =>
        workflowService.validateWorkflowPolicyConfig({
          requireApprovalForManualPost: true,
        }),
      ).toThrow(UnprocessableEntityException);
      expect(() =>
        workflowService.validateWorkflowPolicyConfig({
          ...DEFAULT_JOURNAL_WORKFLOW_POLICY,
          allowCreatorToApprove: 'false',
        }),
      ).toThrow(UnprocessableEntityException);
      expect(() =>
        workflowService.validateWorkflowPolicyConfig({
          ...DEFAULT_JOURNAL_WORKFLOW_POLICY,
          entryNumberAllocationTiming: 'ON_APPROVE',
        }),
      ).toThrow(UnprocessableEntityException);
      expect(() =>
        workflowService.validateWorkflowPolicyConfig({
          ...DEFAULT_JOURNAL_WORKFLOW_POLICY,
          extraUnknownField: true,
        }),
      ).toThrow(UnprocessableEntityException);
    });
  });

  describe('ApprovalPolicyService', () => {
    const txCur = '11111111-1111-4111-8111-111111111111';
    const baseCur = '22222222-2222-4222-8222-222222222222';
    const roleId = '33333333-3333-4333-8333-333333333333';
    const context: ApprovalTargetContext = {
      entityType: ApprovalEntityType.JOURNAL_ENTRY,
      targetId: '44444444-4444-4444-8444-444444444444',
      createdById: '55555555-5555-4555-8555-555555555555',
      currencyId: txCur,
      baseCurrencyId: baseCur,
      transactionAmount: new Prisma.Decimal('5000.000000'),
      baseAmount: new Prisma.Decimal('420000.000000'),
      workflowPolicySnapshot: null,
    };

    it('prefers lowest priority first, then TX > base > wildcard currency tie-breaker', async () => {
      const txMock = {
        $executeRaw: vi.fn().mockResolvedValue(1),
        $queryRaw: vi
          .fn()
          .mockResolvedValueOnce([
            {
              id: 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa',
              code: 'BASE-20',
              name: 'Base 20',
              currency_id: baseCur,
              min_amount: '100000.000000',
              max_amount: null,
              min_margin_percent: null,
              priority: 20,
            },
            {
              id: 'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb',
              code: 'TX-20',
              name: 'TX 20',
              currency_id: txCur,
              min_amount: '1000.000000',
              max_amount: null,
              min_margin_percent: null,
              priority: 20,
            },
            {
              id: 'cccccccc-cccc-4ccc-8ccc-cccccccccccc',
              code: 'WILD-10',
              name: 'Wild 10',
              currency_id: null,
              min_amount: '100000.000000',
              max_amount: null,
              min_margin_percent: null,
              priority: 10,
            },
          ])
          .mockResolvedValueOnce([{ id: 's1', step_order: 1, role_id: roleId, is_required: true }])
          .mockResolvedValueOnce([{ id: 'u1' }]),
      } as unknown as Prisma.TransactionClient;

      const selected = await policyService.selectPolicyForTarget(txMock, context);
      expect(selected.policy.code).toBe('WILD-10');
      expect(selected.matchedAmount.toFixed(6)).toBe('420000.000000');
      expect(selected.matchedCurrencyId).toBe(baseCur);
    });

    it('throws 422 when no matching policy exists or all steps are optional or role has no active users', async () => {
      const txNoPolicy = {
        $executeRaw: vi.fn().mockResolvedValue(1),
        $queryRaw: vi.fn().mockResolvedValueOnce([]),
      } as unknown as Prisma.TransactionClient;

      await expect(
        policyService.selectPolicyForTarget(txNoPolicy, context),
      ).rejects.toThrow(UnprocessableEntityException);

      const txAllOptional = {
        $executeRaw: vi.fn().mockResolvedValue(1),
        $queryRaw: vi
          .fn()
          .mockResolvedValueOnce([
            {
              id: 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa',
              code: 'OPT-ONLY',
              name: 'Opt Only',
              currency_id: null,
              min_amount: null,
              max_amount: null,
              min_margin_percent: null,
              priority: 10,
            },
          ])
          .mockResolvedValueOnce([{ id: 's1', step_order: 1, role_id: roleId, is_required: false }]),
      } as unknown as Prisma.TransactionClient;

      await expect(
        policyService.selectPolicyForTarget(txAllOptional, context),
      ).rejects.toThrow(/at least one required step/);

      const txNoActiveUser = {
        $executeRaw: vi.fn().mockResolvedValue(1),
        $queryRaw: vi
          .fn()
          .mockResolvedValueOnce([
            {
              id: 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa',
              code: 'NO-USER',
              name: 'No User',
              currency_id: null,
              min_amount: null,
              max_amount: null,
              min_margin_percent: null,
              priority: 10,
            },
          ])
          .mockResolvedValueOnce([{ id: 's1', step_order: 1, role_id: roleId, is_required: true }])
          .mockResolvedValueOnce([])
          .mockResolvedValueOnce([]),
      } as unknown as Prisma.TransactionClient;

      await expect(
        policyService.selectPolicyForTarget(txNoActiveUser, context),
      ).rejects.toThrow(/no active approvers/);
    });

    it('Scenario A: preserves existing behaviour and policy role when active Approver (Manager) exists', async () => {
      const managerRoleId = '99999999-9999-4999-8999-999999999999';
      const txMock = {
        $executeRaw: vi.fn().mockResolvedValue(1),
        $queryRaw: vi
          .fn()
          .mockResolvedValueOnce([
            {
              id: 'pol-qtn',
              code: 'QUOTATION VERSION',
              name: 'QUOTATION VERSION',
              currency_id: null,
              min_amount: null,
              max_amount: null,
              min_margin_percent: null,
              priority: 100,
            },
          ])
          .mockResolvedValueOnce([
            { id: 's1', step_order: 1, role_id: managerRoleId, is_required: true },
          ])
          .mockResolvedValueOnce([{ id: 'manager-user-1' }]),
      } as unknown as Prisma.TransactionClient;

      const selected = await policyService.selectPolicyForTarget(txMock, {
        ...context,
        entityType: ApprovalEntityType.QUOTATION_VERSION,
      });
      expect(selected.steps).toEqual([
        { stepOrder: 1, roleId: managerRoleId, isRequired: true },
      ]);
      expect(txMock.$queryRaw).toHaveBeenCalledTimes(3);
    });

    it('Scenario B: allows submission and preserves original requiredRoleId when no Manager exists but active System Administrator has approvals.approve', async () => {
      const managerRoleId = '99999999-9999-4999-8999-999999999999';
      const txSelectMock = {
        $executeRaw: vi.fn().mockResolvedValue(1),
        $queryRaw: vi
          .fn()
          .mockResolvedValueOnce([
            {
              id: 'pol-qtn',
              code: 'QUOTATION VERSION',
              name: 'QUOTATION VERSION',
              currency_id: null,
              min_amount: null,
              max_amount: null,
              min_margin_percent: null,
              priority: 100,
            },
          ])
          .mockResolvedValueOnce([
            { id: 's1', step_order: 1, role_id: managerRoleId, is_required: true },
          ])
          .mockResolvedValueOnce([]) // no active Approver (Manager)
          .mockResolvedValueOnce([{ id: 'sysadmin-user-1' }]), // active SysAdmin with approvals.approve
      } as unknown as Prisma.TransactionClient;

      const selected = await policyService.selectPolicyForTarget(txSelectMock, {
        ...context,
        entityType: ApprovalEntityType.QUOTATION_VERSION,
      });
      expect(selected.steps).toEqual([
        { stepOrder: 1, roleId: managerRoleId, isRequired: true },
      ]);

      // Verify end-to-end submitTargetApproval for QUOTATION_VERSION & AP_BILL preserves Approver (Manager) requiredRoleId
      for (const entityType of [
        ApprovalEntityType.QUOTATION_VERSION,
        ApprovalEntityType.AP_BILL,
      ]) {
        const registry = new ApprovalTargetHandlerRegistry();
        const handler =
          entityType === ApprovalEntityType.QUOTATION_VERSION
            ? new QuotationVersionApprovalTargetHandler()
            : new ApBillApprovalTargetHandler();
        vi.spyOn(handler, 'lockAndValidateForSubmission').mockResolvedValue({
          entityType,
          targetId: 'target-1',
          createdById: 'sysadmin-user-1',
          currencyId: txCur,
          baseCurrencyId: baseCur,
          transactionAmount: new Prisma.Decimal('100'),
          baseAmount: new Prisma.Decimal('100'),
          workflowPolicySnapshot: null,
        });
        vi.spyOn(handler, 'onRequestSubmitted').mockResolvedValue();
        registry.register(handler);

        const approvalRequestCreate = vi.fn().mockResolvedValue({
          id: 'req-sub-1',
          entityType,
        });
        const txSubmitMock = {
          $executeRaw: vi.fn().mockResolvedValue(1),
          $queryRaw: vi
            .fn()
            .mockResolvedValueOnce([
              {
                id: 'pol-1',
                code: entityType,
                name: entityType,
                currency_id: null,
                min_amount: null,
                max_amount: null,
                min_margin_percent: null,
                priority: 100,
              },
            ])
            .mockResolvedValueOnce([
              { id: 's1', step_order: 1, role_id: managerRoleId, is_required: true },
            ])
            .mockResolvedValueOnce([])
            .mockResolvedValueOnce([{ id: 'sysadmin-user-1' }]),
          approvalRequest: {
            findFirst: vi.fn().mockResolvedValue(null),
            create: approvalRequestCreate,
            findUniqueOrThrow: vi.fn().mockResolvedValue({
              id: 'req-sub-1',
              entityType,
              steps: [{ stepOrder: 1, requiredRoleId: managerRoleId }],
            }),
          },
          approvalAction: { create: vi.fn().mockResolvedValue({ id: 'act-1' }) },
          auditLog: { create: vi.fn().mockResolvedValue({ id: 'aud-1' }) },
        } as unknown as Prisma.TransactionClient;

        const prismaMock = {
          $transaction: vi.fn(
            (cb: (tx: Prisma.TransactionClient) => Promise<unknown>) =>
              cb(txSubmitMock),
          ),
        } as never;

        const service = new ApprovalsService(prismaMock, registry, policyService);
        await service.submitTargetApproval(entityType, 'target-1', 'sysadmin-user-1');
        expect(approvalRequestCreate).toHaveBeenCalledWith(
          expect.objectContaining({
            data: expect.objectContaining({
              steps: {
                create: [
                  {
                    stepOrder: 1,
                    requiredRoleId: managerRoleId,
                    isRequired: true,
                    status: ApprovalStepStatus.PENDING,
                  },
                ],
              },
            }),
          }),
        );
      }
    });

    it('Scenarios C, D, E: fails with 422 when no active Manager exists and System Administrator lacks approvals.approve, is absent, or is inactive', async () => {
      const managerRoleId = '99999999-9999-4999-8999-999999999999';
      for (const scenarioLabel of [
        'SysAdmin without approvals.approve',
        'No active SysAdmin',
        'Inactive SysAdmin',
      ]) {
        const txMock = {
          $executeRaw: vi.fn().mockResolvedValue(1),
          $queryRaw: vi
            .fn()
            .mockResolvedValueOnce([
              {
                id: 'pol-ap',
                code: `AP-${scenarioLabel}`,
                name: 'AP Bill',
                currency_id: null,
                min_amount: null,
                max_amount: null,
                min_margin_percent: null,
                priority: 100,
              },
            ])
            .mockResolvedValueOnce([
              { id: 's1', step_order: 1, role_id: managerRoleId, is_required: true },
            ])
            .mockResolvedValueOnce([]) // no active Manager
            .mockResolvedValueOnce([]), // fallback query returns [] when SysAdmin lacks permission, is absent, or is inactive
        } as unknown as Prisma.TransactionClient;

        await expect(
          policyService.selectPolicyForTarget(txMock, {
            ...context,
            entityType: ApprovalEntityType.AP_BILL,
          }),
        ).rejects.toThrow(UnprocessableEntityException);
      }
    });
  });

  describe('JournalApprovalTargetHandler Maker-Checker', () => {
    const handler = new JournalApprovalTargetHandler(workflowService);
    const creatorId = '11111111-1111-4111-8111-111111111111';
    const otherId = '22222222-2222-4222-8222-222222222222';
    const context: ApprovalTargetContext = {
      entityType: ApprovalEntityType.JOURNAL_ENTRY,
      targetId: '33333333-3333-4333-8333-333333333333',
      createdById: creatorId,
      currencyId: '44444444-4444-4444-8444-444444444444',
      baseCurrencyId: '44444444-4444-4444-8444-444444444444',
      transactionAmount: new Prisma.Decimal('100.000000'),
      baseAmount: new Prisma.Decimal('100.000000'),
      workflowPolicySnapshot: null,
    };

    it('blocks creator when allowCreatorToApprove = false and allows when true', () => {
      const baseReq = {
        id: 'req-1',
        entityType: ApprovalEntityType.JOURNAL_ENTRY,
        requestedById: creatorId,
        status: ApprovalRequestStatus.PENDING,
        workflowPolicySnapshot: {
          ...DEFAULT_JOURNAL_WORKFLOW_POLICY,
          allowCreatorToApprove: false,
          capturedAt: '2026-12-03T11:20:00.000Z',
        },
      } as never;

      expect(() =>
        handler.validateMakerChecker(creatorId, context, baseReq),
      ).toThrow(ForbiddenException);
      expect(() =>
        handler.validateMakerChecker(otherId, context, baseReq),
      ).not.toThrow();

      const permissiveReq = {
        ...baseReq,
        workflowPolicySnapshot: {
          ...DEFAULT_JOURNAL_WORKFLOW_POLICY,
          allowCreatorToApprove: true,
          capturedAt: '2026-12-03T11:20:00.000Z',
        },
      } as never;
      expect(() =>
        handler.validateMakerChecker(creatorId, context, permissiveReq),
      ).not.toThrow();
    });
  });

  describe('ApprovalsService Atomicity', () => {
    it('propagates auditLog failure so transaction rolls back', async () => {
      const registry = new ApprovalTargetHandlerRegistry();
      const handler = new JournalApprovalTargetHandler(workflowService);
      registry.register(handler);

      const txMock = {
        approvalRequest: {
          findFirst: vi.fn().mockResolvedValue(null),
          create: vi.fn().mockResolvedValue({
            id: 'req-1',
            entityType: ApprovalEntityType.JOURNAL_ENTRY,
          }),
        },
        approvalAction: { create: vi.fn().mockResolvedValue({ id: 'act-1' }) },
        journalEntry: { update: vi.fn().mockResolvedValue({ id: 'je-1' }) },
        auditLog: {
          create: vi.fn().mockRejectedValue(new Error('audit_write_failed')),
        },
      } as unknown as Prisma.TransactionClient;

      vi.spyOn(handler, 'lockAndValidateForSubmission').mockResolvedValue({
        entityType: ApprovalEntityType.JOURNAL_ENTRY,
        targetId: 'je-1',
        createdById: 'u-1',
        currencyId: 'c-1',
        baseCurrencyId: 'c-1',
        transactionAmount: new Prisma.Decimal('100'),
        baseAmount: new Prisma.Decimal('100'),
        workflowPolicySnapshot: {
          ...DEFAULT_JOURNAL_WORKFLOW_POLICY,
          capturedAt: '2026-12-03T11:20:00.000Z',
        },
      });
      vi.spyOn(policyService, 'selectPolicyForTarget').mockResolvedValue({
        policy: {
          id: 'p-1',
          code: 'P1',
          name: 'P1',
          currencyId: 'c-1',
          minAmount: null,
          maxAmount: null,
          minMarginPercent: null,
          priority: 10,
        },
        steps: [{ stepOrder: 1, roleId: 'r-1', isRequired: true }],
        matchedAmount: new Prisma.Decimal('100'),
        matchedCurrencyId: 'c-1',
      });

      const prismaMock = {
        $transaction: vi.fn((cb: (tx: Prisma.TransactionClient) => Promise<unknown>) =>
          cb(txMock),
        ),
      } as never;

      const service = new ApprovalsService(prismaMock, registry, policyService);
      await expect(
        service.submitTargetApproval(
          ApprovalEntityType.JOURNAL_ENTRY,
          'je-1',
          'u-1',
        ),
      ).rejects.toThrow('audit_write_failed');
    });
  });

  describe('Scoped System Administrator Approval/Rejection, Step-Role Eligibility & Skip Isolation', () => {
    const adminId = '11111111-1111-4111-8111-111111111111';
    const otherUserId = '22222222-2222-4222-8222-222222222222';
    const reqId = '33333333-3333-4333-8333-333333333333';
    const targetId = '44444444-4444-4444-8444-444444444444';
    const approverRoleId = '55555555-5555-4555-8555-555555555555';

    function createDecisionMocks(params: {
      entityType: ApprovalEntityType;
      requestedById: string;
      createdById: string;
      isSystemAdmin: boolean;
      hasStepRole?: boolean;
      isSkipStep?: boolean;
      stepIsRequired?: boolean;
      totalSteps?: number;
    }) {
      const registry = new ApprovalTargetHandlerRegistry();
      let handler;
      switch (params.entityType) {
        case ApprovalEntityType.QUOTATION_VERSION:
          handler = new QuotationVersionApprovalTargetHandler();
          break;
        case ApprovalEntityType.AP_BILL:
          handler = new ApBillApprovalTargetHandler();
          break;
        case ApprovalEntityType.COSTING_VERSION:
          handler = new CostingVersionApprovalTargetHandler();
          break;
        case ApprovalEntityType.JOURNAL_ENTRY:
          handler = new JournalApprovalTargetHandler(workflowService);
          break;
        default:
          handler = new JobCreditHoldApprovalTargetHandler();
      }

      const snapshot =
        params.entityType === ApprovalEntityType.JOURNAL_ENTRY
          ? {
              ...DEFAULT_JOURNAL_WORKFLOW_POLICY,
              allowCreatorToApprove: false,
              capturedAt: '2027-01-01T00:00:00.000Z',
            }
          : null;

      vi.spyOn(handler, 'lockTargetForDecision').mockResolvedValue({
        entityType: params.entityType,
        targetId,
        createdById: params.createdById,
        currencyId: '66666666-6666-4666-8666-666666666666',
        baseCurrencyId: '66666666-6666-4666-8666-666666666666',
        transactionAmount: new Prisma.Decimal('100'),
        baseAmount: new Prisma.Decimal('100'),
        workflowPolicySnapshot: snapshot,
      });
      vi.spyOn(handler, 'onRequestApproved').mockResolvedValue();
      vi.spyOn(handler, 'onRequestRejected').mockResolvedValue();
      registry.register(handler);

      const now = new Date('2027-01-01T00:00:00.000Z');
      const totalSteps = params.totalSteps ?? 1;
      const rawReq = {
        id: reqId,
        entity_type: params.entityType,
        policy_id: 'pol-1',
        policy_code_snapshot: 'QUOTATION VERSION',
        policy_name_snapshot: 'QUOTATION VERSION',
        min_amount_snapshot: null,
        max_amount_snapshot: null,
        min_margin_percent_snapshot: null,
        currency_id_snapshot: null,
        requested_by_id: params.requestedById,
        amount: new Prisma.Decimal('100'),
        currency_id: '66666666-6666-4666-8666-666666666666',
        current_step: 1,
        total_steps: totalSteps,
        status: ApprovalRequestStatus.PENDING,
        costing_version_id:
          params.entityType === ApprovalEntityType.COSTING_VERSION
            ? targetId
            : null,
        quotation_version_id:
          params.entityType === ApprovalEntityType.QUOTATION_VERSION
            ? targetId
            : null,
        job_id:
          params.entityType === ApprovalEntityType.JOB_CREDIT_HOLD
            ? targetId
            : null,
        journal_entry_id:
          params.entityType === ApprovalEntityType.JOURNAL_ENTRY
            ? targetId
            : null,
        ap_bill_id:
          params.entityType === ApprovalEntityType.AP_BILL ? targetId : null,
        ap_payment_id: null,
        ap_payment_batch_id: null,
        workflow_policy_snapshot: snapshot,
        created_at: now,
        updated_at: now,
      };

      const stepsRows = [
        {
          id: 'step-1',
          approval_request_id: reqId,
          step_order: 1,
          required_role_id: approverRoleId,
          is_required: params.stepIsRequired ?? true,
          status: ApprovalStepStatus.PENDING,
        },
        ...(totalSteps > 1
          ? [
              {
                id: 'step-2',
                approval_request_id: reqId,
                step_order: 2,
                required_role_id: approverRoleId,
                is_required: true,
                status: ApprovalStepStatus.PENDING,
              },
            ]
          : []),
      ];

      const queryRawMock = vi
        .fn()
        // 1. lock approval_requests FOR UPDATE
        .mockResolvedValueOnce([rawReq])
        // 2. lock approval_request_steps FOR UPDATE
        .mockResolvedValueOnce(stepsRows);

      if (params.isSkipStep) {
        // skipStep checks required_role_id directly without System Administrator override
        queryRawMock.mockResolvedValueOnce(
          params.hasStepRole ? [{ id: 'ur-step' }] : [],
        );
      } else {
        // approveRequest / rejectRequest check System Administrator override first
        queryRawMock.mockResolvedValueOnce(
          params.isSystemAdmin ? [{ id: 'ur-admin' }] : [],
        );
        if (!params.isSystemAdmin) {
          queryRawMock.mockResolvedValueOnce(
            params.hasStepRole ? [{ id: 'ur-step' }] : [],
          );
        }
      }

      const txMock = {
        $queryRaw: queryRawMock,
        approvalRequestStep: { update: vi.fn().mockResolvedValue({}) },
        approvalAction: { create: vi.fn().mockResolvedValue({}) },
        approvalRequest: {
          update: vi.fn().mockResolvedValue({
            id: reqId,
            entityType: params.entityType,
            status: ApprovalRequestStatus.APPROVED,
            currentStep: totalSteps > 1 && params.isSkipStep ? 2 : 1,
            totalSteps,
          }),
          findUniqueOrThrow: vi.fn().mockResolvedValue({
            id: reqId,
            status: ApprovalRequestStatus.APPROVED,
          }),
        },
        auditLog: { create: vi.fn().mockResolvedValue({}) },
      } as unknown as Prisma.TransactionClient;

      const prismaMock = {
        approvalRequest: {
          findUnique: vi.fn().mockResolvedValue({
            id: reqId,
            entityType: params.entityType,
            costingVersionId:
              params.entityType === ApprovalEntityType.COSTING_VERSION
                ? targetId
                : null,
            quotationVersionId:
              params.entityType === ApprovalEntityType.QUOTATION_VERSION
                ? targetId
                : null,
            jobId:
              params.entityType === ApprovalEntityType.JOB_CREDIT_HOLD
                ? targetId
                : null,
            journalEntryId:
              params.entityType === ApprovalEntityType.JOURNAL_ENTRY
                ? targetId
                : null,
            apBillId:
              params.entityType === ApprovalEntityType.AP_BILL
                ? targetId
                : null,
          }),
        },
        $transaction: vi.fn(
          (cb: (tx: Prisma.TransactionClient) => Promise<unknown>) => cb(txMock),
        ),
      } as never;

      return {
        service: new ApprovalsService(prismaMock, registry, policyService),
        handler,
      };
    }

    it('allows System Administrator to approve & reject a quotation when step requires Approver (Manager)', async () => {
      const approveSetup = createDecisionMocks({
        entityType: ApprovalEntityType.QUOTATION_VERSION,
        requestedById: otherUserId,
        createdById: otherUserId,
        isSystemAdmin: true,
        hasStepRole: false,
      });
      const res = await approveSetup.service.approveRequest(
        reqId,
        { comment: 'Approved by SysAdmin' },
        adminId,
      );
      expect(res.status).toBe(ApprovalRequestStatus.APPROVED);
      expect(approveSetup.handler.onRequestApproved).toHaveBeenCalledTimes(1);

      const rejectSetup = createDecisionMocks({
        entityType: ApprovalEntityType.QUOTATION_VERSION,
        requestedById: otherUserId,
        createdById: otherUserId,
        isSystemAdmin: true,
        hasStepRole: false,
      });
      await rejectSetup.service.rejectRequest(
        reqId,
        { comment: 'Rejected by SysAdmin' },
        adminId,
      );
      expect(rejectSetup.handler.onRequestRejected).toHaveBeenCalledTimes(1);
    });

    it('allows System Administrator to approve and reject own and other-user requests', async () => {
      const selfApprove = createDecisionMocks({
        entityType: ApprovalEntityType.QUOTATION_VERSION,
        requestedById: adminId,
        createdById: adminId,
        isSystemAdmin: true,
        hasStepRole: false,
      });
      await expect(
        selfApprove.service.approveRequest(reqId, { comment: 'Self ok' }, adminId),
      ).resolves.toMatchObject({ status: ApprovalRequestStatus.APPROVED });

      const selfReject = createDecisionMocks({
        entityType: ApprovalEntityType.JOB_CREDIT_HOLD,
        requestedById: adminId,
        createdById: adminId,
        isSystemAdmin: true,
        hasStepRole: false,
      });
      await selfReject.service.rejectRequest(
        reqId,
        { comment: 'Self reject ok' },
        adminId,
      );
      expect(selfReject.handler.onRequestRejected).toHaveBeenCalledTimes(1);
    });

    it('allows System Administrator to approve and reject AP Bill requests when step requires Approver (Manager)', async () => {
      const approveAp = createDecisionMocks({
        entityType: ApprovalEntityType.AP_BILL,
        requestedById: otherUserId,
        createdById: otherUserId,
        isSystemAdmin: true,
        hasStepRole: false,
      });
      await expect(
        approveAp.service.approveRequest(reqId, { comment: 'AP ok' }, adminId),
      ).resolves.toMatchObject({ status: ApprovalRequestStatus.APPROVED });
      expect(approveAp.handler.onRequestApproved).toHaveBeenCalledTimes(1);

      const rejectAp = createDecisionMocks({
        entityType: ApprovalEntityType.AP_BILL,
        requestedById: adminId,
        createdById: adminId,
        isSystemAdmin: true,
        hasStepRole: false,
      });
      await rejectAp.service.rejectRequest(
        reqId,
        { comment: 'AP reject' },
        adminId,
      );
      expect(rejectAp.handler.onRequestRejected).toHaveBeenCalledTimes(1);
    });

    it('blocks normal user without required step role from approving or rejecting', async () => {
      const approveNoRole = createDecisionMocks({
        entityType: ApprovalEntityType.QUOTATION_VERSION,
        requestedById: adminId,
        createdById: adminId,
        isSystemAdmin: false,
        hasStepRole: false,
      });
      await expect(
        approveNoRole.service.approveRequest(reqId, { comment: 'No role' }, otherUserId),
      ).rejects.toThrow(/does not hold the required role/);

      const rejectNoRole = createDecisionMocks({
        entityType: ApprovalEntityType.AP_BILL,
        requestedById: adminId,
        createdById: adminId,
        isSystemAdmin: false,
        hasStepRole: false,
      });
      await expect(
        rejectNoRole.service.rejectRequest(reqId, { comment: 'No role' }, otherUserId),
      ).rejects.toThrow(/does not hold the required role/);
    });

    it('blocks non-Admin self-approval and allows non-Admin with required step role to approve another user request', async () => {
      const selfQtn = createDecisionMocks({
        entityType: ApprovalEntityType.QUOTATION_VERSION,
        requestedById: otherUserId,
        createdById: otherUserId,
        isSystemAdmin: false,
        hasStepRole: true,
      });
      await expect(
        selfQtn.service.approveRequest(reqId, { comment: 'Self' }, otherUserId),
      ).rejects.toThrow(ForbiddenException);

      const otherQtn = createDecisionMocks({
        entityType: ApprovalEntityType.QUOTATION_VERSION,
        requestedById: adminId,
        createdById: adminId,
        isSystemAdmin: false,
        hasStepRole: true,
      });
      const res = await otherQtn.service.approveRequest(
        reqId,
        { comment: 'Manager ok' },
        otherUserId,
      );
      expect(res.status).toBe(ApprovalRequestStatus.APPROVED);
      expect(otherQtn.handler.onRequestApproved).toHaveBeenCalledTimes(1);
    });

    it('does NOT extend System Administrator step-role or maker-checker override to skipStep', async () => {
      // Without required step role, System Administrator cannot skip even an optional step
      const skipWithoutRole = createDecisionMocks({
        entityType: ApprovalEntityType.QUOTATION_VERSION,
        requestedById: otherUserId,
        createdById: otherUserId,
        isSystemAdmin: true,
        hasStepRole: false,
        isSkipStep: true,
        stepIsRequired: false,
        totalSteps: 2,
      });
      await expect(
        skipWithoutRole.service.skipStep(reqId, { comment: 'Skip' }, adminId),
      ).rejects.toThrow(/does not hold the required role/);

      // Even with required step role, System Administrator cannot self-skip where maker-checker applies
      const selfSkip = createDecisionMocks({
        entityType: ApprovalEntityType.QUOTATION_VERSION,
        requestedById: adminId,
        createdById: adminId,
        isSystemAdmin: true,
        hasStepRole: true,
        isSkipStep: true,
        stepIsRequired: false,
        totalSteps: 2,
      });
      await expect(
        selfSkip.service.skipStep(reqId, { comment: 'Self skip' }, adminId),
      ).rejects.toThrow(ForbiddenException);

      // Required steps remain unskippable
      const requiredStepSkip = createDecisionMocks({
        entityType: ApprovalEntityType.QUOTATION_VERSION,
        requestedById: adminId,
        createdById: adminId,
        isSystemAdmin: false,
        hasStepRole: true,
        isSkipStep: true,
        stepIsRequired: true,
        totalSteps: 2,
      });
      await expect(
        requiredStepSkip.service.skipStep(reqId, { comment: 'Skip req' }, otherUserId),
      ).rejects.toThrow(UnprocessableEntityException);

      // Non-Admin with required step role and different creator can skip an optional step
      const validOptionalSkip = createDecisionMocks({
        entityType: ApprovalEntityType.QUOTATION_VERSION,
        requestedById: adminId,
        createdById: adminId,
        isSystemAdmin: false,
        hasStepRole: true,
        isSkipStep: true,
        stepIsRequired: false,
        totalSteps: 2,
      });
      await expect(
        validOptionalSkip.service.skipStep(reqId, { comment: 'Skip opt' }, otherUserId),
      ).resolves.toMatchObject({ id: reqId });
    });

    it('preserves Costing Version and Journal Entry approval rules for non-Admin while allowing System Administrator', async () => {
      const costingSelfNonAdmin = createDecisionMocks({
        entityType: ApprovalEntityType.COSTING_VERSION,
        requestedById: otherUserId,
        createdById: otherUserId,
        isSystemAdmin: false,
        hasStepRole: true,
      });
      await expect(
        costingSelfNonAdmin.service.approveRequest(reqId, { comment: 'Self' }, otherUserId),
      ).rejects.toThrow(ForbiddenException);

      const costingSysAdmin = createDecisionMocks({
        entityType: ApprovalEntityType.COSTING_VERSION,
        requestedById: adminId,
        createdById: adminId,
        isSystemAdmin: true,
        hasStepRole: false,
      });
      await expect(
        costingSysAdmin.service.approveRequest(reqId, { comment: 'Admin ok' }, adminId),
      ).resolves.toMatchObject({ status: ApprovalRequestStatus.APPROVED });

      const journalSelfNonAdmin = createDecisionMocks({
        entityType: ApprovalEntityType.JOURNAL_ENTRY,
        requestedById: otherUserId,
        createdById: otherUserId,
        isSystemAdmin: false,
        hasStepRole: true,
      });
      await expect(
        journalSelfNonAdmin.service.approveRequest(reqId, { comment: 'Self' }, otherUserId),
      ).rejects.toThrow(ForbiddenException);

      const journalSysAdmin = createDecisionMocks({
        entityType: ApprovalEntityType.JOURNAL_ENTRY,
        requestedById: adminId,
        createdById: adminId,
        isSystemAdmin: true,
        hasStepRole: false,
      });
      await expect(
        journalSysAdmin.service.approveRequest(reqId, { comment: 'Admin ok' }, adminId),
      ).resolves.toMatchObject({ status: ApprovalRequestStatus.APPROVED });
    });
  });
});
