import {
  ConflictException,
  UnprocessableEntityException,
} from '@nestjs/common';
import {
  CostingVersionStatus,
  EnquiryStatus,
  LeadStatus,
  PortType,
  PrismaClient,
  QuotationStatus,
  RateRequestStatus,
  TransportMode,
} from '@prisma/client';
import { randomUUID } from 'node:crypto';
import { CustomersService } from '../customers/customers.service.js';
import { PrismaService } from '../database/prisma.service.js';
import { LeadsService } from '../leads/leads.service.js';
import type { EmailProvider } from '../notifications/email-provider.interface.js';
import { EnquiriesService } from './enquiries.service.js';

const testDbUrl = process.env.TEST_DATABASE_URL;

describe.skipIf(!testDbUrl)('Enquiries PostgreSQL Integration', () => {
  let prisma: PrismaClient;
  let prisma2: PrismaClient;
  let prisma3: PrismaClient;
  let service: EnquiriesService;
  let service2: EnquiriesService;
  let customersService: CustomersService;
  let leadsService: LeadsService;
  let leadsService2: LeadsService;

  const runSuffix = randomUUID().slice(0, 6).toUpperCase();
  const testStartTime = new Date();
  let actorId: string;
  let secondUserId: string;
  let inactiveUserId: string;
  let countryId: string;
  let activePort1Id: string;
  let activePort2Id: string;
  let inactivePortId: string;
  let activeIncotermId: string;
  let inactiveIncotermId: string;
  let activeCurrencyId: string;
  let activeChargeCodeId: string;

  const createdCustomerIds: string[] = [];
  const createdLeadIds: string[] = [];
  const createdEnquiryIds: string[] = [];
  const createdPortIds: string[] = [];
  const createdIncotermIds: string[] = [];
  const createdUserIds: string[] = [];

  beforeAll(async () => {
    prisma = new PrismaClient();
    prisma2 = new PrismaClient();
    prisma3 = new PrismaClient();
    await prisma.$connect();
    await prisma2.$connect();
    await prisma3.$connect();

    service = new EnquiriesService(prisma as unknown as PrismaService);
    service2 = new EnquiriesService(prisma2 as unknown as PrismaService);
    customersService = new CustomersService(prisma as unknown as PrismaService);

    const emailProviderMock: EmailProvider = {
      sendEmail: async () => ({
        status: 'ACCEPTED_BY_SMTP',
        providerMessageId: 'msg-1',
      }),
    };
    leadsService = new LeadsService(
      prisma as unknown as PrismaService,
      emailProviderMock,
    );
    leadsService2 = new LeadsService(
      prisma2 as unknown as PrismaService,
      emailProviderMock,
    );

    const admin = await prisma.user.findFirstOrThrow({
      where: { isActive: true },
      orderBy: { createdAt: 'asc' },
    });
    actorId = admin.id;

    const u2 = await prisma.user.create({
      data: {
        email: `enq-active-${runSuffix.toLowerCase()}@example.com`,
        name: `Enq Active ${runSuffix}`,
        passwordHash: 'hash',
        isActive: true,
      },
    });
    secondUserId = u2.id;
    createdUserIds.push(u2.id);

    const uInactive = await prisma.user.create({
      data: {
        email: `enq-inactive-${runSuffix.toLowerCase()}@example.com`,
        name: `Enq Inactive ${runSuffix}`,
        passwordHash: 'hash',
        isActive: false,
      },
    });
    inactiveUserId = uInactive.id;
    createdUserIds.push(uInactive.id);

    const country = await prisma.country.findFirstOrThrow({
      where: { isActive: true },
    });
    countryId = country.id;

    const p1 = await prisma.port.create({
      data: {
        code: `EP1-${runSuffix}`,
        name: `Enq Port 1 ${runSuffix}`,
        portType: PortType.SEA,
        countryId,
        isActive: true,
      },
    });
    activePort1Id = p1.id;
    createdPortIds.push(p1.id);

    const p2 = await prisma.port.create({
      data: {
        code: `EP2-${runSuffix}`,
        name: `Enq Port 2 ${runSuffix}`,
        portType: PortType.SEA,
        countryId,
        isActive: true,
      },
    });
    activePort2Id = p2.id;
    createdPortIds.push(p2.id);

    const pInactive = await prisma.port.create({
      data: {
        code: `EPI-${runSuffix}`,
        name: `Enq Inactive Port ${runSuffix}`,
        portType: PortType.SEA,
        countryId,
        isActive: false,
      },
    });
    inactivePortId = pInactive.id;
    createdPortIds.push(pInactive.id);

    const inc1 = await prisma.incoterm.create({
      data: {
        code: `I1${runSuffix.slice(0, 6)}`,
        name: `Incoterm Active ${runSuffix}`,
        isActive: true,
      },
    });
    activeIncotermId = inc1.id;
    createdIncotermIds.push(inc1.id);

    const inc2 = await prisma.incoterm.create({
      data: {
        code: `I2${runSuffix.slice(0, 6)}`,
        name: `Incoterm Inactive ${runSuffix}`,
        isActive: false,
      },
    });
    inactiveIncotermId = inc2.id;
    createdIncotermIds.push(inc2.id);

    const curr = await prisma.currency.findFirstOrThrow({
      where: { isActive: true },
    });
    activeCurrencyId = curr.id;

    const cc = await prisma.chargeCode.findFirstOrThrow({
      where: { isActive: true },
    });
    activeChargeCodeId = cc.id;
  });

  afterAll(async () => {
    if (createdEnquiryIds.length > 0 || createdLeadIds.length > 0 || createdCustomerIds.length > 0) {
      await prisma.quotation.deleteMany({
        where: {
          OR: [
            ...(createdEnquiryIds.length > 0 ? [{ enquiryId: { in: createdEnquiryIds } }] : []),
            ...(createdLeadIds.length > 0 ? [{ enquiry: { leadId: { in: createdLeadIds } } }] : []),
          ],
        },
      });
      await prisma.costingVersion.deleteMany({
        where: {
          costing: {
            OR: [
              ...(createdEnquiryIds.length > 0 ? [{ enquiryId: { in: createdEnquiryIds } }] : []),
              ...(createdLeadIds.length > 0 ? [{ enquiry: { leadId: { in: createdLeadIds } } }] : []),
            ],
          },
        },
      });
      await prisma.costing.deleteMany({
        where: {
          OR: [
            ...(createdEnquiryIds.length > 0 ? [{ enquiryId: { in: createdEnquiryIds } }] : []),
            ...(createdLeadIds.length > 0 ? [{ enquiry: { leadId: { in: createdLeadIds } } }] : []),
          ],
        },
      });
      await prisma.vendorRateRequest.deleteMany({
        where: {
          OR: [
            ...(createdEnquiryIds.length > 0 ? [{ enquiryId: { in: createdEnquiryIds } }] : []),
            ...(createdLeadIds.length > 0 ? [{ enquiry: { leadId: { in: createdLeadIds } } }] : []),
          ],
        },
      });
      await prisma.salesEnquiry.deleteMany({
        where: {
          OR: [
            ...(createdEnquiryIds.length > 0 ? [{ id: { in: createdEnquiryIds } }] : []),
            ...(createdLeadIds.length > 0 ? [{ leadId: { in: createdLeadIds } }] : []),
            ...(createdCustomerIds.length > 0 ? [{ customerId: { in: createdCustomerIds } }] : []),
          ],
        },
      });
    }
    if (createdLeadIds.length > 0) {
      await prisma.lead.deleteMany({
        where: { id: { in: createdLeadIds } },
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
    if (createdIncotermIds.length > 0) {
      await prisma.incoterm.deleteMany({
        where: { id: { in: createdIncotermIds } },
      });
    }
    await prisma.auditLog.deleteMany({
      where: {
        module: { in: ['ENQUIRIES', 'LEADS'] },
        createdAt: { gte: testStartTime },
        description: { contains: runSuffix },
      },
    });
    if (createdUserIds.length > 0) {
      await prisma.user.deleteMany({ where: { id: { in: createdUserIds } } });
    }
    await prisma.$disconnect();
    await prisma2.$disconnect();
    await prisma3.$disconnect();
  });

  async function createCustomer(active = true, tag = randomUUID().slice(0, 4)) {
    const cust = await prisma.customer.create({
      data: {
        code: `ECUST-${runSuffix}-${tag}`,
        name: `Enquiry Customer ${runSuffix} ${tag}`,
        isActive: active,
      },
    });
    createdCustomerIds.push(cust.id);
    return cust;
  }

  it('supports standalone CRUD, filters/pagination, explicit null clearing, assignment, AuditLog, and rollback on AuditLog failure', async () => {
    const cust = await createCustomer(true, 'CRUD');
    const inactiveCust = await createCustomer(false, 'INAC');

    // Inactive refs rejected with 422
    await expect(
      service.createEnquiry(
        {
          enquiryNo: `ENQ-BAD1-${runSuffix}`,
          mode: TransportMode.SEA,
          customerId: inactiveCust.id,
        },
        actorId,
      ),
    ).rejects.toThrow(UnprocessableEntityException);

    await expect(
      service.createEnquiry(
        {
          enquiryNo: `ENQ-BAD2-${runSuffix}`,
          mode: TransportMode.SEA,
          customerId: cust.id,
          originPortId: inactivePortId,
        },
        actorId,
      ),
    ).rejects.toThrow(UnprocessableEntityException);

    await expect(
      service.createEnquiry(
        {
          enquiryNo: `ENQ-BAD3-${runSuffix}`,
          mode: TransportMode.SEA,
          customerId: cust.id,
          incotermId: inactiveIncotermId,
        },
        actorId,
      ),
    ).rejects.toThrow(UnprocessableEntityException);

    await expect(
      service.createEnquiry(
        {
          enquiryNo: `ENQ-BAD4-${runSuffix}`,
          mode: TransportMode.SEA,
          customerId: cust.id,
          assignedToId: inactiveUserId,
        },
        actorId,
      ),
    ).rejects.toThrow(UnprocessableEntityException);

    // Create standalone enquiry
    const created = await service.createEnquiry(
      {
        enquiryNo: `enq-std-${runSuffix}`,
        mode: TransportMode.SEA,
        customerId: cust.id,
        originPortId: activePort1Id,
        destinationPortId: activePort2Id,
        incotermId: activeIncotermId,
        cargoDescription: `Cargo ${runSuffix}`,
        assignedToId: secondUserId,
      },
      actorId,
    );
    createdEnquiryIds.push(created.id);
    expect(created.enquiryNo).toBe(`ENQ-STD-${runSuffix}`);
    expect(created.status).toBe(EnquiryStatus.OPEN);

    // Duplicate enquiryNo rejected with 409
    await expect(
      service.createEnquiry(
        {
          enquiryNo: `ENQ-STD-${runSuffix}`,
          mode: TransportMode.AIR,
          customerId: cust.id,
        },
        actorId,
      ),
    ).rejects.toThrow(ConflictException);

    // List filters & pagination
    const filtered = await service.listEnquiries({
      status: EnquiryStatus.OPEN,
      mode: TransportMode.SEA,
      customerId: cust.id,
      assignedToId: secondUserId,
      search: `ENQ-STD-${runSuffix}`,
      page: 1,
      limit: 10,
    });
    expect(filtered.data.map((e) => e.id)).toContain(created.id);

    // Explicit null clearing on optional fields, but reject clearing customerId on standalone
    await expect(
      service.updateEnquiry(created.id, { customerId: null }, actorId),
    ).rejects.toThrow(UnprocessableEntityException);

    const updated = await service.updateEnquiry(
      created.id,
      { originPortId: null, cargoDescription: null },
      actorId,
    );
    expect(updated.originPortId).toBeNull();
    expect(updated.cargoDescription).toBeNull();

    // Clear assignment
    const unassigned = await service.assignEnquiry(
      created.id,
      { assignedToId: null },
      actorId,
    );
    expect(unassigned.assignedToId).toBeNull();

    // Update blocked when not OPEN
    await prisma.salesEnquiry.update({
      where: { id: created.id },
      data: { status: EnquiryStatus.QUOTED },
    });
    await expect(
      service.updateEnquiry(created.id, { mode: TransportMode.AIR }, actorId),
    ).rejects.toThrow(ConflictException);
    await prisma.salesEnquiry.update({
      where: { id: created.id },
      data: { status: EnquiryStatus.OPEN },
    });

    // AuditLog creation & rollback on AuditLog failure
    const failingNo = `ENQ-ROLLBACK-${runSuffix}`;
    await expect(
      service.createEnquiry(
        {
          enquiryNo: failingNo,
          mode: TransportMode.ROAD,
          customerId: cust.id,
        },
        randomUUID(), // nonexistent actorId causes FK failure on audit_logs.user_id
      ),
    ).rejects.toThrow();

    const rolledBack = await prisma.salesEnquiry.findUnique({
      where: { enquiryNo: failingNo },
    });
    expect(rolledBack).toBeNull();
  });

  it('blocks cancellation on active rate requests, costing versions, or quotations, and records reason on cancel', async () => {
    const cust = await createCustomer(true, 'CANC');
    const enq = await service.createEnquiry(
      {
        enquiryNo: `ENQ-CANC-${runSuffix}`,
        mode: TransportMode.SEA,
        customerId: cust.id,
      },
      actorId,
    );
    createdEnquiryIds.push(enq.id);

    // 1. Blocker: VendorRateRequest in DRAFT
    const rr = await prisma.vendorRateRequest.create({
      data: {
        requestNo: `RR-BLK-${runSuffix}`,
        enquiryId: enq.id,
        mode: TransportMode.SEA,
        status: RateRequestStatus.DRAFT,
      },
    });
    await expect(
      service.cancelEnquiry(enq.id, { reason: 'Blocked test' }, actorId),
    ).rejects.toThrow(ConflictException);
    await prisma.vendorRateRequest.update({
      where: { id: rr.id },
      data: { status: RateRequestStatus.CANCELLED },
    });

    // 2. Blocker: CostingVersion in DRAFT
    const costing = await prisma.costing.create({
      data: {
        costingNo: `CST-BLK-${runSuffix}`,
        enquiryId: enq.id,
      },
    });
    const cv = await prisma.costingVersion.create({
      data: {
        costingId: costing.id,
        versionNo: 1,
        currencyId: activeCurrencyId,
        exchangeRateSnapshot: 1,
        totalBuying: 100,
        marginAmount: 20,
        marginPercent: 20,
        totalSelling: 120,
        validUntil: new Date('2026-12-31'),
        status: CostingVersionStatus.DRAFT,
      },
    });
    await expect(
      service.cancelEnquiry(enq.id, { reason: 'Blocked costing' }, actorId),
    ).rejects.toThrow(ConflictException);
    await prisma.costingVersion.update({
      where: { id: cv.id },
      data: { status: CostingVersionStatus.REJECTED },
    });

    // 3. Blocker: Quotation in DRAFT
    const quote = await prisma.quotation.create({
      data: {
        quotationNo: `QT-BLK-${runSuffix}`,
        enquiryId: enq.id,
        customerId: cust.id,
        status: QuotationStatus.DRAFT,
      },
    });
    await expect(
      service.cancelEnquiry(enq.id, { reason: 'Blocked quote' }, actorId),
    ).rejects.toThrow(ConflictException);
    await prisma.quotation.update({
      where: { id: quote.id },
      data: { status: QuotationStatus.LOST },
    });

    // Now cancellation succeeds and writes reason in AuditLog
    const cancelled = await service.cancelEnquiry(
      enq.id,
      { reason: `Customer cancelled ${runSuffix}` },
      actorId,
    );
    expect(cancelled.status).toBe(EnquiryStatus.CANCELLED);

    const cancelAudit = await prisma.auditLog.findFirst({
      where: {
        module: 'ENQUIRIES',
        action: 'ENQUIRY_CANCELLED',
        description: { contains: enq.id },
      },
      orderBy: { createdAt: 'desc' },
    });
    expect(cancelAudit?.description).toContain(`Customer cancelled ${runSuffix}`);

    // Re-cancelling fails with 409
    await expect(
      service.cancelEnquiry(enq.id, {}, actorId),
    ).rejects.toThrow(ConflictException);
    expect(activeChargeCodeId).toBeTruthy();
  });

  it('serializes concurrent Customer deactivation vs Enquiry creation across independent connections', async () => {
    const cust = await createCustomer(true, 'CONC');
    const enqNo = `ENQ-CONC-${runSuffix}`;

    let releaseDeactivate!: () => void;
    const deactivatePaused = new Promise<void>((resolve) => {
      releaseDeactivate = resolve;
    });
    let lockAcquired!: () => void;
    const lockAcquiredPromise = new Promise<void>((resolve) => {
      lockAcquired = resolve;
    });

    // Connection 1: hold Customer FOR UPDATE, then deactivate
    const deactivateTx = prisma.$transaction(async (tx) => {
      await tx.$queryRaw`SELECT id FROM customers WHERE id = ${cust.id}::uuid FOR UPDATE`;
      lockAcquired();
      await deactivatePaused;
      await tx.customer.update({
        where: { id: cust.id },
        data: { isActive: false },
      });
    });

    await lockAcquiredPromise;

    // Connection 2: attempt createEnquiry concurrently
    const createPromise = service2.createEnquiry(
      {
        enquiryNo: enqNo,
        mode: TransportMode.SEA,
        customerId: cust.id,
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
            AND a.query LIKE '%customers%'
            AND COALESCE(array_length(pg_blocking_pids(a.pid), 1), 0) > 0
        `;
        if (blocked.length > 0 && blocked[0].blocking_pids.length > 0) {
          blockedObserved = true;
          break;
        }
        await new Promise((r) => setTimeout(r, 25));
      }
    } finally {
      releaseDeactivate();
    }

    expect(blockedObserved).toBe(true);

    await deactivateTx;
    await expect(createPromise).rejects.toThrow(UnprocessableEntityException);

    // Ensure customersService also blocks deactivation when an OPEN enquiry exists
    const cust2 = await createCustomer(true, 'BLK');
    const enq2 = await service.createEnquiry(
      {
        enquiryNo: `ENQ-BLKDEACT-${runSuffix}`,
        mode: TransportMode.AIR,
        customerId: cust2.id,
      },
      actorId,
    );
    createdEnquiryIds.push(enq2.id);
    await expect(
      customersService.deactivateCustomer(cust2.id, actorId),
    ).rejects.toThrow(ConflictException);
  });

  it('serializes concurrent duplicate Lead conversion across independent connections and preserves Lead-linked detail view', async () => {
    const cust = await createCustomer(true, 'LCONV');
    const lead = await prisma.lead.create({
      data: {
        customerName: `Lead Prospect ${runSuffix}`,
        contactPerson: 'Ali',
        contactEmail: `ali-${runSuffix.toLowerCase()}@example.com`,
        origin: 'Kuwait',
        destination: 'Dubai',
        mode: TransportMode.SEA,
        countryId,
        status: LeadStatus.NEW,
      },
    });
    createdLeadIds.push(lead.id);

    let releaseLeadLock!: () => void;
    const leadLockPaused = new Promise<void>((resolve) => {
      releaseLeadLock = resolve;
    });
    let leadLocked!: () => void;
    const leadLockedPromise = new Promise<void>((resolve) => {
      leadLocked = resolve;
    });

    // Connection 1: hold Lead FOR UPDATE before running conversion
    const tx1 = prisma.$transaction(async (tx) => {
      await tx.$queryRaw`SELECT id FROM leads WHERE id = ${lead.id}::uuid FOR UPDATE`;
      leadLocked();
      await leadLockPaused;
      const enq = await tx.salesEnquiry.create({
        data: {
          enquiryNo: `ENQ-L1-${runSuffix}`,
          leadId: lead.id,
          customerId: cust.id,
          mode: lead.mode,
          createdById: actorId,
        },
      });
      await tx.lead.update({
        where: { id: lead.id },
        data: { status: LeadStatus.CONVERTED },
      });
      return enq;
    });

    await leadLockedPromise;

    // Connection 2: concurrent convertToEnquiry via LeadsService
    const conv2Promise = leadsService2.convertToEnquiry(
      lead.id,
      { enquiryNo: `ENQ-L2-${runSuffix}`, customerId: cust.id },
      actorId,
    );

    let leadBlockedObserved = false;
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
            AND a.query LIKE '%leads%'
            AND COALESCE(array_length(pg_blocking_pids(a.pid), 1), 0) > 0
        `;
        if (blocked.length > 0 && blocked[0].blocking_pids.length > 0) {
          leadBlockedObserved = true;
          break;
        }
        await new Promise((r) => setTimeout(r, 25));
      }
    } finally {
      releaseLeadLock();
    }

    expect(leadBlockedObserved).toBe(true);

    const convertedEnq = await tx1;
    createdEnquiryIds.push(convertedEnq.id);
    await expect(conv2Promise).rejects.toThrow(ConflictException);

    // Detail view returns Lead & Customer relations
    const detail = await service.getEnquiryById(convertedEnq.id);
    expect(detail.lead?.id).toBe(lead.id);
    expect(detail.lead?.contactPerson).toBe('Ali');
    expect(detail.customer?.id).toBe(cust.id);

    // Also verify sequential duplicate convertToEnquiry rejects
    await expect(
      leadsService.convertToEnquiry(
        lead.id,
        { enquiryNo: `ENQ-L3-${runSuffix}` },
        actorId,
      ),
    ).rejects.toThrow(ConflictException);
  });

  it('creates and updates an Enquiry from a Lead without requiring Customer Master registration', async () => {
    const leadRes = await leadsService.createLead(
      {
        customerName: `NoCust Lead ${runSuffix}`,
        contactPerson: 'Sam Prospect',
        contactEmail: `nocust-${runSuffix.toLowerCase()}@example.com`,
        contactPhone: '+91-9000000001',
        origin: 'Mumbai',
        destination: 'Kuwait',
        mode: TransportMode.AIR,
        cargoDescription: 'Medical Equipment',
        countryId,
      },
      actorId,
    );
    createdLeadIds.push(leadRes.id);

    // Reject creating enquiry when neither customerId nor leadId is provided
    await expect(
      service.createEnquiry(
        {
          enquiryNo: `ENQ-ORPHAN-${runSuffix}`,
          mode: TransportMode.SEA,
        },
        actorId,
      ),
    ).rejects.toThrow(UnprocessableEntityException);

    // Create Enquiry from Lead without customerId; inherits mode & cargoDescription
    const enq = await service.createEnquiry(
      {
        enquiryNo: `ENQ-LEADONLY-${runSuffix}`,
        leadId: leadRes.id,
      },
      actorId,
    );
    createdEnquiryIds.push(enq.id);

    expect(enq.customerId).toBeNull();
    expect(enq.leadId).toBe(leadRes.id);
    expect(enq.mode).toBe(TransportMode.AIR);
    expect(enq.cargoDescription).toBe('Medical Equipment');
    expect(enq.lead?.customerName).toBe(`NoCust Lead ${runSuffix}`);
    expect(enq.lead?.contactEmail).toBe(
      `nocust-${runSuffix.toLowerCase()}@example.com`,
    );

    const updatedLead = await prisma.lead.findUniqueOrThrow({
      where: { id: leadRes.id },
    });
    expect(updatedLead.status).toBe(LeadStatus.CONVERTED);

    // Duplicate enquiry for same Lead is rejected
    await expect(
      service.createEnquiry(
        {
          enquiryNo: `ENQ-LEADDUP-${runSuffix}`,
          leadId: leadRes.id,
        },
        actorId,
      ),
    ).rejects.toThrow(ConflictException);

    // Edit Enquiry without customerId -> preserves saved details & lead link
    const edited = await service.updateEnquiry(
      enq.id,
      { cargoDescription: 'Updated Medical Equipment' },
      actorId,
    );
    expect(edited.customerId).toBeNull();
    expect(edited.leadId).toBe(leadRes.id);
    expect(edited.cargoDescription).toBe('Updated Medical Equipment');
  });
});
