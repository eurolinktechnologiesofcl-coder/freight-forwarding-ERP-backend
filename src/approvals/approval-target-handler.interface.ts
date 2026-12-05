import type {
  ApprovalEntityType,
  ApprovalRequest,
  Prisma,
} from '@prisma/client';

export interface ApprovalTargetContext {
  entityType: ApprovalEntityType;
  targetId: string;
  createdById: string;
  currencyId: string | null;
  baseCurrencyId: string | null;
  transactionAmount: Prisma.Decimal;
  baseAmount: Prisma.Decimal;
  workflowPolicySnapshot: Prisma.InputJsonValue | null;
}

export interface ApprovalTargetHandler {
  readonly entityType: ApprovalEntityType;

  /**
   * Acquires target locks in canonical global lock order before approval_requests
   * and validates that the target is eligible for submission.
   */
  lockAndValidateForSubmission(
    tx: Prisma.TransactionClient,
    targetId: string,
    actorId: string,
  ): Promise<ApprovalTargetContext>;

  /**
   * Acquires target locks in canonical global lock order before approval_requests
   * for approve/reject/skip operations.
   */
  lockTargetForDecision(
    tx: Prisma.TransactionClient,
    targetId: string,
  ): Promise<ApprovalTargetContext>;

  onRequestSubmitted(
    tx: Prisma.TransactionClient,
    context: ApprovalTargetContext,
    request: ApprovalRequest,
  ): Promise<void>;

  onRequestApproved(
    tx: Prisma.TransactionClient,
    context: ApprovalTargetContext,
    request: ApprovalRequest,
  ): Promise<void>;

  onRequestRejected(
    tx: Prisma.TransactionClient,
    context: ApprovalTargetContext,
    request: ApprovalRequest,
    reason: string,
  ): Promise<void>;

  validateMakerChecker(
    actorId: string,
    context: ApprovalTargetContext,
    request: ApprovalRequest,
  ): void;

  buildTargetCreateFields(
    targetId: string,
  ): Partial<Prisma.ApprovalRequestUncheckedCreateInput>;

  buildPendingTargetWhere(targetId: string): Prisma.ApprovalRequestWhereInput;
}
