import { vi } from 'vitest';
import {
  ApprovalWorkflowPolicyService,
  DEFAULT_JOURNAL_WORKFLOW_POLICY,
  JOURNAL_WORKFLOW_POLICY_KEY,
} from '../approvals/approval-workflow-policy.service.js';
import { PrismaService } from '../database/prisma.service.js';
import { SystemSettingsService } from './system-settings.service.js';

describe('SystemSettingsService', () => {
  const actorId = '11111111-1111-4111-8111-111111111111';

  let txMock: {
    $executeRaw: ReturnType<typeof vi.fn>;
    $queryRaw: ReturnType<typeof vi.fn>;
    systemSetting: {
      update: ReturnType<typeof vi.fn>;
      create: ReturnType<typeof vi.fn>;
    };
    auditLog: { create: ReturnType<typeof vi.fn> };
  };

  let prismaMock: {
    $transaction: ReturnType<typeof vi.fn>;
  };

  let service: SystemSettingsService;

  beforeEach(() => {
    txMock = {
      $executeRaw: vi.fn().mockResolvedValue(1),
      $queryRaw: vi.fn().mockResolvedValue([]),
      systemSetting: {
        update: vi.fn().mockResolvedValue({}),
        create: vi.fn().mockResolvedValue({}),
      },
      auditLog: { create: vi.fn().mockResolvedValue({}) },
    };

    prismaMock = {
      $transaction: vi.fn(
        async (fn: (tx: typeof txMock) => Promise<unknown>) => fn(txMock),
      ),
    };

    service = new SystemSettingsService(
      prismaMock as unknown as PrismaService,
      new ApprovalWorkflowPolicyService(),
    );
  });

  it('returns default journal workflow policy without capturedAt when row does not exist', async () => {
    txMock.$queryRaw.mockResolvedValueOnce([]);

    const result = await service.getJournalWorkflowPolicy();
    expect(result).toEqual(DEFAULT_JOURNAL_WORKFLOW_POLICY);
    expect('capturedAt' in result).toBe(false);
  });

  it('returns persisted policy on GET', async () => {
    const persisted = {
      ...DEFAULT_JOURNAL_WORKFLOW_POLICY,
      allowManualFxOverride: true,
      entryNumberAllocationTiming: 'ON_CREATE' as const,
    };
    txMock.$queryRaw.mockResolvedValueOnce([{ id: 's-1', value_json: persisted }]);

    const result = await service.getJournalWorkflowPolicy();
    expect(result).toEqual(persisted);
  });

  it('merges partial PATCH onto existing policy, upserts, and writes AuditLog in same tx', async () => {
    const existing = {
      ...DEFAULT_JOURNAL_WORKFLOW_POLICY,
      allowCreatorToPost: true,
    };
    txMock.$queryRaw
      .mockResolvedValueOnce([{ id: 's-1', value_json: existing }])
      .mockResolvedValueOnce([{ id: 's-1' }]);

    const updated = await service.updateJournalWorkflowPolicy(
      { allowManualFxOverride: true, entryNumberAllocationTiming: 'ON_CREATE' },
      actorId,
    );

    expect(updated).toEqual({
      ...existing,
      allowManualFxOverride: true,
      entryNumberAllocationTiming: 'ON_CREATE',
    });
    expect(txMock.systemSetting.update).toHaveBeenCalledWith(
      expect.objectContaining({
        where: { id: 's-1' },
        data: { valueJson: updated, updatedById: actorId },
      }),
    );
    expect(txMock.auditLog.create).toHaveBeenCalledWith(
      expect.objectContaining({
        data: expect.objectContaining({
          userId: actorId,
          module: 'SYSTEM_SETTINGS',
          action: 'JOURNAL_WORKFLOW_POLICY_UPDATED',
          description: expect.stringContaining(JOURNAL_WORKFLOW_POLICY_KEY),
        }),
      }),
    );
  });

  it('propagates error when AuditLog write fails', async () => {
    txMock.$queryRaw.mockResolvedValue([]);
    txMock.auditLog.create.mockRejectedValueOnce(new Error('Audit write failed'));

    await expect(
      service.updateJournalWorkflowPolicy({ requireVoidReason: false }, actorId),
    ).rejects.toThrow('Audit write failed');
  });
});
