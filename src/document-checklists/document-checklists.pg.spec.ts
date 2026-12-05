import { BadRequestException, ConflictException, ForbiddenException, NotFoundException } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { PrismaClient } from '@prisma/client';
import { randomUUID } from 'node:crypto';
import { mkdtemp, rm } from 'node:fs/promises';
import * as os from 'node:os';
import * as path from 'node:path';
import type { PrismaService } from '../database/prisma.service.js';
import { DocumentsService } from '../documents/documents.service.js';
import { PortsService } from '../ports/ports.service.js';
import { LocalStorageService } from '../storage/local-storage.service.js';
import { DocumentChecklistsService } from './document-checklists.service.js';

const testDbUrl = process.env.TEST_DATABASE_URL;

describe.skipIf(!testDbUrl)('DocumentChecklistsService PostgreSQL Integration', () => {
  let prisma: PrismaClient;
  let tempStorageRoot: string;
  let documentsService: DocumentsService;
  let checklistsService: DocumentChecklistsService;

  let requesterId: string;
  let approver1Id: string;
  let approver2Id: string;
  let countryId: string;
  let portId: string;
  let customerId: string;
  let currencyId: string;
  let job1Id: string;
  let job2Id: string;
  const createdRuleIds: string[] = [];

  beforeAll(async () => {
    prisma = new PrismaClient({
      datasources: { db: { url: testDbUrl } },
    });
    await prisma.$connect();

    const [dbRow] = await prisma.$queryRawUnsafe<Array<{ db: string }>>(
      'SELECT current_database() AS db',
    );
    if (dbRow?.db !== 'freight_forwarding_erp_test') {
      throw new Error(`Refusing to run PG tests against database "${dbRow?.db}"`);
    }

    tempStorageRoot = await mkdtemp(path.join(os.tmpdir(), 'ff-erp-pg-checklists-'));
    const configService = {
      get: (key: string) => {
        if (key === 'DOCUMENT_STORAGE_ROOT') return tempStorageRoot;
        if (key === 'DOCUMENT_MAX_FILE_SIZE_BYTES') return '1048576';
        return undefined;
      },
    } as unknown as ConfigService;

    const storageService = new LocalStorageService(configService);
    documentsService = new DocumentsService(
      prisma as unknown as PrismaService,
      configService,
      storageService,
    );
    checklistsService = new DocumentChecklistsService(prisma as unknown as PrismaService);

    const suffix = randomUUID().slice(0, 8);
    const [u1, u2, u3] = await Promise.all([
      prisma.user.create({
        data: { name: 'Requester', email: `req-${suffix}@example.com`, passwordHash: 'h' },
      }),
      prisma.user.create({
        data: { name: 'Approver 1', email: `app1-${suffix}@example.com`, passwordHash: 'h' },
      }),
      prisma.user.create({
        data: { name: 'Approver 2', email: `app2-${suffix}@example.com`, passwordHash: 'h' },
      }),
    ]);
    requesterId = u1.id;
    approver1Id = u2.id;
    approver2Id = u3.id;

    const country = await prisma.country.create({
      data: { code: `DC${suffix.toUpperCase()}`, name: `Country ${suffix}` },
    });
    countryId = country.id;

    const port = await prisma.port.create({
      data: {
        code: `P-${suffix.toUpperCase()}`,
        name: `Port ${suffix}`,
        portType: 'SEA',
        countryId: country.id,
      },
    });
    portId = port.id;

    const currency = await prisma.currency.create({
      data: { code: `DC${suffix.toUpperCase()}`, name: `Curr ${suffix}`, symbol: '$' },
    });
    currencyId = currency.id;
    const customer = await prisma.customer.create({
      data: { code: `CUST-${suffix}`, name: `Cust ${suffix}` },
    });
    customerId = customer.id;
    const enquiry = await prisma.salesEnquiry.create({
      data: { enquiryNo: `ENQ-${suffix}`, customerId: customer.id, mode: 'SEA' },
    });
    const quotation = await prisma.quotation.create({
      data: { quotationNo: `QT-${suffix}`, customerId: customer.id, enquiryId: enquiry.id },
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
        subtotal: 100,
        taxTotal: 0,
        totalAmount: 100,
        validUntil: new Date('2027-01-01'),
      },
    });
    const bkg1 = await prisma.booking.create({
      data: {
        bookingNo: `B1-${suffix}`,
        quotationVersionId: qv1.id,
        customerId: customer.id,
        mode: 'SEA',
        destinationPortId: port.id,
      },
    });
    const bkg2 = await prisma.booking.create({
      data: {
        bookingNo: `B2-${suffix}`,
        quotationVersionId: qv2.id,
        customerId: customer.id,
        mode: 'ROAD',
      },
    });
    const job1 = await prisma.job.create({
      data: {
        jobNo: `J1-${suffix}`,
        bookingId: bkg1.id,
        customerId: customer.id,
        mode: 'SEA',
        destinationPortId: port.id,
        currencyId: currency.id,
        exchangeRateSnapshot: 1,
        budgetRevenueTotal: 100,
        budgetCostTotal: 50,
      },
    });
    const job2 = await prisma.job.create({
      data: {
        jobNo: `J2-${suffix}`,
        bookingId: bkg2.id,
        customerId: customer.id,
        mode: 'ROAD',
        currencyId: currency.id,
        exchangeRateSnapshot: 1,
        budgetRevenueTotal: 100,
        budgetCostTotal: 50,
      },
    });
    job1Id = job1.id;
    job2Id = job2.id;
  });

  afterAll(async () => {
    if (prisma) {
      const jobIds = [job1Id, job2Id].filter(Boolean);
      if (jobIds.length > 0) {
        await prisma.jobDocumentWaiverLog.deleteMany({
          where: { checklistItem: { jobId: { in: jobIds } } },
        });
        await prisma.jobDocumentChecklist.deleteMany({
          where: { jobId: { in: jobIds } },
        });
        const docs = await prisma.document.findMany({
          where: { jobId: { in: jobIds } },
          select: { id: true },
        });
        const docIds = docs.map((d) => d.id);
        if (docIds.length > 0) {
          await prisma.document.updateMany({
            where: { id: { in: docIds } },
            data: { currentVersionId: null },
          });
          await prisma.documentVersion.deleteMany({
            where: { documentId: { in: docIds } },
          });
          await prisma.document.deleteMany({
            where: { id: { in: docIds } },
          });
        }
        await prisma.job.deleteMany({ where: { id: { in: jobIds } } });
      }
      if (createdRuleIds.length > 0) {
        await prisma.documentChecklistRule.deleteMany({
          where: { id: { in: createdRuleIds } },
        });
      }
      if (customerId) {
        await prisma.booking.deleteMany({ where: { customerId } });
        await prisma.quotationVersion.deleteMany({
          where: { quotation: { customerId } },
        });
        await prisma.quotation.deleteMany({ where: { customerId } });
        await prisma.salesEnquiry.deleteMany({ where: { customerId } });
        await prisma.customer.deleteMany({ where: { id: customerId } });
      }
      if (currencyId) {
        await prisma.currency.deleteMany({ where: { id: currencyId } });
      }
      if (portId) {
        await prisma.port.deleteMany({ where: { id: portId } });
      }
      if (countryId) {
        await prisma.country.deleteMany({ where: { id: countryId } });
      }
      const userIds = [requesterId, approver1Id, approver2Id].filter(Boolean);
      if (userIds.length > 0) {
        await prisma.auditLog.deleteMany({ where: { userId: { in: userIds } } });
        await prisma.user.deleteMany({ where: { id: { in: userIds } } });
      }
      await prisma.$disconnect();
    }
    if (tempStorageRoot) {
      await rm(tempStorageRoot, { recursive: true, force: true });
    }
  });

  it('handles rule matching, mandatory-wins, live document satisfaction, waiver history, and concurrent approvals', async () => {
    const suffix = randomUUID().slice(0, 6).toUpperCase();
    const r1 = await checklistsService.createRule(
      {
        code: `G_BOL_${suffix}`,
        name: 'Country BOL Mandatory',
        documentType: 'BILL_OF_LADING',
        mode: 'SEA',
        destinationCountryId: countryId,
        isMandatory: true,
        allowWaiver: false,
      },
      requesterId,
    );
    const r2 = await checklistsService.createRule(
      {
        code: `P_BOL_OPT_${suffix}`,
        name: 'Port BOL Optional Override Attempt',
        documentType: 'BILL_OF_LADING',
        mode: 'SEA',
        destinationCountryId: countryId,
        destinationPortId: portId,
        isMandatory: false,
        allowWaiver: true,
      },
      requesterId,
    );
    const r3 = await checklistsService.createRule(
      {
        code: `C_COO_${suffix}`,
        name: 'Country COO Waivable',
        documentType: 'CERTIFICATE_OF_ORIGIN',
        mode: 'SEA',
        destinationCountryId: countryId,
        isMandatory: true,
        allowWaiver: true,
      },
      requesterId,
    );
    createdRuleIds.push(r1.id, r2.id, r3.id);

    const firstGen = await checklistsService.generateJobChecklist(job1Id, requesterId);
    expect(firstGen.isReadyForClosure).toBe(false);
    expect(firstGen.items).toHaveLength(2);

    // Idempotent re-generation
    const secondGen = await checklistsService.generateJobChecklist(job1Id, requesterId);
    expect(secondGen.items).toHaveLength(2);

    const bolItem = secondGen.items.find((i) => i.documentType === 'BILL_OF_LADING')!;
    const cooItem = secondGen.items.find((i) => i.documentType === 'CERTIFICATE_OF_ORIGIN')!;
    expect(bolItem.isMandatory).toBe(true);
    expect(bolItem.allowWaiver).toBe(false);

    // Prohibited waiver on mandatory allowWaiver=false item:
    // requestWaiver & approveWaiver both fail, create zero waiver/audit logs, and keep item unsatisfied
    const auditBeforeProhibited = await prisma.auditLog.count({
      where: { module: 'DOCUMENT_CHECKLISTS' },
    });
    await expect(
      checklistsService.requestWaiver(
        job1Id,
        bolItem.id,
        { reason: 'Attempt prohibited waiver' },
        requesterId,
      ),
    ).rejects.toThrow(ConflictException);
    await expect(
      checklistsService.approveWaiver(
        job1Id,
        bolItem.id,
        { decisionReason: 'Attempt prohibited approval' },
        approver1Id,
      ),
    ).rejects.toThrow(ConflictException);
    expect(await checklistsService.listWaiverLogs(job1Id, bolItem.id)).toHaveLength(0);
    expect(await prisma.auditLog.count({ where: { module: 'DOCUMENT_CHECKLISTS' } })).toBe(
      auditBeforeProhibited,
    );
    const stillUnsatisfied = await checklistsService.getJobChecklist(job1Id);
    expect(stillUnsatisfied.isReadyForClosure).toBe(false);
    expect(stillUnsatisfied.items.find((i) => i.id === bolItem.id)?.isLiveSatisfied).toBe(false);

    // Upload + verify BOL -> live satisfied
    const pdf = {
      originalname: 'bol.pdf',
      mimetype: 'application/pdf',
      size: 12,
      buffer: Buffer.from('%PDF-1.4 bol'),
    };
    const uploadedBol = await documentsService.uploadDocument(
      job1Id,
      { documentType: 'BILL_OF_LADING', title: 'BOL' },
      pdf,
      requesterId,
    );
    await documentsService.verifyVersion(
      job1Id,
      uploadedBol.id,
      uploadedBol.currentVersionId!,
      approver1Id,
    );

    // Waiver round 1: request -> reject
    await checklistsService.requestWaiver(job1Id, cooItem.id, { reason: 'Round 1' }, requesterId);
    await expect(
      checklistsService.approveWaiver(job1Id, cooItem.id, { decisionReason: 'Self' }, requesterId),
    ).rejects.toThrow(ForbiddenException);

    await checklistsService.rejectWaiver(
      job1Id,
      cooItem.id,
      { decisionReason: 'Need customs confirmation' },
      approver1Id,
    );

    // Waiver round 2: re-request -> concurrent approvals -> exactly 1 succeeds
    await checklistsService.requestWaiver(
      job1Id,
      cooItem.id,
      { reason: 'Customs confirmed' },
      requesterId,
    );

    const decisions = await Promise.allSettled([
      checklistsService.approveWaiver(
        job1Id,
        cooItem.id,
        { decisionReason: 'Approved by 1' },
        approver1Id,
      ),
      checklistsService.approveWaiver(
        job1Id,
        cooItem.id,
        { decisionReason: 'Approved by 2' },
        approver2Id,
      ),
    ]);
    const fulfilled = decisions.filter((d) => d.status === 'fulfilled');
    const rejected = decisions.filter((d) => d.status === 'rejected');
    expect(fulfilled).toHaveLength(1);
    expect(rejected).toHaveLength(1);
    expect((rejected[0] as PromiseRejectedResult).reason).toBeInstanceOf(ConflictException);

    const logs = await checklistsService.listWaiverLogs(job1Id, cooItem.id);
    expect(logs.map((l) => l.action)).toEqual(['REQUESTED', 'REJECTED', 'REQUESTED', 'APPROVED']);

    // Job1 is now ready for closure
    const readyReport = await checklistsService.getJobChecklist(job1Id);
    expect(readyReport.isReadyForClosure).toBe(true);

    // Cross-Job protection
    await expect(checklistsService.listWaiverLogs(job2Id, cooItem.id)).rejects.toThrow(
      NotFoundException,
    );
  });

  it('still rejects genuine duplicate active checklist rule scopes via uq_document_checklist_rules_active_scope', async () => {
    const suffix = randomUUID().slice(0, 6).toUpperCase();
    const first = await checklistsService.createRule(
      {
        code: `DUP1_${suffix}`,
        name: 'Unique Packing List Rule',
        documentType: 'PACKING_LIST',
        mode: 'SEA',
        destinationCountryId: countryId,
        destinationPortId: portId,
        isMandatory: true,
        allowWaiver: false,
      },
      requesterId,
    );
    createdRuleIds.push(first.id);

    await expect(
      checklistsService.createRule(
        {
          code: `DUP2_${suffix}`,
          name: 'Duplicate Scope Rule',
          documentType: 'PACKING_LIST',
          mode: 'SEA',
          destinationCountryId: countryId,
          destinationPortId: portId,
          isMandatory: false,
          allowWaiver: true,
        },
        requesterId,
      ),
    ).rejects.toThrow(ConflictException);
  });

  it('validates active/missing Port on createRule/updateRule and serializes with Port deactivation via pg_stat_activity', async () => {
    const suffix = randomUUID().slice(0, 6).toUpperCase();
    const prisma2 = new PrismaClient({ datasources: { db: { url: testDbUrl } } });
    await prisma2.$connect();
    const checklistsService2 = new DocumentChecklistsService(
      prisma2 as unknown as PrismaService,
    );

    const testPort = await prisma.port.create({
      data: {
        code: `DC_${suffix}`,
        name: `Checklist Port ${suffix}`,
        portType: 'SEA',
        countryId,
        isActive: true,
      },
    });
    const localRuleIds: string[] = [];

    try {
      // Missing Port -> BadRequestException
      await expect(
        checklistsService.createRule(
          {
            code: `MISS_${suffix}`,
            name: 'Missing Port Rule',
            documentType: 'CUSTOMS_DECLARATION',
            destinationPortId: randomUUID(),
          },
          requesterId,
        ),
      ).rejects.toThrow(BadRequestException);

      // Active Port -> succeeds
      const created = await checklistsService.createRule(
        {
          code: `ACT_${suffix}`,
          name: 'Active Port Rule',
          documentType: 'CUSTOMS_DECLARATION',
          destinationPortId: testPort.id,
          isActive: false,
        },
        requesterId,
      );
      localRuleIds.push(created.id);

      // Concurrent Port FOR UPDATE (deactivating) blocks createRule (FOR SHARE on ports)
      let releaseHolder1: (() => void) | undefined;
      let sawLock1 = false;
      let createSettled = false;

      const holderReady1 = new Promise<void>((resolve) => {
        const waitHold = new Promise<void>((res) => {
          releaseHolder1 = res;
        });
        prisma
          .$transaction(async (tx) => {
            await tx.$queryRaw`
              SELECT id FROM ports WHERE id = ${testPort.id}::uuid FOR UPDATE
            `;
            resolve();
            await waitHold;
            await tx.port.update({
              where: { id: testPort.id },
              data: { isActive: false },
            });
          })
          .catch(() => {});
      });

      let blockedCreate!: Promise<unknown>;
      try {
        await holderReady1;
        blockedCreate = checklistsService2
          .createRule(
            {
              code: `RACE1_${suffix}`,
              name: 'Blocked By Port Deact',
              documentType: 'INSURANCE_CERT',
              destinationPortId: testPort.id,
            },
            requesterId,
          )
          .finally(() => {
            createSettled = true;
          });

        for (let i = 0; i < 40; i += 1) {
          const waits = await prisma.$queryRaw<Array<{ pid: number }>>`
            SELECT pid
            FROM pg_stat_activity
            WHERE datname = current_database()
              AND wait_event_type = 'Lock'
              AND state = 'active'
              AND query ILIKE '%FROM ports%'
              AND pid <> pg_backend_pid()
          `;
          if (waits.length > 0) {
            sawLock1 = true;
            break;
          }
          await new Promise((r) => setTimeout(r, 25));
        }
        expect(sawLock1).toBe(true);
        expect(createSettled).toBe(false);
      } finally {
        releaseHolder1?.();
      }

      await expect(blockedCreate).rejects.toThrow(ConflictException);

      // Activating an existing rule referencing the now-inactive Port also fails with ConflictException
      await expect(
        checklistsService.updateRule(created.id, { isActive: true }, requesterId),
      ).rejects.toThrow(ConflictException);

      // Re-activate port and prove concurrent Port FOR UPDATE blocks updateRule({ isActive: true })
      await prisma.port.update({
        where: { id: testPort.id },
        data: { isActive: true },
      });

      let releaseHolder2: (() => void) | undefined;
      let sawLock2 = false;
      let updateSettled = false;

      const holderReady2 = new Promise<void>((resolve) => {
        const waitHold = new Promise<void>((res) => {
          releaseHolder2 = res;
        });
        prisma
          .$transaction(async (tx) => {
            await tx.$queryRaw`
              SELECT id FROM ports WHERE id = ${testPort.id}::uuid FOR UPDATE
            `;
            resolve();
            await waitHold;
            await tx.port.update({
              where: { id: testPort.id },
              data: { isActive: false },
            });
          })
          .catch(() => {});
      });

      let blockedUpdate!: Promise<unknown>;
      try {
        await holderReady2;
        blockedUpdate = checklistsService2
          .updateRule(created.id, { isActive: true }, requesterId)
          .finally(() => {
            updateSettled = true;
          });

        for (let i = 0; i < 40; i += 1) {
          const waits = await prisma.$queryRaw<Array<{ pid: number }>>`
            SELECT pid
            FROM pg_stat_activity
            WHERE datname = current_database()
              AND wait_event_type = 'Lock'
              AND state = 'active'
              AND query ILIKE '%FROM ports%'
              AND pid <> pg_backend_pid()
          `;
          if (waits.length > 0) {
            sawLock2 = true;
            break;
          }
          await new Promise((r) => setTimeout(r, 25));
        }
        expect(sawLock2).toBe(true);
        expect(updateSettled).toBe(false);
      } finally {
        releaseHolder2?.();
      }

      await expect(blockedUpdate).rejects.toThrow(ConflictException);
    } finally {
      await prisma.auditLog.deleteMany({
        where: {
          module: 'DOCUMENT_CHECKLISTS',
          description: { contains: `ACT_${suffix}` },
        },
      });
      if (localRuleIds.length > 0) {
        await prisma.documentChecklistRule.deleteMany({
          where: { id: { in: localRuleIds } },
        });
      }
      await prisma.port.delete({ where: { id: testPort.id } });
      await prisma2.$disconnect();
    }
  });

  it('locks Port FOR SHARE when updating active rule without isActive, detects concurrent rule is_active drift, and rolls back on AuditLog failure', async () => {
    const suffix = randomUUID().slice(0, 6).toUpperCase();
    const prisma2 = new PrismaClient({ datasources: { db: { url: testDbUrl } } });
    const prisma3 = new PrismaClient({ datasources: { db: { url: testDbUrl } } });
    await prisma2.$connect();
    await prisma3.$connect();

    const checklistsService2 = new DocumentChecklistsService(
      prisma2 as unknown as PrismaService,
    );
    const portsService3 = new PortsService(prisma3 as unknown as PrismaService);

    const testPort = await prisma.port.create({
      data: {
        code: `DCU_${suffix}`,
        name: `Checklist Update Port ${suffix}`,
        portType: 'SEA',
        countryId,
        isActive: true,
      },
    });
    const localRuleIds: string[] = [];

    try {
      const activeRule = await checklistsService.createRule(
        {
          code: `ACTU_${suffix}`,
          name: 'Active Rule For Update',
          documentType: 'CERTIFICATE_OF_ORIGIN',
          destinationCountryId: countryId,
          destinationPortId: testPort.id,
          isActive: true,
        },
        requesterId,
      );
      localRuleIds.push(activeRule.id);

      // 1. Hold Rule FOR UPDATE on conn1 so conn2 updateRule({ name }) acquires Port FOR SHARE and blocks on Rule;
      //    conn3 PortsService.deactivatePort blocks waiting on Port FOR UPDATE (proving conn2 holds Port FOR SHARE!).
      let releaseRuleHolder: (() => void) | undefined;
      let sawRuleLock = false;
      let sawPortLock = false;
      let updateSettled = false;
      let deactSettled = false;

      const ruleHolderReady = new Promise<void>((resolve) => {
        const waitHold = new Promise<void>((res) => {
          releaseRuleHolder = res;
        });
        prisma
          .$transaction(async (tx) => {
            await tx.$queryRaw`
              SELECT id FROM document_checklist_rules WHERE id = ${activeRule.id}::uuid FOR UPDATE
            `;
            resolve();
            await waitHold;
          })
          .catch(() => {});
      });

      let blockedUpdate!: Promise<unknown>;
      let blockedPortDeact!: Promise<unknown>;
      try {
        await ruleHolderReady;
        blockedUpdate = checklistsService2
          .updateRule(activeRule.id, { name: 'Updated Without Flag' }, requesterId)
          .finally(() => {
            updateSettled = true;
          });

        for (let i = 0; i < 40; i += 1) {
          const waits = await prisma.$queryRaw<Array<{ pid: number }>>`
            SELECT pid
            FROM pg_stat_activity
            WHERE datname = current_database()
              AND wait_event_type = 'Lock'
              AND state = 'active'
              AND query ILIKE '%FROM document_checklist_rules%'
              AND pid <> pg_backend_pid()
          `;
          if (waits.length > 0) {
            sawRuleLock = true;
            break;
          }
          await new Promise((r) => setTimeout(r, 25));
        }
        expect(sawRuleLock).toBe(true);
        expect(updateSettled).toBe(false);

        // Now start PortsService.deactivatePort on conn3 -> must wait for conn2's Port FOR SHARE lock!
        blockedPortDeact = portsService3
          .deactivatePort(testPort.id, requesterId)
          .finally(() => {
            deactSettled = true;
          });

        for (let i = 0; i < 40; i += 1) {
          const waits = await prisma.$queryRaw<Array<{ pid: number }>>`
            SELECT pid
            FROM pg_stat_activity
            WHERE datname = current_database()
              AND wait_event_type = 'Lock'
              AND state = 'active'
              AND query ILIKE '%FROM ports%'
              AND pid <> pg_backend_pid()
          `;
          if (waits.length > 0) {
            sawPortLock = true;
            break;
          }
          await new Promise((r) => setTimeout(r, 25));
        }
        expect(sawPortLock).toBe(true);
        expect(deactSettled).toBe(false);
      } finally {
        releaseRuleHolder?.();
      }

      await blockedUpdate;
      await expect(blockedPortDeact).rejects.toThrow(ConflictException);

      const persistedRule = await prisma.documentChecklistRule.findUniqueOrThrow({
        where: { id: activeRule.id },
      });
      const persistedPort = await prisma.port.findUniqueOrThrow({
        where: { id: testPort.id },
      });
      expect(persistedRule.name).toBe('Updated Without Flag');
      expect(persistedPort.isActive).toBe(true);

      // 2. Concurrent rule is_active drift between pre-read and FOR UPDATE -> ConflictException
      //    Hold Port FOR UPDATE on conn1 while conn2 starts updateRule (pre-reads activeRule.isActive = true, then blocks on Port FOR SHARE).
      //    Conn1 flips activeRule.is_active = false and commits; conn2 resumes and detects drift!
      let releaseDriftHolder: (() => void) | undefined;
      let sawDriftLock = false;

      const driftHolderReady = new Promise<void>((resolve) => {
        const waitHold = new Promise<void>((res) => {
          releaseDriftHolder = res;
        });
        prisma
          .$transaction(async (tx) => {
            await tx.$queryRaw`
              SELECT id FROM ports WHERE id = ${testPort.id}::uuid FOR UPDATE
            `;
            resolve();
            await waitHold;
            await tx.documentChecklistRule.update({
              where: { id: activeRule.id },
              data: { isActive: false },
            });
          })
          .catch(() => {});
      });

      let driftUpdate!: Promise<unknown>;
      try {
        await driftHolderReady;
        driftUpdate = checklistsService2.updateRule(
          activeRule.id,
          { name: 'Should Detect Drift' },
          requesterId,
        );

        for (let i = 0; i < 40; i += 1) {
          const waits = await prisma.$queryRaw<Array<{ pid: number }>>`
            SELECT pid
            FROM pg_stat_activity
            WHERE datname = current_database()
              AND wait_event_type = 'Lock'
              AND state = 'active'
              AND query ILIKE '%FROM ports%'
              AND pid <> pg_backend_pid()
          `;
          if (waits.length > 0) {
            sawDriftLock = true;
            break;
          }
          await new Promise((r) => setTimeout(r, 25));
        }
        expect(sawDriftLock).toBe(true);
      } finally {
        releaseDriftHolder?.();
      }

      await expect(driftUpdate).rejects.toThrow(ConflictException);
      const afterDrift = await prisma.documentChecklistRule.findUniqueOrThrow({
        where: { id: activeRule.id },
      });
      expect(afterDrift.name).toBe('Updated Without Flag');
      expect(afterDrift.isActive).toBe(false);

      // 3. AuditLog failure during createRule rolls back checklist rule insertion
      const createFn = `fn_test_dc_create_audit_${suffix.toLowerCase()}`;
      const createTrg = `trg_test_dc_create_audit_${suffix.toLowerCase()}`;
      const rollbackCreateCode = `RB_CR_${suffix}`;
      try {
        await prisma.$executeRawUnsafe(`
          CREATE OR REPLACE FUNCTION "${createFn}"()
          RETURNS TRIGGER LANGUAGE plpgsql AS $$
          BEGIN
            RAISE EXCEPTION 'Simulated audit failure' USING ERRCODE = 'P0001';
          END; $$;
        `);
        await prisma.$executeRawUnsafe(`
          CREATE TRIGGER "${createTrg}"
          BEFORE INSERT ON "audit_logs"
          FOR EACH ROW
          WHEN (NEW."user_id" = '${requesterId}'::uuid AND NEW."action" = 'CHECKLIST_RULE_CREATED')
          EXECUTE FUNCTION "${createFn}"();
        `);

        await expect(
          checklistsService.createRule(
            {
              code: rollbackCreateCode,
              name: 'Should Roll Back Create',
              documentType: 'BILL_OF_LADING',
              destinationPortId: testPort.id,
            },
            requesterId,
          ),
        ).rejects.toThrow();

        const createdAfterFail = await prisma.documentChecklistRule.findUnique({
          where: { code: rollbackCreateCode },
        });
        expect(createdAfterFail).toBeNull();
      } finally {
        await prisma.$executeRawUnsafe(
          `DROP TRIGGER IF EXISTS "${createTrg}" ON "audit_logs";`,
        );
        await prisma.$executeRawUnsafe(`DROP FUNCTION IF EXISTS "${createFn}"();`);
      }

      // 4. AuditLog failure during updateRule rolls back checklist rule update
      const updateFn = `fn_test_dc_update_audit_${suffix.toLowerCase()}`;
      const updateTrg = `trg_test_dc_update_audit_${suffix.toLowerCase()}`;
      try {
        await prisma.$executeRawUnsafe(`
          CREATE OR REPLACE FUNCTION "${updateFn}"()
          RETURNS TRIGGER LANGUAGE plpgsql AS $$
          BEGIN
            RAISE EXCEPTION 'Simulated audit failure' USING ERRCODE = 'P0001';
          END; $$;
        `);
        await prisma.$executeRawUnsafe(`
          CREATE TRIGGER "${updateTrg}"
          BEFORE INSERT ON "audit_logs"
          FOR EACH ROW
          WHEN (NEW."user_id" = '${requesterId}'::uuid AND NEW."action" = 'CHECKLIST_RULE_UPDATED')
          EXECUTE FUNCTION "${updateFn}"();
        `);

        await expect(
          checklistsService.updateRule(
            activeRule.id,
            { name: 'Should Roll Back Update' },
            requesterId,
          ),
        ).rejects.toThrow();

        const ruleAfterFail = await prisma.documentChecklistRule.findUniqueOrThrow({
          where: { id: activeRule.id },
        });
        expect(ruleAfterFail.name).toBe('Updated Without Flag');
      } finally {
        await prisma.$executeRawUnsafe(
          `DROP TRIGGER IF EXISTS "${updateTrg}" ON "audit_logs";`,
        );
        await prisma.$executeRawUnsafe(`DROP FUNCTION IF EXISTS "${updateFn}"();`);
      }
    } finally {
      await prisma.auditLog.deleteMany({
        where: {
          module: 'DOCUMENT_CHECKLISTS',
          description: { contains: `ACTU_${suffix}` },
        },
      });
      if (localRuleIds.length > 0) {
        await prisma.documentChecklistRule.deleteMany({
          where: { id: { in: localRuleIds } },
        });
      }
      await prisma.port.delete({ where: { id: testPort.id } });
      await prisma2.$disconnect();
      await prisma3.$disconnect();
    }
  });
});
