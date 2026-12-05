import {
  ApprovalActionType,
  ApprovalEntityType,
  ApprovalRequestStatus,
  ApprovalStepStatus,
  Prisma,
  PrismaClient,
} from '@prisma/client';
import { randomUUID } from 'node:crypto';

const testDbUrl = process.env.TEST_DATABASE_URL;

describe.skipIf(!testDbUrl)(
  'Approval Precision & History Immutability Triggers (Phase 3A.5-B Prep)',
  () => {
    let prisma: PrismaClient;
    let actorId: string;
    let roleId: string;
    let baseCurrencyId: string;
    let fyId: string;
    let periodId: string;
    let jobId: string;

    const runSuffix = randomUUID().slice(0, 6).toUpperCase();
    let baseYear: number;

    async function createDraftJournal(label: string) {
      return prisma.journalEntry.create({
        data: {
          entryDate: new Date(`${baseYear}-01-15T00:00:00.000Z`),
          fiscalYearId: fyId,
          accountingPeriodId: periodId,
          currencyId: baseCurrencyId,
          baseCurrencyId,
          description: `3A.5-B prep ${label} (${runSuffix})`,
          createdById: actorId,
        },
      });
    }

    async function createJournalRequestWithSteps(
      label: string,
      steps: Array<{ stepOrder: number; isRequired: boolean }>,
      amount = '1234.567890',
    ) {
      const je = await createDraftJournal(label);
      const req = await prisma.approvalRequest.create({
        data: {
          entityType: ApprovalEntityType.JOURNAL_ENTRY,
          journalEntryId: je.id,
          requestedById: actorId,
          amount: new Prisma.Decimal(amount),
          currencyId: baseCurrencyId,
          currentStep: 1,
          totalSteps: steps.length,
          workflowPolicySnapshot: {
            requireApprovalForManualPost: true,
            requireApprovalForReversal: true,
            allowCreatorToApprove: false,
            allowCreatorToPost: false,
            allowManualFxOverride: false,
            requireVoidReason: true,
            entryNumberAllocationTiming: 'ON_POST',
            capturedAt: '2026-12-03T10:45:00.000Z',
          },
          steps: {
            create: steps.map((s) => ({
              stepOrder: s.stepOrder,
              requiredRoleId: roleId,
              isRequired: s.isRequired,
              status: ApprovalStepStatus.PENDING,
            })),
          },
        },
        include: { steps: { orderBy: { stepOrder: 'asc' } } },
      });
      return { je, req };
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
          name: 'Approval Prep PG Tester',
          email: `aprep-${runSuffix}@example.com`,
          passwordHash: 'hash',
        },
      });
      actorId = user.id;

      const role = await prisma.role.create({
        data: {
          name: `APREP_ROLE_${runSuffix}`,
          description: 'Test role for 3A.5-B prep',
        },
      });
      roleId = role.id;

      const existingBase = await prisma.currency.findFirst({ where: { isBase: true } });
      if (existingBase) {
        baseCurrencyId = existingBase.id;
      } else {
        const baseCur = await prisma.currency.create({
          data: {
            code: `PB${runSuffix.slice(0, 5)}`,
            name: `Prep Base ${runSuffix}`,
            decimalPlaces: 2,
            isBase: true,
            isActive: true,
          },
        });
        baseCurrencyId = baseCur.id;
      }

      const { fy, period, allocatedYear } = await prisma.$transaction(async (tx) => {
        await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtext('test:fiscal_years:fixture_alloc'))`;
        const [maxYrRow] = await tx.$queryRawUnsafe<Array<{ max_yr: number | null }>>(
          `SELECT MAX(EXTRACT(YEAR FROM end_date))::int AS max_yr FROM fiscal_years`,
        );
        const year = Math.max(4000, (maxYrRow?.max_yr ?? 4000) + 2);

        const createdFy = await tx.fiscalYear.create({
          data: {
            code: `APFY-${runSuffix}`,
            name: `AP Prep FY ${runSuffix}`,
            startDate: new Date(`${year}-01-01T00:00:00.000Z`),
            endDate: new Date(`${year}-12-31T00:00:00.000Z`),
            status: 'OPEN',
          },
        });

        const createdPeriod = await tx.accountingPeriod.create({
          data: {
            fiscalYearId: createdFy.id,
            periodCode: `APP1-${runSuffix}`,
            name: `Jan ${year}`,
            startDate: new Date(`${year}-01-01T00:00:00.000Z`),
            endDate: new Date(`${year}-01-31T00:00:00.000Z`),
            status: 'OPEN',
          },
        });

        return { fy: createdFy, period: createdPeriod, allocatedYear: year };
      });
      baseYear = allocatedYear;
      fyId = fy.id;
      periodId = period.id;

      const cust = await prisma.customer.create({
        data: { code: `APC-${runSuffix}`, name: `AP Cust ${runSuffix}` },
      });
      const enq = await prisma.salesEnquiry.create({
        data: { enquiryNo: `APE-${runSuffix}`, customerId: cust.id, mode: 'SEA' },
      });
      const qt = await prisma.quotation.create({
        data: { quotationNo: `APQ-${runSuffix}`, customerId: cust.id, enquiryId: enq.id },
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
      const bkg = await prisma.booking.create({
        data: {
          bookingNo: `APB-${runSuffix}`,
          quotationVersionId: qv.id,
          customerId: cust.id,
          mode: 'SEA',
        },
      });
      const job = await prisma.job.create({
        data: {
          jobNo: `APJ-${runSuffix}`,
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
      await prisma.$disconnect();
    });

    it('1. stores and round-trips exact DECIMAL(20,6) for ApprovalPolicy and ApprovalRequest', async () => {
      const colInfo = await prisma.$queryRawUnsafe<
        Array<{ table_name: string; column_name: string; numeric_precision: number; numeric_scale: number }>
      >(`
        SELECT table_name, column_name, numeric_precision, numeric_scale
        FROM information_schema.columns
        WHERE table_schema = 'public'
          AND (
            (table_name = 'approval_policies' AND column_name IN ('min_amount', 'max_amount'))
            OR (table_name = 'approval_requests' AND column_name = 'amount')
          )
        ORDER BY table_name, column_name
      `);
      expect(colInfo).toEqual([
        { table_name: 'approval_policies', column_name: 'max_amount', numeric_precision: 20, numeric_scale: 6 },
        { table_name: 'approval_policies', column_name: 'min_amount', numeric_precision: 20, numeric_scale: 6 },
        { table_name: 'approval_requests', column_name: 'amount', numeric_precision: 20, numeric_scale: 6 },
      ]);

      const policy = await prisma.approvalPolicy.create({
        data: {
          code: `AP-PREC-${runSuffix}`,
          name: `Precision Policy ${runSuffix}`,
          entityType: ApprovalEntityType.JOURNAL_ENTRY,
          currencyId: baseCurrencyId,
          minAmount: new Prisma.Decimal('1000.000001'),
          maxAmount: new Prisma.Decimal('99999999999999.123456'),
        },
      });
      expect(policy.minAmount?.toFixed(6)).toBe('1000.000001');
      expect(policy.maxAmount?.toFixed(6)).toBe('99999999999999.123456');

      const { req } = await createJournalRequestWithSteps(
        'precision',
        [{ stepOrder: 1, isRequired: true }],
        '1000.000049',
      );
      expect(req.amount?.toFixed(6)).toBe('1000.000049');
    });

    it('2-3. rejects UPDATE and DELETE on ApprovalAction (append-only)', async () => {
      const { req } = await createJournalRequestWithSteps('action-immut', [
        { stepOrder: 1, isRequired: true },
      ]);
      const action = await prisma.approvalAction.create({
        data: {
          approvalRequestId: req.id,
          stepOrder: 1,
          actorId,
          action: ApprovalActionType.SUBMITTED,
          comment: 'Initial submit',
        },
      });

      await expect(
        prisma.approvalAction.update({
          where: { id: action.id },
          data: { comment: 'Tampered' },
        }),
      ).rejects.toThrow(/23514|append-only/);

      await expect(
        prisma.approvalAction.delete({
          where: { id: action.id },
        }),
      ).rejects.toThrow(/23514|append-only/);
    });

    it('4-9. enforces ApprovalRequestStep transitions, immutability, and rejects PENDING->PENDING metadata mutation', async () => {
      const { req } = await createJournalRequestWithSteps('step-trans', [
        { stepOrder: 1, isRequired: true },
        { stepOrder: 2, isRequired: false },
        { stepOrder: 3, isRequired: true },
      ]);
      const [s1, s2, s3] = req.steps;

      // 9. Reject PENDING -> PENDING metadata mutation
      await expect(
        prisma.approvalRequestStep.update({
          where: { id: s1.id },
          data: { comment: 'Mutate while pending' },
        }),
      ).rejects.toThrow(/23514|Invalid ApprovalRequestStep/);

      // Reject transition without actedById/actedAt
      await expect(
        prisma.approvalRequestStep.update({
          where: { id: s1.id },
          data: { status: ApprovalStepStatus.APPROVED },
        }),
      ).rejects.toThrow(/23514|acted_by_id/);

      // Reject immutable field change (isRequired)
      await expect(
        prisma.approvalRequestStep.update({
          where: { id: s1.id },
          data: {
            status: ApprovalStepStatus.APPROVED,
            actedById: actorId,
            actedAt: new Date(),
            isRequired: false,
          },
        }),
      ).rejects.toThrow(/23514|immutable/);

      // 6. Valid PENDING -> APPROVED (with sequential currentStep advancement 1 -> 2)
      const approvedS1 = await prisma.$transaction(async (tx) => {
        const s = await tx.approvalRequestStep.update({
          where: { id: s1.id },
          data: {
            status: ApprovalStepStatus.APPROVED,
            actedById: actorId,
            actedAt: new Date(),
            comment: 'Approved step 1',
          },
        });
        await tx.approvalRequest.update({
          where: { id: req.id },
          data: { currentStep: 2 },
        });
        return s;
      });
      expect(approvedS1.status).toBe(ApprovalStepStatus.APPROVED);

      // 8. Valid PENDING -> SKIPPED (optional step, with sequential currentStep advancement 2 -> 3)
      const skippedS2 = await prisma.$transaction(async (tx) => {
        const s = await tx.approvalRequestStep.update({
          where: { id: s2.id },
          data: {
            status: ApprovalStepStatus.SKIPPED,
            actedById: actorId,
            actedAt: new Date(),
            comment: 'Optional skipped',
          },
        });
        await tx.approvalRequest.update({
          where: { id: req.id },
          data: { currentStep: 3 },
        });
        return s;
      });
      expect(skippedS2.status).toBe(ApprovalStepStatus.SKIPPED);

      // 7. Valid PENDING -> REJECTED (with parent ApprovalRequest updated to REJECTED atomically)
      const rejectedS3 = await prisma.$transaction(async (tx) => {
        const s = await tx.approvalRequestStep.update({
          where: { id: s3.id },
          data: {
            status: ApprovalStepStatus.REJECTED,
            actedById: actorId,
            actedAt: new Date(),
            comment: 'Rejected step 3',
          },
        });
        await tx.approvalRequest.update({
          where: { id: req.id },
          data: { status: ApprovalRequestStatus.REJECTED },
        });
        return s;
      });
      expect(rejectedS3.status).toBe(ApprovalStepStatus.REJECTED);

      // 4. Reject UPDATE on completed step
      await expect(
        prisma.approvalRequestStep.update({
          where: { id: s1.id },
          data: { comment: 'Post-approval tamper' },
        }),
      ).rejects.toThrow(/23514|completed/);

      // 5. Reject DELETE on step
      await expect(
        prisma.approvalRequestStep.delete({
          where: { id: s1.id },
        }),
      ).rejects.toThrow(/23514|Cannot delete ApprovalRequestStep/);
    });

    it('10-12. rejects terminal ApprovalRequest UPDATE/DELETE and immutable snapshot/target changes', async () => {
      const { req } = await createJournalRequestWithSteps('req-immut', [
        { stepOrder: 1, isRequired: true },
      ]);

      // 12. Immutable snapshot/target field rejection while PENDING
      await expect(
        prisma.approvalRequest.update({
          where: { id: req.id },
          data: { workflowPolicySnapshot: { tampered: true } },
        }),
      ).rejects.toThrow(/23514|immutable/);

      await expect(
        prisma.approvalRequest.update({
          where: { id: req.id },
          data: { amount: new Prisma.Decimal('999.000000') },
        }),
      ).rejects.toThrow(/23514|immutable/);

      // Approve step 1 and request atomically
      await prisma.$transaction(async (tx) => {
        await tx.approvalRequestStep.update({
          where: { id: req.steps[0].id },
          data: {
            status: ApprovalStepStatus.APPROVED,
            actedById: actorId,
            actedAt: new Date(),
          },
        });
        await tx.approvalRequest.update({
          where: { id: req.id },
          data: { status: ApprovalRequestStatus.APPROVED },
        });
      });

      // 10. Reject UPDATE on terminal APPROVED request
      await expect(
        prisma.approvalRequest.update({
          where: { id: req.id },
          data: { status: ApprovalRequestStatus.CANCELLED },
        }),
      ).rejects.toThrow(/23514|terminal/);

      // 11. Reject DELETE on terminal request
      await expect(
        prisma.approvalRequest.delete({
          where: { id: req.id },
        }),
      ).rejects.toThrow(/23514|Cannot delete ApprovalRequest/);
    });

    it('13-14. allows valid sequential currentStep advancement and rejects advancing past PENDING step', async () => {
      const { req } = await createJournalRequestWithSteps('step-advance', [
        { stepOrder: 1, isRequired: true },
        { stepOrder: 2, isRequired: true },
      ]);

      // 14. Reject advancing currentStep 1 -> 2 when step 1 is still PENDING
      await expect(
        prisma.approvalRequest.update({
          where: { id: req.id },
          data: { currentStep: 2 },
        }),
      ).rejects.toThrow(/23514|advanced past step 1/);

      // 13. Valid advancement when step 1 is APPROVED in same transaction
      await prisma.$transaction(async (tx) => {
        await tx.approvalRequestStep.update({
          where: { id: req.steps[0].id },
          data: {
            status: ApprovalStepStatus.APPROVED,
            actedById: actorId,
            actedAt: new Date(),
          },
        });
        await tx.approvalRequest.update({
          where: { id: req.id },
          data: { currentStep: 2 },
        });
      });

      const updated = await prisma.approvalRequest.findUniqueOrThrow({
        where: { id: req.id },
      });
      expect(updated.currentStep).toBe(2);
      expect(updated.status).toBe(ApprovalRequestStatus.PENDING);
    });

    it('15-17. rejects invalid APPROVED states at commit (pending steps, zero approved, required skipped)', async () => {
      // 15. APPROVED with remaining PENDING step
      const { req: reqPending } = await createJournalRequestWithSteps('bad-approved-pending', [
        { stepOrder: 1, isRequired: true },
      ]);
      await expect(
        prisma.approvalRequest.update({
          where: { id: reqPending.id },
          data: { status: ApprovalRequestStatus.APPROVED },
        }),
      ).rejects.toThrow(/23514|remaining PENDING/);

      // 16. APPROVED with zero APPROVED steps (all optional and skipped)
      const { req: reqZeroApproved } = await createJournalRequestWithSteps('bad-approved-zero', [
        { stepOrder: 1, isRequired: false },
      ]);
      await expect(
        prisma.$transaction(async (tx) => {
          await tx.approvalRequestStep.update({
            where: { id: reqZeroApproved.steps[0].id },
            data: {
              status: ApprovalStepStatus.SKIPPED,
              actedById: actorId,
              actedAt: new Date(),
            },
          });
          await tx.approvalRequest.update({
            where: { id: reqZeroApproved.id },
            data: { status: ApprovalRequestStatus.APPROVED },
          });
        }),
      ).rejects.toThrow(/23514|at least one APPROVED/);

      // 17. APPROVED with a required step SKIPPED
      const { req: reqReqSkipped } = await createJournalRequestWithSteps('bad-approved-req-skip', [
        { stepOrder: 1, isRequired: true },
        { stepOrder: 2, isRequired: true },
      ]);
      await expect(
        prisma.$transaction(async (tx) => {
          await tx.approvalRequestStep.update({
            where: { id: reqReqSkipped.steps[0].id },
            data: {
              status: ApprovalStepStatus.APPROVED,
              actedById: actorId,
              actedAt: new Date(),
            },
          });
          await tx.approvalRequestStep.update({
            where: { id: reqReqSkipped.steps[1].id },
            data: {
              status: ApprovalStepStatus.SKIPPED,
              actedById: actorId,
              actedAt: new Date(),
            },
          });
          await tx.approvalRequest.update({
            where: { id: reqReqSkipped.id },
            data: { currentStep: 2 },
          });
          await tx.approvalRequest.update({
            where: { id: reqReqSkipped.id },
            data: { status: ApprovalRequestStatus.APPROVED },
          });
        }),
      ).rejects.toThrow(/23514|required step/);
    });

    it('18. accepts REJECTED and CANCELLED requests with all remaining optional steps SKIPPED', async () => {
      const { req: reqRej } = await createJournalRequestWithSteps('valid-rejected', [
        { stepOrder: 1, isRequired: true },
        { stepOrder: 2, isRequired: false },
      ]);

      await prisma.$transaction(async (tx) => {
        await tx.approvalRequestStep.update({
          where: { id: reqRej.steps[0].id },
          data: {
            status: ApprovalStepStatus.REJECTED,
            actedById: actorId,
            actedAt: new Date(),
            comment: 'Rejected at step 1',
          },
        });
        await tx.approvalRequestStep.update({
          where: { id: reqRej.steps[1].id },
          data: {
            status: ApprovalStepStatus.SKIPPED,
            actedById: actorId,
            actedAt: new Date(),
            comment: 'Skipped due to rejection',
          },
        });
        await tx.approvalRequest.update({
          where: { id: reqRej.id },
          data: { status: ApprovalRequestStatus.REJECTED },
        });
      });

      const { req: reqCan } = await createJournalRequestWithSteps('valid-cancelled', [
        { stepOrder: 1, isRequired: false },
        { stepOrder: 2, isRequired: false },
      ]);

      await prisma.$transaction(async (tx) => {
        await tx.approvalRequestStep.update({
          where: { id: reqCan.steps[0].id },
          data: {
            status: ApprovalStepStatus.SKIPPED,
            actedById: actorId,
            actedAt: new Date(),
            comment: 'Cancelled by void',
          },
        });
        await tx.approvalRequestStep.update({
          where: { id: reqCan.steps[1].id },
          data: {
            status: ApprovalStepStatus.SKIPPED,
            actedById: actorId,
            actedAt: new Date(),
            comment: 'Cancelled by void',
          },
        });
        await tx.approvalRequest.update({
          where: { id: reqCan.id },
          data: { status: ApprovalRequestStatus.CANCELLED },
        });
      });

      const rejAfter = await prisma.approvalRequest.findUniqueOrThrow({ where: { id: reqRej.id } });
      const canAfter = await prisma.approvalRequest.findUniqueOrThrow({ where: { id: reqCan.id } });
      expect(rejAfter.status).toBe(ApprovalRequestStatus.REJECTED);
      expect(canAfter.status).toBe(ApprovalRequestStatus.CANCELLED);
    });

    it('19. preserves typed-target CHECK constraint and pending partial unique index', async () => {
      const je = await createDraftJournal('typed-target-regression');
      await prisma.approvalRequest.create({
        data: {
          entityType: ApprovalEntityType.JOURNAL_ENTRY,
          journalEntryId: je.id,
          requestedById: actorId,
          steps: {
            create: [{ stepOrder: 1, requiredRoleId: roleId, isRequired: true }],
          },
        },
      });

      // Second PENDING on same journal fails uq_approval_requests_pending_journal
      await expect(
        prisma.approvalRequest.create({
          data: {
            entityType: ApprovalEntityType.JOURNAL_ENTRY,
            journalEntryId: je.id,
            requestedById: actorId,
          },
        }),
      ).rejects.toThrow(Prisma.PrismaClientKnownRequestError);

      // Existing non-journal target still works
      const jobReq = await prisma.approvalRequest.create({
        data: {
          entityType: ApprovalEntityType.JOB_CREDIT_HOLD,
          jobId,
          requestedById: actorId,
          steps: {
            create: [{ stepOrder: 1, requiredRoleId: roleId, isRequired: true }],
          },
        },
      });
      expect(jobReq.jobId).toBe(jobId);
    });

    it('20-23. allows step INSERT on PENDING parent and rejects step INSERT on APPROVED, REJECTED, or CANCELLED parent', async () => {
      // 20. PENDING parent allows step INSERT (when totalSteps matches final step count)
      const jePending = await createDraftJournal('insert-pending');
      const pendingReq = await prisma.$transaction(async (tx) => {
        const created = await tx.approvalRequest.create({
          data: {
            entityType: ApprovalEntityType.JOURNAL_ENTRY,
            journalEntryId: jePending.id,
            requestedById: actorId,
            currentStep: 1,
            totalSteps: 2,
            steps: {
              create: [{ stepOrder: 1, requiredRoleId: roleId, isRequired: true, status: ApprovalStepStatus.PENDING }],
            },
          },
        });
        await tx.approvalRequestStep.create({
          data: {
            approvalRequestId: created.id,
            stepOrder: 2,
            requiredRoleId: roleId,
            isRequired: false,
            status: ApprovalStepStatus.PENDING,
          },
        });
        return created;
      });
      const pendingSteps = await prisma.approvalRequestStep.findMany({
        where: { approvalRequestId: pendingReq.id },
        orderBy: { stepOrder: 'asc' },
      });
      expect(pendingSteps.map((s) => s.stepOrder)).toEqual([1, 2]);

      // 21. APPROVED parent rejects step INSERT
      const { req: approvedReq } = await createJournalRequestWithSteps('insert-approved', [
        { stepOrder: 1, isRequired: true },
      ]);
      await prisma.$transaction(async (tx) => {
        await tx.approvalRequestStep.update({
          where: { id: approvedReq.steps[0].id },
          data: { status: ApprovalStepStatus.APPROVED, actedById: actorId, actedAt: new Date() },
        });
        await tx.approvalRequest.update({
          where: { id: approvedReq.id },
          data: { status: ApprovalRequestStatus.APPROVED },
        });
      });
      await expect(
        prisma.approvalRequestStep.create({
          data: {
            approvalRequestId: approvedReq.id,
            stepOrder: 2,
            requiredRoleId: roleId,
            isRequired: true,
          },
        }),
      ).rejects.toThrow(/23514|APPROVED ApprovalRequest/);

      // 22. REJECTED parent rejects step INSERT
      const { req: rejectedReq } = await createJournalRequestWithSteps('insert-rejected', [
        { stepOrder: 1, isRequired: true },
      ]);
      await prisma.$transaction(async (tx) => {
        await tx.approvalRequestStep.update({
          where: { id: rejectedReq.steps[0].id },
          data: { status: ApprovalStepStatus.REJECTED, actedById: actorId, actedAt: new Date(), comment: 'no' },
        });
        await tx.approvalRequest.update({
          where: { id: rejectedReq.id },
          data: { status: ApprovalRequestStatus.REJECTED },
        });
      });
      await expect(
        prisma.approvalRequestStep.create({
          data: {
            approvalRequestId: rejectedReq.id,
            stepOrder: 2,
            requiredRoleId: roleId,
            isRequired: true,
          },
        }),
      ).rejects.toThrow(/23514|REJECTED ApprovalRequest/);

      // 23. CANCELLED parent rejects step INSERT
      const { req: cancelledReq } = await createJournalRequestWithSteps('insert-cancelled', [
        { stepOrder: 1, isRequired: false },
      ]);
      await prisma.$transaction(async (tx) => {
        await tx.approvalRequestStep.update({
          where: { id: cancelledReq.steps[0].id },
          data: { status: ApprovalStepStatus.SKIPPED, actedById: actorId, actedAt: new Date(), comment: 'voided' },
        });
        await tx.approvalRequest.update({
          where: { id: cancelledReq.id },
          data: { status: ApprovalRequestStatus.CANCELLED },
        });
      });
      await expect(
        prisma.approvalRequestStep.create({
          data: {
            approvalRequestId: cancelledReq.id,
            stepOrder: 2,
            requiredRoleId: roleId,
            isRequired: true,
          },
        }),
      ).rejects.toThrow(/23514|CANCELLED ApprovalRequest/);
    });

    it('24. serializes concurrent step INSERT against parent transition to APPROVED via FOR SHARE', async () => {
      const { req } = await createJournalRequestWithSteps('concurrent-step-insert', [
        { stepOrder: 1, isRequired: true },
      ]);

      let releaseTxA!: () => void;
      const txAHoldsLock = new Promise<void>((resolve) => {
        // resolved inside txA once parent FOR UPDATE is acquired
        void resolve;
      });
      let markTxALocked!: () => void;
      const txALockedPromise = new Promise<void>((resolve) => {
        markTxALocked = resolve;
      });
      const txAReleasePromise = new Promise<void>((resolve) => {
        releaseTxA = resolve;
      });
      void txAHoldsLock;

      const txAPromise = prisma.$transaction(async (tx) => {
        await tx.$queryRawUnsafe(
          `SELECT id FROM approval_requests WHERE id = $1::uuid FOR UPDATE`,
          req.id,
        );
        markTxALocked();
        await txAReleasePromise;

        await tx.approvalRequestStep.update({
          where: { id: req.steps[0].id },
          data: { status: ApprovalStepStatus.APPROVED, actedById: actorId, actedAt: new Date() },
        });
        await tx.approvalRequest.update({
          where: { id: req.id },
          data: { status: ApprovalRequestStatus.APPROVED },
        });
      });

      await txALockedPromise;

      const txBPromise = prisma.approvalRequestStep.create({
        data: {
          approvalRequestId: req.id,
          stepOrder: 2,
          requiredRoleId: roleId,
          isRequired: true,
        },
      });

      // Give txB a moment to block on FOR SHARE on parent approval_requests
      await new Promise((r) => setTimeout(r, 150));
      releaseTxA();

      await txAPromise;
      await expect(txBPromise).rejects.toThrow(/23514|APPROVED ApprovalRequest/);

      const stepsAfter = await prisma.approvalRequestStep.findMany({
        where: { approvalRequestId: req.id },
      });
      expect(stepsAfter).toHaveLength(1);
    });

    it('25. enforces deferred parent lifecycle validation at commit when child steps change', async () => {
      // Updating a step to REJECTED while leaving parent PENDING fails at commit
      const { req: reqRejChild } = await createJournalRequestWithSteps('child-rej-parent-pending', [
        { stepOrder: 1, isRequired: true },
      ]);
      await expect(
        prisma.approvalRequestStep.update({
          where: { id: reqRejChild.steps[0].id },
          data: {
            status: ApprovalStepStatus.REJECTED,
            actedById: actorId,
            actedAt: new Date(),
            comment: 'Rejected without updating parent',
          },
        }),
      ).rejects.toThrow(/23514|cannot contain REJECTED steps/);

      // Inserting a non-PENDING (REJECTED/APPROVED/SKIPPED) step is rejected immediately by BEFORE INSERT
      const { req: reqInsertNonPending } = await createJournalRequestWithSteps('child-insert-non-pending', [
        { stepOrder: 1, isRequired: true },
      ]);
      await expect(
        prisma.approvalRequestStep.create({
          data: {
            approvalRequestId: reqInsertNonPending.id,
            stepOrder: 2,
            requiredRoleId: roleId,
            isRequired: true,
            status: ApprovalStepStatus.REJECTED,
            actedById: actorId,
            actedAt: new Date(),
          },
        }),
      ).rejects.toThrow(/23514|must have PENDING status/);
    });

    it('26-28. rejects direct step INSERT with APPROVED, SKIPPED, or non-null actor/timestamp', async () => {
      const { req } = await createJournalRequestWithSteps('direct-insert-guards', [
        { stepOrder: 1, isRequired: true },
      ]);

      // 26. Direct INSERT with APPROVED status
      await expect(
        prisma.approvalRequestStep.create({
          data: {
            approvalRequestId: req.id,
            stepOrder: 2,
            requiredRoleId: roleId,
            isRequired: true,
            status: ApprovalStepStatus.APPROVED,
          },
        }),
      ).rejects.toThrow(/23514|must have PENDING status/);

      // 27. Direct INSERT with SKIPPED status
      await expect(
        prisma.approvalRequestStep.create({
          data: {
            approvalRequestId: req.id,
            stepOrder: 2,
            requiredRoleId: roleId,
            isRequired: false,
            status: ApprovalStepStatus.SKIPPED,
          },
        }),
      ).rejects.toThrow(/23514|must have PENDING status/);

      // 28. Direct INSERT with non-null actedById or actedAt
      await expect(
        prisma.approvalRequestStep.create({
          data: {
            approvalRequestId: req.id,
            stepOrder: 2,
            requiredRoleId: roleId,
            isRequired: true,
            status: ApprovalStepStatus.PENDING,
            actedById: actorId,
          },
        }),
      ).rejects.toThrow(/23514|null acted_by_id and acted_at/);

      await expect(
        prisma.approvalRequestStep.create({
          data: {
            approvalRequestId: req.id,
            stepOrder: 2,
            requiredRoleId: roleId,
            isRequired: true,
            status: ApprovalStepStatus.PENDING,
            actedAt: new Date(),
          },
        }),
      ).rejects.toThrow(/23514|null acted_by_id and acted_at/);
    });

    it('29-32. rejects out-of-sequence future/current completion, fewer steps than totalSteps, and missing current_step row', async () => {
      // 29. Future-step completion before it becomes current
      const { req: reqFuture } = await createJournalRequestWithSteps('future-step-complete', [
        { stepOrder: 1, isRequired: true },
        { stepOrder: 2, isRequired: true },
      ]);
      await expect(
        prisma.approvalRequestStep.update({
          where: { id: reqFuture.steps[1].id },
          data: { status: ApprovalStepStatus.APPROVED, actedById: actorId, actedAt: new Date() },
        }),
      ).rejects.toThrow(/23514|at or after current_step/);

      // 30. Current-step completion without advancing parent
      await expect(
        prisma.approvalRequestStep.update({
          where: { id: reqFuture.steps[0].id },
          data: { status: ApprovalStepStatus.APPROVED, actedById: actorId, actedAt: new Date() },
        }),
      ).rejects.toThrow(/23514|at or after current_step/);

      // 31. PENDING request with fewer step rows than total_steps
      const jeFewer = await createDraftJournal('fewer-steps');
      await expect(
        prisma.approvalRequest.create({
          data: {
            entityType: ApprovalEntityType.JOURNAL_ENTRY,
            journalEntryId: jeFewer.id,
            requestedById: actorId,
            currentStep: 1,
            totalSteps: 2,
            steps: {
              create: [{ stepOrder: 1, requiredRoleId: roleId, isRequired: true }],
            },
          },
        }),
      ).rejects.toThrow(/23514|total_steps is 2/);

      // 32. PENDING request missing its current_step row
      const jeMissingCurr = await createDraftJournal('missing-current-step');
      await expect(
        prisma.approvalRequest.create({
          data: {
            entityType: ApprovalEntityType.JOURNAL_ENTRY,
            journalEntryId: jeMissingCurr.id,
            requestedById: actorId,
            currentStep: 1,
            totalSteps: 1,
            steps: {
              create: [{ stepOrder: 2, requiredRoleId: roleId, isRequired: true }],
            },
          },
        }),
      ).rejects.toThrow(/23514|contiguous steps|missing step row/);
    });

    it('33-34. allows advancement after optional SKIPPED step and rejects skipping a required step', async () => {
      const { req } = await createJournalRequestWithSteps('optional-skip-advance', [
        { stepOrder: 1, isRequired: false },
        { stepOrder: 2, isRequired: true },
      ]);

      // 33. Valid advancement after optional step 1 is SKIPPED
      await prisma.$transaction(async (tx) => {
        await tx.approvalRequestStep.update({
          where: { id: req.steps[0].id },
          data: {
            status: ApprovalStepStatus.SKIPPED,
            actedById: actorId,
            actedAt: new Date(),
            comment: 'Optional step skipped',
          },
        });
        await tx.approvalRequest.update({
          where: { id: req.id },
          data: { currentStep: 2 },
        });
      });

      const afterSkip = await prisma.approvalRequest.findUniqueOrThrow({ where: { id: req.id } });
      expect(afterSkip.currentStep).toBe(2);
      expect(afterSkip.status).toBe(ApprovalRequestStatus.PENDING);

      // 34. Reject skipping required step 2
      await expect(
        prisma.approvalRequestStep.update({
          where: { id: req.steps[1].id },
          data: {
            status: ApprovalStepStatus.SKIPPED,
            actedById: actorId,
            actedAt: new Date(),
            comment: 'Attempt to skip required step',
          },
        }),
      ).rejects.toThrow(/23514|Cannot SKIP required ApprovalRequestStep/);
    });

    it('35. rejects zero-step PENDING ApprovalRequest and non-contiguous step orders at commit', async () => {
      const jeZero = await createDraftJournal('zero-step-pending');
      await expect(
        prisma.approvalRequest.create({
          data: {
            entityType: ApprovalEntityType.JOURNAL_ENTRY,
            journalEntryId: jeZero.id,
            requestedById: actorId,
            currentStep: 1,
            totalSteps: 1,
          },
        }),
      ).rejects.toThrow(/23514|has 0 step row/);

      const jeGap = await createDraftJournal('non-contiguous-steps');
      await expect(
        prisma.approvalRequest.create({
          data: {
            entityType: ApprovalEntityType.JOURNAL_ENTRY,
            journalEntryId: jeGap.id,
            requestedById: actorId,
            currentStep: 1,
            totalSteps: 2,
            steps: {
              create: [
                { stepOrder: 1, requiredRoleId: roleId, isRequired: true },
                { stepOrder: 3, requiredRoleId: roleId, isRequired: true },
              ],
            },
          },
        }),
      ).rejects.toThrow(/23514|contiguous steps 1\.\.2/);
    });
  },
);
