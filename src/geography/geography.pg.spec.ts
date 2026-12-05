import {
  ConflictException,
  UnprocessableEntityException,
} from '@nestjs/common';
import { PortType, PrismaClient } from '@prisma/client';
import { randomUUID } from 'node:crypto';
import type { PrismaService } from '../database/prisma.service.js';
import { GeographyService } from './geography.service.js';

const testDbUrl = process.env.TEST_DATABASE_URL;

describe.skipIf(!testDbUrl)('Geography Master Data PostgreSQL Integration', () => {
  let prisma: PrismaClient;
  let prisma2: PrismaClient;
  let service: GeographyService;
  let service2: GeographyService;

  const runSuffix = randomUUID().slice(0, 6).toUpperCase();
  let actorId: string;

  const createdCountryIds: string[] = [];
  const createdStateIds: string[] = [];
  const createdCityIds: string[] = [];
  const createdBranchIds: string[] = [];
  const createdPortIds: string[] = [];
  const createdAgentCoverageIds: string[] = [];
  const createdAgentIds: string[] = [];

  beforeAll(async () => {
    prisma = new PrismaClient({ datasources: { db: { url: testDbUrl } } });
    prisma2 = new PrismaClient({ datasources: { db: { url: testDbUrl } } });
    await prisma.$connect();
    await prisma2.$connect();

    service = new GeographyService(prisma as unknown as PrismaService);
    service2 = new GeographyService(prisma2 as unknown as PrismaService);

    const user = await prisma.user.create({
      data: {
        name: `Geo PG User ${runSuffix}`,
        email: `geo-pg-${runSuffix.toLowerCase()}@example.com`,
        passwordHash: 'hash',
      },
    });
    actorId = user.id;
  });

  afterAll(async () => {
    if (createdAgentCoverageIds.length > 0) {
      await prisma.agentCoverage.deleteMany({
        where: { id: { in: createdAgentCoverageIds } },
      });
    }
    if (createdAgentIds.length > 0) {
      await prisma.agent.deleteMany({ where: { id: { in: createdAgentIds } } });
    }
    if (createdPortIds.length > 0) {
      await prisma.port.deleteMany({ where: { id: { in: createdPortIds } } });
    }
    if (createdBranchIds.length > 0) {
      await prisma.branch.deleteMany({ where: { id: { in: createdBranchIds } } });
    }
    if (createdCityIds.length > 0) {
      await prisma.city.deleteMany({ where: { id: { in: createdCityIds } } });
    }
    if (createdStateIds.length > 0) {
      await prisma.state.deleteMany({ where: { id: { in: createdStateIds } } });
    }
    if (createdCountryIds.length > 0) {
      await prisma.country.deleteMany({ where: { id: { in: createdCountryIds } } });
    }
    if (actorId) {
      await prisma.auditLog.deleteMany({ where: { userId: actorId } });
      await prisma.user.deleteMany({ where: { id: actorId } });
    }
    await prisma?.$disconnect();
    await prisma2?.$disconnect();
  });

  it('creates Country, State, and City, enforces DB uniqueness and parent-active rules, and records AuditLogs', async () => {
    const country = await service.createCountry(
      { code: `K${runSuffix}`, name: `Kuwait ${runSuffix}` },
      actorId,
    );
    createdCountryIds.push(country.id);
    expect(country.isActive).toBe(true);

    // Duplicate code & duplicate name rejected
    await expect(
      service.createCountry(
        { code: `K${runSuffix}`, name: `Other ${runSuffix}` },
        actorId,
      ),
    ).rejects.toThrow(ConflictException);
    await expect(
      service.createCountry(
        { code: `X${runSuffix}`, name: `Kuwait ${runSuffix}` },
        actorId,
      ),
    ).rejects.toThrow(ConflictException);

    // State creation with valid Country
    const state = await service.createState(
      { countryId: country.id, code: 'FW', name: `Farwaniya ${runSuffix}` },
      actorId,
    );
    createdStateIds.push(state.id);

    // Duplicate state name in same country rejected
    await expect(
      service.createState(
        { countryId: country.id, name: `Farwaniya ${runSuffix}` },
        actorId,
      ),
    ).rejects.toThrow(ConflictException);

    // Nonexistent country rejected
    await expect(
      service.createState(
        { countryId: randomUUID(), name: `Bad ${runSuffix}` },
        actorId,
      ),
    ).rejects.toThrow(UnprocessableEntityException);

    // City creation with valid State
    const city = await service.createCity(
      { stateId: state.id, name: `Ardiya ${runSuffix}` },
      actorId,
    );
    createdCityIds.push(city.id);

    // Duplicate city name in same state rejected
    await expect(
      service.createCity(
        { stateId: state.id, name: `Ardiya ${runSuffix}` },
        actorId,
      ),
    ).rejects.toThrow(ConflictException);

    // Nonexistent state rejected
    await expect(
      service.createCity(
        { stateId: randomUUID(), name: `BadCity ${runSuffix}` },
        actorId,
      ),
    ).rejects.toThrow(UnprocessableEntityException);

    // Update & audit logs
    await service.updateCountry(country.id, { name: `Kuwait Updated ${runSuffix}` }, actorId);
    const audits = await prisma.auditLog.findMany({
      where: { userId: actorId, module: 'MASTER_DATA' },
    });
    expect(audits.some((a) => a.action === 'COUNTRY_CREATED')).toBe(true);
    expect(audits.some((a) => a.action === 'COUNTRY_UPDATED')).toBe(true);
    expect(audits.some((a) => a.action === 'STATE_CREATED')).toBe(true);
    expect(audits.some((a) => a.action === 'CITY_CREATED')).toBe(true);
  });

  it('enforces parent-child and operational reference deactivation restrictions', async () => {
    const country = await service.createCountry(
      { code: `D${runSuffix}`, name: `Deact Country ${runSuffix}` },
      actorId,
    );
    createdCountryIds.push(country.id);

    const state = await service.createState(
      { countryId: country.id, name: `Deact State ${runSuffix}` },
      actorId,
    );
    createdStateIds.push(state.id);

    const city = await service.createCity(
      { stateId: state.id, name: `Deact City ${runSuffix}` },
      actorId,
    );
    createdCityIds.push(city.id);

    const branch = await prisma.branch.create({
      data: {
        code: `BR-${runSuffix}`,
        name: `Branch ${runSuffix}`,
        countryId: country.id,
        cityId: city.id,
        isActive: true,
      },
    });
    createdBranchIds.push(branch.id);

    const port = await prisma.port.create({
      data: {
        code: `PT-${runSuffix}`,
        name: `Port ${runSuffix}`,
        portType: PortType.SEA,
        countryId: country.id,
        cityId: city.id,
        isActive: true,
      },
    });
    createdPortIds.push(port.id);

    // Blocked at every level while active dependents exist
    await expect(service.deactivateCountry(country.id, actorId)).rejects.toThrow(
      ConflictException,
    );
    await expect(service.deactivateState(state.id, actorId)).rejects.toThrow(
      ConflictException,
    );
    await expect(service.deactivateCity(city.id, actorId)).rejects.toThrow(
      ConflictException,
    );

    // Deactivate branch & port -> city can now deactivate
    await prisma.branch.update({ where: { id: branch.id }, data: { isActive: false } });
    await prisma.port.update({ where: { id: port.id }, data: { isActive: false } });

    const deactCity = await service.deactivateCity(city.id, actorId);
    expect(deactCity.isActive).toBe(false);

    // Assigning new city to inactive state is blocked; deactivating state now succeeds
    const deactState = await service.deactivateState(state.id, actorId);
    expect(deactState.isActive).toBe(false);

    await expect(
      service.createCity({ stateId: state.id, name: `LateCity ${runSuffix}` }, actorId),
    ).rejects.toThrow(UnprocessableEntityException);

    // Country now deactivates cleanly; creating state on inactive country is blocked
    const deactCountry = await service.deactivateCountry(country.id, actorId);
    expect(deactCountry.isActive).toBe(false);

    await expect(
      service.createState({ countryId: country.id, name: `LateState ${runSuffix}` }, actorId),
    ).rejects.toThrow(UnprocessableEntityException);
  });

  it('rolls back data change atomically when AuditLog insertion fails', async () => {
    const uniqueCode = `R${runSuffix}`;
    const fnName = `fn_test_geo_audit_fail_${runSuffix.toLowerCase()}`;
    const trgName = `trg_test_geo_audit_fail_${runSuffix.toLowerCase()}`;

    try {
      await prisma.$executeRawUnsafe(`
        CREATE OR REPLACE FUNCTION "${fnName}"()
        RETURNS TRIGGER
        LANGUAGE plpgsql
        AS $$
        BEGIN
          RAISE EXCEPTION 'Simulated audit failure' USING ERRCODE = 'P0001';
        END;
        $$;
      `);
      await prisma.$executeRawUnsafe(`
        CREATE TRIGGER "${trgName}"
        BEFORE INSERT ON "audit_logs"
        FOR EACH ROW
        WHEN (NEW."user_id" = '${actorId}'::uuid AND NEW."action" = 'COUNTRY_CREATED')
        EXECUTE FUNCTION "${fnName}"();
      `);

      await expect(
        service.createCountry(
          { code: uniqueCode, name: `Rollback Country ${runSuffix}` },
          actorId,
        ),
      ).rejects.toThrow();

      const found = await prisma.country.findUnique({ where: { code: uniqueCode } });
      expect(found).toBeNull();
    } finally {
      await prisma.$executeRawUnsafe(
        `DROP TRIGGER IF EXISTS "${trgName}" ON "audit_logs";`,
      );
      await prisma.$executeRawUnsafe(`DROP FUNCTION IF EXISTS "${fnName}"();`);
    }
  });

  it('supports filtering and pagination and handles concurrent duplicate creation safely', async () => {
    const concCode = `C${runSuffix}`;
    const results = await Promise.allSettled([
      service.createCountry({ code: concCode, name: `Conc Country ${runSuffix}` }, actorId),
      service2.createCountry({ code: concCode, name: `Conc Country ${runSuffix}` }, actorId),
    ]);

    const fulfilled = results.filter((r) => r.status === 'fulfilled');
    const rejected = results.filter((r) => r.status === 'rejected');
    expect(fulfilled).toHaveLength(1);
    expect(rejected).toHaveLength(1);
    if (fulfilled[0].status === 'fulfilled') {
      createdCountryIds.push(fulfilled[0].value.id);
    }
    if (rejected[0].status === 'rejected') {
      expect(rejected[0].reason).toBeInstanceOf(ConflictException);
    }

    const parentCountry = await service.createCountry(
      { code: `P${runSuffix}`, name: `Page Country ${runSuffix}` },
      actorId,
    );
    createdCountryIds.push(parentCountry.id);

    const s1 = await service.createState(
      { countryId: parentCountry.id, name: `Alpha ${runSuffix}` },
      actorId,
    );
    const s2 = await service.createState(
      { countryId: parentCountry.id, name: `Beta ${runSuffix}` },
      actorId,
    );
    createdStateIds.push(s1.id, s2.id);

    const statePage1 = await service.listStates({
      countryId: parentCountry.id,
      page: 1,
      limit: 1,
      isActive: true,
    });
    expect(statePage1.data).toHaveLength(1);
    expect(statePage1.meta.total).toBe(2);
    expect(statePage1.meta.totalPages).toBe(2);
  });

  it('rejects reassigning State to inactive Country and City to inactive State, preserving original parents', async () => {
    const activeCountry = await service.createCountry(
      { code: `A1${runSuffix.slice(0, 4)}`, name: `Active C1 ${runSuffix}` },
      actorId,
    );
    const inactiveCountry = await service.createCountry(
      { code: `I1${runSuffix.slice(0, 4)}`, name: `Inactive C1 ${runSuffix}` },
      actorId,
    );
    createdCountryIds.push(activeCountry.id, inactiveCountry.id);
    await service.deactivateCountry(inactiveCountry.id, actorId);

    const state = await service.createState(
      { countryId: activeCountry.id, name: `Reassign State ${runSuffix}` },
      actorId,
    );
    createdStateIds.push(state.id);

    await expect(
      service.updateState(state.id, { countryId: inactiveCountry.id }, actorId),
    ).rejects.toThrow(UnprocessableEntityException);

    const persistedState = await prisma.state.findUniqueOrThrow({
      where: { id: state.id },
    });
    expect(persistedState.countryId).toBe(activeCountry.id);

    const inactiveState = await service.createState(
      { countryId: activeCountry.id, name: `Inactive S1 ${runSuffix}` },
      actorId,
    );
    createdStateIds.push(inactiveState.id);
    await service.deactivateState(inactiveState.id, actorId);

    const city = await service.createCity(
      { stateId: state.id, name: `Reassign City ${runSuffix}` },
      actorId,
    );
    createdCityIds.push(city.id);

    await expect(
      service.updateCity(city.id, { stateId: inactiveState.id }, actorId),
    ).rejects.toThrow(UnprocessableEntityException);

    const persistedCity = await prisma.city.findUniqueOrThrow({
      where: { id: city.id },
    });
    expect(persistedCity.stateId).toBe(state.id);
  });

  it('enforces AgentCoverage deactivation rules for Country, State, and City', async () => {
    const country = await service.createCountry(
      { code: `AC${runSuffix.slice(0, 4)}`, name: `AgentCov Country ${runSuffix}` },
      actorId,
    );
    createdCountryIds.push(country.id);

    const state = await service.createState(
      { countryId: country.id, name: `AgentCov State ${runSuffix}` },
      actorId,
    );
    createdStateIds.push(state.id);

    const city = await service.createCity(
      { stateId: state.id, name: `AgentCov City ${runSuffix}` },
      actorId,
    );
    createdCityIds.push(city.id);

    const agent = await prisma.agent.create({
      data: {
        code: `AGT-${runSuffix}`,
        name: `Test Agent ${runSuffix}`,
        isActive: true,
      },
    });
    createdAgentIds.push(agent.id);

    // Separate coverage rows so we can test Country, State, and City independently
    const covCountry = await prisma.agentCoverage.create({
      data: { agentId: agent.id, countryId: country.id, isActive: true },
    });
    createdAgentCoverageIds.push(covCountry.id);

    await expect(service.deactivateCountry(country.id, actorId)).rejects.toThrow(
      ConflictException,
    );
    // Inactive AgentCoverage on active Agent does NOT block Country
    await prisma.agentCoverage.update({
      where: { id: covCountry.id },
      data: { isActive: false },
    });

    const covCity = await prisma.agentCoverage.create({
      data: {
        agentId: agent.id,
        countryId: country.id,
        stateId: state.id,
        cityId: city.id,
        isActive: true,
      },
    });
    createdAgentCoverageIds.push(covCity.id);

    // Active Agent + active AgentCoverage blocks City, State, and Country
    await expect(service.deactivateCity(city.id, actorId)).rejects.toThrow(
      ConflictException,
    );
    await expect(service.deactivateState(state.id, actorId)).rejects.toThrow(
      ConflictException,
    );
    await expect(service.deactivateCountry(country.id, actorId)).rejects.toThrow(
      ConflictException,
    );

    // Inactive Agent + active AgentCoverage does NOT block City/State/Country
    await prisma.agent.update({
      where: { id: agent.id },
      data: { isActive: false },
    });

    const deactCity = await service.deactivateCity(city.id, actorId);
    expect(deactCity.isActive).toBe(false);

    const deactState = await service.deactivateState(state.id, actorId);
    expect(deactState.isActive).toBe(false);

    const deactCountry = await service.deactivateCountry(country.id, actorId);
    expect(deactCountry.isActive).toBe(false);
  });

  it('serializes concurrent createState vs deactivateCountry and createCity vs deactivateState without leaving active children under inactive parents', async () => {
    // 1) Controlled lock: parent FOR UPDATE acquired first -> createState waits on FOR SHARE and rejects inactive parent
    const c1 = await service.createCountry(
      { code: `L1${runSuffix.slice(0, 4)}`, name: `Lock C1 ${runSuffix}` },
      actorId,
    );
    createdCountryIds.push(c1.id);

    let releaseDeact!: () => void;
    const deactReleasePromise = new Promise<void>((r) => {
      releaseDeact = r;
    });
    let deactLocked!: () => void;
    const deactLockedPromise = new Promise<void>((r) => {
      deactLocked = r;
    });

    const deactTx = prisma2.$transaction(async (tx) => {
      await tx.$queryRaw`SELECT id FROM countries WHERE id = ${c1.id}::uuid FOR UPDATE`;
      await tx.country.update({ where: { id: c1.id }, data: { isActive: false } });
      deactLocked();
      await deactReleasePromise;
    });

    await deactLockedPromise;
    const blockedCreateState = service.createState(
      { countryId: c1.id, name: `Blocked State ${runSuffix}` },
      actorId,
    );
    releaseDeact();
    await deactTx;
    await expect(blockedCreateState).rejects.toThrow(UnprocessableEntityException);

    // 2) Race createState vs deactivateCountry on 2 connections -> never leaves active State under inactive Country
    const c2 = await service.createCountry(
      { code: `L2${runSuffix.slice(0, 4)}`, name: `Lock C2 ${runSuffix}` },
      actorId,
    );
    createdCountryIds.push(c2.id);

    const stateRace = await Promise.allSettled([
      service.createState({ countryId: c2.id, name: `Race State ${runSuffix}` }, actorId),
      service2.deactivateCountry(c2.id, actorId),
    ]);
    if (stateRace[0].status === 'fulfilled') {
      createdStateIds.push(stateRace[0].value.id);
    }
    const c2Final = await prisma.country.findUniqueOrThrow({ where: { id: c2.id } });
    const c2ActiveStates = await prisma.state.count({
      where: { countryId: c2.id, isActive: true },
    });
    expect(c2Final.isActive || c2ActiveStates === 0).toBe(true);

    // 3) Race createCity vs deactivateState on 2 connections -> never leaves active City under inactive State
    const c3 = await service.createCountry(
      { code: `L3${runSuffix.slice(0, 4)}`, name: `Lock C3 ${runSuffix}` },
      actorId,
    );
    createdCountryIds.push(c3.id);
    const s3 = await service.createState(
      { countryId: c3.id, name: `Lock S3 ${runSuffix}` },
      actorId,
    );
    createdStateIds.push(s3.id);

    const cityRace = await Promise.allSettled([
      service.createCity({ stateId: s3.id, name: `Race City ${runSuffix}` }, actorId),
      service2.deactivateState(s3.id, actorId),
    ]);
    if (cityRace[0].status === 'fulfilled') {
      createdCityIds.push(cityRace[0].value.id);
    }
    const s3Final = await prisma.state.findUniqueOrThrow({ where: { id: s3.id } });
    const s3ActiveCities = await prisma.city.count({
      where: { stateId: s3.id, isActive: true },
    });
    expect(s3Final.isActive || s3ActiveCities === 0).toBe(true);
  });
});
