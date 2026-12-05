import { ConflictException, ForbiddenException, NotFoundException } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { PrismaClient } from '@prisma/client';
import { randomUUID } from 'node:crypto';
import { mkdtemp, readdir, rm } from 'node:fs/promises';
import * as os from 'node:os';
import * as path from 'node:path';
import type { Readable } from 'node:stream';
import type { PrismaService } from '../database/prisma.service.js';
import type { EmailProvider } from '../notifications/email-provider.interface.js';
import { NotificationsService } from '../notifications/notifications.service.js';
import { LocalStorageService } from '../storage/local-storage.service.js';
import { PodService } from './pod.service.js';

const testDbUrl = process.env.TEST_DATABASE_URL;

async function countBinFiles(dir: string): Promise<number> {
  let count = 0;
  const entries = await readdir(dir, { withFileTypes: true });
  for (const entry of entries) {
    const fullPath = path.join(dir, entry.name);
    if (entry.isDirectory()) {
      count += await countBinFiles(fullPath);
    } else if (entry.isFile() && entry.name.endsWith('.bin')) {
      count += 1;
    }
  }
  return count;
}

async function readStreamToBuffer(stream: Readable): Promise<Buffer> {
  const chunks: Buffer[] = [];
  for await (const chunk of stream) {
    chunks.push(Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk));
  }
  return Buffer.concat(chunks);
}

describe.skipIf(!testDbUrl)('PodService PostgreSQL Integration', () => {
  let prisma: PrismaClient;
  let tempStorageRoot: string;
  let podService: PodService;

  let uploaderId: string;
  let verifier1Id: string;
  let verifier2Id: string;
  let job1Id: string;
  let job2Id: string;

  beforeAll(async () => {
    prisma = new PrismaClient({
      datasources: { db: { url: testDbUrl } },
    });
    await prisma.$connect();

    tempStorageRoot = await mkdtemp(path.join(os.tmpdir(), 'ff-erp-pg-pod-'));
    const configService = {
      get: (key: string) => {
        if (key === 'DOCUMENT_STORAGE_ROOT') return tempStorageRoot;
        if (key === 'DOCUMENT_MAX_FILE_SIZE_BYTES') return '1048576';
        return undefined;
      },
    } as unknown as ConfigService;

    const storageService = new LocalStorageService(configService);
    const mockProvider: EmailProvider = {
      sendEmail: async () => ({ status: 'ACCEPTED_BY_SMTP', providerMessageId: '<p@local>' }),
    };
    const notificationsService = new NotificationsService(
      prisma as unknown as PrismaService,
      configService,
      mockProvider,
    );
    podService = new PodService(
      prisma as unknown as PrismaService,
      configService,
      storageService,
      notificationsService,
    );

    const suffix = randomUUID().slice(0, 8);
    const [u1, u2, u3] = await Promise.all([
      prisma.user.create({
        data: { name: 'POD Uploader', email: `pod-up-${suffix}@example.com`, passwordHash: 'h' },
      }),
      prisma.user.create({
        data: { name: 'POD Verifier 1', email: `pod-v1-${suffix}@example.com`, passwordHash: 'h' },
      }),
      prisma.user.create({
        data: { name: 'POD Verifier 2', email: `pod-v2-${suffix}@example.com`, passwordHash: 'h' },
      }),
    ]);
    uploaderId = u1.id;
    verifier1Id = u2.id;
    verifier2Id = u3.id;

    let currencyCode: string | null = null;
    for (let attempt = 0; attempt < 15; attempt++) {
      const candidate = `PD${randomUUID().replace(/-/g, '').slice(0, 8).toUpperCase()}`;
      const existing = await prisma.currency.findUnique({
        where: { code: candidate },
        select: { id: true },
      });
      if (!existing) {
        currencyCode = candidate;
        break;
      }
    }
    if (!currencyCode) {
      throw new Error('Failed to allocate an unused 10-character currency code after 15 attempts');
    }

    const currency = await prisma.currency.create({
      data: { code: currencyCode, name: `Curr ${suffix}`, symbol: '$' },
    });
    const customer = await prisma.customer.create({
      data: {
        code: `PCUST-${suffix}`,
        name: `Pod Customer ${suffix}`,
        email: `pod-cust-${suffix}@example.com`,
      },
    });
    const enq = await prisma.salesEnquiry.create({
      data: { enquiryNo: `PENQ-${suffix}`, customerId: customer.id, mode: 'SEA' },
    });
    const qt = await prisma.quotation.create({
      data: { quotationNo: `PQT-${suffix}`, customerId: customer.id, enquiryId: enq.id },
    });
    const qv1 = await prisma.quotationVersion.create({
      data: {
        quotationId: qt.id,
        versionNo: 1,
        currencyId: currency.id,
        exchangeRateSnapshot: 1,
        subtotal: 100,
        taxTotal: 0,
        totalAmount: 100,
        validUntil: new Date('2027-01-01'),
      },
    });
    const qv2 = await prisma.quotationVersion.create({
      data: {
        quotationId: qt.id,
        versionNo: 2,
        currencyId: currency.id,
        exchangeRateSnapshot: 1,
        subtotal: 100,
        taxTotal: 0,
        totalAmount: 100,
        validUntil: new Date('2027-01-01'),
      },
    });
    const b1 = await prisma.booking.create({
      data: {
        bookingNo: `PB1-${suffix}`,
        quotationVersionId: qv1.id,
        customerId: customer.id,
        mode: 'SEA',
      },
    });
    const b2 = await prisma.booking.create({
      data: {
        bookingNo: `PB2-${suffix}`,
        quotationVersionId: qv2.id,
        customerId: customer.id,
        mode: 'SEA',
      },
    });
    const j1 = await prisma.job.create({
      data: {
        jobNo: `PJ1-${suffix}`,
        bookingId: b1.id,
        customerId: customer.id,
        mode: 'SEA',
        currencyId: currency.id,
        exchangeRateSnapshot: 1,
        budgetRevenueTotal: 100,
        budgetCostTotal: 50,
      },
    });
    const j2 = await prisma.job.create({
      data: {
        jobNo: `PJ2-${suffix}`,
        bookingId: b2.id,
        customerId: customer.id,
        mode: 'SEA',
        currencyId: currency.id,
        exchangeRateSnapshot: 1,
        budgetRevenueTotal: 100,
        budgetCostTotal: 50,
      },
    });
    job1Id = j1.id;
    job2Id = j2.id;
  });

  afterAll(async () => {
    if (prisma) {
      await prisma.$disconnect();
    }
    if (tempStorageRoot) {
      await rm(tempStorageRoot, { recursive: true, force: true });
    }
  });

  it('enforces one active POD under concurrency, supports reject+resubmit+verify, and enqueues notifications', async () => {
    expect(await countBinFiles(tempStorageRoot)).toBe(0);

    const pdf1 = {
      originalname: 'pod-v1.pdf',
      mimetype: 'application/pdf',
      size: 12,
      buffer: Buffer.from('%PDF-1.4 p1!'),
    };
    const pdf2 = {
      originalname: 'pod-v2.pdf',
      mimetype: 'application/pdf',
      size: 12,
      buffer: Buffer.from('%PDF-1.4 p2!'),
    };

    // Concurrent uploads -> only 1 succeeds via uq_pod_active_per_job / lock,
    // and failed concurrent upload cleans up its temporary file (count === 1).
    const uploadResults = await Promise.allSettled([
      podService.uploadPod(job1Id, { remarks: 'First' }, pdf1, uploaderId),
      podService.uploadPod(job1Id, { remarks: 'Duplicate' }, pdf1, uploaderId),
    ]);
    const succeededUploads = uploadResults.filter((r) => r.status === 'fulfilled');
    const rejectedUploads = uploadResults.filter((r) => r.status === 'rejected');
    expect(succeededUploads).toHaveLength(1);
    expect(rejectedUploads).toHaveLength(1);
    expect((rejectedUploads[0] as PromiseRejectedResult).reason).toBeInstanceOf(ConflictException);
    expect(await countBinFiles(tempStorageRoot)).toBe(1);

    const firstPod = (
      succeededUploads[0] as PromiseFulfilledResult<Awaited<ReturnType<typeof podService.uploadPod>>>
    ).value;

    // Self-verify and self-reject forbidden without changing status/history/audit
    await expect(podService.verifyPod(job1Id, firstPod.id, uploaderId)).rejects.toThrow(
      ForbiddenException,
    );
    await expect(
      podService.rejectPod(
        job1Id,
        firstPod.id,
        { rejectionReason: 'Self reject attempt' },
        uploaderId,
      ),
    ).rejects.toThrow(ForbiddenException);
    expect((await podService.getPodHistory(job1Id, firstPod.id)).map((h) => h.action)).toEqual([
      'SUBMITTED',
    ]);

    // Reject first POD
    const rejectedPod = await podService.rejectPod(
      job1Id,
      firstPod.id,
      { rejectionReason: 'Missing consignee stamp' },
      verifier1Id,
    );
    expect(rejectedPod.status).toBe('REJECTED');

    // Resubmit -> creates new ProofOfDelivery row (v2) while preserving rejected POD
    const secondPod = await podService.uploadPod(
      job1Id,
      { remarks: 'Resubmitted with stamp' },
      pdf2,
      uploaderId,
    );
    expect(secondPod.id).not.toBe(firstPod.id);
    expect(secondPod.documentId).toBe(firstPod.documentId);
    expect(secondPod.documentVersion?.versionNo).toBe(2);
    expect(await countBinFiles(tempStorageRoot)).toBe(2);

    // Concurrent verify vs reject -> exactly 1 succeeds (force verify first or settle)
    const decisionResults = await Promise.allSettled([
      podService.verifyPod(job1Id, secondPod.id, verifier1Id),
      podService.rejectPod(job1Id, secondPod.id, { rejectionReason: 'Late' }, verifier2Id),
    ]);
    expect(decisionResults.filter((r) => r.status === 'fulfilled')).toHaveLength(1);
    expect(decisionResults.filter((r) => r.status === 'rejected')).toHaveLength(1);

    // Ensure secondPod is VERIFIED for notification assertion (if reject won race, verify isn't needed;
    // serialize deterministic verify check if needed, otherwise assert based on winner)
    const winner = (
      decisionResults.find((r) => r.status === 'fulfilled') as PromiseFulfilledResult<
        Awaited<ReturnType<typeof podService.verifyPod>>
      >
    ).value;

    // Historical rejected POD download returns original pdf1 bytes; second POD returns pdf2 bytes
    const dl1 = await podService.getPodDownloadStream(job1Id, firstPod.id);
    const bytes1 = await readStreamToBuffer(dl1.stream);
    expect(bytes1.equals(pdf1.buffer)).toBe(true);

    const dl2 = await podService.getPodDownloadStream(job1Id, secondPod.id);
    const bytes2 = await readStreamToBuffer(dl2.stream);
    expect(bytes2.equals(pdf2.buffer)).toBe(true);

    // First POD history and v1 DocumentVersion remain intact and SUPERSEDED
    const firstPodHistory = await podService.getPodHistory(job1Id, firstPod.id);
    expect(firstPodHistory.map((h) => h.action)).toEqual(['SUBMITTED', 'REJECTED']);

    const v1Record = await prisma.documentVersion.findUniqueOrThrow({
      where: { id: firstPod.documentVersionId },
    });
    expect(v1Record.versionNo).toBe(1);
    expect(v1Record.status).toBe('SUPERSEDED');
    expect(secondPod.documentVersionId).not.toBe(firstPod.documentVersionId);

    // Cross-job access protection (history, download, verify, reject) without creating audit/history
    const historyCountBefore = await prisma.podVerificationHistory.count({
      where: { proofOfDeliveryId: secondPod.id },
    });
    const auditCountBefore = await prisma.auditLog.count({
      where: { module: 'POD' },
    });

    await expect(podService.getPodHistory(job2Id, secondPod.id)).rejects.toThrow(NotFoundException);
    await expect(podService.getPodDownloadStream(job2Id, secondPod.id)).rejects.toThrow(
      NotFoundException,
    );
    await expect(podService.verifyPod(job2Id, secondPod.id, verifier1Id)).rejects.toThrow(
      NotFoundException,
    );
    await expect(
      podService.rejectPod(job2Id, secondPod.id, { rejectionReason: 'Cross job' }, verifier1Id),
    ).rejects.toThrow(NotFoundException);

    expect(
      await prisma.podVerificationHistory.count({ where: { proofOfDeliveryId: secondPod.id } }),
    ).toBe(historyCountBefore);
    expect(await prisma.auditLog.count({ where: { module: 'POD' } })).toBe(auditCountBefore);

    // Notifications enqueued: POD_UPLOADED (2), POD_VERIFIED (1 if verified won)
    const notifs = await prisma.customerNotification.findMany({
      where: { jobId: job1Id },
    });
    expect(notifs.filter((n) => n.eventType === 'POD_UPLOADED')).toHaveLength(2);
    expect(notifs.filter((n) => n.eventType === 'POD_VERIFIED')).toHaveLength(
      winner.status === 'VERIFIED' ? 1 : 0,
    );

    // Composite FK enforcement at PostgreSQL level:
    // 1. Cross-Job Document (job2Id with job1's Document + Version)
    const badPodId1 = randomUUID();
    await expect(
      prisma.$executeRaw`
        INSERT INTO proof_of_deliveries (
          id, job_id, document_id, document_version_id, status, uploaded_by_id, rejection_reason, updated_at
        ) VALUES (
          ${badPodId1}::uuid,
          ${job2Id}::uuid,
          ${firstPod.documentId}::uuid,
          ${firstPod.documentVersionId}::uuid,
          'REJECTED'::"PodStatus",
          ${uploaderId}::uuid,
          'Composite FK test',
          NOW()
        )
      `,
    ).rejects.toThrow(/foreign key constraint|23503/i);

    // 2. Cross-Document Version (job2's Document with job1's DocumentVersion)
    const job2DocId = randomUUID();
    const job2VerId = randomUUID();
    await prisma.document.create({
      data: {
        id: job2DocId,
        jobId: job2Id,
        documentType: 'PROOF_OF_DELIVERY',
        title: 'Job2 POD Doc',
        status: 'PENDING_VERIFICATION',
        createdById: uploaderId,
      },
    });
    await prisma.documentVersion.create({
      data: {
        id: job2VerId,
        documentId: job2DocId,
        versionNo: 1,
        originalFilename: 'j2.pdf',
        storageProvider: 'LOCAL',
        storageKey: 'jobs-2/j2.bin',
        mimeType: 'application/pdf',
        fileSizeBytes: BigInt(12),
        checksumSha256: 'c'.repeat(64),
        uploadedById: uploaderId,
      },
    });

    const badPodId2 = randomUUID();
    await expect(
      prisma.$executeRaw`
        INSERT INTO proof_of_deliveries (
          id, job_id, document_id, document_version_id, status, uploaded_by_id, rejection_reason, updated_at
        ) VALUES (
          ${badPodId2}::uuid,
          ${job2Id}::uuid,
          ${job2DocId}::uuid,
          ${firstPod.documentVersionId}::uuid,
          'REJECTED'::"PodStatus",
          ${uploaderId}::uuid,
          'Composite FK test',
          NOW()
        )
      `,
    ).rejects.toThrow(/foreign key constraint|23503/i);

    // Closed job blocks upload
    await prisma.job.update({
      where: { id: job1Id },
      data: { closureStatus: 'CLOSED', isReadOnly: true },
    });
    await expect(podService.uploadPod(job1Id, {}, pdf1, uploaderId)).rejects.toThrow(
      ConflictException,
    );

    // Final disk count remains exactly 2 (.bin files for v1 and v2 only)
    expect(await countBinFiles(tempStorageRoot)).toBe(2);
  });
});
