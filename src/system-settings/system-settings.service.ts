import { Injectable } from '@nestjs/common';
import {
  ApprovalWorkflowPolicyService,
  DEFAULT_JOURNAL_WORKFLOW_POLICY,
  JOURNAL_WORKFLOW_POLICY_KEY,
  type JournalWorkflowPolicyConfig,
} from '../approvals/approval-workflow-policy.service.js';
import { PrismaService } from '../database/prisma.service.js';
import type { UpdateJournalWorkflowPolicyDto } from './dto/update-journal-workflow-policy.dto.js';

@Injectable()
export class SystemSettingsService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly workflowPolicyService: ApprovalWorkflowPolicyService,
  ) {}

  async getJournalWorkflowPolicy(): Promise<JournalWorkflowPolicyConfig> {
    return this.prisma.$transaction(async (tx) => {
      const snapshot =
        await this.workflowPolicyService.readAndSnapshotJournalWorkflowPolicy(tx);
      return {
        requireApprovalForManualPost: snapshot.requireApprovalForManualPost,
        requireApprovalForReversal: snapshot.requireApprovalForReversal,
        allowCreatorToApprove: snapshot.allowCreatorToApprove,
        allowCreatorToPost: snapshot.allowCreatorToPost,
        allowManualFxOverride: snapshot.allowManualFxOverride,
        requireVoidReason: snapshot.requireVoidReason,
        entryNumberAllocationTiming: snapshot.entryNumberAllocationTiming,
      };
    });
  }

  async updateJournalWorkflowPolicy(
    dto: UpdateJournalWorkflowPolicyDto,
    actorId: string,
  ): Promise<JournalWorkflowPolicyConfig> {
    return this.prisma.$transaction(async (tx) => {
      // Acquire exclusive advisory lock + FOR UPDATE before reading current state
      // to prevent shared-to-exclusive lock-upgrade deadlocks and lost updates.
      await tx.$executeRaw`
        SELECT pg_advisory_xact_lock(hashtext(${`system_settings:${JOURNAL_WORKFLOW_POLICY_KEY}`}))
      `;

      const existingRows = await tx.$queryRaw<
        Array<{ id: string; value_json: unknown }>
      >`
        SELECT id, value_json
        FROM system_settings
        WHERE key = ${JOURNAL_WORKFLOW_POLICY_KEY}
        FOR UPDATE
      `;

      const beforeConfig: JournalWorkflowPolicyConfig =
        existingRows.length === 0
          ? { ...DEFAULT_JOURNAL_WORKFLOW_POLICY }
          : this.workflowPolicyService.validateWorkflowPolicyConfig(
              existingRows[0].value_json,
            );

      const mergedConfig: JournalWorkflowPolicyConfig = {
        requireApprovalForManualPost:
          dto.requireApprovalForManualPost ??
          beforeConfig.requireApprovalForManualPost,
        requireApprovalForReversal:
          dto.requireApprovalForReversal ??
          beforeConfig.requireApprovalForReversal,
        allowCreatorToApprove:
          dto.allowCreatorToApprove ?? beforeConfig.allowCreatorToApprove,
        allowCreatorToPost:
          dto.allowCreatorToPost ?? beforeConfig.allowCreatorToPost,
        allowManualFxOverride:
          dto.allowManualFxOverride ?? beforeConfig.allowManualFxOverride,
        requireVoidReason:
          dto.requireVoidReason ?? beforeConfig.requireVoidReason,
        entryNumberAllocationTiming:
          dto.entryNumberAllocationTiming ??
          beforeConfig.entryNumberAllocationTiming,
      };

      const updated =
        await this.workflowPolicyService.upsertJournalWorkflowPolicy(
          tx,
          mergedConfig,
          actorId,
        );

      await tx.auditLog.create({
        data: {
          userId: actorId,
          module: 'SYSTEM_SETTINGS',
          action: 'JOURNAL_WORKFLOW_POLICY_UPDATED',
          description: JSON.stringify({
            entityType: 'SystemSetting',
            key: JOURNAL_WORKFLOW_POLICY_KEY,
            before: beforeConfig,
            after: updated,
          }),
        },
      });

      return updated;
    });
  }
}
