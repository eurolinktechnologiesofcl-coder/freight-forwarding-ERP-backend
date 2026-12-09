import {
  ConflictException,
  Injectable,
  NotFoundException,
  UnprocessableEntityException,
} from '@nestjs/common';
import {
  ApBillStatus,
  ApPaymentStatus,
  ApprovalEntityType,
  ApprovalRequestStatus,
  ArInvoiceStatus,
  ArReceiptStatus,
  ChecklistItemStatus,
  JobAccrualStatus,
  JobClosureStatus,
  PodStatus,
} from '@prisma/client';
import { PrismaService } from '../database/prisma.service.js';
import type { ReopenJobDto } from './dto/job-costing.dto.js';

export interface ClosureCheckItem {
  key: string;
  label: string;
  passed: boolean;
  blockingCount: number;
  details: string;
}

@Injectable()
export class JobClosureService {
  constructor(private readonly prisma: PrismaService) {}

  async getClosureChecklist(jobId: string) {
    const job = await this.prisma.job.findUnique({
      where: { id: jobId },
      include: {
        customer: { select: { id: true, name: true } },
        closedBy: { select: { id: true, name: true, email: true } },
        reopenLogs: {
          orderBy: { reopenedAt: 'desc' },
          include: {
            reopenedBy: { select: { id: true, name: true, email: true } },
          },
        },
      },
    });
    if (!job) {
      throw new NotFoundException(`Job ${jobId} not found`);
    }

    const [
      verifiedPodCount,
      pendingMandatoryDocsCount,
      openApBillsCount,
      openArInvoicesCount,
      openArReceiptsCount,
      openApPaymentsCount,
      draftAccrualsCount,
    ] = await Promise.all([
      this.prisma.proofOfDelivery.count({
        where: { jobId, status: PodStatus.VERIFIED },
      }),
      this.prisma.jobDocumentChecklist.count({
        where: {
          jobId,
          isMandatory: true,
          status: {
            notIn: [ChecklistItemStatus.SATISFIED, ChecklistItemStatus.WAIVED],
          },
        },
      }),
      this.prisma.apBill.count({
        where: {
          jobId,
          status: {
            in: [
              ApBillStatus.DRAFT,
              ApBillStatus.PENDING_APPROVAL,
              ApBillStatus.APPROVED,
            ],
          },
        },
      }),
      this.prisma.arInvoice.count({
        where: {
          jobId,
          status: {
            in: [
              ArInvoiceStatus.DRAFT,
              ArInvoiceStatus.PENDING_APPROVAL,
              ArInvoiceStatus.APPROVED,
            ],
          },
        },
      }),
      this.prisma.arReceipt.count({
        where: {
          status: ArReceiptStatus.DRAFT,
          allocations: { some: { invoice: { jobId } } },
        },
      }),
      this.prisma.apPayment.count({
        where: {
          status: {
            in: [
              ApPaymentStatus.DRAFT,
              ApPaymentStatus.PENDING_APPROVAL,
              ApPaymentStatus.APPROVED,
            ],
          },
          allocations: { some: { bill: { jobId } } },
        },
      }),
      this.prisma.jobAccrual.count({
        where: { jobId, status: JobAccrualStatus.DRAFT },
      }),
    ]);

    const checks: ClosureCheckItem[] = [
      {
        key: 'podVerified',
        label: 'Proof of Delivery verified',
        passed: verifiedPodCount > 0,
        blockingCount: verifiedPodCount > 0 ? 0 : 1,
        details:
          verifiedPodCount > 0
            ? `${verifiedPodCount} verified POD record(s)`
            : 'No verified Proof of Delivery found',
      },
      {
        key: 'mandatoryDocsComplete',
        label: 'All mandatory documents satisfied or waived',
        passed: pendingMandatoryDocsCount === 0,
        blockingCount: pendingMandatoryDocsCount,
        details:
          pendingMandatoryDocsCount === 0
            ? 'All mandatory checklist items complete'
            : `${pendingMandatoryDocsCount} mandatory document(s) still pending`,
      },
      {
        key: 'noOpenApBills',
        label: 'No open/unposted AP vendor bills',
        passed: openApBillsCount === 0,
        blockingCount: openApBillsCount,
        details:
          openApBillsCount === 0
            ? 'No open AP bills'
            : `${openApBillsCount} AP bill(s) in DRAFT/PENDING_APPROVAL/APPROVED`,
      },
      {
        key: 'noOpenArInvoices',
        label: 'No open/unposted AR customer invoices',
        passed: openArInvoicesCount === 0,
        blockingCount: openArInvoicesCount,
        details:
          openArInvoicesCount === 0
            ? 'No open AR invoices'
            : `${openArInvoicesCount} AR invoice(s) in DRAFT/PENDING_APPROVAL/APPROVED`,
      },
      {
        key: 'noOpenArReceipts',
        label: 'No unposted AR customer receipts',
        passed: openArReceiptsCount === 0,
        blockingCount: openArReceiptsCount,
        details:
          openArReceiptsCount === 0
            ? 'No draft AR receipts'
            : `${openArReceiptsCount} AR receipt(s) still in DRAFT`,
      },
      {
        key: 'noOpenApPayments',
        label: 'No open/unposted AP vendor payments',
        passed: openApPaymentsCount === 0,
        blockingCount: openApPaymentsCount,
        details:
          openApPaymentsCount === 0
            ? 'No open AP payments'
            : `${openApPaymentsCount} AP payment(s) in DRAFT/PENDING_APPROVAL/APPROVED`,
      },
      {
        key: 'noDraftAccruals',
        label: 'No draft job accruals',
        passed: draftAccrualsCount === 0,
        blockingCount: draftAccrualsCount,
        details:
          draftAccrualsCount === 0
            ? 'No draft accruals'
            : `${draftAccrualsCount} accrual(s) still in DRAFT`,
      },
    ];

    const canClose =
      job.closureStatus !== JobClosureStatus.CLOSED &&
      checks.every((check) => check.passed);

    return {
      jobId: job.id,
      jobNo: job.jobNo,
      customer: job.customer,
      operationalStatus: job.operationalStatus,
      closureStatus: job.closureStatus,
      isReadOnly: job.isReadOnly,
      closedAt: job.closedAt,
      closedBy: job.closedBy,
      canClose,
      checks,
      reopenLogs: job.reopenLogs,
    };
  }

  async closeJob(jobId: string, userId: string) {
    const checklist = await this.getClosureChecklist(jobId);

    if (checklist.closureStatus === JobClosureStatus.CLOSED) {
      throw new ConflictException(`Job ${checklist.jobNo} is already closed`);
    }

    const failedChecks = checklist.checks.filter((check) => !check.passed);
    if (failedChecks.length > 0) {
      throw new UnprocessableEntityException(
        `Cannot close job ${checklist.jobNo}: ${failedChecks
          .map((c) => c.label)
          .join('; ')}`,
      );
    }

    const updatedJob = await this.prisma.job.update({
      where: { id: jobId },
      data: {
        closureStatus: JobClosureStatus.CLOSED,
        isReadOnly: true,
        closedById: userId,
        closedAt: new Date(),
      },
      include: {
        customer: { select: { id: true, name: true } },
        closedBy: { select: { id: true, name: true, email: true } },
      },
    });

    return {
      job: updatedJob,
      checklist: await this.getClosureChecklist(jobId),
    };
  }

  async reopenJob(jobId: string, dto: ReopenJobDto, userId: string) {
    const job = await this.prisma.job.findUnique({ where: { id: jobId } });
    if (!job) {
      throw new NotFoundException(`Job ${jobId} not found`);
    }

    if (job.closureStatus !== JobClosureStatus.CLOSED) {
      throw new ConflictException(
        `Only CLOSED jobs can be reopened (current status: ${job.closureStatus})`,
      );
    }

    return this.prisma.$transaction(async (tx) => {
      const approvalRequest = await tx.approvalRequest.create({
        data: {
          entityType: ApprovalEntityType.JOB_REOPEN,
          status: ApprovalRequestStatus.APPROVED,
          requestedById: userId,
          jobId,
        },
      });

      const reopenLog = await tx.jobReopenLog.create({
        data: {
          jobId,
          approvalRequestId: approvalRequest.id,
          requestedById: userId,
          approvedById: userId,
          reopenedById: userId,
          reason: dto.reason,
          previousClosedAt: job.closedAt,
        },
      });

      const updatedJob = await tx.job.update({
        where: { id: jobId },
        data: {
          closureStatus: JobClosureStatus.REOPENED,
          isReadOnly: false,
        },
        include: {
          customer: { select: { id: true, name: true } },
        },
      });

      return {
        job: updatedJob,
        reopenLog,
      };
    });
  }
}
