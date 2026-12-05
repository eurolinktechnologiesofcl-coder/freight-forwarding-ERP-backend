import {
  BadRequestException,
  ConflictException,
  ForbiddenException,
  Inject,
  Injectable,
  Logger,
  NotFoundException,
} from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import type { Prisma } from '@prisma/client';
import { randomUUID } from 'node:crypto';
import type { Readable } from 'node:stream';
import { PrismaService } from '../database/prisma.service.js';
import { STORAGE_SERVICE, type StorageService } from '../storage/storage.interface.js';
import {
  resolveMaxDocumentFileSizeBytes,
  toDocumentDto,
  toDocumentVersionDto,
  validateAndSanitizeUploadedFile,
  type DocumentResponseDto,
  type DocumentVersionResponseDto,
  type UploadedFilePayload,
} from './document-validation.js';
import type { RejectDocumentVersionDto } from './dto/reject-document-version.dto.js';
import type { UploadDocumentDto } from './dto/upload-document.dto.js';

interface LockedJobRow {
  id: string;
  closure_status: string;
  is_read_only: boolean;
}

interface LockedDocumentRow {
  id: string;
  job_id: string;
  is_archived: boolean;
  current_version_id: string | null;
}

@Injectable()
export class DocumentsService {
  private readonly logger = new Logger(DocumentsService.name);
  private readonly maxFileSizeBytes: number;

  constructor(
    private readonly prisma: PrismaService,
    private readonly configService: ConfigService,
    @Inject(STORAGE_SERVICE) private readonly storageService: StorageService,
  ) {
    this.maxFileSizeBytes = resolveMaxDocumentFileSizeBytes(this.configService);
  }

  async uploadDocument(
    jobId: string,
    dto: UploadDocumentDto,
    file: UploadedFilePayload | undefined,
    actorId: string,
  ): Promise<DocumentResponseDto> {
    const validatedFile = validateAndSanitizeUploadedFile(file, this.maxFileSizeBytes);

    await this.assertJobExistsAndWritablePrecheck(jobId);

    const stored = await this.storageService.putObject({
      namespace: `jobs-${jobId}`,
      buffer: validatedFile.buffer,
    });

    try {
      const created = await this.prisma.$transaction(async (tx) => {
        await this.lockWritableJob(tx, jobId);

        if (dto.documentTemplateId) {
          const template = await tx.documentTemplate.findUnique({
            where: { id: dto.documentTemplateId },
            select: { id: true, isActive: true },
          });
          if (!template || !template.isActive) {
            throw new BadRequestException('Referenced document template is invalid or inactive');
          }
        }

        const documentId = randomUUID();
        const versionId = randomUUID();

        await tx.document.create({
          data: {
            id: documentId,
            jobId,
            documentType: dto.documentType,
            documentTemplateId: dto.documentTemplateId ?? null,
            title: dto.title,
            currentVersionId: null,
            status: 'DRAFT',
            isArchived: false,
            createdById: actorId,
          },
        });

        await tx.documentVersion.create({
          data: {
            id: versionId,
            documentId,
            versionNo: 1,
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

        const updatedDoc = await tx.document.update({
          where: { id: documentId },
          data: {
            currentVersionId: versionId,
            status: 'PENDING_VERIFICATION',
          },
          include: { currentVersion: true },
        });

        await tx.auditLog.create({
          data: {
            userId: actorId,
            module: 'DOCUMENTS',
            action: 'DOCUMENT_UPLOADED',
            description: `Uploaded document ${documentId} (${dto.documentType}) v1 for job ${jobId}`,
          },
        });

        return updatedDoc;
      });

      return toDocumentDto(created);
    } catch (error) {
      await this.safeDeleteStoredObject(stored.storageKey, {
        jobId,
        operation: 'uploadDocument',
      });
      throw error;
    }
  }

  async createDocumentVersion(
    jobId: string,
    documentId: string,
    file: UploadedFilePayload | undefined,
    actorId: string,
  ): Promise<DocumentVersionResponseDto> {
    const validatedFile = validateAndSanitizeUploadedFile(file, this.maxFileSizeBytes);

    await this.assertJobExistsAndWritablePrecheck(jobId);
    const existingDoc = await this.prisma.document.findFirst({
      where: { id: documentId, jobId },
      select: { id: true, isArchived: true },
    });
    if (!existingDoc) {
      throw new NotFoundException('Document not found for this job');
    }
    if (existingDoc.isArchived) {
      throw new ConflictException('Cannot add versions to an archived document');
    }

    const stored = await this.storageService.putObject({
      namespace: `jobs-${jobId}`,
      buffer: validatedFile.buffer,
    });

    try {
      const createdVersion = await this.prisma.$transaction(async (tx) => {
        await this.lockWritableJob(tx, jobId);
        const lockedDoc = await this.lockDocumentForJob(tx, jobId, documentId);

        if (lockedDoc.is_archived) {
          throw new ConflictException('Cannot add versions to an archived document');
        }

        const latest = await tx.documentVersion.aggregate({
          where: { documentId },
          _max: { versionNo: true },
        });
        const nextVersionNo = (latest._max.versionNo ?? 0) + 1;

        if (lockedDoc.current_version_id) {
          await tx.documentVersion.update({
            where: { id: lockedDoc.current_version_id },
            data: {
              status: 'SUPERSEDED',
              supersededAt: new Date(),
            },
          });
        }

        const newVersion = await tx.documentVersion.create({
          data: {
            documentId,
            versionNo: nextVersionNo,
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
            currentVersionId: newVersion.id,
            status: 'PENDING_VERIFICATION',
          },
        });

        await tx.auditLog.create({
          data: {
            userId: actorId,
            module: 'DOCUMENTS',
            action: 'DOCUMENT_VERSION_CREATED',
            description: `Uploaded version v${nextVersionNo} (${newVersion.id}) for document ${documentId} on job ${jobId}`,
          },
        });

        return newVersion;
      });

      return toDocumentVersionDto(createdVersion);
    } catch (error) {
      await this.safeDeleteStoredObject(stored.storageKey, {
        jobId,
        documentId,
        operation: 'createDocumentVersion',
      });
      throw error;
    }
  }

  async listJobDocuments(jobId: string, includeArchived = false): Promise<DocumentResponseDto[]> {
    const job = await this.prisma.job.findUnique({
      where: { id: jobId },
      select: { id: true },
    });
    if (!job) {
      throw new NotFoundException('Job not found');
    }

    const docs = await this.prisma.document.findMany({
      where: {
        jobId,
        ...(includeArchived ? {} : { isArchived: false }),
      },
      include: { currentVersion: true },
      orderBy: { createdAt: 'asc' },
    });

    return docs.map(toDocumentDto);
  }

  async getJobDocument(jobId: string, documentId: string): Promise<DocumentResponseDto> {
    const doc = await this.prisma.document.findFirst({
      where: { id: documentId, jobId },
      include: { currentVersion: true },
    });
    if (!doc) {
      throw new NotFoundException('Document not found for this job');
    }
    return toDocumentDto(doc);
  }

  async listDocumentVersions(
    jobId: string,
    documentId: string,
  ): Promise<DocumentVersionResponseDto[]> {
    const doc = await this.prisma.document.findFirst({
      where: { id: documentId, jobId },
      select: { id: true },
    });
    if (!doc) {
      throw new NotFoundException('Document not found for this job');
    }

    const versions = await this.prisma.documentVersion.findMany({
      where: { documentId },
      orderBy: { versionNo: 'desc' },
    });

    return versions.map(toDocumentVersionDto);
  }

  async getVersionDownloadStream(
    jobId: string,
    documentId: string,
    versionId: string,
  ): Promise<{
    stream: Readable;
    originalFilename: string;
    mimeType: string;
    fileSizeBytes: number;
  }> {
    const version = await this.prisma.documentVersion.findFirst({
      where: {
        id: versionId,
        documentId,
        document: { jobId },
      },
    });
    if (!version) {
      throw new NotFoundException('Document version not found for this job');
    }

    const stream = await this.storageService.getObjectStream(version.storageKey);
    return {
      stream,
      originalFilename: version.originalFilename,
      mimeType: version.mimeType,
      fileSizeBytes: Number(version.fileSizeBytes),
    };
  }

  async verifyVersion(
    jobId: string,
    documentId: string,
    versionId: string,
    actorId: string,
  ): Promise<DocumentVersionResponseDto> {
    const updated = await this.prisma.$transaction(async (tx) => {
      await this.lockWritableJob(tx, jobId);
      const lockedDoc = await this.lockDocumentForJob(tx, jobId, documentId);

      if (lockedDoc.is_archived) {
        throw new ConflictException('Cannot verify a version of an archived document');
      }

      const version = await tx.documentVersion.findFirst({
        where: { id: versionId, documentId },
      });
      if (!version) {
        throw new NotFoundException('Document version not found');
      }
      if (version.status !== 'PENDING_VERIFICATION') {
        throw new ConflictException(
          `Only PENDING_VERIFICATION versions can be verified (current: ${version.status})`,
        );
      }
      if (version.uploadedById === actorId) {
        throw new ForbiddenException('Uploader cannot verify their own document version');
      }

      const verifiedVersion = await tx.documentVersion.update({
        where: { id: versionId },
        data: {
          status: 'VERIFIED',
          verifiedById: actorId,
          verifiedAt: new Date(),
          rejectionReason: null,
        },
      });

      if (lockedDoc.current_version_id === versionId) {
        await tx.document.update({
          where: { id: documentId },
          data: { status: 'VERIFIED' },
        });
      }

      await tx.auditLog.create({
        data: {
          userId: actorId,
          module: 'DOCUMENTS',
          action: 'DOCUMENT_VERSION_VERIFIED',
          description: `Verified version v${version.versionNo} (${versionId}) of document ${documentId} on job ${jobId}`,
        },
      });

      return verifiedVersion;
    });

    return toDocumentVersionDto(updated);
  }

  async rejectVersion(
    jobId: string,
    documentId: string,
    versionId: string,
    dto: RejectDocumentVersionDto,
    actorId: string,
  ): Promise<DocumentVersionResponseDto> {
    const trimmedReason = dto.rejectionReason?.trim();
    if (!trimmedReason) {
      throw new BadRequestException('A non-empty rejection reason is required');
    }

    const updated = await this.prisma.$transaction(async (tx) => {
      await this.lockWritableJob(tx, jobId);
      const lockedDoc = await this.lockDocumentForJob(tx, jobId, documentId);

      if (lockedDoc.is_archived) {
        throw new ConflictException('Cannot reject a version of an archived document');
      }

      const version = await tx.documentVersion.findFirst({
        where: { id: versionId, documentId },
      });
      if (!version) {
        throw new NotFoundException('Document version not found');
      }
      if (version.status !== 'PENDING_VERIFICATION') {
        throw new ConflictException(
          `Only PENDING_VERIFICATION versions can be rejected (current: ${version.status})`,
        );
      }
      if (version.uploadedById === actorId) {
        throw new ForbiddenException('Uploader cannot reject their own document version');
      }

      const rejectedVersion = await tx.documentVersion.update({
        where: { id: versionId },
        data: {
          status: 'REJECTED',
          rejectionReason: trimmedReason,
          verifiedById: actorId,
          verifiedAt: new Date(),
        },
      });

      if (lockedDoc.current_version_id === versionId) {
        await tx.document.update({
          where: { id: documentId },
          data: { status: 'REJECTED' },
        });
      }

      await tx.auditLog.create({
        data: {
          userId: actorId,
          module: 'DOCUMENTS',
          action: 'DOCUMENT_VERSION_REJECTED',
          description: `Rejected version v${version.versionNo} (${versionId}) of document ${documentId} on job ${jobId}: ${trimmedReason}`,
        },
      });

      return rejectedVersion;
    });

    return toDocumentVersionDto(updated);
  }

  async archiveDocument(
    jobId: string,
    documentId: string,
    actorId: string,
  ): Promise<DocumentResponseDto> {
    const archived = await this.prisma.$transaction(async (tx) => {
      await this.lockWritableJob(tx, jobId);
      const lockedDoc = await this.lockDocumentForJob(tx, jobId, documentId);

      if (lockedDoc.is_archived) {
        throw new ConflictException('Document is already archived');
      }

      const doc = await tx.document.update({
        where: { id: documentId },
        data: {
          isArchived: true,
          status: 'ARCHIVED',
        },
        include: { currentVersion: true },
      });

      await tx.auditLog.create({
        data: {
          userId: actorId,
          module: 'DOCUMENTS',
          action: 'DOCUMENT_ARCHIVED',
          description: `Archived document ${documentId} on job ${jobId}`,
        },
      });

      return doc;
    });

    return toDocumentDto(archived);
  }

  private async assertJobExistsAndWritablePrecheck(jobId: string): Promise<void> {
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
  }

  private async lockWritableJob(tx: Prisma.TransactionClient, jobId: string): Promise<void> {
    const rows = await tx.$queryRaw<LockedJobRow[]>`
      SELECT id, closure_status, is_read_only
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

  private async safeDeleteStoredObject(
    storageKey: string,
    context: { jobId: string; documentId?: string; operation: string },
  ): Promise<void> {
    try {
      await this.storageService.deleteObject(storageKey);
    } catch (cleanupError) {
      const message =
        cleanupError instanceof Error ? cleanupError.message : String(cleanupError);
      this.logger.error(
        JSON.stringify({
          event: 'DOCUMENT_STORAGE_COMPENSATION_FAILED',
          operation: context.operation,
          jobId: context.jobId,
          documentId: context.documentId ?? null,
          storageKey,
          error: message,
        }),
      );
    }
  }
}
