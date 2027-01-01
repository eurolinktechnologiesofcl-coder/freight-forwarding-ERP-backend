import {
  ConflictException,
  ForbiddenException,
  Injectable,
  NotFoundException,
  UnprocessableEntityException,
} from '@nestjs/common';
import {
  ApprovalActionType,
  ApprovalEntityType,
  type ApprovalRequest,
  ApprovalRequestStatus,
  ApprovalStepStatus,
  Prisma,
} from '@prisma/client';
import { PrismaService } from '../database/prisma.service.js';
import type { AuthenticatedUser } from '../auth/strategies/jwt.strategy.js';
import { ApprovalPolicyService } from './approval-policy.service.js';
import type { ApprovalTargetContext } from './approval-target-handler.interface.js';
import { ApprovalTargetHandlerRegistry } from './approval-target-handler.registry.js';
import type { ApproveApprovalDto } from './dto/approve-approval.dto.js';
import type { ListApprovalRequestsDto } from './dto/list-approval-requests.dto.js';
import type { RejectApprovalDto } from './dto/reject-approval.dto.js';
import type { SkipApprovalDto } from './dto/skip-approval.dto.js';

interface LockedApprovalRequestRow {
  id: string;
  entity_type: ApprovalEntityType;
  policy_id: string | null;
  policy_code_snapshot: string | null;
  policy_name_snapshot: string | null;
  min_amount_snapshot: Prisma.Decimal | null;
  max_amount_snapshot: Prisma.Decimal | null;
  min_margin_percent_snapshot: Prisma.Decimal | null;
  currency_id_snapshot: string | null;
  requested_by_id: string;
  amount: Prisma.Decimal | null;
  currency_id: string | null;
  current_step: number;
  total_steps: number;
  status: ApprovalRequestStatus;
  costing_version_id: string | null;
  quotation_version_id: string | null;
  job_id: string | null;
  journal_entry_id: string | null;
  ap_bill_id: string | null;
  ap_payment_id: string | null;
  ap_payment_batch_id: string | null;
  workflow_policy_snapshot: Prisma.JsonValue | null;
  created_at: Date;
  updated_at: Date;
}

interface LockedApprovalStepRow {
  id: string;
  approval_request_id: string;
  step_order: number;
  required_role_id: string;
  is_required: boolean;
  status: ApprovalStepStatus;
  acted_by_id: string | null;
  acted_at: Date | null;
  comment: string | null;
}

const REQUEST_INCLUDE = {
  requestedBy: { select: { id: true, name: true, email: true } },
  currency: { select: { id: true, code: true, name: true, decimalPlaces: true } },
  quotationVersion: {
    select: {
      id: true,
      versionNo: true,
      quotation: { select: { id: true, quotationNo: true } },
    },
  },
  costingVersion: {
    select: {
      id: true,
      versionNo: true,
      costing: { select: { id: true, enquiry: { select: { id: true, enquiryNo: true } } } },
    },
  },
  job: { select: { id: true, jobNo: true } },
  journalEntry: { select: { id: true, entryNumber: true } },
  apBill: { select: { id: true, billNumber: true, vendorInvoiceNumber: true } },
  apPayment: { select: { id: true, paymentNumber: true } },
  apPaymentBatch: { select: { id: true, batchNumber: true } },
  steps: {
    orderBy: { stepOrder: 'asc' as const },
    include: {
      requiredRole: { select: { id: true, name: true } },
      actedBy: { select: { id: true, name: true, email: true } },
    },
  },
  actions: {
    orderBy: [{ createdAt: 'asc' as const }, { stepOrder: 'asc' as const }],
    include: {
      actor: { select: { id: true, name: true, email: true } },
    },
  },
};

@Injectable()
export class ApprovalsService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly handlerRegistry: ApprovalTargetHandlerRegistry,
    private readonly approvalPolicyService: ApprovalPolicyService,
  ) {}

  async listRequests(query: ListApprovalRequestsDto) {
    const page = query.page ?? 1;
    const pageSize = query.pageSize ?? 25;
    const where: Prisma.ApprovalRequestWhereInput = {
      ...(query.entityType ? { entityType: query.entityType } : {}),
      ...(query.status ? { status: query.status } : {}),
      ...(query.journalEntryId ? { journalEntryId: query.journalEntryId } : {}),
    };

    const [items, total] = await Promise.all([
      this.prisma.approvalRequest.findMany({
        where,
        include: REQUEST_INCLUDE,
        orderBy: [{ createdAt: 'desc' }, { id: 'asc' }],
        skip: (page - 1) * pageSize,
        take: pageSize,
      }),
      this.prisma.approvalRequest.count({ where }),
    ]);

    return {
      items,
      total,
      page,
      pageSize,
    };
  }

  async getRequestById(id: string, actor?: AuthenticatedUser) {
    const req = await this.prisma.approvalRequest.findUnique({
      where: { id },
      include: REQUEST_INCLUDE,
    });
    if (!req) {
      throw new NotFoundException(`Approval request ${id} not found`);
    }

    if (
      req.entityType !== ApprovalEntityType.QUOTATION_VERSION ||
      !req.quotationVersionId
    ) {
      return req;
    }

    const canViewCosting = await this.canViewInternalCosting(actor);
    const version = await this.prisma.quotationVersion.findUnique({
      where: { id: req.quotationVersionId },
      select: {
        id: true,
        versionNo: true,
        status: true,
        isLocked: true,
        validUntil: true,
        exchangeRateSnapshot: true,
        subtotal: true,
        taxTotal: true,
        totalAmount: true,
        createdAt: true,
        currency: {
          select: { id: true, code: true, symbol: true, decimalPlaces: true },
        },
        documentTemplate: {
          select: { id: true, code: true, name: true, documentType: true },
        },
        quotation: {
          select: {
            id: true,
            quotationNo: true,
            status: true,
            createdAt: true,
            customer: {
              select: {
                id: true,
                code: true,
                name: true,
                contactPerson: true,
                email: true,
                phone: true,
              },
            },
            enquiry: {
              select: {
                id: true,
                enquiryNo: true,
                mode: true,
                cargoDescription: true,
                originPort: {
                  select: {
                    id: true,
                    code: true,
                    name: true,
                    country: { select: { name: true } },
                  },
                },
                destinationPort: {
                  select: {
                    id: true,
                    code: true,
                    name: true,
                    country: { select: { name: true } },
                  },
                },
                incoterm: { select: { id: true, code: true, name: true } },
                lead: {
                  select: {
                    id: true,
                    customerName: true,
                    contactPerson: true,
                    contactEmail: true,
                    contactPhone: true,
                    origin: true,
                    destination: true,
                    cargoDescription: true,
                    country: { select: { name: true } },
                    state: { select: { name: true } },
                    city: { select: { name: true } },
                  },
                },
              },
            },
          },
        },
        lines: {
          orderBy: [{ lineNo: 'asc' }, { id: 'asc' }],
          select: {
            id: true,
            lineNo: true,
            description: true,
            quantity: true,
            unitPrice: true,
            taxPercentageSnapshot: true,
            taxAmount: true,
            lineTotal: true,
            chargeCode: { select: { id: true, code: true, name: true } },
            taxType: { select: { id: true, code: true, name: true } },
          },
        },
        ...(canViewCosting
          ? {
              costingVersion: {
                select: {
                  id: true,
                  versionNo: true,
                  status: true,
                  totalBuying: true,
                  marginAmount: true,
                  marginPercent: true,
                  totalSelling: true,
                  exchangeRateSnapshot: true,
                  currency: { select: { id: true, code: true, symbol: true } },
                  costing: { select: { id: true, costingNo: true } },
                  lines: {
                    orderBy: [{ lineNo: 'asc' }, { id: 'asc' }],
                    select: {
                      id: true,
                      lineNo: true,
                      buyingRate: true,
                      margin: true,
                      sellingRate: true,
                      chargeCode: { select: { id: true, code: true, name: true } },
                      vendor: { select: { id: true, code: true, name: true } },
                      currency: { select: { id: true, code: true, symbol: true } },
                      vendorRateResponseLine: {
                        select: {
                          id: true,
                          rateResponse: {
                            select: {
                              id: true,
                              revisionNo: true,
                              recipient: {
                                select: {
                                  vendor: { select: { code: true, name: true } },
                                },
                              },
                            },
                          },
                        },
                      },
                    },
                  },
                },
              },
            }
          : {}),
      },
    });

    return {
      ...req,
      canViewInternalCosting: canViewCosting,
      quotationReview: version,
    };
  }

  private async canViewInternalCosting(
    actor?: AuthenticatedUser,
  ): Promise<boolean> {
    if (!actor?.id) {
      return false;
    }
    if (
      actor.roles?.some((r) => {
        const norm = r.trim().toLowerCase();
        return norm === 'super_admin' || norm === 'system administrator';
      })
    ) {
      return true;
    }
    const userRoles = await this.prisma.userRole.findMany({
      where: { userId: actor.id },
      select: {
        role: {
          select: {
            rolePermissions: {
              select: { permission: { select: { name: true } } },
            },
          },
        },
      },
    });
    const permNames = new Set(
      userRoles.flatMap((ur) =>
        ur.role.rolePermissions.map((rp) => rp.permission.name),
      ),
    );
    return permNames.has('costings.read') || permNames.has('approvals.approve');
  }

  async submitTargetApproval(
    entityType: ApprovalEntityType,
    targetId: string,
    actorId: string,
    options?: {
      comment?: string;
      workflowPolicySnapshot?: Prisma.InputJsonValue;
    },
  ) {
    const handler = this.handlerRegistry.getHandler(entityType);

    try {
      return await this.prisma.$transaction(async (tx) => {
        const context = await handler.lockAndValidateForSubmission(
          tx,
          targetId,
          actorId,
        );

        const existingPending = await tx.approvalRequest.findFirst({
          where: {
            ...handler.buildPendingTargetWhere(targetId),
            status: ApprovalRequestStatus.PENDING,
          },
          select: { id: true },
        });
        if (existingPending) {
          throw new ConflictException(
            `An active PENDING approval request already exists for ${entityType} ${targetId}`,
          );
        }

        const selected = await this.approvalPolicyService.selectPolicyForTarget(
          tx,
          context,
        );

        const workflowPolicySnapshot =
          options?.workflowPolicySnapshot ?? context.workflowPolicySnapshot;

        const created = await tx.approvalRequest.create({
          data: {
            entityType,
            policyId: selected.policy.id,
            policyCodeSnapshot: selected.policy.code,
            policyNameSnapshot: selected.policy.name,
            minAmountSnapshot: selected.policy.minAmount,
            maxAmountSnapshot: selected.policy.maxAmount,
            minMarginPercentSnapshot: selected.policy.minMarginPercent,
            currencyIdSnapshot: selected.policy.currencyId,
            requestedById: actorId,
            amount: selected.matchedAmount,
            currencyId: selected.matchedCurrencyId,
            currentStep: 1,
            totalSteps: selected.steps.length,
            status: ApprovalRequestStatus.PENDING,
            ...(workflowPolicySnapshot !== null
              ? { workflowPolicySnapshot }
              : {}),
            ...handler.buildTargetCreateFields(targetId),
            steps: {
              create: selected.steps.map((s) => ({
                stepOrder: s.stepOrder,
                requiredRoleId: s.roleId,
                isRequired: s.isRequired,
                status: ApprovalStepStatus.PENDING,
              })),
            },
          },
        });

        await tx.approvalAction.create({
          data: {
            approvalRequestId: created.id,
            stepOrder: 1,
            actorId,
            action: ApprovalActionType.SUBMITTED,
            ...(options?.comment ? { comment: options.comment } : {}),
          },
        });

        await handler.onRequestSubmitted(tx, context, created);

        await tx.auditLog.create({
          data: {
            userId: actorId,
            module: 'APPROVALS',
            action: 'APPROVAL_REQUEST_CREATED',
            description: JSON.stringify({
              approvalRequestId: created.id,
              entityType,
              targetId,
              policyId: selected.policy.id,
              policyCode: selected.policy.code,
              totalSteps: selected.steps.length,
              amount: selected.matchedAmount.toFixed(6),
              currencyId: selected.matchedCurrencyId,
              previousStatus: null,
              resultingStatus: ApprovalRequestStatus.PENDING,
              timestamp: new Date().toISOString(),
            }),
          },
        });

        return tx.approvalRequest.findUniqueOrThrow({
          where: { id: created.id },
          include: REQUEST_INCLUDE,
        });
      });
    } catch (err) {
      this.rethrowConcurrencyConflict(err);
    }
  }

  async approveRequest(
    approvalRequestId: string,
    dto: ApproveApprovalDto,
    actorId: string,
  ) {
    const preRead = await this.preReadRequestTarget(approvalRequestId);
    const handler = this.handlerRegistry.getHandler(preRead.entityType);

    try {
      return await this.prisma.$transaction(async (tx) => {
        const { context, request, steps, currentStep } =
          await this.lockAndValidateDecisionState(
            tx,
            approvalRequestId,
            preRead.targetId,
            handler,
            actorId,
            { allowSystemAdminOverride: true },
          );

        const now = new Date();
        const comment = dto.comment && dto.comment.length > 0 ? dto.comment : null;

        await tx.approvalRequestStep.update({
          where: { id: currentStep.id },
          data: {
            status: ApprovalStepStatus.APPROVED,
            actedById: actorId,
            actedAt: now,
            comment,
          },
        });

        await tx.approvalAction.create({
          data: {
            approvalRequestId: request.id,
            stepOrder: currentStep.step_order,
            actorId,
            action: ApprovalActionType.APPROVED,
            comment,
          },
        });

        const isFinalStep = request.currentStep === request.totalSteps;
        const updatedRequest = await tx.approvalRequest.update({
          where: { id: request.id },
          data: isFinalStep
            ? { status: ApprovalRequestStatus.APPROVED }
            : { currentStep: request.currentStep + 1 },
        });

        if (isFinalStep) {
          await handler.onRequestApproved(tx, context, updatedRequest);
        }

        await tx.auditLog.create({
          data: {
            userId: actorId,
            module: 'APPROVALS',
            action: isFinalStep
              ? 'APPROVAL_REQUEST_APPROVED'
              : 'APPROVAL_STEP_APPROVED',
            description: JSON.stringify({
              approvalRequestId: request.id,
              entityType: request.entityType,
              targetId: context.targetId,
              stepOrder: currentStep.step_order,
              comment,
              previousStatus: ApprovalRequestStatus.PENDING,
              resultingStatus: updatedRequest.status,
              currentStep: updatedRequest.currentStep,
              totalSteps: updatedRequest.totalSteps,
              stepsCount: steps.length,
              timestamp: now.toISOString(),
            }),
          },
        });

        return tx.approvalRequest.findUniqueOrThrow({
          where: { id: request.id },
          include: REQUEST_INCLUDE,
        });
      });
    } catch (err) {
      this.rethrowConcurrencyConflict(err);
    }
  }

  async rejectRequest(
    approvalRequestId: string,
    dto: RejectApprovalDto,
    actorId: string,
  ) {
    const preRead = await this.preReadRequestTarget(approvalRequestId);
    const handler = this.handlerRegistry.getHandler(preRead.entityType);

    try {
      return await this.prisma.$transaction(async (tx) => {
        const { context, request, steps, currentStep } =
          await this.lockAndValidateDecisionState(
            tx,
            approvalRequestId,
            preRead.targetId,
            handler,
            actorId,
            { allowSystemAdminOverride: true },
          );

        const now = new Date();

        await tx.approvalRequestStep.update({
          where: { id: currentStep.id },
          data: {
            status: ApprovalStepStatus.REJECTED,
            actedById: actorId,
            actedAt: now,
            comment: dto.comment,
          },
        });

        await tx.approvalAction.create({
          data: {
            approvalRequestId: request.id,
            stepOrder: currentStep.step_order,
            actorId,
            action: ApprovalActionType.REJECTED,
            comment: dto.comment,
          },
        });

        const remainingPending = steps.filter(
          (s) =>
            s.step_order > currentStep.step_order &&
            s.status === ApprovalStepStatus.PENDING,
        );
        for (const rem of remainingPending) {
          const nextStatus = rem.is_required
            ? ApprovalStepStatus.REJECTED
            : ApprovalStepStatus.SKIPPED;
          const nextAction = rem.is_required
            ? ApprovalActionType.REJECTED
            : ApprovalActionType.SKIPPED;
          const cascadeComment = `Closed due to rejection at step ${currentStep.step_order}`;

          await tx.approvalRequestStep.update({
            where: { id: rem.id },
            data: {
              status: nextStatus,
              actedById: actorId,
              actedAt: now,
              comment: cascadeComment,
            },
          });

          await tx.approvalAction.create({
            data: {
              approvalRequestId: request.id,
              stepOrder: rem.step_order,
              actorId,
              action: nextAction,
              comment: cascadeComment,
            },
          });
        }

        const updatedRequest = await tx.approvalRequest.update({
          where: { id: request.id },
          data: { status: ApprovalRequestStatus.REJECTED },
        });

        await handler.onRequestRejected(tx, context, updatedRequest, dto.comment);

        await tx.auditLog.create({
          data: {
            userId: actorId,
            module: 'APPROVALS',
            action: 'APPROVAL_REQUEST_REJECTED',
            description: JSON.stringify({
              approvalRequestId: request.id,
              entityType: request.entityType,
              targetId: context.targetId,
              stepOrder: currentStep.step_order,
              comment: dto.comment,
              previousStatus: ApprovalRequestStatus.PENDING,
              resultingStatus: ApprovalRequestStatus.REJECTED,
              timestamp: now.toISOString(),
            }),
          },
        });

        return tx.approvalRequest.findUniqueOrThrow({
          where: { id: request.id },
          include: REQUEST_INCLUDE,
        });
      });
    } catch (err) {
      this.rethrowConcurrencyConflict(err);
    }
  }

  async skipStep(
    approvalRequestId: string,
    dto: SkipApprovalDto,
    actorId: string,
  ) {
    const preRead = await this.preReadRequestTarget(approvalRequestId);
    const handler = this.handlerRegistry.getHandler(preRead.entityType);

    try {
      return await this.prisma.$transaction(async (tx) => {
        const { context, request, steps, currentStep } =
          await this.lockAndValidateDecisionState(
            tx,
            approvalRequestId,
            preRead.targetId,
            handler,
            actorId,
            { allowSystemAdminOverride: false },
          );

        if (currentStep.is_required) {
          throw new UnprocessableEntityException(
            `Step ${currentStep.step_order} is required and cannot be skipped`,
          );
        }

        const isFinalStep = request.currentStep === request.totalSteps;
        if (isFinalStep) {
          const hasPriorApproved = steps.some(
            (s) =>
              s.step_order < currentStep.step_order &&
              s.status === ApprovalStepStatus.APPROVED,
          );
          if (!hasPriorApproved) {
            throw new UnprocessableEntityException(
              'Cannot skip the final step when no prior step has been approved',
            );
          }
        }

        const now = new Date();

        await tx.approvalRequestStep.update({
          where: { id: currentStep.id },
          data: {
            status: ApprovalStepStatus.SKIPPED,
            actedById: actorId,
            actedAt: now,
            comment: dto.comment,
          },
        });

        await tx.approvalAction.create({
          data: {
            approvalRequestId: request.id,
            stepOrder: currentStep.step_order,
            actorId,
            action: ApprovalActionType.SKIPPED,
            comment: dto.comment,
          },
        });

        const updatedRequest = await tx.approvalRequest.update({
          where: { id: request.id },
          data: isFinalStep
            ? { status: ApprovalRequestStatus.APPROVED }
            : { currentStep: request.currentStep + 1 },
        });

        if (isFinalStep) {
          await handler.onRequestApproved(tx, context, updatedRequest);
        }

        await tx.auditLog.create({
          data: {
            userId: actorId,
            module: 'APPROVALS',
            action: isFinalStep
              ? 'APPROVAL_REQUEST_APPROVED'
              : 'APPROVAL_STEP_SKIPPED',
            description: JSON.stringify({
              approvalRequestId: request.id,
              entityType: request.entityType,
              targetId: context.targetId,
              stepOrder: currentStep.step_order,
              comment: dto.comment,
              previousStatus: ApprovalRequestStatus.PENDING,
              resultingStatus: updatedRequest.status,
              currentStep: updatedRequest.currentStep,
              totalSteps: updatedRequest.totalSteps,
              timestamp: now.toISOString(),
            }),
          },
        });

        return tx.approvalRequest.findUniqueOrThrow({
          where: { id: request.id },
          include: REQUEST_INCLUDE,
        });
      });
    } catch (err) {
      this.rethrowConcurrencyConflict(err);
    }
  }

  private async preReadRequestTarget(approvalRequestId: string): Promise<{
    entityType: ApprovalEntityType;
    targetId: string;
  }> {
    const row = await this.prisma.approvalRequest.findUnique({
      where: { id: approvalRequestId },
      select: {
        id: true,
        entityType: true,
        costingVersionId: true,
        quotationVersionId: true,
        jobId: true,
        journalEntryId: true,
        apBillId: true,
        apPaymentId: true,
        apPaymentBatchId: true,
      },
    });
    if (!row) {
      throw new NotFoundException(
        `Approval request ${approvalRequestId} not found`,
      );
    }

    const targetId = this.extractTargetId(row.entityType, row);
    return { entityType: row.entityType, targetId };
  }

  private extractTargetId(
    entityType: ApprovalEntityType,
    row: {
      costingVersionId: string | null;
      quotationVersionId: string | null;
      jobId: string | null;
      journalEntryId: string | null;
      apBillId: string | null;
      apPaymentId: string | null;
      apPaymentBatchId: string | null;
    },
  ): string {
    switch (entityType) {
      case ApprovalEntityType.JOURNAL_ENTRY:
        if (!row.journalEntryId) {
          throw new UnprocessableEntityException('Missing journalEntryId target');
        }
        return row.journalEntryId;
      case ApprovalEntityType.AP_BILL:
        if (!row.apBillId) {
          throw new UnprocessableEntityException('Missing apBillId target');
        }
        return row.apBillId;
      case ApprovalEntityType.AP_PAYMENT:
        if (!row.apPaymentId) {
          throw new UnprocessableEntityException('Missing apPaymentId target');
        }
        return row.apPaymentId;
      case ApprovalEntityType.AP_PAYMENT_BATCH:
        if (!row.apPaymentBatchId) {
          throw new UnprocessableEntityException('Missing apPaymentBatchId target');
        }
        return row.apPaymentBatchId;
      case ApprovalEntityType.COSTING_VERSION:
        if (!row.costingVersionId) {
          throw new UnprocessableEntityException('Missing costingVersionId target');
        }
        return row.costingVersionId;
      case ApprovalEntityType.QUOTATION_VERSION:
        if (!row.quotationVersionId) {
          throw new UnprocessableEntityException(
            'Missing quotationVersionId target',
          );
        }
        return row.quotationVersionId;
      case ApprovalEntityType.JOB_CREDIT_HOLD:
      case ApprovalEntityType.JOB_REOPEN:
        if (!row.jobId) {
          throw new UnprocessableEntityException('Missing jobId target');
        }
        return row.jobId;
    }
  }

  private async lockAndValidateDecisionState(
    tx: Prisma.TransactionClient,
    approvalRequestId: string,
    expectedTargetId: string,
    handler: ReturnType<ApprovalTargetHandlerRegistry['getHandler']>,
    actorId: string,
    options: { allowSystemAdminOverride: boolean } = {
      allowSystemAdminOverride: false,
    },
  ): Promise<{
    context: ApprovalTargetContext;
    request: ApprovalRequest;
    steps: LockedApprovalStepRow[];
    currentStep: LockedApprovalStepRow;
  }> {
    // 1. Lock target in canonical order before approval_requests
    const context = await handler.lockTargetForDecision(tx, expectedTargetId);

    // 2. Lock approval_requests FOR UPDATE
    const reqRows = await tx.$queryRaw<LockedApprovalRequestRow[]>`
      SELECT *
      FROM approval_requests
      WHERE id = ${approvalRequestId}::uuid
      FOR UPDATE
    `;
    if (reqRows.length === 0) {
      throw new NotFoundException(
        `Approval request ${approvalRequestId} not found`,
      );
    }
    const rawReq = reqRows[0];

    if (rawReq.status !== ApprovalRequestStatus.PENDING) {
      throw new ConflictException(
        `Approval request ${approvalRequestId} is already in terminal status ${rawReq.status}`,
      );
    }

    const request = this.mapLockedRequestRow(rawReq);
    const actualTargetId = this.extractTargetId(request.entityType, request);
    if (actualTargetId !== expectedTargetId) {
      throw new ConflictException('Approval request target changed concurrently');
    }

    // 3. Lock approval_request_steps FOR UPDATE in deterministic order
    const steps = await tx.$queryRaw<LockedApprovalStepRow[]>`
      SELECT *
      FROM approval_request_steps
      WHERE approval_request_id = ${approvalRequestId}::uuid
      ORDER BY step_order ASC
      FOR UPDATE
    `;

    const currentStep = steps.find(
      (s) => s.step_order === request.currentStep,
    );
    if (!currentStep || currentStep.status !== ApprovalStepStatus.PENDING) {
      throw new ConflictException(
        `Approval request ${approvalRequestId} step ${request.currentStep} is no longer PENDING`,
      );
    }

    // Scoped System Administrator exception applies ONLY to approve/reject actions,
    // never to skipStep. Explicit endpoint permissions (approvals.approve /
    // approvals.reject) are still enforced by PermissionsGuard.
    let isSystemAdminOverride = false;
    if (options.allowSystemAdminOverride) {
      const adminRoleMatch = await tx.$queryRaw<Array<{ id: string }>>`
        SELECT ur.id
        FROM user_roles ur
        JOIN users u ON u.id = ur.user_id
        JOIN roles r ON r.id = ur.role_id
        WHERE ur.user_id = ${actorId}::uuid
          AND LOWER(TRIM(r.name)) = 'system administrator'
          AND u.is_active = true
        LIMIT 1
      `;
      isSystemAdminOverride = adminRoleMatch.length > 0;
    }

    if (!isSystemAdminOverride) {
      // Verify active user holds requiredRoleId
      const roleMatch = await tx.$queryRaw<Array<{ id: string }>>`
        SELECT ur.id
        FROM user_roles ur
        JOIN users u ON u.id = ur.user_id
        WHERE ur.user_id = ${actorId}::uuid
          AND ur.role_id = ${currentStep.required_role_id}::uuid
          AND u.is_active = true
        LIMIT 1
      `;
      if (roleMatch.length === 0) {
        throw new ForbiddenException(
          `User does not hold the required role for approval step ${currentStep.step_order}`,
        );
      }

      // Verify maker-checker from immutable snapshot
      handler.validateMakerChecker(actorId, context, request);
    }

    return { context, request, steps, currentStep };
  }

  private mapLockedRequestRow(row: LockedApprovalRequestRow): ApprovalRequest {
    return {
      id: row.id,
      entityType: row.entity_type,
      policyId: row.policy_id,
      policyCodeSnapshot: row.policy_code_snapshot,
      policyNameSnapshot: row.policy_name_snapshot,
      minAmountSnapshot: row.min_amount_snapshot,
      maxAmountSnapshot: row.max_amount_snapshot,
      minMarginPercentSnapshot: row.min_margin_percent_snapshot,
      currencyIdSnapshot: row.currency_id_snapshot,
      requestedById: row.requested_by_id,
      amount: row.amount,
      currencyId: row.currency_id,
      currentStep: row.current_step,
      totalSteps: row.total_steps,
      status: row.status,
      costingVersionId: row.costing_version_id,
      quotationVersionId: row.quotation_version_id,
      jobId: row.job_id,
      journalEntryId: row.journal_entry_id,
      apBillId: row.ap_bill_id,
      apPaymentId: row.ap_payment_id,
      apPaymentBatchId: row.ap_payment_batch_id,
      workflowPolicySnapshot: row.workflow_policy_snapshot,
      createdAt: row.created_at,
      updatedAt: row.updated_at,
    };
  }

  private rethrowConcurrencyConflict(err: unknown): never {
    if (err instanceof Prisma.PrismaClientKnownRequestError) {
      if (err.code === 'P2002') {
        throw new ConflictException(
          'Concurrent approval state conflict: duplicate pending request or step decision',
        );
      }
    }
    if (
      err instanceof Prisma.PrismaClientUnknownRequestError &&
      err.message.includes('23514')
    ) {
      throw new ConflictException(
        'Concurrent approval state conflict rejected by database lifecycle trigger',
      );
    }
    throw err;
  }
}
