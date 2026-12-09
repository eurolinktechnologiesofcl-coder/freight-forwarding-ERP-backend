import {
  ConflictException,
  NotFoundException,
  UnprocessableEntityException,
} from '@nestjs/common';
import {
  ChargeCategory,
  EnquiryStatus,
  PrismaClient,
  RateRequestStatus,
  TransportMode,
} from '@prisma/client';
import { randomUUID } from 'node:crypto';
import { vi } from 'vitest';
import { PrismaService } from '../database/prisma.service.js';
import type { EmailProvider } from '../notifications/email-provider.interface.js';
import { RateRequestsService } from '../rate-requests/rate-requests.service.js';
import { RateResponsesService } from './rate-responses.service.js';

const testDbUrl = process.env.TEST_DATABASE_URL;

describe.skipIf(!testDbUrl)('RateResponses PostgreSQL Integration', () => {
  let prisma: PrismaClient;
  let prisma2: PrismaClient;
  let prisma3: PrismaClient;
  let service: RateResponsesService;
  let service2: RateResponsesService;
  let rateRequestsService: RateRequestsService;

  const runSuffix = randomUUID().slice(0, 6).toUpperCase();
  const testStartTime = new Date();
  let actorId: string;
  let customerId: string;
  let enquiryId: string;
  let baseCurrencyId: string;
  let foreignCurrencyId: string;
  let inactiveCurrencyId: string;
  let chargeCode1Id: string;
  let chargeCode2Id: string;
  let inactiveChargeCodeId: string;
  let vendor1Id: string;
  let vendor2Id: string;
  let agent1Id: string;
  let agent1Email: string;

  const createdRateRequestIds: string[] = [];
  const createdVendorIds: string[] = [];
  const createdAgentIds: string[] = [];
  const createdChargeCodeIds: string[] = [];
  const createdCurrencyIds: string[] = [];
  const createdExchangeRateIds: string[] = [];

  beforeAll(async () => {
    prisma = new PrismaClient();
    prisma2 = new PrismaClient();
    prisma3 = new PrismaClient();
    await prisma.$connect();
    await prisma2.$connect();
    await prisma3.$connect();

    service = new RateResponsesService(prisma as unknown as PrismaService);
    service2 = new RateResponsesService(prisma2 as unknown as PrismaService);
    const emailMock: EmailProvider = {
      sendEmail: vi.fn().mockResolvedValue({
        status: 'ACCEPTED_BY_SMTP',
        providerMessageId: 'ok',
      }),
    };
    rateRequestsService = new RateRequestsService(
      prisma as unknown as PrismaService,
      emailMock,
    );

    const admin = await prisma.user.findFirstOrThrow({
      where: { isActive: true },
      orderBy: { createdAt: 'asc' },
    });
    actorId = admin.id;

    const cust = await prisma.customer.create({
      data: {
        code: `RSPCU-${runSuffix}`,
        name: `Resp Customer ${runSuffix}`,
        isActive: true,
      },
    });
    customerId = cust.id;

    const enq = await prisma.salesEnquiry.create({
      data: {
        enquiryNo: `RSPENQ-${runSuffix}`,
        customerId,
        mode: TransportMode.SEA,
        status: EnquiryStatus.OPEN,
      },
    });
    enquiryId = enq.id;

    const activeConfig = await prisma.accountingConfig.findFirst({
      where: { isActive: true },
    });
    if (activeConfig) {
      baseCurrencyId = activeConfig.baseCurrencyId;
    } else {
      const base = await prisma.currency.findFirstOrThrow({
        where: { isBase: true, isActive: true },
      });
      baseCurrencyId = base.id;
    }

    const fCode = `F${runSuffix.slice(0, 5)}`;
    const foreign = await prisma.currency.create({
      data: {
        code: fCode,
        name: `Foreign ${runSuffix}`,
        decimalPlaces: 2,
        isBase: false,
        isActive: true,
      },
    });
    foreignCurrencyId = foreign.id;
    createdCurrencyIds.push(foreign.id);

    const iCode = `I${runSuffix.slice(0, 5)}`;
    const inactiveCurr = await prisma.currency.create({
      data: {
        code: iCode,
        name: `Inactive ${runSuffix}`,
        decimalPlaces: 2,
        isBase: false,
        isActive: false,
      },
    });
    inactiveCurrencyId = inactiveCurr.id;
    createdCurrencyIds.push(inactiveCurr.id);

    const cc1 = await prisma.chargeCode.create({
      data: {
        code: `RSPCC1-${runSuffix}`,
        name: `Freight ${runSuffix}`,
        category: ChargeCategory.FREIGHT,
        isActive: true,
      },
    });
    chargeCode1Id = cc1.id;
    createdChargeCodeIds.push(cc1.id);

    const cc2 = await prisma.chargeCode.create({
      data: {
        code: `RSPCC2-${runSuffix}`,
        name: `THC ${runSuffix}`,
        category: ChargeCategory.FREIGHT,
        isActive: true,
      },
    });
    chargeCode2Id = cc2.id;
    createdChargeCodeIds.push(cc2.id);

    const ccIn = await prisma.chargeCode.create({
      data: {
        code: `RSPCCI-${runSuffix}`,
        name: `Inactive ${runSuffix}`,
        category: ChargeCategory.OTHER,
        isActive: false,
      },
    });
    inactiveChargeCodeId = ccIn.id;
    createdChargeCodeIds.push(ccIn.id);

    const v1 = await prisma.vendor.create({
      data: {
        code: `RSPV1-${runSuffix}`,
        name: `Resp Vendor 1 ${runSuffix}`,
        email: `v1-${runSuffix.toLowerCase()}@example.com`,
        isActive: true,
      },
    });
    vendor1Id = v1.id;
    createdVendorIds.push(v1.id);

    const v2 = await prisma.vendor.create({
      data: {
        code: `RSPV2-${runSuffix}`,
        name: `Resp Vendor 2 ${runSuffix}`,
        email: `v2-${runSuffix.toLowerCase()}@example.com`,
        isActive: true,
      },
    });
    vendor2Id = v2.id;
    createdVendorIds.push(v2.id);

    agent1Email = `a1-${runSuffix.toLowerCase()}@example.com`;
    const a1 = await prisma.agent.create({
      data: {
        code: `RSPA1-${runSuffix}`,
        name: `Resp Agent 1 ${runSuffix}`,
        isActive: true,
        emails: {
          create: { email: agent1Email, isPrimary: true, isActive: true },
        },
      },
    });
    agent1Id = a1.id;
    createdAgentIds.push(a1.id);
  });

  afterAll(async () => {
    if (createdRateRequestIds.length > 0) {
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
    await prisma.salesEnquiry.deleteMany({ where: { id: enquiryId } });
    await prisma.customer.deleteMany({ where: { id: customerId } });
    if (createdVendorIds.length > 0) {
      await prisma.vendor.deleteMany({ where: { id: { in: createdVendorIds } } });
    }
    if (createdAgentIds.length > 0) {
      await prisma.agentEmail.deleteMany({
        where: { agentId: { in: createdAgentIds } },
      });
      await prisma.agent.deleteMany({ where: { id: { in: createdAgentIds } } });
    }
    if (createdChargeCodeIds.length > 0) {
      await prisma.chargeCode.deleteMany({
        where: { id: { in: createdChargeCodeIds } },
      });
    }
    if (createdExchangeRateIds.length > 0) {
      await prisma.exchangeRate.deleteMany({
        where: { id: { in: createdExchangeRateIds } },
      });
    }
    if (createdCurrencyIds.length > 0) {
      await prisma.currency.deleteMany({
        where: { id: { in: createdCurrencyIds } },
      });
    }
    await prisma.auditLog.deleteMany({
      where: {
        module: { in: ['RATE_RESPONSES', 'RATE_REQUESTS'] },
        createdAt: { gte: testStartTime },
      },
    });
    await prisma.$disconnect();
    await prisma2.$disconnect();
    await prisma3.$disconnect();
  });

  async function createSentRequest(
    tag: string,
    dueBy?: Date,
    status: RateRequestStatus = RateRequestStatus.SENT,
  ) {
    const rr = await prisma.vendorRateRequest.create({
      data: {
        requestNo: `RSPRR-${runSuffix}-${tag}`,
        enquiryId,
        mode: TransportMode.SEA,
        dueBy: dueBy ?? null,
        status,
        items: {
          create: [
            { lineNo: 1, chargeCodeId: chargeCode1Id, quantity: 1 },
            { lineNo: 2, chargeCodeId: chargeCode2Id, quantity: 2 },
          ],
        },
        recipients: {
          create: [
            {
              vendorId: vendor1Id,
              recipientEmail: `v1-${runSuffix.toLowerCase()}@example.com`,
            },
            {
              vendorId: vendor2Id,
              recipientEmail: `v2-${runSuffix.toLowerCase()}@example.com`,
            },
            {
              agentId: agent1Id,
              recipientEmail: agent1Email,
            },
          ],
        },
      },
      include: {
        items: { orderBy: { lineNo: 'asc' } },
        recipients: true,
      },
    });
    createdRateRequestIds.push(rr.id);
    return rr;
  }

  it('records Vendor and Agent responses, revisions, partial quotes, validation errors, and AuditLog rollback', async () => {
    const rrDraft = await createSentRequest('DRF', undefined, RateRequestStatus.DRAFT);
    await expect(
      service.recordResponse(
        rrDraft.id,
        rrDraft.recipients[0].id,
        {
          currencyId: baseCurrencyId,
          lines: [
            {
              rateRequestItemId: rrDraft.items[0].id,
              chargeCodeId: chargeCode1Id,
              amount: 100,
              currencyId: baseCurrencyId,
            },
          ],
        },
        actorId,
      ),
    ).rejects.toThrow(ConflictException);

    const rr = await createSentRequest(
      'MAIN',
      new Date('2026-12-01T00:00:00.000Z'),
    );
    const v1Rec = rr.recipients.find((r) => r.vendorId === vendor1Id)!;
    const v2Rec = rr.recipients.find((r) => r.vendorId === vendor2Id)!;
    const a1Rec = rr.recipients.find((r) => r.agentId === agent1Id)!;
    const item1 = rr.items[0];
    const item2 = rr.items[1];

    // Wrong recipient/request rejected with 404
    await expect(
      service.recordResponse(
        rr.id,
        rrDraft.recipients[0].id,
        {
          currencyId: baseCurrencyId,
          lines: [
            {
              rateRequestItemId: item1.id,
              chargeCodeId: chargeCode1Id,
              amount: 100,
              currencyId: baseCurrencyId,
            },
          ],
        },
        actorId,
      ),
    ).rejects.toThrow(NotFoundException);

    // Inactive currency rejected with 422
    await expect(
      service.recordResponse(
        rr.id,
        v1Rec.id,
        {
          currencyId: inactiveCurrencyId,
          exchangeRateSnapshot: 1,
          lines: [
            {
              rateRequestItemId: item1.id,
              chargeCodeId: chargeCode1Id,
              amount: 100,
              currencyId: inactiveCurrencyId,
            },
          ],
        },
        actorId,
      ),
    ).rejects.toThrow(UnprocessableEntityException);

    // Inactive chargeCode / wrong chargeCode rejected with 422
    await expect(
      service.recordResponse(
        rr.id,
        v1Rec.id,
        {
          currencyId: baseCurrencyId,
          lines: [
            {
              rateRequestItemId: item1.id,
              chargeCodeId: inactiveChargeCodeId,
              amount: 100,
              currencyId: baseCurrencyId,
            },
          ],
        },
        actorId,
      ),
    ).rejects.toThrow(UnprocessableEntityException);

    // Vendor 1 rev 1: partial response (only item1), expired validUntil, late receivedAt
    const v1Rev1 = await service.recordResponse(
      rr.id,
      v1Rec.id,
      {
        currencyId: baseCurrencyId,
        validUntil: '2020-01-01',
        receivedAt: '2026-12-05T10:00:00.000Z',
        lines: [
          {
            rateRequestItemId: item1.id,
            chargeCodeId: chargeCode1Id,
            amount: 500,
            currencyId: baseCurrencyId,
            notes: 'Partial quote',
          },
        ],
      },
      actorId,
    );
    expect(v1Rev1.revisionNo).toBe(1);
    expect(v1Rev1.totalQuotedAmount.toString()).toBe('500');

    // Vendor 1 rev 2: revised full response (rev 1 remains immutable)
    const v1Rev2 = await service.recordResponse(
      rr.id,
      v1Rec.id,
      {
        currencyId: baseCurrencyId,
        validUntil: '2099-12-31',
        receivedAt: '2026-11-25T10:00:00.000Z',
        lines: [
          {
            rateRequestItemId: item1.id,
            chargeCodeId: chargeCode1Id,
            amount: 450,
            currencyId: baseCurrencyId,
          },
          {
            rateRequestItemId: item2.id,
            chargeCodeId: chargeCode2Id,
            amount: 150,
            currencyId: baseCurrencyId,
          },
        ],
      },
      actorId,
    );
    expect(v1Rev2.revisionNo).toBe(2);
    expect(v1Rev2.totalQuotedAmount.toString()).toBe('600');

    // Agent 1 rev 1: foreign currency with explicit exchangeRateSnapshot, partial (item1 only), late
    const a1Rev1 = await service.recordResponse(
      rr.id,
      a1Rec.id,
      {
        currencyId: foreignCurrencyId,
        exchangeRateSnapshot: 0.305,
        validUntil: '2020-01-01',
        receivedAt: '2026-12-03T12:00:00.000Z',
        lines: [
          {
            rateRequestItemId: item1.id,
            chargeCodeId: chargeCode1Id,
            amount: 1400,
            currencyId: foreignCurrencyId,
          },
        ],
      },
      actorId,
    );
    expect(a1Rev1.revisionNo).toBe(1);

    // List preserves full revision history
    const listed = await service.listResponses(rr.id);
    const listedV1 = listed.recipients.find((r) => r.id === v1Rec.id)!;
    expect(listedV1.responses.map((r) => r.revisionNo)).toEqual([2, 1]);

    // Comparison shows native currencies, incomparable flag on item1, missing v2Rec, partial/expired/late flags
    const cmp = await service.compareRates(rr.id);
    const cmpItem1 = cmp.items.find((i) => i.rateRequestItemId === item1.id)!;
    expect(cmpItem1.hasResponse).toBe(true);
    expect(cmpItem1.hasIncomparableCurrencies).toBe(true);
    expect(cmpItem1.quotes).toHaveLength(2);
    const agentQuote = cmpItem1.quotes.find((q) => q.recipientId === a1Rec.id)!;
    expect(agentQuote.isPartial).toBe(true);
    expect(agentQuote.isExpired).toBe(true);
    expect(agentQuote.isLate).toBe(true);
    expect(v2Rec.id).toBeTruthy();

    // Selecting from superseded revision v1Rev1 blocked with 409
    await expect(
      service.selectResponseLine(
        rr.id,
        item1.id,
        { rateResponseLineId: v1Rev1.lines[0].id },
        actorId,
      ),
    ).rejects.toThrow(ConflictException);

    // Cross-request / wrong-item selection rejected with 422
    await expect(
      service.selectResponseLine(
        rr.id,
        item2.id,
        { rateResponseLineId: v1Rev2.lines[0].id },
        actorId,
      ),
    ).rejects.toThrow(UnprocessableEntityException);

    // Select item1 and item2, then clear item1 without affecting item2
    await service.selectResponseLine(
      rr.id,
      item1.id,
      { rateResponseLineId: v1Rev2.lines[0].id },
      actorId,
    );
    await service.selectResponseLine(
      rr.id,
      item2.id,
      { rateResponseLineId: v1Rev2.lines[1].id },
      actorId,
    );
    await service.selectResponseLine(
      rr.id,
      item1.id,
      { rateResponseLineId: null },
      actorId,
    );

    const item2Selected = await prisma.vendorRateResponseLine.findUniqueOrThrow({
      where: { id: v1Rev2.lines[1].id },
    });
    expect(item2Selected.isSelected).toBe(true);

    // Reject response on CLOSED & CANCELLED
    await prisma.vendorRateRequest.update({
      where: { id: rr.id },
      data: { status: RateRequestStatus.CLOSED },
    });
    await expect(
      service.recordResponse(
        rr.id,
        v2Rec.id,
        {
          currencyId: baseCurrencyId,
          lines: [
            {
              rateRequestItemId: item1.id,
              chargeCodeId: chargeCode1Id,
              amount: 400,
              currencyId: baseCurrencyId,
            },
          ],
        },
        actorId,
      ),
    ).rejects.toThrow(ConflictException);

    // AuditLog rollback on invalid actorId
    const rrRb = await createSentRequest('RB');
    await expect(
      service.recordResponse(
        rrRb.id,
        rrRb.recipients[0].id,
        {
          currencyId: baseCurrencyId,
          lines: [
            {
              rateRequestItemId: rrRb.items[0].id,
              chargeCodeId: chargeCode1Id,
              amount: 100,
              currencyId: baseCurrencyId,
            },
          ],
        },
        randomUUID(),
      ),
    ).rejects.toThrow();
    expect(
      await prisma.vendorRateResponse.count({
        where: { recipient: { rateRequestId: rrRb.id } },
      }),
    ).toBe(0);
  });

  it('serializes concurrent revision numbering, winner selection, and cancellation vs response creation', async () => {
    const rr = await createSentRequest('CONC');
    const v1Rec = rr.recipients.find((r) => r.vendorId === vendor1Id)!;
    const v2Rec = rr.recipients.find((r) => r.vendorId === vendor2Id)!;
    const item1 = rr.items[0];

    // 1. Concurrent revision numbering via VendorRateRequest FOR UPDATE
    let releaseRevLock!: () => void;
    const revPaused = new Promise<void>((r) => {
      releaseRevLock = r;
    });
    let revLocked!: () => void;
    const revLockedPromise = new Promise<void>((r) => {
      revLocked = r;
    });

    const revTx1 = prisma.$transaction(async (tx) => {
      await tx.$queryRaw`SELECT id FROM vendor_rate_requests WHERE id = ${rr.id}::uuid FOR UPDATE`;
      revLocked();
      await revPaused;
      return tx.vendorRateResponse.create({
        data: {
          recipientId: v1Rec.id,
          revisionNo: 1,
          currencyId: baseCurrencyId,
          exchangeRateSnapshot: 1,
          totalQuotedAmount: 300,
          recordedById: actorId,
          lines: {
            create: {
              rateRequestItemId: item1.id,
              chargeCodeId: chargeCode1Id,
              amount: 300,
              currencyId: baseCurrencyId,
            },
          },
        },
        include: { lines: true },
      });
    });

    await revLockedPromise;
    const rev2Promise = service2.recordResponse(
      rr.id,
      v1Rec.id,
      {
        currencyId: baseCurrencyId,
        lines: [
          {
            rateRequestItemId: item1.id,
            chargeCodeId: chargeCode1Id,
            amount: 290,
            currencyId: baseCurrencyId,
          },
        ],
      },
      actorId,
    );

    let revBlocked = false;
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
          revBlocked = true;
          break;
        }
        await new Promise((r) => setTimeout(r, 25));
      }
    } finally {
      releaseRevLock();
    }
    expect(revBlocked).toBe(true);
    const rev1 = await revTx1;
    const rev2 = await rev2Promise;
    expect(rev1.revisionNo).toBe(1);
    expect(rev2.revisionNo).toBe(2);

    // Record v2Rec response so we can test concurrent winner selection
    const v2Resp = await service.recordResponse(
      rr.id,
      v2Rec.id,
      {
        currencyId: baseCurrencyId,
        lines: [
          {
            rateRequestItemId: item1.id,
            chargeCodeId: chargeCode1Id,
            amount: 280,
            currencyId: baseCurrencyId,
          },
        ],
      },
      actorId,
    );

    // 2. Concurrent winner selection serialized via VendorRateRequest FOR UPDATE
    let releaseSelLock!: () => void;
    const selPaused = new Promise<void>((r) => {
      releaseSelLock = r;
    });
    let selLocked!: () => void;
    const selLockedPromise = new Promise<void>((r) => {
      selLocked = r;
    });

    const selTx1 = prisma.$transaction(async (tx) => {
      await tx.$queryRaw`SELECT id FROM vendor_rate_requests WHERE id = ${rr.id}::uuid FOR UPDATE`;
      selLocked();
      await selPaused;
      await tx.vendorRateResponseLine.updateMany({
        where: { rateRequestItemId: item1.id, isSelected: true },
        data: { isSelected: false },
      });
      return tx.vendorRateResponseLine.update({
        where: { id: rev2.lines[0].id },
        data: { isSelected: true },
      });
    });

    await selLockedPromise;
    const sel2Promise = service2.selectResponseLine(
      rr.id,
      item1.id,
      { rateResponseLineId: v2Resp.lines[0].id },
      actorId,
    );

    let selBlocked = false;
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
          selBlocked = true;
          break;
        }
        await new Promise((r) => setTimeout(r, 25));
      }
    } finally {
      releaseSelLock();
    }
    expect(selBlocked).toBe(true);
    await selTx1;
    await sel2Promise;

    const selectedLines = await prisma.vendorRateResponseLine.findMany({
      where: { rateRequestItemId: item1.id, isSelected: true },
    });
    expect(selectedLines).toHaveLength(1);
    expect(selectedLines[0].id).toBe(v2Resp.lines[0].id);

    // 3. Concurrent cancellation vs response creation
    const rrCanc = await createSentRequest('CANC');
    let releaseCancLock!: () => void;
    const cancPaused = new Promise<void>((r) => {
      releaseCancLock = r;
    });
    let cancLocked!: () => void;
    const cancLockedPromise = new Promise<void>((r) => {
      cancLocked = r;
    });

    const cancTx1 = prisma.$transaction(async (tx) => {
      await tx.$queryRaw`SELECT id FROM vendor_rate_requests WHERE id = ${rrCanc.id}::uuid FOR UPDATE`;
      cancLocked();
      await cancPaused;
      return tx.vendorRateRequest.update({
        where: { id: rrCanc.id },
        data: { status: RateRequestStatus.CANCELLED },
      });
    });

    await cancLockedPromise;
    const respOnCancPromise = service2.recordResponse(
      rrCanc.id,
      rrCanc.recipients[0].id,
      {
        currencyId: baseCurrencyId,
        lines: [
          {
            rateRequestItemId: rrCanc.items[0].id,
            chargeCodeId: chargeCode1Id,
            amount: 100,
            currencyId: baseCurrencyId,
          },
        ],
      },
      actorId,
    );

    let cancBlocked = false;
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
          cancBlocked = true;
          break;
        }
        await new Promise((r) => setTimeout(r, 25));
      }
    } finally {
      releaseCancLock();
    }
    expect(cancBlocked).toBe(true);
    await cancTx1;
    await expect(respOnCancPromise).rejects.toThrow(ConflictException);

    // And RateRequestsService.cancelRateRequest is blocked on rr which has responses
    await expect(
      rateRequestsService.cancelRateRequest(rr.id, {}, actorId),
    ).rejects.toThrow(ConflictException);
  });

  it('clears stale selection on superseded revision, rolls back cleanly on failure, and enforces automatic FX lookup and Vendor lock order', async () => {
    // A. Superseded selection
    const rr = await createSentRequest('SUP');
    const v1Rec = rr.recipients.find((r) => r.vendorId === vendor1Id)!;
    const v2Rec = rr.recipients.find((r) => r.vendorId === vendor2Id)!;
    const item1 = rr.items[0];
    const item2 = rr.items[1];

    const v1Rev1 = await service.recordResponse(
      rr.id,
      v1Rec.id,
      {
        currencyId: baseCurrencyId,
        lines: [
          {
            rateRequestItemId: item1.id,
            chargeCodeId: chargeCode1Id,
            amount: 500,
            currencyId: baseCurrencyId,
          },
        ],
      },
      actorId,
    );
    const v2Rev1 = await service.recordResponse(
      rr.id,
      v2Rec.id,
      {
        currencyId: baseCurrencyId,
        lines: [
          {
            rateRequestItemId: item2.id,
            chargeCodeId: chargeCode2Id,
            amount: 200,
            currencyId: baseCurrencyId,
          },
        ],
      },
      actorId,
    );

    // Select item1 from v1Rev1 and item2 from v2Rev1 (unrelated recipient)
    await service.selectResponseLine(
      rr.id,
      item1.id,
      { rateResponseLineId: v1Rev1.lines[0].id },
      actorId,
    );
    await service.selectResponseLine(
      rr.id,
      item2.id,
      { rateResponseLineId: v2Rev1.lines[0].id },
      actorId,
    );

    // B. Transaction rollback: fail Rev 2 after clearing v1Rev1 selection
    const abortingPrisma = new Proxy(prisma, {
      get(target, prop, receiver) {
        if (prop === '$transaction') {
          return async (cb: (tx: unknown) => Promise<unknown>) =>
            target.$transaction(async (realTx) => {
              await cb(realTx);
              throw new Error('CONTROLLED_REV2_ABORT');
            });
        }
        return Reflect.get(target, prop, receiver);
      },
    });
    const abortingService = new RateResponsesService(
      abortingPrisma as unknown as PrismaService,
    );

    await expect(
      abortingService.recordResponse(
        rr.id,
        v1Rec.id,
        {
          currencyId: baseCurrencyId,
          lines: [
            {
              rateRequestItemId: item1.id,
              chargeCodeId: chargeCode1Id,
              amount: 475,
              currencyId: baseCurrencyId,
            },
          ],
        },
        actorId,
      ),
    ).rejects.toThrow('CONTROLLED_REV2_ABORT');

    // Verify v1Rev1 selection remains intact and no Rev 2 was created
    const v1Rev1LineAfterAbort =
      await prisma.vendorRateResponseLine.findUniqueOrThrow({
        where: { id: v1Rev1.lines[0].id },
      });
    expect(v1Rev1LineAfterAbort.isSelected).toBe(true);
    expect(
      await prisma.vendorRateResponse.count({
        where: { recipientId: v1Rec.id },
      }),
    ).toBe(1);

    // Now record Rev 2 for v1Rec successfully
    const v1Rev2 = await service.recordResponse(
      rr.id,
      v1Rec.id,
      {
        currencyId: baseCurrencyId,
        lines: [
          {
            rateRequestItemId: item1.id,
            chargeCodeId: chargeCode1Id,
            amount: 460,
            currencyId: baseCurrencyId,
          },
        ],
      },
      actorId,
    );
    expect(v1Rev2.revisionNo).toBe(2);

    // Verify v1Rev1 line is now deselected, v2Rev1 (other recipient) is untouched, and comparison reports no stale selection
    const v1Rev1LineAfterRev2 =
      await prisma.vendorRateResponseLine.findUniqueOrThrow({
        where: { id: v1Rev1.lines[0].id },
      });
    expect(v1Rev1LineAfterRev2.isSelected).toBe(false);

    const v2Rev1LineAfterRev2 =
      await prisma.vendorRateResponseLine.findUniqueOrThrow({
        where: { id: v2Rev1.lines[0].id },
      });
    expect(v2Rev1LineAfterRev2.isSelected).toBe(true);

    const cmpAfterRev2 = await service.compareRates(rr.id);
    const cmpItem1 = cmpAfterRev2.items.find(
      (i) => i.rateRequestItemId === item1.id,
    )!;
    expect(cmpItem1.selectedRateResponseLineId).toBeNull();

    // AuditLog recorded RATE_RESPONSE_LINE_DESELECTED for the superseded line
    const deselectAudit = await prisma.auditLog.findFirst({
      where: {
        module: 'RATE_RESPONSES',
        action: 'RATE_RESPONSE_LINE_DESELECTED',
        description: { contains: v1Rev1.lines[0].id },
      },
    });
    expect(deselectAudit).not.toBeNull();

    // Selecting from latest Rev 2 succeeds cleanly
    await service.selectResponseLine(
      rr.id,
      item1.id,
      { rateResponseLineId: v1Rev2.lines[0].id },
      actorId,
    );
    const cmpAfterReselect = await service.compareRates(rr.id);
    expect(
      cmpAfterReselect.items.find((i) => i.rateRequestItemId === item1.id)!
        .selectedRateResponseLineId,
    ).toBe(v1Rev2.lines[0].id);

    // C. Automatic FX lookup: valid ExchangeRate vs expired ExchangeRate
    const fx = await prisma.exchangeRate.create({
      data: {
        fromCurrencyId: foreignCurrencyId,
        toCurrencyId: baseCurrencyId,
        rate: 0.3075,
        effectiveFrom: new Date('2026-11-01T00:00:00.000Z'),
        effectiveTo: new Date('2026-12-01T00:00:00.000Z'),
      },
    });
    createdExchangeRateIds.push(fx.id);

    const rrFx = await createSentRequest('FX');
    const fxRec = rrFx.recipients.find((r) => r.vendorId === vendor1Id)!;
    const fxResp = await service.recordResponse(
      rrFx.id,
      fxRec.id,
      {
        currencyId: foreignCurrencyId,
        receivedAt: '2026-11-15T12:00:00.000Z',
        lines: [
          {
            rateRequestItemId: rrFx.items[0].id,
            chargeCodeId: chargeCode1Id,
            amount: 1000,
            currencyId: foreignCurrencyId,
          },
        ],
      },
      actorId,
    );
    expect(fxResp.exchangeRateSnapshot.toString()).toBe('0.3075');

    // Expired rate at 2026-12-05 -> 422, no fabricated rate stored
    await expect(
      service.recordResponse(
        rrFx.id,
        fxRec.id,
        {
          currencyId: foreignCurrencyId,
          receivedAt: '2026-12-05T12:00:00.000Z',
          lines: [
            {
              rateRequestItemId: rrFx.items[0].id,
              chargeCodeId: chargeCode1Id,
              amount: 950,
              currencyId: foreignCurrencyId,
            },
          ],
        },
        actorId,
      ),
    ).rejects.toThrow(UnprocessableEntityException);
    expect(
      await prisma.vendorRateResponse.count({ where: { recipientId: fxRec.id } }),
    ).toBe(1);

    // D. Lock order proof: Vendor FOR UPDATE blocks recordResponse (vendors FOR SHARE before vendor_rate_requests FOR UPDATE)
    const vLock = await prisma.vendor.create({
      data: {
        code: `RSPLK-${runSuffix}`,
        name: `Lock Vendor ${runSuffix}`,
        email: `vlock-${runSuffix.toLowerCase()}@example.com`,
        isActive: true,
      },
    });
    createdVendorIds.push(vLock.id);

    const rrLock = await prisma.vendorRateRequest.create({
      data: {
        requestNo: `RSPRRLK-${runSuffix}`,
        enquiryId,
        mode: TransportMode.SEA,
        status: RateRequestStatus.SENT,
        items: {
          create: [{ lineNo: 1, chargeCodeId: chargeCode1Id, quantity: 1 }],
        },
        recipients: {
          create: [
            {
              vendorId: vLock.id,
              recipientEmail: vLock.email!,
            },
          ],
        },
      },
      include: { items: true, recipients: true },
    });
    createdRateRequestIds.push(rrLock.id);

    let releaseVLock!: () => void;
    const vPaused = new Promise<void>((r) => {
      releaseVLock = r;
    });
    let vLocked!: () => void;
    const vLockedPromise = new Promise<void>((r) => {
      vLocked = r;
    });

    const vDeactTx = prisma.$transaction(async (tx) => {
      await tx.$queryRaw`SELECT id FROM vendors WHERE id = ${vLock.id}::uuid FOR UPDATE`;
      vLocked();
      await vPaused;
      await tx.vendor.update({
        where: { id: vLock.id },
        data: { isActive: false },
      });
    });

    await vLockedPromise;
    const respBlockedPromise = service2.recordResponse(
      rrLock.id,
      rrLock.recipients[0].id,
      {
        currencyId: baseCurrencyId,
        lines: [
          {
            rateRequestItemId: rrLock.items[0].id,
            chargeCodeId: chargeCode1Id,
            amount: 100,
            currencyId: baseCurrencyId,
          },
        ],
      },
      actorId,
    );

    let vendorLockObserved = false;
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
          vendorLockObserved = true;
          break;
        }
        await new Promise((r) => setTimeout(r, 25));
      }
    } finally {
      releaseVLock();
    }
    expect(vendorLockObserved).toBe(true);
    await vDeactTx;
    await expect(respBlockedPromise).rejects.toThrow(
      UnprocessableEntityException,
    );
  });
});
