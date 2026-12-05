import { Injectable, UnprocessableEntityException } from '@nestjs/common';
import type { Prisma } from '@prisma/client';

export const JOURNAL_WORKFLOW_POLICY_KEY = 'finance.journal_workflow_policy';

export type EntryNumberAllocationTiming = 'ON_POST' | 'ON_CREATE';

export interface JournalWorkflowPolicyConfig {
  requireApprovalForManualPost: boolean;
  requireApprovalForReversal: boolean;
  allowCreatorToApprove: boolean;
  allowCreatorToPost: boolean;
  allowManualFxOverride: boolean;
  requireVoidReason: boolean;
  entryNumberAllocationTiming: EntryNumberAllocationTiming;
}

export interface JournalWorkflowPolicySnapshot extends JournalWorkflowPolicyConfig {
  capturedAt: string;
}

export const DEFAULT_JOURNAL_WORKFLOW_POLICY: Readonly<JournalWorkflowPolicyConfig> = {
  requireApprovalForManualPost: true,
  requireApprovalForReversal: true,
  allowCreatorToApprove: false,
  allowCreatorToPost: false,
  allowManualFxOverride: false,
  requireVoidReason: true,
  entryNumberAllocationTiming: 'ON_POST',
};

const REQUIRED_CONFIG_KEYS: ReadonlyArray<keyof JournalWorkflowPolicyConfig> = [
  'requireApprovalForManualPost',
  'requireApprovalForReversal',
  'allowCreatorToApprove',
  'allowCreatorToPost',
  'allowManualFxOverride',
  'requireVoidReason',
  'entryNumberAllocationTiming',
];

const BOOLEAN_KEYS: ReadonlyArray<
  Exclude<keyof JournalWorkflowPolicyConfig, 'entryNumberAllocationTiming'>
> = [
  'requireApprovalForManualPost',
  'requireApprovalForReversal',
  'allowCreatorToApprove',
  'allowCreatorToPost',
  'allowManualFxOverride',
  'requireVoidReason',
];

@Injectable()
export class ApprovalWorkflowPolicyService {
  /**
   * Validates a workflow policy configuration object (without capturedAt).
   * Rejects malformed, partial, or unknown fields.
   */
  validateWorkflowPolicyConfig(raw: unknown): JournalWorkflowPolicyConfig {
    if (!raw || typeof raw !== 'object' || Array.isArray(raw)) {
      throw new UnprocessableEntityException(
        `Invalid ${JOURNAL_WORKFLOW_POLICY_KEY} configuration: expected JSON object`,
      );
    }

    const record = raw as Record<string, unknown>;
    const allowedSet = new Set<string>(REQUIRED_CONFIG_KEYS);
    for (const key of Object.keys(record)) {
      if (!allowedSet.has(key)) {
        throw new UnprocessableEntityException(
          `Invalid ${JOURNAL_WORKFLOW_POLICY_KEY} configuration: unknown field "${key}"`,
        );
      }
    }

    for (const key of REQUIRED_CONFIG_KEYS) {
      if (!(key in record)) {
        throw new UnprocessableEntityException(
          `Invalid ${JOURNAL_WORKFLOW_POLICY_KEY} configuration: missing required field "${key}"`,
        );
      }
    }

    for (const key of BOOLEAN_KEYS) {
      if (typeof record[key] !== 'boolean') {
        throw new UnprocessableEntityException(
          `Invalid ${JOURNAL_WORKFLOW_POLICY_KEY} configuration: "${key}" must be a boolean`,
        );
      }
    }

    const timing = record.entryNumberAllocationTiming;
    if (timing !== 'ON_POST' && timing !== 'ON_CREATE') {
      throw new UnprocessableEntityException(
        `Invalid ${JOURNAL_WORKFLOW_POLICY_KEY} configuration: "entryNumberAllocationTiming" must be ON_POST or ON_CREATE`,
      );
    }

    return {
      requireApprovalForManualPost: record.requireApprovalForManualPost as boolean,
      requireApprovalForReversal: record.requireApprovalForReversal as boolean,
      allowCreatorToApprove: record.allowCreatorToApprove as boolean,
      allowCreatorToPost: record.allowCreatorToPost as boolean,
      allowManualFxOverride: record.allowManualFxOverride as boolean,
      requireVoidReason: record.requireVoidReason as boolean,
      entryNumberAllocationTiming: timing,
    };
  }

  /**
   * Validates a persisted workflowPolicySnapshot (including capturedAt).
   */
  validateWorkflowPolicySnapshot(raw: unknown): JournalWorkflowPolicySnapshot {
    if (!raw || typeof raw !== 'object' || Array.isArray(raw)) {
      throw new UnprocessableEntityException('Invalid workflowPolicySnapshot');
    }
    const { capturedAt, ...rest } = raw as Record<string, unknown>;
    if (typeof capturedAt !== 'string' || capturedAt.trim().length === 0) {
      throw new UnprocessableEntityException(
        'Invalid workflowPolicySnapshot: missing capturedAt',
      );
    }
    const config = this.validateWorkflowPolicyConfig(rest);
    return {
      ...config,
      capturedAt,
    };
  }

  /**
   * Acquires shared transaction-level advisory lock and FOR SHARE row lock on
   * system_settings for finance.journal_workflow_policy, then returns an immutable snapshot.
   */
  async readAndSnapshotJournalWorkflowPolicy(
    tx: Prisma.TransactionClient,
  ): Promise<JournalWorkflowPolicySnapshot> {
    await tx.$executeRaw`SELECT pg_advisory_xact_lock_shared(hashtext(${`system_settings:${JOURNAL_WORKFLOW_POLICY_KEY}`}))`;

    const rows = await tx.$queryRaw<Array<{ id: string; value_json: unknown }>>`
      SELECT id, value_json
      FROM system_settings
      WHERE key = ${JOURNAL_WORKFLOW_POLICY_KEY}
      FOR SHARE
    `;

    const config =
      rows.length === 0
        ? { ...DEFAULT_JOURNAL_WORKFLOW_POLICY }
        : this.validateWorkflowPolicyConfig(rows[0].value_json);

    return {
      ...config,
      capturedAt: new Date().toISOString(),
    };
  }

  /**
   * Acquires exclusive transaction-level advisory lock and FOR UPDATE row lock
   * when creating or updating finance.journal_workflow_policy.
   */
  async upsertJournalWorkflowPolicy(
    tx: Prisma.TransactionClient,
    rawConfig: unknown,
    actorId: string,
  ): Promise<JournalWorkflowPolicyConfig> {
    const validated = this.validateWorkflowPolicyConfig(rawConfig);

    await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtext(${`system_settings:${JOURNAL_WORKFLOW_POLICY_KEY}`}))`;

    const existing = await tx.$queryRaw<Array<{ id: string }>>`
      SELECT id
      FROM system_settings
      WHERE key = ${JOURNAL_WORKFLOW_POLICY_KEY}
      FOR UPDATE
    `;

    if (existing.length > 0) {
      await tx.systemSetting.update({
        where: { id: existing[0].id },
        data: {
          valueJson: validated as unknown as Prisma.InputJsonValue,
          updatedById: actorId,
        },
      });
    } else {
      await tx.systemSetting.create({
        data: {
          key: JOURNAL_WORKFLOW_POLICY_KEY,
          valueJson: validated as unknown as Prisma.InputJsonValue,
          description: 'Journal approval and posting workflow policy',
          updatedById: actorId,
        },
      });
    }

    return validated;
  }
}
