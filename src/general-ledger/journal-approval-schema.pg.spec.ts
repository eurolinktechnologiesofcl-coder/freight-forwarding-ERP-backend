import {
  ApprovalEntityType,
  ApprovalRequestStatus,
  ApprovalStepStatus,
  Prisma,
  PrismaClient,
} from '@prisma/client';
import { randomUUID } from 'node:crypto';

const testDbUrl = process.env.TEST_DATABASE_URL;

describe.skipIf(!testDbUrl)('Journal Approval Schema (Phase 3A.5-A)', () => {
  let prisma: PrismaClient;
  let actorId: string;
  let roleId: string;
  let baseCurrencyId: string;
  let fyId: string;
  let periodId: string;
  let quotationVersionId: string;
  let jobId: string;

  const createdApprovalRequestIds: string[] = [];
  const createdJournalEntryIds: string[] = [];

  const runSuffix = randomUUID().slice(0, 6).toUpperCase();
  let baseYear = 2201;

  async function createDraftJournal(label: string) {
    const je = await prisma.journalEntry.create({
      data: {
        entryDate: new Date(`${baseYear}-01-15T00:00:00.000Z`),
        fiscalYearId: fyId,
        accountingPeriodId: periodId,
        currencyId: baseCurrencyId,
        baseCurrencyId,
        description: `Phase 3A.5-A test journal ${label} (${runSuffix})`,
        createdById: actorId,
      },
    });
    createdJournalEntryIds.push(je.id);
    return je;
  }

  beforeAll(async () => {
    prisma = new PrismaClient({
      datasources: { db: { url: testDbUrl } },
    });
    await prisma.$connect();

    const [dbRow] = await prisma.$queryRawUnsafe<Array<{ db: string }>>(
      'SELECT current_database() AS db',
    );
    if (dbRow?.db !== 'freight_forwarding_erp_test') {
      throw new Error(`Refusing to run PG tests against database "${dbRow?.db}"`);
    }

    const user = await prisma.user.create({
      data: {
        name: 'Journal Approval Schema Tester',
        email: `jas-${runSuffix}@example.com`,
        passwordHash: 'hash',
      },
    });
    actorId = user.id;

    const role = await prisma.role.create({
      data: {
        name: `JAS_ROLE_${runSuffix}`,
        description: 'Test role for 3A.5-A schema spec',
      },
    });
    roleId = role.id;

    const existingBase = await prisma.currency.findFirst({ where: { isBase: true } });
    if (existingBase) {
      baseCurrencyId = existingBase.id;
    } else {
      const baseCur = await prisma.currency.create({
        data: {
          code: `JB${runSuffix.slice(0, 5)}`,
          name: `JAS Base ${runSuffix}`,
          decimalPlaces: 2,
          isBase: true,
          isActive: true,
        },
      });
      baseCurrencyId = baseCur.id;
    }

    const [maxFyRow] = await prisma.$queryRawUnsafe<
      Array<{ next_year: number }>
    >(
      `SELECT GREATEST(COALESCE(MAX(EXTRACT(YEAR FROM end_date))::int, 2200), 2200) + 1 AS next_year FROM fiscal_years`,
    );
    baseYear = Number(maxFyRow?.next_year ?? 2201);
    if (!Number.isInteger(baseYear) || baseYear < 1 || baseYear > 9999) {
      throw new Error(
        `No valid non-overlapping future fiscal year remaining (computed baseYear=${baseYear})`,
      );
    }

    const fy = await prisma.fiscalYear.create({
      data: {
        code: `JASFY-${runSuffix}`,
        name: `JAS FY ${runSuffix}`,
        startDate: new Date(`${baseYear}-01-01T00:00:00.000Z`),
        endDate: new Date(`${baseYear}-12-31T00:00:00.000Z`),
        status: 'OPEN',
      },
    });
    fyId = fy.id;

    const period = await prisma.accountingPeriod.create({
      data: {
        fiscalYearId: fyId,
        periodCode: `JASP1-${runSuffix}`,
        name: `Jan ${baseYear}`,
        startDate: new Date(`${baseYear}-01-01T00:00:00.000Z`),
        endDate: new Date(`${baseYear}-01-31T00:00:00.000Z`),
        status: 'OPEN',
      },
    });
    periodId = period.id;

    const cust = await prisma.customer.create({
      data: { code: `JASC-${runSuffix}`, name: `JAS Cust ${runSuffix}` },
    });
    const enq = await prisma.salesEnquiry.create({
      data: { enquiryNo: `JASE-${runSuffix}`, customerId: cust.id, mode: 'SEA' },
    });
    const qt = await prisma.quotation.create({
      data: { quotationNo: `JASQ-${runSuffix}`, customerId: cust.id, enquiryId: enq.id },
    });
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
    quotationVersionId = qv.id;

    const bkg = await prisma.booking.create({
      data: {
        bookingNo: `JASB-${runSuffix}`,
        quotationVersionId,
        customerId: cust.id,
        mode: 'SEA',
      },
    });
    const job = await prisma.job.create({
      data: {
        jobNo: `JASJ-${runSuffix}`,
        bookingId: bkg.id,
        customerId: cust.id,
        mode: 'SEA',
        currencyId: baseCurrencyId,
        exchangeRateSnapshot: 1,
        budgetRevenueTotal: 100,
        budgetCostTotal: 50,
      },
    });
    jobId = job.id;
  });

  afterAll(async () => {
    try {
      if (createdJournalEntryIds.length > 0) {
        await prisma.journalEntry.deleteMany({
          where: {
            id: { in: createdJournalEntryIds },
            approvalRequests: { none: {} },
          },
        });
      }
    } finally {
      await prisma.$disconnect();
    }
  });

  it('exposes JOURNAL_ENTRY in ApprovalEntityType enum in PostgreSQL and Prisma Client', async () => {
    expect(ApprovalEntityType.JOURNAL_ENTRY).toBe('JOURNAL_ENTRY');

    const rows = await prisma.$queryRawUnsafe<Array<{ enumlabel: string }>>(
      `SELECT e.enumlabel
       FROM pg_type t
       JOIN pg_enum e ON t.oid = e.enumtypid
       WHERE t.typname = 'ApprovalEntityType'
       ORDER BY e.enumsortorder`,
    );
    expect(rows.map((r) => r.enumlabel)).toContain('JOURNAL_ENTRY');
  });

  it('creates an ApprovalRequest for JOURNAL_ENTRY with workflowPolicySnapshot JSONB', async () => {
    const je = await createDraftJournal('snapshot');
    const snapshot = {
      requireApprovalForManualPost: true,
      requireApprovalForReversal: true,
      allowCreatorToApprove: false,
      allowCreatorToPost: false,
      allowManualFxOverride: false,
      requireVoidReason: true,
      entryNumberAllocationTiming: 'ON_POST',
      capturedAt: '2026-12-03T10:20:00.000Z',
    };

    const req = await prisma.approvalRequest.create({
      data: {
        entityType: ApprovalEntityType.JOURNAL_ENTRY,
        journalEntryId: je.id,
        requestedById: actorId,
        workflowPolicySnapshot: snapshot,
        steps: {
          create: [{ stepOrder: 1, requiredRoleId: roleId, isRequired: true }],
        },
      },
    });
    createdApprovalRequestIds.push(req.id);

    expect(req.entityType).toBe(ApprovalEntityType.JOURNAL_ENTRY);
    expect(req.journalEntryId).toBe(je.id);
    expect(req.status).toBe(ApprovalRequestStatus.PENDING);
    expect(req.workflowPolicySnapshot).toEqual(snapshot);

    const jeWithApprovals = await prisma.journalEntry.findUniqueOrThrow({
      where: { id: je.id },
      include: { approvalRequests: true },
    });
    expect(jeWithApprovals.approvalRequests.map((r) => r.id)).toContain(req.id);
  });

  it('preserves existing typed targets (JOB_REOPEN, QUOTATION_VERSION)', async () => {
    const jobReq = await prisma.approvalRequest.create({
      data: {
        entityType: ApprovalEntityType.JOB_REOPEN,
        jobId,
        requestedById: actorId,
        steps: {
          create: [{ stepOrder: 1, requiredRoleId: roleId, isRequired: true }],
        },
      },
    });
    createdApprovalRequestIds.push(jobReq.id);

    const qvReq = await prisma.approvalRequest.create({
      data: {
        entityType: ApprovalEntityType.QUOTATION_VERSION,
        quotationVersionId,
        requestedById: actorId,
        steps: {
          create: [{ stepOrder: 1, requiredRoleId: roleId, isRequired: true }],
        },
      },
    });
    createdApprovalRequestIds.push(qvReq.id);

    expect(jobReq.jobId).toBe(jobId);
    expect(qvReq.quotationVersionId).toBe(quotationVersionId);
  });

  it('enforces chk_approval_requests_typed_target for zero-FK, multi-FK, and mismatched entityType', async () => {
    const je = await createDraftJournal('check-target');

    // Zero FKs
    await expect(
      prisma.$executeRaw`
        INSERT INTO "approval_requests" ("id", "entity_type", "requested_by_id", "updated_at")
        VALUES (${randomUUID()}::uuid, 'JOURNAL_ENTRY'::"ApprovalEntityType", ${actorId}::uuid, NOW())
      `,
    ).rejects.toThrow(/chk_approval_requests_typed_target/);

    // JOURNAL_ENTRY with job_id instead of journal_entry_id
    await expect(
      prisma.$executeRaw`
        INSERT INTO "approval_requests" ("id", "entity_type", "job_id", "requested_by_id", "updated_at")
        VALUES (${randomUUID()}::uuid, 'JOURNAL_ENTRY'::"ApprovalEntityType", ${jobId}::uuid, ${actorId}::uuid, NOW())
      `,
    ).rejects.toThrow(/chk_approval_requests_typed_target/);

    // JOB_REOPEN with journal_entry_id instead of job_id
    await expect(
      prisma.$executeRaw`
        INSERT INTO "approval_requests" ("id", "entity_type", "journal_entry_id", "requested_by_id", "updated_at")
        VALUES (${randomUUID()}::uuid, 'JOB_REOPEN'::"ApprovalEntityType", ${je.id}::uuid, ${actorId}::uuid, NOW())
      `,
    ).rejects.toThrow(/chk_approval_requests_typed_target/);

    // Multi-FK (both job_id and journal_entry_id set)
    await expect(
      prisma.$executeRaw`
        INSERT INTO "approval_requests" ("id", "entity_type", "job_id", "journal_entry_id", "requested_by_id", "updated_at")
        VALUES (${randomUUID()}::uuid, 'JOURNAL_ENTRY'::"ApprovalEntityType", ${jobId}::uuid, ${je.id}::uuid, ${actorId}::uuid, NOW())
      `,
    ).rejects.toThrow(/chk_approval_requests_typed_target/);
  });

  it('enforces uq_approval_requests_pending_journal for duplicate PENDING while allowing resubmission after REJECTED/CANCELLED', async () => {
    const je1 = await createDraftJournal('pending-uniq-1');
    const je2 = await createDraftJournal('pending-uniq-2');

    const firstPending = await prisma.approvalRequest.create({
      data: {
        entityType: ApprovalEntityType.JOURNAL_ENTRY,
        journalEntryId: je1.id,
        requestedById: actorId,
        status: ApprovalRequestStatus.PENDING,
        steps: {
          create: [{ stepOrder: 1, requiredRoleId: roleId, isRequired: true }],
        },
      },
      include: { steps: true },
    });
    createdApprovalRequestIds.push(firstPending.id);

    // Different journal can also have a PENDING request
    const otherPending = await prisma.approvalRequest.create({
      data: {
        entityType: ApprovalEntityType.JOURNAL_ENTRY,
        journalEntryId: je2.id,
        requestedById: actorId,
        status: ApprovalRequestStatus.PENDING,
        steps: {
          create: [{ stepOrder: 1, requiredRoleId: roleId, isRequired: true }],
        },
      },
    });
    createdApprovalRequestIds.push(otherPending.id);

    // Duplicate PENDING on je1 fails unique partial index
    await expect(
      prisma.approvalRequest.create({
        data: {
          entityType: ApprovalEntityType.JOURNAL_ENTRY,
          journalEntryId: je1.id,
          requestedById: actorId,
          status: ApprovalRequestStatus.PENDING,
          steps: {
            create: [{ stepOrder: 1, requiredRoleId: roleId, isRequired: true }],
          },
        },
      }),
    ).rejects.toThrow(Prisma.PrismaClientKnownRequestError);

    // Reject firstPending -> new PENDING succeeds
    await prisma.$transaction(async (tx) => {
      await tx.approvalRequestStep.update({
        where: { id: firstPending.steps[0].id },
        data: {
          status: ApprovalStepStatus.REJECTED,
          actedById: actorId,
          actedAt: new Date(),
          comment: 'Rejected in schema test',
        },
      });
      await tx.approvalRequest.update({
        where: { id: firstPending.id },
        data: { status: ApprovalRequestStatus.REJECTED },
      });
    });

    const secondPending = await prisma.approvalRequest.create({
      data: {
        entityType: ApprovalEntityType.JOURNAL_ENTRY,
        journalEntryId: je1.id,
        requestedById: actorId,
        status: ApprovalRequestStatus.PENDING,
        steps: {
          create: [{ stepOrder: 1, requiredRoleId: roleId, isRequired: false }],
        },
      },
      include: { steps: true },
    });
    createdApprovalRequestIds.push(secondPending.id);

    // Cancel secondPending -> third PENDING succeeds (historical REJECTED + CANCELLED both preserved)
    await prisma.$transaction(async (tx) => {
      await tx.approvalRequestStep.update({
        where: { id: secondPending.steps[0].id },
        data: {
          status: ApprovalStepStatus.SKIPPED,
          actedById: actorId,
          actedAt: new Date(),
          comment: 'Cancelled in schema test',
        },
      });
      await tx.approvalRequest.update({
        where: { id: secondPending.id },
        data: { status: ApprovalRequestStatus.CANCELLED },
      });
    });

    const thirdPending = await prisma.approvalRequest.create({
      data: {
        entityType: ApprovalEntityType.JOURNAL_ENTRY,
        journalEntryId: je1.id,
        requestedById: actorId,
        status: ApprovalRequestStatus.PENDING,
        steps: {
          create: [{ stepOrder: 1, requiredRoleId: roleId, isRequired: true }],
        },
      },
    });
    createdApprovalRequestIds.push(thirdPending.id);

    const history = await prisma.approvalRequest.findMany({
      where: { journalEntryId: je1.id },
      orderBy: { createdAt: 'asc' },
    });
    expect(history.map((h) => h.status)).toEqual([
      ApprovalRequestStatus.REJECTED,
      ApprovalRequestStatus.CANCELLED,
      ApprovalRequestStatus.PENDING,
    ]);
  });

  it('prevents deleting a JournalEntry referenced by an ApprovalRequest (ON DELETE RESTRICT)', async () => {
    const je = await createDraftJournal('restrict-delete');
    const req = await prisma.approvalRequest.create({
      data: {
        entityType: ApprovalEntityType.JOURNAL_ENTRY,
        journalEntryId: je.id,
        requestedById: actorId,
        steps: {
          create: [{ stepOrder: 1, requiredRoleId: roleId, isRequired: true }],
        },
      },
    });
    createdApprovalRequestIds.push(req.id);

    await expect(
      prisma.journalEntry.delete({
        where: { id: je.id },
      }),
    ).rejects.toThrow(Prisma.PrismaClientKnownRequestError);
  });
});
