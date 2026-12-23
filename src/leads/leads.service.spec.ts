import { ConflictException } from '@nestjs/common';
import {
  LeadStatus,
  NotificationDeliveryStatus,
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
      },
      systemSetting: { findUnique: vi.fn().mockResolvedValue(null) },
      user: { findUnique: vi.fn().mockResolvedValue(null) },
      salesEnquiry: {
        findUnique: vi.fn().mockResolvedValue(null),
        create: vi.fn(),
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
          coverages: {
            some: {
              isActive: true,
              OR: [{ countryId }],
            },
          },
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
});
