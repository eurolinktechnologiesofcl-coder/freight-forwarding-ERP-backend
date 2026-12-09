import {
  BadRequestException,
  ConflictException,
  Injectable,
  NotFoundException,
} from '@nestjs/common';
import {
  ApprovalEntityType,
  CreditCheckResult,
  CreditHoldReleaseType,
  JobCreditCheckStatus,
  Prisma,
} from '@prisma/client';
import { ApprovalsService } from '../approvals/approvals.service.js';
import { PrismaService } from '../database/prisma.service.js';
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
    orderBy: { createdAt: 'asc' as const },
    select: {
      id: true,
      chargeCodeId: true,
      budgetCost: true,
      budgetRevenue: true,
      currencyId: true,
      exchangeRateSnapshot: true,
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
}
