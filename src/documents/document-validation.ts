import { BadRequestException, PayloadTooLargeException } from '@nestjs/common';
import type { ConfigService } from '@nestjs/config';
import type { Document, DocumentVersion } from '@prisma/client';
import * as path from 'node:path';

export interface UploadedFilePayload {
  originalname: string;
  mimetype: string;
  size: number;
  buffer: Buffer;
}

export const DEFAULT_MAX_FILE_SIZE_BYTES = 10 * 1024 * 1024; // 10 MiB

export function resolveMaxDocumentFileSizeBytes(configService: ConfigService): number {
  const raw = configService.get<string>('DOCUMENT_MAX_FILE_SIZE_BYTES');
  const parsed = Number(raw);
  return Number.isFinite(parsed) && parsed > 0 ? parsed : DEFAULT_MAX_FILE_SIZE_BYTES;
}

export const ALLOWED_DOCUMENT_MIME_TYPES = new Set<string>([
  'application/pdf',
  'image/png',
  'image/jpeg',
  'image/webp',
  'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
  'application/vnd.openxmlformats-officedocument.wordprocessingml.document',
  'text/csv',
  'text/plain',
]);

const UTF8_FATAL_DECODER = new TextDecoder('utf-8', { fatal: true });

function matchesFileSignature(mimeType: string, buffer: Buffer): boolean {
  switch (mimeType) {
    case 'application/pdf':
      return buffer.length >= 5 && buffer.subarray(0, 5).toString('ascii') === '%PDF-';

    case 'image/png':
      return (
        buffer.length >= 8 &&
        buffer[0] === 0x89 &&
        buffer[1] === 0x50 &&
        buffer[2] === 0x4e &&
        buffer[3] === 0x47 &&
        buffer[4] === 0x0d &&
        buffer[5] === 0x0a &&
        buffer[6] === 0x1a &&
        buffer[7] === 0x0a
      );

    case 'image/jpeg':
      return (
        buffer.length >= 3 &&
        buffer[0] === 0xff &&
        buffer[1] === 0xd8 &&
        buffer[2] === 0xff
      );

    case 'image/webp':
      return (
        buffer.length >= 12 &&
        buffer.subarray(0, 4).toString('ascii') === 'RIFF' &&
        buffer.subarray(8, 12).toString('ascii') === 'WEBP'
      );

    case 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet':
      return isZipOoxmlContainer(buffer, 'xl/');

    case 'application/vnd.openxmlformats-officedocument.wordprocessingml.document':
      return isZipOoxmlContainer(buffer, 'word/');

    case 'text/csv':
    case 'text/plain':
      return isSafeUtf8Text(buffer);

    default:
      return false;
  }
}

function isZipOoxmlContainer(buffer: Buffer, expectedEntryPrefix: string): boolean {
  if (
    buffer.length < 4 ||
    buffer[0] !== 0x50 ||
    buffer[1] !== 0x4b ||
    buffer[2] !== 0x03 ||
    buffer[3] !== 0x04
  ) {
    return false;
  }
  return (
    buffer.includes(Buffer.from('[Content_Types].xml', 'ascii')) &&
    buffer.includes(Buffer.from(expectedEntryPrefix, 'ascii'))
  );
}

function isSafeUtf8Text(buffer: Buffer): boolean {
  for (let i = 0; i < buffer.length; i += 1) {
    const byte = buffer[i];
    if (byte === 0x00) {
      return false;
    }
    if (byte < 0x20 && byte !== 0x09 && byte !== 0x0a && byte !== 0x0d) {
      return false;
    }
  }
  try {
    UTF8_FATAL_DECODER.decode(buffer);
    return true;
  } catch {
    return false;
  }
}

export function validateAndSanitizeUploadedFile(
  file: UploadedFilePayload | undefined,
  maxSizeBytes = DEFAULT_MAX_FILE_SIZE_BYTES,
): { originalFilename: string; mimeType: string; buffer: Buffer } {
  if (!file || !Buffer.isBuffer(file.buffer) || file.buffer.length === 0) {
    throw new BadRequestException('A non-empty file is required');
  }

  if (file.buffer.length > maxSizeBytes || file.size > maxSizeBytes) {
    throw new PayloadTooLargeException(
      `File exceeds maximum allowed size of ${maxSizeBytes} bytes`,
    );
  }

  const normalizedMime = file.mimetype?.split(';')[0]?.trim().toLowerCase() ?? '';
  if (!ALLOWED_DOCUMENT_MIME_TYPES.has(normalizedMime)) {
    throw new BadRequestException(`Unsupported file MIME type: ${normalizedMime || 'unknown'}`);
  }

  if (!matchesFileSignature(normalizedMime, file.buffer)) {
    throw new BadRequestException(
      `File content signature does not match declared MIME type: ${normalizedMime}`,
    );
  }

  const baseName = path.basename(file.originalname ?? '').replace(/[\u0000-\u001f\u007f]/g, '').trim();
  if (!baseName || baseName === '.' || baseName === '..') {
    throw new BadRequestException('Invalid original filename');
  }

  const truncatedName = baseName.slice(0, 255);

  return {
    originalFilename: truncatedName,
    mimeType: normalizedMime,
    buffer: file.buffer,
  };
}

export interface DocumentVersionResponseDto {
  id: string;
  documentId: string;
  versionNo: number;
  originalFilename: string;
  mimeType: string;
  fileSizeBytes: number;
  checksumSha256: string;
  status: string;
  rejectionReason: string | null;
  verifiedById: string | null;
  verifiedAt: Date | null;
  uploadedById: string;
  uploadedAt: Date;
  supersededAt: Date | null;
}

export interface DocumentResponseDto {
  id: string;
  jobId: string;
  documentType: string;
  documentTemplateId: string | null;
  title: string;
  currentVersionId: string | null;
  status: string;
  isArchived: boolean;
  createdById: string | null;
  createdAt: Date;
  updatedAt: Date;
  currentVersion?: DocumentVersionResponseDto | null;
}

export function toDocumentVersionDto(version: DocumentVersion): DocumentVersionResponseDto {
  return {
    id: version.id,
    documentId: version.documentId,
    versionNo: version.versionNo,
    originalFilename: version.originalFilename,
    mimeType: version.mimeType,
    fileSizeBytes: Number(version.fileSizeBytes),
    checksumSha256: version.checksumSha256,
    status: version.status,
    rejectionReason: version.rejectionReason,
    verifiedById: version.verifiedById,
    verifiedAt: version.verifiedAt,
    uploadedById: version.uploadedById,
    uploadedAt: version.uploadedAt,
    supersededAt: version.supersededAt,
  };
}

export function toDocumentDto(
  doc: Document & { currentVersion?: DocumentVersion | null },
): DocumentResponseDto {
  return {
    id: doc.id,
    jobId: doc.jobId,
    documentType: doc.documentType,
    documentTemplateId: doc.documentTemplateId,
    title: doc.title,
    currentVersionId: doc.currentVersionId,
    status: doc.status,
    isArchived: doc.isArchived,
    createdById: doc.createdById,
    createdAt: doc.createdAt,
    updatedAt: doc.updatedAt,
    ...(doc.currentVersion !== undefined
      ? { currentVersion: doc.currentVersion ? toDocumentVersionDto(doc.currentVersion) : null }
      : {}),
  };
}
