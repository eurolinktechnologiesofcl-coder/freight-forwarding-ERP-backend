import {
  ConflictException,
  NotFoundException,
  UnprocessableEntityException,
} from '@nestjs/common';
import {
  ChargeCategory,
  CostingVersionStatus,
  EnquiryStatus,
  PrismaClient,
  RateRequestStatus,
  TransportMode,
} from '@prisma/client';
import { randomUUID } from 'node:crypto';
import { PrismaService } from '../database/prisma.service.js';
import { RateResponsesService } from '../rate-responses/rate-responses.service.js';
import { CostingsService } from './costings.service.js';

const testDbUrl = process.env.TEST_DATABASE_URL;

describe.skipIf(!testDbUrl)('Costings PostgreSQL Integration', () => {
  let prisma: PrismaClient;
  let prisma2: PrismaClient;
  let prisma3: PrismaClient;
  let service: CostingsService;
  let service2: CostingsService;
  let rateResponsesService: RateResponsesService;

  const runSuffix = randomUUID().slice(0, 6).toUpperCase();
  const testStartTime = new Date();
  let actorId: string;
  let customerId: string;
  let enquiryId: string;
  let otherEnquiryId: string;
  let baseCurrencyId: string;
  let foreignCurrencyId: string;
  let inactiveCurrencyId: string;
  let chargeCode1Id: string;
  let chargeCode2Id: string;
  let inactiveChargeCodeId: string;
  let vendor1Id: string;
  let agent1Id: string;
  let rateRequestId: string;
  let otherRateRequestId: string;

  const createdCostingIds: string[] = [];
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

    service = new CostingsService(prisma as unknown as PrismaService);
    service2 = new CostingsService(prisma2 as unknown as PrismaService);
    rateResponsesService = new RateResponsesService(
      prisma as unknown as PrismaService,
    );

    const admin = await prisma.user.findFirstOrThrow({
      where: { isActive: true },
      orderBy: { createdAt: 'asc' },
    });
    actorId = admin.id;

    const cust = await prisma.customer.create({
      data: {
        code: `CSTCU-${runSuffix}`,
        name: `Costing Customer ${runSuffix}`,
        isActive: true,
      },
    });
    customerId = cust.id;

    const enq1 = await prisma.salesEnquiry.create({
      data: {
        enquiryNo: `CSTENQ1-${runSuffix}`,
        customerId,
        mode: TransportMode.SEA,
        status: EnquiryStatus.OPEN,
      },
    });
    enquiryId = enq1.id;

    const enq2 = await prisma.salesEnquiry.create({
      data: {
        enquiryNo: `CSTENQ2-${runSuffix}`,
        customerId,
        mode: TransportMode.AIR,
        status: EnquiryStatus.OPEN,
      },
    });
    otherEnquiryId = enq2.id;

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

    const fCurr = await prisma.currency.create({
      data: {
        code: `CF${runSuffix.slice(0, 4)}`,
        name: `Costing Foreign ${runSuffix}`,
        decimalPlaces: 2,
        isBase: false,
        isActive: true,
      },
    });
    foreignCurrencyId = fCurr.id;
    createdCurrencyIds.push(fCurr.id);

    const iCurr = await prisma.currency.create({
      data: {
        code: `CI${runSuffix.slice(0, 4)}`,
        name: `Costing Inactive ${runSuffix}`,
        decimalPlaces: 2,
        isBase: false,
        isActive: false,
      },
    });
    inactiveCurrencyId = iCurr.id;
    createdCurrencyIds.push(iCurr.id);

    const cc1 = await prisma.chargeCode.create({
      data: {
        code: `CSTCC1-${runSuffix}`,
        name: `Ocean Freight ${runSuffix}`,
        category: ChargeCategory.FREIGHT,
        isActive: true,
      },
    });
    chargeCode1Id = cc1.id;
    createdChargeCodeIds.push(cc1.id);

    const cc2 = await prisma.chargeCode.create({
      data: {
        code: `CSTCC2-${runSuffix}`,
        name: `Documentation ${runSuffix}`,
        category: ChargeCategory.DOCUMENTATION,
        isActive: true,
      },
    });
    chargeCode2Id = cc2.id;
    createdChargeCodeIds.push(cc2.id);

    const ccIn = await prisma.chargeCode.create({
      data: {
        code: `CSTCCI-${runSuffix}`,
        name: `Inactive Charge ${runSuffix}`,
        category: ChargeCategory.OTHER,
        isActive: false,
      },
    });
    inactiveChargeCodeId = ccIn.id;
    createdChargeCodeIds.push(ccIn.id);

    const v1 = await prisma.vendor.create({
      data: {
        code: `CSTV1-${runSuffix}`,
        name: `Costing Vendor 1 ${runSuffix}`,
        email: `cv1-${runSuffix.toLowerCase()}@example.com`,
        isActive: true,
      },
    });
    vendor1Id = v1.id;
    createdVendorIds.push(v1.id);

    const a1 = await prisma.agent.create({
      data: {
        code: `CSTA1-${runSuffix}`,
        name: `Costing Agent 1 ${runSuffix}`,
        isActive: true,
        emails: {
          create: {
            email: `ca1-${runSuffix.toLowerCase()}@example.com`,
            isPrimary: true,
            isActive: true,
          },
        },
      },
    });
    agent1Id = a1.id;
    createdAgentIds.push(a1.id);

    const rr1 = await prisma.vendorRateRequest.create({
      data: {
        requestNo: `CSTRR1-${runSuffix}`,
        enquiryId,
        mode: TransportMode.SEA,
        status: RateRequestStatus.SENT,
        items: {
          create: [
            { lineNo: 1, chargeCodeId: chargeCode1Id, quantity: 1 },
            { lineNo: 2, chargeCodeId: chargeCode2Id, quantity: 1 },
          ],
        },
        recipients: {
          create: [
            {
              vendorId: vendor1Id,
              recipientEmail: `cv1-${runSuffix.toLowerCase()}@example.com`,
            },
            {
              agentId: agent1Id,
              recipientEmail: `ca1-${runSuffix.toLowerCase()}@example.com`,
            },
          ],
        },
      },
    });
    rateRequestId = rr1.id;
    createdRateRequestIds.push(rr1.id);

    const rrOther = await prisma.vendorRateRequest.create({
      data: {
        requestNo: `CSTRR2-${runSuffix}`,
        enquiryId: otherEnquiryId,
        mode: TransportMode.AIR,
        status: RateRequestStatus.SENT,
        items: {
          create: [{ lineNo: 1, chargeCodeId: chargeCode1Id, quantity: 1 }],
        },
        recipients: {
          create: [
            {
              vendorId: vendor1Id,
              recipientEmail: `cv1-${runSuffix.toLowerCase()}@example.com`,
            },
          ],
        },
      },
    });
    otherRateRequestId = rrOther.id;
    createdRateRequestIds.push(rrOther.id);
  });

  afterAll(async () => {
    if (createdCostingIds.length > 0) {
      await prisma.costingLine.deleteMany({
        where: { costingVersion: { costingId: { in: createdCostingIds } } },
      });
      await prisma.costing.updateMany({
        where: { id: { in: createdCostingIds } },
        data: { currentVersionId: null },
      });
      await prisma.costingVersion.deleteMany({
        where: { costingId: { in: createdCostingIds } },
      });
      await prisma.costing.deleteMany({
        where: { id: { in: createdCostingIds } },
      });
    }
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
    await prisma.salesEnquiry.deleteMany({
      where: { id: { in: [enquiryId, otherEnquiryId] } },
    });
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
        module: { in: ['COSTINGS', 'RATE_RESPONSES'] },
        createdAt: { gte: testStartTime },
      },
    });
    await prisma.$disconnect();
    await prisma2.$disconnect();
    await prisma3.$disconnect();
  });

  it('creates costing + draft v1 with Vendor/Agent response attribution, lists/details, updates draft, and enforces locks/rollback', async () => {
    const rrFull = await prisma.vendorRateRequest.findUniqueOrThrow({
      where: { id: rateRequestId },
      include: { items: { orderBy: { lineNo: 'asc' } }, recipients: true },
    });
    const rrOtherFull = await prisma.vendorRateRequest.findUniqueOrThrow({
      where: { id: otherRateRequestId },
      include: { items: true, recipients: true },
    });

    const vRec = rrFull.recipients.find((r) => r.vendorId === vendor1Id)!;
    const aRec = rrFull.recipients.find((r) => r.agentId === agent1Id)!;
    const item1 = rrFull.items[0];
    const item2 = rrFull.items[1];

    // Record Vendor & Agent responses and select item1 (Vendor) and item2 (Agent)
    const vResp = await rateResponsesService.recordResponse(
      rateRequestId,
      vRec.id,
      {
        currencyId: baseCurrencyId,
        lines: [
          {
            rateRequestItemId: item1.id,
            chargeCodeId: chargeCode1Id,
            amount: 400,
            currencyId: baseCurrencyId,
          },
          {
            rateRequestItemId: item2.id,
            chargeCodeId: chargeCode2Id,
            amount: 90,
            currencyId: baseCurrencyId,
          },
        ],
      },
      actorId,
    );
    const aResp = await rateResponsesService.recordResponse(
      rateRequestId,
      aRec.id,
      {
        currencyId: baseCurrencyId,
        lines: [
          {
            rateRequestItemId: item2.id,
            chargeCodeId: chargeCode2Id,
            amount: 80,
            currencyId: baseCurrencyId,
          },
        ],
      },
      actorId,
    );
    const otherResp = await rateResponsesService.recordResponse(
      otherRateRequestId,
      rrOtherFull.recipients[0].id,
      {
        currencyId: baseCurrencyId,
        lines: [
          {
            rateRequestItemId: rrOtherFull.items[0].id,
            chargeCodeId: chargeCode1Id,
            amount: 300,
            currencyId: baseCurrencyId,
          },
        ],
      },
      actorId,
    );

    await rateResponsesService.selectResponseLine(
      rateRequestId,
      item1.id,
      { rateResponseLineId: vResp.lines[0].id },
      actorId,
    );
    await rateResponsesService.selectResponseLine(
      rateRequestId,
      item2.id,
      { rateResponseLineId: aResp.lines[0].id },
      actorId,
    );
    await rateResponsesService.selectResponseLine(
      otherRateRequestId,
      rrOtherFull.items[0].id,
      { rateResponseLineId: otherResp.lines[0].id },
      actorId,
    );

    // Reject inactive currency, inactive chargeCode, unselected response line, cross-enquiry response line, and Vendor on Agent line
    await expect(
      service.createCosting(
        {
          costingNo: `CST-INAC-${runSuffix}`,
          enquiryId,
          currencyId: inactiveCurrencyId,
          exchangeRateSnapshot: 1,
          validUntil: '2026-12-31',
        },
        actorId,
      ),
    ).rejects.toThrow(UnprocessableEntityException);

    await expect(
      service.createCosting(
        {
          costingNo: `CST-CC-${runSuffix}`,
          enquiryId,
          currencyId: baseCurrencyId,
          validUntil: '2026-12-31',
          lines: [
            {
              lineNo: 1,
              chargeCodeId: inactiveChargeCodeId,
              buyingRate: 10,
              sellingRate: 20,
              currencyId: baseCurrencyId,
            },
          ],
        },
        actorId,
      ),
    ).rejects.toThrow(UnprocessableEntityException);

    // Unselected vResp.lines[1] -> 422
    await expect(
      service.createCosting(
        {
          costingNo: `CST-UNSEL-${runSuffix}`,
          enquiryId,
          currencyId: baseCurrencyId,
          validUntil: '2026-12-31',
          lines: [
            {
              lineNo: 1,
              chargeCodeId: chargeCode2Id,
              vendorRateResponseLineId: vResp.lines[1].id,
              buyingRate: 90,
              sellingRate: 100,
              currencyId: baseCurrencyId,
            },
          ],
        },
        actorId,
      ),
    ).rejects.toThrow(UnprocessableEntityException);

    // Cross-enquiry response line -> 422
    await expect(
      service.createCosting(
        {
          costingNo: `CST-XENQ-${runSuffix}`,
          enquiryId,
          currencyId: baseCurrencyId,
          validUntil: '2026-12-31',
          lines: [
            {
              lineNo: 1,
              chargeCodeId: chargeCode1Id,
              vendorRateResponseLineId: otherResp.lines[0].id,
              buyingRate: 300,
              sellingRate: 350,
              currencyId: baseCurrencyId,
            },
          ],
        },
        actorId,
      ),
    ).rejects.toThrow(UnprocessableEntityException);

    // Assigning vendorId to Agent response line -> 422
    await expect(
      service.createCosting(
        {
          costingNo: `CST-AGV-${runSuffix}`,
          enquiryId,
          currencyId: baseCurrencyId,
          validUntil: '2026-12-31',
          lines: [
            {
              lineNo: 1,
              chargeCodeId: chargeCode2Id,
              vendorId: vendor1Id,
              vendorRateResponseLineId: aResp.lines[0].id,
              buyingRate: 80,
              sellingRate: 100,
              currencyId: baseCurrencyId,
            },
          ],
        },
        actorId,
      ),
    ).rejects.toThrow(UnprocessableEntityException);

    // Create valid Costing with: line 1 from Vendor response, line 2 from Agent response (vendorId null), line 3 manual
    const created = await service.createCosting(
      {
        costingNo: `cst-main-${runSuffix}`,
        enquiryId,
        currencyId: baseCurrencyId,
        marginPercent: 20,
        validUntil: '2026-12-31',
        lines: [
          {
            lineNo: 1,
            chargeCodeId: chargeCode1Id,
            vendorRateResponseLineId: vResp.lines[0].id,
            buyingRate: 400,
            sellingRate: 480,
            currencyId: baseCurrencyId,
          },
          {
            lineNo: 2,
            chargeCodeId: chargeCode2Id,
            vendorRateResponseLineId: aResp.lines[0].id,
            buyingRate: 80,
            sellingRate: 110,
            currencyId: baseCurrencyId,
          },
          {
            lineNo: 3,
            chargeCodeId: chargeCode2Id,
            buyingRate: 20,
            sellingRate: 30,
            currencyId: baseCurrencyId,
          },
        ],
      },
      actorId,
    );
    createdCostingIds.push(created.id);

    expect(created.costingNo).toBe(`CST-MAIN-${runSuffix}`);
    expect(created.versions).toHaveLength(1);
    const v1 = created.versions[0];
    expect(v1.versionNo).toBe(1);
    expect(v1.status).toBe(CostingVersionStatus.DRAFT);
    expect(v1.isLocked).toBe(false);
    expect(v1.totalBuying.toString()).toBe('500');
    expect(v1.marginAmount.toString()).toBe('120');
    expect(v1.totalSelling.toString()).toBe('620');
    expect(v1.lines[0].vendorId).toBe(vendor1Id);
    expect(v1.lines[1].vendorId).toBeNull(); // Agent response never gets a false Vendor!
    expect(v1.lines[2].vendorRateResponseLineId).toBeNull();

    // List & Detail
    const listed = await service.listCostings({
      enquiryId,
      status: CostingVersionStatus.DRAFT,
      search: `CST-MAIN-${runSuffix}`,
    });
    expect(listed.data.map((c) => c.id)).toContain(created.id);

    // Update draft version header & lines
    const updated = await service.updateDraftVersion(
      created.id,
      v1.id,
      {
        marginPercent: 20,
        validUntil: '2027-01-15',
        lines: [
          {
            lineNo: 1,
            chargeCodeId: chargeCode1Id,
            vendorRateResponseLineId: vResp.lines[0].id,
            buyingRate: 400,
            sellingRate: 500,
            currencyId: baseCurrencyId,
          },
        ],
      },
      actorId,
    );
    expect(updated.versions[0].totalBuying.toString()).toBe('400');
    expect(updated.versions[0].totalSelling.toString()).toBe('500');
    expect(updated.versions[0].lines).toHaveLength(1);

    // Parent/child ownership check: wrong costingId -> 404
    await expect(
      service.updateDraftVersion(
        randomUUID(),
        v1.id,
        { validUntil: '2027-02-01' },
        actorId,
      ),
    ).rejects.toThrow(NotFoundException);

    // Locked / non-DRAFT edit rejected with 409
    await prisma.costingVersion.update({
      where: { id: v1.id },
      data: { isLocked: true, status: CostingVersionStatus.APPROVED },
    });
    await expect(
      service.updateDraftVersion(
        created.id,
        v1.id,
        { validUntil: '2027-02-01' },
        actorId,
      ),
    ).rejects.toThrow(ConflictException);

    // Create sequential v2 while v1 stays preserved and locked
    const withV2 = await service.createVersion(
      created.id,
      {
        currencyId: foreignCurrencyId,
        exchangeRateSnapshot: 0.305,
        marginPercent: 20,
        validUntil: '2027-03-01',
        lines: [
          {
            lineNo: 1,
            chargeCodeId: chargeCode1Id,
            buyingRate: 1200,
            sellingRate: 1500,
            currencyId: foreignCurrencyId,
            exchangeRateSnapshot: 0.305,
          },
        ],
      },
      actorId,
    );
    expect(withV2.versions.map((v) => v.versionNo)).toEqual([2, 1]);
    expect(withV2.currentVersionId).toBe(withV2.versions[0].id);

    // AuditLog rollback on invalid actorId
    const rbNo = `CST-RB-${runSuffix}`;
    await expect(
      service.createCosting(
        {
          costingNo: rbNo,
          enquiryId,
          currencyId: baseCurrencyId,
          validUntil: '2026-12-31',
        },
        randomUUID(),
      ),
    ).rejects.toThrow();
    expect(
      await prisma.costing.findUnique({ where: { costingNo: rbNo } }),
    ).toBeNull();
  });

  it('serializes concurrent CostingVersion creation across independent connections via Costing FOR UPDATE', async () => {
    const base = await service.createCosting(
      {
        costingNo: `CST-CONC-${runSuffix}`,
        enquiryId,
        currencyId: baseCurrencyId,
        validUntil: '2026-12-31',
      },
      actorId,
    );
    createdCostingIds.push(base.id);

    let releaseLock!: () => void;
    const paused = new Promise<void>((r) => {
      releaseLock = r;
    });
    let locked!: () => void;
    const lockedPromise = new Promise<void>((r) => {
      locked = r;
    });

    const tx1 = prisma.$transaction(async (tx) => {
      await tx.$queryRaw`SELECT id FROM costings WHERE id = ${base.id}::uuid FOR UPDATE`;
      locked();
      await paused;
      const v2 = await tx.costingVersion.create({
        data: {
          costingId: base.id,
          versionNo: 2,
          currencyId: baseCurrencyId,
          exchangeRateSnapshot: 1,
          totalBuying: 0,
          marginAmount: 0,
          marginPercent: 0,
          totalSelling: 0,
          validUntil: new Date('2026-12-31T00:00:00.000Z'),
          status: CostingVersionStatus.DRAFT,
          isLocked: false,
          createdById: actorId,
        },
      });
      await tx.costing.update({
        where: { id: base.id },
        data: { currentVersionId: v2.id },
      });
      return v2;
    });

    await lockedPromise;
    const v3Promise = service2.createVersion(
      base.id,
      {
        currencyId: baseCurrencyId,
        validUntil: '2027-01-31',
      },
      actorId,
    );

    let blockedObserved = false;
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
            AND a.query LIKE '%costings%'
            AND COALESCE(array_length(pg_blocking_pids(a.pid), 1), 0) > 0
        `;
        if (blocked.length > 0 && blocked[0].blocking_pids.length > 0) {
          blockedObserved = true;
          break;
        }
        await new Promise((r) => setTimeout(r, 25));
      }
    } finally {
      releaseLock();
    }

    expect(blockedObserved).toBe(true);
    await tx1;
    const afterV3 = await v3Promise;
    expect(afterV3.versions.map((v) => v.versionNo)).toEqual([3, 2, 1]);
  });

  it('enforces line margin Decimal precision, marginPercent consistency, FX lookup, and mixed-currency totals', async () => {
    // 1. Line margin Decimal precision (0.1 + 0.2 = 0.3) and mismatch rejection
    await expect(
      service.createCosting(
        {
          costingNo: `CST-LMBAD-${runSuffix}`,
          enquiryId,
          currencyId: baseCurrencyId,
          marginPercent: 10,
          validUntil: '2026-12-31',
          lines: [
            {
              lineNo: 1,
              chargeCodeId: chargeCode1Id,
              buyingRate: 100,
              margin: 15,
              sellingRate: 120,
              currencyId: baseCurrencyId,
            },
          ],
        },
        actorId,
      ),
    ).rejects.toThrow(UnprocessableEntityException);

    // 2. Zero margin with omitted marginPercent -> accepted as 0; non-zero with omitted -> 422; sign mismatch -> 422
    const zeroMarginCosting = await service.createCosting(
      {
        costingNo: `CST-ZMP-${runSuffix}`,
        enquiryId,
        currencyId: baseCurrencyId,
        validUntil: '2026-12-31',
        lines: [
          {
            lineNo: 1,
            chargeCodeId: chargeCode1Id,
            buyingRate: 0.1,
            margin: 0,
            sellingRate: 0.1,
            currencyId: baseCurrencyId,
          },
        ],
      },
      actorId,
    );
    createdCostingIds.push(zeroMarginCosting.id);
    expect(zeroMarginCosting.versions[0].marginPercent.toString()).toBe('0');

    await expect(
      service.createCosting(
        {
          costingNo: `CST-NZMP-${runSuffix}`,
          enquiryId,
          currencyId: baseCurrencyId,
          validUntil: '2026-12-31',
          lines: [
            {
              lineNo: 1,
              chargeCodeId: chargeCode1Id,
              buyingRate: 0.1,
              margin: 0.2,
              sellingRate: 0.3,
              currencyId: baseCurrencyId,
            },
          ],
        },
        actorId,
      ),
    ).rejects.toThrow(UnprocessableEntityException);

    await expect(
      service.createCosting(
        {
          costingNo: `CST-SIGN-${runSuffix}`,
          enquiryId,
          currencyId: baseCurrencyId,
          marginPercent: -5,
          validUntil: '2026-12-31',
          lines: [
            {
              lineNo: 1,
              chargeCodeId: chargeCode1Id,
              buyingRate: 100,
              sellingRate: 120,
              currencyId: baseCurrencyId,
            },
          ],
        },
        actorId,
      ),
    ).rejects.toThrow(UnprocessableEntityException);

    // 3. Automatic ExchangeRate lookup (expired rejected, active succeeds) + mixed-currency conversion
    const expiredRate = await prisma.exchangeRate.create({
      data: {
        fromCurrencyId: foreignCurrencyId,
        toCurrencyId: baseCurrencyId,
        rate: 0.3,
        effectiveFrom: new Date('2020-01-01T00:00:00.000Z'),
        effectiveTo: new Date('2020-12-31T00:00:00.000Z'),
      },
    });
    createdExchangeRateIds.push(expiredRate.id);

    await expect(
      service.createCosting(
        {
          costingNo: `CST-FXEXP-${runSuffix}`,
          enquiryId,
          currencyId: baseCurrencyId,
          marginPercent: 20,
          validUntil: '2026-12-31',
          lines: [
            {
              lineNo: 1,
              chargeCodeId: chargeCode1Id,
              buyingRate: 100,
              sellingRate: 120,
              currencyId: foreignCurrencyId,
            },
          ],
        },
        actorId,
      ),
    ).rejects.toThrow(UnprocessableEntityException);

    const activeRate = await prisma.exchangeRate.create({
      data: {
        fromCurrencyId: foreignCurrencyId,
        toCurrencyId: baseCurrencyId,
        rate: 0.31,
        effectiveFrom: new Date('2024-01-01T00:00:00.000Z'),
        effectiveTo: null,
      },
    });
    createdExchangeRateIds.push(activeRate.id);

    const mixedCosting = await service.createCosting(
      {
        costingNo: `CST-FXOK-${runSuffix}`,
        enquiryId,
        currencyId: baseCurrencyId,
        marginPercent: 20,
        validUntil: '2026-12-31',
        lines: [
          {
            lineNo: 1,
            chargeCodeId: chargeCode1Id,
            buyingRate: 100,
            margin: 20,
            sellingRate: 120,
            currencyId: foreignCurrencyId,
          },
          {
            lineNo: 2,
            chargeCodeId: chargeCode2Id,
            buyingRate: 0.1,
            margin: 0.2,
            sellingRate: 0.3,
            currencyId: baseCurrencyId,
          },
        ],
      },
      actorId,
    );
    createdCostingIds.push(mixedCosting.id);
    // 100*0.31 + 0.1 = 31.1 buying; 120*0.31 + 0.3 = 37.5 selling; margin = 6.4
    expect(mixedCosting.versions[0].totalBuying.toString()).toBe('31.1');
    expect(mixedCosting.versions[0].totalSelling.toString()).toBe('37.5');
    expect(mixedCosting.versions[0].marginAmount.toString()).toBe('6.4');
    expect(
      mixedCosting.versions[0].lines[0].exchangeRateSnapshot.toString(),
    ).toBe('0.31');
  });

  it('enforces VendorRateResponseLine latest-revision, buyingRate/FX match, and lock serialization with RateResponsesService', async () => {
    const rrFull = await prisma.vendorRateRequest.findUniqueOrThrow({
      where: { id: rateRequestId },
      include: { items: { orderBy: { lineNo: 'asc' } }, recipients: true },
    });
    const vRec = rrFull.recipients.find((r) => r.vendorId === vendor1Id)!;
    const item1 = rrFull.items[0];

    // Record a new revision for vRec -> previous revision line becomes superseded & unselected
    const vRespRevNew = await rateResponsesService.recordResponse(
      rateRequestId,
      vRec.id,
      {
        currencyId: baseCurrencyId,
        exchangeRateSnapshot: 1,
        lines: [
          {
            rateRequestItemId: item1.id,
            chargeCodeId: chargeCode1Id,
            amount: 420,
            currencyId: baseCurrencyId,
          },
        ],
      },
      actorId,
    );
    await rateResponsesService.selectResponseLine(
      rateRequestId,
      item1.id,
      { rateResponseLineId: vRespRevNew.lines[0].id },
      actorId,
    );

    const prevRev = await prisma.vendorRateResponse.findFirstOrThrow({
      where: {
        recipientId: vRec.id,
        revisionNo: { lt: vRespRevNew.revisionNo },
      },
      include: { lines: true },
      orderBy: { revisionNo: 'desc' },
    });

    const prevLine = prevRev.lines.find((l) => l.rateRequestItemId === item1.id)!;

    // Superseded revision line rejected (even if forced selected in DB)
    await prisma.vendorRateResponseLine.updateMany({
      where: { rateRequestItemId: item1.id, isSelected: true },
      data: { isSelected: false },
    });
    await prisma.vendorRateResponseLine.update({
      where: { id: prevLine.id },
      data: { isSelected: true },
    });
    await expect(
      service.createCosting(
        {
          costingNo: `CST-SUP-${runSuffix}`,
          enquiryId,
          currencyId: baseCurrencyId,
          marginPercent: 10,
          validUntil: '2026-12-31',
          lines: [
            {
              lineNo: 1,
              chargeCodeId: chargeCode1Id,
              vendorRateResponseLineId: prevLine.id,
              buyingRate: Number(prevLine.amount),
              sellingRate: Number(prevLine.amount) + 10,
              currencyId: baseCurrencyId,
            },
          ],
        },
        actorId,
      ),
    ).rejects.toThrow(UnprocessableEntityException);
    await prisma.vendorRateResponseLine.update({
      where: { id: prevLine.id },
      data: { isSelected: false },
    });
    await rateResponsesService.selectResponseLine(
      rateRequestId,
      item1.id,
      { rateResponseLineId: vRespRevNew.lines[0].id },
      actorId,
    );

    // buyingRate mismatch vs respLine.amount -> 422
    await expect(
      service.createCosting(
        {
          costingNo: `CST-BRMIS-${runSuffix}`,
          enquiryId,
          currencyId: baseCurrencyId,
          marginPercent: 10,
          validUntil: '2026-12-31',
          lines: [
            {
              lineNo: 1,
              chargeCodeId: chargeCode1Id,
              vendorRateResponseLineId: vRespRevNew.lines[0].id,
              buyingRate: 421,
              sellingRate: 450,
              currencyId: baseCurrencyId,
            },
          ],
        },
        actorId,
      ),
    ).rejects.toThrow(UnprocessableEntityException);

    // exchangeRateSnapshot mismatch vs resp.exchangeRateSnapshot -> 422
    await expect(
      service.createCosting(
        {
          costingNo: `CST-FXMIS-${runSuffix}`,
          enquiryId,
          currencyId: baseCurrencyId,
          marginPercent: 10,
          validUntil: '2026-12-31',
          lines: [
            {
              lineNo: 1,
              chargeCodeId: chargeCode1Id,
              vendorRateResponseLineId: vRespRevNew.lines[0].id,
              buyingRate: 420,
              sellingRate: 450,
              currencyId: baseCurrencyId,
              exchangeRateSnapshot: 1.5,
            },
          ],
        },
        actorId,
      ),
    ).rejects.toThrow(UnprocessableEntityException);

    // Concurrent lock serialization: RateResponsesService holds VendorRateRequest FOR UPDATE while CostingsService requests FOR SHARE
    let releaseRrLock!: () => void;
    const pausedRr = new Promise<void>((r) => {
      releaseRrLock = r;
    });
    let rrLocked!: () => void;
    const rrLockedPromise = new Promise<void>((r) => {
      rrLocked = r;
    });

    const rrLockTx = prisma.$transaction(async (tx) => {
      await tx.$queryRaw`SELECT id FROM vendor_rate_requests WHERE id = ${rateRequestId}::uuid FOR UPDATE`;
      rrLocked();
      await pausedRr;
    });

    await rrLockedPromise;
    const costingConcurrentPromise = service2.createCosting(
      {
        costingNo: `CST-RRLOCK-${runSuffix}`,
        enquiryId,
        currencyId: baseCurrencyId,
        marginPercent: 10,
        validUntil: '2026-12-31',
        lines: [
          {
            lineNo: 1,
            chargeCodeId: chargeCode1Id,
            vendorRateResponseLineId: vRespRevNew.lines[0].id,
            buyingRate: 420,
            sellingRate: 462,
            currencyId: baseCurrencyId,
          },
        ],
      },
      actorId,
    );

    let rrBlockedObserved = false;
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
          rrBlockedObserved = true;
          break;
        }
        await new Promise((r) => setTimeout(r, 25));
      }
    } finally {
      releaseRrLock();
    }

    expect(rrBlockedObserved).toBe(true);
    await rrLockTx;
    const concCreated = await costingConcurrentPromise;
    createdCostingIds.push(concCreated.id);
    expect(concCreated.versions[0].totalBuying.toString()).toBe('420');
  });
});
