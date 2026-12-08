import {
  BadRequestException,
  ConflictException,
  Injectable,
  NotFoundException,
  UnprocessableEntityException,
} from '@nestjs/common';
import { ApprovalEntityType, Prisma } from '@prisma/client';
import { PrismaService } from '../database/prisma.service.js';
import type { ApprovalPolicyStepInputDto } from './dto/approval-policy-step-input.dto.js';
import type { CreateApprovalPolicyDto } from './dto/create-approval-policy.dto.js';
import type { ListApprovalPoliciesQueryDto } from './dto/list-approval-policies-query.dto.js';
import type { UpdateApprovalPolicyDto } from './dto/update-approval-policy.dto.js';

export interface PaginationMeta {
  page: number;
  limit: number;
  total: number;
  totalPages: number;
}

export interface PaginatedResult<T> {
  data: T[];
  meta: PaginationMeta;
}

interface LockedPolicyRow {
  id: string;
  code: string;
  name: string;
  entity_type: ApprovalEntityType;
  currency_id: string | null;
  min_amount: Prisma.Decimal | string | null;
  max_amount: Prisma.Decimal | string | null;
  min_margin_percent: Prisma.Decimal | string | null;
  priority: number;
  is_active: boolean;
}

interface NormalizedStep {
  stepOrder: number;
  roleId: string;
  isRequired: boolean;
}

const POLICY_SELECT = {
  id: true,
  code: true,
  name: true,
  entityType: true,
  currencyId: true,
  minAmount: true,
  maxAmount: true,
  minMarginPercent: true,
  priority: true,
  isActive: true,
  createdAt: true,
  updatedAt: true,
  currency: {
    select: { id: true, code: true, name: true, decimalPlaces: true },
  },
  steps: {
    orderBy: [{ stepOrder: 'asc' }, { id: 'asc' }],
    select: {
      id: true,
      stepOrder: true,
      roleId: true,
      isRequired: true,
      role: { select: { id: true, name: true } },
    },
  },
} satisfies Prisma.ApprovalPolicySelect;

@Injectable()
export class ApprovalPoliciesService {
  constructor(private readonly prisma: PrismaService) {}

  async createPolicy(dto: CreateApprovalPolicyDto, actorId: string) {
    const code = dto.code.trim().toUpperCase();
    const name = dto.name.trim();
    const priority = dto.priority ?? 100;
    const isActive = dto.isActive ?? true;

    const normalizedSteps = this.validateAndNormalizeSteps(dto.steps);
    const thresholds = this.validateThresholds(
      dto.minAmount ?? null,
      dto.maxAmount ?? null,
      dto.minMarginPercent ?? null,
    );

    try {
      return await this.prisma.$transaction(async (tx) => {
        if (dto.currencyId) {
          await this.lockAndValidateActiveCurrency(tx, dto.currencyId);
        }
        await this.lockAndValidateStepRoles(
          tx,
          normalizedSteps.map((s) => s.roleId),
        );

        await this.acquireExclusivePolicyLock(tx, [dto.entityType]);

        const duplicateCode = await tx.approvalPolicy.findUnique({
          where: { code },
          select: { id: true },
        });
        if (duplicateCode) {
          throw new ConflictException(
            `ApprovalPolicy with code ${code} already exists`,
          );
        }

        if (isActive) {
          await this.ensureNoActivePriorityConflict(tx, {
            entityType: dto.entityType,
            priority,
            currencyId: dto.currencyId ?? null,
          });
        }

        const created = await tx.approvalPolicy.create({
          data: {
            code,
            name,
            entityType: dto.entityType,
            currencyId: dto.currencyId ?? null,
            minAmount: thresholds.minAmount,
            maxAmount: thresholds.maxAmount,
            minMarginPercent: thresholds.minMarginPercent,
            priority,
            isActive,
            steps: {
              create: normalizedSteps.map((s) => ({
                stepOrder: s.stepOrder,
                roleId: s.roleId,
                isRequired: s.isRequired,
              })),
            },
          },
          select: POLICY_SELECT,
        });

        await this.writeAuditLog(tx, actorId, 'APPROVAL_POLICY_CREATED', {
          entityType: 'ApprovalPolicy',
          entityId: created.id,
          after: {
            code: created.code,
            name: created.name,
            entityType: created.entityType,
            currencyId: created.currencyId,
            minAmount: created.minAmount?.toString() ?? null,
            maxAmount: created.maxAmount?.toString() ?? null,
            minMarginPercent: created.minMarginPercent?.toString() ?? null,
            priority: created.priority,
            isActive: created.isActive,
            stepCount: created.steps.length,
          },
        });

        return created;
      });
    } catch (error) {
      if (
        error instanceof Prisma.PrismaClientKnownRequestError &&
        error.code === 'P2002'
      ) {
        throw new ConflictException(
          `ApprovalPolicy with code ${code} already exists`,
        );
      }
      throw error;
    }
  }

  async listRoles() {
    return this.prisma.role.findMany({
      select: { id: true, name: true, description: true },
      orderBy: { name: 'asc' },
    });
  }

  async listPolicies(
    query: ListApprovalPoliciesQueryDto,
  ): Promise<
    PaginatedResult<
      Prisma.ApprovalPolicyGetPayload<{ select: typeof POLICY_SELECT }>
    >
  > {
    const page = query.page ?? 1;
    const limit = query.limit ?? 50;
    const skip = (page - 1) * limit;

    const where: Prisma.ApprovalPolicyWhereInput = {
      ...(query.entityType ? { entityType: query.entityType } : {}),
      ...(query.currencyId ? { currencyId: query.currencyId } : {}),
      ...(query.isActive !== undefined ? { isActive: query.isActive } : {}),
      ...(query.search
        ? {
            OR: [
              { code: { contains: query.search, mode: 'insensitive' } },
              { name: { contains: query.search, mode: 'insensitive' } },
            ],
          }
        : {}),
    };

    const [data, total] = await Promise.all([
      this.prisma.approvalPolicy.findMany({
        where,
        select: POLICY_SELECT,
        orderBy: [{ entityType: 'asc' }, { priority: 'asc' }, { id: 'asc' }],
        skip,
        take: limit,
      }),
      this.prisma.approvalPolicy.count({ where }),
    ]);

    return {
      data,
      meta: {
        page,
        limit,
        total,
        totalPages: total === 0 ? 0 : Math.ceil(total / limit),
      },
    };
  }

  async getPolicyById(id: string) {
    const policy = await this.prisma.approvalPolicy.findUnique({
      where: { id },
      select: POLICY_SELECT,
    });
    if (!policy) {
      throw new NotFoundException(`ApprovalPolicy ${id} not found`);
    }
    return policy;
  }

  async updatePolicy(
    id: string,
    dto: UpdateApprovalPolicyDto,
    actorId: string,
  ) {
    const normalizedSteps =
      dto.steps !== undefined ? this.validateAndNormalizeSteps(dto.steps) : null;

    const preRead = await this.prisma.approvalPolicy.findUnique({
      where: { id },
      select: { id: true, entityType: true, currencyId: true },
    });
    if (!preRead) {
      throw new NotFoundException(`ApprovalPolicy ${id} not found`);
    }

    const effectiveCurrencyId =
      dto.currencyId !== undefined ? dto.currencyId : preRead.currencyId;

    return this.prisma.$transaction(async (tx) => {
      if (effectiveCurrencyId) {
        await this.lockAndValidateActiveCurrency(tx, effectiveCurrencyId);
      }
      if (normalizedSteps) {
        await this.lockAndValidateStepRoles(
          tx,
          normalizedSteps.map((s) => s.roleId),
        );
      }

      const lockEntityTypes = dto.entityType
        ? [preRead.entityType, dto.entityType]
        : [preRead.entityType];
      await this.acquireExclusivePolicyLock(tx, lockEntityTypes);

      const locked = await this.lockPolicyForUpdate(tx, id);
      if (dto.entityType && dto.entityType !== locked.entity_type) {
        await this.acquireExclusivePolicyLock(tx, [
          locked.entity_type,
          dto.entityType,
        ]);
      }

      const nextName = dto.name !== undefined ? dto.name.trim() : locked.name;
      const nextEntityType = dto.entityType ?? locked.entity_type;
      const nextCurrencyId =
        dto.currencyId !== undefined ? dto.currencyId : locked.currency_id;
      const nextMinAmount =
        dto.minAmount !== undefined
          ? dto.minAmount
          : locked.min_amount !== null
            ? new Prisma.Decimal(locked.min_amount).toNumber()
            : null;
      const nextMaxAmount =
        dto.maxAmount !== undefined
          ? dto.maxAmount
          : locked.max_amount !== null
            ? new Prisma.Decimal(locked.max_amount).toNumber()
            : null;
      const nextMinMarginPercent =
        dto.minMarginPercent !== undefined
          ? dto.minMarginPercent
          : locked.min_margin_percent !== null
            ? new Prisma.Decimal(locked.min_margin_percent).toNumber()
            : null;
      const nextPriority = dto.priority ?? locked.priority;
      const nextIsActive = dto.isActive ?? locked.is_active;

      const thresholds = this.validateThresholds(
        nextMinAmount,
        nextMaxAmount,
        nextMinMarginPercent,
      );

      if (nextIsActive) {
        await this.ensureNoActivePriorityConflict(tx, {
          entityType: nextEntityType,
          priority: nextPriority,
          currencyId: nextCurrencyId,
          excludeId: id,
        });
      }

      if (normalizedSteps) {
        await tx.$queryRaw`
          SELECT id FROM approval_policy_steps WHERE policy_id = ${id}::uuid FOR UPDATE
        `;
        await tx.approvalPolicyStep.deleteMany({ where: { policyId: id } });
        await tx.approvalPolicyStep.createMany({
          data: normalizedSteps.map((s) => ({
            policyId: id,
            stepOrder: s.stepOrder,
            roleId: s.roleId,
            isRequired: s.isRequired,
          })),
        });
      }

      const updated = await tx.approvalPolicy.update({
        where: { id },
        data: {
          name: nextName,
          entityType: nextEntityType,
          currencyId: nextCurrencyId,
          minAmount: thresholds.minAmount,
          maxAmount: thresholds.maxAmount,
          minMarginPercent: thresholds.minMarginPercent,
          priority: nextPriority,
          isActive: nextIsActive,
        },
        select: POLICY_SELECT,
      });

      await this.writeAuditLog(tx, actorId, 'APPROVAL_POLICY_UPDATED', {
        entityType: 'ApprovalPolicy',
        entityId: id,
        before: {
          name: locked.name,
          entityType: locked.entity_type,
          currencyId: locked.currency_id,
          priority: locked.priority,
          isActive: locked.is_active,
        },
        after: {
          name: updated.name,
          entityType: updated.entityType,
          currencyId: updated.currencyId,
          minAmount: updated.minAmount?.toString() ?? null,
          maxAmount: updated.maxAmount?.toString() ?? null,
          minMarginPercent: updated.minMarginPercent?.toString() ?? null,
          priority: updated.priority,
          isActive: updated.isActive,
          stepCount: updated.steps.length,
        },
      });

      return updated;
    });
  }

  async deactivatePolicy(id: string, actorId: string) {
    const preRead = await this.prisma.approvalPolicy.findUnique({
      where: { id },
      select: { id: true, entityType: true },
    });
    if (!preRead) {
      throw new NotFoundException(`ApprovalPolicy ${id} not found`);
    }

    return this.prisma.$transaction(async (tx) => {
      await this.acquireExclusivePolicyLock(tx, [preRead.entityType]);
      const locked = await this.lockPolicyForUpdate(tx, id);
      if (!locked.is_active) {
        throw new ConflictException(
          `ApprovalPolicy ${id} is already inactive`,
        );
      }

      const updated = await tx.approvalPolicy.update({
        where: { id },
        data: { isActive: false },
        select: POLICY_SELECT,
      });

      await this.writeAuditLog(tx, actorId, 'APPROVAL_POLICY_DEACTIVATED', {
        entityType: 'ApprovalPolicy',
        entityId: id,
        before: { isActive: true },
        after: { isActive: false },
      });

      return updated;
    });
  }

  private validateAndNormalizeSteps(
    steps: ApprovalPolicyStepInputDto[],
  ): NormalizedStep[] {
    if (!steps || steps.length === 0) {
      throw new UnprocessableEntityException(
        'ApprovalPolicy must define at least one step',
      );
    }

    const sorted = [...steps].sort((a, b) => a.stepOrder - b.stepOrder);
    for (let i = 0; i < sorted.length; i += 1) {
      if (sorted[i].stepOrder !== i + 1) {
        throw new UnprocessableEntityException(
          `ApprovalPolicy steps must be contiguous starting at 1 (expected ${i + 1}, got ${sorted[i].stepOrder})`,
        );
      }
    }

    const normalized = sorted.map((s) => ({
      stepOrder: s.stepOrder,
      roleId: s.roleId,
      isRequired: s.isRequired ?? true,
    }));

    if (!normalized.some((s) => s.isRequired)) {
      throw new UnprocessableEntityException(
        'ApprovalPolicy must contain at least one required step',
      );
    }

    return normalized;
  }

  private validateThresholds(
    minAmountInput: number | null,
    maxAmountInput: number | null,
    minMarginPercentInput: number | null,
  ): {
    minAmount: Prisma.Decimal | null;
    maxAmount: Prisma.Decimal | null;
    minMarginPercent: Prisma.Decimal | null;
  } {
    const minAmount =
      minAmountInput !== null ? new Prisma.Decimal(minAmountInput) : null;
    const maxAmount =
      maxAmountInput !== null ? new Prisma.Decimal(maxAmountInput) : null;
    const minMarginPercent =
      minMarginPercentInput !== null
        ? new Prisma.Decimal(minMarginPercentInput)
        : null;

    if (minAmount && minAmount.lt(0)) {
      throw new UnprocessableEntityException('minAmount cannot be negative');
    }
    if (maxAmount && maxAmount.lt(0)) {
      throw new UnprocessableEntityException('maxAmount cannot be negative');
    }
    if (minAmount && maxAmount && maxAmount.lt(minAmount)) {
      throw new UnprocessableEntityException(
        'maxAmount must be greater than or equal to minAmount',
      );
    }
    if (minMarginPercent && minMarginPercent.abs().gt(999.9999)) {
      throw new BadRequestException(
        'minMarginPercent exceeds Decimal(7,4) precision bounds',
      );
    }

    return { minAmount, maxAmount, minMarginPercent };
  }

  private async lockAndValidateActiveCurrency(
    tx: Prisma.TransactionClient,
    currencyId: string,
  ) {
    const rows = await tx.$queryRaw<Array<{ id: string; is_active: boolean }>>`
      SELECT id, is_active FROM currencies WHERE id = ${currencyId}::uuid FOR SHARE
    `;
    if (rows.length === 0) {
      throw new NotFoundException(`Currency ${currencyId} not found`);
    }
    if (!rows[0].is_active) {
      throw new UnprocessableEntityException(
        `Currency ${currencyId} is inactive`,
      );
    }
  }

  private async lockAndValidateStepRoles(
    tx: Prisma.TransactionClient,
    roleIds: string[],
  ) {
    const sortedRoleIds = Array.from(new Set(roleIds)).sort();
    for (const roleId of sortedRoleIds) {
      const roleRows = await tx.$queryRaw<Array<{ id: string }>>`
        SELECT id FROM roles WHERE id = ${roleId}::uuid FOR SHARE
      `;
      if (roleRows.length === 0) {
        throw new NotFoundException(`Role ${roleId} not found`);
      }

      const activeUserRows = await tx.$queryRaw<Array<{ id: string }>>`
        SELECT u.id
        FROM user_roles ur
        JOIN users u ON u.id = ur.user_id
        WHERE ur.role_id = ${roleId}::uuid
          AND u.is_active = true
        LIMIT 1
      `;
      if (activeUserRows.length === 0) {
        throw new UnprocessableEntityException(
          `Role ${roleId} has no active users assigned`,
        );
      }
    }
  }

  private async acquireExclusivePolicyLock(
    tx: Prisma.TransactionClient,
    entityTypes: ApprovalEntityType[],
  ) {
    const sorted = Array.from(new Set(entityTypes)).sort();
    for (const et of sorted) {
      const advisoryKey = `approval_policies:${et}`;
      await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtext(${advisoryKey}))`;
    }
  }

  private async lockPolicyForUpdate(
    tx: Prisma.TransactionClient,
    id: string,
  ): Promise<LockedPolicyRow> {
    const rows = await tx.$queryRaw<LockedPolicyRow[]>`
      SELECT
        id,
        code,
        name,
        entity_type,
        currency_id,
        min_amount,
        max_amount,
        min_margin_percent,
        priority,
        is_active
      FROM approval_policies
      WHERE id = ${id}::uuid
      FOR UPDATE
    `;
    if (rows.length === 0) {
      throw new NotFoundException(`ApprovalPolicy ${id} not found`);
    }
    return rows[0];
  }

  private async ensureNoActivePriorityConflict(
    tx: Prisma.TransactionClient,
    params: {
      entityType: ApprovalEntityType;
      priority: number;
      currencyId: string | null;
      excludeId?: string;
    },
  ) {
    const conflict = await tx.approvalPolicy.findFirst({
      where: {
        entityType: params.entityType,
        priority: params.priority,
        currencyId: params.currencyId,
        isActive: true,
        ...(params.excludeId ? { id: { not: params.excludeId } } : {}),
      },
      select: { id: true, code: true },
    });
    if (conflict) {
      throw new ConflictException(
        `Active ApprovalPolicy ${conflict.code} already exists for ${params.entityType} with priority ${params.priority} and matching currency`,
      );
    }
  }

  private async writeAuditLog(
    tx: Prisma.TransactionClient,
    userId: string,
    action: string,
    details: Record<string, unknown>,
  ) {
    await tx.auditLog.create({
      data: {
        userId,
        module: 'APPROVAL_POLICIES',
        action,
        description: JSON.stringify(details),
      },
    });
  }
}
