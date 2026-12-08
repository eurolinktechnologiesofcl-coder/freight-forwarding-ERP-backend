import {
  BadRequestException,
  ConflictException,
  ForbiddenException,
  Inject,
  Injectable,
  Logger,
  NotFoundException,
  Optional,
} from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import type { DocumentVersion, Prisma, ProofOfDelivery } from '@prisma/client';
import { randomUUID } from 'node:crypto';
import type { Readable } from 'node:stream';
import { PrismaService } from '../database/prisma.service.js';
import {
  resolveMaxDocumentFileSizeBytes,
  toDocumentVersionDto,
  validateAndSanitizeUploadedFile,
  type DocumentVersionResponseDto,
  type UploadedFilePayload,
} from '../documents/document-validation.js';
import { NotificationsService } from '../notifications/notifications.service.js';
import { STORAGE_SERVICE, type StorageService } from '../storage/storage.interface.js';
import type { RejectPodDto } from './dto/reject-pod.dto.js';
import type { UploadPodDto } from './dto/upload-pod.dto.js';

interface LockedJobRow {
  id: string;
  job_no: string;
  operational_status: string;
  closure_status: string;
  is_read_only: boolean;
}

interface LockedPodRow {
  id: string;
  job_id: string;
  document_id: string;
  document_version_id: string;
  status: string;
  uploaded_by_id: string;
}

interface LockedDocumentRow {
  id: string;
  job_id: string;
  is_archived: boolean;
  current_version_id: string | null;
}

export interface PodResponseDto {
  id: string;
  jobId: string;
  documentId: string;
  documentVersionId: string;
  status: string;
  uploadedById: string;
  uploadedAt: Date;
  deliveryDateTime: Date | null;
  verifiedById: string | null;
  verifiedAt: Date | null;
  rejectionReason: string | null;
  remarks: string | null;
  createdAt: Date;
  updatedAt: Date;
  documentVersion?: DocumentVersionResponseDto;
}

@Injectable()
export class PodService {
  private readonly logger = new Logger(PodService.name);
  private readonly maxFileSizeBytes: number;

  constructor(
    private readonly prisma: PrismaService,
    private readonly configService: ConfigService,
    @Inject(STORAGE_SERVICE) private readonly storageService: StorageService,
    @Optional() private readonly notificationsService?: NotificationsService,
  ) {
    this.maxFileSizeBytes = resolveMaxDocumentFileSizeBytes(this.configService);
  }

  async uploadPod(
    jobId: string,
    dto: UploadPodDto,
    file: UploadedFilePayload | undefined,
    actorId: string,
  ): Promise<PodResponseDto> {
    const validatedFile = validateAndSanitizeUploadedFile(file, this.maxFileSizeBytes);

    await this.assertJobWritableAndNoActivePodPrecheck(jobId);

    const stored = await this.storageService.putObject({
      namespace: `jobs-${jobId}-pod`,
      buffer: validatedFile.buffer,
    });

    let committed;
    try {
      committed = await this.prisma.$transaction(async (tx) => {
        const job = await this.lockWritableJob(tx, jobId);

        const activePod = await tx.proofOfDelivery.findFirst({
          where: {
            jobId,
            status: { in: ['PENDING_VERIFICATION', 'VERIFIED'] },
          },
          select: { id: true },
        });
        if (activePod) {
          throw new ConflictException('An active POD already exists for this job');
        }

        const existingPodDoc = await tx.document.findFirst({
          where: {
            jobId,
            documentType: 'PROOF_OF_DELIVERY',
            isArchived: false,
          },
          select: { id: true },
        });

        let documentId: string;
        let versionNo = 1;

        if (existingPodDoc) {
          const lockedDoc = await this.lockDocumentForJob(tx, jobId, existingPodDoc.id);
          documentId = lockedDoc.id;

          const latest = await tx.documentVersion.aggregate({
            where: { documentId },
            _max: { versionNo: true },
          });
          versionNo = (latest._max.versionNo ?? 0) + 1;

          if (lockedDoc.current_version_id) {
            await tx.documentVersion.update({
              where: { id: lockedDoc.current_version_id },
              data: {
                status: 'SUPERSEDED',
                supersededAt: new Date(),
              },
            });
          }
        } else {
          documentId = randomUUID();
          await tx.document.create({
            data: {
              id: documentId,
              jobId,
              documentType: 'PROOF_OF_DELIVERY',
              title: `Proof of Delivery (${job.job_no})`,
              currentVersionId: null,
              status: 'DRAFT',
              isArchived: false,
              createdById: actorId,
            },
          });
        }

        const versionId = randomUUID();
        await tx.documentVersion.create({
          data: {
            id: versionId,
            documentId,
            versionNo,
            originalFilename: validatedFile.originalFilename,
            storageProvider: stored.storageProvider,
            storageKey: stored.storageKey,
            mimeType: validatedFile.mimeType,
            fileSizeBytes: stored.fileSizeBytes,
            checksumSha256: stored.checksumSha256,
            status: 'PENDING_VERIFICATION',
            uploadedById: actorId,
          },
        });

        await tx.document.update({
          where: { id: documentId },
          data: {
            currentVersionId: versionId,
            status: 'PENDING_VERIFICATION',
          },
        });

        const pod = await tx.proofOfDelivery.create({
          data: {
            jobId,
            documentId,
            documentVersionId: versionId,
            status: 'PENDING_VERIFICATION',
            uploadedById: actorId,
            deliveryDateTime: dto.deliveryDateTime ? new Date(dto.deliveryDateTime) : null,
            remarks: dto.remarks ?? null,
          },
          include: { documentVersion: true },
        });

        const history = await tx.podVerificationHistory.create({
          data: {
            proofOfDeliveryId: pod.id,
            documentVersionId: versionId,
            action: 'SUBMITTED',
            fromStatus: null,
            toStatus: 'PENDING_VERIFICATION',
            reason: dto.remarks ?? null,
            actedById: actorId,
          },
        });

        await tx.auditLog.create({
          data: {
            userId: actorId,
            module: 'POD',
            action: 'POD_UPLOADED',
            description: `Uploaded POD ${pod.id} (v${versionNo}) for job ${job.job_no}`,
          },
        });

        return { pod, history, jobNo: job.job_no };
      });
    } catch (error) {
      await this.safeDeleteStoredObject(stored.storageKey, jobId);
      if (this.isPrismaUniqueError(error)) {
        throw new ConflictException('An active POD already exists for this job');
      }
      throw error;
    }

    await this.notificationsService?.tryEnqueueForJobEvent({
      jobId,
      eventType: 'POD_UPLOADED',
      idempotencyKey: `job:${jobId}:pod:${committed.pod.id}:history:${committed.history.id}`,
      proofOfDeliveryId: committed.pod.id,
      variables: {
        podId: committed.pod.id,
        jobNo: committed.jobNo,
      },
      actorId,
    });

    return this.toPodDto(committed.pod);
  }

  async verifyPod(jobId: string, podId: string, actorId: string): Promise<PodResponseDto> {
    const committed = await this.prisma.$transaction(async (tx) => {
      const job = await this.lockWritableJob(tx, jobId);
      const pod = await this.lockPodForJob(tx, jobId, podId);

      if (pod.status !== 'PENDING_VERIFICATION') {
        throw new ConflictException(
          `Only PENDING_VERIFICATION PODs can be verified (current: ${pod.status})`,
        );
      }
      if (pod.uploaded_by_id === actorId) {
        throw new ForbiddenException('POD uploader cannot verify their own POD');
      }

      const lockedDoc = await this.lockDocumentForJob(tx, jobId, pod.document_id);
      if (lockedDoc.is_archived) {
        throw new ConflictException('Cannot reject POD for an archived document');
      }
      if (lockedDoc.is_archived) {
        throw new ConflictException('Cannot verify POD for an archived document');
      }

      const now = new Date();
      await tx.documentVersion.update({
        where: { id: pod.document_version_id },
        data: {
          status: 'VERIFIED',
          verifiedById: actorId,
          verifiedAt: now,
          rejectionReason: null,
        },
      });

      if (lockedDoc.current_version_id === pod.document_version_id) {
        await tx.document.update({
          where: { id: pod.document_id },
          data: { status: 'VERIFIED' },
        });
      }

      const verifiedPod = await tx.proofOfDelivery.update({
        where: { id: podId },
        data: {
          status: 'VERIFIED',
          verifiedById: actorId,
          verifiedAt: now,
          rejectionReason: null,
        },
        include: { documentVersion: true },
      });

      if (job.operational_status !== 'CANCELLED' && job.operational_status !== 'DELIVERED') {
        await tx.job.update({
          where: { id: jobId },
          data: { operationalStatus: 'DELIVERED' },
        });
      }

      const history = await tx.podVerificationHistory.create({
        data: {
          proofOfDeliveryId: podId,
          documentVersionId: pod.document_version_id,
          action: 'VERIFIED',
          fromStatus: 'PENDING_VERIFICATION',
          toStatus: 'VERIFIED',
          actedById: actorId,
        },
      });

      await tx.auditLog.create({
        data: {
          userId: actorId,
          module: 'POD',
          action: 'POD_VERIFIED',
          description: `Verified POD ${podId} on job ${job.job_no}`,
        },
      });

      return { verifiedPod, history, jobNo: job.job_no };
    });

    await this.notificationsService?.tryEnqueueForJobEvent({
      jobId,
      eventType: 'POD_VERIFIED',
      idempotencyKey: `job:${jobId}:pod:${committed.verifiedPod.id}:history:${committed.history.id}`,
      proofOfDeliveryId: committed.verifiedPod.id,
      variables: {
        podId: committed.verifiedPod.id,
        jobNo: committed.jobNo,
      },
      actorId,
    });

    return this.toPodDto(committed.verifiedPod);
  }

  async rejectPod(
    jobId: string,
    podId: string,
    dto: RejectPodDto,
    actorId: string,
  ): Promise<PodResponseDto> {
    const trimmedReason = dto.rejectionReason?.trim();
    if (!trimmedReason) {
      throw new BadRequestException('A non-empty rejection reason is required');
    }

    const rejected = await this.prisma.$transaction(async (tx) => {
      const job = await this.lockWritableJob(tx, jobId);
      const pod = await this.lockPodForJob(tx, jobId, podId);

      if (pod.status !== 'PENDING_VERIFICATION') {
        throw new ConflictException(
          `Only PENDING_VERIFICATION PODs can be rejected (current: ${pod.status})`,
        );
      }
      if (pod.uploaded_by_id === actorId) {
        throw new ForbiddenException('POD uploader cannot reject their own POD');
      }

      const lockedDoc = await this.lockDocumentForJob(tx, jobId, pod.document_id);
      if (lockedDoc.is_archived) {
        throw new ConflictException('Cannot reject POD for an archived document');
      }

      const now = new Date();
      await tx.documentVersion.update({
        where: { id: pod.document_version_id },
        data: {
          status: 'REJECTED',
          rejectionReason: trimmedReason,
          verifiedById: actorId,
          verifiedAt: now,
        },
      });

      if (lockedDoc.current_version_id === pod.document_version_id) {
        await tx.document.update({
          where: { id: pod.document_id },
          data: { status: 'REJECTED' },
        });
      }

      const rejectedPod = await tx.proofOfDelivery.update({
        where: { id: podId },
        data: {
          status: 'REJECTED',
          verifiedById: actorId,
          verifiedAt: now,
          rejectionReason: trimmedReason,
        },
        include: { documentVersion: true },
      });

      await tx.podVerificationHistory.create({
        data: {
          proofOfDeliveryId: podId,
          documentVersionId: pod.document_version_id,
          action: 'REJECTED',
          fromStatus: 'PENDING_VERIFICATION',
          toStatus: 'REJECTED',
          reason: trimmedReason,
          actedById: actorId,
        },
      });

      await tx.auditLog.create({
        data: {
          userId: actorId,
          module: 'POD',
          action: 'POD_REJECTED',
          description: `Rejected POD ${podId} on job ${job.job_no}: ${trimmedReason}`,
        },
      });

      return rejectedPod;
    });

    return this.toPodDto(rejected);
  }

  async listJobPods(jobId: string, includeRejected = false): Promise<PodResponseDto[]> {
    const job = await this.prisma.job.findUnique({
      where: { id: jobId },
      select: { id: true },
    });
    if (!job) {
      throw new NotFoundException('Job not found');
    }

    const pods = await this.prisma.proofOfDelivery.findMany({
      where: {
        jobId,
        ...(includeRejected ? {} : { status: { in: ['PENDING_VERIFICATION', 'VERIFIED'] } }),
      },
      include: { documentVersion: true },
      orderBy: { createdAt: 'desc' },
    });

    return pods.map((p) => this.toPodDto(p));
  }

  async getPodHistory(jobId: string, podId: string) {
    const pod = await this.prisma.proofOfDelivery.findFirst({
      where: { id: podId, jobId },
      select: { id: true },
    });
    if (!pod) {
      throw new NotFoundException('POD not found for this job');
    }

    return this.prisma.podVerificationHistory.findMany({
      where: { proofOfDeliveryId: podId },
      orderBy: { actedAt: 'asc' },
    });
  }

  async getPodDownloadStream(
    jobId: string,
    podId: string,
  ): Promise<{
    stream: Readable;
    originalFilename: string;
    mimeType: string;
    fileSizeBytes: number;
  }> {
    const pod = await this.prisma.proofOfDelivery.findFirst({
      where: { id: podId, jobId },
      include: { documentVersion: true },
    });
    if (!pod) {
      throw new NotFoundException('POD not found for this job');
    }

    const stream = await this.storageService.getObjectStream(pod.documentVersion.storageKey);
    return {
      stream,
      originalFilename: pod.documentVersion.originalFilename,
      mimeType: pod.documentVersion.mimeType,
      fileSizeBytes: Number(pod.documentVersion.fileSizeBytes),
    };
  }

  private toPodDto(
    pod: ProofOfDelivery & { documentVersion?: DocumentVersion | null },
  ): PodResponseDto {
    return {
      id: pod.id,
      jobId: pod.jobId,
      documentId: pod.documentId,
      documentVersionId: pod.documentVersionId,
      status: pod.status,
      uploadedById: pod.uploadedById,
      uploadedAt: pod.uploadedAt,
      deliveryDateTime: pod.deliveryDateTime,
      verifiedById: pod.verifiedById,
      verifiedAt: pod.verifiedAt,
      rejectionReason: pod.rejectionReason,
      remarks: pod.remarks,
      createdAt: pod.createdAt,
      updatedAt: pod.updatedAt,
      ...(pod.documentVersion
        ? { documentVersion: toDocumentVersionDto(pod.documentVersion) }
        : {}),
    };
  }

  private async assertJobWritableAndNoActivePodPrecheck(jobId: string): Promise<void> {
    const job = await this.prisma.job.findUnique({
      where: { id: jobId },
      select: { id: true, closureStatus: true, isReadOnly: true },
    });
    if (!job) {
      throw new NotFoundException('Job not found');
    }
    if (job.isReadOnly || job.closureStatus === 'CLOSED') {
      throw new ConflictException('Closed or read-only jobs cannot be modified');
    }

    const active = await this.prisma.proofOfDelivery.findFirst({
      where: { jobId, status: { in: ['PENDING_VERIFICATION', 'VERIFIED'] } },
      select: { id: true },
    });
    if (active) {
      throw new ConflictException('An active POD already exists for this job');
    }
  }

  private async lockWritableJob(tx: Prisma.TransactionClient, jobId: string): Promise<LockedJobRow> {
    const rows = await tx.$queryRaw<LockedJobRow[]>`
      SELECT id, job_no, operational_status, closure_status, is_read_only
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

  private async lockDocumentForJob(
    tx: Prisma.TransactionClient,
    jobId: string,
    documentId: string,
  ): Promise<LockedDocumentRow> {
    const rows = await tx.$queryRaw<LockedDocumentRow[]>`
      SELECT id, job_id, is_archived, current_version_id
      FROM documents
      WHERE id = ${documentId}::uuid AND job_id = ${jobId}::uuid
      FOR UPDATE
    `;
    const doc = rows[0];
    if (!doc) {
      throw new NotFoundException('Document not found for this job');
    }
    return doc;
  }

  private async lockPodForJob(
    tx: Prisma.TransactionClient,
    jobId: string,
    podId: string,
  ): Promise<LockedPodRow> {
    const rows = await tx.$queryRaw<LockedPodRow[]>`
      SELECT id, job_id, document_id, document_version_id, status, uploaded_by_id
      FROM proof_of_deliveries
      WHERE id = ${podId}::uuid AND job_id = ${jobId}::uuid
      FOR UPDATE
    `;
    const pod = rows[0];
    if (!pod) {
      throw new NotFoundException('POD not found for this job');
    }
    return pod;
  }

  private async safeDeleteStoredObject(storageKey: string, jobId: string): Promise<void> {
    try {
      await this.storageService.deleteObject(storageKey);
    } catch (cleanupError) {
      const msg = cleanupError instanceof Error ? cleanupError.message : String(cleanupError);
      this.logger.error(
        JSON.stringify({
          event: 'POD_STORAGE_COMPENSATION_FAILED',
          jobId,
          storageKey,
          error: msg,
        }),
      );
    }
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
