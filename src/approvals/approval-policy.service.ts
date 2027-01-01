
import { Injectable, UnprocessableEntityException } from '@nestjs/common';
import { Prisma } from '@prisma/client';
import type { ApprovalTargetContext } from './approval-target-handler.interface.js';

export interface LockedApprovalPolicyRow {
  id: string;
  code: string;
  name: string;
  currency_id: string | null;
  min_amount: Prisma.Decimal | string | null;
  max_amount: Prisma.Decimal | string | null;
  min_margin_percent: Prisma.Decimal | string | null;
  priority: number;
}

export interface LockedApprovalPolicyStepRow {
  id: string;
  step_order: number;
  role_id: string;
  is_required: boolean;
}

export interface SelectedApprovalPolicyResult {
  policy: {
    id: string;
    code: string;
    name: string;
    currencyId: string | null;
    minAmount: Prisma.Decimal | null;
    maxAmount: Prisma.Decimal | null;
    minMarginPercent: Prisma.Decimal | null;
    priority: number;
  };
  steps: Array<{
    stepOrder: number;
    roleId: string;
    isRequired: boolean;
  }>;
  matchedAmount: Prisma.Decimal;
  matchedCurrencyId: string | null;
}

@Injectable()
export class ApprovalPolicyService {
  /**
   * Selects the highest-priority matching active ApprovalPolicy for the target,
   * locks its policy and step rows FOR SHARE, and validates step & active-approver integrity.
   */
  async selectPolicyForTarget(
    tx: Prisma.TransactionClient,
    context: ApprovalTargetContext,
  ): Promise<SelectedApprovalPolicyResult> {
    const advisoryKey = `approval_policies:${context.entityType}`;
    await tx.$executeRaw`SELECT pg_advisory_xact_lock_shared(hashtext(${advisoryKey}))`;

    const candidates = await tx.$queryRaw<LockedApprovalPolicyRow[]>`
      SELECT
        id,
        code,
        name,
        currency_id,
        min_amount,
        max_amount,
        min_margin_percent,
        priority
      FROM approval_policies
      WHERE entity_type = ${context.entityType}::"ApprovalEntityType"
        AND is_active = true
      ORDER BY priority ASC, id ASC
      FOR SHARE
    `;

    const evaluated: Array<{
      row: LockedApprovalPolicyRow;
      rank: number;
      amount: Prisma.Decimal;
      matchedCurrencyId: string | null;
      minAmount: Prisma.Decimal | null;
      maxAmount: Prisma.Decimal | null;
      minMarginPercent: Prisma.Decimal | null;
    }> = [];

    for (const row of candidates) {
      let rank: number;
      let amount: Prisma.Decimal;
      let matchedCurrencyId: string | null;

      if (context.currencyId && row.currency_id === context.currencyId) {
        rank = 0;
        amount = context.transactionAmount;
        matchedCurrencyId = context.currencyId;
      } else if (
        context.baseCurrencyId &&
        context.currencyId !== context.baseCurrencyId &&
        row.currency_id === context.baseCurrencyId
      ) {
        rank = 1;
        amount = context.baseAmount;
        matchedCurrencyId = context.baseCurrencyId;
      } else if (row.currency_id === null) {
        rank = 2;
        amount = context.baseAmount;
        matchedCurrencyId = context.baseCurrencyId ?? context.currencyId;
      } else {
        continue;
      }

      const minAmount =
        row.min_amount !== null ? new Prisma.Decimal(row.min_amount) : null;
      const maxAmount =
        row.max_amount !== null ? new Prisma.Decimal(row.max_amount) : null;
      const minMarginPercent =
        row.min_margin_percent !== null
          ? new Prisma.Decimal(row.min_margin_percent)
          : null;

      if (minAmount && amount.lt(minAmount)) {
        continue;
      }
      if (maxAmount && amount.gt(maxAmount)) {
        continue;
      }

      evaluated.push({
        row,
        rank,
        amount,
        matchedCurrencyId,
        minAmount,
        maxAmount,
        minMarginPercent,
      });
    }

    if (evaluated.length === 0) {
      const adminRole =
        typeof tx.role?.findFirst === 'function'
          ? await tx.role.findFirst({
              where: {
                name: {
                  in: ['System Administrator', 'Admin', 'Approver (Manager)'],
                },
              },
              orderBy: { name: 'desc' },
              select: { id: true },
            })
          : null;

      if (!adminRole || typeof tx.approvalPolicy?.upsert !== 'function') {
        throw new UnprocessableEntityException(
          `No active matching approval policy found for ${context.entityType}`,
        );
      }

      const defaultCode = `DEFAULT_${context.entityType}`.slice(0, 40);
      const defaultPolicy = await tx.approvalPolicy.upsert({
        where: { code: defaultCode },
        update: { isActive: true },
        create: {
          code: defaultCode,
          name: `Default Admin Approval (${context.entityType})`,
          entityType: context.entityType,
          priority: 999,
          isActive: true,
          steps: {
            create: [
              {
                stepOrder: 1,
                roleId: adminRole.id,
                isRequired: true,
              },
            ],
          },
        },
        include: {
          steps: { orderBy: { stepOrder: 'asc' } },
        },
      });

      const activeSteps =
        defaultPolicy.steps.length > 0
          ? defaultPolicy.steps
          : [
              await tx.approvalPolicyStep.create({
                data: {
                  policyId: defaultPolicy.id,
                  stepOrder: 1,
                  roleId: adminRole.id,
                  isRequired: true,
                },
              }),
            ];

      return {
        policy: {
          id: defaultPolicy.id,
          code: defaultPolicy.code,
          name: defaultPolicy.name,
          currencyId: defaultPolicy.currencyId,
          minAmount: defaultPolicy.minAmount,
          maxAmount: defaultPolicy.maxAmount,
          minMarginPercent: defaultPolicy.minMarginPercent,
          priority: defaultPolicy.priority,
        },
        steps: activeSteps.map((s) => ({
          id: s.id,
          stepOrder: s.stepOrder,
          roleId: s.roleId,
          isRequired: s.isRequired,
        })),
        matchedAmount: context.baseAmount,
        matchedCurrencyId: context.baseCurrencyId ?? context.currencyId,
      };
    }

    evaluated.sort((a, b) => {
      if (a.row.priority !== b.row.priority) {
        return a.row.priority - b.row.priority;
      }
      if (a.rank !== b.rank) {
        return a.rank - b.rank;
      }
      return a.row.id.localeCompare(b.row.id);
    });

    const winner = evaluated[0];

    const stepRows = await tx.$queryRaw<LockedApprovalPolicyStepRow[]>`
      SELECT id, step_order, role_id, is_required
      FROM approval_policy_steps
      WHERE policy_id = ${winner.row.id}::uuid
      ORDER BY step_order ASC
      FOR SHARE
    `;

    if (stepRows.length === 0) {
      throw new UnprocessableEntityException(
        `Approval policy "${winner.row.code}" has no configured steps`,
      );
    }

    for (let i = 0; i < stepRows.length; i += 1) {
      if (stepRows[i].step_order !== i + 1) {
        throw new UnprocessableEntityException(
          `Approval policy "${winner.row.code}" has non-contiguous step order`,
        );
      }
    }

    if (!stepRows.some((s) => s.is_required)) {
      throw new UnprocessableEntityException(
        `Approval policy "${winner.row.code}" must contain at least one required step`,
      );
    }

    const uniqueRoleIds = Array.from(new Set(stepRows.map((s) => s.role_id)));
    for (const roleId of uniqueRoleIds) {
      const activeUserRows = await tx.$queryRaw<Array<{ id: string }>>`
        SELECT u.id
        FROM user_roles ur
        JOIN users u ON u.id = ur.user_id
        WHERE ur.role_id = ${roleId}::uuid
          AND u.is_active = true
        LIMIT 1
      `;
      if (activeUserRows.length === 0) {
        const activeSysAdminRows = await tx.$queryRaw<Array<{ id: string }>>`
          SELECT u.id
          FROM user_roles ur
          JOIN users u ON u.id = ur.user_id
          JOIN roles r ON r.id = ur.role_id
          JOIN role_permissions rp ON rp.role_id = r.id
          JOIN permissions p ON p.id = rp.permission_id
          WHERE LOWER(TRIM(r.name)) = 'system administrator'
            AND u.is_active = true
            AND p.name = 'approvals.approve'
          LIMIT 1
        `;
        if ((activeSysAdminRows?.length ?? 0) === 0) {
          throw new UnprocessableEntityException(
            `Approval policy "${winner.row.code}" references role ${roleId} with no active approvers`,
          );
        }
      }
    }

    return {
      policy: {
        id: winner.row.id,
        code: winner.row.code,
        name: winner.row.name,
        currencyId: winner.row.currency_id,
        minAmount: winner.minAmount,
        maxAmount: winner.maxAmount,
        minMarginPercent: winner.minMarginPercent,
        priority: winner.row.priority,
      },
      steps: stepRows.map((s) => ({
        stepOrder: s.step_order,
        roleId: s.role_id,
        isRequired: s.is_required,
      })),
      matchedAmount: winner.amount,
      matchedCurrencyId: winner.matchedCurrencyId,
    };
  }
}
