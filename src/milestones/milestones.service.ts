import {
  BadRequestException,
  ConflictException,
  Injectable,
  NotFoundException,
  Optional,
} from '@nestjs/common';
import type {
  JobMilestone,
  MilestoneChangeType,
  MilestoneType,
  Prisma,
  TransportMode,
} from '@prisma/client';
import { PrismaService } from '../database/prisma.service.js';
import { NotificationsService } from '../notifications/notifications.service.js';
import type { CancelJobMilestoneDto } from './dto/cancel-job-milestone.dto.js';
import type { CreateJobMilestoneDto } from './dto/create-job-milestone.dto.js';
import type { CreateMilestoneTypeDto } from './dto/create-milestone-type.dto.js';
import type { UpdateJobMilestoneDto } from './dto/update-job-milestone.dto.js';
import type { UpdateMilestoneTypeDto } from './dto/update-milestone-type.dto.js';

interface LockedJobRow {
  id: string;
  mode: TransportMode;
  closure_status: string;
  is_read_only: boolean;
}

interface LockedJobMilestoneRow {
  id: string;
  job_id: string;
  milestone_type_id: string;
  occurrence_no: number;
  sequence_no: number;
  status: string;
  expected_at: Date | null;
  actual_at: Date | null;
  location: string | null;
  remarks: string | null;
  is_mandatory: boolean;
  notify_customer: boolean;
}

@Injectable()
export class MilestonesService {
  constructor(
    private readonly prisma: PrismaService,
    @Optional() private readonly notificationsService?: NotificationsService,
  ) {}

  async createMilestoneType(
    dto: CreateMilestoneTypeDto,
    actorId: string,
  ): Promise<MilestoneType> {
    if (dto.notificationTemplateId) {
      const tpl = await this.prisma.notificationTemplate.findUnique({
        where: { id: dto.notificationTemplateId },
        select: { id: true, isActive: true },
      });
      if (!tpl || !tpl.isActive) {
        throw new BadRequestException('Referenced notification template is invalid or inactive');
      }
    }

    try {
      return await this.prisma.$transaction(async (tx) => {
        const created = await tx.milestoneType.create({
          data: {
            code: dto.code,
            name: dto.name,
            mode: dto.mode ?? null,
            defaultSequence: dto.defaultSequence,
            allowMultiple: dto.allowMultiple ?? false,
            isMandatoryForClosure: dto.isMandatoryForClosure ?? false,
            notifyCustomerByDefault: dto.notifyCustomerByDefault ?? false,
            notificationTemplateId: dto.notificationTemplateId ?? null,
            isActive: dto.isActive ?? true,
          },
        });

        await tx.auditLog.create({
          data: {
            userId: actorId,
            module: 'MILESTONES',
            action: 'MILESTONE_TYPE_CREATED',
            description: `Created milestone type ${created.code} (${created.name})`,
          },
        });

        return created;
      });
    } catch (error) {
      if (this.isPrismaUniqueError(error)) {
        throw new ConflictException(`Milestone type code "${dto.code}" already exists`);
      }
      throw error;
    }
  }

  async listMilestoneTypes(filters?: {
    mode?: TransportMode;
    isActive?: boolean;
  }): Promise<MilestoneType[]> {
    return this.prisma.milestoneType.findMany({
      where: {
        ...(filters?.mode ? { mode: filters.mode } : {}),
        ...(filters?.isActive !== undefined ? { isActive: filters.isActive } : {}),
      },
      orderBy: [{ defaultSequence: 'asc' }, { code: 'asc' }],
    });
  }

  async listAvailableTypesForJob(jobId: string): Promise<MilestoneType[]> {
    const job = await this.prisma.job.findUnique({
      where: { id: jobId },
      select: { id: true, mode: true },
    });
    if (!job) {
      throw new NotFoundException('Job not found');
    }

    return this.prisma.milestoneType.findMany({
      where: {
        isActive: true,
        OR: [{ mode: null }, { mode: job.mode }],
      },
      orderBy: [{ defaultSequence: 'asc' }, { code: 'asc' }],
    });
  }

  async updateMilestoneType(
    typeId: string,
    dto: UpdateMilestoneTypeDto,
    actorId: string,
  ): Promise<MilestoneType> {
    const existing = await this.prisma.milestoneType.findUnique({
      where: { id: typeId },
    });
    if (!existing) {
      throw new NotFoundException('Milestone type not found');
    }

    if (dto.notificationTemplateId) {
      const tpl = await this.prisma.notificationTemplate.findUnique({
        where: { id: dto.notificationTemplateId },
        select: { id: true, isActive: true },
      });
      if (!tpl || !tpl.isActive) {
        throw new BadRequestException('Referenced notification template is invalid or inactive');
      }
    }

    return this.prisma.$transaction(async (tx) => {
      const updated = await tx.milestoneType.update({
        where: { id: typeId },
        data: {
          ...(dto.name !== undefined ? { name: dto.name } : {}),
          ...(dto.mode !== undefined ? { mode: dto.mode } : {}),
          ...(dto.defaultSequence !== undefined ? { defaultSequence: dto.defaultSequence } : {}),
          ...(dto.allowMultiple !== undefined ? { allowMultiple: dto.allowMultiple } : {}),
          ...(dto.isMandatoryForClosure !== undefined
            ? { isMandatoryForClosure: dto.isMandatoryForClosure }
            : {}),
          ...(dto.notifyCustomerByDefault !== undefined
            ? { notifyCustomerByDefault: dto.notifyCustomerByDefault }
            : {}),
          ...(dto.notificationTemplateId !== undefined
            ? { notificationTemplateId: dto.notificationTemplateId }
            : {}),
          ...(dto.isActive !== undefined ? { isActive: dto.isActive } : {}),
        },
      });

      await tx.auditLog.create({
        data: {
          userId: actorId,
          module: 'MILESTONES',
          action: 'MILESTONE_TYPE_UPDATED',
          description: `Updated milestone type ${updated.code} (${updated.id})`,
        },
      });

      return updated;
    });
  }

  async createJobMilestone(
    jobId: string,
    dto: CreateJobMilestoneDto,
    actorId: string,
  ): Promise<JobMilestone> {
    const status = dto.status ?? 'PENDING';
    if (status === 'COMPLETED' && !dto.actualAt) {
      throw new BadRequestException('actualAt is required when milestone status is COMPLETED');
    }

    try {
      const committed = await this.prisma.$transaction(async (tx) => {
        const job = await this.lockWritableJob(tx, jobId);

        const milestoneType = await tx.milestoneType.findUnique({
          where: { id: dto.milestoneTypeId },
        });
        if (!milestoneType || !milestoneType.isActive) {
          throw new BadRequestException('Referenced milestone type is invalid or inactive');
        }
        if (milestoneType.mode && milestoneType.mode !== job.mode) {
          throw new BadRequestException(
            `Milestone type ${milestoneType.code} is restricted to ${milestoneType.mode} mode`,
          );
        }

        const activeOfType = await tx.jobMilestone.findMany({
          where: {
            jobId,
            milestoneTypeId: dto.milestoneTypeId,
            status: { not: 'CANCELLED' },
          },
          select: { occurrenceNo: true },
        });

        if (!milestoneType.allowMultiple && activeOfType.length > 0) {
          throw new ConflictException(
            `Milestone type ${milestoneType.code} does not allow multiple active occurrences for one job`,
          );
        }

        const maxOccurrence = activeOfType.reduce(
          (max, m) => (m.occurrenceNo > max ? m.occurrenceNo : max),
          0,
        );
        const occurrenceNo = maxOccurrence + 1;

        const activeMilestones = await tx.jobMilestone.findMany({
          where: { jobId, status: { not: 'CANCELLED' } },
          select: { sequenceNo: true },
        });
        const usedSeqs = new Set(activeMilestones.map((m) => m.sequenceNo));

        let sequenceNo: number;
        if (dto.sequenceNo !== undefined) {
          if (usedSeqs.has(dto.sequenceNo)) {
            throw new ConflictException(
              `Sequence number ${dto.sequenceNo} is already in use by an active milestone on this job`,
            );
          }
          sequenceNo = dto.sequenceNo;
        } else if (!usedSeqs.has(milestoneType.defaultSequence)) {
          sequenceNo = milestoneType.defaultSequence;
        } else {
          const maxSeq = activeMilestones.reduce(
            (max, m) => (m.sequenceNo > max ? m.sequenceNo : max),
            0,
          );
          sequenceNo = maxSeq + 1;
        }

        const created = await tx.jobMilestone.create({
          data: {
            jobId,
            milestoneTypeId: dto.milestoneTypeId,
            occurrenceNo,
            sequenceNo,
            status,
            expectedAt: dto.expectedAt ? new Date(dto.expectedAt) : null,
            actualAt: dto.actualAt ? new Date(dto.actualAt) : null,
            location: dto.location ?? null,
            remarks: dto.remarks ?? null,
            isMandatory: dto.isMandatory ?? milestoneType.isMandatoryForClosure,
            notifyCustomer: dto.notifyCustomer ?? milestoneType.notifyCustomerByDefault,
            createdById: actorId,
            updatedById: actorId,
          },
        });

        const changeType: MilestoneChangeType = status === 'COMPLETED' ? 'COMPLETED' : 'CREATED';
        const history = await tx.jobMilestoneHistory.create({
          data: {
            jobMilestoneId: created.id,
            changeType,
            previousValues: undefined,
            newValues: this.toHistorySnapshot(created),
            changedById: actorId,
          },
        });

        await tx.auditLog.create({
          data: {
            userId: actorId,
            module: 'MILESTONES',
            action: 'JOB_MILESTONE_CREATED',
            description: `Created milestone ${milestoneType.code} #${occurrenceNo} (seq ${sequenceNo}) on job ${jobId}`,
          },
        });

        return { created, history, milestoneType };
      });

      if (committed.created.notifyCustomer) {
        await this.enqueueMilestoneNotification(
          jobId,
          committed.created,
          committed.history.id,
          committed.milestoneType,
          actorId,
        );
      }

      return committed.created;
    } catch (error) {
      if (this.isPrismaUniqueError(error)) {
        throw new ConflictException('Milestone sequence or occurrence conflicts with an active milestone');
      }
      throw error;
    }
  }

  async updateJobMilestone(
    jobId: string,
    milestoneId: string,
    dto: UpdateJobMilestoneDto,
    actorId: string,
  ): Promise<JobMilestone> {
    try {
      const committed = await this.prisma.$transaction(async (tx) => {
        await this.lockWritableJob(tx, jobId);
        const existing = await this.lockJobMilestone(tx, jobId, milestoneId);

        if (existing.status === 'CANCELLED') {
          throw new ConflictException('Cancelled milestones cannot be modified');
        }

        const isCorrection = existing.status === 'COMPLETED';
        if (isCorrection) {
          if (!dto.reason || dto.reason.trim().length === 0) {
            throw new BadRequestException('A reason is required to correct a completed milestone');
          }
          if (dto.status && dto.status !== 'COMPLETED') {
            throw new ConflictException('Completed milestones cannot be reverted to PENDING or IN_PROGRESS');
          }
          if (dto.sequenceNo !== undefined && dto.sequenceNo !== existing.sequence_no) {
            throw new ConflictException('Completed milestones cannot be reordered');
          }
        }

        if (dto.sequenceNo !== undefined && dto.sequenceNo !== existing.sequence_no) {
          const conflicting = await tx.jobMilestone.findFirst({
            where: {
              jobId,
              sequenceNo: dto.sequenceNo,
              status: { not: 'CANCELLED' },
              id: { not: milestoneId },
            },
            select: { id: true },
          });
          if (conflicting) {
            throw new ConflictException(
              `Sequence number ${dto.sequenceNo} is already in use by another active milestone`,
            );
          }
        }

        const nextStatus = dto.status ?? existing.status;
        const nextActualAt =
          dto.actualAt !== undefined ? new Date(dto.actualAt) : existing.actual_at;
        if (nextStatus === 'COMPLETED' && !nextActualAt) {
          throw new BadRequestException('actualAt is required when milestone status is COMPLETED');
        }

        const updated = await tx.jobMilestone.update({
          where: { id: milestoneId },
          data: {
            ...(dto.sequenceNo !== undefined ? { sequenceNo: dto.sequenceNo } : {}),
            ...(dto.status !== undefined ? { status: dto.status } : {}),
            ...(dto.expectedAt !== undefined ? { expectedAt: new Date(dto.expectedAt) } : {}),
            ...(dto.actualAt !== undefined ? { actualAt: new Date(dto.actualAt) } : {}),
            ...(dto.location !== undefined ? { location: dto.location } : {}),
            ...(dto.remarks !== undefined ? { remarks: dto.remarks } : {}),
            ...(dto.isMandatory !== undefined ? { isMandatory: dto.isMandatory } : {}),
            ...(dto.notifyCustomer !== undefined ? { notifyCustomer: dto.notifyCustomer } : {}),
            updatedById: actorId,
          },
        });

        let changeType: MilestoneChangeType = 'UPDATED';
        if (isCorrection) {
          changeType = 'CORRECTED';
        } else if (nextStatus === 'COMPLETED') {
          changeType = 'COMPLETED';
        }

        const history = await tx.jobMilestoneHistory.create({
          data: {
            jobMilestoneId: milestoneId,
            changeType,
            previousValues: this.toLockedHistorySnapshot(existing),
            newValues: this.toHistorySnapshot(updated),
            reason: dto.reason?.trim() ?? null,
            changedById: actorId,
          },
        });

        await tx.auditLog.create({
          data: {
            userId: actorId,
            module: 'MILESTONES',
            action:
              changeType === 'CORRECTED' ? 'JOB_MILESTONE_CORRECTED' : 'JOB_MILESTONE_UPDATED',
            description: `${changeType} milestone ${milestoneId} on job ${jobId}`,
          },
        });

        const milestoneType = await tx.milestoneType.findUnique({
          where: { id: existing.milestone_type_id },
        });

        return { updated, history, milestoneType };
      });

      if (committed.updated.notifyCustomer && committed.milestoneType) {
        await this.enqueueMilestoneNotification(
          jobId,
          committed.updated,
          committed.history.id,
          committed.milestoneType,
          actorId,
        );
      }

      return committed.updated;
    } catch (error) {
      if (this.isPrismaUniqueError(error)) {
        throw new ConflictException('Milestone sequence conflicts with another active milestone');
      }
      throw error;
    }
  }

  async cancelJobMilestone(
    jobId: string,
    milestoneId: string,
    dto: CancelJobMilestoneDto,
    actorId: string,
  ): Promise<JobMilestone> {
    const trimmedReason = dto.reason?.trim();
    if (!trimmedReason) {
      throw new BadRequestException('A non-empty cancellation reason is required');
    }

    const committed = await this.prisma.$transaction(async (tx) => {
      await this.lockWritableJob(tx, jobId);
      const existing = await this.lockJobMilestone(tx, jobId, milestoneId);

      if (existing.status === 'CANCELLED') {
        throw new ConflictException('Milestone is already cancelled');
      }

      const cancelled = await tx.jobMilestone.update({
        where: { id: milestoneId },
        data: {
          status: 'CANCELLED',
          updatedById: actorId,
        },
      });

      const history = await tx.jobMilestoneHistory.create({
        data: {
          jobMilestoneId: milestoneId,
          changeType: 'CANCELLED',
          previousValues: this.toLockedHistorySnapshot(existing),
          newValues: this.toHistorySnapshot(cancelled),
          reason: trimmedReason,
          changedById: actorId,
        },
      });

      await tx.auditLog.create({
        data: {
          userId: actorId,
          module: 'MILESTONES',
          action: 'JOB_MILESTONE_CANCELLED',
          description: `Cancelled milestone ${milestoneId} on job ${jobId}: ${trimmedReason}`,
        },
      });

      const milestoneType = await tx.milestoneType.findUnique({
        where: { id: existing.milestone_type_id },
      });

      return { cancelled, history, milestoneType };
    });

    if (committed.cancelled.notifyCustomer && committed.milestoneType) {
      await this.enqueueMilestoneNotification(
        jobId,
        committed.cancelled,
        committed.history.id,
        committed.milestoneType,
        actorId,
      );
    }

    return committed.cancelled;
  }

  async listJobMilestones(jobId: string, includeCancelled = false): Promise<JobMilestone[]> {
    const job = await this.prisma.job.findUnique({
      where: { id: jobId },
      select: { id: true },
    });
    if (!job) {
      throw new NotFoundException('Job not found');
    }

    return this.prisma.jobMilestone.findMany({
      where: {
        jobId,
        ...(includeCancelled ? {} : { status: { not: 'CANCELLED' } }),
      },
      include: { milestoneType: true },
      orderBy: [{ sequenceNo: 'asc' }, { createdAt: 'asc' }],
    });
  }

  async getJobMilestoneHistory(jobId: string, milestoneId: string) {
    const milestone = await this.prisma.jobMilestone.findFirst({
      where: { id: milestoneId, jobId },
      select: { id: true },
    });
    if (!milestone) {
      throw new NotFoundException('Milestone not found for this job');
    }

    return this.prisma.jobMilestoneHistory.findMany({
      where: { jobMilestoneId: milestoneId },
      orderBy: { changedAt: 'asc' },
    });
  }

  private async enqueueMilestoneNotification(
    jobId: string,
    milestone: JobMilestone,
    historyId: string,
    milestoneType: MilestoneType,
    actorId: string,
  ): Promise<void> {
    if (!this.notificationsService) {
      return;
    }
    await this.notificationsService.tryEnqueueForJobEvent({
      jobId,
      eventType: 'MILESTONE_UPDATED',
      idempotencyKey: `job:${jobId}:milestone:${milestone.id}:history:${historyId}`,
      jobMilestoneId: milestone.id,
      notificationTemplateId: milestoneType.notificationTemplateId ?? undefined,
      variables: {
        milestoneCode: milestoneType.code,
        milestoneName: milestoneType.name,
        occurrenceNo: milestone.occurrenceNo,
        sequenceNo: milestone.sequenceNo,
        milestoneStatus: milestone.status,
        location: milestone.location ?? '',
        expectedAt: milestone.expectedAt ? milestone.expectedAt.toISOString() : '',
        actualAt: milestone.actualAt ? milestone.actualAt.toISOString() : '',
        remarks: milestone.remarks ?? '',
      },
      actorId,
    });
  }

  private toHistorySnapshot(milestone: JobMilestone): Prisma.InputJsonObject {
    return {
      occurrenceNo: milestone.occurrenceNo,
      sequenceNo: milestone.sequenceNo,
      status: milestone.status,
      expectedAt: milestone.expectedAt ? milestone.expectedAt.toISOString() : null,
      actualAt: milestone.actualAt ? milestone.actualAt.toISOString() : null,
      location: milestone.location,
      remarks: milestone.remarks,
      isMandatory: milestone.isMandatory,
      notifyCustomer: milestone.notifyCustomer,
    };
  }

  private toLockedHistorySnapshot(row: LockedJobMilestoneRow): Prisma.InputJsonObject {
    return {
      occurrenceNo: row.occurrence_no,
      sequenceNo: row.sequence_no,
      status: row.status,
      expectedAt: row.expected_at ? row.expected_at.toISOString() : null,
      actualAt: row.actual_at ? row.actual_at.toISOString() : null,
      location: row.location,
      remarks: row.remarks,
      isMandatory: row.is_mandatory,
      notifyCustomer: row.notify_customer,
    };
  }

  private async lockWritableJob(tx: Prisma.TransactionClient, jobId: string): Promise<LockedJobRow> {
    const rows = await tx.$queryRaw<LockedJobRow[]>`
      SELECT id, mode, closure_status, is_read_only
      FROM jobs
      WHERE id = ${jobId}::uuid
      FOR UPDATE
    `;
    const job = rows[0];
    if (!job) {
      throw new NotFoundException('Job not found');
    }
    if (job.is_read_only || job.closure_status === 'CLOSED') {
      throw new ConflictException('Closed or read-only jobs cannot be modified');
    }
    return job;
  }

  private async lockJobMilestone(
    tx: Prisma.TransactionClient,
    jobId: string,
    milestoneId: string,
  ): Promise<LockedJobMilestoneRow> {
    const rows = await tx.$queryRaw<LockedJobMilestoneRow[]>`
      SELECT
        id,
        job_id,
        milestone_type_id,
        occurrence_no,
        sequence_no,
        status,
        expected_at,
        actual_at,
        location,
        remarks,
        is_mandatory,
        notify_customer
      FROM job_milestones
      WHERE id = ${milestoneId}::uuid AND job_id = ${jobId}::uuid
      FOR UPDATE
    `;
    const milestone = rows[0];
    if (!milestone) {
      throw new NotFoundException('Milestone not found for this job');
    }
    return milestone;
  }

  private isPrismaUniqueError(error: unknown): boolean {
    return (
      typeof error === 'object' &&
      error !== null &&
      'code' in error &&
      (error as { code?: string }).code === 'P2002'
    );
  }
}
