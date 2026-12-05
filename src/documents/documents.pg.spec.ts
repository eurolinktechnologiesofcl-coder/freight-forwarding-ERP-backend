import { NotFoundException } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { PrismaClient } from '@prisma/client';
import { randomUUID } from 'node:crypto';
import { mkdtemp, rm } from 'node:fs/promises';
import * as os from 'node:os';
import * as path from 'node:path';
import type { PrismaService } from '../database/prisma.service.js';
import { LocalStorageService } from '../storage/local-storage.service.js';
import { DocumentsService } from './documents.service.js';

const testDbUrl = process.env.TEST_DATABASE_URL;

describe.skipIf(!testDbUrl)('DocumentsService PostgreSQL Integration', () => {
  let prisma: PrismaClient;
  let tempStorageRoot: string;
  let storageService: LocalStorageService;
  let service: DocumentsService;

  let userId: string;
  let job1Id: string;
  let job2Id: string;

  beforeAll(async () => {
    prisma = new PrismaClient({
      datasources: { db: { url: testDbUrl } },
    });
    await prisma.$connect();

    tempStorageRoot = await mkdtemp(path.join(os.tmpdir(), 'ff-erp-pg-docs-'));
    const configService = {
      get: (key: string) => {
        if (key === 'DOCUMENT_STORAGE_ROOT') return tempStorageRoot;
        if (key === 'DOCUMENT_MAX_FILE_SIZE_BYTES') return '1048576';
        return undefined;
      },
    } as unknown as ConfigService;

    storageService = new LocalStorageService(configService);
    service = new DocumentsService(
      prisma as unknown as PrismaService,
      configService,
      storageService,
    );

    const suffix = randomUUID().slice(0, 8);
    const user = await prisma.user.create({
      data: {
        name: 'PG Test User',
        email: `pg-docs-${suffix}@example.com`,
        passwordHash: 'hash',
      },
    });
    userId = user.id;

    const currency = await prisma.currency.create({
      data: {
        code: `TD${suffix.toUpperCase()}`,
        name: `Test Currency ${suffix}`,
        symbol: '$',
      },
    });

    const customer = await prisma.customer.create({
      data: {
        code: `CUST-${suffix}`,
        name: `Test Customer ${suffix}`,
      },
    });

    const enquiry = await prisma.salesEnquiry.create({
      data: {
        enquiryNo: `ENQ-${suffix}`,
        customerId: customer.id,
        mode: 'SEA',
      },
    });

    const quotation = await prisma.quotation.create({
      data: {
        quotationNo: `QT-${suffix}`,
        customerId: customer.id,
        enquiryId: enquiry.id,
      },
    });

    const qv1 = await prisma.quotationVersion.create({
      data: {
        quotationId: quotation.id,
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
        quotationId: quotation.id,
        versionNo: 2,
        currencyId: currency.id,
        exchangeRateSnapshot: 1,
        subtotal: 200,
        taxTotal: 0,
        totalAmount: 200,
        validUntil: new Date('2027-01-01'),
      },
    });

    const booking1 = await prisma.booking.create({
      data: {
        bookingNo: `BKG-1-${suffix}`,
        quotationVersionId: qv1.id,
        customerId: customer.id,
        mode: 'SEA',
      },
    });

    const booking2 = await prisma.booking.create({
      data: {
        bookingNo: `BKG-2-${suffix}`,
        quotationVersionId: qv2.id,
        customerId: customer.id,
        mode: 'SEA',
      },
    });

    const job1 = await prisma.job.create({
      data: {
        jobNo: `JOB-1-${suffix}`,
        bookingId: booking1.id,
        customerId: customer.id,
        mode: 'SEA',
        currencyId: currency.id,
        exchangeRateSnapshot: 1,
        budgetRevenueTotal: 100,
        budgetCostTotal: 50,
      },
    });
    job1Id = job1.id;

    const job2 = await prisma.job.create({
      data: {
        jobNo: `JOB-2-${suffix}`,
        bookingId: booking2.id,
        customerId: customer.id,
        mode: 'SEA',
        currencyId: currency.id,
        exchangeRateSnapshot: 1,
        budgetRevenueTotal: 200,
        budgetCostTotal: 100,
      },
    });
    job2Id = job2.id;
  });

  afterAll(async () => {
    if (prisma) {
      await prisma.$disconnect();
    }
    if (tempStorageRoot) {
      await rm(tempStorageRoot, { recursive: true, force: true });
    }
  });

  it('serializes concurrent version creation, preserves prior versions, and updates currentVersionId', async () => {
    const pdf1 = {
      originalname: 'bl-v1.pdf',
      mimetype: 'application/pdf',
      size: 12,
      buffer: Buffer.from('%PDF-1.4 v1!'),
    };
    const pdf2 = {
      originalname: 'bl-v2.pdf',
      mimetype: 'application/pdf',
      size: 12,
      buffer: Buffer.from('%PDF-1.4 v2!'),
    };
    const pdf3 = {
      originalname: 'bl-v3.pdf',
      mimetype: 'application/pdf',
      size: 12,
      buffer: Buffer.from('%PDF-1.4 v3!'),
    };

    const createdDoc = await service.uploadDocument(
      job1Id,
      { documentType: 'BILL_OF_LADING', title: 'Concurrent B/L' },
      pdf1,
      userId,
    );

    const [verA, verB] = await Promise.all([
      service.createDocumentVersion(job1Id, createdDoc.id, pdf2, userId),
      service.createDocumentVersion(job1Id, createdDoc.id, pdf3, userId),
    ]);

    const versionNos = [verA.versionNo, verB.versionNo].sort((a, b) => a - b);
    expect(versionNos).toEqual([2, 3]);

    const allVersions = await service.listDocumentVersions(job1Id, createdDoc.id);
    expect(allVersions.map((v) => v.versionNo)).toEqual([3, 2, 1]);
    expect(allVersions.find((v) => v.versionNo === 1)?.status).toBe('SUPERSEDED');
    expect(allVersions.find((v) => v.versionNo === 2)?.status).toBe('SUPERSEDED');
    expect(allVersions.find((v) => v.versionNo === 3)?.status).toBe('PENDING_VERIFICATION');

    const latestDoc = await service.getJobDocument(job1Id, createdDoc.id);
    const v3 = allVersions.find((v) => v.versionNo === 3)!;
    expect(latestDoc.currentVersionId).toBe(v3.id);

    // Cross-Job access is rejected
    await expect(service.getJobDocument(job2Id, createdDoc.id)).rejects.toThrow(NotFoundException);
    await expect(
      service.createDocumentVersion(job2Id, createdDoc.id, pdf2, userId),
    ).rejects.toThrow(NotFoundException);

    // Composite FK documents(current_version_id, id) -> document_versions(id, document_id)
    // rejects pointing doc2.currentVersionId to doc1's version!
    const doc2 = await service.uploadDocument(
      job2Id,
      { documentType: 'PACKING_LIST', title: 'Job2 Packing List' },
      pdf1,
      userId,
    );
    await expect(
      prisma.$executeRaw`UPDATE documents SET current_version_id = ${v3.id}::uuid WHERE id = ${doc2.id}::uuid`,
    ).rejects.toThrow();
  });
});
