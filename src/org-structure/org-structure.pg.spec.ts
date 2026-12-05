import {
  ConflictException,
  UnprocessableEntityException,
} from '@nestjs/common';
import {
  AccountType,
  BookingStatus,
  JobClosureStatus,
  JobOperationalStatus,
  JournalEntryStatus,
  PrismaClient,
} from '@prisma/client';
import { randomUUID } from 'node:crypto';
import { ApprovalPolicyService } from '../approvals/approval-policy.service.js';
import { ApprovalTargetHandlerRegistry } from '../approvals/approval-target-handler.registry.js';
import { ApprovalWorkflowPolicyService } from '../approvals/approval-workflow-policy.service.js';
import { ApprovalsService } from '../approvals/approvals.service.js';
import { PrismaService } from '../database/prisma.service.js';
import { GeographyService } from '../geography/geography.service.js';
import { JournalsService } from '../journals/journals.service.js';
import { OrgStructureService } from './org-structure.service.js';

const testDbUrl = process.env.TEST_DATABASE_URL;

describe.skipIf(!testDbUrl)('OrgStructure PostgreSQL Integration', () => {
  let prisma: PrismaClient;
  let prisma2: PrismaClient;
  let orgService: OrgStructureService;
  let orgService2: OrgStructureService;
  let geoService: GeographyService;
  let journalsService: JournalsService;

  const runSuffix = randomUUID().slice(0, 6).toUpperCase();
  let actorId: string;
  let fyYear: number;
  let fyId: string;
  let periodId: string;
  let baseCurrencyId: string;
  let arAccountId: string;
  let apAccountId: string;

  const createdBranchIds: string[] = [];
  const createdDeptIds: string[] = [];
  const createdDesigIds: string[] = [];
  const createdCityIds: string[] = [];
  const createdStateIds: string[] = [];
  const createdCountryIds: string[] = [];
  const createdJobIds: string[] = [];
  const createdBookingIds: string[] = [];
  const createdQvIds: string[] = [];
  const createdQtIds: string[] = [];
  const createdEnqIds: string[] = [];
  const createdCustIds: string[] = [];
  const createdJournalIds: string[] = [];
  const createdCoaIds: string[] = [];
  let createdAccountingConfigId: string | null = null;

  beforeAll(async () => {
    prisma = new PrismaClient({ datasources: { db: { url: testDbUrl } } });
    prisma2 = new PrismaClient({ datasources: { db: { url: testDbUrl } } });
    await prisma.$connect();
    await prisma2.$connect();

    const [dbRow] = await prisma.$queryRawUnsafe<Array<{ db: string }>>(
      'SELECT current_database() AS db',
    );
    if (dbRow?.db !== 'freight_forwarding_erp_test') {
      throw new Error(`Refusing to run PG tests against database "${dbRow?.db}"`);
    }

    orgService = new OrgStructureService(prisma as unknown as PrismaService);
    orgService2 = new OrgStructureService(prisma2 as unknown as PrismaService);
    geoService = new GeographyService(prisma2 as unknown as PrismaService);

    const workflowService = new ApprovalWorkflowPolicyService();
    const policyService = new ApprovalPolicyService(prisma as unknown as PrismaService);
    const registry = new ApprovalTargetHandlerRegistry();
    const approvalsService = new ApprovalsService(
      prisma as unknown as PrismaService,
      policyService,
      registry,
    );
    journalsService = new JournalsService(
      prisma2 as unknown as PrismaService,
      workflowService,
      approvalsService,
    );

    const user = await prisma.user.create({
      data: {
        name: `Org PG User ${runSuffix}`,
        email: `org-pg-${runSuffix.toLowerCase()}@example.com`,
        passwordHash: 'hash',
      },
    });
    actorId = user.id;

    let baseCurr = await prisma.currency.findFirst({ where: { isBase: true, isActive: true } });
    if (!baseCurr) {
      baseCurr = await prisma.currency.create({
        data: { code: `OB${runSuffix.slice(0, 4)}`, name: `Org Base ${runSuffix}`, isBase: true },
      });
    }
    baseCurrencyId = baseCurr.id;

    const arAcc = await prisma.chartOfAccount.create({
      data: {
        accountCode: `ORG-AR-${runSuffix}`,
        name: `Org AR ${runSuffix}`,
        accountType: AccountType.ASSET,
        isPosting: true,
        isActive: true,
      },
    });
    const apAcc = await prisma.chartOfAccount.create({
      data: {
        accountCode: `ORG-AP-${runSuffix}`,
        name: `Org AP ${runSuffix}`,
        accountType: AccountType.LIABILITY,
        isPosting: true,
        isActive: true,
      },
    });
    arAccountId = arAcc.id;
    apAccountId = apAcc.id;
    createdCoaIds.push(arAccountId, apAccountId);

    const activeCfg = await prisma.accountingConfig.findFirst({ where: { isActive: true } });
    if (!activeCfg) {
      const fxAcc = await prisma.chartOfAccount.create({
        data: {
          accountCode: `ORG-FX-${runSuffix}`,
          name: `Org FX ${runSuffix}`,
          accountType: AccountType.EXPENSE,
          isPosting: true,
          isActive: true,
        },
      });
      const retAcc = await prisma.chartOfAccount.create({
        data: {
          accountCode: `ORG-RE-${runSuffix}`,
          name: `Org RE ${runSuffix}`,
          accountType: AccountType.EQUITY,
          isPosting: true,
          isActive: true,
        },
      });
      createdCoaIds.push(fxAcc.id, retAcc.id);
      const createdCfg = await prisma.accountingConfig.create({
        data: {
          baseCurrencyId,
          arControlAccountId: arAccountId,
          apControlAccountId: apAccountId,
          fxGainLossAccountId: fxAcc.id,
          retainedEarningsAccountId: retAcc.id,
          isActive: true,
        },
      });
      createdAccountingConfigId = createdCfg.id;
    }

    const allocated = await prisma.$transaction(async (tx) => {
      await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtext('test:fiscal_years:fixture_alloc'))`;
      const [maxYrRow] = await tx.$queryRawUnsafe<Array<{ max_yr: number | null }>>(
        `SELECT MAX(EXTRACT(YEAR FROM end_date))::int AS max_yr FROM fiscal_years`,
      );
      const yr = Math.max(4000, (maxYrRow?.max_yr ?? 4000) + 2);
      const fy = await tx.fiscalYear.create({
        data: {
          code: `ORGFY-${runSuffix}`,
          name: `Org FY ${runSuffix}`,
          startDate: new Date(`${yr}-01-01T00:00:00.000Z`),
          endDate: new Date(`${yr}-12-31T00:00:00.000Z`),
          status: 'OPEN',
        },
      });
      const ap = await tx.accountingPeriod.create({
        data: {
          fiscalYearId: fy.id,
          periodCode: `ORGP1-${runSuffix}`,
          name: `Jan ${yr}`,
          startDate: new Date(`${yr}-01-01T00:00:00.000Z`),
          endDate: new Date(`${yr}-01-31T00:00:00.000Z`),
          status: 'OPEN',
        },
      });
      return { yr, fyId: fy.id, periodId: ap.id };
    });
    fyYear = allocated.yr;
    fyId = allocated.fyId;
    periodId = allocated.periodId;
  });

  afterAll(async () => {
    for (const jeId of createdJournalIds) {
      await prisma.journalEntryLine.deleteMany({ where: { journalEntryId: jeId } });
      await prisma.journalEntry.deleteMany({ where: { id: jeId } });
    }
    if (createdJobIds.length > 0) {
      await prisma.job.deleteMany({ where: { id: { in: createdJobIds } } });
    }
    if (createdBookingIds.length > 0) {
      await prisma.booking.deleteMany({ where: { id: { in: createdBookingIds } } });
    }
    if (createdQvIds.length > 0) {
      await prisma.quotationVersion.deleteMany({ where: { id: { in: createdQvIds } } });
    }
    if (createdQtIds.length > 0) {
      await prisma.quotation.deleteMany({ where: { id: { in: createdQtIds } } });
    }
    if (createdEnqIds.length > 0) {
      await prisma.salesEnquiry.deleteMany({ where: { id: { in: createdEnqIds } } });
    }
    if (createdCustIds.length > 0) {
      await prisma.customer.deleteMany({ where: { id: { in: createdCustIds } } });
    }
    if (createdBranchIds.length > 0) {
      await prisma.branch.deleteMany({ where: { id: { in: createdBranchIds } } });
    }
    if (createdDeptIds.length > 0) {
      await prisma.department.deleteMany({ where: { id: { in: createdDeptIds } } });
    }
    if (createdDesigIds.length > 0) {
      await prisma.designation.deleteMany({ where: { id: { in: createdDesigIds } } });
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
    if (createdAccountingConfigId) {
      await prisma.accountingConfig.deleteMany({
        where: { id: createdAccountingConfigId },
      });
    }
    if (createdCoaIds.length > 0) {
      await prisma.chartOfAccount.deleteMany({ where: { id: { in: createdCoaIds } } });
    }
    if (actorId) {
      await prisma.auditLog.deleteMany({ where: { userId: actorId } });
      await prisma.user.deleteMany({ where: { id: actorId } });
    }
    await prisma?.$disconnect();
    await prisma2?.$disconnect();
  });

  it('performs CRUD, uniqueness, geography validation, explicit-null updates, and AuditLog rollback for Branches, Departments, and Designations', async () => {
    const c1 = await geoService.createCountry(
      { code: `O1${runSuffix}`, name: `Org C1 ${runSuffix}` },
      actorId,
    );
    const c2 = await geoService.createCountry(
      { code: `O2${runSuffix}`, name: `Org C2 ${runSuffix}` },
      actorId,
    );
    createdCountryIds.push(c1.id, c2.id);

    const s1 = await geoService.createState(
      { countryId: c1.id, name: `Org S1 ${runSuffix}` },
      actorId,
    );
    const s2 = await geoService.createState(
      { countryId: c2.id, name: `Org S2 ${runSuffix}` },
      actorId,
    );
    createdStateIds.push(s1.id, s2.id);

    const city1 = await geoService.createCity(
      { stateId: s1.id, name: `Org City1 ${runSuffix}` },
      actorId,
    );
    const city2 = await geoService.createCity(
      { stateId: s2.id, name: `Org City2 ${runSuffix}` },
      actorId,
    );
    createdCityIds.push(city1.id, city2.id);

    // Branch with valid Country & City
    const br = await orgService.createBranch(
      {
        code: `OBR1-${runSuffix}`,
        name: `Org Branch 1 ${runSuffix}`,
        countryId: c1.id,
        cityId: city1.id,
        address: 'Block 1',
        phone: '+965-1234',
        email: 'br1@example.com',
      },
      actorId,
    );
    createdBranchIds.push(br.id);

    // Duplicate branch code -> 409
    await expect(
      orgService.createBranch(
        { code: `OBR1-${runSuffix}`, name: 'Dup Branch' },
        actorId,
      ),
    ).rejects.toThrow(ConflictException);

    // Branch with only cityId -> does NOT silently populate countryId
    const brCityOnly = await orgService.createBranch(
      { code: `OBR2-${runSuffix}`, name: `CityOnly ${runSuffix}`, cityId: city2.id },
      actorId,
    );
    createdBranchIds.push(brCityOnly.id);
    expect(brCityOnly.countryId).toBeNull();
    expect(brCityOnly.cityId).toBe(city2.id);

    // Country / City mismatch -> 422
    await expect(
      orgService.createBranch(
        { code: `OBRM-${runSuffix}`, name: 'Mismatch', countryId: c1.id, cityId: city2.id },
        actorId,
      ),
    ).rejects.toThrow(UnprocessableEntityException);

    // Update with omitted vs explicit null
    const updatedBr = await orgService.updateBranch(
      br.id,
      { address: null, email: null, cityId: null },
      actorId,
    );
    expect(updatedBr.countryId).toBe(c1.id);
    expect(updatedBr.cityId).toBeNull();
    expect(updatedBr.address).toBeNull();
    expect(updatedBr.email).toBeNull();
    expect(updatedBr.phone).toBe('+965-1234');

    // Inactive Country/State/City rejection
    const cInact = await geoService.createCountry(
      { code: `OI${runSuffix}`, name: `Inact C ${runSuffix}` },
      actorId,
    );
    createdCountryIds.push(cInact.id);
    const sInact = await geoService.createState(
      { countryId: cInact.id, name: `Inact S ${runSuffix}` },
      actorId,
    );
    createdStateIds.push(sInact.id);
    const cityInact = await geoService.createCity(
      { stateId: sInact.id, name: `Inact City ${runSuffix}` },
      actorId,
    );
    createdCityIds.push(cityInact.id);

    await geoService.deactivateCity(cityInact.id, actorId);
    await expect(
      orgService.createBranch(
        { code: `OBRI1-${runSuffix}`, name: 'InactCity', cityId: cityInact.id },
        actorId,
      ),
    ).rejects.toThrow(UnprocessableEntityException);

    await geoService.deactivateState(sInact.id, actorId);
    await geoService.deactivateCountry(cInact.id, actorId);
    await expect(
      orgService.createBranch(
        { code: `OBRI2-${runSuffix}`, name: 'InactC', countryId: cInact.id },
        actorId,
      ),
    ).rejects.toThrow(UnprocessableEntityException);

    // Department & Designation CRUD + uniqueness + deactivation
    const dept = await orgService.createDepartment(
      { code: `DEP-${runSuffix}`, name: `Dept ${runSuffix}` },
      actorId,
    );
    createdDeptIds.push(dept.id);
    await expect(
      orgService.createDepartment(
        { code: `DEP2-${runSuffix}`, name: `Dept ${runSuffix}` },
        actorId,
      ),
    ).rejects.toThrow(ConflictException);
    const deactDept = await orgService.deactivateDepartment(dept.id, actorId);
    expect(deactDept.isActive).toBe(false);

    const desig = await orgService.createDesignation(
      { code: `DES-${runSuffix}`, name: `Desig ${runSuffix}` },
      actorId,
    );
    createdDesigIds.push(desig.id);
    await expect(
      orgService.createDesignation(
        { code: `DES-${runSuffix}`, name: `Desig2 ${runSuffix}` },
        actorId,
      ),
    ).rejects.toThrow(ConflictException);
    const deactDesig = await orgService.deactivateDesignation(desig.id, actorId);
    expect(deactDesig.isActive).toBe(false);

    // AuditLog rollback test
    const rbCode = `OBRRB-${runSuffix}`;
    const fnName = `fn_test_org_audit_fail_${runSuffix.toLowerCase()}`;
    const trgName = `trg_test_org_audit_fail_${runSuffix.toLowerCase()}`;
    try {
      await prisma.$executeRawUnsafe(`
        CREATE OR REPLACE FUNCTION "${fnName}"()
        RETURNS TRIGGER LANGUAGE plpgsql AS $$
        BEGIN
          RAISE EXCEPTION 'Simulated org audit fail' USING ERRCODE = 'P0001';
        END; $$;
      `);
      await prisma.$executeRawUnsafe(`
        CREATE TRIGGER "${trgName}"
        BEFORE INSERT ON "audit_logs"
        FOR EACH ROW
        WHEN (NEW."user_id" = '${actorId}'::uuid AND NEW."action" = 'BRANCH_CREATED')
        EXECUTE FUNCTION "${fnName}"();
      `);
      await expect(
        orgService.createBranch({ code: rbCode, name: 'Rollback Branch' }, actorId),
      ).rejects.toThrow();
      expect(await prisma.branch.findUnique({ where: { code: rbCode } })).toBeNull();
    } finally {
      await prisma.$executeRawUnsafe(`DROP TRIGGER IF EXISTS "${trgName}" ON "audit_logs";`);
      await prisma.$executeRawUnsafe(`DROP FUNCTION IF EXISTS "${fnName}"();`);
    }
  });

  it('enforces Branch deactivation lifecycle rules across JournalEntry, Job, and Booking', async () => {
    const br = await orgService.createBranch(
      { code: `OBRD-${runSuffix}`, name: `Deact Branch ${runSuffix}` },
      actorId,
    );
    createdBranchIds.push(br.id);

    // 1. DRAFT JournalEntry blocks deactivation; POSTED allows
    const je = await prisma.journalEntry.create({
      data: {
        entryDate: new Date(`${fyYear}-01-15T00:00:00.000Z`),
        fiscalYearId: fyId,
        accountingPeriodId: periodId,
        branchId: br.id,
        currencyId: baseCurrencyId,
        baseCurrencyId,
        description: `Org JE ${runSuffix}`,
        status: JournalEntryStatus.DRAFT,
        createdById: actorId,
      },
    });
    createdJournalIds.push(je.id);
    await expect(orgService.deactivateBranch(br.id, actorId)).rejects.toThrow(
      ConflictException,
    );
    await prisma.journalEntry.update({
      where: { id: je.id },
      data: { status: JournalEntryStatus.VOIDED, voidedById: actorId, voidedAt: new Date(), voidReason: 'test' },
    });

    // 2. Booking (CONFIRMED, no Job) blocks deactivation; CONFIRMED with CLOSED Job allows
    const cust = await prisma.customer.create({
      data: { code: `OCUST-${runSuffix}`, name: `Org Cust ${runSuffix}` },
    });
    createdCustIds.push(cust.id);
    const enq = await prisma.salesEnquiry.create({
      data: { enquiryNo: `OENQ-${runSuffix}`, customerId: cust.id, mode: 'SEA' },
    });
    createdEnqIds.push(enq.id);
    const qt = await prisma.quotation.create({
      data: { quotationNo: `OQT-${runSuffix}`, customerId: cust.id, enquiryId: enq.id },
    });
    createdQtIds.push(qt.id);
    const qv = await prisma.quotationVersion.create({
      data: {
        quotationId: qt.id,
        versionNo: 1,
        currencyId: baseCurrencyId,
        exchangeRateSnapshot: 1,
        subtotal: 100,
        taxTotal: 0,
        totalAmount: 100,
        validUntil: new Date('2030-01-01'),
      },
    });
    createdQvIds.push(qv.id);

    const bkg = await prisma.booking.create({
      data: {
        bookingNo: `OBKG-${runSuffix}`,
        quotationVersionId: qv.id,
        customerId: cust.id,
        branchId: br.id,
        mode: 'SEA',
        status: BookingStatus.CONFIRMED,
      },
    });
    createdBookingIds.push(bkg.id);
    await expect(orgService.deactivateBranch(br.id, actorId)).rejects.toThrow(
      ConflictException,
    );

    // Link OPEN Job -> still blocks; close Job -> CONFIRMED booking with CLOSED Job no longer blocks
    const job = await prisma.job.create({
      data: {
        jobNo: `OJOB-${runSuffix}`,
        bookingId: bkg.id,
        customerId: cust.id,
        branchId: br.id,
        mode: 'SEA',
        currencyId: baseCurrencyId,
        exchangeRateSnapshot: 1,
        budgetRevenueTotal: 100,
        budgetCostTotal: 50,
        operationalStatus: JobOperationalStatus.CREATED,
        closureStatus: JobClosureStatus.OPEN,
      },
    });
    createdJobIds.push(job.id);
    await expect(orgService.deactivateBranch(br.id, actorId)).rejects.toThrow(
      ConflictException,
    );

    await prisma.job.update({
      where: { id: job.id },
      data: { closureStatus: JobClosureStatus.CLOSED },
    });

    const deactBr = await orgService.deactivateBranch(br.id, actorId);
    expect(deactBr.isActive).toBe(false);
  });

  it('serializes concurrent Branch creation vs Country deactivation and Branch deactivation vs JournalEntry creation', async () => {
    // 1. Concurrent Country FOR UPDATE deactivation vs createBranch (FOR SHARE on countries)
    const country = await geoService.createCountry(
      { code: `OC${runSuffix}`, name: `Race Org C ${runSuffix}` },
      actorId,
    );
    createdCountryIds.push(country.id);

    let markCountryLocked!: () => void;
    const countryLockedPromise = new Promise<void>((r) => {
      markCountryLocked = r;
    });
    let releaseCountryDeact!: () => void;
    const countryDeactRelease = new Promise<void>((r) => {
      releaseCountryDeact = r;
    });

    const countryTx = prisma2.$transaction(async (tx) => {
      await tx.$queryRawUnsafe(
        `SELECT id FROM countries WHERE id = $1::uuid FOR UPDATE`,
        country.id,
      );
      await tx.country.update({
        where: { id: country.id },
        data: { isActive: false },
      });
      markCountryLocked();
      await countryDeactRelease;
    });

    await countryLockedPromise;
    const blockedBranchCreate = orgService.createBranch(
      { code: `ORCR-${runSuffix}`, name: 'Race Branch', countryId: country.id },
      actorId,
    );

    let geoWaitObserved = false;
    try {
      for (let i = 0; i < 40; i++) {
        const waits = await prisma.$queryRawUnsafe<Array<{ cnt: bigint }>>(`
          SELECT COUNT(*)::bigint AS cnt
          FROM pg_stat_activity
          WHERE datname = current_database()
            AND pid <> pg_backend_pid()
            AND wait_event_type = 'Lock'
            AND query ILIKE '%FROM countries%'
        `);
        if (Number(waits[0]?.cnt ?? 0) > 0) {
          geoWaitObserved = true;
          break;
        }
        await new Promise((r) => setTimeout(r, 15));
      }
    } finally {
      releaseCountryDeact();
    }
    expect(geoWaitObserved).toBe(true);
    await countryTx;
    await expect(blockedBranchCreate).rejects.toThrow(UnprocessableEntityException);

    // 2. Concurrent Branch deactivation vs JournalsService.createDraft (FOR SHARE on branches)
    const br = await orgService.createBranch(
      { code: `OBRJ-${runSuffix}`, name: `Race JE Branch ${runSuffix}` },
      actorId,
    );
    createdBranchIds.push(br.id);

    let markBranchLocked!: () => void;
    const branchLockedPromise = new Promise<void>((r) => {
      markBranchLocked = r;
    });
    let releaseBranchDeact!: () => void;
    const branchDeactRelease = new Promise<void>((r) => {
      releaseBranchDeact = r;
    });

    const branchDeactTx = prisma.$transaction(async (tx) => {
      await tx.$queryRawUnsafe(
        `SELECT id FROM branches WHERE id = $1::uuid FOR UPDATE`,
        br.id,
      );
      await tx.branch.update({ where: { id: br.id }, data: { isActive: false } });
      markBranchLocked();
      await branchDeactRelease;
    });

    await branchLockedPromise;
    const jeDesc = `Race JE ${runSuffix}`;
    const blockedJeCreate = journalsService.createDraft(
      {
        entryDate: `${fyYear}-01-15`,
        fiscalYearId: fyId,
        accountingPeriodId: periodId,
        branchId: br.id,
        currencyId: baseCurrencyId,
        description: jeDesc,
        lines: [
          { accountId: arAccountId, debitAmount: '10.00', creditAmount: '0' },
          { accountId: apAccountId, debitAmount: '0', creditAmount: '10.00' },
        ],
      },
      actorId,
    );

    let branchWaitObserved = false;
    try {
      for (let i = 0; i < 40; i++) {
        const waits = await prisma2.$queryRawUnsafe<Array<{ cnt: bigint }>>(`
          SELECT COUNT(*)::bigint AS cnt
          FROM pg_stat_activity
          WHERE datname = current_database()
            AND pid <> pg_backend_pid()
            AND wait_event_type = 'Lock'
            AND query ILIKE '%FROM branches%'
        `);
        if (Number(waits[0]?.cnt ?? 0) > 0) {
          branchWaitObserved = true;
          break;
        }
        await new Promise((r) => setTimeout(r, 15));
      }
    } finally {
      releaseBranchDeact();
    }
    expect(branchWaitObserved).toBe(true);
    await branchDeactTx;
    await expect(blockedJeCreate).rejects.toThrow(UnprocessableEntityException);
    expect(await prisma.journalEntry.count({ where: { description: jeDesc } })).toBe(0);
  });
});
