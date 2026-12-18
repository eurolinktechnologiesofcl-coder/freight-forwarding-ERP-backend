import {
  BadRequestException,
  ConflictException,
  ForbiddenException,
  Injectable,
  NotFoundException,
  UnprocessableEntityException,
} from '@nestjs/common';
import {
  AccountType,
  ApprovalEntityType,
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
import type {
  CreateJobBudgetLineDto,
  UpdateJobBudgetLineDto,
} from './dto/job-budget-line.dto.js';
import type { ListJobsQueryDto } from './dto/list-jobs-query.dto.js';
import type { ReleaseCreditHoldDto } from './dto/release-credit-hold.dto.js';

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
      budgetCost: true,
      budgetRevenue: true,
      currencyId: true,
      exchangeRateSnapshot: true,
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
} satisfies Prisma.JobInclude;

@Injectable()
export class JobsService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly approvalsService: ApprovalsService,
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

      const openInvoicesAmount = new Prisma.Decimal(0);
      const unbilledJobsAmount = new Prisma.Decimal(
        unbilledAgg._sum.budgetRevenueTotal ?? 0,
      );
      const newJobBudgetAmount = new Prisma.Decimal(
        locked.budgetRevenueTotal ?? 0,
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

  private static readonly FINANCE_OR_OPS_BUDGET_PERMISSIONS = new Set([
    'jobs.update',
    'job_costing.update',
    'job_costing.finalize',
  ]);

  private static readonly BUDGET_LINE_SELECT = {
    id: true,
    jobId: true,
    chargeCodeId: true,
    budgetCost: true,
    budgetRevenue: true,
    currencyId: true,
    exchangeRateSnapshot: true,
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
      );
      const isJobCreator = job.createdById === actorId;
      if (!hasAuthority && !isJobCreator) {
        throw new ForbiddenException(
          'Only the Job creator, Finance, or Operations users can add Job budget lines',
        );
      }

      const budgetRevenue = Number(dto.budgetRevenue);
      const budgetCost = Number(dto.budgetCost ?? 0);
      this.assertValidBudgetAmounts(budgetRevenue, budgetCost);

      const currencyId = dto.currencyId ?? job.currencyId;
      const exchangeRateSnapshot = Number(
        dto.exchangeRateSnapshot ?? job.exchangeRateSnapshot ?? 1,
      );
      if (!Number.isFinite(exchangeRateSnapshot) || exchangeRateSnapshot <= 0) {
        throw new BadRequestException(
          'exchangeRateSnapshot must be greater than 0',
        );
      }

      await this.validateBudgetLineRefs(tx, dto.chargeCodeId, currencyId);

      const created = await tx.jobBudgetLine.create({
        data: {
          jobId,
          chargeCodeId: dto.chargeCodeId,
          budgetRevenue: new Prisma.Decimal(budgetRevenue),
          budgetCost: new Prisma.Decimal(budgetCost),
          currencyId,
          exchangeRateSnapshot: new Prisma.Decimal(exchangeRateSnapshot),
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
            budgetRevenue: String(created.budgetRevenue),
            budgetCost: String(created.budgetCost),
            currencyId: created.currencyId,
            exchangeRateSnapshot: String(created.exchangeRateSnapshot),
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
      );
      const isUploader = existing.createdById === actorId;
      if (!hasAuthority && !isUploader) {
        throw new ForbiddenException(
          'Only Finance, Operations, or the original uploader can edit this Job budget line',
        );
      }

      const nextChargeCodeId = dto.chargeCodeId ?? existing.chargeCodeId;
      const nextCurrencyId = dto.currencyId ?? existing.currencyId;
      const nextRevenue =
        dto.budgetRevenue !== undefined
          ? Number(dto.budgetRevenue)
          : Number(existing.budgetRevenue);
      const nextCost =
        dto.budgetCost !== undefined
          ? Number(dto.budgetCost)
          : Number(existing.budgetCost);
      const nextFx =
        dto.exchangeRateSnapshot !== undefined
          ? Number(dto.exchangeRateSnapshot)
          : Number(existing.exchangeRateSnapshot);

      this.assertValidBudgetAmounts(nextRevenue, nextCost);
      if (!Number.isFinite(nextFx) || nextFx <= 0) {
        throw new BadRequestException(
          'exchangeRateSnapshot must be greater than 0',
        );
      }

      await this.validateBudgetLineRefs(tx, nextChargeCodeId, nextCurrencyId);

      const updated = await tx.jobBudgetLine.update({
        where: { id: existing.id },
        data: {
          chargeCodeId: nextChargeCodeId,
          currencyId: nextCurrencyId,
          budgetRevenue: new Prisma.Decimal(nextRevenue),
          budgetCost: new Prisma.Decimal(nextCost),
          exchangeRateSnapshot: new Prisma.Decimal(nextFx),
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
            budgetRevenue: String(existing.budgetRevenue),
            budgetCost: String(existing.budgetCost),
            currencyId: existing.currencyId,
            exchangeRateSnapshot: String(existing.exchangeRateSnapshot),
            approvalStatus: existing.approvalStatus,
          },
          after: {
            chargeCodeId: updated.chargeCodeId,
            budgetRevenue: String(updated.budgetRevenue),
            budgetCost: String(updated.budgetCost),
            currencyId: updated.currencyId,
            exchangeRateSnapshot: String(updated.exchangeRateSnapshot),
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
      );
      const isUploader = existing.createdById === actorId;
      if (!hasAuthority && !isUploader) {
        throw new ForbiddenException(
          'Only the original uploader, Finance, or Operations users can delete this Job budget line',
        );
      }

      if (typeof tx.arInvoiceLine?.count === 'function') {
        const postedBilledCount = await tx.arInvoiceLine.count({
          where: {
            chargeCodeId: existing.chargeCodeId,
            arInvoice: {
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
            budgetRevenue: String(existing.budgetRevenue),
            budgetCost: String(existing.budgetCost),
            currencyId: existing.currencyId,
            exchangeRateSnapshot: String(existing.exchangeRateSnapshot),
          },
        },
      );

      return { id: existing.id, deletedAt };
    });
  }

  private async lockAndAssertMutableJob(
    tx: Prisma.TransactionClient,
    jobId: string,
  ) {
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
  ): Promise<boolean> {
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
        if (
          JobsService.FINANCE_OR_OPS_BUDGET_PERMISSIONS.has(
            rp.permission.name,
          )
        ) {
          return true;
        }
      }
    }
    return false;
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
  ): Promise<void> {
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
      select: { id: true, code: true, isActive: true },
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
}
