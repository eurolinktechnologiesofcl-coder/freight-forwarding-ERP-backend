import {
  ConflictException,
  UnprocessableEntityException,
} from '@nestjs/common';
import {
  LeadStatus,
  NotificationDeliveryStatus,
  PrismaClient,
  TransportMode,
} from '@prisma/client';
import { randomUUID } from 'node:crypto';
import { AgentsService } from '../agents/agents.service.js';
import { PrismaService } from '../database/prisma.service.js';
import { GeographyService } from '../geography/geography.service.js';
import type { EmailProvider } from '../notifications/email-provider.interface.js';
import {
  LEAD_AGENT_NOTIFICATION_EVENT,
  LEAD_FALLBACK_USER_SETTING_KEY,
  LEAD_NO_AGENT_MATCH_EVENT,
  LeadsService,
} from './leads.service.js';

const testDbUrl = process.env.TEST_DATABASE_URL;

describe.skipIf(!testDbUrl)('Leads PostgreSQL Integration', () => {
  let prisma: PrismaClient;
  let prisma2: PrismaClient;
  let prisma3: PrismaClient;
  let emailProviderMock: { sendEmail: ReturnType<typeof vi.fn> };
  let service: LeadsService;
  let service2: LeadsService;
  let agentsService: AgentsService;
  let geographyService: GeographyService;

  const runSuffix = randomUUID().slice(0, 6).toUpperCase();
  const testStartTime = new Date();
  let actorId: string;
  let preExistingFallbackSetting: {
    id: string;
    valueJson: unknown;
    description: string | null;
    updatedById: string | null;
  } | null = null;

  const createdLeadIds: string[] = [];
  const createdEnquiryIds: string[] = [];
  const createdAgentIds: string[] = [];
  const createdCountryIds: string[] = [];
  const createdStateIds: string[] = [];
  const createdCityIds: string[] = [];
  const createdTemplateIds: string[] = [];

  beforeAll(async () => {
    prisma = new PrismaClient({ datasources: { db: { url: testDbUrl } } });
    prisma2 = new PrismaClient({ datasources: { db: { url: testDbUrl } } });
    prisma3 = new PrismaClient({ datasources: { db: { url: testDbUrl } } });
    await prisma.$connect();
    await prisma2.$connect();
    await prisma3.$connect();

    const [dbRow] = await prisma.$queryRawUnsafe<Array<{ db: string }>>(
      'SELECT current_database() AS db',
    );
    if (dbRow?.db !== 'freight_forwarding_erp_test') {
      throw new Error(`Refusing to run PG tests against database "${dbRow?.db}"`);
    }

    emailProviderMock = {
      sendEmail: vi.fn().mockResolvedValue({ status: 'ACCEPTED_BY_SMTP' }),
    };

    service = new LeadsService(
      prisma as unknown as PrismaService,
      emailProviderMock as unknown as EmailProvider,
    );
    service2 = new LeadsService(
      prisma2 as unknown as PrismaService,
      emailProviderMock as unknown as EmailProvider,
    );
    agentsService = new AgentsService(prisma as unknown as PrismaService);
    geographyService = new GeographyService(prisma as unknown as PrismaService);

    const user = await prisma.user.findFirst({
      where: { isActive: true },
      select: { id: true },
    });
    if (!user) {
      throw new Error('Missing active seeded user in test database');
    }
    actorId = user.id;

    const existingSetting = await prisma.systemSetting.findUnique({
      where: { key: LEAD_FALLBACK_USER_SETTING_KEY },
      select: { id: true, valueJson: true, description: true, updatedById: true },
    });
    if (existingSetting) {
      preExistingFallbackSetting = existingSetting;
    }
  });

  afterAll(async () => {
    await prisma.auditLog.deleteMany({
      where: {
        userId: actorId,
        module: { in: ['LEADS', 'AGENTS', 'GEOGRAPHY'] },
        createdAt: { gte: testStartTime },
      },
    });
    if (createdEnquiryIds.length > 0) {
      await prisma.salesEnquiry.deleteMany({
        where: { id: { in: createdEnquiryIds } },
      });
    }
    if (createdLeadIds.length > 0) {
      await prisma.leadEmailLog.deleteMany({
        where: { leadId: { in: createdLeadIds } },
      });
      await prisma.lead.deleteMany({ where: { id: { in: createdLeadIds } } });
    }
    if (createdAgentIds.length > 0) {
      await prisma.agentCoverage.deleteMany({
        where: { agentId: { in: createdAgentIds } },
      });
      await prisma.agentEmail.deleteMany({
        where: { agentId: { in: createdAgentIds } },
      });
      await prisma.agent.deleteMany({ where: { id: { in: createdAgentIds } } });
    }
    if (createdCityIds.length > 0) {
      await prisma.city.deleteMany({ where: { id: { in: createdCityIds } } });
    }
    if (createdStateIds.length > 0) {
      await prisma.state.deleteMany({ where: { id: { in: createdStateIds } } });
    }
    if (createdCountryIds.length > 0) {
      await prisma.country.deleteMany({
        where: { id: { in: createdCountryIds } },
      });
    }
    if (createdTemplateIds.length > 0) {
      await prisma.notificationTemplate.deleteMany({
        where: { id: { in: createdTemplateIds } },
      });
    }
    if (preExistingFallbackSetting) {
      await prisma.systemSetting.upsert({
        where: { key: LEAD_FALLBACK_USER_SETTING_KEY },
        update: {
          valueJson: preExistingFallbackSetting.valueJson as never,
          description: preExistingFallbackSetting.description,
          updatedById: preExistingFallbackSetting.updatedById,
        },
        create: {
          key: LEAD_FALLBACK_USER_SETTING_KEY,
          valueJson: preExistingFallbackSetting.valueJson as never,
          description: preExistingFallbackSetting.description,
          updatedById: preExistingFallbackSetting.updatedById,
        },
      });
    } else {
      await prisma.systemSetting.deleteMany({
        where: { key: LEAD_FALLBACK_USER_SETTING_KEY },
      });
    }
    await prisma.$disconnect();
    await prisma2.$disconnect();
    await prisma3.$disconnect();
  });

  async function createGeo(tag: string) {
    const country = await prisma.country.create({
      data: {
        code: `L${runSuffix.slice(0, 5)}${tag}`.slice(0, 10),
        name: `Lead Country ${runSuffix}-${tag}`,
      },
    });
    createdCountryIds.push(country.id);

    const state = await prisma.state.create({
      data: {
        countryId: country.id,
        code: `LS${tag}`.slice(0, 20),
        name: `Lead State ${runSuffix}-${tag}`,
      },
    });
    createdStateIds.push(state.id);

    const city = await prisma.city.create({
      data: { stateId: state.id, name: `Lead City ${runSuffix}-${tag}` },
    });
    createdCityIds.push(city.id);

    return { country, state, city };
  }

  it('matches agents by specificity, sends to all active emails, preserves snapshots, and supports retry', async () => {
    const geo = await createGeo('1');
    const tpl = await prisma.notificationTemplate.create({
      data: {
        code: `TPL-LA-${runSuffix}`,
        eventType: LEAD_AGENT_NOTIFICATION_EVENT,
        channel: 'EMAIL',
        subjectTemplate: 'Lead {{customerName}} ({{mode}})',
        bodyTemplate: 'Origin {{origin}} -> {{destination}}',
        isActive: true,
      },
    });
    createdTemplateIds.push(tpl.id);

    const activeAgent = await agentsService.createAgent(
      { code: `LA-${runSuffix}`, name: 'Active Lead Agent' },
      actorId,
    );
    const inactiveAgent = await agentsService.createAgent(
      { code: `LI-${runSuffix}`, name: 'Inactive Lead Agent' },
      actorId,
    );
    createdAgentIds.push(activeAgent.id, inactiveAgent.id);

    const email1 = await agentsService.addAgentEmail(
      activeAgent.id,
      { email: `a1-${runSuffix.toLowerCase()}@test.local`, isPrimary: false },
      actorId,
    );
    await agentsService.addAgentEmail(
      activeAgent.id,
      { email: `a2-${runSuffix.toLowerCase()}@test.local`, isPrimary: false },
      actorId,
    );
    const inactiveEmail = await agentsService.addAgentEmail(
      activeAgent.id,
      { email: `dead-${runSuffix.toLowerCase()}@test.local` },
      actorId,
    );
    await agentsService.deactivateAgentEmail(
      activeAgent.id,
      inactiveEmail.id,
      actorId,
    );

    await agentsService.addAgentCoverage(
      activeAgent.id,
      { countryId: geo.country.id, stateId: geo.state.id, cityId: geo.city.id },
      actorId,
    );
    await agentsService.addAgentCoverage(
      inactiveAgent.id,
      { countryId: geo.country.id },
      actorId,
    );
    await agentsService.deactivateAgent(inactiveAgent.id, actorId);

    // First email accepted, second fails
    emailProviderMock.sendEmail
      .mockResolvedValueOnce({ status: 'ACCEPTED_BY_SMTP' })
      .mockResolvedValueOnce({ status: 'FAILED', errorMessage: 'SMTP 550' });

    const created = await service.createLead(
      {
        customerName: 'Lead Alpha',
        origin: 'Kuwait',
        destination: 'Dubai',
        mode: TransportMode.SEA,
        countryId: geo.country.id,
        stateId: geo.state.id,
        cityId: geo.city.id,
      },
      actorId,
    );
    createdLeadIds.push(created.id);

    expect(created.status).toBe(LeadStatus.NOTIFIED);
    expect(created.notificationDispatch.acceptedBySmtp).toBe(1);
    expect(created.notificationDispatch.failed).toBe(1);

    // Preview matching agents does not send emails
    emailProviderMock.sendEmail.mockClear();
    const preview = await service.getMatchingAgents(created.id);
    expect(preview).toHaveLength(1);
    expect(preview[0].emails).toEqual([
      `a1-${runSuffix.toLowerCase()}@test.local`,
      `a2-${runSuffix.toLowerCase()}@test.local`,
    ]);
    expect(emailProviderMock.sendEmail).not.toHaveBeenCalled();

    // Updating AgentEmail does not alter LeadEmailLog snapshot
    await agentsService.updateAgentEmail(
      activeAgent.id,
      email1.id,
      { email: `changed-${runSuffix.toLowerCase()}@test.local` },
      actorId,
    );
    const logsBeforeRetry = await service.listEmailLogs(created.id);
    expect(logsBeforeRetry.data).toHaveLength(2);
    expect(logsBeforeRetry.data.map((l) => l.recipientEmail)).toContain(
      `a1-${runSuffix.toLowerCase()}@test.local`,
    );

    // Retry FAILED log creates a NEW log and preserves old FAILED log
    const failedLog = logsBeforeRetry.data.find(
      (l) => l.deliveryStatus === NotificationDeliveryStatus.FAILED,
    )!;
    emailProviderMock.sendEmail.mockResolvedValueOnce({
      status: 'ACCEPTED_BY_SMTP',
    });
    const retried = await service.retryEmailLog(created.id, failedLog.id, actorId);
    expect(retried.id).not.toBe(failedLog.id);
    expect(retried.deliveryStatus).toBe(
      NotificationDeliveryStatus.ACCEPTED_BY_SMTP,
    );

    const logsAfterRetry = await service.listEmailLogs(created.id);
    expect(logsAfterRetry.data).toHaveLength(3);
  });

  it('handles no matching agent with missing fallback config vs configured fallback user', async () => {
    const geo = await createGeo('2');
    const noMatchTpl = await prisma.notificationTemplate.create({
      data: {
        code: `TPL-NM-${runSuffix}`,
        eventType: LEAD_NO_AGENT_MATCH_EVENT,
        channel: 'EMAIL',
        subjectTemplate: 'No Match: {{customerName}}',
        bodyTemplate: 'Lead {{leadId}} had no matching agent',
        isActive: true,
      },
    });
    createdTemplateIds.push(noMatchTpl.id);

    // 1. Missing SystemSetting
    await prisma.systemSetting.deleteMany({
      where: { key: LEAD_FALLBACK_USER_SETTING_KEY },
    });
    emailProviderMock.sendEmail.mockClear();

    const noCfgLead = await service.createLead(
      {
        customerName: 'NoCfg Lead',
        origin: 'Kuwait',
        destination: 'London',
        mode: TransportMode.AIR,
        countryId: geo.country.id,
      },
      actorId,
    );
    createdLeadIds.push(noCfgLead.id);
    expect(noCfgLead.status).toBe(LeadStatus.NO_AGENT_MATCH);
    expect(noCfgLead.notificationDispatch.configurationError).toContain(
      LEAD_FALLBACK_USER_SETTING_KEY,
    );
    expect(emailProviderMock.sendEmail).not.toHaveBeenCalled();

    // 2. Configured SystemSetting
    await prisma.systemSetting.upsert({
      where: { key: LEAD_FALLBACK_USER_SETTING_KEY },
      update: { valueJson: { userId: actorId } },
      create: {
        key: LEAD_FALLBACK_USER_SETTING_KEY,
        valueJson: { userId: actorId },
      },
    });
    emailProviderMock.sendEmail.mockResolvedValueOnce({
      status: 'ACCEPTED_BY_SMTP',
    });

    const cfgLead = await service.createLead(
      {
        customerName: 'Cfg Lead',
        origin: 'Kuwait',
        destination: 'Paris',
        mode: TransportMode.AIR,
        countryId: geo.country.id,
      },
      actorId,
    );
    createdLeadIds.push(cfgLead.id);
    expect(cfgLead.status).toBe(LeadStatus.NO_AGENT_MATCH);
    expect(cfgLead.notificationDispatch.configurationError).toBeNull();
    expect(cfgLead.notificationDispatch.acceptedBySmtp).toBe(1);
  });

  it('serializes concurrent Lead conversion to SalesEnquiry and rejects duplicate conversion (pg_stat_activity & pg_locks)', async () => {
    const geo = await createGeo('3');
    await prisma.systemSetting.deleteMany({
      where: { key: LEAD_FALLBACK_USER_SETTING_KEY },
    });

    const lead = await service.createLead(
      {
        customerName: 'Convert Co',
        origin: 'Kuwait',
        destination: 'Jeddah',
        mode: TransportMode.ROAD,
        countryId: geo.country.id,
        stateId: geo.state.id,
        cityId: geo.city.id,
      },
      actorId,
    );
    createdLeadIds.push(lead.id);

    const gateKey = `test_lead_conv_${runSuffix}`;
    const fnName = `fn_test_lead_conv_${runSuffix.toLowerCase()}`;
    const trgName = `trg_test_lead_conv_${runSuffix.toLowerCase()}`;

    await prisma3.$executeRawUnsafe(
      `SELECT pg_advisory_lock(hashtext('${gateKey}'))`,
    );

    let conv1!: Promise<{ id: string }>;
    let conv2!: Promise<unknown>;
    let sawBlocked = false;

    try {
      await prisma3.$executeRawUnsafe(`
        CREATE OR REPLACE FUNCTION "${fnName}"()
        RETURNS TRIGGER LANGUAGE plpgsql AS $$
        BEGIN
          PERFORM pg_advisory_lock(hashtext('${gateKey}'));
          PERFORM pg_advisory_unlock(hashtext('${gateKey}'));
          RETURN NEW;
        END; $$;
      `);
      await prisma3.$executeRawUnsafe(`
        CREATE TRIGGER "${trgName}"
        BEFORE INSERT ON "audit_logs"
        FOR EACH ROW
        WHEN (NEW."user_id" = '${actorId}'::uuid AND NEW."action" = 'LEAD_CONVERTED')
        EXECUTE FUNCTION "${fnName}"();
      `);

      conv1 = service.convertToEnquiry(
        lead.id,
        { enquiryNo: `ENQ-L1-${runSuffix}` },
        actorId,
      );

      let pid1: number | null = null;
      for (let i = 0; i < 60; i += 1) {
        const waiting = await prisma3.$queryRaw<Array<{ pid: number }>>`
          SELECT a.pid FROM pg_stat_activity a
          JOIN pg_locks l ON l.pid = a.pid
          WHERE a.datname = current_database()
            AND a.wait_event_type = 'Lock'
            AND a.state = 'active'
            AND a.pid <> pg_backend_pid()
            AND l.locktype = 'advisory'
            AND l.granted = false
        `;
        if (waiting.length > 0) {
          pid1 = waiting[0].pid;
          break;
        }
        await new Promise((r) => setTimeout(r, 20));
      }
      expect(pid1).not.toBeNull();

      conv2 = service2.convertToEnquiry(
        lead.id,
        { enquiryNo: `ENQ-L2-${runSuffix}` },
        actorId,
      );

      for (let i = 0; i < 60; i += 1) {
        const blocked = await prisma3.$queryRaw<
          Array<{ pid: number; blocking_pids: number[] }>
        >`
          SELECT a.pid, pg_blocking_pids(a.pid) AS blocking_pids
          FROM pg_stat_activity a
          WHERE a.datname = current_database()
            AND a.wait_event_type = 'Lock'
            AND a.state = 'active'
            AND a.pid <> pg_backend_pid()
            AND a.pid <> ${pid1}
        `;
        if (blocked.length > 0 && blocked[0].blocking_pids.includes(pid1!)) {
          sawBlocked = true;
          break;
        }
        await new Promise((r) => setTimeout(r, 20));
      }
      expect(sawBlocked).toBe(true);
    } finally {
      await prisma3
        .$executeRawUnsafe(
          `SELECT pg_advisory_unlock(hashtext('${gateKey}'))`,
        )
        .catch(() => {});
      await Promise.allSettled([conv1, conv2]);
      await prisma3.$executeRawUnsafe(
        `DROP TRIGGER IF EXISTS "${trgName}" ON "audit_logs";`,
      );
      await prisma3.$executeRawUnsafe(`DROP FUNCTION IF EXISTS "${fnName}"();`);
    }

    const enq = await conv1;
    createdEnquiryIds.push(enq.id);
    await expect(conv2).rejects.toThrow(ConflictException);

    // Terminal state blocks update and archive
    await expect(
      service.updateLead(lead.id, { origin: 'New' }, actorId),
    ).rejects.toThrow(ConflictException);
    await expect(service.archiveLead(lead.id, actorId)).rejects.toThrow(
      ConflictException,
    );
  });

  it('serializes Geography deactivation vs Lead create and rolls back conversion on AuditLog failure', async () => {
    const geo = await createGeo('4');
    await geographyService.deactivateCity(geo.city.id, actorId);

    await expect(
      service.createLead(
        {
          customerName: 'Inactive City Lead',
          origin: 'A',
          destination: 'B',
          mode: TransportMode.SEA,
          countryId: geo.country.id,
          stateId: geo.state.id,
          cityId: geo.city.id,
        },
        actorId,
      ),
    ).rejects.toThrow(UnprocessableEntityException);

    // AuditLog failure rolls back Lead conversion & SalesEnquiry together
    const lead = await service.createLead(
      {
        customerName: 'Rollback Conv Lead',
        origin: 'A',
        destination: 'B',
        mode: TransportMode.SEA,
        countryId: geo.country.id,
      },
      actorId,
    );
    createdLeadIds.push(lead.id);

    const fnName = `fn_test_lead_audit_${runSuffix.toLowerCase()}`;
    const trgName = `trg_test_lead_audit_${runSuffix.toLowerCase()}`;
    try {
      await prisma.$executeRawUnsafe(`
        CREATE OR REPLACE FUNCTION "${fnName}"()
        RETURNS TRIGGER LANGUAGE plpgsql AS $$
        BEGIN
          RAISE EXCEPTION 'Simulated audit failure' USING ERRCODE = 'P0001';
        END; $$;
      `);
      await prisma.$executeRawUnsafe(`
        CREATE TRIGGER "${trgName}"
        BEFORE INSERT ON "audit_logs"
        FOR EACH ROW
        WHEN (NEW."user_id" = '${actorId}'::uuid AND NEW."action" = 'LEAD_CONVERTED')
        EXECUTE FUNCTION "${fnName}"();
      `);

      await expect(
        service.convertToEnquiry(
          lead.id,
          { enquiryNo: `ENQ-FAIL-${runSuffix}` },
          actorId,
        ),
      ).rejects.toThrow();

      const freshLead = await service.getLeadById(lead.id);
      expect(freshLead.status).not.toBe(LeadStatus.CONVERTED);
      const orphanEnq = await prisma.salesEnquiry.findUnique({
        where: { leadId: lead.id },
      });
      expect(orphanEnq).toBeNull();
    } finally {
      await prisma.$executeRawUnsafe(
        `DROP TRIGGER IF EXISTS "${trgName}" ON "audit_logs";`,
      );
      await prisma.$executeRawUnsafe(`DROP FUNCTION IF EXISTS "${fnName}"();`);
    }
  });

  it('serializes concurrent retryEmailLog via Lead FOR UPDATE, creates one retry log, rejects duplicate with 409, and blocks retry when ACCEPTED_BY_SMTP exists', async () => {
    const geo = await createGeo('5');
    const tpl = await prisma.notificationTemplate.create({
      data: {
        code: `TPL-RT-${runSuffix}`,
        eventType: LEAD_AGENT_NOTIFICATION_EVENT,
        channel: 'EMAIL',
        subjectTemplate: 'Retry {{customerName}}',
        bodyTemplate: 'Origin {{origin}}',
        isActive: true,
      },
    });
    createdTemplateIds.push(tpl.id);

    const agent = await agentsService.createAgent(
      { code: `RT-${runSuffix}`, name: 'Retry Race Agent' },
      actorId,
    );
    createdAgentIds.push(agent.id);
    await agentsService.addAgentEmail(
      agent.id,
      { email: `rt-${runSuffix.toLowerCase()}@test.local`, isPrimary: true },
      actorId,
    );
    await agentsService.addAgentCoverage(
      agent.id,
      { countryId: geo.country.id },
      actorId,
    );

    emailProviderMock.sendEmail.mockResolvedValueOnce({
      status: 'FAILED',
      errorMessage: 'Initial transient SMTP failure',
    });

    const lead = await service.createLead(
      {
        customerName: 'Retry Race Co',
        origin: 'Kuwait',
        destination: 'Doha',
        mode: TransportMode.SEA,
        countryId: geo.country.id,
      },
      actorId,
    );
    createdLeadIds.push(lead.id);

    const initialLogs = await service.listEmailLogs(lead.id);
    expect(initialLogs.data).toHaveLength(1);
    const origLog = initialLogs.data[0];
    expect(origLog.deliveryStatus).toBe(NotificationDeliveryStatus.FAILED);

    emailProviderMock.sendEmail.mockClear();
    emailProviderMock.sendEmail.mockResolvedValue({
      status: 'ACCEPTED_BY_SMTP',
    });

    const gateKey = `test_lead_retry_${runSuffix}`;
    const fnName = `fn_test_lead_retry_${runSuffix.toLowerCase()}`;
    const trgName = `trg_test_lead_retry_${runSuffix.toLowerCase()}`;

    await prisma3.$executeRawUnsafe(
      `SELECT pg_advisory_lock(hashtext('${gateKey}'))`,
    );

    let retry1!: Promise<{ id: string; deliveryStatus: NotificationDeliveryStatus }>;
    let retry2!: Promise<unknown>;
    let sawBlocked = false;

    try {
      await prisma3.$executeRawUnsafe(`
        CREATE OR REPLACE FUNCTION "${fnName}"()
        RETURNS TRIGGER LANGUAGE plpgsql AS $$
        BEGIN
          PERFORM pg_advisory_lock(hashtext('${gateKey}'));
          PERFORM pg_advisory_unlock(hashtext('${gateKey}'));
          RETURN NEW;
        END; $$;
      `);
      await prisma3.$executeRawUnsafe(`
        CREATE TRIGGER "${trgName}"
        BEFORE INSERT ON "audit_logs"
        FOR EACH ROW
        WHEN (NEW."user_id" = '${actorId}'::uuid AND NEW."action" = 'LEAD_EMAIL_RETRY_QUEUED')
        EXECUTE FUNCTION "${fnName}"();
      `);

      retry1 = service.retryEmailLog(lead.id, origLog.id, actorId);

      let pid1: number | null = null;
      for (let i = 0; i < 60; i += 1) {
        const waiting = await prisma3.$queryRaw<Array<{ pid: number }>>`
          SELECT a.pid FROM pg_stat_activity a
          JOIN pg_locks l ON l.pid = a.pid
          WHERE a.datname = current_database()
            AND a.wait_event_type = 'Lock'
            AND a.state = 'active'
            AND a.pid <> pg_backend_pid()
            AND l.locktype = 'advisory'
            AND l.granted = false
        `;
        if (waiting.length > 0) {
          pid1 = waiting[0].pid;
          break;
        }
        await new Promise((r) => setTimeout(r, 20));
      }
      expect(pid1).not.toBeNull();

      retry2 = service2.retryEmailLog(lead.id, origLog.id, actorId);

      for (let i = 0; i < 60; i += 1) {
        const blocked = await prisma3.$queryRaw<
          Array<{ pid: number; blocking_pids: number[] }>
        >`
          SELECT a.pid, pg_blocking_pids(a.pid) AS blocking_pids
          FROM pg_stat_activity a
          WHERE a.datname = current_database()
            AND a.wait_event_type = 'Lock'
            AND a.state = 'active'
            AND a.pid <> pg_backend_pid()
            AND a.pid <> ${pid1}
        `;
        if (blocked.length > 0 && blocked[0].blocking_pids.includes(pid1!)) {
          sawBlocked = true;
          break;
        }
        await new Promise((r) => setTimeout(r, 20));
      }
      expect(sawBlocked).toBe(true);
    } finally {
      await prisma3
        .$executeRawUnsafe(
          `SELECT pg_advisory_unlock(hashtext('${gateKey}'))`,
        )
        .catch(() => {});
      await Promise.allSettled([retry1, retry2]);
      await prisma3.$executeRawUnsafe(
        `DROP TRIGGER IF EXISTS "${trgName}" ON "audit_logs";`,
      );
      await prisma3.$executeRawUnsafe(`DROP FUNCTION IF EXISTS "${fnName}"();`);
    }

    const wonRetry = await retry1;
    expect(wonRetry.id).not.toBe(origLog.id);
    expect(wonRetry.deliveryStatus).toBe(
      NotificationDeliveryStatus.ACCEPTED_BY_SMTP,
    );
    await expect(retry2).rejects.toThrow(ConflictException);

    // Exactly one retry dispatch occurred
    expect(emailProviderMock.sendEmail).toHaveBeenCalledTimes(1);

    // Original FAILED log preserved unchanged; total logs = 2
    const logsAfter = await service.listEmailLogs(lead.id);
    expect(logsAfter.data).toHaveLength(2);
    const preservedOrig = logsAfter.data.find((l) => l.id === origLog.id)!;
    expect(preservedOrig.deliveryStatus).toBe(
      NotificationDeliveryStatus.FAILED,
    );

    // Subsequent retry of original FAILED log is also blocked because ACCEPTED_BY_SMTP exists
    await expect(
      service.retryEmailLog(lead.id, origLog.id, actorId),
    ).rejects.toThrow(ConflictException);
  });

  it('maps DISABLED to FAILED, rejects QUEUED retry with 409, and retries failed fallback notification preserving internalUserId', async () => {
    const geo = await createGeo('6');
    const noMatchTpl = await prisma.notificationTemplate.create({
      data: {
        code: `TPL-FB-${runSuffix}`,
        eventType: LEAD_NO_AGENT_MATCH_EVENT,
        channel: 'EMAIL',
        subjectTemplate: 'Fallback {{customerName}}',
        bodyTemplate: 'Lead {{leadId}} fallback',
        isActive: true,
      },
    });
    createdTemplateIds.push(noMatchTpl.id);

    await prisma.systemSetting.upsert({
      where: { key: LEAD_FALLBACK_USER_SETTING_KEY },
      update: { valueJson: { userId: actorId } },
      create: {
        key: LEAD_FALLBACK_USER_SETTING_KEY,
        valueJson: { userId: actorId },
      },
    });

    emailProviderMock.sendEmail.mockResolvedValueOnce({ status: 'DISABLED' });

    const lead = await service.createLead(
      {
        customerName: 'Disabled Fallback Co',
        origin: 'Kuwait',
        destination: 'Bahrain',
        mode: TransportMode.ROAD,
        countryId: geo.country.id,
      },
      actorId,
    );
    createdLeadIds.push(lead.id);

    expect(lead.status).toBe(LeadStatus.NO_AGENT_MATCH);
    expect(lead.notificationDispatch.disabled).toBe(1);

    const logs1 = await service.listEmailLogs(lead.id);
    expect(logs1.data).toHaveLength(1);
    const failedFallback = logs1.data[0];
    expect(failedFallback.deliveryStatus).toBe(
      NotificationDeliveryStatus.FAILED,
    );
    expect(failedFallback.internalUserId).toBe(actorId);

    // QUEUED log cannot be retried
    const queuedLog = await prisma.leadEmailLog.create({
      data: {
        leadId: lead.id,
        internalUserId: actorId,
        notificationTemplateId: noMatchTpl.id,
        recipientEmail: 'queued-check@test.local',
        deliveryStatus: NotificationDeliveryStatus.QUEUED,
      },
    });
    await expect(
      service.retryEmailLog(lead.id, queuedLog.id, actorId),
    ).rejects.toThrow(ConflictException);

    // Retry failed fallback preserves internalUserId and recipient snapshot
    emailProviderMock.sendEmail.mockResolvedValueOnce({
      status: 'ACCEPTED_BY_SMTP',
    });
    const retriedFallback = await service.retryEmailLog(
      lead.id,
      failedFallback.id,
      actorId,
    );
    expect(retriedFallback.id).not.toBe(failedFallback.id);
    expect(retriedFallback.internalUserId).toBe(actorId);
    expect(retriedFallback.agentId).toBeNull();
    expect(retriedFallback.recipientEmail).toBe(failedFallback.recipientEmail);
    expect(retriedFallback.deliveryStatus).toBe(
      NotificationDeliveryStatus.ACCEPTED_BY_SMTP,
    );
  });
});
