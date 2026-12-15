import {
  BadRequestException,
  ConflictException,
  ForbiddenException,
  Logger,
  NotFoundException,
  PayloadTooLargeException,
} from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { Readable } from 'node:stream';
import { vi } from 'vitest';
import type { PrismaService } from '../database/prisma.service.js';
import type { StorageService } from '../storage/storage.interface.js';
import { validateAndSanitizeUploadedFile } from './document-validation.js';
import { DocumentsService } from './documents.service.js';

describe('DocumentsService', () => {
  const jobId = '11111111-1111-4111-8111-111111111111';
  const docId = '22222222-2222-4222-8222-222222222222';
  const ver1Id = '33333333-3333-4333-8333-333333333333';
  const ver2Id = '44444444-4444-4444-8444-444444444444';
  const uploaderId = '55555555-5555-4555-8555-555555555555';
  const verifierId = '66666666-6666-4666-8666-666666666666';

  let service: DocumentsService;
  let storageService: {
    putObject: ReturnType<typeof vi.fn>;
    getObjectStream: ReturnType<typeof vi.fn>;
    deleteObject: ReturnType<typeof vi.fn>;
  };
  let txMock: {
    $queryRaw: ReturnType<typeof vi.fn>;
    documentTemplate: { findUnique: ReturnType<typeof vi.fn> };
    document: {
      create: ReturnType<typeof vi.fn>;
      update: ReturnType<typeof vi.fn>;
    };
    documentVersion: {
      aggregate: ReturnType<typeof vi.fn>;
      create: ReturnType<typeof vi.fn>;
      update: ReturnType<typeof vi.fn>;
      findFirst: ReturnType<typeof vi.fn>;
    };
    auditLog: { create: ReturnType<typeof vi.fn> };
  };
  let prismaMock: {
    job: { findUnique: ReturnType<typeof vi.fn> };
    document: {
      findFirst: ReturnType<typeof vi.fn>;
      findMany: ReturnType<typeof vi.fn>;
    };
    documentVersion: {
      findMany: ReturnType<typeof vi.fn>;
      findFirst: ReturnType<typeof vi.fn>;
    };
    $transaction: ReturnType<typeof vi.fn>;
  };

  const validFile = {
    originalname: '../../invoice.pdf',
    mimetype: 'application/pdf',
    size: 16,
    buffer: Buffer.from('%PDF-1.4 sample!'),
  };

  beforeEach(() => {
    storageService = {
      putObject: vi.fn().mockResolvedValue({
        storageProvider: 'LOCAL',
        storageKey: 'jobs-1111/2026/12/generated.bin',
        checksumSha256: 'a'.repeat(64),
        fileSizeBytes: BigInt(16),
      }),
      getObjectStream: vi.fn(),
      deleteObject: vi.fn().mockResolvedValue(undefined),
    };

    txMock = {
      $queryRaw: vi.fn(),
      documentTemplate: { findUnique: vi.fn() },
      document: {
        create: vi.fn().mockResolvedValue({}),
        update: vi.fn(),
      },
      documentVersion: {
        aggregate: vi.fn(),
        create: vi.fn(),
        update: vi.fn(),
        findFirst: vi.fn(),
      },
      auditLog: { create: vi.fn().mockResolvedValue({}) },
    };

    prismaMock = {
      job: {
        findUnique: vi.fn().mockResolvedValue({
          id: jobId,
          closureStatus: 'OPEN',
          isReadOnly: false,
        }),
      },
      document: {
        findFirst: vi.fn(),
        findMany: vi.fn(),
      },
      documentVersion: {
        findMany: vi.fn(),
        findFirst: vi.fn(),
      },
      $transaction: vi.fn(async (cb: (tx: typeof txMock) => Promise<unknown>) => cb(txMock)),
    };

    const configService = {
      get: (key: string) => (key === 'DOCUMENT_MAX_FILE_SIZE_BYTES' ? '1024' : undefined),
    } as unknown as ConfigService;

    service = new DocumentsService(
      prismaMock as unknown as PrismaService,
      configService,
      storageService as unknown as StorageService,
    );
  });

  it('uploads a document, stores checksum, creates v1 + AuditLog, and omits storageKey from response', async () => {
    txMock.$queryRaw.mockResolvedValueOnce([{ id: jobId, closure_status: 'OPEN', is_read_only: false }]);
    const now = new Date();
    txMock.document.update.mockResolvedValueOnce({
      id: docId,
      jobId,
      documentType: 'BILL_OF_LADING',
      documentTemplateId: null,
      title: 'Master B/L',
      currentVersionId: ver1Id,
      status: 'PENDING_VERIFICATION',
      isArchived: false,
      createdById: uploaderId,
      createdAt: now,
      updatedAt: now,
      currentVersion: {
        id: ver1Id,
        documentId: docId,
        versionNo: 1,
        originalFilename: 'invoice.pdf',
        storageProvider: 'LOCAL',
        storageKey: 'jobs-1111/2026/12/generated.bin',
        mimeType: 'application/pdf',
        fileSizeBytes: BigInt(16),
        checksumSha256: 'a'.repeat(64),
        status: 'PENDING_VERIFICATION',
        rejectionReason: null,
        verifiedById: null,
        verifiedAt: null,
        uploadedById: uploaderId,
        uploadedAt: now,
        supersededAt: null,
      },
    });

    const result = await service.uploadDocument(
      jobId,
      { documentType: 'BILL_OF_LADING', title: 'Master B/L' },
      validFile,
      uploaderId,
    );

    expect(storageService.putObject).toHaveBeenCalledTimes(1);
    expect(txMock.documentVersion.create).toHaveBeenCalledWith(
      expect.objectContaining({
        data: expect.objectContaining({
          versionNo: 1,
          originalFilename: 'invoice.pdf',
          checksumSha256: 'a'.repeat(64),
        }),
      }),
    );
    expect(txMock.auditLog.create).toHaveBeenCalledWith(
      expect.objectContaining({
        data: expect.objectContaining({ module: 'DOCUMENTS', action: 'DOCUMENT_UPLOADED' }),
      }),
    );
    expect(result.currentVersion).toBeDefined();
    expect('storageKey' in (result.currentVersion as object)).toBe(false);
    expect('storageProvider' in (result.currentVersion as object)).toBe(false);
  });

  it('rejects unsupported MIME types and oversized files before touching storage', async () => {
    await expect(
      service.uploadDocument(
        jobId,
        { documentType: 'BOL', title: 'Bad' },
        { originalname: 'malware.exe', mimetype: 'application/x-msdownload', size: 10, buffer: Buffer.from('MZ') },
        uploaderId,
      ),
    ).rejects.toThrow(BadRequestException);

    await expect(
      service.uploadDocument(
        jobId,
        { documentType: 'BOL', title: 'Big' },
        { originalname: 'big.pdf', mimetype: 'application/pdf', size: 2048, buffer: Buffer.alloc(2048, 1) },
        uploaderId,
      ),
    ).rejects.toThrow(PayloadTooLargeException);

    expect(storageService.putObject).not.toHaveBeenCalled();
  });

  it('compensates by deleting stored file if DB transaction fails during upload', async () => {
    prismaMock.$transaction.mockRejectedValueOnce(new Error('DB write failed'));

    await expect(
      service.uploadDocument(
        jobId,
        { documentType: 'BOL', title: 'Fail DB' },
        validFile,
        uploaderId,
      ),
    ).rejects.toThrow('DB write failed');

    expect(storageService.deleteObject).toHaveBeenCalledWith('jobs-1111/2026/12/generated.bin');
  });

  it('propagates storage failure without starting a DB transaction', async () => {
    storageService.putObject.mockRejectedValueOnce(new Error('Disk full'));

    await expect(
      service.uploadDocument(
        jobId,
        { documentType: 'BOL', title: 'Disk Full' },
        validFile,
        uploaderId,
      ),
    ).rejects.toThrow('Disk full');

    expect(prismaMock.$transaction).not.toHaveBeenCalled();
  });

  it('creates a new version with incremented versionNo and marks previous version SUPERSEDED', async () => {
    prismaMock.document.findFirst.mockResolvedValueOnce({ id: docId, isArchived: false });
    txMock.$queryRaw
      .mockResolvedValueOnce([{ id: jobId, closure_status: 'OPEN', is_read_only: false }])
      .mockResolvedValueOnce([{ id: docId, job_id: jobId, is_archived: false, current_version_id: ver1Id }]);
    txMock.documentVersion.aggregate.mockResolvedValueOnce({ _max: { versionNo: 1 } });
    const now = new Date();
    txMock.documentVersion.create.mockResolvedValueOnce({
      id: ver2Id,
      documentId: docId,
      versionNo: 2,
      originalFilename: 'invoice.pdf',
      storageProvider: 'LOCAL',
      storageKey: 'jobs-1111/2026/12/generated.bin',
      mimeType: 'application/pdf',
      fileSizeBytes: BigInt(16),
      checksumSha256: 'a'.repeat(64),
      status: 'PENDING_VERIFICATION',
      rejectionReason: null,
      verifiedById: null,
      verifiedAt: null,
      uploadedById: uploaderId,
      uploadedAt: now,
      supersededAt: null,
    });

    const version = await service.createDocumentVersion(jobId, docId, validFile, uploaderId);

    expect(txMock.documentVersion.update).toHaveBeenCalledWith(
      expect.objectContaining({
        where: { id: ver1Id },
        data: expect.objectContaining({ status: 'SUPERSEDED' }),
      }),
    );
    expect(version.versionNo).toBe(2);
  });

  it('validates Document/Job ownership when reading or creating versions', async () => {
    prismaMock.document.findFirst.mockResolvedValueOnce(null);
    await expect(service.getJobDocument(jobId, docId)).rejects.toThrow(NotFoundException);

    prismaMock.document.findFirst.mockResolvedValueOnce(null);
    await expect(service.createDocumentVersion(jobId, docId, validFile, uploaderId)).rejects.toThrow(
      NotFoundException,
    );
  });

  it('allows self-verification and self-rejection, and enforces non-empty rejection reason', async () => {
    const now = new Date();
    txMock.$queryRaw
      .mockResolvedValueOnce([{ id: jobId, closure_status: 'OPEN', is_read_only: false }])
      .mockResolvedValueOnce([{ id: docId, job_id: jobId, is_archived: false, current_version_id: ver1Id }]);
    txMock.documentVersion.findFirst.mockResolvedValueOnce({
      id: ver1Id,
      documentId: docId,
      versionNo: 1,
      status: 'PENDING_VERIFICATION',
      uploadedById: uploaderId,
    });
    txMock.documentVersion.update.mockResolvedValueOnce({
      id: ver1Id,
      documentId: docId,
      versionNo: 1,
      status: 'VERIFIED',
      verifiedById: uploaderId,
      verifiedAt: now,
    });

    const verified = await service.verifyVersion(jobId, docId, ver1Id, uploaderId);
    expect(verified.status).toBe('VERIFIED');
    expect(verified.verifiedById).toBe(uploaderId);

    txMock.$queryRaw
      .mockResolvedValueOnce([{ id: jobId, closure_status: 'OPEN', is_read_only: false }])
      .mockResolvedValueOnce([{ id: docId, job_id: jobId, is_archived: false, current_version_id: ver1Id }]);
    txMock.documentVersion.findFirst.mockResolvedValueOnce({
      id: ver1Id,
      documentId: docId,
      versionNo: 1,
      status: 'PENDING_VERIFICATION',
      uploadedById: uploaderId,
    });
    txMock.documentVersion.update.mockResolvedValueOnce({
      id: ver1Id,
      documentId: docId,
      versionNo: 1,
      status: 'REJECTED',
      rejectionReason: 'Blurry scan',
    });

    const rejected = await service.rejectVersion(
      jobId,
      docId,
      ver1Id,
      { rejectionReason: 'Blurry scan' },
      uploaderId,
    );
    expect(rejected.status).toBe('REJECTED');

    await expect(
      service.rejectVersion(jobId, docId, ver1Id, { rejectionReason: '   ' }, verifierId),
    ).rejects.toThrow(BadRequestException);
  });

  it('verifies and rejects versions by a different user and updates parent Document status', async () => {
    const now = new Date();
    txMock.$queryRaw
      .mockResolvedValueOnce([{ id: jobId, closure_status: 'OPEN', is_read_only: false }])
      .mockResolvedValueOnce([{ id: docId, job_id: jobId, is_archived: false, current_version_id: ver1Id }]);
    txMock.documentVersion.findFirst.mockResolvedValueOnce({
      id: ver1Id,
      documentId: docId,
      versionNo: 1,
      status: 'PENDING_VERIFICATION',
      uploadedById: uploaderId,
    });
    txMock.documentVersion.update.mockResolvedValueOnce({
      id: ver1Id,
      documentId: docId,
      versionNo: 1,
      originalFilename: 'invoice.pdf',
      storageProvider: 'LOCAL',
      storageKey: 'key',
      mimeType: 'application/pdf',
      fileSizeBytes: BigInt(16),
      checksumSha256: 'a'.repeat(64),
      status: 'VERIFIED',
      rejectionReason: null,
      verifiedById: verifierId,
      verifiedAt: now,
      uploadedById: uploaderId,
      uploadedAt: now,
      supersededAt: null,
    });

    const verified = await service.verifyVersion(jobId, docId, ver1Id, verifierId);
    expect(verified.status).toBe('VERIFIED');
    expect(txMock.document.update).toHaveBeenCalledWith({
      where: { id: docId },
      data: { status: 'VERIFIED' },
    });

    txMock.$queryRaw
      .mockResolvedValueOnce([{ id: jobId, closure_status: 'OPEN', is_read_only: false }])
      .mockResolvedValueOnce([{ id: docId, job_id: jobId, is_archived: false, current_version_id: ver1Id }]);
    txMock.documentVersion.findFirst.mockResolvedValueOnce({
      id: ver1Id,
      documentId: docId,
      versionNo: 1,
      status: 'PENDING_VERIFICATION',
      uploadedById: uploaderId,
    });
    txMock.documentVersion.update.mockResolvedValueOnce({
      id: ver1Id,
      documentId: docId,
      versionNo: 1,
      originalFilename: 'invoice.pdf',
      storageProvider: 'LOCAL',
      storageKey: 'key',
      mimeType: 'application/pdf',
      fileSizeBytes: BigInt(16),
      checksumSha256: 'a'.repeat(64),
      status: 'REJECTED',
      rejectionReason: 'Missing stamp',
      verifiedById: verifierId,
      verifiedAt: now,
      uploadedById: uploaderId,
      uploadedAt: now,
      supersededAt: null,
    });

    const rejected = await service.rejectVersion(
      jobId,
      docId,
      ver1Id,
      { rejectionReason: 'Missing stamp' },
      verifierId,
    );
    expect(rejected.status).toBe('REJECTED');
    expect(rejected.rejectionReason).toBe('Missing stamp');
  });

  it('archives document without physically deleting stored files or versions', async () => {
    const now = new Date();
    txMock.$queryRaw
      .mockResolvedValueOnce([{ id: jobId, closure_status: 'OPEN', is_read_only: false }])
      .mockResolvedValueOnce([{ id: docId, job_id: jobId, is_archived: false, current_version_id: ver1Id }]);
    txMock.document.update.mockResolvedValueOnce({
      id: docId,
      jobId,
      documentType: 'BOL',
      documentTemplateId: null,
      title: 'Master B/L',
      currentVersionId: ver1Id,
      status: 'ARCHIVED',
      isArchived: true,
      createdById: uploaderId,
      createdAt: now,
      updatedAt: now,
      currentVersion: null,
    });

    const archived = await service.archiveDocument(jobId, docId, verifierId);
    expect(archived.isArchived).toBe(true);
    expect(archived.status).toBe('ARCHIVED');
    expect(storageService.deleteObject).not.toHaveBeenCalled();

    txMock.$queryRaw
      .mockResolvedValueOnce([{ id: jobId, closure_status: 'OPEN', is_read_only: false }])
      .mockResolvedValueOnce([{ id: docId, job_id: jobId, is_archived: true, current_version_id: ver1Id }]);
    await expect(service.archiveDocument(jobId, docId, verifierId)).rejects.toThrow(ConflictException);
  });

  it('logs structured compensation error when storage cleanup fails after DB failure', async () => {
    const errorSpy = vi.spyOn(Logger.prototype, 'error').mockImplementation(() => undefined);
    prismaMock.$transaction.mockRejectedValueOnce(new Error('DB constraint failure'));
    storageService.deleteObject.mockRejectedValueOnce(new Error('Permission denied'));

    await expect(
      service.uploadDocument(
        jobId,
        { documentType: 'BOL', title: 'Comp Fail' },
        validFile,
        uploaderId,
      ),
    ).rejects.toThrow('DB constraint failure');

    expect(errorSpy).toHaveBeenCalledWith(
      expect.stringContaining('DOCUMENT_STORAGE_COMPENSATION_FAILED'),
    );
    expect(errorSpy).toHaveBeenCalledWith(
      expect.stringContaining('jobs-1111/2026/12/generated.bin'),
    );
    errorSpy.mockRestore();
  });

  it('allows downloading archived documents while blocking all mutations on archived documents', async () => {
    const archivedStream = Readable.from([Buffer.from('%PDF-1.4 archived')]);
    prismaMock.documentVersion.findFirst.mockResolvedValueOnce({
      id: ver1Id,
      documentId: docId,
      originalFilename: 'archived.pdf',
      mimeType: 'application/pdf',
      fileSizeBytes: BigInt(17),
      storageKey: 'jobs-1111/2026/12/archived.bin',
    });
    storageService.getObjectStream.mockResolvedValueOnce(archivedStream);

    const download = await service.getVersionDownloadStream(jobId, docId, ver1Id);
    expect(download.originalFilename).toBe('archived.pdf');

    txMock.$queryRaw
      .mockResolvedValueOnce([{ id: jobId, closure_status: 'OPEN', is_read_only: false }])
      .mockResolvedValueOnce([{ id: docId, job_id: jobId, is_archived: true, current_version_id: ver1Id }]);
    await expect(service.verifyVersion(jobId, docId, ver1Id, verifierId)).rejects.toThrow(
      ConflictException,
    );

    txMock.$queryRaw
      .mockResolvedValueOnce([{ id: jobId, closure_status: 'OPEN', is_read_only: false }])
      .mockResolvedValueOnce([{ id: docId, job_id: jobId, is_archived: true, current_version_id: ver1Id }]);
    await expect(
      service.rejectVersion(jobId, docId, ver1Id, { rejectionReason: 'No' }, verifierId),
    ).rejects.toThrow(ConflictException);
  });

  it('validates actual file signatures and rejects MIME spoofing', () => {
    const pngBuf = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0x00]);
    const jpgBuf = Buffer.from([0xff, 0xd8, 0xff, 0xe0, 0x00]);
    const webpBuf = Buffer.from('RIFF\x00\x00\x00\x00WEBPVP8 ', 'ascii');
    const xlsxBuf = Buffer.concat([
      Buffer.from([0x50, 0x4b, 0x03, 0x04]),
      Buffer.from('[Content_Types].xml xl/workbook.xml', 'ascii'),
    ]);
    const docxBuf = Buffer.concat([
      Buffer.from([0x50, 0x4b, 0x03, 0x04]),
      Buffer.from('[Content_Types].xml word/document.xml', 'ascii'),
    ]);

    expect(
      validateAndSanitizeUploadedFile({
        originalname: 'a.png',
        mimetype: 'image/png',
        size: pngBuf.length,
        buffer: pngBuf,
      }).mimeType,
    ).toBe('image/png');
    expect(
      validateAndSanitizeUploadedFile({
        originalname: 'a.jpg',
        mimetype: 'image/jpeg',
        size: jpgBuf.length,
        buffer: jpgBuf,
      }).mimeType,
    ).toBe('image/jpeg');
    expect(
      validateAndSanitizeUploadedFile({
        originalname: 'a.webp',
        mimetype: 'image/webp',
        size: webpBuf.length,
        buffer: webpBuf,
      }).mimeType,
    ).toBe('image/webp');
    expect(
      validateAndSanitizeUploadedFile({
        originalname: 'a.xlsx',
        mimetype: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
        size: xlsxBuf.length,
        buffer: xlsxBuf,
      }).mimeType,
    ).toBe('application/vnd.openxmlformats-officedocument.spreadsheetml.sheet');
    expect(
      validateAndSanitizeUploadedFile({
        originalname: 'a.docx',
        mimetype: 'application/vnd.openxmlformats-officedocument.wordprocessingml.document',
        size: docxBuf.length,
        buffer: docxBuf,
      }).mimeType,
    ).toBe('application/vnd.openxmlformats-officedocument.wordprocessingml.document');
    expect(
      validateAndSanitizeUploadedFile({
        originalname: 'a.csv',
        mimetype: 'text/csv',
        size: 10,
        buffer: Buffer.from('col1,col2\n'),
      }).mimeType,
    ).toBe('text/csv');

    // Spoofed PDF with EXE bytes
    expect(() =>
      validateAndSanitizeUploadedFile({
        originalname: 'fake.pdf',
        mimetype: 'application/pdf',
        size: 8,
        buffer: Buffer.from('MZ\x90\x00\x03\x00\x00\x00'),
      }),
    ).toThrow(BadRequestException);

    // Spoofed PNG with JPEG bytes
    expect(() =>
      validateAndSanitizeUploadedFile({
        originalname: 'fake.png',
        mimetype: 'image/png',
        size: jpgBuf.length,
        buffer: jpgBuf,
      }),
    ).toThrow(BadRequestException);

    // Binary null bytes disguised as text/plain
    expect(() =>
      validateAndSanitizeUploadedFile({
        originalname: 'bin.txt',
        mimetype: 'text/plain',
        size: 4,
        buffer: Buffer.from([0x41, 0x00, 0x42, 0x43]),
      }),
    ).toThrow(BadRequestException);
  });
});
