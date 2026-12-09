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
} from '@prisma/client';
import type {
  ApprovalTargetContext,
  ApprovalTargetHandler,
} from '../approval-target-handler.interface.js';

interface LockedAccountingConfigRow {
  id: string;
  base_currency_id: string;
}

interface LockedCostingRow {
  id: string;
  costing_no: string;
  enquiry_id: string;
  current_version_id: string | null;
}

interface LockedCostingVersionRow {
  id: string;
  costing_id: string;
  version_no: number;
  currency_id: string;
  exchange_rate_snapshot: Prisma.Decimal | string;
  total_buying: Prisma.Decimal | string;
  margin_amount: Prisma.Decimal | string;
  margin_percent: Prisma.Decimal | string;
  total_selling: Prisma.Decimal | string;
  valid_until: Date;
  status: CostingVersionStatus;
  is_locked: boolean;
  created_by_id: string | null;
}

@Injectable()
export class CostingVersionApprovalTargetHandler
  implements ApprovalTargetHandler
{
  readonly entityType = ApprovalEntityType.COSTING_VERSION;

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

    // Non-locking discovery for canonical lock ordering matching CostingsService:
    // SalesEnquiry -> Currencies -> ChargeCodes -> Vendors -> VendorRateRequests -> VendorRateResponseLines -> Costings -> CostingVersions
    const preRead = await tx.costingVersion.findUnique({
      where: { id: targetId },
      select: {
        id: true,
        costingId: true,
        currencyId: true,
        costing: { select: { enquiryId: true } },
        lines: {
          select: {
            chargeCodeId: true,
            vendorId: true,
            currencyId: true,
            vendorRateResponseLineId: true,
            vendorRateResponseLine: {
              select: {
                rateResponse: {
                  select: {
                    recipient: { select: { rateRequestId: true } },
                  },
                },
              },
            },
          },
        },
      },
    });
    if (!preRead) {
      throw new NotFoundException(`CostingVersion ${targetId} not found`);
    }

    // 2. sales_enquiries (FOR SHARE)
    const enqRows = await tx.$queryRaw<
      Array<{ id: string; status: EnquiryStatus }>
    >`
      SELECT id, status
      FROM sales_enquiries
      WHERE id = ${preRead.costing.enquiryId}::uuid
      FOR SHARE
    `;
    if (enqRows.length === 0) {
      throw new NotFoundException(
        `SalesEnquiry ${preRead.costing.enquiryId} not found`,
      );
    }
    if (
      mode === 'SUBMISSION' &&
      enqRows[0].status === EnquiryStatus.CANCELLED
    ) {
      throw new ConflictException(
        `Cannot submit CostingVersion ${targetId} for a CANCELLED SalesEnquiry`,
      );
    }

    // 3. currencies (FOR SHARE, sorted UUID)
    const currencyIds = Array.from(
      new Set([
        preRead.currencyId,
        ...preRead.lines.map((l) => l.currencyId),
      ]),
    ).sort();
    const headerCurrencyScale = new Map<string, number>();
    for (const cId of currencyIds) {
      const cRows = await tx.$queryRaw<
        Array<{ id: string; decimal_places: number; is_active: boolean }>
      >`
        SELECT id, decimal_places, is_active
        FROM currencies
        WHERE id = ${cId}::uuid
        FOR SHARE
      `;
      if (cRows.length === 0 || (mode === 'SUBMISSION' && !cRows[0].is_active)) {
        throw new UnprocessableEntityException(
          `Currency ${cId} is missing or inactive`,
        );
      }
      headerCurrencyScale.set(cId, Math.min(cRows[0].decimal_places, 4));
    }

    // 4. charge_codes (FOR SHARE, sorted UUID)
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

    // 5. vendors (FOR SHARE, sorted UUID)
    const vendorIds = Array.from(
      new Set(
        preRead.lines
          .map((l) => l.vendorId)
          .filter((v): v is string => Boolean(v)),
      ),
    ).sort();
    for (const vId of vendorIds) {
      const vRows = await tx.$queryRaw<
        Array<{ id: string; is_active: boolean }>
      >`
        SELECT id, is_active FROM vendors WHERE id = ${vId}::uuid FOR SHARE
      `;
      if (vRows.length === 0 || (mode === 'SUBMISSION' && !vRows[0].is_active)) {
        throw new UnprocessableEntityException(
          `Vendor ${vId} is missing or inactive`,
        );
      }
    }

    // 6. vendor_rate_requests & vendor_rate_response_lines (FOR SHARE, sorted UUID)
    const rateRequestIds = Array.from(
      new Set(
        preRead.lines
          .map(
            (l) =>
              l.vendorRateResponseLine?.rateResponse.recipient.rateRequestId,
          )
          .filter((v): v is string => Boolean(v)),
      ),
    ).sort();
    for (const rrId of rateRequestIds) {
      await tx.$queryRaw`
        SELECT id FROM vendor_rate_requests WHERE id = ${rrId}::uuid FOR SHARE
      `;
    }

    const responseLineIds = Array.from(
      new Set(
        preRead.lines
          .map((l) => l.vendorRateResponseLineId)
          .filter((v): v is string => Boolean(v)),
      ),
    ).sort();
    for (const rlId of responseLineIds) {
      const rlRows = await tx.$queryRaw<
        Array<{ id: string; is_selected: boolean }>
      >`
        SELECT id, is_selected
        FROM vendor_rate_response_lines
        WHERE id = ${rlId}::uuid
        FOR SHARE
      `;
      if (rlRows.length === 0) {
        throw new UnprocessableEntityException(
          `Linked VendorRateResponseLine ${rlId} not found`,
        );
      }
      if (mode === 'SUBMISSION' && !rlRows[0].is_selected) {
        throw new UnprocessableEntityException(
          `Linked VendorRateResponseLine ${rlId} is no longer selected`,
        );
      }
    }

    // 7. costings (FOR UPDATE) -> costing_versions (FOR UPDATE)
    const costingRows = await tx.$queryRaw<LockedCostingRow[]>`
      SELECT id, costing_no, enquiry_id, current_version_id
      FROM costings
      WHERE id = ${preRead.costingId}::uuid
      FOR UPDATE
    `;
    const costing = costingRows[0];
    if (!costing) {
      throw new NotFoundException(`Costing ${preRead.costingId} not found`);
    }

    const versionRows = await tx.$queryRaw<LockedCostingVersionRow[]>`
      SELECT
        id,
        costing_id,
        version_no,
        currency_id,
        exchange_rate_snapshot,
        total_buying,
        margin_amount,
        margin_percent,
        total_selling,
        valid_until,
        status,
        is_locked,
        created_by_id
      FROM costing_versions
      WHERE id = ${targetId}::uuid
        AND costing_id = ${preRead.costingId}::uuid
      FOR UPDATE
    `;
    const version = versionRows[0];
    if (!version) {
      throw new NotFoundException(`CostingVersion ${targetId} not found`);
    }

    if (mode === 'SUBMISSION') {
      if (costing.current_version_id !== version.id) {
        throw new ConflictException(
          `CostingVersion ${version.id} is not the current version of Costing ${costing.id}`,
        );
      }
      if (
        version.status !== CostingVersionStatus.DRAFT ||
        version.is_locked
      ) {
        throw new ConflictException(
          `CostingVersion ${version.id} cannot be submitted (status: ${version.status}, isLocked: ${version.is_locked})`,
        );
      }

      const fx = new Prisma.Decimal(version.exchange_rate_snapshot);
      if (fx.lte(0)) {
        throw new UnprocessableEntityException(
          `CostingVersion ${version.id} has non-positive exchangeRateSnapshot`,
        );
      }

      const lines = await tx.costingLine.findMany({
        where: { costingVersionId: version.id },
        include: {
          vendorRateResponseLine: {
            select: {
              id: true,
              isSelected: true,
              amount: true,
              chargeCodeId: true,
              currencyId: true,
              rateResponse: {
                select: {
                  id: true,
                  recipientId: true,
                },
              },
            },
          },
        },
      });
      if (lines.length === 0) {
        throw new UnprocessableEntityException(
          `CostingVersion ${version.id} must contain at least one costing line before submission`,
        );
      }

      for (const l of lines) {
        if (!l.buyingRate.plus(l.margin).eq(l.sellingRate)) {
          throw new UnprocessableEntityException(
            `CostingLine ${l.lineNo} margin is inconsistent with buyingRate and sellingRate`,
          );
        }
        if (l.vendorRateResponseLineId) {
          const rl = l.vendorRateResponseLine;
          if (!rl || !rl.isSelected) {
            throw new UnprocessableEntityException(
              `CostingLine ${l.lineNo} references unselected VendorRateResponseLine`,
            );
          }
          const latestRev = await tx.vendorRateResponse.findFirst({
            where: { recipientId: rl.rateResponse.recipientId },
            orderBy: { revisionNo: 'desc' },
            select: { id: true },
          });
          if (!latestRev || latestRev.id !== rl.rateResponse.id) {
            throw new UnprocessableEntityException(
              `CostingLine ${l.lineNo} references a superseded VendorRateResponse revision`,
            );
          }
        }
      }
    } else if (version.status !== CostingVersionStatus.PENDING_APPROVAL) {
      throw new ConflictException(
        `CostingVersion ${version.id} is ${version.status}, expected PENDING_APPROVAL`,
      );
    }

    const totalSelling = new Prisma.Decimal(version.total_selling);
    const fx = new Prisma.Decimal(version.exchange_rate_snapshot);
    const baseScale = baseCurrencyId
      ? (headerCurrencyScale.get(baseCurrencyId) ?? 4)
      : 4;
    const baseAmount =
      baseCurrencyId && version.currency_id === baseCurrencyId
        ? totalSelling
        : totalSelling.mul(fx).toDecimalPlaces(baseScale);

    return {
      entityType: ApprovalEntityType.COSTING_VERSION,
      targetId: version.id,
      createdById: version.created_by_id ?? actorId ?? '',
      currencyId: version.currency_id,
      baseCurrencyId,
      transactionAmount: totalSelling,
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
    await tx.costingVersion.update({
      where: { id: context.targetId },
      data: {
        status: CostingVersionStatus.PENDING_APPROVAL,
        isLocked: true,
      },
    });

    await tx.auditLog.create({
      data: {
        userId: request.requestedById,
        module: 'COSTINGS',
        action: 'COSTING_VERSION_SUBMITTED',
        description: JSON.stringify({
          costingVersionId: context.targetId,
          approvalRequestId: request.id,
          transactionAmount: context.transactionAmount.toFixed(4),
          baseAmount: context.baseAmount.toFixed(4),
          currencyId: context.currencyId,
          previousStatus: CostingVersionStatus.DRAFT,
          resultingStatus: CostingVersionStatus.PENDING_APPROVAL,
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
    await tx.costingVersion.update({
      where: { id: context.targetId },
      data: {
        status: CostingVersionStatus.APPROVED,
        isLocked: true,
        approvedById: finalStep.actedById,
        approvedAt,
      },
    });

    await tx.auditLog.create({
      data: {
        userId: finalStep.actedById,
        module: 'COSTINGS',
        action: 'COSTING_VERSION_APPROVED',
        description: JSON.stringify({
          costingVersionId: context.targetId,
          approvalRequestId: request.id,
          approvedById: finalStep.actedById,
          previousStatus: CostingVersionStatus.PENDING_APPROVAL,
          resultingStatus: CostingVersionStatus.APPROVED,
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

    await tx.costingVersion.update({
      where: { id: context.targetId },
      data: {
        status: CostingVersionStatus.REJECTED,
        isLocked: true,
      },
    });

    await tx.auditLog.create({
      data: {
        userId: actorId,
        module: 'COSTINGS',
        action: 'COSTING_VERSION_REJECTED',
        description: JSON.stringify({
          costingVersionId: context.targetId,
          approvalRequestId: request.id,
          reason,
          previousStatus: CostingVersionStatus.PENDING_APPROVAL,
          resultingStatus: CostingVersionStatus.REJECTED,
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
        'Creator or submitter cannot approve, reject, or skip their own costing approval request',
      );
    }
  }

  buildTargetCreateFields(
    targetId: string,
  ): Partial<Prisma.ApprovalRequestUncheckedCreateInput> {
    return { costingVersionId: targetId };
  }

  buildPendingTargetWhere(targetId: string): Prisma.ApprovalRequestWhereInput {
    return { costingVersionId: targetId };
  }
}
