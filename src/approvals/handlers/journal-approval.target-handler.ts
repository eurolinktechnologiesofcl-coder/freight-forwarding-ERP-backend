import {
  ConflictException,
  ForbiddenException,
  Injectable,
  NotFoundException,
  UnprocessableEntityException,
} from '@nestjs/common';
import {
  ApprovalEntityType,
  type ApprovalRequest,
  JournalEntryStatus,
  JournalSourceType,
  Prisma,
} from '@prisma/client';
import type {
  ApprovalTargetContext,
  ApprovalTargetHandler,
} from '../approval-target-handler.interface.js';
import { ApprovalWorkflowPolicyService } from '../approval-workflow-policy.service.js';

interface LockedJournalRow {
  id: string;
  status: JournalEntryStatus;
  source_type: JournalSourceType;
  fiscal_year_id: string;
  accounting_period_id: string;
  currency_id: string;
  base_currency_id: string;
  total_debit_base: Prisma.Decimal | string;
  total_credit_base: Prisma.Decimal | string;
  created_by_id: string;
}

@Injectable()
export class JournalApprovalTargetHandler implements ApprovalTargetHandler {
  readonly entityType = ApprovalEntityType.JOURNAL_ENTRY;

  constructor(
    private readonly workflowPolicyService: ApprovalWorkflowPolicyService,
  ) {}

  async lockAndValidateForSubmission(
    tx: Prisma.TransactionClient,
    targetId: string,
    _actorId: string,
  ): Promise<ApprovalTargetContext> {
    // 1. system_settings (shared advisory lock + FOR SHARE)
    const workflowSnapshot =
      await this.workflowPolicyService.readAndSnapshotJournalWorkflowPolicy(tx);

    // Non-locking discovery of fiscal_year_id & accounting_period_id so locks follow
    // global order: system_settings -> accounting_configs -> fiscal_years -> accounting_periods -> journal_entries
    const preRead = await tx.$queryRaw<
      Array<{ fiscal_year_id: string; accounting_period_id: string }>
    >`
      SELECT fiscal_year_id, accounting_period_id
      FROM journal_entries
      WHERE id = ${targetId}::uuid
    `;
    if (preRead.length === 0) {
      throw new NotFoundException(`Journal entry ${targetId} not found`);
    }

    // 2. accounting_configs (FOR SHARE if active config exists)
    await tx.$queryRaw<Array<{ id: string }>>`
      SELECT id
      FROM accounting_configs
      WHERE is_active = true
      ORDER BY id ASC
      FOR SHARE
    `;

    // 3. fiscal_years (FOR SHARE)
    const fyRows = await tx.$queryRaw<Array<{ id: string; status: string }>>`
      SELECT id, status::text AS status
      FROM fiscal_years
      WHERE id = ${preRead[0].fiscal_year_id}::uuid
      FOR SHARE
    `;
    if (fyRows.length === 0 || fyRows[0].status !== 'OPEN') {
      throw new UnprocessableEntityException(
        'Journal entry fiscal year must be OPEN for approval submission',
      );
    }

    // 4. accounting_periods (FOR SHARE)
    const apRows = await tx.$queryRaw<
      Array<{ id: string; fiscal_year_id: string; status: string }>
    >`
      SELECT id, fiscal_year_id, status::text AS status
      FROM accounting_periods
      WHERE id = ${preRead[0].accounting_period_id}::uuid
      FOR SHARE
    `;
    if (
      apRows.length === 0 ||
      apRows[0].fiscal_year_id !== preRead[0].fiscal_year_id ||
      apRows[0].status !== 'OPEN'
    ) {
      throw new UnprocessableEntityException(
        'Journal entry accounting period must be OPEN for approval submission',
      );
    }

    // 5. journal_entries (FOR UPDATE)
    const jeRows = await tx.$queryRaw<LockedJournalRow[]>`
      SELECT
        id,
        status,
        source_type,
        fiscal_year_id,
        accounting_period_id,
        currency_id,
        base_currency_id,
        total_debit_base,
        total_credit_base,
        created_by_id
      FROM journal_entries
      WHERE id = ${targetId}::uuid
      FOR UPDATE
    `;
    if (jeRows.length === 0) {
      throw new NotFoundException(`Journal entry ${targetId} not found`);
    }
    const je = jeRows[0];

    if (
      fyRows[0].id !== je.fiscal_year_id ||
      apRows[0].id !== je.accounting_period_id ||
      apRows[0].fiscal_year_id !== je.fiscal_year_id
    ) {
      throw new ConflictException(
        `Journal entry ${targetId} calendar changed concurrently; please retry`,
      );
    }

    if (je.status !== JournalEntryStatus.DRAFT) {
      throw new ConflictException(
        `Journal entry ${targetId} cannot be submitted from status ${je.status}`,
      );
    }

    if (
      je.source_type !== JournalSourceType.MANUAL &&
      je.source_type !== JournalSourceType.REVERSAL
    ) {
      throw new UnprocessableEntityException(
        `Only MANUAL or REVERSAL journal entries can be submitted via approval (got ${je.source_type})`,
      );
    }

    if (
      je.source_type === JournalSourceType.MANUAL &&
      !workflowSnapshot.requireApprovalForManualPost
    ) {
      throw new UnprocessableEntityException(
        'Manual journal approval is not enabled in workflow policy',
      );
    }

    if (
      je.source_type === JournalSourceType.REVERSAL &&
      !workflowSnapshot.requireApprovalForReversal
    ) {
      throw new UnprocessableEntityException(
        'Reversal journal approval is not enabled in workflow policy',
      );
    }

    const lineAggRows = await tx.$queryRaw<
      Array<{
        line_count: bigint;
        sum_debit_amt: Prisma.Decimal | string;
        sum_credit_amt: Prisma.Decimal | string;
        sum_debit_base: Prisma.Decimal | string;
        sum_credit_base: Prisma.Decimal | string;
      }>
    >`
      SELECT
        COUNT(*) AS line_count,
        COALESCE(SUM(debit_amount), 0) AS sum_debit_amt,
        COALESCE(SUM(credit_amount), 0) AS sum_credit_amt,
        COALESCE(SUM(debit_base), 0) AS sum_debit_base,
        COALESCE(SUM(credit_base), 0) AS sum_credit_base
      FROM journal_entry_lines
      WHERE journal_entry_id = ${je.id}::uuid
    `;

    const agg = lineAggRows[0];
    const lineCount = Number(agg.line_count);
    const txDebit = new Prisma.Decimal(agg.sum_debit_amt);
    const txCredit = new Prisma.Decimal(agg.sum_credit_amt);
    const baseDebit = new Prisma.Decimal(agg.sum_debit_base);
    const baseCredit = new Prisma.Decimal(agg.sum_credit_base);
    const headerDebitBase = new Prisma.Decimal(je.total_debit_base);
    const headerCreditBase = new Prisma.Decimal(je.total_credit_base);

    if (lineCount < 2) {
      throw new UnprocessableEntityException(
        `Journal entry ${targetId} must have at least 2 lines before submission`,
      );
    }
    if (txDebit.lte(0) || !txDebit.eq(txCredit)) {
      throw new UnprocessableEntityException(
        `Journal entry ${targetId} transaction debits and credits must be positive and balanced`,
      );
    }
    if (
      baseDebit.lt(0) ||
      !baseDebit.eq(baseCredit) ||
      !headerDebitBase.eq(baseDebit) ||
      !headerCreditBase.eq(baseCredit)
    ) {
      throw new UnprocessableEntityException(
        `Journal entry ${targetId} base currency totals are unbalanced or out of sync with lines`,
      );
    }

    return {
      entityType: ApprovalEntityType.JOURNAL_ENTRY,
      targetId: je.id,
      createdById: je.created_by_id,
      currencyId: je.currency_id,
      baseCurrencyId: je.base_currency_id,
      transactionAmount: txDebit,
      baseAmount: headerDebitBase,
      workflowPolicySnapshot: workflowSnapshot as unknown as Prisma.InputJsonValue,
    };
  }

  async lockTargetForDecision(
    tx: Prisma.TransactionClient,
    targetId: string,
  ): Promise<ApprovalTargetContext> {
    const jeRows = await tx.$queryRaw<LockedJournalRow[]>`
      SELECT
        id,
        status,
        source_type,
        fiscal_year_id,
        accounting_period_id,
        currency_id,
        base_currency_id,
        total_debit_base,
        total_credit_base,
        created_by_id
      FROM journal_entries
      WHERE id = ${targetId}::uuid
      FOR UPDATE
    `;

    if (jeRows.length === 0) {
      throw new NotFoundException(`Journal entry ${targetId} not found`);
    }
    const je = jeRows[0];

    if (je.status !== JournalEntryStatus.PENDING_APPROVAL) {
      throw new ConflictException(
        `Journal entry ${targetId} is in status ${je.status}, expected PENDING_APPROVAL`,
      );
    }

    return {
      entityType: ApprovalEntityType.JOURNAL_ENTRY,
      targetId: je.id,
      createdById: je.created_by_id,
      currencyId: je.currency_id,
      baseCurrencyId: je.base_currency_id,
      transactionAmount: new Prisma.Decimal(je.total_debit_base),
      baseAmount: new Prisma.Decimal(je.total_debit_base),
      workflowPolicySnapshot: null,
    };
  }

  async onRequestSubmitted(
    tx: Prisma.TransactionClient,
    context: ApprovalTargetContext,
    _request: ApprovalRequest,
  ): Promise<void> {
    await tx.journalEntry.update({
      where: { id: context.targetId },
      data: { status: JournalEntryStatus.PENDING_APPROVAL },
    });
  }

  async onRequestApproved(
    _tx: Prisma.TransactionClient,
    _context: ApprovalTargetContext,
    _request: ApprovalRequest,
  ): Promise<void> {
    // JournalEntryStatus has no APPROVED enum value; journal remains PENDING_APPROVAL
    // until separate journals.post execution in Stage 3A.5-D.
  }

  async onRequestRejected(
    tx: Prisma.TransactionClient,
    context: ApprovalTargetContext,
    _request: ApprovalRequest,
    _reason: string,
  ): Promise<void> {
    await tx.journalEntry.update({
      where: { id: context.targetId },
      data: { status: JournalEntryStatus.DRAFT },
    });
  }

  validateMakerChecker(
    actorId: string,
    context: ApprovalTargetContext,
    request: ApprovalRequest,
  ): void {
    const snapshot = this.workflowPolicyService.validateWorkflowPolicySnapshot(
      request.workflowPolicySnapshot,
    );
    if (
      !snapshot.allowCreatorToApprove &&
      (actorId === context.createdById || actorId === request.requestedById)
    ) {
      throw new ForbiddenException(
        'Creator or submitter cannot approve, reject, or skip their own journal approval request',
      );
    }
  }

  buildTargetCreateFields(
    targetId: string,
  ): Partial<Prisma.ApprovalRequestUncheckedCreateInput> {
    return { journalEntryId: targetId };
  }

  buildPendingTargetWhere(targetId: string): Prisma.ApprovalRequestWhereInput {
    return { journalEntryId: targetId };
  }
}
