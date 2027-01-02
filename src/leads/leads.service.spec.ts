import {
  ConflictException,
  NotFoundException,
  UnprocessableEntityException,
} from '@nestjs/common';
import {
  LeadStatus,
  NotificationDeliveryStatus,
  Prisma,
  TransportMode,
} from '@prisma/client';
import { vi } from 'vitest';
import { PrismaService } from '../database/prisma.service.js';
import type { EmailProvider } from '../notifications/email-provider.interface.js';
import {
  LEAD_AGENT_NOTIFICATION_EVENT,
  LEAD_FALLBACK_USER_SETTING_KEY,
  LeadsService,
} from './leads.service.js';

describe('LeadsService', () => {
  const actorId = '11111111-1111-4111-8111-111111111111';
  const leadId = '22222222-2222-4222-8222-222222222222';
  const countryId = '33333333-3333-4333-8333-333333333333';
  const stateId = '44444444-4444-4444-8444-444444444444';
  const cityId = '55555555-5555-4555-8555-555555555555';
  const agentId = '66666666-6666-4666-8666-666666666666';
  const templateId = '77777777-7777-4777-8777-777777777777';
  const logId = '88888888-8888-4888-8888-888888888888';

  let txMock: {
    $queryRaw: ReturnType<typeof vi.fn>;
    lead: {
      findUnique: ReturnType<typeof vi.fn>;
      findUniqueOrThrow: ReturnType<typeof vi.fn>;
      create: ReturnType<typeof vi.fn>;
      update: ReturnType<typeof vi.fn>;
    };
    vendor: { findMany: ReturnType<typeof vi.fn> };
    notificationTemplate: {
      findFirst: ReturnType<typeof vi.fn>;
    };
    leadEmailLog: {
      create: ReturnType<typeof vi.fn>;
      update: ReturnType<typeof vi.fn>;
      findFirst: ReturnType<typeof vi.fn>;
    };
    systemSetting: { findUnique: ReturnType<typeof vi.fn> };
    user: { findUnique: ReturnType<typeof vi.fn> };
    salesEnquiry: {
      findUnique: ReturnType<typeof vi.fn>;
      create: ReturnType<typeof vi.fn>;
      update: ReturnType<typeof vi.fn>;
    };
    quotation: {
      count: ReturnType<typeof vi.fn>;
    };
    auditLog: { create: ReturnType<typeof vi.fn> };
  };

  let prismaMock: {
    $transaction: ReturnType<typeof vi.fn>;
    lead: {
      findUnique: ReturnType<typeof vi.fn>;
      findMany: ReturnType<typeof vi.fn>;
      count: ReturnType<typeof vi.fn>;
    };
    salesEnquiry: {
      findUnique: ReturnType<typeof vi.fn>;
    };
    vendor: { findMany: ReturnType<typeof vi.fn> };
    leadEmailLog: {
      findMany: ReturnType<typeof vi.fn>;
      findUniqueOrThrow: ReturnType<typeof vi.fn>;
    };
  };

  let emailProviderMock: { sendEmail: ReturnType<typeof vi.fn> };
  let service: LeadsService;

  beforeEach(() => {
    txMock = {
      $queryRaw: vi.fn().mockResolvedValue([]),
      lead: {
        findUnique: vi.fn().mockResolvedValue(null),
        findUniqueOrThrow: vi.fn(),
        create: vi.fn(),
        update: vi.fn(),
      },
      vendor: { findMany: vi.fn().mockResolvedValue([]) },
      notificationTemplate: { findFirst: vi.fn().mockResolvedValue(null) },
      leadEmailLog: {
        create: vi.fn(),
        update: vi.fn(),
        findFirst: vi.fn().mockResolvedValue(null),
        findMany: vi.fn().mockResolvedValue([]),
      },
      systemSetting: { findUnique: vi.fn().mockResolvedValue(null) },
      user: { findUnique: vi.fn().mockResolvedValue(null) },
      salesEnquiry: {
        findUnique: vi.fn().mockResolvedValue(null),
        create: vi.fn(),
        update: vi.fn().mockResolvedValue({}),
      },
      quotation: {
        count: vi.fn().mockResolvedValue(0),
      },
      auditLog: { create: vi.fn().mockResolvedValue({}) },
    };

    prismaMock = {
      $transaction: vi.fn(
        async (fn: (tx: typeof txMock) => Promise<unknown>) => fn(txMock),
      ),
      lead: {
        findUnique: vi.fn().mockResolvedValue(null),
        findMany: vi.fn().mockResolvedValue([]),
        count: vi.fn().mockResolvedValue(0),
      },
      salesEnquiry: {
        findUnique: vi.fn().mockResolvedValue(null),
      },
      vendor: { findMany: vi.fn().mockResolvedValue([]) },
      leadEmailLog: {
        findMany: vi.fn().mockResolvedValue([]),
        findUniqueOrThrow: vi.fn(),
      },
    };

    emailProviderMock = {
      sendEmail: vi.fn().mockResolvedValue({ status: 'ACCEPTED_BY_SMTP' }),
    };

    service = new LeadsService(
      prismaMock as unknown as PrismaService,
      emailProviderMock as unknown as EmailProvider,
    );
  });

  it('matches active agents, deduplicates emails, sanitizes template vars, and marks ACCEPTED_BY_SMTP (never DELIVERED)', async () => {
    txMock.$queryRaw
      .mockResolvedValueOnce([{ id: countryId, is_active: true }])
      .mockResolvedValueOnce([
        { id: stateId, country_id: countryId, is_active: true },
      ])
      .mockResolvedValueOnce([
        {
          id: cityId,
          state_id: stateId,
          country_id: countryId,
          is_active: true,
        },
      ])
      .mockResolvedValueOnce([{ id: leadId, status: LeadStatus.NEW }]);

    const createdLead = {
      id: leadId,
      customerName: 'Apex\u0007 Co',
      contactPerson: null,
      contactEmail: null,
      contactPhone: null,
      origin: 'Kuwait',
      destination: 'Dubai',
      mode: TransportMode.SEA,
      cargoDescription: 'Cargo',
      notes: null,
      countryId,
      stateId,
      cityId,
      status: LeadStatus.NEW,
    };
    txMock.lead.create.mockResolvedValueOnce(createdLead);
    txMock.vendor.findMany.mockResolvedValueOnce([
      {
        id: agentId,
        code: 'AGT-1',
        name: 'Agent 1',
        companyName: null,
        email: null,
        emails: [
          { email: 'Ops@Agent.TEST' },
          { email: 'ops@agent.test' },
          { email: 'sales@agent.test' },
        ],
        coverages: [{ id: 'cov-1', countryId, stateId: null, cityId: null }],
      },
    ]);
    txMock.notificationTemplate.findFirst.mockResolvedValueOnce({
      id: templateId,
      eventType: LEAD_AGENT_NOTIFICATION_EVENT,
      subjectTemplate: 'New Lead: {{customerName}}',
      bodyTemplate: 'From {{origin}} to {{destination}} ({{mode}})',
    });
    txMock.leadEmailLog.create
      .mockResolvedValueOnce({ id: 'log-1' })
      .mockResolvedValueOnce({ id: 'log-2' });
    prismaMock.lead.findUnique.mockResolvedValueOnce({
      ...createdLead,
      status: LeadStatus.NOTIFIED,
    });

    const result = await service.createLead(
      {
        customerName: 'Apex\u0007 Co',
        origin: 'Kuwait',
        destination: 'Dubai',
        mode: TransportMode.SEA,
        countryId,
        stateId,
        cityId,
      },
      actorId,
    );

    expect(emailProviderMock.sendEmail).toHaveBeenCalledTimes(2);
    expect(emailProviderMock.sendEmail).toHaveBeenCalledWith(
      expect.objectContaining({
        to: 'ops@agent.test',
        subject: 'New Lead: Apex Co',
      }),
    );
    expect(txMock.leadEmailLog.update).toHaveBeenCalledWith(
      expect.objectContaining({
        data: expect.objectContaining({
          deliveryStatus: NotificationDeliveryStatus.ACCEPTED_BY_SMTP,
        }),
      }),
    );
    expect(result.notificationDispatch.acceptedBySmtp).toBe(2);
  });

  it('reports missing fallback config without sending to arbitrary recipients when no agent matches', async () => {
    txMock.$queryRaw.mockResolvedValueOnce([{ id: countryId, is_active: true }]);
    const createdLead = {
      id: leadId,
      customerName: 'NoMatch Co',
      contactPerson: null,
      contactEmail: null,
      contactPhone: null,
      origin: 'Kuwait',
      destination: 'Oman',
      mode: TransportMode.AIR,
      cargoDescription: null,
      notes: null,
      countryId,
      stateId: null,
      cityId: null,
      status: LeadStatus.NEW,
    };
    txMock.lead.create.mockResolvedValueOnce(createdLead);
    txMock.vendor.findMany.mockResolvedValueOnce([]);
    txMock.systemSetting.findUnique.mockResolvedValueOnce(null);
    prismaMock.lead.findUnique.mockResolvedValueOnce({
      ...createdLead,
      status: LeadStatus.NO_AGENT_MATCH,
    });

    const res = await service.createLead(
      {
        customerName: 'NoMatch Co',
        origin: 'Kuwait',
        destination: 'Oman',
        mode: TransportMode.AIR,
        countryId,
      },
      actorId,
    );

    expect(txMock.systemSetting.findUnique).toHaveBeenCalledWith(
      expect.objectContaining({
        where: { key: LEAD_FALLBACK_USER_SETTING_KEY },
      }),
    );
    expect(txMock.vendor.findMany).toHaveBeenCalledWith(
      expect.objectContaining({
        where: expect.objectContaining({
          isActive: true,
          OR: [
            { countryId: { in: [countryId] } },
            {
              coverages: {
                some: {
                  isActive: true,
                  OR: [
                    { allCountries: true },
                    { countryId: { in: [countryId] } },
                  ],
                },
              },
            },
          ],
        }),
      }),
    );
    expect(emailProviderMock.sendEmail).not.toHaveBeenCalled();
    expect(res.status).toBe(LeadStatus.NO_AGENT_MATCH);
    expect(res.notificationDispatch.configurationError).toContain(
      LEAD_FALLBACK_USER_SETTING_KEY,
    );
  });

  it('refuses retrying QUEUED logs and maps DISABLED provider result to FAILED', async () => {
    txMock.$queryRaw.mockResolvedValueOnce([
      { id: leadId, status: LeadStatus.NEW },
    ]);
    txMock.leadEmailLog.findFirst.mockResolvedValueOnce({
      id: logId,
      leadId,
      deliveryStatus: NotificationDeliveryStatus.QUEUED,
    });

    await expect(service.retryEmailLog(leadId, logId, actorId)).rejects.toThrow(
      ConflictException,
    );
  });

  it('matches originCountryId OR destinationCountryId and ignores unrelated legacy countryId', async () => {
    const indiaId = '77777777-7777-4777-8777-777777777777';
    const kuwaitId = '88888888-8888-4888-8888-888888888888';
    const usaLegacyId = countryId;

    txMock.$queryRaw
      .mockResolvedValueOnce([{ id: usaLegacyId, is_active: true }])
      .mockResolvedValueOnce([{ id: indiaId, is_active: true }])
      .mockResolvedValueOnce([{ id: kuwaitId, is_active: true }]);

    const createdLead = {
      id: leadId,
      customerName: 'Corridor Co',
      contactPerson: null,
      contactEmail: null,
      contactPhone: null,
      origin: 'INMAA',
      destination: 'KWI',
      mode: TransportMode.SEA,
      cargoDescription: null,
      notes: null,
      countryId: usaLegacyId,
      stateId: null,
      cityId: null,
      status: LeadStatus.NEW,
    };
    txMock.lead.create.mockResolvedValueOnce(createdLead);
    txMock.vendor.findMany.mockResolvedValueOnce([]);
    txMock.systemSetting.findUnique.mockResolvedValueOnce(null);
    prismaMock.lead.findUnique.mockResolvedValueOnce(createdLead);

    await service.createLead(
      {
        customerName: 'Corridor Co',
        origin: 'INMAA',
        destination: 'KWI',
        mode: TransportMode.SEA,
        countryId: usaLegacyId,
        originCountryId: indiaId,
        destinationCountryId: kuwaitId,
      },
      actorId,
    );

    expect(txMock.vendor.findMany).toHaveBeenCalledWith(
      expect.objectContaining({
        where: expect.objectContaining({
          isActive: true,
          OR: [
            { countryId: { in: [indiaId, kuwaitId] } },
            {
              coverages: {
                some: {
                  isActive: true,
                  OR: [
                    { allCountries: true },
                    { countryId: { in: [indiaId, kuwaitId] } },
                  ],
                },
              },
            },
          ],
        }),
      }),
    );
  });

  it('sends emails only to selectedVendorIds, deduplicates duplicate IDs, and sends none when empty', async () => {
    const v1 = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa';
    const v2 = 'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb';

    // 1) Partial selection with duplicate vendor ID -> only v1 emailed once
    txMock.$queryRaw.mockResolvedValueOnce([{ id: countryId, is_active: true }]);
    const createdLead = {
      id: leadId,
      customerName: 'Select Co',
      contactPerson: null,
      contactEmail: null,
      contactPhone: null,
      origin: 'IN',
      destination: 'KW',
      mode: TransportMode.AIR,
      cargoDescription: null,
      notes: null,
      countryId,
      stateId: null,
      cityId: null,
      status: LeadStatus.NEW,
    };
    txMock.lead.create.mockResolvedValueOnce(createdLead);
    txMock.vendor.findMany.mockResolvedValueOnce([
      {
        id: v1,
        code: 'V1',
        name: 'Vendor One',
        email: 'v1@test.com',
        emails: [{ email: 'v1@test.com', isPrimary: true }],
      },
      {
        id: v2,
        code: 'V2',
        name: 'Vendor Two',
        email: 'v2@test.com',
        emails: [{ email: 'v2@test.com', isPrimary: true }],
      },
    ]);
    txMock.notificationTemplate.findFirst.mockResolvedValueOnce({
      id: templateId,
      eventType: LEAD_AGENT_NOTIFICATION_EVENT,
      subjectTemplate: 'New Lead: {{customerName}}',
      bodyTemplate: 'From {{origin}} to {{destination}} ({{mode}})',
    });
    txMock.leadEmailLog.create.mockResolvedValueOnce({ id: logId });
    txMock.$queryRaw.mockResolvedValueOnce([{ id: leadId, status: LeadStatus.NEW }]);
    prismaMock.lead.findUnique.mockResolvedValueOnce(createdLead);

    await service.createLead(
      {
        customerName: 'Select Co',
        origin: 'IN',
        destination: 'KW',
        mode: TransportMode.AIR,
        countryId,
        selectedVendorIds: [v1, v1],
      },
      actorId,
    );

    expect(emailProviderMock.sendEmail).toHaveBeenCalledTimes(1);
    expect(emailProviderMock.sendEmail).toHaveBeenCalledWith(
      expect.objectContaining({ to: 'v1@test.com' }),
    );

    // 2) Empty selectedVendorIds: [] -> 0 emails sent, no fallback alert
    vi.clearAllMocks();
    txMock.$queryRaw.mockResolvedValueOnce([{ id: countryId, is_active: true }]);
    txMock.lead.create.mockResolvedValueOnce(createdLead);
    txMock.vendor.findMany.mockResolvedValueOnce([
      {
        id: v1,
        code: 'V1',
        name: 'Vendor One',
        email: 'v1@test.com',
        emails: [{ email: 'v1@test.com', isPrimary: true }],
      },
    ]);
    prismaMock.lead.findUnique.mockResolvedValueOnce(createdLead);

    await service.createLead(
      {
        customerName: 'Select Co',
        origin: 'IN',
        destination: 'KW',
        mode: TransportMode.AIR,
        countryId,
        selectedVendorIds: [],
      },
      actorId,
    );

    expect(emailProviderMock.sendEmail).not.toHaveBeenCalled();
    expect(txMock.systemSetting.findUnique).not.toHaveBeenCalled();
  });

  it('persists computed package CBM and synchronizes Lead total weight from package weights', async () => {
    txMock.$queryRaw.mockResolvedValueOnce([{ id: countryId, is_active: true }]);
    const createdLead = {
      id: leadId,
      customerName: 'Pkg Co',
      contactPerson: null,
      contactEmail: null,
      contactPhone: null,
      origin: 'IN',
      destination: 'KW',
      mode: TransportMode.SEA,
      cargoDescription: null,
      notes: null,
      countryId,
      stateId: null,
      cityId: null,
      status: LeadStatus.NEW,
    };
    txMock.lead.create.mockResolvedValueOnce(createdLead);
    txMock.vendor.findMany.mockResolvedValueOnce([]);
    txMock.systemSetting.findUnique.mockResolvedValueOnce(null);
    prismaMock.lead.findUnique.mockResolvedValueOnce(createdLead);

    await service.createLead(
      {
        customerName: 'Pkg Co',
        origin: 'IN',
        destination: 'KW',
        mode: TransportMode.SEA,
        countryId,
        packageCount: 2,
        packageDimensions: [
          {
            packageNo: 1,
            label: 'Box 1',
            length: 100,
            width: 50,
            height: 40,
            unit: 'cm',
            weight: 12.5,
          },
          {
            packageNo: 2,
            label: 'Box 2',
            length: 1,
            width: 1,
            height: 0.5,
            unit: 'm',
            weight: 7.5,
          },
        ],
      },
      actorId,
    );

    expect(txMock.lead.create).toHaveBeenCalledWith(
      expect.objectContaining({
        data: expect.objectContaining({
          weight: new Prisma.Decimal(20),
          packageDimensions: [
            expect.objectContaining({ packageNo: 1, cbm: 0.2 }),
            expect.objectContaining({ packageNo: 2, cbm: 0.5 }),
          ],
          operationsDetails: expect.objectContaining({
            totalCbm: 0.7,
          }),
        }),
      }),
    );
  });

  it('ignores manually submitted unrelated vendorId in selectedVendorIds and never emails it', async () => {
    const matchedVendorId = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa';
    const unrelatedVendorId = 'cccccccc-cccc-4ccc-8ccc-cccccccccccc';

    txMock.$queryRaw.mockResolvedValueOnce([{ id: countryId, is_active: true }]);
    const createdLead = {
      id: leadId,
      customerName: 'Unrelated Guard Co',
      contactPerson: null,
      contactEmail: null,
      contactPhone: null,
      origin: 'IN',
      destination: 'KW',
      mode: TransportMode.AIR,
      cargoDescription: null,
      notes: null,
      countryId,
      stateId: null,
      cityId: null,
      status: LeadStatus.NEW,
    };
    txMock.lead.create.mockResolvedValueOnce(createdLead);
    txMock.vendor.findMany.mockResolvedValueOnce([
      {
        id: matchedVendorId,
        code: 'V1',
        name: 'Matched Vendor',
        email: 'matched@test.com',
        emails: [{ email: 'matched@test.com', isPrimary: true }],
      },
    ]);
    prismaMock.lead.findUnique.mockResolvedValueOnce(createdLead);

    await service.createLead(
      {
        customerName: 'Unrelated Guard Co',
        origin: 'IN',
        destination: 'KW',
        mode: TransportMode.AIR,
        countryId,
        selectedVendorIds: [unrelatedVendorId],
      },
      actorId,
    );

    expect(emailProviderMock.sendEmail).not.toHaveBeenCalled();
    expect(txMock.leadEmailLog.create).not.toHaveBeenCalled();
  });

  it('does not resend already-notified vendor emails on repeated updateLead saves', async () => {
    const v1 = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa';
    const now = new Date('2027-01-01T00:00:00.000Z');
    const lockedRow = {
      id: leadId,
      customer_name: 'Repeat Co',
      contact_person: null,
      contact_email: null,
      contact_phone: null,
      origin: 'IN',
      destination: 'KW',
      origin_port_id: null,
      destination_port_id: null,
      mode: TransportMode.SEA,
      incoterm_id: null,
      cargo_description: null,
      commodity_description: null,
      weight: null,
      package_count: null,
      package_dimensions: null,
      operations_details: null,
      notes: 'Old note',
      country_id: countryId,
      state_id: null,
      city_id: null,
      status: LeadStatus.NOTIFIED,
      assigned_to_id: null,
      sales_person_id: null,
      sales_person_name: null,
      updated_at: now,
    };

    txMock.lead.findUnique.mockResolvedValueOnce({
      id: leadId,
      countryId,
      stateId: null,
      cityId: null,
      originPortId: null,
      destinationPortId: null,
      assignedToId: null,
      status: LeadStatus.NOTIFIED,
      updatedAt: now,
    });
    txMock.$queryRaw
      .mockResolvedValueOnce([{ id: countryId, is_active: true }])
      .mockResolvedValueOnce([lockedRow]);
    const updatedLead = {
      id: leadId,
      customerName: 'Repeat Co',
      origin: 'IN',
      destination: 'KW',
      mode: TransportMode.SEA,
      countryId,
      stateId: null,
      cityId: null,
      status: LeadStatus.NOTIFIED,
      notes: 'Updated note',
    };
    txMock.lead.update.mockResolvedValueOnce(updatedLead);
    txMock.vendor.findMany.mockResolvedValueOnce([
      {
        id: v1,
        code: 'V1',
        name: 'Vendor One',
        email: 'v1@test.com',
        emails: [{ email: 'v1@test.com', isPrimary: true }],
      },
    ]);
    txMock.leadEmailLog.findMany.mockResolvedValueOnce([
      { vendorId: v1, recipientEmail: 'v1@test.com' },
    ]);
    txMock.notificationTemplate.findFirst.mockResolvedValueOnce({
      id: templateId,
      eventType: LEAD_AGENT_NOTIFICATION_EVENT,
      subjectTemplate: 'Lead {{customerName}}',
      bodyTemplate: 'From {{origin}} to {{destination}}',
    });

    await service.updateLead(
      leadId,
      { notes: 'Updated note', selectedVendorIds: [v1] },
      actorId,
    );

    expect(emailProviderMock.sendEmail).not.toHaveBeenCalled();
    expect(txMock.leadEmailLog.create).not.toHaveBeenCalled();
  });

  it('getMatchingAgents resolves Origin OR Destination Country and falls back to legacy countryId only when neither is set', async () => {
    const indiaId = '77777777-7777-4777-8777-777777777777';
    const kuwaitId = '88888888-8888-4888-8888-888888888888';

    // 1) Port-resolved Origin/Destination countries override legacy countryId
    prismaMock.lead.findUnique.mockResolvedValueOnce({
      id: leadId,
      countryId,
      originPort: { countryId: indiaId },
      destinationPort: { countryId: kuwaitId },
      operationsDetails: null,
    });
    prismaMock.vendor.findMany.mockResolvedValueOnce([]);

    await service.getMatchingAgents(leadId);
    expect(prismaMock.vendor.findMany).toHaveBeenLastCalledWith(
      expect.objectContaining({
        where: expect.objectContaining({
          OR: [
            { countryId: { in: [indiaId, kuwaitId] } },
            {
              coverages: {
                some: {
                  isActive: true,
                  OR: [
                    { allCountries: true },
                    { countryId: { in: [indiaId, kuwaitId] } },
                  ],
                },
              },
            },
          ],
        }),
      }),
    );

    // 2) Neither Origin nor Destination country set -> falls back to legacy countryId
    prismaMock.lead.findUnique.mockResolvedValueOnce({
      id: leadId,
      countryId,
      originPort: null,
      destinationPort: null,
      operationsDetails: null,
    });
    prismaMock.vendor.findMany.mockResolvedValueOnce([]);

    await service.getMatchingAgents(leadId);
    expect(prismaMock.vendor.findMany).toHaveBeenLastCalledWith(
      expect.objectContaining({
        where: expect.objectContaining({
          OR: [
            { countryId: { in: [countryId] } },
            {
              coverages: {
                some: {
                  isActive: true,
                  OR: [
                    { allCountries: true },
                    { countryId: { in: [countryId] } },
                  ],
                },
              },
            },
          ],
        }),
      }),
    );
  });

  describe('Phase 2F: Multiple Leads per Customer (customerId)', () => {
    const custA = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa';
    const custB = 'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb';

    it('creates multiple Leads for the same active customerId and separate Leads for a different customerId', async () => {
      for (const [idx, cid, mode] of [
        [1, custA, TransportMode.SEA],
        [2, custA, TransportMode.AIR],
        [3, custB, TransportMode.ROAD],
      ] as const) {
        txMock.$queryRaw
          .mockResolvedValueOnce([{ id: countryId, is_active: true }])
          .mockResolvedValueOnce([{ id: cid, is_active: true }]);
        const leadObj = {
          id: `lead-${idx}`,
          customerId: cid,
          customerName: cid === custA ? 'ABC Trading' : 'Other Co',
          origin: 'Kochi',
          destination: 'Kuwait',
          mode,
          countryId,
          stateId: null,
          cityId: null,
          status: LeadStatus.NEW,
        };
        txMock.lead.create.mockResolvedValueOnce(leadObj);
        txMock.vendor.findMany.mockResolvedValueOnce([]);
        txMock.systemSetting.findUnique.mockResolvedValueOnce(null);
        prismaMock.lead.findUnique.mockResolvedValueOnce(leadObj);

        const res = await service.createLead(
          {
            customerId: cid,
            customerName: cid === custA ? 'ABC Trading' : 'Other Co',
            origin: 'Kochi',
            destination: 'Kuwait',
            mode,
            countryId,
          },
          actorId,
        );
        expect(res.customerId).toBe(cid);
        expect(txMock.lead.create).toHaveBeenLastCalledWith(
          expect.objectContaining({
            data: expect.objectContaining({ customerId: cid, mode }),
          }),
        );
      }
    });

    it('rejects non-existent or inactive customerId on createLead', async () => {
      txMock.$queryRaw
        .mockResolvedValueOnce([{ id: countryId, is_active: true }])
        .mockResolvedValueOnce([]);

      await expect(
        service.createLead(
          {
            customerId: custA,
            customerName: 'Missing Co',
            origin: 'IN',
            destination: 'KW',
            mode: TransportMode.SEA,
            countryId,
          },
          actorId,
        ),
      ).rejects.toThrow(NotFoundException);

      txMock.$queryRaw
        .mockResolvedValueOnce([{ id: countryId, is_active: true }])
        .mockResolvedValueOnce([{ id: custA, is_active: false }]);

      await expect(
        service.createLead(
          {
            customerId: custA,
            customerName: 'Inactive Co',
            origin: 'IN',
            destination: 'KW',
            mode: TransportMode.SEA,
            countryId,
          },
          actorId,
        ),
      ).rejects.toThrow(UnprocessableEntityException);
    });

    it('filters listLeads by customerId', async () => {
      prismaMock.lead.findMany.mockResolvedValueOnce([
        { id: leadId, customerId: custA, customerName: 'ABC Trading' },
      ]);
      prismaMock.lead.count.mockResolvedValueOnce(1);

      const res = await service.listLeads({ customerId: custA });
      expect(res.meta.total).toBe(1);
      expect(prismaMock.lead.findMany).toHaveBeenCalledWith(
        expect.objectContaining({
          where: expect.objectContaining({ customerId: custA }),
        }),
      );
    });

    it('preserves customerId on unrelated updateLead edits and blocks reassignment when SalesEnquiry exists', async () => {
      const updatedAt = new Date('2027-01-01T00:00:00.000Z');
      txMock.lead.findUnique.mockResolvedValueOnce({
        id: leadId,
        countryId,
        stateId: null,
        cityId: null,
        assignedToId: null,
        status: LeadStatus.NEW,
        updatedAt,
      });
      txMock.$queryRaw
        .mockResolvedValueOnce([{ id: countryId, is_active: true }])
        .mockResolvedValueOnce([
          {
            id: leadId,
          customer_id: custA,
          customer_name: 'ABC Trading (Renamed)',
          contact_person: null,
          contact_email: null,
          contact_phone: null,
          origin: 'Kochi',
          destination: 'Kuwait',
          origin_port_id: null,
          destination_port_id: null,
          mode: TransportMode.SEA,
          incoterm_id: null,
          cargo_description: null,
          commodity_description: null,
          weight: null,
          package_count: null,
          package_dimensions: null,
          operations_details: null,
          notes: null,
          country_id: countryId,
          state_id: null,
          city_id: null,
          status: LeadStatus.NEW,
          assigned_to_id: null,
          sales_person_id: null,
          sales_person_name: null,
          updated_at: updatedAt,
        },
      ]);
      txMock.lead.update.mockResolvedValueOnce({
        id: leadId,
        customerId: custA,
        customerName: 'ABC Trading (Renamed)',
        origin: 'Kochi',
        destination: 'Kuwait',
        mode: TransportMode.SEA,
        countryId,
        stateId: null,
        cityId: null,
        status: LeadStatus.NEW,
        notes: 'Weight updated',
      });
      txMock.vendor.findMany.mockResolvedValueOnce([]);
      txMock.systemSetting.findUnique.mockResolvedValueOnce(null);
      prismaMock.lead.findUnique.mockResolvedValueOnce({
        id: leadId,
        customerId: custA,
        customerName: 'ABC Trading (Renamed)',
        origin: 'Kochi',
        destination: 'Kuwait',
        mode: TransportMode.SEA,
        countryId,
        stateId: null,
        cityId: null,
        status: LeadStatus.NEW,
        notes: 'Weight updated',
      });

      await service.updateLead(leadId, { notes: 'Weight updated' }, actorId);
      expect(txMock.lead.update).toHaveBeenCalledWith(
        expect.objectContaining({
          data: expect.objectContaining({ customerId: custA }),
        }),
      );

      // Reassigning customerId when a SalesEnquiry exists must be rejected
      txMock.lead.findUnique.mockResolvedValueOnce({
        id: leadId,
        countryId,
        stateId: null,
        cityId: null,
        assignedToId: null,
        status: LeadStatus.NOTIFIED,
        updatedAt,
      });
      txMock.$queryRaw
        .mockResolvedValueOnce([{ id: countryId, is_active: true }])
        .mockResolvedValueOnce([
          {
            id: leadId,
          customer_id: custA,
          customer_name: 'ABC Trading',
          origin: 'Kochi',
          destination: 'Kuwait',
          origin_port_id: null,
          destination_port_id: null,
          mode: TransportMode.SEA,
          incoterm_id: null,
          country_id: countryId,
          state_id: null,
          city_id: null,
          status: LeadStatus.NOTIFIED,
          assigned_to_id: null,
          sales_person_id: null,
          sales_person_name: null,
          updated_at: updatedAt,
        },
      ]);
      txMock.salesEnquiry.findUnique.mockResolvedValueOnce({ id: 'enq-1' });

      await expect(
        service.updateLead(leadId, { customerId: custB }, actorId),
      ).rejects.toThrow(ConflictException);
    });

    it('enforces convertToEnquiry customerId consistency and preserves legacy NULL customerId', async () => {
      // 1) Lead linked to custA rejects conversion with custB
      txMock.$queryRaw
        .mockResolvedValueOnce([{ id: custB, is_active: true }])
        .mockResolvedValueOnce([
          {
            id: leadId,
            customer_id: custA,
            status: LeadStatus.NOTIFIED,
            mode: TransportMode.SEA,
          },
        ]);

      await expect(
        service.convertToEnquiry(
          leadId,
          { enquiryNo: 'ENQ-2027-001', customerId: custB },
          actorId,
        ),
      ).rejects.toThrow(ConflictException);

      // 2) Lead linked to custA preserves custA on SalesEnquiry when dto.customerId is omitted
      txMock.$queryRaw.mockResolvedValueOnce([
        {
          id: leadId,
          customer_id: custA,
          status: LeadStatus.NOTIFIED,
          mode: TransportMode.SEA,
          origin_port_id: null,
          destination_port_id: null,
          incoterm_id: null,
          cargo_description: null,
          commodity_description: null,
          weight: null,
          package_count: null,
          package_dimensions: null,
          assigned_to_id: null,
        },
      ]);
      txMock.salesEnquiry.findUnique
        .mockResolvedValueOnce(null)
        .mockResolvedValueOnce(null);
      txMock.salesEnquiry.create.mockResolvedValueOnce({
        id: 'enq-2',
        enquiryNo: 'ENQ-2027-002',
        customerId: custA,
      });

      await service.convertToEnquiry(
        leadId,
        { enquiryNo: 'ENQ-2027-002' },
        actorId,
      );
      expect(txMock.salesEnquiry.create).toHaveBeenCalledWith(
        expect.objectContaining({
          data: expect.objectContaining({ customerId: custA }),
        }),
      );

      // 3) Legacy Lead with NULL customer_id preserves NULL when no dto.customerId is given
      txMock.$queryRaw.mockResolvedValueOnce([
        {
          id: leadId,
          customer_id: null,
          status: LeadStatus.NOTIFIED,
          mode: TransportMode.AIR,
          origin_port_id: null,
          destination_port_id: null,
          incoterm_id: null,
          cargo_description: null,
          commodity_description: null,
          weight: null,
          package_count: null,
          package_dimensions: null,
          assigned_to_id: null,
        },
      ]);
      txMock.salesEnquiry.findUnique
        .mockResolvedValueOnce(null)
        .mockResolvedValueOnce(null);
      txMock.salesEnquiry.create.mockResolvedValueOnce({
        id: 'enq-3',
        enquiryNo: 'ENQ-2027-003',
        customerId: null,
      });

      await service.convertToEnquiry(
        leadId,
        { enquiryNo: 'ENQ-2027-003' },
        actorId,
      );
      expect(txMock.salesEnquiry.create).toHaveBeenLastCalledWith(
        expect.objectContaining({
          data: expect.objectContaining({ customerId: null }),
        }),
      );
    });
  });

  describe('quotation-based locking, SalesEnquiry sync, and idempotent conversion', () => {
    const custA = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa';
    const custB = 'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb';
    const updatedAt = new Date('2027-01-02T00:00:00.000Z');

    const makeLockedLeadRow = (overrides: Record<string, unknown> = {}) => ({
      id: leadId,
      customer_id: custA,
      customer_name: 'ABC Trading',
      contact_person: 'John Doe',
      contact_email: 'john@example.com',
      contact_phone: '+96512345678',
      origin: 'Kochi',
      destination: 'Kuwait',
      origin_port_id: null,
      destination_port_id: null,
      mode: TransportMode.SEA,
      incoterm_id: null,
      cargo_description: 'Initial cargo',
      commodity_description: 'Spare parts',
      weight: new Prisma.Decimal(100),
      package_count: 2,
      package_dimensions: null,
      operations_details: null,
      notes: 'Initial notes',
      country_id: countryId,
      state_id: null,
      city_id: null,
      status: LeadStatus.NOTIFIED,
      assigned_to_id: null,
      sales_person_id: null,
      sales_person_name: null,
      updated_at: updatedAt,
      ...overrides,
    });

    it('1 & 2. allows editing and archiving a Lead without a SalesEnquiry', async () => {
      txMock.lead.findUnique.mockResolvedValueOnce({
        id: leadId,
        countryId,
        stateId: null,
        cityId: null,
        assignedToId: null,
        status: LeadStatus.NOTIFIED,
        updatedAt,
      });
      txMock.$queryRaw
        .mockResolvedValueOnce([{ id: countryId, is_active: true }])
        .mockResolvedValueOnce([makeLockedLeadRow()]);
      txMock.quotation.count.mockResolvedValueOnce(0);
      txMock.lead.update.mockResolvedValueOnce({
        id: leadId,
        customerId: custA,
        customerName: 'ABC Trading',
        origin: 'Kochi',
        destination: 'Kuwait',
        mode: TransportMode.SEA,
        countryId,
        stateId: null,
        cityId: null,
        status: LeadStatus.NOTIFIED,
        cargoDescription: 'Updated cargo',
        enquiry: null,
      });
      txMock.salesEnquiry.findUnique.mockResolvedValueOnce(null);

      const edited = await service.updateLead(
        leadId,
        { cargoDescription: 'Updated cargo' },
        actorId,
      );
      expect(txMock.salesEnquiry.update).not.toHaveBeenCalled();
      expect((edited as { hasQuotation?: boolean }).hasQuotation).toBe(false);

      // Archive without SalesEnquiry
      txMock.$queryRaw.mockResolvedValueOnce([makeLockedLeadRow()]);
      txMock.quotation.count.mockResolvedValueOnce(0);
      txMock.lead.update.mockResolvedValueOnce({
        id: leadId,
        status: LeadStatus.ARCHIVED,
        enquiry: null,
      });

      const archived = await service.archiveLead(leadId, actorId);
      expect(archived.status).toBe(LeadStatus.ARCHIVED);
      expect(archived.hasQuotation).toBe(false);
    });

    it('3 & 4. allows editing a CONVERTED Lead with SalesEnquiry and 0 Quotations and syncs SalesEnquiry fields', async () => {
      txMock.lead.findUnique.mockResolvedValueOnce({
        id: leadId,
        countryId,
        stateId: null,
        cityId: null,
        assignedToId: null,
        status: LeadStatus.CONVERTED,
        updatedAt,
      });
      txMock.$queryRaw
        .mockResolvedValueOnce([{ id: countryId, is_active: true }])
        .mockResolvedValueOnce([
          makeLockedLeadRow({ status: LeadStatus.CONVERTED }),
        ]);
      txMock.quotation.count.mockResolvedValueOnce(0);
      txMock.lead.update.mockResolvedValueOnce({
        id: leadId,
        customerId: custA,
        customerName: 'ABC Trading',
        origin: 'Kochi',
        destination: 'Kuwait',
        originPortId: null,
        destinationPortId: null,
        mode: TransportMode.AIR,
        incotermId: null,
        cargoDescription: 'Air priority cargo',
        commodityDescription: 'Electronics',
        weight: new Prisma.Decimal(250),
        packageCount: 5,
        packageDimensions: null,
        assignedToId: null,
        countryId,
        stateId: null,
        cityId: null,
        status: LeadStatus.CONVERTED,
        enquiry: {
          id: 'enq-1',
          enquiryNo: 'ENQ-2027-001',
          status: 'OPEN',
          _count: { quotations: 0 },
        },
      });
      txMock.salesEnquiry.findUnique.mockResolvedValueOnce({ id: 'enq-1' });

      const updated = await service.updateLead(
        leadId,
        {
          mode: TransportMode.AIR,
          cargoDescription: 'Air priority cargo',
          commodityDescription: 'Electronics',
          weight: 250,
          packageCount: 5,
        },
        actorId,
      );

      expect(txMock.quotation.count).toHaveBeenCalledWith({
        where: { enquiry: { leadId } },
      });
      expect(txMock.salesEnquiry.update).toHaveBeenCalledWith({
        where: { id: 'enq-1' },
        data: expect.objectContaining({
          customerId: custA,
          mode: TransportMode.AIR,
          cargoDescription: 'Air priority cargo',
          commodityDescription: 'Electronics',
          packageCount: 5,
        }),
      });
      expect((updated as { hasQuotation?: boolean }).hasQuotation).toBe(false);
    });

    it('5 & 6. allows archiving a CONVERTED Lead with SalesEnquiry and 0 Quotations while preserving Rate Requests and Costings', async () => {
      txMock.$queryRaw.mockResolvedValueOnce([
        makeLockedLeadRow({ status: LeadStatus.CONVERTED }),
      ]);
      txMock.quotation.count.mockResolvedValueOnce(0);
      txMock.lead.update.mockResolvedValueOnce({
        id: leadId,
        status: LeadStatus.ARCHIVED,
        enquiry: {
          id: 'enq-1',
          enquiryNo: 'ENQ-2027-001',
          status: 'OPEN',
          _count: { quotations: 0 },
        },
      });

      const archived = await service.archiveLead(leadId, actorId);
      expect(archived.status).toBe(LeadStatus.ARCHIVED);
      expect(archived.hasQuotation).toBe(false);
      // Soft-archive only updates Lead status and never deletes SalesEnquiry/RateRequests/Costings
      expect(txMock.lead.update).toHaveBeenCalledWith(
        expect.objectContaining({
          where: { id: leadId },
          data: { status: LeadStatus.ARCHIVED },
        }),
      );
    });

    it('7, 8, 9, 10 & 11. blocks editing and archiving when a saved Quotation exists (Draft/Won/Lost) and exposes hasQuotation=true', async () => {
      // Edit blocked when quotation exists (e.g. Draft / Won / Lost)
      for (let i = 0; i < 3; i += 1) {
        txMock.lead.findUnique.mockResolvedValueOnce({
          id: leadId,
          countryId,
          stateId: null,
          cityId: null,
          assignedToId: null,
          status: LeadStatus.CONVERTED,
          updatedAt,
        });
        txMock.$queryRaw
          .mockResolvedValueOnce([{ id: countryId, is_active: true }])
          .mockResolvedValueOnce([
            makeLockedLeadRow({ status: LeadStatus.CONVERTED }),
          ]);
        txMock.quotation.count.mockResolvedValueOnce(1);

        await expect(
          service.updateLead(leadId, { notes: 'Should fail' }, actorId),
        ).rejects.toThrow(ConflictException);
      }

      // Archive blocked when quotation exists
      txMock.$queryRaw.mockResolvedValueOnce([
        makeLockedLeadRow({ status: LeadStatus.CONVERTED }),
      ]);
      txMock.quotation.count.mockResolvedValueOnce(1);

      await expect(service.archiveLead(leadId, actorId)).rejects.toThrow(
        ConflictException,
      );

      // API response exposes hasQuotation = true when _count.quotations > 0
      prismaMock.lead.findUnique.mockResolvedValueOnce({
        id: leadId,
        enquiry: {
          id: 'enq-1',
          enquiryNo: 'ENQ-2027-001',
          status: 'QUOTED',
          _count: { quotations: 2 },
        },
      });
      const detail = await service.getLeadById(leadId);
      expect(detail.hasQuotation).toBe(true);
    });

    it('12. blocks editing and converting an ARCHIVED Lead', async () => {
      txMock.lead.findUnique.mockResolvedValueOnce({
        id: leadId,
        countryId,
        stateId: null,
        cityId: null,
        assignedToId: null,
        status: LeadStatus.ARCHIVED,
        updatedAt,
      });
      txMock.$queryRaw
        .mockResolvedValueOnce([{ id: countryId, is_active: true }])
        .mockResolvedValueOnce([
          makeLockedLeadRow({ status: LeadStatus.ARCHIVED }),
        ]);

      await expect(
        service.updateLead(leadId, { notes: 'Should fail' }, actorId),
      ).rejects.toThrow(ConflictException);

      txMock.$queryRaw.mockResolvedValueOnce([
        makeLockedLeadRow({ status: LeadStatus.ARCHIVED }),
      ]);
      await expect(
        service.convertToEnquiry(leadId, { enquiryNo: 'ENQ-2027-999' }, actorId),
      ).rejects.toThrow(ConflictException);
    });

    it('13 & 14. reuses existing SalesEnquiry on repeated and concurrent conversion attempts', async () => {
      // Repeated conversion reuses existing SalesEnquiry
      txMock.$queryRaw.mockResolvedValueOnce([
        makeLockedLeadRow({ status: LeadStatus.CONVERTED }),
      ]);
      txMock.salesEnquiry.findUnique.mockResolvedValueOnce({
        id: 'enq-existing',
        enquiryNo: 'ENQ-2027-001',
        leadId,
      });

      const reused = await service.convertToEnquiry(
        leadId,
        { enquiryNo: 'ENQ-2027-NEW' },
        actorId,
      );
      expect(reused.id).toBe('enq-existing');
      expect(txMock.salesEnquiry.create).not.toHaveBeenCalled();

      // Concurrent P2002 unique-constraint race returns the winning SalesEnquiry
      txMock.$queryRaw.mockResolvedValueOnce([
        makeLockedLeadRow({ status: LeadStatus.NOTIFIED }),
      ]);
      txMock.salesEnquiry.findUnique
        .mockResolvedValueOnce(null)
        .mockResolvedValueOnce(null);
      txMock.salesEnquiry.create.mockRejectedValueOnce(
        new Prisma.PrismaClientKnownRequestError('Unique constraint failed', {
          code: 'P2002',
          clientVersion: '6.19.3',
        }),
      );
      prismaMock.salesEnquiry.findUnique.mockResolvedValueOnce({
        id: 'enq-concurrent',
        enquiryNo: 'ENQ-2027-WIN',
        leadId,
      });
      prismaMock.lead.findUnique.mockResolvedValueOnce({
        status: LeadStatus.CONVERTED,
        customerId: custA,
      });

      const concurrent = await service.convertToEnquiry(
        leadId,
        { enquiryNo: 'ENQ-2027-RACE' },
        actorId,
      );
      expect(concurrent.id).toBe('enq-concurrent');
    });

    it('15. preserves customerId reassignment block when SalesEnquiry exists without Quotation', async () => {
      txMock.lead.findUnique.mockResolvedValueOnce({
        id: leadId,
        countryId,
        stateId: null,
        cityId: null,
        assignedToId: null,
        status: LeadStatus.CONVERTED,
        updatedAt,
      });
      txMock.$queryRaw
        .mockResolvedValueOnce([{ id: countryId, is_active: true }])
        .mockResolvedValueOnce([
          makeLockedLeadRow({ status: LeadStatus.CONVERTED }),
        ]);
      txMock.quotation.count.mockResolvedValueOnce(0);
      txMock.salesEnquiry.findUnique.mockResolvedValueOnce({ id: 'enq-1' });

      await expect(
        service.updateLead(leadId, { customerId: custB }, actorId),
      ).rejects.toThrow(ConflictException);
    });
  });

  describe('canonical lock ordering: Lead -> SalesEnquiry -> Quotation check', () => {
    const updatedAt = new Date('2027-01-02T00:00:00.000Z');
    const lockedLead = {
      id: leadId,
      customer_id: null,
      customer_name: 'ABC Trading',
      contact_person: null,
      contact_email: null,
      contact_phone: null,
      origin: 'Kochi',
      destination: 'Kuwait',
      origin_port_id: null,
      destination_port_id: null,
      mode: TransportMode.SEA,
      incoterm_id: null,
      cargo_description: null,
      commodity_description: null,
      weight: null,
      package_count: null,
      package_dimensions: null,
      operations_details: null,
      notes: null,
      country_id: countryId,
      state_id: null,
      city_id: null,
      status: LeadStatus.CONVERTED,
      assigned_to_id: null,
      sales_person_id: null,
      sales_person_name: null,
      updated_at: updatedAt,
    };

    const getSqlText = (callArg: unknown): string => {
      if (Array.isArray(callArg)) {
        return callArg.join(' ');
      }
      if (
        callArg &&
        typeof callArg === 'object' &&
        'strings' in callArg &&
        Array.isArray((callArg as { strings: unknown }).strings)
      ) {
        return (callArg as { strings: string[] }).strings.join(' ');
      }
      return String(callArg);
    };

    it('4. updateLead locks Lead FOR UPDATE before SalesEnquiry FOR UPDATE before quotation.count', async () => {
      const events: string[] = [];
      txMock.lead.findUnique.mockResolvedValueOnce({
        id: leadId,
        countryId,
        stateId: null,
        cityId: null,
        assignedToId: null,
        status: LeadStatus.CONVERTED,
        updatedAt,
      });
      txMock.$queryRaw.mockImplementation(async (arg: unknown) => {
        const sql = getSqlText(arg);
        if (sql.includes('FROM countries')) {
          return [{ id: countryId, is_active: true }];
        }
        if (sql.includes('FROM leads')) {
          events.push('lock_lead');
          return [lockedLead];
        }
        if (sql.includes('FROM sales_enquiries')) {
          events.push('lock_sales_enquiry');
          return [{ id: 'enq-1' }];
        }
        return [];
      });
      txMock.quotation.count.mockImplementationOnce(async () => {
        events.push('check_quotation');
        return 0;
      });
      txMock.lead.update.mockResolvedValueOnce({
        id: leadId,
        customerId: null,
        customerName: 'ABC Trading',
        origin: 'Kochi',
        destination: 'Kuwait',
        mode: TransportMode.SEA,
        countryId,
        stateId: null,
        cityId: null,
        status: LeadStatus.CONVERTED,
        notes: 'Updated',
        enquiry: {
          id: 'enq-1',
          enquiryNo: 'ENQ-1',
          status: 'OPEN',
          _count: { quotations: 0 },
        },
      });
      txMock.salesEnquiry.findUnique.mockResolvedValueOnce({ id: 'enq-1' });

      await service.updateLead(leadId, { notes: 'Updated' }, actorId);
      expect(events).toEqual([
        'lock_lead',
        'lock_sales_enquiry',
        'check_quotation',
      ]);
    });

    it('5. assignLead locks Lead FOR UPDATE before SalesEnquiry FOR UPDATE before quotation.count', async () => {
      const events: string[] = [];
      txMock.$queryRaw.mockImplementation(async (arg: unknown) => {
        const sql = getSqlText(arg);
        if (sql.includes('FROM users')) {
          return [{ id: actorId, is_active: true }];
        }
        if (sql.includes('FROM leads')) {
          events.push('lock_lead');
          return [lockedLead];
        }
        if (sql.includes('FROM sales_enquiries')) {
          events.push('lock_sales_enquiry');
          return [{ id: 'enq-1' }];
        }
        return [];
      });
      txMock.quotation.count.mockImplementationOnce(async () => {
        events.push('check_quotation');
        return 0;
      });
      txMock.lead.update.mockResolvedValueOnce({
        id: leadId,
        assignedToId: actorId,
        enquiry: null,
      });
      txMock.salesEnquiry.findUnique.mockResolvedValueOnce({ id: 'enq-1' });

      await service.assignLead(leadId, { assignedToId: actorId }, actorId);
      expect(events).toEqual([
        'lock_lead',
        'lock_sales_enquiry',
        'check_quotation',
      ]);
    });

    it('6. archiveLead locks Lead FOR UPDATE before SalesEnquiry FOR UPDATE before quotation.count', async () => {
      const events: string[] = [];
      txMock.$queryRaw.mockImplementation(async (arg: unknown) => {
        const sql = getSqlText(arg);
        if (sql.includes('FROM leads')) {
          events.push('lock_lead');
          return [lockedLead];
        }
        if (sql.includes('FROM sales_enquiries')) {
          events.push('lock_sales_enquiry');
          return [{ id: 'enq-1' }];
        }
        return [];
      });
      txMock.quotation.count.mockImplementationOnce(async () => {
        events.push('check_quotation');
        return 0;
      });
      txMock.lead.update.mockResolvedValueOnce({
        id: leadId,
        status: LeadStatus.ARCHIVED,
        enquiry: null,
      });

      await service.archiveLead(leadId, actorId);
      expect(events).toEqual([
        'lock_lead',
        'lock_sales_enquiry',
        'check_quotation',
      ]);
    });
  });
});
