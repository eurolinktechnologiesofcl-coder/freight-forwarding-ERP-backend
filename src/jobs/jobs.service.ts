import {
  BadRequestException,
  ConflictException,
  ForbiddenException,
  Inject,
  Injectable,
  NotFoundException,
  Optional,
  UnprocessableEntityException,
} from '@nestjs/common';
import {
  AccountType,
  ApBillStatus,
  ApprovalEntityType,
  ArInvoiceStatus,
  CreditCheckResult,
  CreditHoldReleaseType,
  JobBudgetLineApprovalStatus,
  JobBudgetLineSource,
  JobBudgetStatus,
  JobCreditCheckStatus,
  Prisma,
} from '@prisma/client';
import { ApprovalsService } from '../approvals/approvals.service.js';
import { PrismaService } from '../database/prisma.service.js';
import {
  EMAIL_PROVIDER,
  type EmailProvider,
} from '../notifications/email-provider.interface.js';
import type { CreateDirectJobDto } from './dto/create-direct-job.dto.js';
import type {
  CreateJobBudgetLineDto,
  UpdateJobBudgetLineDto,
} from './dto/job-budget-line.dto.js';
import type { ListJobsQueryDto } from './dto/list-jobs-query.dto.js';
import type { ReleaseCreditHoldDto } from './dto/release-credit-hold.dto.js';
import type { SendAgentBookingDto } from './dto/send-agent-booking.dto.js';
import { buildJobBookingPdf, type JobBookingPdfInput } from './job-pdf.util.js';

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

const JOB_INCLUDE = {
  booking: {
    select: {
      id: true,
      bookingNo: true,
      status: true,
      confirmedAt: true,
      quotationVersion: {
        select: {
          id: true,
          versionNo: true,
          quotation: {
            select: {
              id: true,
              quotationNo: true,
              enquiry: {
                select: {
                  id: true,
                  cargoDescription: true,
                  commodityDescription: true,
                  weight: true,
                  packageCount: true,
                  packageDimensions: true,
                  incoterm: { select: { code: true, name: true } },
                  lead: {
                    select: {
                      id: true,
                      origin: true,
                      destination: true,
                      notes: true,
                      operationsDetails: true,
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
  customer: {
    select: {
      id: true,
      code: true,
      name: true,
      creditProfile: {
        select: {
          id: true,
          currencyId: true,
          creditLimit: true,
          paymentTermsDays: true,
          isOnHold: true,
          holdReason: true,
        },
      },
    },
  },
  branch: {
    select: {
      id: true,
      code: true,
      name: true,
    },
  },
  originPort: {
    select: {
      id: true,
      code: true,
      name: true,
    },
  },
  destinationPort: {
    select: {
      id: true,
      code: true,
      name: true,
    },
  },
  currency: {
    select: {
      id: true,
      code: true,
      name: true,
      decimalPlaces: true,
    },
  },
  budgetLines: {
    where: { deletedAt: null },
    orderBy: { createdAt: 'asc' as const },
    select: {
      id: true,
      chargeCodeId: true,
      vendorId: true,
      quantity: true,
      unitRate: true,
      budgetCost: true,
      budgetRevenue: true,
      currencyId: true,
      exchangeRateSnapshot: true,
      notes: true,
      source: true,
      approvalStatus: true,
      createdById: true,
      updatedById: true,
      approvedById: true,
      approvedAt: true,
      createdAt: true,
      updatedAt: true,
      chargeCode: {
        select: {
          id: true,
          code: true,
          name: true,
        },
      },
      vendor: {
        select: {
          id: true,
          code: true,
          name: true,
        },
      },
      currency: {
        select: {
          code: true,
        },
      },
    },
  },
  creditChecks: {
    orderBy: { createdAt: 'desc' as const },
    take: 5,
    select: {
      id: true,
      openInvoicesAmount: true,
      unbilledJobsAmount: true,
      newJobBudgetAmount: true,
      creditLimitSnapshot: true,
      result: true,
      createdAt: true,
      checkedBy: {
        select: { id: true, name: true },
      },
    },
  },
  creditReleases: {
    orderBy: { releasedAt: 'desc' as const },
    take: 5,
    select: {
      id: true,
      releaseType: true,
      paymentReference: true,
      reason: true,
      releasedAt: true,
      releasedBy: {
        select: { id: true, name: true },
      },
    },
  },
  arInvoices: {
    where: {
      status: { in: [ArInvoiceStatus.POSTED, ArInvoiceStatus.SENT] },
    },
    select: {
      id: true,
      totalAmount: true,
      totalBase: true,
    },
  },
  additionalCosts: {
    select: {
      id: true,
      amount: true,
    },
  },
} satisfies Prisma.JobInclude;

@Injectable()
export class JobsService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly approvalsService: ApprovalsService,
    @Optional()
    @Inject(EMAIL_PROVIDER)
    private readonly emailProvider?: EmailProvider,
  ) {}

  async listJobs(
    query: ListJobsQueryDto,
  ): Promise<PaginatedResult<Prisma.JobGetPayload<{ include: typeof JOB_INCLUDE }>>> {
    const page = query.page ?? 1;
    const limit = query.limit ?? 50;
    const skip = (page - 1) * limit;

    const where: Prisma.JobWhereInput = {
      ...(query.customerId ? { customerId: query.customerId } : {}),
      ...(query.branchId ? { branchId: query.branchId } : {}),
      ...(query.operationalStatus
        ? { operationalStatus: query.operationalStatus }
        : {}),
      ...(query.creditCheckStatus
        ? { creditCheckStatus: query.creditCheckStatus }
        : {}),
      ...(query.isCreditHold !== undefined
        ? { isCreditHold: query.isCreditHold }
        : {}),
      ...(query.search
        ? {
            OR: [
              { jobNo: { contains: query.search, mode: 'insensitive' } },
              {
                booking: {
                  bookingNo: { contains: query.search, mode: 'insensitive' },
                },
              },
              {
                customer: {
                  name: { contains: query.search, mode: 'insensitive' },
                },
              },
              {
                branch: {
                  name: { contains: query.search, mode: 'insensitive' },
                },
              },
            ],
          }
        : {}),
    };

    const [data, total] = await Promise.all([
      this.prisma.job.findMany({
        where,
        include: JOB_INCLUDE,
        orderBy: [{ createdAt: 'desc' }, { id: 'asc' }],
        skip,
        take: limit,
      }),
      this.prisma.job.count({ where }),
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

  async getJobById(id: string) {
    const job = await this.prisma.job.findUnique({
      where: { id },
      include: JOB_INCLUDE,
    });
    if (!job) {
      throw new NotFoundException(`Job ${id} not found`);
    }
    return job;
  }

  async runCreditCheck(id: string, actorId: string) {
    return this.prisma.$transaction(async (tx) => {
      const locked = await tx.job.findUnique({
        where: { id },
        select: {
          id: true,
          jobNo: true,
          customerId: true,
          currencyId: true,
          exchangeRateSnapshot: true,
          budgetRevenueTotal: true,
          closureStatus: true,
          operationalStatus: true,
          creditCheckStatus: true,
          isCreditHold: true,
        },
      });

      if (!locked) {
        throw new NotFoundException(`Job ${id} not found`);
      }

      if (locked.closureStatus === 'CLOSED') {
        throw new ConflictException(
          `Cannot run credit check on closed Job ${locked.jobNo}`,
        );
      }

      const creditProfile = await tx.customerCreditProfile.findUnique({
        where: { customerId: locked.customerId },
        select: {
          id: true,
          currencyId: true,
          creditLimit: true,
          isOnHold: true,
        },
      });

      const targetCurrencyId = creditProfile?.currencyId ?? locked.currencyId;

      const toTargetAmount = (
        amount: Prisma.Decimal | string | number | null | undefined,
        jobCurrencyId: string,
        exchangeRateSnapshot: Prisma.Decimal | string | number | null | undefined,
      ): Prisma.Decimal => {
        const dec = new Prisma.Decimal(amount ?? 0);
        if (jobCurrencyId === targetCurrencyId) {
          return dec;
        }
        const fx = Number(exchangeRateSnapshot ?? 1);
        const rate = Number.isFinite(fx) && fx > 0 ? fx : 1;
        return dec.mul(rate);
      };

      const unbilledJobRows =
        typeof tx.job.findMany === 'function'
          ? await tx.job.findMany({
              where: {
                customerId: locked.customerId,
                id: { not: locked.id },
                arBillingStatus: 'UNBILLED',
                closureStatus: 'OPEN',
                operationalStatus: { not: 'CANCELLED' },
              },
              select: {
                currencyId: true,
                exchangeRateSnapshot: true,
                budgetRevenueTotal: true,
              },
            })
          : undefined;

      let unbilledJobsAmount: Prisma.Decimal;
      if (Array.isArray(unbilledJobRows)) {
        unbilledJobsAmount = unbilledJobRows.reduce(
          (sum, row) =>
            sum.add(
              toTargetAmount(
                row.budgetRevenueTotal,
                row.currencyId,
                row.exchangeRateSnapshot,
              ),
            ),
          new Prisma.Decimal(0),
        );
      } else {
        const unbilledAgg = await tx.job.aggregate({
          where: {
            customerId: locked.customerId,
            id: { not: locked.id },
            arBillingStatus: 'UNBILLED',
            closureStatus: 'OPEN',
            operationalStatus: { not: 'CANCELLED' },
          },
          _sum: {
            budgetRevenueTotal: true,
          },
        });
        unbilledJobsAmount = new Prisma.Decimal(
          unbilledAgg._sum.budgetRevenueTotal ?? 0,
        );
      }

      const openInvoicesAmount = new Prisma.Decimal(0);
      const newJobBudgetAmount = toTargetAmount(
        locked.budgetRevenueTotal,
        locked.currencyId,
        locked.exchangeRateSnapshot,
      );
      const creditLimitSnapshot = new Prisma.Decimal(
        creditProfile?.creditLimit ?? 0,
      );
      const totalExposure = openInvoicesAmount
        .add(unbilledJobsAmount)
        .add(newJobBudgetAmount);

      const exceeded =
        Boolean(creditProfile?.isOnHold) ||
        totalExposure.gt(creditLimitSnapshot);

      const checkResult = exceeded
        ? CreditCheckResult.CREDIT_HOLD
        : CreditCheckResult.PASS;
      const nextCreditStatus = exceeded
        ? JobCreditCheckStatus.ON_HOLD
        : JobCreditCheckStatus.CLEARED;

      await tx.customerCreditCheck.create({
        data: {
          customerId: locked.customerId,
          jobId: locked.id,
          currencyId: creditProfile?.currencyId ?? locked.currencyId,
          openInvoicesAmount,
          unbilledJobsAmount,
          newJobBudgetAmount,
          creditLimitSnapshot,
          result: checkResult,
          checkedById: actorId,
        },
      });

      const updated = await tx.job.update({
        where: { id: locked.id },
        data: {
          creditCheckStatus: nextCreditStatus,
          isCreditHold: exceeded,
        },
        include: JOB_INCLUDE,
      });

      await tx.auditLog.create({
        data: {
          userId: actorId,
          module: 'jobs',
          action: 'JOB_CREDIT_CHECK',
          description: JSON.stringify({
            jobId: locked.id,
            jobNo: locked.jobNo,
            result: checkResult,
            totalExposure: totalExposure.toString(),
            creditLimit: creditLimitSnapshot.toString(),
            isCreditHold: exceeded,
          }),
        },
      });

      return updated;
    });
  }

  async releaseCreditHold(
    id: string,
    dto: ReleaseCreditHoldDto,
    actorId: string,
  ) {
    if (dto.releaseType === CreditHoldReleaseType.MANAGEMENT_APPROVAL) {
      await this.approvalsService.submitTargetApproval(
        ApprovalEntityType.JOB_CREDIT_HOLD,
        id,
        actorId,
        {
          comment: dto.reason.trim(),
          workflowPolicySnapshot: { releaseReason: dto.reason.trim() },
        },
      );
      return this.getJobById(id);
    }

    if (
      dto.releaseType === CreditHoldReleaseType.ADVANCE_PAYMENT &&
      !dto.paymentReference?.trim()
    ) {
      throw new BadRequestException(
        'paymentReference is required when releaseType is ADVANCE_PAYMENT',
      );
    }

    return this.prisma.$transaction(async (tx) => {
      const locked = await tx.job.findUnique({
        where: { id },
        select: {
          id: true,
          jobNo: true,
          customerId: true,
          creditCheckStatus: true,
          isCreditHold: true,
          closureStatus: true,
        },
      });

      if (!locked) {
        throw new NotFoundException(`Job ${id} not found`);
      }

      if (locked.closureStatus === 'CLOSED') {
        throw new ConflictException(
          `Cannot release credit hold on closed Job ${locked.jobNo}`,
        );
      }

      if (
        !locked.isCreditHold &&
        locked.creditCheckStatus !== JobCreditCheckStatus.ON_HOLD
      ) {
        throw new ConflictException(
          `Job ${locked.jobNo} is not currently on credit hold`,
        );
      }

      await tx.creditHoldRelease.create({
        data: {
          jobId: locked.id,
          customerId: locked.customerId,
          releaseType: dto.releaseType,
          paymentReference: dto.paymentReference?.trim() || null,
          releasedById: actorId,
          reason: dto.reason.trim(),
        },
      });

      const updated = await tx.job.update({
        where: { id: locked.id },
        data: {
          isCreditHold: false,
          creditCheckStatus: JobCreditCheckStatus.CLEARED,
        },
        include: JOB_INCLUDE,
      });

      await tx.auditLog.create({
        data: {
          userId: actorId,
          module: 'jobs',
          action: 'JOB_CREDIT_HOLD_RELEASED',
          description: JSON.stringify({
            jobId: locked.id,
            jobNo: locked.jobNo,
            releaseType: dto.releaseType,
            paymentReference: dto.paymentReference?.trim() || null,
            reason: dto.reason.trim(),
          }),
        },
      });

      return updated;
    });
  }

  private static readonly BUDGET_ACTION_PERMISSIONS: Record<
    'create' | 'update' | 'delete' | 'approve',
    ReadonlySet<string>
  > = {
    create: new Set([
      'job_budget.create',
      'jobs.update',
      'job_costing.update',
      'job_costing.finalize',
    ]),
    update: new Set([
      'job_budget.update',
      'jobs.update',
      'job_costing.update',
      'job_costing.finalize',
    ]),
    delete: new Set([
      'job_budget.delete',
      'jobs.update',
      'job_costing.update',
      'job_costing.finalize',
    ]),
    approve: new Set([
      'job_budget.approve',
      'job_costing.finalize',
    ]),
  };

  private static readonly RESERVED_AP_STATUSES = new Set<ApBillStatus>([
    ApBillStatus.DRAFT,
    ApBillStatus.PENDING_APPROVAL,
    ApBillStatus.APPROVED,
  ]);

  private static readonly BUDGET_LINE_SELECT = {
    id: true,
    jobId: true,
    chargeCodeId: true,
    vendorId: true,
    quantity: true,
    unitRate: true,
    budgetCost: true,
    budgetRevenue: true,
    currencyId: true,
    exchangeRateSnapshot: true,
    notes: true,
    source: true,
    approvalStatus: true,
    createdById: true,
    updatedById: true,
    approvedById: true,
    approvedAt: true,
    createdAt: true,
    updatedAt: true,
    chargeCode: {
      select: {
        id: true,
        code: true,
        name: true,
        revenueAccountId: true,
        costAccountId: true,
      },
    },
    vendor: {
      select: {
        id: true,
        code: true,
        name: true,
      },
    },
    currency: {
      select: {
        id: true,
        code: true,
        name: true,
        decimalPlaces: true,
      },
    },
    createdBy: {
      select: { id: true, name: true, email: true },
    },
    updatedBy: {
      select: { id: true, name: true, email: true },
    },
    approvedBy: {
      select: { id: true, name: true, email: true },
    },
  } as const;

  async listBudgetLines(jobId: string) {
    const job = await this.prisma.job.findUnique({
      where: { id: jobId },
      select: { id: true },
    });
    if (!job) {
      throw new NotFoundException(`Job ${jobId} not found`);
    }

    return this.prisma.jobBudgetLine.findMany({
      where: { jobId, deletedAt: null },
      orderBy: { createdAt: 'asc' },
      select: JobsService.BUDGET_LINE_SELECT,
    });
  }

  async addBudgetLine(
    jobId: string,
    dto: CreateJobBudgetLineDto,
    actorId: string,
  ) {
    return this.prisma.$transaction(async (tx) => {
      const job = await this.lockAndAssertMutableJob(tx, jobId);
      const hasAuthority = await this.hasFinanceOrOpsBudgetAuthority(
        tx,
        actorId,
        'create',
      );
      const isJobCreator = job.createdById === actorId;
      if (!hasAuthority && !isJobCreator) {
        throw new ForbiddenException(
          'Only the Job creator, Finance, or Operations users can add Job budget lines',
        );
      }

      const currencyId = dto.currencyId ?? job.currencyId;
      const exchangeRateSnapshot = Number(
        dto.exchangeRateSnapshot ?? job.exchangeRateSnapshot ?? 1,
      );
      if (!Number.isFinite(exchangeRateSnapshot) || exchangeRateSnapshot <= 0) {
        throw new BadRequestException(
          'exchangeRateSnapshot must be greater than 0',
        );
      }

      const vendorId = dto.vendorId ?? null;
      const { currencyScale } = await this.validateBudgetLineRefs(
        tx,
        dto.chargeCodeId,
        currencyId,
        vendorId,
      );

      const budgetRevenueDec = new Prisma.Decimal(dto.budgetRevenue).toDecimalPlaces(
        currencyScale,
        Prisma.Decimal.ROUND_HALF_UP,
      );
      const { quantity, unitRate, budgetCost } = this.resolvePlannedCostFields({
        quantity: dto.quantity,
        unitRate: dto.unitRate,
        budgetCost: dto.budgetCost,
        currencyScale,
      });

      this.assertValidBudgetAmounts(
        Number(budgetRevenueDec),
        Number(budgetCost),
      );

      const notes = dto.notes?.trim() ? dto.notes.trim() : null;

      const created = await tx.jobBudgetLine.create({
        data: {
          jobId,
          chargeCodeId: dto.chargeCodeId,
          vendorId,
          quantity,
          unitRate,
          budgetRevenue: budgetRevenueDec,
          budgetCost,
          currencyId,
          exchangeRateSnapshot: new Prisma.Decimal(exchangeRateSnapshot),
          notes,
          source: JobBudgetLineSource.MANUAL,
          approvalStatus: JobBudgetLineApprovalStatus.DRAFT,
          createdById: actorId,
        },
        select: JobsService.BUDGET_LINE_SELECT,
      });

      await this.recalculateJobBudgetTotalsInTx(tx, jobId);

      await this.writeBudgetAuditLog(
        tx,
        actorId,
        'JOB_BUDGET_LINE_CREATED',
        {
          jobId,
          jobNo: job.jobNo,
          budgetLineId: created.id,
          source: created.source,
          approvalStatus: created.approvalStatus,
          after: {
            chargeCodeId: created.chargeCodeId,
            vendorId: created.vendorId,
            quantity: String(created.quantity),
            unitRate: String(created.unitRate),
            budgetRevenue: String(created.budgetRevenue),
            budgetCost: String(created.budgetCost),
            currencyId: created.currencyId,
            exchangeRateSnapshot: String(created.exchangeRateSnapshot),
            notes: created.notes,
          },
        },
      );

      return created;
    });
  }

  async updateBudgetLine(
    jobId: string,
    lineId: string,
    dto: UpdateJobBudgetLineDto,
    actorId: string,
  ) {
    return this.prisma.$transaction(async (tx) => {
      const job = await this.lockAndAssertMutableJob(tx, jobId);
      await this.lockBudgetLineForUpdateInTx(tx, jobId, lineId);
      const existing = await tx.jobBudgetLine.findFirst({
        where: { id: lineId, jobId },
      });
      if (!existing) {
        throw new NotFoundException(
          `Job budget line ${lineId} not found on Job ${jobId}`,
        );
      }
      if (existing.deletedAt) {
        throw new ConflictException(
          `Cannot edit deleted Job budget line ${lineId}`,
        );
      }

      const hasAuthority = await this.hasFinanceOrOpsBudgetAuthority(
        tx,
        actorId,
        'update',
      );
      const isUploader = existing.createdById === actorId;
      if (!hasAuthority && !isUploader) {
        throw new ForbiddenException(
          'Only Finance, Operations, or the original uploader can edit this Job budget line',
        );
      }

      const allocation = await this.getJobBudgetLineAllocationInTx(
        tx,
        existing.id,
      );
      const nextVendorId =
        dto.vendorId !== undefined
          ? dto.vendorId
          : (existing.vendorId ?? null);
      const nextCurrencyId = dto.currencyId ?? existing.currencyId;

      if (allocation.allocatedAmount.gt(0)) {
        if (nextVendorId !== (existing.vendorId ?? null)) {
          throw new ConflictException(
            'Cannot change vendor on a Job budget line with reserved or posted AP allocations',
          );
        }
        if (nextCurrencyId !== existing.currencyId) {
          throw new ConflictException(
            'Cannot change currency on a Job budget line with reserved or posted AP allocations',
          );
        }
      }

      const nextChargeCodeId = dto.chargeCodeId ?? existing.chargeCodeId;
      const nextFx =
        dto.exchangeRateSnapshot !== undefined
          ? Number(dto.exchangeRateSnapshot)
          : Number(existing.exchangeRateSnapshot);
      if (!Number.isFinite(nextFx) || nextFx <= 0) {
        throw new BadRequestException(
          'exchangeRateSnapshot must be greater than 0',
        );
      }

      const { currencyScale } = await this.validateBudgetLineRefs(
        tx,
        nextChargeCodeId,
        nextCurrencyId,
        nextVendorId,
      );

      const nextRevenueDec = (
        dto.budgetRevenue !== undefined
          ? new Prisma.Decimal(dto.budgetRevenue)
          : new Prisma.Decimal(existing.budgetRevenue)
      ).toDecimalPlaces(currencyScale, Prisma.Decimal.ROUND_HALF_UP);

      const { quantity: nextQty, unitRate: nextRate, budgetCost: nextCostDec } =
        this.resolveUpdatedPlannedCostFields({
          dto,
          existingQuantity: new Prisma.Decimal(existing.quantity ?? 1),
          existingUnitRate: new Prisma.Decimal(existing.unitRate ?? 0),
          existingBudgetCost: new Prisma.Decimal(existing.budgetCost),
          currencyScale,
        });

      this.assertValidBudgetAmounts(
        Number(nextRevenueDec),
        Number(nextCostDec),
      );

      if (
        allocation.allocatedAmount.gt(0) &&
        nextCostDec.lt(allocation.allocatedAmount)
      ) {
        throw new ConflictException(
          `Cannot reduce budgetCost (${nextCostDec.toFixed(2)}) below allocated AP amount (${allocation.allocatedAmount.toFixed(2)})`,
        );
      }

      const nextNotes =
        dto.notes !== undefined
          ? dto.notes?.trim()
            ? dto.notes.trim()
            : null
          : (existing.notes ?? null);

      const updated = await tx.jobBudgetLine.update({
        where: { id: existing.id },
        data: {
          chargeCodeId: nextChargeCodeId,
          vendorId: nextVendorId,
          quantity: nextQty,
          unitRate: nextRate,
          currencyId: nextCurrencyId,
          budgetRevenue: nextRevenueDec,
          budgetCost: nextCostDec,
          exchangeRateSnapshot: new Prisma.Decimal(nextFx),
          notes: nextNotes,
          updatedById: actorId,
          approvalStatus: JobBudgetLineApprovalStatus.DRAFT,
          approvedById: null,
          approvedAt: null,
        },
        select: JobsService.BUDGET_LINE_SELECT,
      });

      await this.recalculateJobBudgetTotalsInTx(tx, jobId);

      await this.writeBudgetAuditLog(
        tx,
        actorId,
        'JOB_BUDGET_LINE_UPDATED',
        {
          jobId,
          jobNo: job.jobNo,
          budgetLineId: updated.id,
          source: updated.source,
          approvalStatus: updated.approvalStatus,
          reason: dto.reason?.trim() || null,
          before: {
            chargeCodeId: existing.chargeCodeId,
            vendorId: existing.vendorId,
            quantity: String(existing.quantity),
            unitRate: String(existing.unitRate),
            budgetRevenue: String(existing.budgetRevenue),
            budgetCost: String(existing.budgetCost),
            currencyId: existing.currencyId,
            exchangeRateSnapshot: String(existing.exchangeRateSnapshot),
            notes: existing.notes,
            approvalStatus: existing.approvalStatus,
          },
          after: {
            chargeCodeId: updated.chargeCodeId,
            vendorId: updated.vendorId,
            quantity: String(updated.quantity),
            unitRate: String(updated.unitRate),
            budgetRevenue: String(updated.budgetRevenue),
            budgetCost: String(updated.budgetCost),
            currencyId: updated.currencyId,
            exchangeRateSnapshot: String(updated.exchangeRateSnapshot),
            notes: updated.notes,
            approvalStatus: updated.approvalStatus,
          },
        },
      );

      return updated;
    });
  }

  async approveBudgetLine(jobId: string, lineId: string, actorId: string) {
    return this.prisma.$transaction(async (tx) => {
      const job = await this.lockAndAssertMutableJob(tx, jobId);
      const existing = await tx.jobBudgetLine.findFirst({
        where: { id: lineId, jobId },
      });
      if (!existing) {
        throw new NotFoundException(
          `Job budget line ${lineId} not found on Job ${jobId}`,
        );
      }
      if (existing.deletedAt) {
        throw new ConflictException(
          `Cannot approve deleted Job budget line ${lineId}`,
        );
      }

      const hasAuthority = await this.hasFinanceOrOpsBudgetAuthority(
        tx,
        actorId,
        'approve',
      );
      const isCreatorOrEditor =
        existing.createdById === actorId || existing.updatedById === actorId;
      if (!hasAuthority && !isCreatorOrEditor) {
        throw new ForbiddenException(
          'Only Finance, Operations, or the line creator/editor can approve this Job budget line',
        );
      }

      const approvedAt = new Date();
      const approved = await tx.jobBudgetLine.update({
        where: { id: existing.id },
        data: {
          approvalStatus: JobBudgetLineApprovalStatus.APPROVED,
          approvedById: actorId,
          approvedAt,
        },
        select: JobsService.BUDGET_LINE_SELECT,
      });

      await this.writeBudgetAuditLog(
        tx,
        actorId,
        'JOB_BUDGET_LINE_APPROVED',
        {
          jobId,
          jobNo: job.jobNo,
          budgetLineId: approved.id,
          source: approved.source,
          approvalStatus: approved.approvalStatus,
          approvedById: actorId,
          approvedAt: approvedAt.toISOString(),
          selfApproved:
            existing.createdById === actorId ||
            existing.updatedById === actorId,
        },
      );

      return approved;
    });
  }

  async deleteBudgetLine(jobId: string, lineId: string, actorId: string) {
    return this.prisma.$transaction(async (tx) => {
      const job = await this.lockAndAssertMutableJob(tx, jobId);
      await this.lockBudgetLineForUpdateInTx(tx, jobId, lineId);
      const existing = await tx.jobBudgetLine.findFirst({
        where: { id: lineId, jobId },
      });
      if (!existing) {
        throw new NotFoundException(
          `Job budget line ${lineId} not found on Job ${jobId}`,
        );
      }
      if (existing.deletedAt) {
        throw new ConflictException(
          `Job budget line ${lineId} is already deleted`,
        );
      }

      const hasAuthority = await this.hasFinanceOrOpsBudgetAuthority(
        tx,
        actorId,
        'delete',
      );
      const isUploader = existing.createdById === actorId;
      if (!hasAuthority && !isUploader) {
        throw new ForbiddenException(
          'Only the original uploader, Finance, or Operations users can delete this Job budget line',
        );
      }

      const allocation = await this.getJobBudgetLineAllocationInTx(
        tx,
        existing.id,
      );
      if (allocation.allocatedAmount.gt(0)) {
        throw new ConflictException(
          'Cannot delete a Job budget line with reserved or posted AP allocations',
        );
      }

      if (typeof tx.arInvoiceLine?.count === 'function') {
        const postedBilledCount = await tx.arInvoiceLine.count({
          where: {
            chargeCodeId: existing.chargeCodeId,
            invoice: {
              jobId,
              status: { in: ['POSTED', 'SENT'] },
            },
          },
        });
        if (postedBilledCount > 0) {
          throw new ConflictException(
            'Cannot delete a budget line whose charge code has already been billed on a posted customer invoice',
          );
        }
      }

      const deletedAt = new Date();
      await tx.jobBudgetLine.update({
        where: { id: existing.id },
        data: {
          deletedAt,
          deletedById: actorId,
        },
      });

      await this.recalculateJobBudgetTotalsInTx(tx, jobId);

      await this.writeBudgetAuditLog(
        tx,
        actorId,
        'JOB_BUDGET_LINE_DELETED',
        {
          jobId,
          jobNo: job.jobNo,
          budgetLineId: existing.id,
          source: existing.source,
          approvalStatus: existing.approvalStatus,
          deletedById: actorId,
          deletedAt: deletedAt.toISOString(),
          before: {
            chargeCodeId: existing.chargeCodeId,
            vendorId: existing.vendorId,
            quantity: String(existing.quantity),
            unitRate: String(existing.unitRate),
            budgetRevenue: String(existing.budgetRevenue),
            budgetCost: String(existing.budgetCost),
            currencyId: existing.currencyId,
            exchangeRateSnapshot: String(existing.exchangeRateSnapshot),
            notes: existing.notes,
          },
        },
      );

      return { id: existing.id, deletedAt };
    });
  }

  private async lockBudgetLineForUpdateInTx(
    tx: Prisma.TransactionClient,
    jobId: string,
    lineId: string,
  ): Promise<void> {
    if (typeof tx.$queryRaw !== 'function') {
      return;
    }
    const lockedRows = await tx.$queryRaw<Array<{ id: string }>>`
      SELECT id
      FROM job_budget_lines
      WHERE id = ${lineId}::uuid
        AND job_id = ${jobId}::uuid
      FOR UPDATE
    `;
    if (lockedRows.length === 0) {
      throw new NotFoundException(
        `Job budget line ${lineId} not found on Job ${jobId}`,
      );
    }
  }

  private async lockAndAssertMutableJob(
    tx: Prisma.TransactionClient,
    jobId: string,
  ) {
    if (typeof tx.$queryRaw === 'function') {
      await tx.$queryRaw<Array<{ id: string }>>`
        SELECT id
        FROM jobs
        WHERE id = ${jobId}::uuid
        FOR UPDATE
      `;
    }
    const job = await tx.job.findUnique({
      where: { id: jobId },
      select: {
        id: true,
        jobNo: true,
        createdById: true,
        currencyId: true,
        exchangeRateSnapshot: true,
        isReadOnly: true,
        closureStatus: true,
      },
    });
    if (!job) {
      throw new NotFoundException(`Job ${jobId} not found`);
    }
    if (job.isReadOnly || job.closureStatus === 'CLOSED') {
      throw new ConflictException(
        `Closed or read-only Job ${job.jobNo} cannot modify budget lines`,
      );
    }
    return job;
  }

  private async hasFinanceOrOpsBudgetAuthority(
    tx: Prisma.TransactionClient,
    actorId: string,
    action: 'create' | 'update' | 'delete' | 'approve',
  ): Promise<boolean> {
    const allowed = JobsService.BUDGET_ACTION_PERMISSIONS[action];
    const user = await tx.user.findUnique({
      where: { id: actorId },
      select: {
        isActive: true,
        userRoles: {
          select: {
            role: {
              select: {
                rolePermissions: {
                  select: {
                    permission: {
                      select: { name: true },
                    },
                  },
                },
              },
            },
          },
        },
      },
    });
    if (!user?.isActive) return false;
    for (const ur of user.userRoles ?? []) {
      for (const rp of ur.role?.rolePermissions ?? []) {
        if (allowed.has(rp.permission.name)) {
          return true;
        }
      }
    }
    return false;
  }

  private resolvePlannedCostFields(params: {
    quantity?: number;
    unitRate?: number;
    budgetCost?: number;
    currencyScale: number;
  }): {
    quantity: Prisma.Decimal;
    unitRate: Prisma.Decimal;
    budgetCost: Prisma.Decimal;
  } {
    const quantity = new Prisma.Decimal(params.quantity ?? 1).toDecimalPlaces(
      4,
      Prisma.Decimal.ROUND_HALF_UP,
    );
    if (quantity.lte(0)) {
      throw new BadRequestException('quantity must be greater than 0');
    }

    if (params.unitRate !== undefined) {
      const unitRate = new Prisma.Decimal(params.unitRate).toDecimalPlaces(
        4,
        Prisma.Decimal.ROUND_HALF_UP,
      );
      if (unitRate.lt(0)) {
        throw new BadRequestException('unitRate must be non-negative');
      }
      const budgetCost = quantity
        .mul(unitRate)
        .toDecimalPlaces(params.currencyScale, Prisma.Decimal.ROUND_HALF_UP);
      return { quantity, unitRate, budgetCost };
    }

    const budgetCost = new Prisma.Decimal(
      params.budgetCost ?? 0,
    ).toDecimalPlaces(params.currencyScale, Prisma.Decimal.ROUND_HALF_UP);
    if (budgetCost.lt(0)) {
      throw new BadRequestException('budgetCost must be non-negative');
    }
    const unitRate = budgetCost
      .div(quantity)
      .toDecimalPlaces(4, Prisma.Decimal.ROUND_HALF_UP);
    return { quantity, unitRate, budgetCost };
  }

  private resolveUpdatedPlannedCostFields(params: {
    dto: UpdateJobBudgetLineDto;
    existingQuantity: Prisma.Decimal;
    existingUnitRate: Prisma.Decimal;
    existingBudgetCost: Prisma.Decimal;
    currencyScale: number;
  }): {
    quantity: Prisma.Decimal;
    unitRate: Prisma.Decimal;
    budgetCost: Prisma.Decimal;
  } {
    const { dto } = params;
    const quantity = (
      dto.quantity !== undefined
        ? new Prisma.Decimal(dto.quantity)
        : params.existingQuantity
    ).toDecimalPlaces(4, Prisma.Decimal.ROUND_HALF_UP);
    if (quantity.lte(0)) {
      throw new BadRequestException('quantity must be greater than 0');
    }

    if (
      dto.unitRate !== undefined ||
      (dto.quantity !== undefined &&
        dto.budgetCost === undefined &&
        params.existingUnitRate.gt(0))
    ) {
      const unitRate = (
        dto.unitRate !== undefined
          ? new Prisma.Decimal(dto.unitRate)
          : params.existingUnitRate
      ).toDecimalPlaces(4, Prisma.Decimal.ROUND_HALF_UP);
      if (unitRate.lt(0)) {
        throw new BadRequestException('unitRate must be non-negative');
      }
      const budgetCost = quantity
        .mul(unitRate)
        .toDecimalPlaces(params.currencyScale, Prisma.Decimal.ROUND_HALF_UP);
      return { quantity, unitRate, budgetCost };
    }

    if (dto.budgetCost !== undefined) {
      const budgetCost = new Prisma.Decimal(dto.budgetCost).toDecimalPlaces(
        params.currencyScale,
        Prisma.Decimal.ROUND_HALF_UP,
      );
      if (budgetCost.lt(0)) {
        throw new BadRequestException('budgetCost must be non-negative');
      }
      const unitRate = budgetCost
        .div(quantity)
        .toDecimalPlaces(4, Prisma.Decimal.ROUND_HALF_UP);
      return { quantity, unitRate, budgetCost };
    }

    return {
      quantity,
      unitRate: params.existingUnitRate,
      budgetCost: params.existingBudgetCost.toDecimalPlaces(
        params.currencyScale,
        Prisma.Decimal.ROUND_HALF_UP,
      ),
    };
  }

  private async getJobBudgetLineAllocationInTx(
    tx: Prisma.TransactionClient,
    jobBudgetLineId: string,
  ): Promise<{
    reservedAmount: Prisma.Decimal;
    postedAmount: Prisma.Decimal;
    allocatedAmount: Prisma.Decimal;
  }> {
    if (typeof tx.apBillLine?.findMany !== 'function') {
      const zero = new Prisma.Decimal(0);
      return {
        reservedAmount: zero,
        postedAmount: zero,
        allocatedAmount: zero,
      };
    }

    const lines = await tx.apBillLine.findMany({
      where: { jobBudgetLineId },
      select: {
        lineAmount: true,
        bill: { select: { status: true } },
      },
    });

    let reservedAmount = new Prisma.Decimal(0);
    let postedAmount = new Prisma.Decimal(0);
    for (const l of lines) {
      const amt = new Prisma.Decimal(l.lineAmount);
      if (l.bill.status === ApBillStatus.POSTED) {
        postedAmount = postedAmount.add(amt);
      } else if (JobsService.RESERVED_AP_STATUSES.has(l.bill.status)) {
        reservedAmount = reservedAmount.add(amt);
      }
    }

    return {
      reservedAmount,
      postedAmount,
      allocatedAmount: reservedAmount.add(postedAmount),
    };
  }

  private assertValidBudgetAmounts(
    budgetRevenue: number,
    budgetCost: number,
  ): void {
    if (
      !Number.isFinite(budgetRevenue) ||
      !Number.isFinite(budgetCost) ||
      budgetRevenue < 0 ||
      budgetCost < 0
    ) {
      throw new BadRequestException(
        'budgetRevenue and budgetCost must be valid non-negative numbers',
      );
    }
    if (budgetRevenue === 0 && budgetCost === 0) {
      throw new BadRequestException(
        'At least one of budgetRevenue or budgetCost must be greater than 0',
      );
    }
  }

  private async validateBudgetLineRefs(
    tx: Prisma.TransactionClient,
    chargeCodeId: string,
    currencyId: string,
    vendorId: string | null = null,
  ): Promise<{ currencyScale: number }> {
    const chargeCode = await tx.chargeCode.findUnique({
      where: { id: chargeCodeId },
      select: {
        id: true,
        code: true,
        isActive: true,
        revenueAccount: {
          select: {
            id: true,
            accountType: true,
            isActive: true,
            isPosting: true,
          },
        },
      },
    });
    if (!chargeCode) {
      throw new UnprocessableEntityException(
        `Charge code ${chargeCodeId} not found`,
      );
    }
    if (!chargeCode.isActive) {
      throw new UnprocessableEntityException(
        `Charge code ${chargeCode.code} is inactive`,
      );
    }
    if (chargeCode.revenueAccount) {
      if (
        !chargeCode.revenueAccount.isActive ||
        !chargeCode.revenueAccount.isPosting ||
        chargeCode.revenueAccount.accountType !== AccountType.REVENUE
      ) {
        throw new UnprocessableEntityException(
          `Charge code ${chargeCode.code} has an invalid or inactive revenue GL account`,
        );
      }
    }

    const currency = await tx.currency.findUnique({
      where: { id: currencyId },
      select: { id: true, code: true, isActive: true, decimalPlaces: true },
    });
    if (!currency) {
      throw new UnprocessableEntityException(
        `Currency ${currencyId} not found`,
      );
    }
    if (!currency.isActive) {
      throw new UnprocessableEntityException(
        `Currency ${currency.code} is inactive`,
      );
    }

    if (vendorId) {
      const vendor = await tx.vendor.findUnique({
        where: { id: vendorId },
        select: { id: true, code: true, isActive: true },
      });
      if (!vendor) {
        throw new UnprocessableEntityException(`Vendor ${vendorId} not found`);
      }
      if (!vendor.isActive) {
        throw new UnprocessableEntityException(
          `Vendor ${vendor.code} is inactive`,
        );
      }
    }

    return { currencyScale: Math.min(currency.decimalPlaces ?? 2, 4) };
  }

  private async recalculateJobBudgetTotalsInTx(
    tx: Prisma.TransactionClient,
    jobId: string,
  ): Promise<void> {
    const activeLines = await tx.jobBudgetLine.findMany({
      where: { jobId, deletedAt: null },
      select: { budgetRevenue: true, budgetCost: true },
    });
    const budgetRevenueTotal = activeLines.reduce(
      (sum, l) => sum.add(new Prisma.Decimal(l.budgetRevenue)),
      new Prisma.Decimal(0),
    );
    const budgetCostTotal = activeLines.reduce(
      (sum, l) => sum.add(new Prisma.Decimal(l.budgetCost)),
      new Prisma.Decimal(0),
    );

    await tx.job.update({
      where: { id: jobId },
      data: {
        budgetRevenueTotal,
        budgetCostTotal,
        budgetStatus:
          activeLines.length > 0
            ? JobBudgetStatus.FINALIZED
            : JobBudgetStatus.PENDING,
      },
    });
  }

  private async writeBudgetAuditLog(
    tx: Prisma.TransactionClient,
    actorId: string,
    action: string,
    payload: Record<string, unknown>,
  ): Promise<void> {
    await tx.auditLog.create({
      data: {
        userId: actorId,
        module: 'JOB_BUDGET',
        action,
        description: JSON.stringify(payload),
      },
    });
  }

  async createDirectJob(dto: CreateDirectJobDto, actorId: string) {
    this.validateDirectJobPayload(dto);
    return this.prisma.$transaction(async (tx) => {
      const customer = await tx.customer.findUnique({
        where: { id: dto.customerId },
        select: { id: true, isActive: true },
      });
      if (!customer) {
        throw new UnprocessableEntityException(
          `Customer ${dto.customerId} not found`,
        );
      }
      if (!customer.isActive) {
        throw new UnprocessableEntityException(
          `Customer ${dto.customerId} is inactive`,
        );
      }

      const currency = await tx.currency.findUnique({
        where: { id: dto.currencyId },
        select: { id: true, code: true, isActive: true, isBase: true },
      });
      if (!currency || !currency.isActive) {
        throw new UnprocessableEntityException(
          `Active currency ${dto.currencyId} not found`,
        );
      }

      let fxRate: Prisma.Decimal;
      if (currency.isBase) {
        fxRate = new Prisma.Decimal(1);
      } else if (dto.exchangeRateSnapshot) {
        fxRate = new Prisma.Decimal(dto.exchangeRateSnapshot);
      } else {
        const baseCurrency = await tx.currency.findFirst({
          where: { isBase: true, isActive: true },
          select: { id: true },
        });
        const asOf = new Date();
        const latestRate = baseCurrency
          ? await tx.exchangeRate.findFirst({
              where: {
                fromCurrencyId: currency.id,
                toCurrencyId: baseCurrency.id,
                effectiveFrom: { lte: asOf },
                OR: [{ effectiveTo: null }, { effectiveTo: { gt: asOf } }],
              },
              orderBy: [{ effectiveFrom: 'desc' }, { createdAt: 'desc' }],
              select: { rate: true },
            })
          : null;
        if (!latestRate) {
          throw new UnprocessableEntityException(
            `No effective FX rate found for ${currency.code}; please enter an FX rate.`,
          );
        }
        fxRate = new Prisma.Decimal(latestRate.rate);
      }

      const seqRows = await tx.$queryRaw<Array<{ seq: bigint }>>`
        SELECT nextval('job_no_seq') AS seq
      `;
      const now = new Date();
      const mm = String(now.getUTCMonth() + 1).padStart(2, '0');
      const yyyy = String(now.getUTCFullYear());
      const nnnnn = String(seqRows[0].seq).padStart(5, '0');
      const jobNo = `${dto.mode}-${mm}-${yyyy}-${nnnnn}`;

      const created = await tx.job.create({
        data: {
          jobNo,
          bookingId: null,
          branchId: null,
          jobType: dto.jobType,
          customerId: dto.customerId,
          mode: dto.mode,
          originPortId: dto.originPortId || null,
          destinationPortId: dto.destinationPortId || null,
          originText: dto.originText.trim(),
          destinationText: dto.destinationText.trim(),
          directDetails:
            dto.directDetails === undefined || dto.directDetails === null
              ? undefined
              : (dto.directDetails as Prisma.InputJsonValue),
          currencyId: dto.currencyId,
          exchangeRateSnapshot: fxRate,
          budgetStatus: JobBudgetStatus.PENDING,
          creditCheckStatus: JobCreditCheckStatus.PENDING,
          operationalStatus: 'CREATED',
          createdById: actorId,
        },
        include: JOB_INCLUDE,
      });

      await tx.auditLog.create({
        data: {
          userId: actorId,
          module: 'JOBS',
          action: 'DIRECT_JOB_CREATED',
          description: JSON.stringify({
            entityType: 'Job',
            entityId: created.id,
            jobNo: created.jobNo,
            jobType: dto.jobType,
            mode: dto.mode,
          }),
        },
      });

      return created;
    });
  }

  private validateDirectJobPayload(dto: CreateDirectJobDto): void {
    const normalizedJobType = dto.jobType?.trim().toUpperCase();
    const allowedJobTypes = new Set([
      'FEDEX_COURIER',
      'CUSTOMS_CLEARANCE',
      'ROAD_TRUCKING',
    ]);
    if (!normalizedJobType || !allowedJobTypes.has(normalizedJobType)) {
      throw new BadRequestException(
        'jobType must be one of FEDEX_COURIER, CUSTOMS_CLEARANCE, ROAD_TRUCKING',
      );
    }

    if (normalizedJobType === 'FEDEX_COURIER' && dto.mode !== 'AIR') {
      throw new BadRequestException(
        'FEDEX_COURIER direct jobs must use AIR transport mode',
      );
    }
    if (normalizedJobType === 'ROAD_TRUCKING' && dto.mode !== 'ROAD') {
      throw new BadRequestException(
        'ROAD_TRUCKING direct jobs must use ROAD transport mode',
      );
    }

    if (dto.directDetails === undefined || dto.directDetails === null) {
      return;
    }
    if (typeof dto.directDetails !== 'object' || Array.isArray(dto.directDetails)) {
      throw new BadRequestException('directDetails must be a JSON object');
    }

    const commonKeys = new Set([
      'localContactName',
      'localContactPhone',
      'localContactEmail',
      'remarks',
    ]);
    const modeSpecificKeys: Record<string, Set<string>> = {
      FEDEX_COURIER: new Set([
        'awbNumber',
        'pieces',
        'actualWeight',
        'chargeableWeight',
        'dimensions',
        'freightTerm',
      ]),
      CUSTOMS_CLEARANCE: new Set([
        'billOfEntryNo',
        'blAwbNo',
        'commodity',
        'packages',
        'weight',
        'deliveryAddress',
      ]),
      ROAD_TRUCKING: new Set([
        'loadType',
        'vehicleNo',
        'driverName',
        'driverPhone',
        'weight',
        'pickupDate',
        'deliveryDate',
        'cargoDescription',
      ]),
    };

    const allowedForType = modeSpecificKeys[normalizedJobType];
    for (const [key, val] of Object.entries(dto.directDetails)) {
      if (!commonKeys.has(key) && !allowedForType.has(key)) {
        throw new BadRequestException(
          `Field "${key}" is not supported for ${normalizedJobType} direct jobs`,
        );
      }
      if (val === undefined || val === null || val === '') continue;
      if (typeof val !== 'string' && typeof val !== 'number') {
        throw new BadRequestException(
          `directDetails.${key} must be a string or number`,
        );
      }
    }

    const localEmail = dto.directDetails.localContactEmail;
    if (typeof localEmail === 'string' && localEmail.trim() !== '') {
      if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(localEmail.trim())) {
        throw new BadRequestException(
          'directDetails.localContactEmail must be a valid email address',
        );
      }
    }

    if (normalizedJobType === 'FEDEX_COURIER') {
      const term = dto.directDetails.freightTerm;
      if (term !== undefined && term !== null && term !== '') {
        if (term !== 'PREPAID' && term !== 'COLLECT') {
          throw new BadRequestException(
            'FEDEX_COURIER directDetails.freightTerm must be PREPAID or COLLECT',
          );
        }
      }
    } else if (normalizedJobType === 'ROAD_TRUCKING') {
      const loadType = dto.directDetails.loadType;
      if (loadType !== undefined && loadType !== null && loadType !== '') {
        if (loadType !== 'FTL' && loadType !== 'LTL') {
          throw new BadRequestException(
            'ROAD_TRUCKING directDetails.loadType must be FTL or LTL',
          );
        }
      }
    }
  }

  private buildJobPdfInput(
    job: Prisma.JobGetPayload<{ include: typeof JOB_INCLUDE }>,
    overrides?: {
      localContactName?: string | null;
      localContactPhone?: string | null;
      localContactEmail?: string | null;
      remarks?: string | null;
    },
  ): JobBookingPdfInput {
    const direct = (job.directDetails ?? {}) as Record<string, unknown>;
    const formatJobType = (jt?: string | null) => {
      switch (jt) {
        case 'FEDEX_COURIER':
          return 'Direct — FedEx Courier';
        case 'CUSTOMS_CLEARANCE':
          return 'Direct — Customs Clearance';
        case 'ROAD_TRUCKING':
          return 'Direct — By-Road Trucking';
        default:
          return job.booking ? 'Quotation / Booking Job' : 'Direct Job';
      }
    };

    const enq = job.booking?.quotationVersion?.quotation?.enquiry;
    const lead = enq?.lead;
    const leadOps = (lead?.operationsDetails ?? {}) as Record<string, unknown>;

    const origin =
      job.originText ||
      (job.originPort
        ? `${job.originPort.code} - ${job.originPort.name}`
        : (lead?.origin ?? '-'));
    const destination =
      job.destinationText ||
      (job.destinationPort
        ? `${job.destinationPort.code} - ${job.destinationPort.name}`
        : (lead?.destination ?? '-'));

    const detailRows: Array<[string, string]> = [];
    if (enq?.incoterm) {
      detailRows.push([
        'Incoterm',
        `${enq.incoterm.code} - ${enq.incoterm.name}`,
      ]);
    }
    if (typeof leadOps.loadType === 'string' && leadOps.loadType) {
      detailRows.push(['Load Type', leadOps.loadType]);
    }
    if (enq?.cargoDescription) {
      detailRows.push(['Cargo Description', enq.cargoDescription]);
    }
    if (enq?.commodityDescription) {
      detailRows.push(['Commodity', enq.commodityDescription]);
    }
    if (enq?.weight !== null && enq?.weight !== undefined) {
      detailRows.push(['Gross Weight', `${String(enq.weight)} kg`]);
    }
    if (enq?.packageCount !== null && enq?.packageCount !== undefined) {
      detailRows.push(['Number of Packages', String(enq.packageCount)]);
    }
    if (lead?.notes) {
      detailRows.push(['Notes', lead.notes]);
    }
    const labelMap: Array<[string, string]> = [
      ['awbNumber', 'AWB / Tracking No'],
      ['pieces', 'Pieces'],
      ['actualWeight', 'Actual Weight (kg)'],
      ['chargeableWeight', 'Chargeable Weight (kg)'],
      ['dimensions', 'Dimensions'],
      ['freightTerm', 'Freight Term'],
      ['billOfEntryNo', 'Bill of Entry No'],
      ['blAwbNo', 'BL / AWB No'],
      ['commodity', 'Commodity / HS Code'],
      ['packages', 'Packages'],
      ['weight', 'Weight (kg)'],
      ['deliveryAddress', 'Delivery Address'],
      ['loadType', 'Load Type'],
      ['vehicleNo', 'Vehicle / Plate No'],
      ['driverName', 'Driver Name'],
      ['driverPhone', 'Driver Phone'],
      ['pickupDate', 'Pickup Date'],
      ['deliveryDate', 'Delivery Date'],
      ['cargoDescription', 'Cargo Description'],
      ['remarks', 'Remarks'],
    ];
    for (const [key, label] of labelMap) {
      const val = direct[key];
      if (val !== undefined && val !== null && String(val).trim() !== '') {
        detailRows.push([label, String(val).trim()]);
      }
    }
    if (overrides?.remarks?.trim()) {
      detailRows.push(['Booking Notes', overrides.remarks.trim()]);
    }

    return {
      jobNo: job.jobNo,
      jobTypeLabel: formatJobType(job.jobType),
      createdDate: job.createdAt.toISOString().slice(0, 10),
      mode: job.mode,
      status: job.operationalStatus,
      customerName: job.customer?.name ?? '-',
      customerCode: job.customer?.code ?? '-',
      origin,
      destination,
      currencyCode: job.currency?.code ?? 'USD',
      quotationNo:
        job.booking?.quotationVersion?.quotation?.quotationNo ?? null,
      bookingNo: job.booking?.bookingNo ?? null,
      localContactName:
        overrides?.localContactName ||
        (typeof direct.localContactName === 'string' &&
        direct.localContactName.trim()
          ? direct.localContactName.trim()
          : 'Kuwait Operations Desk'),
      localContactPhone:
        overrides?.localContactPhone ||
        (typeof direct.localContactPhone === 'string' &&
        direct.localContactPhone.trim()
          ? direct.localContactPhone.trim()
          : '+965 55404634'),
      localContactEmail:
        overrides?.localContactEmail ||
        (typeof direct.localContactEmail === 'string' &&
        direct.localContactEmail.trim()
          ? direct.localContactEmail.trim()
          : 'info.kw@apexfls.com'),
      detailRows,
      vendorRateLines: (job.budgetLines ?? []).map((bl) => ({
        chargeCode: bl.chargeCode
          ? `${bl.chargeCode.code} - ${bl.chargeCode.name}`
          : '-',
        vendorName: bl.vendor?.name ?? '-',
        quantity: Number(bl.quantity ?? 1).toFixed(2),
        cost: Number(bl.budgetCost ?? 0).toFixed(2),
        currencyCode: bl.currency?.code ?? job.currency?.code ?? 'USD',
      })),
    };
  }

  async generateJobPdf(jobId: string): Promise<{
    filename: string;
    buffer: Buffer;
  }> {
    const job = await this.getJobById(jobId);
    const pdfInput = this.buildJobPdfInput(job);
    const buffer = buildJobBookingPdf(pdfInput);
    return {
      filename: `${pdfInput.jobNo}.pdf`,
      buffer,
    };
  }

  async sendAgentBookingEmail(
    jobId: string,
    dto: SendAgentBookingDto,
    actorId: string,
  ) {
    const job = await this.getJobById(jobId);
    const pdfInput = this.buildJobPdfInput(job, {
      localContactName: dto.localContactName,
      localContactPhone: dto.localContactPhone,
      localContactEmail: dto.localContactEmail,
      remarks: dto.remarks,
    });

    const lines = [
      `Dear Agent Partner,`,
      ``,
      `Please find below the Booking Confirmation for Job ${pdfInput.jobNo}:`,
      `- Job Number: ${pdfInput.jobNo}`,
      `- Job Type: ${pdfInput.jobTypeLabel}`,
      `- Transport Mode: ${pdfInput.mode}`,
      `- Customer: ${pdfInput.customerName}`,
      `- Origin: ${pdfInput.origin}`,
      `- Destination: ${pdfInput.destination}`,
      ...pdfInput.detailRows.map(([k, v]) => `- ${k}: ${v}`),
      ``,
      `Kuwait Local Contact Details:`,
      `- Contact Person: ${pdfInput.localContactName || '-'}`,
      `- Phone: ${pdfInput.localContactPhone || '-'}`,
      `- Email: ${pdfInput.localContactEmail || '-'}`,
      ``,
      `Kindly confirm receipt and share handling updates.`,
      `Regards,`,
      `Apex Global Logistics (Kuwait)`,
    ];

    const subject = `Booking Confirmation — ${pdfInput.jobNo} (${pdfInput.origin} to ${pdfInput.destination})`;
    const body = lines.join('\n');

    let deliveryStatus: 'ACCEPTED_BY_SMTP' | 'FAILED' | 'DISABLED' = 'DISABLED';
    let errorMessage: string | null = null;
    if (this.emailProvider) {
      try {
        const res = await this.emailProvider.sendEmail({
          to: dto.recipientEmail,
          subject,
          body,
          idempotencyKey: `job-agent-booking-${job.id}-${Date.now()}`,
        });
        deliveryStatus = res.status;
        errorMessage = res.errorMessage ?? null;
      } catch (err) {
        deliveryStatus = 'FAILED';
        errorMessage = err instanceof Error ? err.message : String(err);
      }
    }

    await this.prisma.auditLog.create({
      data: {
        userId: actorId,
        module: 'JOBS',
        action: 'AGENT_BOOKING_EMAIL_SENT',
        description: JSON.stringify({
          entityType: 'Job',
          entityId: job.id,
          jobNo: job.jobNo,
          recipientEmail: dto.recipientEmail,
          deliveryStatus,
          errorMessage,
        }),
      },
    });

    return {
      jobNo: job.jobNo,
      recipientEmail: dto.recipientEmail,
      deliveryStatus,
      errorMessage,
    };
  }
}
