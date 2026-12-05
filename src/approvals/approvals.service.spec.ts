import {
  ForbiddenException,
  UnprocessableEntityException,
} from '@nestjs/common';
import {
  ApprovalEntityType,
  ApprovalRequestStatus,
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
import { JournalApprovalTargetHandler } from './handlers/journal-approval.target-handler.js';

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
          .mockResolvedValueOnce([]),
      } as unknown as Prisma.TransactionClient;

      await expect(
        policyService.selectPolicyForTarget(txNoActiveUser, context),
      ).rejects.toThrow(/no active approvers/);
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
});
