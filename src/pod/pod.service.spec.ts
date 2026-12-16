import {
  BadRequestException,
  ConflictException,
  ForbiddenException,
  Logger,
  NotFoundException,
  PayloadTooLargeException,
} from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { vi } from 'vitest';
import type { PrismaService } from '../database/prisma.service.js';
import type { NotificationsService } from '../notifications/notifications.service.js';
import type { StorageService } from '../storage/storage.interface.js';
import { PodService } from './pod.service.js';

describe('PodService', () => {
  const jobId = '11111111-1111-4111-8111-111111111111';
  const docId = '22222222-2222-4222-8222-222222222222';
  const verId = '33333333-3333-4333-8333-333333333333';
  const podId = '44444444-4444-4444-8444-444444444444';
  const uploaderId = '55555555-5555-4555-8555-555555555555';
  const verifierId = '66666666-6666-4666-8666-666666666666';

  let service: PodService;
  let storageService: {
    putObject: ReturnType<typeof vi.fn>;
    getObjectStream: ReturnType<typeof vi.fn>;
    deleteObject: ReturnType<typeof vi.fn>;
  };
  let notificationsService: {
    tryEnqueueForJobEvent: ReturnType<typeof vi.fn>;
  };
  let txMock: {
    $queryRaw: ReturnType<typeof vi.fn>;
    job: { update: ReturnType<typeof vi.fn> };
    proofOfDelivery: {
      findFirst: ReturnType<typeof vi.fn>;
      create: ReturnType<typeof vi.fn>;
      update: ReturnType<typeof vi.fn>;
    };
    document: {
      findFirst: ReturnType<typeof vi.fn>;
      create: ReturnType<typeof vi.fn>;
      update: ReturnType<typeof vi.fn>;
    };
    documentVersion: {
      aggregate: ReturnType<typeof vi.fn>;
      create: ReturnType<typeof vi.fn>;
      update: ReturnType<typeof vi.fn>;
    };
    podVerificationHistory: { create: ReturnType<typeof vi.fn> };
    auditLog: { create: ReturnType<typeof vi.fn> };
  };
  let prismaMock: {
    job: { findUnique: ReturnType<typeof vi.fn> };
    proofOfDelivery: {
      findFirst: ReturnType<typeof vi.fn>;
      findMany: ReturnType<typeof vi.fn>;
    };
    podVerificationHistory: { findMany: ReturnType<typeof vi.fn> };
    $transaction: ReturnType<typeof vi.fn>;
  };

  const validPdf = {
    originalname: 'signed-pod.pdf',
    mimetype: 'application/pdf',
    size: 16,
    buffer: Buffer.from('%PDF-1.4 signed!'),
  };

  beforeEach(() => {
    storageService = {
      putObject: vi.fn().mockResolvedValue({
        storageProvider: 'LOCAL',
        storageKey: 'jobs-1111-pod/2026/12/pod.bin',
        checksumSha256: 'b'.repeat(64),
        fileSizeBytes: BigInt(16),
      }),
      getObjectStream: vi.fn(),
      deleteObject: vi.fn().mockResolvedValue(undefined),
    };
    notificationsService = {
      tryEnqueueForJobEvent: vi.fn().mockResolvedValue(null),
    };

    txMock = {
      $queryRaw: vi.fn(),
      job: {
        update: vi.fn().mockResolvedValue({}),
      },
      proofOfDelivery: {
        findFirst: vi.fn().mockResolvedValue(null),
        create: vi.fn(),
        update: vi.fn(),
      },
      document: {
        findFirst: vi.fn().mockResolvedValue(null),
        create: vi.fn().mockResolvedValue({}),
        update: vi.fn().mockResolvedValue({}),
      },
      documentVersion: {
        aggregate: vi.fn().mockResolvedValue({ _max: { versionNo: 0 } }),
        create: vi.fn().mockResolvedValue({}),
        update: vi.fn().mockResolvedValue({}),
      },
      podVerificationHistory: { create: vi.fn().mockResolvedValue({ id: 'hist-1' }) },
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
      proofOfDelivery: {
        findFirst: vi.fn().mockResolvedValue(null),
        findMany: vi.fn().mockResolvedValue([]),
      },
      podVerificationHistory: { findMany: vi.fn().mockResolvedValue([]) },
      $transaction: vi.fn(async (cb: (tx: typeof txMock) => Promise<unknown>) => cb(txMock)),
    };

    const configService = {
      get: (key: string) => (key === 'DOCUMENT_MAX_FILE_SIZE_BYTES' ? '1024' : undefined),
    } as unknown as ConfigService;

    service = new PodService(
      prismaMock as unknown as PrismaService,
      configService,
      storageService as unknown as StorageService,
      notificationsService as unknown as NotificationsService,
    );
  });

  it('uploads POD, records history + AuditLog, enqueues POD_UPLOADED after commit, and omits storageKey', async () => {
    const now = new Date();
    txMock.$queryRaw.mockResolvedValueOnce([
      { id: jobId, job_no: 'JOB-1', closure_status: 'OPEN', is_read_only: false },
    ]);
    txMock.proofOfDelivery.create.mockResolvedValueOnce({
      id: podId,
      jobId,
      documentId: docId,
      documentVersionId: verId,
      status: 'PENDING_VERIFICATION',
      uploadedById: uploaderId,
      uploadedAt: now,
      verifiedById: null,
      verifiedAt: null,
      rejectionReason: null,
      remarks: 'Delivered to consignee',
      createdAt: now,
      updatedAt: now,
      documentVersion: {
        id: verId,
        documentId: docId,
        versionNo: 1,
        originalFilename: 'signed-pod.pdf',
        storageProvider: 'LOCAL',
        storageKey: 'jobs-1111-pod/2026/12/pod.bin',
        mimeType: 'application/pdf',
        fileSizeBytes: BigInt(16),
        checksumSha256: 'b'.repeat(64),
        status: 'PENDING_VERIFICATION',
        rejectionReason: null,
        verifiedById: null,
        verifiedAt: null,
        uploadedById: uploaderId,
        uploadedAt: now,
        supersededAt: null,
      },
    });

    const pod = await service.uploadPod(
      jobId,
      { remarks: 'Delivered to consignee' },
      validPdf,
      uploaderId,
    );

    expect(pod.status).toBe('PENDING_VERIFICATION');
    expect('storageKey' in (pod.documentVersion as object)).toBe(false);
    expect(notificationsService.tryEnqueueForJobEvent).toHaveBeenCalledWith(
      expect.objectContaining({
        jobId,
        eventType: 'POD_UPLOADED',
        idempotencyKey: `job:${jobId}:pod:${podId}:history:hist-1`,
        proofOfDeliveryId: podId,
      }),
    );
  });

  it('rejects spoofed MIME signature and oversized POD files before touching storage', async () => {
    await expect(
      service.uploadPod(
        jobId,
        {},
        { originalname: 'fake.pdf', mimetype: 'application/pdf', size: 4, buffer: Buffer.from('MZ\x90\x00') },
        uploaderId,
      ),
    ).rejects.toThrow(BadRequestException);

    await expect(
      service.uploadPod(
        jobId,
        {},
        { originalname: 'big.pdf', mimetype: 'application/pdf', size: 2048, buffer: Buffer.alloc(2048, 0x25) },
        uploaderId,
      ),
    ).rejects.toThrow(PayloadTooLargeException);

    expect(storageService.putObject).not.toHaveBeenCalled();
  });

  it('cleans up stored file and logs error if DB transaction fails during POD upload', async () => {
    const errorSpy = vi.spyOn(Logger.prototype, 'error').mockImplementation(() => undefined);
    prismaMock.$transaction.mockRejectedValueOnce(new Error('DB failure'));
    storageService.deleteObject.mockRejectedValueOnce(new Error('Unlink failed'));

    await expect(service.uploadPod(jobId, {}, validPdf, uploaderId)).rejects.toThrow('DB failure');
    expect(storageService.deleteObject).toHaveBeenCalledWith('jobs-1111-pod/2026/12/pod.bin');
    expect(errorSpy).toHaveBeenCalledWith(expect.stringContaining('POD_STORAGE_COMPENSATION_FAILED'));
    expect(notificationsService.tryEnqueueForJobEvent).not.toHaveBeenCalled();
    errorSpy.mockRestore();
  });

  it('allows self-verification and self-rejection, and enforces non-empty rejection reason', async () => {
    const now = new Date();
    txMock.$queryRaw
      .mockResolvedValueOnce([
        {
          id: jobId,
          job_no: 'JOB-1',
          operational_status: 'IN_TRANSIT',
          closure_status: 'OPEN',
          is_read_only: false,
        },
      ])
      .mockResolvedValueOnce([
        {
          id: podId,
          job_id: jobId,
          document_id: docId,
          document_version_id: verId,
          status: 'PENDING_VERIFICATION',
          uploaded_by_id: uploaderId,
        },
      ])
      .mockResolvedValueOnce([
        { id: docId, job_id: jobId, is_archived: false, current_version_id: verId },
      ]);
    txMock.proofOfDelivery.update.mockResolvedValueOnce({
      id: podId,
      jobId,
      documentId: docId,
      documentVersionId: verId,
      status: 'VERIFIED',
      uploadedById: uploaderId,
      uploadedAt: now,
      deliveryDateTime: null,
      verifiedById: uploaderId,
      verifiedAt: now,
      rejectionReason: null,
      remarks: null,
      createdAt: now,
      updatedAt: now,
      documentVersion: null,
    });
    txMock.podVerificationHistory.create.mockResolvedValueOnce({ id: 'hist-verify-self' });

    const verified = await service.verifyPod(jobId, podId, uploaderId);
    expect(verified.status).toBe('VERIFIED');
    expect(verified.verifiedById).toBe(uploaderId);

    txMock.$queryRaw
      .mockResolvedValueOnce([
        {
          id: jobId,
          job_no: 'JOB-1',
          operational_status: 'IN_TRANSIT',
          closure_status: 'OPEN',
          is_read_only: false,
        },
      ])
      .mockResolvedValueOnce([
        {
          id: podId,
          job_id: jobId,
          document_id: docId,
          document_version_id: verId,
          status: 'PENDING_VERIFICATION',
          uploaded_by_id: uploaderId,
        },
      ])
      .mockResolvedValueOnce([
        { id: docId, job_id: jobId, is_archived: false, current_version_id: verId },
      ]);
    txMock.proofOfDelivery.update.mockResolvedValueOnce({
      id: podId,
      jobId,
      documentId: docId,
      documentVersionId: verId,
      status: 'REJECTED',
      uploadedById: uploaderId,
      uploadedAt: now,
      deliveryDateTime: null,
      verifiedById: null,
      verifiedAt: null,
      rejectionReason: 'Unreadable',
      remarks: null,
      createdAt: now,
      updatedAt: now,
      documentVersion: null,
    });
    txMock.podVerificationHistory.create.mockResolvedValueOnce({ id: 'hist-reject-self' });

    const rejected = await service.rejectPod(
      jobId,
      podId,
      { rejectionReason: 'Unreadable' },
      uploaderId,
    );
    expect(rejected.status).toBe('REJECTED');

    await expect(
      service.rejectPod(jobId, podId, { rejectionReason: '   ' }, verifierId),
    ).rejects.toThrow(BadRequestException);
  });

  it('verifies POD, enqueues POD_VERIFIED after commit, and blocks closed jobs and cross-job access', async () => {
    const now = new Date();
    txMock.$queryRaw
      .mockResolvedValueOnce([
        {
          id: jobId,
          job_no: 'JOB-1',
          operational_status: 'IN_TRANSIT',
          closure_status: 'OPEN',
          is_read_only: false,
        },
      ])
      .mockResolvedValueOnce([
        {
          id: podId,
          job_id: jobId,
          document_id: docId,
          document_version_id: verId,
          status: 'PENDING_VERIFICATION',
          uploaded_by_id: uploaderId,
        },
      ])
      .mockResolvedValueOnce([
        { id: docId, job_id: jobId, is_archived: false, current_version_id: verId },
      ]);
    txMock.proofOfDelivery.update.mockResolvedValueOnce({
      id: podId,
      jobId,
      documentId: docId,
      documentVersionId: verId,
      status: 'VERIFIED',
      uploadedById: uploaderId,
      uploadedAt: now,
      deliveryDateTime: null,
      verifiedById: verifierId,
      verifiedAt: now,
      rejectionReason: null,
      remarks: null,
      createdAt: now,
      updatedAt: now,
      documentVersion: null,
    });
    txMock.podVerificationHistory.create.mockResolvedValueOnce({ id: 'hist-verify-1' });

    const verified = await service.verifyPod(jobId, podId, verifierId);
    expect(verified.status).toBe('VERIFIED');
    expect(txMock.job.update).toHaveBeenCalledWith({
      where: { id: jobId },
      data: { operationalStatus: 'DELIVERED' },
    });
    expect(notificationsService.tryEnqueueForJobEvent).toHaveBeenCalledWith(
      expect.objectContaining({
        jobId,
        eventType: 'POD_VERIFIED',
        idempotencyKey: `job:${jobId}:pod:${podId}:history:hist-verify-1`,
      }),
    );

    // Closed job check
    txMock.$queryRaw.mockResolvedValueOnce([
      { id: jobId, job_no: 'JOB-1', closure_status: 'CLOSED', is_read_only: true },
    ]);
    await expect(service.verifyPod(jobId, podId, verifierId)).rejects.toThrow(ConflictException);

    // Cross-job access
    prismaMock.proofOfDelivery.findFirst.mockResolvedValueOnce(null);
    await expect(service.getPodHistory(jobId, podId)).rejects.toThrow(NotFoundException);

    // Archived document guard on rejectPod
    txMock.$queryRaw
      .mockResolvedValueOnce([
        {
          id: jobId,
          job_no: 'JOB-1',
          operational_status: 'IN_TRANSIT',
          closure_status: 'OPEN',
          is_read_only: false,
        },
      ])
      .mockResolvedValueOnce([
        {
          id: podId,
          job_id: jobId,
          document_id: docId,
          document_version_id: verId,
          status: 'PENDING_VERIFICATION',
          uploaded_by_id: uploaderId,
        },
      ])
      .mockResolvedValueOnce([
        { id: docId, job_id: jobId, is_archived: true, current_version_id: verId },
      ]);
    txMock.podVerificationHistory.create.mockClear();
    txMock.auditLog.create.mockClear();
    await expect(
      service.rejectPod(jobId, podId, { rejectionReason: 'Archived' }, verifierId),
    ).rejects.toThrow(ConflictException);
    expect(txMock.podVerificationHistory.create).not.toHaveBeenCalled();
    expect(txMock.auditLog.create).not.toHaveBeenCalled();
  });
});
