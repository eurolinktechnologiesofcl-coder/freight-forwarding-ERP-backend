import {
  ConflictException,
  UnprocessableEntityException,
} from '@nestjs/common';
import {
  NotificationDeliveryStatus,
  PrismaClient,
  RateRequestStatus,
  TransportMode,
} from '@prisma/client';
import { randomUUID } from 'node:crypto';
import { PrismaService } from '../database/prisma.service.js';
import { GeographyService } from '../geography/geography.service.js';
import { AgentsService } from './agents.service.js';

const testDbUrl = process.env.TEST_DATABASE_URL;

describe.skipIf(!testDbUrl)('Agents PostgreSQL Integration', () => {
  let prisma: PrismaClient;
  let prisma2: PrismaClient;
  let prisma3: PrismaClient;
  let service: AgentsService;
  let service2: AgentsService;
  let geographyService: GeographyService;

  const runSuffix = randomUUID().slice(0, 6).toUpperCase();
  const testStartTime = new Date();
  let actorId: string;

  const createdAgentIds: string[] = [];
  const createdCountryIds: string[] = [];
  const createdStateIds: string[] = [];
  const createdCityIds: string[] = [];
  const createdLeadEmailLogIds: string[] = [];
  const createdLeadIds: string[] = [];
  const createdRateRequestIds: string[] = [];
  const createdEnquiryIds: string[] = [];
  const createdCustomerIds: string[] = [];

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

    service = new AgentsService(prisma as unknown as PrismaService);
    service2 = new AgentsService(prisma2 as unknown as PrismaService);
    geographyService = new GeographyService(prisma as unknown as PrismaService);

    const user = await prisma.user.findFirst({ select: { id: true } });
    if (!user) {
      throw new Error('Missing seeded user in test database');
    }
    actorId = user.id;
  });

  afterAll(async () => {
    await prisma.auditLog.deleteMany({
      where: {
        userId: actorId,
        module: { in: ['AGENTS', 'GEOGRAPHY'] },
        createdAt: { gte: testStartTime },
      },
    });
    if (createdLeadEmailLogIds.length > 0) {
      await prisma.leadEmailLog.deleteMany({
        where: { id: { in: createdLeadEmailLogIds } },
      });
    }
    if (createdRateRequestIds.length > 0) {
      await prisma.vendorRateRequestRecipient.deleteMany({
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
    if (createdLeadIds.length > 0) {
      await prisma.lead.deleteMany({ where: { id: { in: createdLeadIds } } });
    }
    if (createdCustomerIds.length > 0) {
      await prisma.customer.deleteMany({
        where: { id: { in: createdCustomerIds } },
      });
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
    await prisma.$disconnect();
    await prisma2.$disconnect();
    await prisma3.$disconnect();
  });

  async function createGeo(tag: string) {
    const country = await prisma.country.create({
      data: {
        code: `A${runSuffix.slice(0, 5)}${tag}`.slice(0, 10),
        name: `Agt Country ${runSuffix}-${tag}`,
      },
    });
    createdCountryIds.push(country.id);

    const state = await prisma.state.create({
      data: {
        countryId: country.id,
        code: `AS${tag}`.slice(0, 20),
        name: `Agt State ${runSuffix}-${tag}`,
      },
    });
    createdStateIds.push(state.id);

    const city = await prisma.city.create({
      data: { stateId: state.id, name: `Agt City ${runSuffix}-${tag}` },
    });
    createdCityIds.push(city.id);

    return { country, state, city };
  }

  it('supports Agent CRUD, search/filtering, email normalization/reactivation, and country/state/city coverage', async () => {
    const geo = await createGeo('1');

    const agent = await service.createAgent(
      {
        code: ` agt-${runSuffix} `,
        name: 'Horizon Freight Agent',
        companyName: 'Horizon Logistics',
        contactPerson: 'Nadia',
      },
      actorId,
    );
    createdAgentIds.push(agent.id);
    expect(agent.code).toBe(`AGT-${runSuffix}`);

    // Email normalization, duplicate detection, primary switch, deactivation, reactivation
    const e1 = await service.addAgentEmail(
      agent.id,
      { email: ` Sales-${runSuffix}@Horizon.TEST `, isPrimary: true },
      actorId,
    );
    expect(e1.email).toBe(`sales-${runSuffix.toLowerCase()}@horizon.test`);
    expect(e1.isPrimary).toBe(true);

    await expect(
      service.addAgentEmail(
        agent.id,
        { email: `SALES-${runSuffix}@HORIZON.TEST` },
        actorId,
      ),
    ).rejects.toThrow(ConflictException);

    const e2 = await service.addAgentEmail(
      agent.id,
      { email: `ops-${runSuffix.toLowerCase()}@horizon.test`, isPrimary: true },
      actorId,
    );
    expect(e2.isPrimary).toBe(true);

    const deactE2 = await service.deactivateAgentEmail(agent.id, e2.id, actorId);
    expect(deactE2.isActive).toBe(false);
    expect(deactE2.isPrimary).toBe(false);

    const reactE2 = await service.addAgentEmail(
      agent.id,
      { email: `OPS-${runSuffix}@HORIZON.TEST`, isPrimary: false },
      actorId,
    );
    expect(reactE2.id).toBe(e2.id);
    expect(reactE2.isActive).toBe(true);

    // Country-wide, state-level, and city-level coverages
    const covCountry = await service.addAgentCoverage(
      agent.id,
      { countryId: geo.country.id },
      actorId,
    );
    const covState = await service.addAgentCoverage(
      agent.id,
      { countryId: geo.country.id, stateId: geo.state.id },
      actorId,
    );
    const covCity = await service.addAgentCoverage(
      agent.id,
      { countryId: geo.country.id, stateId: geo.state.id, cityId: geo.city.id },
      actorId,
    );
    expect(covCountry.stateId).toBeNull();
    expect(covState.cityId).toBeNull();
    expect(covCity.cityId).toBe(geo.city.id);

    // Search by email & coverage filters
    const byEmail = await service.listAgents({
      email: `sales-${runSuffix.toLowerCase()}`,
    });
    expect(byEmail.data.map((a: { id: string }) => a.id)).toContain(agent.id);

    const byCity = await service.listAgents({ cityId: geo.city.id });
    expect(byCity.data.map((a: { id: string }) => a.id)).toContain(agent.id);

    // Deactivate & reactivate coverage
    await service.deactivateAgentCoverage(agent.id, covCity.id, actorId);
    const reactCov = await service.addAgentCoverage(
      agent.id,
      { countryId: geo.country.id, stateId: geo.state.id, cityId: geo.city.id },
      actorId,
    );
    expect(reactCov.id).toBe(covCity.id);
    expect(reactCov.isActive).toBe(true);
  });

  it('serializes concurrent primary-email changes and concurrent duplicate coverage creation (pg_stat_activity & pg_locks)', async () => {
    const geo = await createGeo('2');
    const agent = await service.createAgent(
      { code: `CONC-${runSuffix}`, name: 'Concurrency Agent' },
      actorId,
    );
    createdAgentIds.push(agent.id);

    const e1 = await service.addAgentEmail(
      agent.id,
      { email: `e1-${runSuffix.toLowerCase()}@test.local`, isPrimary: true },
      actorId,
    );
    const e2 = await service.addAgentEmail(
      agent.id,
      { email: `e2-${runSuffix.toLowerCase()}@test.local`, isPrimary: false },
      actorId,
    );

    const gateKey = `test_agt_gate_${runSuffix}`;
    const fnName = `fn_test_agt_gate_${runSuffix.toLowerCase()}`;
    const trgName = `trg_test_agt_gate_${runSuffix.toLowerCase()}`;

    await prisma3.$executeRawUnsafe(
      `SELECT pg_advisory_lock(hashtext('${gateKey}'))`,
    );

    let firstPrim!: Promise<unknown>;
    let secondPrim!: Promise<unknown>;
    let sawPrimBlocked = false;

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
        WHEN (NEW."user_id" = '${actorId}'::uuid AND NEW."action" IN ('AGENT_EMAIL_UPDATED', 'AGENT_COVERAGE_ADDED'))
        EXECUTE FUNCTION "${fnName}"();
      `);

      // 1. Concurrent primary-email updates
      firstPrim = service.updateAgentEmail(
        agent.id,
        e2.id,
        { isPrimary: true },
        actorId,
      );

      let firstPid: number | null = null;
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
          firstPid = waiting[0].pid;
          break;
        }
        await new Promise((r) => setTimeout(r, 20));
      }
      expect(firstPid).not.toBeNull();

      secondPrim = service2.updateAgentEmail(
        agent.id,
        e1.id,
        { isPrimary: true },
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
            AND a.pid <> ${firstPid}
        `;
        if (
          blocked.length > 0 &&
          blocked[0].blocking_pids.includes(firstPid!)
        ) {
          sawPrimBlocked = true;
          break;
        }
        await new Promise((r) => setTimeout(r, 20));
      }
      expect(sawPrimBlocked).toBe(true);
    } finally {
      await prisma3
        .$executeRawUnsafe(
          `SELECT pg_advisory_unlock(hashtext('${gateKey}'))`,
        )
        .catch(() => {});
      await Promise.allSettled([firstPrim, secondPrim]);
    }

    await expect(firstPrim).resolves.toBeDefined();
    await expect(secondPrim).resolves.toBeDefined();
    const detailAfterPrim = await service.getAgentById(agent.id);
    const primaries = detailAfterPrim.emails.filter((e) => e.isPrimary);
    expect(primaries).toHaveLength(1);

    // 2. Concurrent duplicate coverage creation
    await prisma3.$executeRawUnsafe(
      `SELECT pg_advisory_lock(hashtext('${gateKey}'))`,
    );
    let firstCov!: Promise<unknown>;
    let secondCov!: Promise<unknown>;
    let sawCovBlocked = false;

    try {
      firstCov = service.addAgentCoverage(
        agent.id,
        { countryId: geo.country.id, stateId: geo.state.id, cityId: geo.city.id },
        actorId,
      );

      let covPid: number | null = null;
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
          covPid = waiting[0].pid;
          break;
        }
        await new Promise((r) => setTimeout(r, 20));
      }
      expect(covPid).not.toBeNull();

      secondCov = service2.addAgentCoverage(
        agent.id,
        { countryId: geo.country.id, stateId: geo.state.id, cityId: geo.city.id },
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
            AND a.pid <> ${covPid}
        `;
        if (blocked.length > 0 && blocked[0].blocking_pids.includes(covPid!)) {
          sawCovBlocked = true;
          break;
        }
        await new Promise((r) => setTimeout(r, 20));
      }
      expect(sawCovBlocked).toBe(true);
    } finally {
      await prisma3
        .$executeRawUnsafe(
          `SELECT pg_advisory_unlock(hashtext('${gateKey}'))`,
        )
        .catch(() => {});
      await Promise.allSettled([firstCov, secondCov]);
      await prisma3.$executeRawUnsafe(
        `DROP TRIGGER IF EXISTS "${trgName}" ON "audit_logs";`,
      );
      await prisma3.$executeRawUnsafe(`DROP FUNCTION IF EXISTS "${fnName}"();`);
    }

    await expect(firstCov).resolves.toBeDefined();
    await expect(secondCov).rejects.toThrow(ConflictException);
  });

  it('serializes Geography deactivation against AgentCoverage creation (pg_stat_activity)', async () => {
    const geo = await createGeo('3');
    const agent = await service.createAgent(
      { code: `GEOR-${runSuffix}`, name: 'Geo Race Agent' },
      actorId,
    );
    createdAgentIds.push(agent.id);

    const gateKey = `test_agt_geo_${runSuffix}`;
    const fnName = `fn_test_agt_geo_${runSuffix.toLowerCase()}`;
    const trgName = `trg_test_agt_geo_${runSuffix.toLowerCase()}`;

    await prisma3.$executeRawUnsafe(
      `SELECT pg_advisory_lock(hashtext('${gateKey}'))`,
    );

    let deactCity!: Promise<unknown>;
    let addCov!: Promise<unknown>;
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
        WHEN (NEW."user_id" = '${actorId}'::uuid AND NEW."action" = 'CITY_DEACTIVATED')
        EXECUTE FUNCTION "${fnName}"();
      `);

      deactCity = geographyService.deactivateCity(geo.city.id, actorId);

      let deactPid: number | null = null;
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
          deactPid = waiting[0].pid;
          break;
        }
        await new Promise((r) => setTimeout(r, 20));
      }
      expect(deactPid).not.toBeNull();

      addCov = service2.addAgentCoverage(
        agent.id,
        { countryId: geo.country.id, stateId: geo.state.id, cityId: geo.city.id },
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
            AND a.pid <> ${deactPid}
        `;
        if (
          blocked.length > 0 &&
          blocked[0].blocking_pids.includes(deactPid!)
        ) {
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
      await Promise.allSettled([deactCity, addCov]);
      await prisma3.$executeRawUnsafe(
        `DROP TRIGGER IF EXISTS "${trgName}" ON "audit_logs";`,
      );
      await prisma3.$executeRawUnsafe(`DROP FUNCTION IF EXISTS "${fnName}"();`);
    }

    await expect(deactCity).resolves.toBeDefined();
    await expect(addCov).rejects.toThrow(UnprocessableEntityException);
  });

  it('blocks Agent deactivation on open VendorRateRequest, preserves LeadEmailLog, and rolls back on AuditLog failure', async () => {
    const geo = await createGeo('4');
    const agent = await service.createAgent(
      { code: `DEACT-${runSuffix}`, name: 'Deact Agent' },
      actorId,
    );
    createdAgentIds.push(agent.id);

    const cust = await prisma.customer.create({
      data: { code: `ACUST-${runSuffix}`, name: 'Agent Test Cust' },
    });
    createdCustomerIds.push(cust.id);

    const lead = await prisma.lead.create({
      data: {
        customerName: 'Lead Co',
        origin: 'Kuwait',
        destination: 'Dubai',
        mode: TransportMode.SEA,
        countryId: geo.country.id,
        stateId: geo.state.id,
        cityId: geo.city.id,
      },
    });
    createdLeadIds.push(lead.id);

    const log = await prisma.leadEmailLog.create({
      data: {
        leadId: lead.id,
        agentId: agent.id,
        recipientEmail: 'hist@agent.test',
        deliveryStatus: NotificationDeliveryStatus.DELIVERED,
        sentAt: new Date(),
      },
    });
    createdLeadEmailLogIds.push(log.id);

    const enq = await prisma.salesEnquiry.create({
      data: {
        enquiryNo: `ENQ-A-${runSuffix}`,
        customerId: cust.id,
        mode: TransportMode.SEA,
      },
    });
    createdEnquiryIds.push(enq.id);

    const rr = await prisma.vendorRateRequest.create({
      data: {
        requestNo: `RR-A-${runSuffix}`,
        enquiryId: enq.id,
        mode: TransportMode.SEA,
        status: RateRequestStatus.DRAFT,
        recipients: {
          create: { agentId: agent.id, recipientEmail: 'rr@agent.test' },
        },
      },
    });
    createdRateRequestIds.push(rr.id);

    await expect(service.deactivateAgent(agent.id, actorId)).rejects.toThrow(
      ConflictException,
    );

    await prisma.vendorRateRequest.update({
      where: { id: rr.id },
      data: { status: RateRequestStatus.CANCELLED },
    });

    const deactivated = await service.deactivateAgent(agent.id, actorId);
    expect(deactivated.isActive).toBe(false);

    // LeadEmailLog preserved
    const preservedLog = await prisma.leadEmailLog.findUnique({
      where: { id: log.id },
    });
    expect(preservedLog).not.toBeNull();
    expect(preservedLog?.recipientEmail).toBe('hist@agent.test');

    // Reactivate works
    const reactivated = await service.activateAgent(agent.id, actorId);
    expect(reactivated.isActive).toBe(true);

    // AuditLog failure rolls back agent creation
    const failCode = `AFAIL-${runSuffix}`;
    const fnName = `fn_test_agt_audit_${runSuffix.toLowerCase()}`;
    const trgName = `trg_test_agt_audit_${runSuffix.toLowerCase()}`;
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
        WHEN (NEW."user_id" = '${actorId}'::uuid AND NEW."action" = 'AGENT_CREATED')
        EXECUTE FUNCTION "${fnName}"();
      `);

      await expect(
        service.createAgent({ code: failCode, name: 'Fail Agent' }, actorId),
      ).rejects.toThrow();

      const missing = await prisma.agent.findUnique({
        where: { code: failCode },
      });
      expect(missing).toBeNull();
    } finally {
      await prisma.$executeRawUnsafe(
        `DROP TRIGGER IF EXISTS "${trgName}" ON "audit_logs";`,
      );
      await prisma.$executeRawUnsafe(`DROP FUNCTION IF EXISTS "${fnName}"();`);
    }
  });
});
