import {
  AccountType,
  JournalEntryStatus,
  JournalSourceType,
  Prisma,
  PrismaClient,
} from '@prisma/client';
import { randomUUID } from 'node:crypto';

const testDbUrl = process.env.TEST_DATABASE_URL;

describe.skipIf(!testDbUrl)(
  'Journal Reversal Partial Unique Index (Phase 3A.5-D1)',
  () => {
    let prisma: PrismaClient;
    let actorId: string;
    let baseCurrencyId: string;
    let arAccountId: string;
    let apAccountId: string;
    let fyId: string;
    let periodId: string;
    let baseYear = 2900;

    const runSuffix = randomUUID().slice(0, 6).toUpperCase();

    async function createPostedOriginal(label: string) {
      return prisma.$transaction(async (tx) => {
        const [{ seq }] = await tx.$queryRaw<Array<{ seq: bigint }>>`
          SELECT nextval('seq_journal_entry_number') AS seq
        `;
        const entryNumber = `JE-${String(seq).padStart(6, '0')}`;
        const now = new Date();
        const entryDate = new Date(`${baseYear}-01-15T00:00:00.000Z`);

        const draft = await tx.journalEntry.create({
          data: {
            entryDate,
            fiscalYearId: fyId,
            accountingPeriodId: periodId,
            sourceType: JournalSourceType.MANUAL,
            currencyId: baseCurrencyId,
            baseCurrencyId,
            exchangeRate: new Prisma.Decimal('1'),
            description: `3A.5-D1 original ${label} (${runSuffix})`,
            status: JournalEntryStatus.DRAFT,
            totalDebitBase: new Prisma.Decimal('100.00'),
            totalCreditBase: new Prisma.Decimal('100.00'),
            createdById: actorId,
            lines: {
              create: [
                {
                  lineNumber: 1,
                  accountId: arAccountId,
                  debitAmount: new Prisma.Decimal('100.00'),
                  creditAmount: new Prisma.Decimal('0'),
                  debitBase: new Prisma.Decimal('100.00'),
                  creditBase: new Prisma.Decimal('0'),
                },
                {
                  lineNumber: 2,
                  accountId: apAccountId,
                  debitAmount: new Prisma.Decimal('0'),
                  creditAmount: new Prisma.Decimal('100.00'),
                  debitBase: new Prisma.Decimal('0'),
                  creditBase: new Prisma.Decimal('100.00'),
                },
              ],
            },
          },
        });

        return tx.journalEntry.update({
          where: { id: draft.id },
          data: {
            entryNumber,
            postingDate: entryDate,
            status: JournalEntryStatus.POSTED,
            postedById: actorId,
            postedAt: now,
          },
        });
      });
    }

    async function createReversalDraft(
      origId: string,
      label: string,
      status: JournalEntryStatus = JournalEntryStatus.DRAFT,
    ) {
      const now = new Date();
      return prisma.journalEntry.create({
        data: {
          entryDate: new Date(`${baseYear}-01-20T00:00:00.000Z`),
          fiscalYearId: fyId,
          accountingPeriodId: periodId,
          sourceType: JournalSourceType.REVERSAL,
          reversedEntryId: origId,
          reversalReason: `Reversal reason ${label}`,
          currencyId: baseCurrencyId,
          baseCurrencyId,
          exchangeRate: new Prisma.Decimal('1'),
          description: `3A.5-D1 reversal ${label} (${runSuffix})`,
          status,
          totalDebitBase: new Prisma.Decimal('100.00'),
          totalCreditBase: new Prisma.Decimal('100.00'),
          createdById: actorId,
          ...(status === JournalEntryStatus.VOIDED
            ? {
                voidedById: actorId,
                voidedAt: now,
                voidReason: `Voided ${label}`,
              }
            : {}),
        },
      });
    }

    beforeAll(async () => {
      prisma = new PrismaClient({ datasources: { db: { url: testDbUrl } } });
      await prisma.$connect();

      const [dbRow] = await prisma.$queryRawUnsafe<Array<{ db: string }>>(
        'SELECT current_database() AS db',
      );
      if (dbRow?.db !== 'freight_forwarding_erp_test') {
        throw new Error(`Refusing to run PG tests against database "${dbRow?.db}"`);
      }

      const user = await prisma.user.create({
        data: {
          name: 'Reversal Index Tester',
          email: `d1-${runSuffix}@example.com`,
          passwordHash: 'hash',
        },
      });
      actorId = user.id;

      const existingBase = await prisma.currency.findFirst({
        where: { isBase: true },
      });
      if (existingBase) {
        baseCurrencyId = existingBase.id;
      } else {
        const bc = await prisma.currency.create({
          data: {
            code: `D1${runSuffix.slice(0, 4)}`,
            name: `D1 Base ${runSuffix}`,
            decimalPlaces: 2,
            isBase: true,
            isActive: true,
          },
        });
        baseCurrencyId = bc.id;
      }

      const [ar, ap] = await Promise.all([
        prisma.chartOfAccount.create({
          data: {
            accountCode: `D1-AR-${runSuffix}`,
            name: 'D1 AR',
            accountType: AccountType.ASSET,
            isPosting: true,
            isActive: true,
          },
        }),
        prisma.chartOfAccount.create({
          data: {
            accountCode: `D1-AP-${runSuffix}`,
            name: 'D1 AP',
            accountType: AccountType.LIABILITY,
            isPosting: true,
            isActive: true,
          },
        }),
      ]);
      arAccountId = ar.id;
      apAccountId = ap.id;

      const maxFy = await prisma.$queryRawUnsafe<Array<{ y: number | null }>>(
        'SELECT MAX(EXTRACT(YEAR FROM end_date))::int AS y FROM fiscal_years',
      );
      baseYear = Math.max(2900, (maxFy[0]?.y ?? 2900) + 1);

      const fy = await prisma.fiscalYear.create({
        data: {
          code: `D1FY-${runSuffix}`,
          name: `D1 FY ${baseYear}`,
          startDate: new Date(`${baseYear}-01-01T00:00:00.000Z`),
          endDate: new Date(`${baseYear}-12-31T00:00:00.000Z`),
          status: 'OPEN',
        },
      });
      fyId = fy.id;

      const period = await prisma.accountingPeriod.create({
        data: {
          fiscalYearId: fyId,
          periodCode: `D1P1-${runSuffix}`,
          name: `Jan ${baseYear}`,
          startDate: new Date(`${baseYear}-01-01T00:00:00.000Z`),
          endDate: new Date(`${baseYear}-01-31T00:00:00.000Z`),
          status: 'OPEN',
        },
      });
      periodId = period.id;
    });

    afterAll(async () => {
      await prisma.$disconnect();
    });

    it('Test A: active DRAFT reversal blocks another non-VOIDED reversal', async () => {
      const orig = await createPostedOriginal('test-a');
      const rev1 = await createReversalDraft(orig.id, 'a-1');
      expect(rev1.status).toBe(JournalEntryStatus.DRAFT);

      await expect(createReversalDraft(orig.id, 'a-2')).rejects.toThrow(
        Prisma.PrismaClientKnownRequestError,
      );

      const origAfter = await prisma.journalEntry.findUniqueOrThrow({
        where: { id: orig.id },
      });
      expect(origAfter.status).toBe(JournalEntryStatus.POSTED);
    });

    it('Test B: voided reversal permits creating a replacement DRAFT reversal', async () => {
      const orig = await createPostedOriginal('test-b');
      const rev1 = await createReversalDraft(orig.id, 'b-1');

      const rev1Voided = await prisma.journalEntry.update({
        where: { id: rev1.id },
        data: {
          status: JournalEntryStatus.VOIDED,
          voidedById: actorId,
          voidedAt: new Date(),
          voidReason: 'Wrong reversal date',
        },
      });
      expect(rev1Voided.status).toBe(JournalEntryStatus.VOIDED);

      const origMid = await prisma.journalEntry.findUniqueOrThrow({
        where: { id: orig.id },
      });
      expect(origMid.status).toBe(JournalEntryStatus.POSTED);

      const rev2 = await createReversalDraft(orig.id, 'b-2');
      expect(rev2.status).toBe(JournalEntryStatus.DRAFT);
      expect(rev2.reversedEntryId).toBe(orig.id);

      const rev1Check = await prisma.journalEntry.findUniqueOrThrow({
        where: { id: rev1.id },
      });
      expect(rev1Check.status).toBe(JournalEntryStatus.VOIDED);
    });

    it('Test C: allows VOIDED reversal alongside one active DRAFT reversal while blocking a second active reversal', async () => {
      const orig = await createPostedOriginal('test-c');
      const activeRev = await createReversalDraft(orig.id, 'c-active');
      expect(activeRev.status).toBe(JournalEntryStatus.DRAFT);

      const voidedRev = await createReversalDraft(
        orig.id,
        'c-voided',
        JournalEntryStatus.VOIDED,
      );
      expect(voidedRev.status).toBe(JournalEntryStatus.VOIDED);

      await expect(createReversalDraft(orig.id, 'c-dup')).rejects.toThrow(
        Prisma.PrismaClientKnownRequestError,
      );

      const nonVoidedCount = await prisma.journalEntry.count({
        where: {
          reversedEntryId: orig.id,
          status: { not: JournalEntryStatus.VOIDED },
        },
      });
      expect(nonVoidedCount).toBe(1);
    });
  },
);
