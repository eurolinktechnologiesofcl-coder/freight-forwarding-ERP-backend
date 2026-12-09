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
  ApprovalStepStatus,
  CostingVersionStatus,
  EnquiryStatus,
  Prisma,
  QuotationStatus,
  QuotationVersionStatus,
  TaxScope,
} from '@prisma/client';
import type {
  ApprovalTargetContext,
  ApprovalTargetHandler,
} from '../approval-target-handler.interface.js';

interface LockedAccountingConfigRow {
  id: string;
  base_currency_id: string;
}

interface LockedQuotationRow {
  id: string;
  quotation_no: string;
  enquiry_id: string;
  customer_id: string | null;
  current_version_id: string | null;
  approved_version_id: string | null;
  status: QuotationStatus;
}

interface LockedQuotationVersionRow {
  id: string;
  quotation_id: string;
  version_no: number;
  costing_version_id: string | null;
  document_template_id: string | null;
  currency_id: string;
  exchange_rate_snapshot: Prisma.Decimal | string;
  subtotal: Prisma.Decimal | string;
  tax_total: Prisma.Decimal | string;
  total_amount: Prisma.Decimal | string;
  valid_until: Date;
  status: QuotationVersionStatus;
  is_locked: boolean;
  created_by_id: string | null;
}

@Injectable()
export class QuotationVersionApprovalTargetHandler
  implements ApprovalTargetHandler
{
  readonly entityType = ApprovalEntityType.QUOTATION_VERSION;

  async lockAndValidateForSubmission(
    tx: Prisma.TransactionClient,
    targetId: string,
    actorId: string,
  ): Promise<ApprovalTargetContext> {
    return this.lockAndBuildContext(tx, targetId, 'SUBMISSION', actorId);
  }

  async lockTargetForDecision(
    tx: Prisma.TransactionClient,
    targetId: string,
  ): Promise<ApprovalTargetContext> {
    return this.lockAndBuildContext(tx, targetId, 'DECISION');
  }

  private async lockAndBuildContext(
    tx: Prisma.TransactionClient,
    targetId: string,
    mode: 'SUBMISSION' | 'DECISION',
    actorId?: string,
  ): Promise<ApprovalTargetContext> {
    // 1. accounting_configs (FOR SHARE) for base currency resolution
    const cfgRows = await tx.$queryRaw<LockedAccountingConfigRow[]>`
      SELECT id, base_currency_id
      FROM accounting_configs
      WHERE is_active = true
      ORDER BY id ASC
      FOR SHARE
    `;
    let baseCurrencyId: string | null = cfgRows[0]?.base_currency_id ?? null;
    if (!baseCurrencyId) {
      const baseCur = await tx.currency.findFirst({
        where: { isBase: true, isActive: true },
        select: { id: true },
      });
      baseCurrencyId = baseCur?.id ?? null;
    }

    // Non-locking discovery for canonical lock ordering matching QuotationsService:
    // SalesEnquiry -> Customers -> Currencies -> ChargeCodes -> TaxTypes -> DocumentTemplate -> Costings -> CostingVersions -> Quotations -> QuotationVersions
    const preRead = await tx.quotationVersion.findUnique({
      where: { id: targetId },
      select: {
        id: true,
        quotationId: true,
        costingVersionId: true,
        documentTemplateId: true,
        currencyId: true,
        costingVersion: { select: { costingId: true } },
        quotation: { select: { enquiryId: true, customerId: true } },
        lines: { select: { chargeCodeId: true, taxTypeId: true } },
      },
    });
    if (!preRead) {
      throw new NotFoundException(`QuotationVersion ${targetId} not found`);
    }

    // 2. sales_enquiries (FOR SHARE)
    const enqRows = await tx.$queryRaw<
      Array<{ id: string; status: EnquiryStatus; customer_id: string | null }>
    >`
      SELECT id, status, customer_id
      FROM sales_enquiries
      WHERE id = ${preRead.quotation.enquiryId}::uuid
      FOR SHARE
    `;
    if (enqRows.length === 0) {
      throw new NotFoundException(
        `SalesEnquiry ${preRead.quotation.enquiryId} not found`,
      );
    }
    if (
      mode === 'SUBMISSION' &&
      enqRows[0].status === EnquiryStatus.CANCELLED
    ) {
      throw new ConflictException(
        `Cannot submit QuotationVersion ${targetId} for a CANCELLED SalesEnquiry`,
      );
    }

    // 3. customers (FOR SHARE)
    if (preRead.quotation.customerId) {
      const custRows = await tx.$queryRaw<
        Array<{ id: string; is_active: boolean }>
      >`
        SELECT id, is_active FROM customers WHERE id = ${preRead.quotation.customerId}::uuid FOR SHARE
      `;
      if (
        custRows.length === 0 ||
        (mode === 'SUBMISSION' && !custRows[0].is_active)
      ) {
        throw new UnprocessableEntityException(
          `Customer ${preRead.quotation.customerId} is missing or inactive`,
        );
      }
    }

    // 4. currencies (FOR SHARE, sorted UUID)
    const currencyIds = Array.from(
      new Set(
        [preRead.currencyId, baseCurrencyId].filter((v): v is string =>
          Boolean(v),
        ),
      ),
    ).sort();
    const currencyScale = new Map<string, number>();
    for (const cId of currencyIds) {
      const cRows = await tx.$queryRaw<
        Array<{ id: string; decimal_places: number; is_active: boolean }>
      >`
        SELECT id, decimal_places, is_active
        FROM currencies
        WHERE id = ${cId}::uuid
        FOR SHARE
      `;
      if (
        cRows.length === 0 ||
        (mode === 'SUBMISSION' && cId === preRead.currencyId && !cRows[0].is_active)
      ) {
        throw new UnprocessableEntityException(
          `Currency ${cId} is missing or inactive`,
        );
      }
      currencyScale.set(cId, Math.min(cRows[0].decimal_places, 4));
    }

    // 5. charge_codes (FOR SHARE, sorted UUID)
    const chargeCodeIds = Array.from(
      new Set(preRead.lines.map((l) => l.chargeCodeId)),
    ).sort();
    for (const ccId of chargeCodeIds) {
      const ccRows = await tx.$queryRaw<
        Array<{ id: string; is_active: boolean }>
      >`
        SELECT id, is_active FROM charge_codes WHERE id = ${ccId}::uuid FOR SHARE
      `;
      if (
        ccRows.length === 0 ||
        (mode === 'SUBMISSION' && !ccRows[0].is_active)
      ) {
        throw new UnprocessableEntityException(
          `ChargeCode ${ccId} is missing or inactive`,
        );
      }
    }

    // 6. tax_types (FOR SHARE, sorted UUID)
    const taxTypeIds = Array.from(
      new Set(
        preRead.lines
          .map((l) => l.taxTypeId)
          .filter((v): v is string => Boolean(v)),
      ),
    ).sort();
    for (const ttId of taxTypeIds) {
      const ttRows = await tx.$queryRaw<
        Array<{ id: string; scope: TaxScope; is_active: boolean }>
      >`
        SELECT id, scope, is_active FROM tax_types WHERE id = ${ttId}::uuid FOR SHARE
      `;
      if (
        ttRows.length === 0 ||
        (mode === 'SUBMISSION' && !ttRows[0].is_active)
      ) {
        throw new UnprocessableEntityException(
          `TaxType ${ttId} is missing or inactive`,
        );
      }
      if (
        mode === 'SUBMISSION' &&
        ttRows[0].scope !== TaxScope.PER_CHARGE_CODE
      ) {
        throw new UnprocessableEntityException(
          `TaxType ${ttId} has unsupported scope ${ttRows[0].scope}`,
        );
      }
    }

    // 7. document_templates (FOR SHARE)
    if (preRead.documentTemplateId) {
      const tplRows = await tx.$queryRaw<
        Array<{ id: string; document_type: string; is_active: boolean }>
      >`
        SELECT id, document_type, is_active
        FROM document_templates
        WHERE id = ${preRead.documentTemplateId}::uuid
        FOR SHARE
      `;
      if (
        tplRows.length === 0 ||
        (mode === 'SUBMISSION' && !tplRows[0].is_active)
      ) {
        throw new UnprocessableEntityException(
          `DocumentTemplate ${preRead.documentTemplateId} is missing or inactive`,
        );
      }
      if (mode === 'SUBMISSION') {
        const docType = tplRows[0].document_type.trim().toUpperCase();
        if (docType !== 'QUOTATION' && !docType.startsWith('QUOTATION_')) {
          throw new UnprocessableEntityException(
            `DocumentTemplate ${preRead.documentTemplateId} has unsupported documentType ${tplRows[0].document_type}`,
          );
        }
      }
    }

    // 8. costings (FOR SHARE) -> costing_versions (FOR SHARE)
    if (preRead.costingVersionId) {
      if (preRead.costingVersion?.costingId) {
        await tx.$queryRaw`
          SELECT id FROM costings WHERE id = ${preRead.costingVersion.costingId}::uuid FOR SHARE
        `;
      }
      const cvRows = await tx.$queryRaw<
        Array<{
          id: string;
          status: CostingVersionStatus;
          is_locked: boolean;
          enquiry_id: string;
        }>
      >`
        SELECT cv.id, cv.status, cv.is_locked, c.enquiry_id
        FROM costing_versions cv
        JOIN costings c ON c.id = cv.costing_id
        WHERE cv.id = ${preRead.costingVersionId}::uuid
        FOR SHARE OF cv, c
      `;
      if (cvRows.length === 0) {
        throw new UnprocessableEntityException(
          `Linked CostingVersion ${preRead.costingVersionId} not found`,
        );
      }
      if (cvRows[0].enquiry_id !== preRead.quotation.enquiryId) {
        throw new UnprocessableEntityException(
          `CostingVersion ${preRead.costingVersionId} does not belong to SalesEnquiry ${preRead.quotation.enquiryId}`,
        );
      }
      if (
        mode === 'SUBMISSION' &&
        (cvRows[0].status !== CostingVersionStatus.APPROVED ||
          !cvRows[0].is_locked)
      ) {
        throw new UnprocessableEntityException(
          `Linked CostingVersion ${preRead.costingVersionId} must be APPROVED and locked`,
        );
      }
    }

    // 9. quotations (FOR UPDATE) -> quotation_versions (FOR UPDATE)
    const quotationRows = await tx.$queryRaw<LockedQuotationRow[]>`
      SELECT
        id,
        quotation_no,
        enquiry_id,
        customer_id,
        current_version_id,
        approved_version_id,
        status
      FROM quotations
      WHERE id = ${preRead.quotationId}::uuid
      FOR UPDATE
    `;
    const quotation = quotationRows[0];
    if (!quotation) {
      throw new NotFoundException(`Quotation ${preRead.quotationId} not found`);
    }

    const versionRows = await tx.$queryRaw<LockedQuotationVersionRow[]>`
      SELECT
        id,
        quotation_id,
        version_no,
        costing_version_id,
        document_template_id,
        currency_id,
        exchange_rate_snapshot,
        subtotal,
        tax_total,
        total_amount,
        valid_until,
        status,
        is_locked,
        created_by_id
      FROM quotation_versions
      WHERE id = ${targetId}::uuid
        AND quotation_id = ${preRead.quotationId}::uuid
      FOR UPDATE
    `;
    const version = versionRows[0];
    if (!version) {
      throw new NotFoundException(`QuotationVersion ${targetId} not found`);
    }

    if (mode === 'SUBMISSION') {
      if (
        quotation.status === QuotationStatus.WON ||
        quotation.status === QuotationStatus.LOST ||
        quotation.status === QuotationStatus.EXPIRED
      ) {
        throw new ConflictException(
          `Cannot submit QuotationVersion ${version.id} for Quotation in terminal status ${quotation.status}`,
        );
      }
      if (quotation.current_version_id !== version.id) {
        throw new ConflictException(
          `QuotationVersion ${version.id} is not the current version of Quotation ${quotation.id}`,
        );
      }
      if (
        version.status !== QuotationVersionStatus.DRAFT ||
        version.is_locked
      ) {
        throw new ConflictException(
          `QuotationVersion ${version.id} cannot be submitted (status: ${version.status}, isLocked: ${version.is_locked})`,
        );
      }

      const fx = new Prisma.Decimal(version.exchange_rate_snapshot);
      if (fx.lte(0)) {
        throw new UnprocessableEntityException(
          `QuotationVersion ${version.id} has non-positive exchangeRateSnapshot`,
        );
      }

      const lines = await tx.quotationLine.findMany({
        where: { quotationVersionId: version.id },
        orderBy: { lineNo: 'asc' },
      });
      if (lines.length === 0) {
        throw new UnprocessableEntityException(
          `QuotationVersion ${version.id} must contain at least one quotation line before submission`,
        );
      }

      const scale = currencyScale.get(version.currency_id) ?? 4;
      for (const l of lines) {
        if (l.quantity.lte(0) || l.unitPrice.lt(0)) {
          throw new UnprocessableEntityException(
            `QuotationLine ${l.lineNo} has invalid quantity or unitPrice`,
          );
        }
        const expectedBase = l.quantity
          .mul(l.unitPrice)
          .toDecimalPlaces(scale, Prisma.Decimal.ROUND_HALF_UP);
        if (!expectedBase.plus(l.taxAmount).eq(l.lineTotal)) {
          throw new UnprocessableEntityException(
            `QuotationLine ${l.lineNo} lineTotal does not reconcile with quantity, unitPrice, and taxAmount`,
          );
        }
      }
    } else {
      if (
        quotation.status === QuotationStatus.WON ||
        quotation.status === QuotationStatus.LOST ||
        quotation.status === QuotationStatus.EXPIRED
      ) {
        throw new ConflictException(
          `Cannot decide approval for QuotationVersion ${version.id} because Quotation ${quotation.id} is in terminal status ${quotation.status}`,
        );
      }
      if (version.status !== QuotationVersionStatus.PENDING_APPROVAL) {
        throw new ConflictException(
          `QuotationVersion ${version.id} is ${version.status}, expected PENDING_APPROVAL`,
        );
      }
    }

    const totalAmount = new Prisma.Decimal(version.total_amount);
    const fx = new Prisma.Decimal(version.exchange_rate_snapshot);
    const baseScale = baseCurrencyId
      ? (currencyScale.get(baseCurrencyId) ?? 4)
      : 4;
    const baseAmount =
      baseCurrencyId && version.currency_id === baseCurrencyId
        ? totalAmount
        : totalAmount.mul(fx).toDecimalPlaces(baseScale);

    return {
      entityType: ApprovalEntityType.QUOTATION_VERSION,
      targetId: version.id,
      createdById: version.created_by_id ?? actorId ?? '',
      currencyId: version.currency_id,
      baseCurrencyId,
      transactionAmount: totalAmount,
      baseAmount,
      workflowPolicySnapshot: null,
    };
  }

  async onRequestSubmitted(
    tx: Prisma.TransactionClient,
    context: ApprovalTargetContext,
    request: ApprovalRequest,
  ): Promise<void> {
    // Margin-policy safety gate: fail closed if matched policy specifies minMarginPercent
    // because margin percentage formula and threshold semantics await client confirmation.
    if (request.minMarginPercentSnapshot !== null) {
      throw new UnprocessableEntityException(
        `Approval policy "${request.policyCodeSnapshot ?? request.policyId}" configures minMarginPercent, which cannot be safely evaluated until the margin percentage formula and threshold semantics are confirmed`,
      );
    }

    const now = new Date();
    const version = await tx.quotationVersion.update({
      where: { id: context.targetId },
      data: {
        status: QuotationVersionStatus.PENDING_APPROVAL,
        isLocked: true,
      },
      select: {
        quotationId: true,
        quotation: { select: { status: true } },
      },
    });

    if (version.quotation.status === QuotationStatus.DRAFT) {
      await tx.quotation.update({
        where: { id: version.quotationId },
        data: { status: QuotationStatus.PENDING_APPROVAL },
      });
    }

    await tx.auditLog.create({
      data: {
        userId: request.requestedById,
        module: 'QUOTATIONS',
        action: 'QUOTATION_VERSION_SUBMITTED',
        description: JSON.stringify({
          quotationId: version.quotationId,
          quotationVersionId: context.targetId,
          approvalRequestId: request.id,
          transactionAmount: context.transactionAmount.toFixed(4),
          baseAmount: context.baseAmount.toFixed(4),
          currencyId: context.currencyId,
          previousStatus: QuotationVersionStatus.DRAFT,
          resultingStatus: QuotationVersionStatus.PENDING_APPROVAL,
          timestamp: now.toISOString(),
        }),
      },
    });
  }

  async onRequestApproved(
    tx: Prisma.TransactionClient,
    context: ApprovalTargetContext,
    request: ApprovalRequest,
  ): Promise<void> {
    const finalStep = await tx.approvalRequestStep.findUnique({
      where: {
        approvalRequestId_stepOrder: {
          approvalRequestId: request.id,
          stepOrder: request.totalSteps,
        },
      },
      select: {
        status: true,
        actedById: true,
        actedAt: true,
      },
    });

    if (
      !finalStep ||
      finalStep.status !== ApprovalStepStatus.APPROVED ||
      !finalStep.actedById
    ) {
      throw new ConflictException(
        `Approval request ${request.id} final step is not APPROVED`,
      );
    }

    const approvedAt = finalStep.actedAt ?? new Date();
    const updatedVersion = await tx.quotationVersion.update({
      where: { id: context.targetId },
      data: {
        status: QuotationVersionStatus.APPROVED,
        isLocked: true,
        approvedById: finalStep.actedById,
        approvedAt,
      },
      select: {
        quotationId: true,
        quotation: { select: { approvedVersionId: true, status: true } },
      },
    });

    const priorApprovedId = updatedVersion.quotation.approvedVersionId;
    if (priorApprovedId && priorApprovedId !== context.targetId) {
      await tx.quotationVersion.update({
        where: { id: priorApprovedId },
        data: { status: QuotationVersionStatus.SUPERSEDED },
      });
    }

    await tx.quotation.update({
      where: { id: updatedVersion.quotationId },
      data: {
        approvedVersionId: context.targetId,
        ...(updatedVersion.quotation.status === QuotationStatus.DRAFT ||
        updatedVersion.quotation.status === QuotationStatus.PENDING_APPROVAL
          ? { status: QuotationStatus.APPROVED }
          : {}),
      },
    });

    await tx.auditLog.create({
      data: {
        userId: finalStep.actedById,
        module: 'QUOTATIONS',
        action: 'QUOTATION_VERSION_APPROVED',
        description: JSON.stringify({
          quotationId: updatedVersion.quotationId,
          quotationVersionId: context.targetId,
          approvalRequestId: request.id,
          approvedById: finalStep.actedById,
          previousApprovedVersionId: priorApprovedId,
          previousStatus: QuotationVersionStatus.PENDING_APPROVAL,
          resultingStatus: QuotationVersionStatus.APPROVED,
          timestamp: approvedAt.toISOString(),
        }),
      },
    });
  }

  async onRequestRejected(
    tx: Prisma.TransactionClient,
    context: ApprovalTargetContext,
    request: ApprovalRequest,
    reason: string,
  ): Promise<void> {
    const rejectedStep = await tx.approvalRequestStep.findUnique({
      where: {
        approvalRequestId_stepOrder: {
          approvalRequestId: request.id,
          stepOrder: request.currentStep,
        },
      },
      select: { actedById: true, actedAt: true },
    });

    const actorId = rejectedStep?.actedById ?? request.requestedById;
    const now = rejectedStep?.actedAt ?? new Date();

    const updatedVersion = await tx.quotationVersion.update({
      where: { id: context.targetId },
      data: {
        status: QuotationVersionStatus.REJECTED,
        isLocked: true,
      },
      select: {
        quotationId: true,
        quotation: { select: { approvedVersionId: true, status: true } },
      },
    });

    if (
      updatedVersion.quotation.status === QuotationStatus.PENDING_APPROVAL &&
      updatedVersion.quotation.approvedVersionId === null
    ) {
      await tx.quotation.update({
        where: { id: updatedVersion.quotationId },
        data: { status: QuotationStatus.DRAFT },
      });
    }

    await tx.auditLog.create({
      data: {
        userId: actorId,
        module: 'QUOTATIONS',
        action: 'QUOTATION_VERSION_REJECTED',
        description: JSON.stringify({
          quotationId: updatedVersion.quotationId,
          quotationVersionId: context.targetId,
          approvalRequestId: request.id,
          reason,
          previousStatus: QuotationVersionStatus.PENDING_APPROVAL,
          resultingStatus: QuotationVersionStatus.REJECTED,
          timestamp: now.toISOString(),
        }),
      },
    });
  }

  validateMakerChecker(
    actorId: string,
    context: ApprovalTargetContext,
    request: ApprovalRequest,
  ): void {
    if (actorId === context.createdById || actorId === request.requestedById) {
      throw new ForbiddenException(
        'Creator or submitter cannot approve, reject, or skip their own quotation approval request',
      );
    }
  }

  buildTargetCreateFields(
    targetId: string,
  ): Partial<Prisma.ApprovalRequestUncheckedCreateInput> {
    return { quotationVersionId: targetId };
  }

  buildPendingTargetWhere(targetId: string): Prisma.ApprovalRequestWhereInput {
    return { quotationVersionId: targetId };
  }
}
