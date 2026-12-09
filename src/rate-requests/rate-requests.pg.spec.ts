import {
  BadRequestException,
  ConflictException,
  UnprocessableEntityException,
} from '@nestjs/common';
import {
  ChargeCategory,
  EnquiryStatus,
  NotificationChannel,
  NotificationDeliveryStatus,
  PortType,
  PrismaClient,
  RateRequestStatus,
  TransportMode,
} from '@prisma/client';
import { randomUUID } from 'node:crypto';
import { vi } from 'vitest';
import { AgentsService } from '../agents/agents.service.js';
import { PrismaService } from '../database/prisma.service.js';
import { EnquiriesService } from '../enquiries/enquiries.service.js';
import type { EmailProvider } from '../notifications/email-provider.interface.js';
import { VendorsService } from '../vendors/vendors.service.js';
import {
  RATE_REQUEST_SEND_EVENT,
  RateRequestsService,
} from './rate-requests.service.js';

const testDbUrl = process.env.TEST_DATABASE_URL;

describe.skipIf(!testDbUrl)('RateRequests PostgreSQL Integration', () => {
  let prisma: PrismaClient;
  let prisma2: PrismaClient;
  let prisma3: PrismaClient;
  let emailProviderMock: { sendEmail: ReturnType<typeof vi.fn> };
  let service: RateRequestsService;
  let service2: RateRequestsService;
  let enquiriesService: EnquiriesService;
  let vendorsService: VendorsService;
  let agentsService: AgentsService;

  const runSuffix = randomUUID().slice(0, 6).toUpperCase();
  const testStartTime = new Date();
  let actorId: string;
  let countryId: string;
  let activePortId: string;
  let inactivePortId: string;
  let activeChargeCodeId: string;
  let inactiveChargeCodeId: string;
  let activeContainerTypeId: string;
  let inactiveContainerTypeId: string;
  let activeCurrencyId: string;
  let customerId: string;

  const createdEnquiryIds: string[] = [];
  const createdRateRequestIds: string[] = [];
  const createdVendorIds: string[] = [];
  const createdAgentIds: string[] = [];
  const createdPortIds: string[] = [];
  const createdChargeCodeIds: string[] = [];
  const createdContainerTypeIds: string[] = [];
  const createdTemplateIds: string[] = [];
  const createdCustomerIds: string[] = [];

  beforeAll(async () => {
    prisma = new PrismaClient();
    prisma2 = new PrismaClient();
    prisma3 = new PrismaClient();
    await prisma.$connect();
    await prisma2.$connect();
    await prisma3.$connect();

    emailProviderMock = {
      sendEmail: vi.fn().mockResolvedValue({
        status: 'ACCEPTED_BY_SMTP',
        providerMessageId: 'smtp-ok',
      }),
    };

    service = new RateRequestsService(
      prisma as unknown as PrismaService,
      emailProviderMock as unknown as EmailProvider,
    );
    service2 = new RateRequestsService(
      prisma2 as unknown as PrismaService,
      emailProviderMock as unknown as EmailProvider,
    );
    enquiriesService = new EnquiriesService(prisma as unknown as PrismaService);
    vendorsService = new VendorsService(prisma as unknown as PrismaService);
    agentsService = new AgentsService(prisma as unknown as PrismaService);

    const admin = await prisma.user.findFirstOrThrow({
      where: { isActive: true },
      orderBy: { createdAt: 'asc' },
    });
    actorId = admin.id;

    const country = await prisma.country.findFirstOrThrow({
      where: { isActive: true },
    });
    countryId = country.id;

    const curr = await prisma.currency.findFirstOrThrow({
      where: { isActive: true },
    });
    activeCurrencyId = curr.id;

    const cust = await prisma.customer.create({
      data: {
        code: `RRCUST-${runSuffix}`,
        name: `RR Customer ${runSuffix}`,
        isActive: true,
      },
    });
    customerId = cust.id;
    createdCustomerIds.push(cust.id);

    const p1 = await prisma.port.create({
      data: {
        code: `RRP1-${runSuffix}`,
        name: `RR Port 1 ${runSuffix}`,
        portType: PortType.SEA,
        countryId,
        isActive: true,
      },
    });
    activePortId = p1.id;
    createdPortIds.push(p1.id);

    const p2 = await prisma.port.create({
      data: {
        code: `RRP2-${runSuffix}`,
        name: `RR Port 2 ${runSuffix}`,
        portType: PortType.SEA,
        countryId,
        isActive: false,
      },
    });
    inactivePortId = p2.id;
    createdPortIds.push(p2.id);

    const cc1 = await prisma.chargeCode.create({
      data: {
        code: `RRCC1-${runSuffix}`,
        name: `RR Charge 1 ${runSuffix}`,
        category: ChargeCategory.FREIGHT,
        isActive: true,
      },
    });
    activeChargeCodeId = cc1.id;
    createdChargeCodeIds.push(cc1.id);

    const cc2 = await prisma.chargeCode.create({
      data: {
        code: `RRCC2-${runSuffix}`,
        name: `RR Charge 2 ${runSuffix}`,
        category: ChargeCategory.FREIGHT,
        isActive: false,
      },
    });
    inactiveChargeCodeId = cc2.id;
    createdChargeCodeIds.push(cc2.id);

    const ct1 = await prisma.containerType.create({
      data: {
        code: `RRCT1-${runSuffix}`,
        name: `RR Container 1 ${runSuffix}`,
        lengthFeet: 40,
        isActive: true,
      },
    });
    activeContainerTypeId = ct1.id;
    createdContainerTypeIds.push(ct1.id);

    const ct2 = await prisma.containerType.create({
      data: {
        code: `RRCT2-${runSuffix}`,
        name: `RR Container 2 ${runSuffix}`,
        lengthFeet: 20,
        isActive: false,
      },
    });
    inactiveContainerTypeId = ct2.id;
    createdContainerTypeIds.push(ct2.id);
  });

  afterAll(async () => {
    await prisma.vendorRateResponseLine.deleteMany({
      where: {
        rateResponse: {
          recipient: { rateRequestId: { in: createdRateRequestIds } },
        },
      },
    });
    await prisma.vendorRateResponse.deleteMany({
      where: {
        recipient: { rateRequestId: { in: createdRateRequestIds } },
      },
    });
    if (createdRateRequestIds.length > 0) {
      await prisma.vendorRateRequestEmailLog.deleteMany({
        where: { rateRequestId: { in: createdRateRequestIds } },
      });
      await prisma.vendorRateRequestRecipient.deleteMany({
        where: { rateRequestId: { in: createdRateRequestIds } },
      });
      await prisma.vendorRateRequestItem.deleteMany({
        where: { rateRequestId: { in: createdRateRequestIds } },
      });
      await prisma.vendorRateRequest.deleteMany({
        where: { id: { in: createdRateRequestIds } },
      });
    }
    if (createdEnquiryIds.length > 0) {
      await prisma.salesEnquiry.deleteMany({
        where: { id: { in: createdEnquiryIds } },
      });
    }
    if (createdVendorIds.length > 0) {
      await prisma.vendor.deleteMany({
        where: { id: { in: createdVendorIds } },
      });
    }
    if (createdAgentIds.length > 0) {
      await prisma.agentEmail.deleteMany({
        where: { agentId: { in: createdAgentIds } },
      });
      await prisma.agent.deleteMany({
        where: { id: { in: createdAgentIds } },
      });
    }
    if (createdTemplateIds.length > 0) {
      await prisma.notificationTemplate.deleteMany({
        where: { id: { in: createdTemplateIds } },
      });
    }
    if (createdCustomerIds.length > 0) {
      await prisma.customer.deleteMany({
        where: { id: { in: createdCustomerIds } },
      });
    }
    if (createdPortIds.length > 0) {
      await prisma.port.deleteMany({ where: { id: { in: createdPortIds } } });
    }
    if (createdChargeCodeIds.length > 0) {
      await prisma.chargeCode.deleteMany({
        where: { id: { in: createdChargeCodeIds } },
      });
    }
    if (createdContainerTypeIds.length > 0) {
      await prisma.containerType.deleteMany({
        where: { id: { in: createdContainerTypeIds } },
      });
    }
    await prisma.auditLog.deleteMany({
      where: {
        module: { in: ['RATE_REQUESTS', 'ENQUIRIES', 'VENDORS', 'AGENTS'] },
        createdAt: { gte: testStartTime },
        description: { contains: runSuffix },
      },
    });
    await prisma.$disconnect();
    await prisma2.$disconnect();
    await prisma3.$disconnect();
  });

  async function createOpenEnquiry(tag = randomUUID().slice(0, 4)) {
    const enq = await prisma.salesEnquiry.create({
      data: {
        enquiryNo: `RRENQ-${runSuffix}-${tag}`,
        customerId,
        mode: TransportMode.SEA,
        status: EnquiryStatus.OPEN,
      },
    });
    createdEnquiryIds.push(enq.id);
    return enq;
  }

  async function createVendor(active = true, tag = randomUUID().slice(0, 4)) {
    const v = await prisma.vendor.create({
      data: {
        code: `RRV-${runSuffix}-${tag}`,
        name: `RR Vendor ${runSuffix} ${tag}`,
        email: `vendor-${tag.toLowerCase()}@example.com`,
        isActive: active,
      },
    });
    createdVendorIds.push(v.id);
    return v;
  }

  async function createAgentWithEmail(
    active = true,
    emailActive = true,
    tag = randomUUID().slice(0, 4),
  ) {
    const email = `agent-${tag.toLowerCase()}@example.com`;
    const a = await prisma.agent.create({
      data: {
        code: `RRA-${runSuffix}-${tag}`,
        name: `RR Agent ${runSuffix} ${tag}`,
        isActive: active,
        emails: {
          create: {
            email,
            isPrimary: true,
            isActive: emailActive,
          },
        },
      },
    });
    createdAgentIds.push(a.id);
    return { agent: a, email };
  }

  async function ensureTemplate(isActive = true) {
    const tpl = await prisma.notificationTemplate.create({
      data: {
        code: `RR_TPL_${runSuffix}_${randomUUID().slice(0, 4)}`,
        eventType: RATE_REQUEST_SEND_EVENT,
        channel: NotificationChannel.EMAIL,
        subjectTemplate: 'Rate Request {{requestNo}} ({{enquiryNo}})',
        bodyTemplate: 'Hello {{recipientName}},\n{{itemsSummary}}',
        isActive,
      },
    });
    createdTemplateIds.push(tpl.id);
    return tpl;
  }

  it('supports draft CRUD, master validation, duplicate rejection, missing template handling, and AuditLog rollback', async () => {
    const enq = await createOpenEnquiry('CRUD');
    const vendor = await createVendor(true, 'V1');
    const inactiveVendor = await createVendor(false, 'VIN');
    const { agent, email: agentEmail } = await createAgentWithEmail(true, true, 'A1');
    const { agent: inactiveEmailAgent, email: badAgentEmail } =
      await createAgentWithEmail(true, false, 'AEIN');

    // Inactive master references rejected
    await expect(
      service.createRateRequest(
        {
          requestNo: `RR-BAD-P-${runSuffix}`,
          enquiryId: enq.id,
          mode: TransportMode.SEA,
          originPortId: inactivePortId,
        },
        actorId,
      ),
    ).rejects.toThrow(UnprocessableEntityException);

    await expect(
      service.createRateRequest(
        {
          requestNo: `RR-BAD-CC-${runSuffix}`,
          enquiryId: enq.id,
          mode: TransportMode.SEA,
          items: [{ lineNo: 1, chargeCodeId: inactiveChargeCodeId }],
        },
        actorId,
      ),
    ).rejects.toThrow(UnprocessableEntityException);

    await expect(
      service.createRateRequest(
        {
          requestNo: `RR-BAD-CT-${runSuffix}`,
          enquiryId: enq.id,
          mode: TransportMode.SEA,
          items: [
            {
              lineNo: 1,
              chargeCodeId: activeChargeCodeId,
              containerTypeId: inactiveContainerTypeId,
            },
          ],
        },
        actorId,
      ),
    ).rejects.toThrow(UnprocessableEntityException);

    await expect(
      service.createRateRequest(
        {
          requestNo: `RR-BAD-V-${runSuffix}`,
          enquiryId: enq.id,
          mode: TransportMode.SEA,
          recipients: [{ vendorId: inactiveVendor.id, recipientEmail: 'a@b.com' }],
        },
        actorId,
      ),
    ).rejects.toThrow(UnprocessableEntityException);

    await expect(
      service.createRateRequest(
        {
          requestNo: `RR-BAD-AE-${runSuffix}`,
          enquiryId: enq.id,
          mode: TransportMode.SEA,
          recipients: [{ agentId: inactiveEmailAgent.id, recipientEmail: badAgentEmail }],
        },
        actorId,
      ),
    ).rejects.toThrow(UnprocessableEntityException);

    await expect(
      service.createRateRequest(
        {
          requestNo: `RR-BAD-XOR-${runSuffix}`,
          enquiryId: enq.id,
          mode: TransportMode.SEA,
          recipients: [
            {
              vendorId: vendor.id,
              agentId: agent.id,
              recipientEmail: 'both@example.com',
            },
          ],
        },
        actorId,
      ),
    ).rejects.toThrow(BadRequestException);

    // Create valid empty draft, then update with items & recipients
    const draft = await service.createRateRequest(
      {
        requestNo: `rr-crud-${runSuffix}`,
        enquiryId: enq.id,
        mode: TransportMode.SEA,
        originPortId: activePortId,
        notes: `Draft ${runSuffix}`,
      },
      actorId,
    );
    createdRateRequestIds.push(draft.id);
    expect(draft.requestNo).toBe(`RR-CRUD-${runSuffix}`);
    expect(draft.status).toBe(RateRequestStatus.DRAFT);

    // Duplicate requestNo rejected with 409
    await expect(
      service.createRateRequest(
        {
          requestNo: `RR-CRUD-${runSuffix}`,
          enquiryId: enq.id,
          mode: TransportMode.AIR,
        },
        actorId,
      ),
    ).rejects.toThrow(ConflictException);

    // Send with no items/recipients -> 422
    await expect(service.sendRateRequest(draft.id, actorId)).rejects.toThrow(
      UnprocessableEntityException,
    );

    // Update draft with items, both Vendor and Agent recipients, and explicit null clearing on notes
    const updated = await service.updateRateRequest(
      draft.id,
      {
        notes: null,
        items: [
          {
            lineNo: 1,
            chargeCodeId: activeChargeCodeId,
            containerTypeId: activeContainerTypeId,
            quantity: 2,
            description: '40HC Ocean Freight',
          },
        ],
        recipients: [
          { vendorId: vendor.id, recipientEmail: vendor.email! },
          { agentId: agent.id, recipientEmail: agentEmail },
        ],
      },
      actorId,
    );
    expect(updated.notes).toBeNull();
    expect(updated.items).toHaveLength(1);
    expect(updated.recipients).toHaveLength(2);

    // Send without active template -> 422 and stays DRAFT with 0 logs
    await expect(service.sendRateRequest(draft.id, actorId)).rejects.toThrow(
      UnprocessableEntityException,
    );
    const stillDraft = await service.getRateRequestById(draft.id);
    expect(stillDraft.status).toBe(RateRequestStatus.DRAFT);
    expect(stillDraft.emailLogs).toHaveLength(0);

    // AuditLog rollback on failure
    const rbNo = `RR-ROLLBACK-${runSuffix}`;
    await expect(
      service.createRateRequest(
        { requestNo: rbNo, enquiryId: enq.id, mode: TransportMode.AIR },
        randomUUID(),
      ),
    ).rejects.toThrow();
    expect(
      await prisma.vendorRateRequest.findUnique({ where: { requestNo: rbNo } }),
    ).toBeNull();
  });

  it('sends rate request, records ACCEPTED_BY_SMTP and FAILED/DISABLED logs, retries FAILED safely, and supports close/cancel', async () => {
    const tpl = await ensureTemplate(true);
    const enq = await createOpenEnquiry('SEND');
    const v1 = await createVendor(true, 'S1');
    const v2 = await createVendor(true, 'S2');

    const rr = await service.createRateRequest(
      {
        requestNo: `RR-SEND-${runSuffix}`,
        enquiryId: enq.id,
        mode: TransportMode.SEA,
        items: [{ lineNo: 1, chargeCodeId: activeChargeCodeId, quantity: 1 }],
        recipients: [
          { vendorId: v1.id, recipientEmail: v1.email! },
          { vendorId: v2.id, recipientEmail: v2.email! },
        ],
      },
      actorId,
    );
    createdRateRequestIds.push(rr.id);

    emailProviderMock.sendEmail.mockImplementation(
      async (input: { to: string }) => {
        if (input.to === v1.email!) {
          return {
            status: 'ACCEPTED_BY_SMTP',
            providerMessageId: 'msg-ok',
          };
        }
        return {
          status: 'DISABLED',
          errorMessage: 'Provider disabled',
        };
      },
    );

    const sent = await service.sendRateRequest(rr.id, actorId);
    expect(sent.status).toBe(RateRequestStatus.SENT);
    expect(sent.emailLogs).toHaveLength(2);

    const okLog = sent.emailLogs.find((l) => l.vendorId === v1.id)!;
    const failLog = sent.emailLogs.find((l) => l.vendorId === v2.id)!;
    expect(okLog.deliveryStatus).toBe(NotificationDeliveryStatus.ACCEPTED_BY_SMTP);
    expect(okLog.sentAt).not.toBeNull();
    expect(okLog.notificationTemplateId).toBe(tpl.id);

    expect(failLog.deliveryStatus).toBe(NotificationDeliveryStatus.FAILED);
    expect(failLog.errorMessage).toContain('Provider disabled');

    // Update blocked when SENT
    await expect(
      service.updateRateRequest(rr.id, { notes: 'Late edit' }, actorId),
    ).rejects.toThrow(ConflictException);

    // Retrying ACCEPTED_BY_SMTP log rejected with 409
    await expect(
      service.retryEmailLog(rr.id, okLog.id, actorId),
    ).rejects.toThrow(ConflictException);

    // Retrying QUEUED log rejected with 409
    const queuedLog = await prisma.vendorRateRequestEmailLog.create({
      data: {
        rateRequestId: rr.id,
        recipientId: failLog.recipientId,
        vendorId: v2.id,
        recipientEmail: failLog.recipientEmail,
        deliveryStatus: NotificationDeliveryStatus.QUEUED,
      },
    });
    await expect(
      service.retryEmailLog(rr.id, queuedLog.id, actorId),
    ).rejects.toThrow(ConflictException);

    // Also retrying failLog while a QUEUED log exists for same recipient -> 409
    await expect(
      service.retryEmailLog(rr.id, failLog.id, actorId),
    ).rejects.toThrow(ConflictException);

    // Mark queuedLog FAILED so retry can proceed cleanly
    await prisma.vendorRateRequestEmailLog.update({
      where: { id: queuedLog.id },
      data: { deliveryStatus: NotificationDeliveryStatus.FAILED, errorMessage: 'Timed out' },
    });

    emailProviderMock.sendEmail.mockResolvedValueOnce({
      status: 'ACCEPTED_BY_SMTP',
      providerMessageId: 'msg-retry',
    });
    const retried = await service.retryEmailLog(rr.id, failLog.id, actorId);
    expect(retried.id).not.toBe(failLog.id);
    expect(retried.deliveryStatus).toBe(
      NotificationDeliveryStatus.ACCEPTED_BY_SMTP,
    );

    // Cannot retry again once ACCEPTED_BY_SMTP exists for that recipient
    await expect(
      service.retryEmailLog(rr.id, failLog.id, actorId),
    ).rejects.toThrow(ConflictException);

    // Close SENT request
    const closed = await service.closeRateRequest(
      rr.id,
      { reason: 'All quotes received' },
      actorId,
    );
    expect(closed.status).toBe(RateRequestStatus.CLOSED);

    // Cannot cancel CLOSED request
    await expect(
      service.cancelRateRequest(rr.id, {}, actorId),
    ).rejects.toThrow(ConflictException);

    // Cancel blocked when VendorRateResponse exists
    const rrResp = await service.createRateRequest(
      {
        requestNo: `RR-RESP-${runSuffix}`,
        enquiryId: enq.id,
        mode: TransportMode.SEA,
        items: [{ lineNo: 1, chargeCodeId: activeChargeCodeId }],
        recipients: [{ vendorId: v1.id, recipientEmail: v1.email! }],
      },
      actorId,
    );
    createdRateRequestIds.push(rrResp.id);
    await prisma.vendorRateResponse.create({
      data: {
        recipientId: rrResp.recipients[0].id,
        revisionNo: 1,
        currencyId: activeCurrencyId,
        exchangeRateSnapshot: 1,
        totalQuotedAmount: 500,
      },
    });
    await expect(
      service.cancelRateRequest(rrResp.id, {}, actorId),
    ).rejects.toThrow(ConflictException);
  });

  it('serializes concurrent send and concurrent retryEmailLog across independent connections via VendorRateRequest FOR UPDATE', async () => {
    await ensureTemplate(true);
    const enq = await createOpenEnquiry('CONC');
    const v1 = await createVendor(true, 'C1');

    const rr = await service.createRateRequest(
      {
        requestNo: `RR-CONC-${runSuffix}`,
        enquiryId: enq.id,
        mode: TransportMode.SEA,
        items: [{ lineNo: 1, chargeCodeId: activeChargeCodeId }],
        recipients: [{ vendorId: v1.id, recipientEmail: v1.email! }],
      },
      actorId,
    );
    createdRateRequestIds.push(rr.id);

    // 1. Concurrent sendRateRequest: Conn1 holds FOR UPDATE -> transitions to SENT; Conn2 waits and gets 409
    let releaseSendLock!: () => void;
    const sendPaused = new Promise<void>((r) => {
      releaseSendLock = r;
    });
    let sendLocked!: () => void;
    const sendLockedPromise = new Promise<void>((r) => {
      sendLocked = r;
    });

    const tx1 = prisma.$transaction(async (tx) => {
      await tx.$queryRaw`SELECT id FROM vendor_rate_requests WHERE id = ${rr.id}::uuid FOR UPDATE`;
      sendLocked();
      await sendPaused;
      await tx.vendorRateRequest.update({
        where: { id: rr.id },
        data: { status: RateRequestStatus.SENT },
      });
    });

    await sendLockedPromise;
    const send2Promise = service2.sendRateRequest(rr.id, actorId);

    let sendBlocked = false;
    try {
      for (let i = 0; i < 40; i++) {
        const blocked = await prisma3.$queryRaw<
          Array<{ pid: number; blocking_pids: number[] }>
        >`
          SELECT a.pid, pg_blocking_pids(a.pid) AS blocking_pids
          FROM pg_stat_activity a
          WHERE a.datname = current_database()
            AND a.pid <> pg_backend_pid()
            AND a.wait_event_type = 'Lock'
            AND a.query LIKE '%vendor_rate_requests%'
            AND COALESCE(array_length(pg_blocking_pids(a.pid), 1), 0) > 0
        `;
        if (blocked.length > 0 && blocked[0].blocking_pids.length > 0) {
          sendBlocked = true;
          break;
        }
        await new Promise((r) => setTimeout(r, 25));
      }
    } finally {
      releaseSendLock();
    }
    expect(sendBlocked).toBe(true);
    await tx1;
    await expect(send2Promise).rejects.toThrow(ConflictException);

    // 2. Concurrent retryEmailLog: Conn1 holds FOR UPDATE & creates ACCEPTED_BY_SMTP; Conn2 waits and gets 409
    const failedLog = await prisma.vendorRateRequestEmailLog.create({
      data: {
        rateRequestId: rr.id,
        recipientId: rr.recipients[0].id,
        vendorId: v1.id,
        recipientEmail: v1.email!,
        deliveryStatus: NotificationDeliveryStatus.FAILED,
        errorMessage: 'Temporary failure',
      },
    });

    let releaseRetryLock!: () => void;
    const retryPaused = new Promise<void>((r) => {
      releaseRetryLock = r;
    });
    let retryLocked!: () => void;
    const retryLockedPromise = new Promise<void>((r) => {
      retryLocked = r;
    });

    const retryTx1 = prisma.$transaction(async (tx) => {
      await tx.$queryRaw`SELECT id FROM vendor_rate_requests WHERE id = ${rr.id}::uuid FOR UPDATE`;
      retryLocked();
      await retryPaused;
      await tx.vendorRateRequestEmailLog.create({
        data: {
          rateRequestId: rr.id,
          recipientId: rr.recipients[0].id,
          vendorId: v1.id,
          recipientEmail: v1.email!,
          deliveryStatus: NotificationDeliveryStatus.ACCEPTED_BY_SMTP,
          sentAt: new Date(),
        },
      });
    });

    await retryLockedPromise;
    const retry2Promise = service2.retryEmailLog(rr.id, failedLog.id, actorId);

    let retryBlocked = false;
    try {
      for (let i = 0; i < 40; i++) {
        const blocked = await prisma3.$queryRaw<
          Array<{ pid: number; blocking_pids: number[] }>
        >`
          SELECT a.pid, pg_blocking_pids(a.pid) AS blocking_pids
          FROM pg_stat_activity a
          WHERE a.datname = current_database()
            AND a.pid <> pg_backend_pid()
            AND a.wait_event_type = 'Lock'
            AND a.query LIKE '%vendor_rate_requests%'
            AND COALESCE(array_length(pg_blocking_pids(a.pid), 1), 0) > 0
        `;
        if (blocked.length > 0 && blocked[0].blocking_pids.length > 0) {
          retryBlocked = true;
          break;
        }
        await new Promise((r) => setTimeout(r, 25));
      }
    } finally {
      releaseRetryLock();
    }
    expect(retryBlocked).toBe(true);
    await retryTx1;
    await expect(retry2Promise).rejects.toThrow(ConflictException);
  });

  it('coordinates Enquiry cancellation and Vendor/Agent deactivation vs RateRequest creation/sending', async () => {
    const enq = await createOpenEnquiry('COORD');
    const v = await createVendor(true, 'CDV');
    const { agent, email: aEmail } = await createAgentWithEmail(true, true, 'CDA');

    // 1. Concurrent Enquiry cancellation vs createRateRequest
    let releaseEnqLock!: () => void;
    const enqPaused = new Promise<void>((r) => {
      releaseEnqLock = r;
    });
    let enqLocked!: () => void;
    const enqLockedPromise = new Promise<void>((r) => {
      enqLocked = r;
    });

    const cancelTx = prisma.$transaction(async (tx) => {
      await tx.$queryRaw`SELECT id FROM sales_enquiries WHERE id = ${enq.id}::uuid FOR UPDATE`;
      enqLocked();
      await enqPaused;
      await tx.salesEnquiry.update({
        where: { id: enq.id },
        data: { status: EnquiryStatus.CANCELLED },
      });
    });

    await enqLockedPromise;
    const rrCreatePromise = service2.createRateRequest(
      {
        requestNo: `RR-ENQCANC-${runSuffix}`,
        enquiryId: enq.id,
        mode: TransportMode.SEA,
      },
      actorId,
    );

    let enqBlocked = false;
    try {
      for (let i = 0; i < 40; i++) {
        const blocked = await prisma3.$queryRaw<
          Array<{ pid: number; blocking_pids: number[] }>
        >`
          SELECT a.pid, pg_blocking_pids(a.pid) AS blocking_pids
          FROM pg_stat_activity a
          WHERE a.datname = current_database()
            AND a.pid <> pg_backend_pid()
            AND a.wait_event_type = 'Lock'
            AND a.query LIKE '%sales_enquiries%'
            AND COALESCE(array_length(pg_blocking_pids(a.pid), 1), 0) > 0
        `;
        if (blocked.length > 0 && blocked[0].blocking_pids.length > 0) {
          enqBlocked = true;
          break;
        }
        await new Promise((r) => setTimeout(r, 25));
      }
    } finally {
      releaseEnqLock();
    }
    expect(enqBlocked).toBe(true);
    await cancelTx;
    await expect(rrCreatePromise).rejects.toThrow(ConflictException);

    // 2. Active DRAFT/SENT RateRequest blocks Vendor & Agent deactivation and Enquiry cancellation
    const enq2 = await createOpenEnquiry('BLK');
    const rr2 = await service.createRateRequest(
      {
        requestNo: `RR-BLK-${runSuffix}`,
        enquiryId: enq2.id,
        mode: TransportMode.SEA,
        items: [{ lineNo: 1, chargeCodeId: activeChargeCodeId }],
        recipients: [
          { vendorId: v.id, recipientEmail: v.email! },
          { agentId: agent.id, recipientEmail: aEmail },
        ],
      },
      actorId,
    );
    createdRateRequestIds.push(rr2.id);

    await expect(
      vendorsService.deactivateVendor(v.id, actorId),
    ).rejects.toThrow(ConflictException);
    await expect(
      agentsService.deactivateAgent(agent.id, actorId),
    ).rejects.toThrow(ConflictException);
    await expect(
      enquiriesService.cancelEnquiry(enq2.id, {}, actorId),
    ).rejects.toThrow(ConflictException);

    // 3. Concurrent Vendor deactivation vs createRateRequest (FOR UPDATE vs FOR SHARE)
    const vConc = await createVendor(true, 'VCNC');
    let releaseVendorLock!: () => void;
    const vendorPaused = new Promise<void>((r) => {
      releaseVendorLock = r;
    });
    let vendorLocked!: () => void;
    const vendorLockedPromise = new Promise<void>((r) => {
      vendorLocked = r;
    });

    const vendorTx = prisma.$transaction(async (tx) => {
      await tx.$queryRaw`SELECT id FROM vendors WHERE id = ${vConc.id}::uuid FOR UPDATE`;
      vendorLocked();
      await vendorPaused;
      await tx.vendor.update({
        where: { id: vConc.id },
        data: { isActive: false },
      });
    });

    await vendorLockedPromise;
    const rrVendorPromise = service2.createRateRequest(
      {
        requestNo: `RR-VDEACT-${runSuffix}`,
        enquiryId: enq2.id,
        mode: TransportMode.SEA,
        recipients: [{ vendorId: vConc.id, recipientEmail: vConc.email! }],
      },
      actorId,
    );

    let vendorBlocked = false;
    try {
      for (let i = 0; i < 40; i++) {
        const blocked = await prisma3.$queryRaw<
          Array<{ pid: number; blocking_pids: number[] }>
        >`
          SELECT a.pid, pg_blocking_pids(a.pid) AS blocking_pids
          FROM pg_stat_activity a
          WHERE a.datname = current_database()
            AND a.pid <> pg_backend_pid()
            AND a.wait_event_type = 'Lock'
            AND a.query LIKE '%vendors%'
            AND COALESCE(array_length(pg_blocking_pids(a.pid), 1), 0) > 0
        `;
        if (blocked.length > 0 && blocked[0].blocking_pids.length > 0) {
          vendorBlocked = true;
          break;
        }
        await new Promise((r) => setTimeout(r, 25));
      }
    } finally {
      releaseVendorLock();
    }
    expect(vendorBlocked).toBe(true);
    await vendorTx;
    await expect(rrVendorPromise).rejects.toThrow(UnprocessableEntityException);
  });

  it('enforces Vendor.email match, normalization, stale-draft rejection on send, and Vendor retry snapshot preservation', async () => {
    await ensureTemplate(true);
    const enq = await createOpenEnquiry('VEM');

    // 1. Missing and invalid Vendor.email rejected
    const vNull = await prisma.vendor.create({
      data: {
        code: `RRVN-${runSuffix}`,
        name: `Vendor Null ${runSuffix}`,
        email: null,
        isActive: true,
      },
    });
    createdVendorIds.push(vNull.id);
    await expect(
      service.createRateRequest(
        {
          requestNo: `RR-VNULL-${runSuffix}`,
          enquiryId: enq.id,
          mode: TransportMode.SEA,
          recipients: [{ vendorId: vNull.id, recipientEmail: 'any@vendor.com' }],
        },
        actorId,
      ),
    ).rejects.toThrow(UnprocessableEntityException);

    const vInvalid = await prisma.vendor.create({
      data: {
        code: `RRVI-${runSuffix}`,
        name: `Vendor Invalid ${runSuffix}`,
        email: 'bad-email-format',
        isActive: true,
      },
    });
    createdVendorIds.push(vInvalid.id);
    await expect(
      service.createRateRequest(
        {
          requestNo: `RR-VINV-${runSuffix}`,
          enquiryId: enq.id,
          mode: TransportMode.SEA,
          recipients: [{ vendorId: vInvalid.id, recipientEmail: 'any@vendor.com' }],
        },
        actorId,
      ),
    ).rejects.toThrow(UnprocessableEntityException);

    // 2. Case-insensitive and whitespace-normalized match accepted; unrelated email rejected
    const vMixed = await prisma.vendor.create({
      data: {
        code: `RRVM-${runSuffix}`,
        name: `Vendor Mixed ${runSuffix}`,
        email: `  Sales.Mixed-${runSuffix}@VendorTest.com `,
        isActive: true,
      },
    });
    createdVendorIds.push(vMixed.id);

    await expect(
      service.createRateRequest(
        {
          requestNo: `RR-VMIS-${runSuffix}`,
          enquiryId: enq.id,
          mode: TransportMode.SEA,
          recipients: [
            { vendorId: vMixed.id, recipientEmail: 'unrelated@vendor.com' },
          ],
        },
        actorId,
      ),
    ).rejects.toThrow(UnprocessableEntityException);

    const rr = await service.createRateRequest(
      {
        requestNo: `RR-VMATCH-${runSuffix}`,
        enquiryId: enq.id,
        mode: TransportMode.SEA,
        items: [{ lineNo: 1, chargeCodeId: activeChargeCodeId }],
        recipients: [
          {
            vendorId: vMixed.id,
            recipientEmail: `sales.mixed-${runSuffix.toLowerCase()}@vendortest.com`,
          },
        ],
      },
      actorId,
    );
    createdRateRequestIds.push(rr.id);
    const originalSnapshot = rr.recipients[0].recipientEmail;

    // 3. Vendor.email changed after draft creation -> sendRateRequest rejects stale recipient and stays DRAFT
    const newEmail = `new-${runSuffix.toLowerCase()}@vendortest.com`;
    await prisma.vendor.update({
      where: { id: vMixed.id },
      data: { email: newEmail },
    });
    await expect(service.sendRateRequest(rr.id, actorId)).rejects.toThrow(
      UnprocessableEntityException,
    );
    const stillDraft = await service.getRateRequestById(rr.id);
    expect(stillDraft.status).toBe(RateRequestStatus.DRAFT);
    expect(stillDraft.emailLogs).toHaveLength(0);

    // Restore matching email, send with FAILED outcome, then change Vendor.email again -> retry uses original snapshot!
    await prisma.vendor.update({
      where: { id: vMixed.id },
      data: { email: originalSnapshot },
    });
    emailProviderMock.sendEmail.mockResolvedValueOnce({
      status: 'FAILED',
      errorMessage: 'SMTP temporary error',
    });
    const sent = await service.sendRateRequest(rr.id, actorId);
    expect(sent.emailLogs[0].deliveryStatus).toBe(
      NotificationDeliveryStatus.FAILED,
    );

    const changedAfterSend = `changed-after-send-${runSuffix.toLowerCase()}@vendortest.com`;
    await prisma.vendor.update({
      where: { id: vMixed.id },
      data: { email: changedAfterSend },
    });

    const sentToAddresses: string[] = [];
    emailProviderMock.sendEmail.mockImplementationOnce(
      async (input: { to: string }) => {
        sentToAddresses.push(input.to);
        return { status: 'ACCEPTED_BY_SMTP', providerMessageId: 'msg-snap' };
      },
    );

    const retried = await service.retryEmailLog(
      rr.id,
      sent.emailLogs[0].id,
      actorId,
    );
    expect(sentToAddresses).toEqual([originalSnapshot]);
    expect(retried.recipientEmail).toBe(originalSnapshot);
    expect(retried.deliveryStatus).toBe(
      NotificationDeliveryStatus.ACCEPTED_BY_SMTP,
    );
  });

  it('enforces AgentEmail FOR SHARE locking, case-insensitive match, cross-agent rejection, concurrency serialization, and retry blocking on deactivation', async () => {
    await ensureTemplate(true);
    const enq = await createOpenEnquiry('AEM');

    const mixedAgentEmail = `Mixed.Agent-${runSuffix}@AgentTest.com`;
    const a1 = await prisma.agent.create({
      data: {
        code: `RRA1-${runSuffix}`,
        name: `Agent 1 ${runSuffix}`,
        isActive: true,
        emails: {
          create: [
            { email: mixedAgentEmail, isPrimary: true, isActive: true },
            {
              email: `alt-${runSuffix.toLowerCase()}@agenttest.com`,
              isPrimary: false,
              isActive: true,
            },
          ],
        },
      },
      include: { emails: true },
    });
    createdAgentIds.push(a1.id);

    const { agent: a2, email: a2Email } = await createAgentWithEmail(
      true,
      true,
      'A2',
    );

    // 1. Email belonging to another Agent rejected
    await expect(
      service.createRateRequest(
        {
          requestNo: `RR-AXAGENT-${runSuffix}`,
          enquiryId: enq.id,
          mode: TransportMode.SEA,
          recipients: [{ agentId: a1.id, recipientEmail: a2Email }],
        },
        actorId,
      ),
    ).rejects.toThrow(UnprocessableEntityException);
    expect(a2.id).toBeTruthy();

    // 2. Case-insensitive and whitespace-normalized AgentEmail accepted
    const rrAgent = await service.createRateRequest(
      {
        requestNo: `RR-AMATCH-${runSuffix}`,
        enquiryId: enq.id,
        mode: TransportMode.SEA,
        items: [{ lineNo: 1, chargeCodeId: activeChargeCodeId }],
        recipients: [
          {
            agentId: a1.id,
            recipientEmail: `  mixed.agent-${runSuffix.toLowerCase()}@agenttest.com `,
          },
        ],
      },
      actorId,
    );
    createdRateRequestIds.push(rrAgent.id);

    // Send with FAILED so we can test retry after AgentEmail deactivation
    emailProviderMock.sendEmail.mockResolvedValueOnce({
      status: 'FAILED',
      errorMessage: 'Temp fail',
    });
    const sentAgent = await service.sendRateRequest(rrAgent.id, actorId);
    const failedAgentLog = sentAgent.emailLogs[0];
    expect(failedAgentLog.deliveryStatus).toBe(
      NotificationDeliveryStatus.FAILED,
    );

    // 3. Concurrent AgentEmail deactivation vs createRateRequest serialized via agent_emails FOR SHARE
    const primaryEmailRow = a1.emails.find(
      (e) => e.email === mixedAgentEmail,
    )!;
    let releaseAeLock!: () => void;
    const aePaused = new Promise<void>((r) => {
      releaseAeLock = r;
    });
    let aeLocked!: () => void;
    const aeLockedPromise = new Promise<void>((r) => {
      aeLocked = r;
    });

    const aeTx = prisma.$transaction(async (tx) => {
      await tx.$queryRaw`SELECT id FROM agent_emails WHERE id = ${primaryEmailRow.id}::uuid FOR UPDATE`;
      aeLocked();
      await aePaused;
      await tx.agentEmail.update({
        where: { id: primaryEmailRow.id },
        data: { isActive: false },
      });
    });

    await aeLockedPromise;
    const rrAePromise = service2.createRateRequest(
      {
        requestNo: `RR-AECONC-${runSuffix}`,
        enquiryId: enq.id,
        mode: TransportMode.SEA,
        recipients: [
          {
            agentId: a1.id,
            recipientEmail: mixedAgentEmail.toLowerCase(),
          },
        ],
      },
      actorId,
    );

    let aeBlocked = false;
    try {
      for (let i = 0; i < 40; i++) {
        const blocked = await prisma3.$queryRaw<
          Array<{ pid: number; blocking_pids: number[] }>
        >`
          SELECT a.pid, pg_blocking_pids(a.pid) AS blocking_pids
          FROM pg_stat_activity a
          WHERE a.datname = current_database()
            AND a.pid <> pg_backend_pid()
            AND a.wait_event_type = 'Lock'
            AND a.query LIKE '%agent_emails%'
            AND COALESCE(array_length(pg_blocking_pids(a.pid), 1), 0) > 0
        `;
        if (blocked.length > 0 && blocked[0].blocking_pids.length > 0) {
          aeBlocked = true;
          break;
        }
        await new Promise((r) => setTimeout(r, 25));
      }
    } finally {
      releaseAeLock();
    }
    expect(aeBlocked).toBe(true);
    await aeTx;
    await expect(rrAePromise).rejects.toThrow(UnprocessableEntityException);

    // 4. Retry after original AgentEmail deactivation is rejected (must not substitute alt active email)
    await expect(
      service.retryEmailLog(rrAgent.id, failedAgentLog.id, actorId),
    ).rejects.toThrow(UnprocessableEntityException);
  });

  it('excludes customer pricing from vendor rate request emails, blocks duplicate send, and supports deliberate resend', async () => {
    const enq = await createOpenEnquiry('RESEND');
    const v = await createVendor(true, 'RSV');
    emailProviderMock.sendEmail.mockClear();

    const rr = await service.createRateRequest(
      {
        requestNo: `VRR-RESEND-${runSuffix}`,
        enquiryId: enq.id,
        mode: TransportMode.SEA,
        notes: 'Quotation Ref: QUO-2026-TEST',
        items: [
          {
            lineNo: 1,
            chargeCodeId: activeChargeCodeId,
            description: 'Ocean Freight 40ft',
            quantity: 2,
          },
        ],
        recipients: [{ vendorId: v.id, recipientEmail: v.email! }],
      },
      actorId,
    );
    createdRateRequestIds.push(rr.id);

    const sent = await service.sendRateRequest(rr.id, actorId);
    expect(sent.status).toBe(RateRequestStatus.SENT);
    expect(emailProviderMock.sendEmail).toHaveBeenCalledTimes(1);
    const firstCall = emailProviderMock.sendEmail.mock.calls[0][0] as {
      subject: string;
      body: string;
    };
    const emailText = `${firstCall.subject}\n${firstCall.body}`;
    expect(emailText).toContain(enq.enquiryNo);
    expect(emailText).not.toMatch(/selling|margin|profit|grand\s*total|tax\s*total/i);

    // Duplicate send is blocked
    await expect(service.sendRateRequest(rr.id, actorId)).rejects.toThrow(
      ConflictException,
    );

    // Deliberate resend creates a second log and writes RATE_REQUEST_EMAIL_RESENT audit log
    const resent = await service.resendToRecipient(
      rr.id,
      sent.recipients[0].id,
      actorId,
    );
    expect(resent.emailLogs).toHaveLength(2);
    expect(emailProviderMock.sendEmail).toHaveBeenCalledTimes(2);

    const resendAudit = await prisma.auditLog.findFirst({
      where: {
        module: 'RATE_REQUESTS',
        action: 'RATE_REQUEST_EMAIL_RESENT',
        description: { contains: rr.id },
      },
    });
    expect(resendAudit).not.toBeNull();
  });
});
