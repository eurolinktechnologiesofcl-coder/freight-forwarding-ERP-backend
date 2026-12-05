import { AccountType, Prisma, PrismaClient } from '@prisma/client';
import { randomUUID } from 'node:crypto';

const testDbUrl = process.env.TEST_DATABASE_URL;

describe.skipIf(!testDbUrl)('General Ledger Schema PostgreSQL Integrity', () => {
  let prisma: PrismaClient;
  let actorId: string;
  let baseCurrencyId: string;
  let fxCurrencyId: string;
  let arAccountId: string;
  let apAccountId: string;
  let fxAccountId: string;
  let reAccountId: string;
  let expenseAccountId: string;
  let nonPostingAccountId: string;
  let inactiveAccountId: string;
  let createdConfigId: string | null = null;
  let fyOpenId: string;
  let periodOpenId: string;
  let periodOpen2Id: string;
  let periodClosedId: string;
  let otherFyId: string;
  let otherPeriodId: string;
  let jobId: string;
  let customerId: string;

  let seqCounter = 0;
  const runSuffix = randomUUID().slice(0, 6).toUpperCase();

  function nextEntryNo(): string {
    seqCounter += 1;
    return `JE-${runSuffix}-${seqCounter}`;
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
        name: 'GL Schema PG Tester',
        email: `gl-pg-${runSuffix}@example.com`,
        passwordHash: 'hash',
      },
    });
    actorId = user.id;

    const existingBase = await prisma.currency.findFirst({ where: { isBase: true } });
    if (existingBase) {
      baseCurrencyId = existingBase.id;
    } else {
      const baseCur = await prisma.currency.create({
        data: {
          code: `GB${runSuffix.slice(0, 5)}`,
          name: `GL Base ${runSuffix}`,
          decimalPlaces: 2,
          isBase: true,
          isActive: true,
        },
      });
      baseCurrencyId = baseCur.id;
    }

    const fxCur = await prisma.currency.create({
      data: {
        code: `GF${runSuffix.slice(0, 5)}`,
        name: `GL FX ${runSuffix}`,
        decimalPlaces: 2,
        isBase: false,
        isActive: true,
      },
    });
    fxCurrencyId = fxCur.id;

    const [ar, ap, fx, re, exp, nonPost, inactive] = await Promise.all([
      prisma.chartOfAccount.create({
        data: { accountCode: `GL-AR-${runSuffix}`, name: 'GL AR', accountType: AccountType.ASSET, isPosting: true, isActive: true },
      }),
      prisma.chartOfAccount.create({
        data: { accountCode: `GL-AP-${runSuffix}`, name: 'GL AP', accountType: AccountType.LIABILITY, isPosting: true, isActive: true },
      }),
      prisma.chartOfAccount.create({
        data: { accountCode: `GL-FX-${runSuffix}`, name: 'GL FX', accountType: AccountType.REVENUE, isPosting: true, isActive: true },
      }),
      prisma.chartOfAccount.create({
        data: { accountCode: `GL-RE-${runSuffix}`, name: 'GL RE', accountType: AccountType.EQUITY, isPosting: true, isActive: true },
      }),
      prisma.chartOfAccount.create({
        data: { accountCode: `GL-EXP-${runSuffix}`, name: 'GL Exp', accountType: AccountType.EXPENSE, isPosting: true, isActive: true },
      }),
      prisma.chartOfAccount.create({
        data: { accountCode: `GL-NP-${runSuffix}`, name: 'GL NonPost', accountType: AccountType.EXPENSE, isPosting: false, isActive: true },
      }),
      prisma.chartOfAccount.create({
        data: { accountCode: `GL-IN-${runSuffix}`, name: 'GL Inactive', accountType: AccountType.EXPENSE, isPosting: true, isActive: false },
      }),
    ]);
    arAccountId = ar.id;
    apAccountId = ap.id;
    fxAccountId = fx.id;
    reAccountId = re.id;
    expenseAccountId = exp.id;
    nonPostingAccountId = nonPost.id;
    inactiveAccountId = inactive.id;

    const existingCfg = await prisma.accountingConfig.findFirst({ where: { isActive: true } });
    if (existingCfg) {
      fxAccountId = existingCfg.fxGainLossAccountId ?? fx.id;
    } else {
      const cfg = await prisma.accountingConfig.create({
        data: {
          baseCurrencyId,
          arControlAccountId: arAccountId,
          apControlAccountId: apAccountId,
          fxGainLossAccountId: fxAccountId,
          retainedEarningsAccountId: reAccountId,
          isActive: true,
          updatedById: actorId,
        },
      });
      createdConfigId = cfg.id;
    }

    const [maxFyRow] = await prisma.$queryRawUnsafe<
      Array<{ next_year: number }>
    >(
      `SELECT GREATEST(COALESCE(MAX(EXTRACT(YEAR FROM end_date))::int, 2100), 2100) + 1 AS next_year FROM fiscal_years`,
    );
    const baseYear = Number(maxFyRow?.next_year ?? 2101);
    if (!Number.isInteger(baseYear) || baseYear < 1 || baseYear + 1 > 9999) {
      throw new Error(
        `No valid non-overlapping future fiscal year range remaining (computed baseYear=${baseYear})`,
      );
    }
    const fyOpen = await prisma.fiscalYear.create({
      data: {
        code: `GLFY1-${runSuffix}`,
        name: `GL FY1 ${runSuffix}`,
        startDate: new Date(`${baseYear}-01-01T00:00:00.000Z`),
        endDate: new Date(`${baseYear}-12-31T00:00:00.000Z`),
        status: 'OPEN',
      },
    });
    fyOpenId = fyOpen.id;

    const [pOpen, pOpen2, pClosed] = await Promise.all([
      prisma.accountingPeriod.create({
        data: {
          fiscalYearId: fyOpenId,
          periodCode: `GLP1-${runSuffix}`,
          name: `Jan ${baseYear}`,
          startDate: new Date(`${baseYear}-01-01T00:00:00.000Z`),
          endDate: new Date(`${baseYear}-01-31T00:00:00.000Z`),
          status: 'OPEN',
        },
      }),
      prisma.accountingPeriod.create({
        data: {
          fiscalYearId: fyOpenId,
          periodCode: `GLP2-${runSuffix}`,
          name: `Feb ${baseYear}`,
          startDate: new Date(`${baseYear}-02-01T00:00:00.000Z`),
          endDate: new Date(`${baseYear}-02-28T00:00:00.000Z`),
          status: 'OPEN',
        },
      }),
      prisma.accountingPeriod.create({
        data: {
          fiscalYearId: fyOpenId,
          periodCode: `GLP3-${runSuffix}`,
          name: `Mar ${baseYear}`,
          startDate: new Date(`${baseYear}-03-01T00:00:00.000Z`),
          endDate: new Date(`${baseYear}-03-31T00:00:00.000Z`),
          status: 'CLOSED',
        },
      }),
    ]);
    periodOpenId = pOpen.id;
    periodOpen2Id = pOpen2.id;
    periodClosedId = pClosed.id;

    const otherFy = await prisma.fiscalYear.create({
      data: {
        code: `GLFY2-${runSuffix}`,
        name: `GL FY2 ${runSuffix}`,
        startDate: new Date(`${baseYear + 1}-01-01T00:00:00.000Z`),
        endDate: new Date(`${baseYear + 1}-12-31T00:00:00.000Z`),
        status: 'OPEN',
      },
    });
    otherFyId = otherFy.id;
    const otherP = await prisma.accountingPeriod.create({
      data: {
        fiscalYearId: otherFyId,
        periodCode: `GLP4-${runSuffix}`,
        name: `Jan ${baseYear + 1}`,
        startDate: new Date(`${baseYear + 1}-01-01T00:00:00.000Z`),
        endDate: new Date(`${baseYear + 1}-01-31T00:00:00.000Z`),
        status: 'OPEN',
      },
    });
    otherPeriodId = otherP.id;

    const cust = await prisma.customer.create({
      data: { code: `GLC-${runSuffix}`, name: `GL Cust ${runSuffix}` },
    });
    customerId = cust.id;
    const enq = await prisma.salesEnquiry.create({
      data: { enquiryNo: `GLE-${runSuffix}`, customerId, mode: 'SEA' },
    });
    const qt = await prisma.quotation.create({
      data: { quotationNo: `GLQ-${runSuffix}`, customerId, enquiryId: enq.id },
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
      data: { bookingNo: `GLB-${runSuffix}`, quotationVersionId: qv.id, customerId, mode: 'SEA' },
    });
    const job = await prisma.job.create({
      data: {
        jobNo: `GLJ-${runSuffix}`,
        bookingId: bkg.id,
        customerId,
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
    if (createdConfigId) {
      await prisma.accountingConfig.deleteMany({ where: { id: createdConfigId } });
    }
    await prisma.$disconnect();
  });

  async function openPeriodStart(): Promise<Date> {
    const p = await prisma.accountingPeriod.findUniqueOrThrow({ where: { id: periodOpenId } });
    return p.startDate;
  }

  async function postValidJournal(opts?: {
    account1?: string;
    account2?: string;
    amt?: string;
    baseAmt?: string;
    currencyId?: string;
    exchangeRate?: string;
    jobId?: string | null;
    roundingAccount?: string;
  }) {
    const d = await openPeriodStart();
    const curId = opts?.currencyId ?? baseCurrencyId;
    const rate = opts?.exchangeRate ?? '1';
    const amt = opts?.amt ?? '100.000000';
    const baseAmt = opts?.baseAmt ?? amt;

    return prisma.$transaction(async (tx) => {
      const je = await tx.journalEntry.create({
        data: {
          entryNumber: nextEntryNo(),
          entryDate: d,
          postingDate: d,
          fiscalYearId: fyOpenId,
          accountingPeriodId: periodOpenId,
          currencyId: curId,
          baseCurrencyId,
          exchangeRate: new Prisma.Decimal(rate),
          description: 'Valid posted journal',
          status: 'DRAFT',
          totalDebitBase: new Prisma.Decimal(baseAmt),
          totalCreditBase: new Prisma.Decimal(baseAmt),
          createdById: actorId,
        },
      });

      const lines = await Promise.all([
        tx.journalEntryLine.create({
          data: {
            journalEntryId: je.id,
            lineNumber: 1,
            accountId: opts?.account1 ?? arAccountId,
            debitAmount: new Prisma.Decimal(amt),
            debitBase: new Prisma.Decimal(baseAmt),
            jobId: opts?.jobId ?? null,
          },
        }),
        tx.journalEntryLine.create({
          data: {
            journalEntryId: je.id,
            lineNumber: 2,
            accountId: opts?.account2 ?? apAccountId,
            creditAmount: new Prisma.Decimal(amt),
            creditBase: new Prisma.Decimal(baseAmt),
          },
        }),
      ]);

      const posted = await tx.journalEntry.update({
        where: { id: je.id },
        data: {
          status: 'POSTED',
          postedById: actorId,
          postedAt: new Date(),
        },
      });

      return { je: posted, lines };
    });
  }

  it('enforces header, period, monetary, rounding, and deferred-commit constraints', async () => {
    const d = await openPeriodStart();

    // Valid DRAFT without entryNumber or postingDate
    const draft = await prisma.journalEntry.create({
      data: {
        entryDate: d,
        fiscalYearId: fyOpenId,
        accountingPeriodId: periodOpenId,
        currencyId: baseCurrencyId,
        baseCurrencyId,
        description: 'Draft entry',
        status: 'DRAFT',
        createdById: actorId,
      },
    });
    expect(draft.entryNumber).toBeNull();
    expect(draft.postingDate).toBeNull();

    // POSTED requires entryNumber and postingDate
    await expect(
      prisma.journalEntry.create({
        data: {
          entryDate: d,
          fiscalYearId: fyOpenId,
          accountingPeriodId: periodOpenId,
          currencyId: baseCurrencyId,
          baseCurrencyId,
          description: 'Missing entryNumber',
          status: 'POSTED',
          postedById: actorId,
          postedAt: new Date(),
          createdById: actorId,
        },
      }),
    ).rejects.toThrow();

    // Composite FK rejects period belonging to a different fiscal year
    await expect(
      prisma.journalEntry.create({
        data: {
          entryDate: d,
          fiscalYearId: fyOpenId,
          accountingPeriodId: otherPeriodId,
          currencyId: baseCurrencyId,
          baseCurrencyId,
          description: 'Mismatched FY/Period',
          createdById: actorId,
        },
      }),
    ).rejects.toThrow();

    // Posting date outside period rejected at COMMIT
    await expect(
      prisma.$transaction(async (tx) => {
        const je = await tx.journalEntry.create({
          data: {
            entryNumber: nextEntryNo(),
            entryDate: d,
            postingDate: new Date(d.getTime() + 40 * 86400_000),
            fiscalYearId: fyOpenId,
            accountingPeriodId: periodOpenId,
            currencyId: baseCurrencyId,
            baseCurrencyId,
            description: 'Outside period',
            status: 'DRAFT',
            totalDebitBase: 50,
            totalCreditBase: 50,
            createdById: actorId,
          },
        });
        await tx.journalEntryLine.createMany({
          data: [
            { journalEntryId: je.id, lineNumber: 1, accountId: arAccountId, debitAmount: 50, debitBase: 50 },
            { journalEntryId: je.id, lineNumber: 2, accountId: apAccountId, creditAmount: 50, creditBase: 50 },
          ],
        });
        await tx.journalEntry.update({
          where: { id: je.id },
          data: { status: 'POSTED', postedById: actorId, postedAt: new Date() },
        });
      }),
    ).rejects.toThrow();

    // Closed period posting rejected at COMMIT
    const closedPeriod = await prisma.accountingPeriod.findUniqueOrThrow({ where: { id: periodClosedId } });
    await expect(
      prisma.$transaction(async (tx) => {
        const je = await tx.journalEntry.create({
          data: {
            entryNumber: nextEntryNo(),
            entryDate: closedPeriod.startDate,
            postingDate: closedPeriod.startDate,
            fiscalYearId: fyOpenId,
            accountingPeriodId: periodClosedId,
            currencyId: baseCurrencyId,
            baseCurrencyId,
            description: 'Closed period',
            status: 'DRAFT',
            totalDebitBase: 50,
            totalCreditBase: 50,
            createdById: actorId,
          },
        });
        await tx.journalEntryLine.createMany({
          data: [
            { journalEntryId: je.id, lineNumber: 1, accountId: arAccountId, debitAmount: 50, debitBase: 50 },
            { journalEntryId: je.id, lineNumber: 2, accountId: apAccountId, creditAmount: 50, creditBase: 50 },
          ],
        });
        await tx.journalEntry.update({
          where: { id: je.id },
          data: { status: 'POSTED', postedById: actorId, postedAt: new Date() },
        });
      }),
    ).rejects.toThrow();

    // Fewer than 2 lines rejected
    await expect(
      prisma.$transaction(async (tx) => {
        const je = await tx.journalEntry.create({
          data: {
            entryNumber: nextEntryNo(),
            entryDate: d,
            postingDate: d,
            fiscalYearId: fyOpenId,
            accountingPeriodId: periodOpenId,
            currencyId: baseCurrencyId,
            baseCurrencyId,
            description: 'One line only',
            status: 'DRAFT',
            totalDebitBase: 50,
            totalCreditBase: 50,
            createdById: actorId,
          },
        });
        await tx.journalEntryLine.create({
          data: { journalEntryId: je.id, lineNumber: 1, accountId: arAccountId, debitAmount: 50, debitBase: 50 },
        });
        await tx.journalEntry.update({
          where: { id: je.id },
          data: { status: 'POSTED', postedById: actorId, postedAt: new Date() },
        });
      }),
    ).rejects.toThrow();

    // Unbalanced transaction currency & unbalanced base currency & mismatched header totals rejected
    await expect(
      prisma.$transaction(async (tx) => {
        const je = await tx.journalEntry.create({
          data: {
            entryNumber: nextEntryNo(),
            entryDate: d,
            postingDate: d,
            fiscalYearId: fyOpenId,
            accountingPeriodId: periodOpenId,
            currencyId: baseCurrencyId,
            baseCurrencyId,
            description: 'Unbalanced txn',
            status: 'DRAFT',
            totalDebitBase: 50,
            totalCreditBase: 50,
            createdById: actorId,
          },
        });
        await tx.journalEntryLine.createMany({
          data: [
            { journalEntryId: je.id, lineNumber: 1, accountId: arAccountId, debitAmount: 50, debitBase: 50 },
            { journalEntryId: je.id, lineNumber: 2, accountId: apAccountId, creditAmount: 40, creditBase: 50 },
          ],
        });
        await tx.journalEntry.update({
          where: { id: je.id },
          data: { status: 'POSTED', postedById: actorId, postedAt: new Date() },
        });
      }),
    ).rejects.toThrow();

    await expect(
      prisma.$transaction(async (tx) => {
        const je = await tx.journalEntry.create({
          data: {
            entryNumber: nextEntryNo(),
            entryDate: d,
            postingDate: d,
            fiscalYearId: fyOpenId,
            accountingPeriodId: periodOpenId,
            currencyId: baseCurrencyId,
            baseCurrencyId,
            description: 'Wrong header totals',
            status: 'DRAFT',
            totalDebitBase: 99,
            totalCreditBase: 99,
            createdById: actorId,
          },
        });
        await tx.journalEntryLine.createMany({
          data: [
            { journalEntryId: je.id, lineNumber: 1, accountId: arAccountId, debitAmount: 50, debitBase: 50 },
            { journalEntryId: je.id, lineNumber: 2, accountId: apAccountId, creditAmount: 50, creditBase: 50 },
          ],
        });
        await tx.journalEntry.update({
          where: { id: je.id },
          data: { status: 'POSTED', postedById: actorId, postedAt: new Date() },
        });
      }),
    ).rejects.toThrow();

    // Tiny foreign-currency lines rounding to zero in base currency MUST be accepted
    const tinyFx = await postValidJournal({
      currencyId: fxCurrencyId,
      exchangeRate: '0.000040',
      amt: '0.010000',
      baseAmt: '0.000000',
    });
    expect(tinyFx.je.status).toBe('POSTED');

    // Invalid line combinations: both debit & credit > 0, rounding line with non-zero txn amount, rounding to wrong account
    await expect(
      prisma.journalEntryLine.create({
        data: {
          journalEntryId: draft.id,
          lineNumber: 1,
          accountId: arAccountId,
          debitAmount: 10,
          creditAmount: 10,
          debitBase: 10,
          creditBase: 10,
        },
      }),
    ).rejects.toThrow();

    await expect(
      prisma.journalEntryLine.create({
        data: {
          journalEntryId: draft.id,
          lineNumber: 1,
          accountId: fxAccountId,
          isRoundingAdjustment: true,
          debitAmount: 1,
          debitBase: 1,
        },
      }),
    ).rejects.toThrow();

    await expect(
      prisma.$transaction(async (tx) => {
        const je = await tx.journalEntry.create({
          data: {
            entryNumber: nextEntryNo(),
            entryDate: d,
            postingDate: d,
            fiscalYearId: fyOpenId,
            accountingPeriodId: periodOpenId,
            currencyId: fxCurrencyId,
            baseCurrencyId,
            exchangeRate: 1,
            description: 'Rounding to wrong account',
            status: 'DRAFT',
            totalDebitBase: 100.01,
            totalCreditBase: 100.01,
            createdById: actorId,
          },
        });
        await tx.journalEntryLine.createMany({
          data: [
            { journalEntryId: je.id, lineNumber: 1, accountId: arAccountId, debitAmount: 100, debitBase: 100.01 },
            { journalEntryId: je.id, lineNumber: 2, accountId: apAccountId, creditAmount: 100, creditBase: 100 },
            { journalEntryId: je.id, lineNumber: 3, accountId: expenseAccountId, isRoundingAdjustment: true, creditAmount: 0, creditBase: 0.01 },
          ],
        });
        await tx.journalEntry.update({
          where: { id: je.id },
          data: { status: 'POSTED', postedById: actorId, postedAt: new Date() },
        });
      }),
    ).rejects.toThrow();
  });

  it('enforces account posting/active rules, historical reversal allowance, and immutability', async () => {
    // Non-posting account rejected
    await expect(postValidJournal({ account1: nonPostingAccountId })).rejects.toThrow();

    // Inactive account rejected on normal posting
    await expect(postValidJournal({ account1: inactiveAccountId })).rejects.toThrow();

    // Create a valid posted journal using an active expense account, then deactivate that account
    const tempAcc = await prisma.chartOfAccount.create({
      data: {
        accountCode: `GL-HIST-${runSuffix}`,
        name: 'Historical Exp',
        accountType: AccountType.EXPENSE,
        isPosting: true,
        isActive: true,
      },
    });
    const { je: orig, lines: origLines } = await postValidJournal({
      account1: tempAcc.id,
      account2: apAccountId,
      jobId,
    });
    await prisma.chartOfAccount.update({
      where: { id: tempAcc.id },
      data: { isActive: false },
    });

    // Posted original lines cannot be updated or deleted
    await expect(
      prisma.journalEntryLine.update({
        where: { id: origLines[0].id },
        data: { debitBase: 999 },
      }),
    ).rejects.toThrow();
    await expect(
      prisma.journalEntryLine.delete({ where: { id: origLines[0].id } }),
    ).rejects.toThrow();

    // Posted original financial fields cannot be modified
    await expect(
      prisma.journalEntry.update({
        where: { id: orig.id },
        data: { description: 'Tampered' },
      }),
    ).rejects.toThrow();

    // Historical inactive account IS allowed for exact reversal of orig
    const p2 = await prisma.accountingPeriod.findUniqueOrThrow({ where: { id: periodOpen2Id } });
    const rev = await prisma.$transaction(async (tx) => {
      const revJe = await tx.journalEntry.create({
        data: {
          entryNumber: nextEntryNo(),
          entryDate: p2.startDate,
          postingDate: p2.startDate,
          fiscalYearId: fyOpenId,
          accountingPeriodId: periodOpen2Id,
          sourceType: 'REVERSAL',
          reversedEntryId: orig.id,
          reversalReason: 'Historical correction',
          currencyId: orig.currencyId,
          baseCurrencyId: orig.baseCurrencyId,
          exchangeRate: orig.exchangeRate,
          description: 'Exact reversal',
          status: 'DRAFT',
          totalDebitBase: orig.totalCreditBase,
          totalCreditBase: orig.totalDebitBase,
          createdById: actorId,
        },
      });
      await tx.journalEntryLine.createMany({
        data: origLines.map((ol, idx) => ({
          journalEntryId: revJe.id,
          lineNumber: idx + 1,
          accountId: ol.accountId,
          debitAmount: ol.creditAmount,
          creditAmount: ol.debitAmount,
          debitBase: ol.creditBase,
          creditBase: ol.debitBase,
          isRoundingAdjustment: ol.isRoundingAdjustment,
          jobId: ol.jobId,
          reversedLineId: ol.id,
        })),
      });
      const postedRev = await tx.journalEntry.update({
        where: { id: revJe.id },
        data: { status: 'POSTED', postedById: actorId, postedAt: new Date() },
      });
      await tx.journalEntry.update({
        where: { id: orig.id },
        data: { status: 'REVERSED' },
      });
      return postedRev;
    });
    expect(rev.status).toBe('POSTED');

    // POSTED reversal cannot be voided, modified, deleted, or re-reversed
    await expect(
      prisma.journalEntry.update({ where: { id: rev.id }, data: { status: 'VOIDED' } }),
    ).rejects.toThrow();
    await expect(
      prisma.journalEntry.delete({ where: { id: rev.id } }),
    ).rejects.toThrow();

    // Arbitrary inactive account (not on original) rejected in reversal
    const { je: orig2, lines: orig2Lines } = await postValidJournal();
    await expect(
      prisma.$transaction(async (tx) => {
        const badRev = await tx.journalEntry.create({
          data: {
            entryNumber: nextEntryNo(),
            entryDate: p2.startDate,
            postingDate: p2.startDate,
            fiscalYearId: fyOpenId,
            accountingPeriodId: periodOpen2Id,
            sourceType: 'REVERSAL',
            reversedEntryId: orig2.id,
            reversalReason: 'Bad account',
            currencyId: orig2.currencyId,
            baseCurrencyId: orig2.baseCurrencyId,
            exchangeRate: orig2.exchangeRate,
            description: 'Bad reversal',
            status: 'DRAFT',
            totalDebitBase: orig2.totalCreditBase,
            totalCreditBase: orig2.totalDebitBase,
            createdById: actorId,
          },
        });
        await tx.journalEntryLine.createMany({
          data: [
            {
              journalEntryId: badRev.id,
              lineNumber: 1,
              accountId: inactiveAccountId,
              creditAmount: orig2Lines[0].debitAmount,
              creditBase: orig2Lines[0].debitBase,
              reversedLineId: orig2Lines[0].id,
            },
            {
              journalEntryId: badRev.id,
              lineNumber: 2,
              accountId: orig2Lines[1].accountId,
              debitAmount: orig2Lines[1].creditAmount,
              debitBase: orig2Lines[1].creditBase,
              reversedLineId: orig2Lines[1].id,
            },
          ],
        });
        await tx.journalEntry.update({
          where: { id: badRev.id },
          data: { status: 'POSTED', postedById: actorId, postedAt: new Date() },
        });
        await tx.journalEntry.update({ where: { id: orig2.id }, data: { status: 'REVERSED' } });
      }),
    ).rejects.toThrow();
  });

  it('rejects all invalid reversal patterns, bidirectional mismatches, and concurrent double-reversals', async () => {
    const p2 = await prisma.accountingPeriod.findUniqueOrThrow({ where: { id: periodOpen2Id } });
    const { je: orig, lines: origLines } = await postValidJournal({ jobId });
    const { lines: otherLines } = await postValidJournal();

    // Original REVERSED without a POSTED reversal rejected at COMMIT
    await expect(
      prisma.journalEntry.update({ where: { id: orig.id }, data: { status: 'REVERSED' } }),
    ).rejects.toThrow();

    // POSTED reversal whose original is NOT REVERSED rejected at COMMIT
    await expect(
      prisma.$transaction(async (tx) => {
        const rev = await tx.journalEntry.create({
          data: {
            entryNumber: nextEntryNo(),
            entryDate: p2.startDate,
            postingDate: p2.startDate,
            fiscalYearId: fyOpenId,
            accountingPeriodId: periodOpen2Id,
            sourceType: 'REVERSAL',
            reversedEntryId: orig.id,
            reversalReason: 'Orig still POSTED',
            currencyId: orig.currencyId,
            baseCurrencyId: orig.baseCurrencyId,
            exchangeRate: orig.exchangeRate,
            description: 'Missing orig update',
            status: 'DRAFT',
            totalDebitBase: orig.totalCreditBase,
            totalCreditBase: orig.totalDebitBase,
            createdById: actorId,
          },
        });
        await tx.journalEntryLine.createMany({
          data: origLines.map((ol, idx) => ({
            journalEntryId: rev.id,
            lineNumber: idx + 1,
            accountId: ol.accountId,
            debitAmount: ol.creditAmount,
            creditAmount: ol.debitAmount,
            debitBase: ol.creditBase,
            creditBase: ol.debitBase,
            jobId: ol.jobId,
            reversedLineId: ol.id,
          })),
        });
        await tx.journalEntry.update({
          where: { id: rev.id },
          data: { status: 'POSTED', postedById: actorId, postedAt: new Date() },
        });
      }),
    ).rejects.toThrow();

    // Missing reversal line rejected; cross-journal reversedLineId rejected; wrong swapped amount rejected
    for (const mutate of [
      // Missing line
      (l: typeof origLines) => [
        {
          lineNumber: 1,
          accountId: l[0].accountId,
          creditAmount: l[0].debitAmount,
          debitAmount: 0,
          creditBase: l[0].debitBase,
          debitBase: 0,
          jobId: l[0].jobId,
          reversedLineId: l[0].id,
        },
      ],
      // Cross-journal reversedLineId
      (l: typeof origLines) => [
        {
          lineNumber: 1,
          accountId: l[0].accountId,
          creditAmount: l[0].debitAmount,
          debitAmount: 0,
          creditBase: l[0].debitBase,
          debitBase: 0,
          jobId: l[0].jobId,
          reversedLineId: otherLines[0].id,
        },
        {
          lineNumber: 2,
          accountId: l[1].accountId,
          debitAmount: l[1].creditAmount,
          creditAmount: 0,
          debitBase: l[1].creditBase,
          creditBase: 0,
          jobId: l[1].jobId,
          reversedLineId: l[1].id,
        },
      ],
      // Dimension mismatch (missing jobId)
      (l: typeof origLines) => [
        {
          lineNumber: 1,
          accountId: l[0].accountId,
          creditAmount: l[0].debitAmount,
          debitAmount: 0,
          creditBase: l[0].debitBase,
          debitBase: 0,
          jobId: null,
          reversedLineId: l[0].id,
        },
        {
          lineNumber: 2,
          accountId: l[1].accountId,
          debitAmount: l[1].creditAmount,
          creditAmount: 0,
          debitBase: l[1].creditBase,
          creditBase: 0,
          jobId: l[1].jobId,
          reversedLineId: l[1].id,
        },
      ],
    ]) {
      await expect(
        prisma.$transaction(async (tx) => {
          const rev = await tx.journalEntry.create({
            data: {
              entryNumber: nextEntryNo(),
              entryDate: p2.startDate,
              postingDate: p2.startDate,
              fiscalYearId: fyOpenId,
              accountingPeriodId: periodOpen2Id,
              sourceType: 'REVERSAL',
              reversedEntryId: orig.id,
              reversalReason: 'Invalid mirror test',
              currencyId: orig.currencyId,
              baseCurrencyId: orig.baseCurrencyId,
              exchangeRate: orig.exchangeRate,
              description: 'Invalid mirror',
              status: 'DRAFT',
              totalDebitBase: orig.totalCreditBase,
              totalCreditBase: orig.totalDebitBase,
              createdById: actorId,
            },
          });
          await tx.journalEntryLine.createMany({
            data: mutate(origLines).map((d) => ({ ...d, journalEntryId: rev.id })),
          });
          await tx.journalEntry.update({
            where: { id: rev.id },
            data: { status: 'POSTED', postedById: actorId, postedAt: new Date() },
          });
          await tx.journalEntry.update({ where: { id: orig.id }, data: { status: 'REVERSED' } });
        }),
      ).rejects.toThrow();
    }

    // Concurrent competing reversal attempts: at most 1 succeeds
    const attemptReversal = () =>
      prisma.$transaction(async (tx) => {
        const rev = await tx.journalEntry.create({
          data: {
            entryNumber: nextEntryNo(),
            entryDate: p2.startDate,
            postingDate: p2.startDate,
            fiscalYearId: fyOpenId,
            accountingPeriodId: periodOpen2Id,
            sourceType: 'REVERSAL',
            reversedEntryId: orig.id,
            reversalReason: 'Concurrent reversal',
            currencyId: orig.currencyId,
            baseCurrencyId: orig.baseCurrencyId,
            exchangeRate: orig.exchangeRate,
            description: 'Concurrent reversal',
            status: 'DRAFT',
            totalDebitBase: orig.totalCreditBase,
            totalCreditBase: orig.totalDebitBase,
            createdById: actorId,
          },
        });
        await tx.journalEntryLine.createMany({
          data: origLines.map((ol, idx) => ({
            journalEntryId: rev.id,
            lineNumber: idx + 1,
            accountId: ol.accountId,
            debitAmount: ol.creditAmount,
            creditAmount: ol.debitAmount,
            debitBase: ol.creditBase,
            creditBase: ol.debitBase,
            jobId: ol.jobId,
            reversedLineId: ol.id,
          })),
        });
        const postedRev = await tx.journalEntry.update({
          where: { id: rev.id },
          data: { status: 'POSTED', postedById: actorId, postedAt: new Date() },
        });
        await tx.journalEntry.update({ where: { id: orig.id }, data: { status: 'REVERSED' } });
        return postedRev;
      });

    const race = await Promise.allSettled([attemptReversal(), attemptReversal()]);
    expect(race.filter((r) => r.status === 'fulfilled')).toHaveLength(1);
    expect(race.filter((r) => r.status === 'rejected')).toHaveLength(1);
  });

  it('enforces source-event uniqueness, idempotency uniqueness, and seq_journal_entry_number uniqueness', async () => {
    const d = await openPeriodStart();
    const sourceEntityId = randomUUID();

    // Two distinct event types on same sourceEntityId allowed
    const e1 = await prisma.journalEntry.create({
      data: {
        entryDate: d,
        fiscalYearId: fyOpenId,
        accountingPeriodId: periodOpenId,
        sourceType: 'AP_BILL',
        sourceEntityId,
        sourceEventType: 'ACCRUAL',
        idempotencyKey: `idem-1-${runSuffix}`,
        currencyId: baseCurrencyId,
        baseCurrencyId,
        description: 'Accrual',
        createdById: actorId,
      },
    });
    const e2 = await prisma.journalEntry.create({
      data: {
        entryDate: d,
        fiscalYearId: fyOpenId,
        accountingPeriodId: periodOpenId,
        sourceType: 'AP_BILL',
        sourceEntityId,
        sourceEventType: 'POST',
        idempotencyKey: `idem-2-${runSuffix}`,
        currencyId: baseCurrencyId,
        baseCurrencyId,
        description: 'Bill post',
        createdById: actorId,
      },
    });
    expect(e1.id).not.toBe(e2.id);

    // Duplicate active (sourceType, sourceEntityId, sourceEventType) rejected
    await expect(
      prisma.journalEntry.create({
        data: {
          entryDate: d,
          fiscalYearId: fyOpenId,
          accountingPeriodId: periodOpenId,
          sourceType: 'AP_BILL',
          sourceEntityId,
          sourceEventType: 'POST',
          currencyId: baseCurrencyId,
          baseCurrencyId,
          description: 'Dup post',
          createdById: actorId,
        },
      }),
    ).rejects.toThrow();

    // Duplicate active idempotencyKey rejected
    await expect(
      prisma.journalEntry.create({
        data: {
          entryDate: d,
          fiscalYearId: fyOpenId,
          accountingPeriodId: periodOpenId,
          idempotencyKey: `idem-1-${runSuffix}`,
          currencyId: baseCurrencyId,
          baseCurrencyId,
          description: 'Dup idem',
          createdById: actorId,
        },
      }),
    ).rejects.toThrow();

    // Sequence produces unique values concurrently
    const seqs = await Promise.all([
      prisma.$queryRawUnsafe<Array<{ val: bigint }>>(`SELECT nextval('seq_journal_entry_number') AS val`),
      prisma.$queryRawUnsafe<Array<{ val: bigint }>>(`SELECT nextval('seq_journal_entry_number') AS val`),
      prisma.$queryRawUnsafe<Array<{ val: bigint }>>(`SELECT nextval('seq_journal_entry_number') AS val`),
    ]);
    const vals = new Set(seqs.map((s) => s[0].val.toString()));
    expect(vals.size).toBe(3);
  });

  // ============================================================================
  // Corrective Audit Tests: Posted-Line INSERT Immutability
  // ============================================================================

  it('rejects inserting a line into an already-POSTED journal in a later transaction', async () => {
    const { je } = await postValidJournal();

    await expect(
      prisma.journalEntryLine.create({
        data: {
          journalEntryId: je.id,
          lineNumber: 3,
          accountId: expenseAccountId,
          debitAmount: 10,
          debitBase: 10,
        },
      }),
    ).rejects.toThrow();

    expect(await prisma.journalEntryLine.count({ where: { journalEntryId: je.id } })).toBe(2);
  });

  it('rejects inserting a balanced pair of zero-base lines into an already-POSTED journal', async () => {
    const { je } = await postValidJournal({
      currencyId: fxCurrencyId,
      exchangeRate: '0.000040',
      amt: '10.000000',
      baseAmt: '0.000000',
    });

    await expect(
      prisma.$transaction(async (tx) => {
        await tx.journalEntryLine.createMany({
          data: [
            {
              journalEntryId: je.id,
              lineNumber: 3,
              accountId: arAccountId,
              debitAmount: new Prisma.Decimal('0.010000'),
              debitBase: new Prisma.Decimal('0.000000'),
            },
            {
              journalEntryId: je.id,
              lineNumber: 4,
              accountId: apAccountId,
              creditAmount: new Prisma.Decimal('0.010000'),
              creditBase: new Prisma.Decimal('0.000000'),
            },
          ],
        });
      }),
    ).rejects.toThrow();

    expect(await prisma.journalEntryLine.count({ where: { journalEntryId: je.id } })).toBe(2);
  });

  it('allows inserting lines into a DRAFT journal and posting it in the same transaction', async () => {
    const { je } = await postValidJournal();
    expect(je.status).toBe('POSTED');
    expect(await prisma.journalEntryLine.count({ where: { journalEntryId: je.id } })).toBe(2);
  });

  it('rejects inserting a line into a REVERSED or VOIDED journal', async () => {
    const p2 = await prisma.accountingPeriod.findUniqueOrThrow({ where: { id: periodOpen2Id } });
    const { je: orig, lines: origLines } = await postValidJournal();

    await prisma.$transaction(async (tx) => {
      const rev = await tx.journalEntry.create({
        data: {
          entryNumber: nextEntryNo(),
          entryDate: p2.startDate,
          postingDate: p2.startDate,
          fiscalYearId: fyOpenId,
          accountingPeriodId: periodOpen2Id,
          sourceType: 'REVERSAL',
          reversedEntryId: orig.id,
          reversalReason: 'For insert immutability test',
          currencyId: orig.currencyId,
          baseCurrencyId: orig.baseCurrencyId,
          exchangeRate: orig.exchangeRate,
          description: 'Reversal',
          status: 'DRAFT',
          totalDebitBase: orig.totalCreditBase,
          totalCreditBase: orig.totalDebitBase,
          createdById: actorId,
        },
      });
      await tx.journalEntryLine.createMany({
        data: origLines.map((ol, idx) => ({
          journalEntryId: rev.id,
          lineNumber: idx + 1,
          accountId: ol.accountId,
          debitAmount: ol.creditAmount,
          creditAmount: ol.debitAmount,
          debitBase: ol.creditBase,
          creditBase: ol.debitBase,
          reversedLineId: ol.id,
        })),
      });
      await tx.journalEntry.update({
        where: { id: rev.id },
        data: { status: 'POSTED', postedById: actorId, postedAt: new Date() },
      });
      await tx.journalEntry.update({ where: { id: orig.id }, data: { status: 'REVERSED' } });
    });

    await expect(
      prisma.journalEntryLine.create({
        data: {
          journalEntryId: orig.id,
          lineNumber: 3,
          accountId: arAccountId,
          debitAmount: 5,
          debitBase: 5,
        },
      }),
    ).rejects.toThrow();

    const voided = await prisma.journalEntry.create({
      data: {
        entryDate: p2.startDate,
        fiscalYearId: fyOpenId,
        accountingPeriodId: periodOpen2Id,
        currencyId: baseCurrencyId,
        baseCurrencyId,
        description: 'Voided draft',
        status: 'VOIDED',
        voidedById: actorId,
        voidedAt: new Date(),
        voidReason: 'Cancelled',
        createdById: actorId,
      },
    });

    await expect(
      prisma.journalEntryLine.create({
        data: {
          journalEntryId: voided.id,
          lineNumber: 1,
          accountId: arAccountId,
          debitAmount: 5,
          debitBase: 5,
        },
      }),
    ).rejects.toThrow();
  });

  // ============================================================================
  // Corrective Audit Tests: Complete Reversal & Rounding Coverage
  // ============================================================================

  it('rejects an additional (extra) reversal line', async () => {
    const p2 = await prisma.accountingPeriod.findUniqueOrThrow({ where: { id: periodOpen2Id } });
    const { je: orig, lines: origLines } = await postValidJournal();

    await expect(
      prisma.$transaction(async (tx) => {
        const rev = await tx.journalEntry.create({
          data: {
            entryNumber: nextEntryNo(),
            entryDate: p2.startDate,
            postingDate: p2.startDate,
            fiscalYearId: fyOpenId,
            accountingPeriodId: periodOpen2Id,
            sourceType: 'REVERSAL',
            reversedEntryId: orig.id,
            reversalReason: 'Extra line',
            currencyId: orig.currencyId,
            baseCurrencyId: orig.baseCurrencyId,
            exchangeRate: orig.exchangeRate,
            description: 'Extra line reversal',
            status: 'DRAFT',
            totalDebitBase: orig.totalCreditBase,
            totalCreditBase: orig.totalDebitBase,
            createdById: actorId,
          },
        });
        await tx.journalEntryLine.createMany({
          data: [
            ...origLines.map((ol, idx) => ({
              journalEntryId: rev.id,
              lineNumber: idx + 1,
              accountId: ol.accountId,
              debitAmount: ol.creditAmount,
              creditAmount: ol.debitAmount,
              debitBase: ol.creditBase,
              creditBase: ol.debitBase,
              reversedLineId: ol.id,
            })),
            {
              journalEntryId: rev.id,
              lineNumber: 3,
              accountId: expenseAccountId,
              debitAmount: 10,
              debitBase: 10,
              reversedLineId: null,
            },
          ],
        });
        await tx.journalEntry.update({
          where: { id: rev.id },
          data: { status: 'POSTED', postedById: actorId, postedAt: new Date() },
        });
        await tx.journalEntry.update({ where: { id: orig.id }, data: { status: 'REVERSED' } });
      }),
    ).rejects.toThrow();

    expect((await prisma.journalEntry.findUniqueOrThrow({ where: { id: orig.id } })).status).toBe(
      'POSTED',
    );
  });

  it('rejects a duplicate reversedLineId on the same reversal journal', async () => {
    const p2 = await prisma.accountingPeriod.findUniqueOrThrow({ where: { id: periodOpen2Id } });
    const { je: orig, lines: origLines } = await postValidJournal();

    await expect(
      prisma.$transaction(async (tx) => {
        const rev = await tx.journalEntry.create({
          data: {
            entryDate: p2.startDate,
            fiscalYearId: fyOpenId,
            accountingPeriodId: periodOpen2Id,
            sourceType: 'REVERSAL',
            reversedEntryId: orig.id,
            reversalReason: 'Dup reversedLineId',
            currencyId: orig.currencyId,
            baseCurrencyId: orig.baseCurrencyId,
            exchangeRate: orig.exchangeRate,
            description: 'Dup reversedLineId',
            status: 'DRAFT',
            createdById: actorId,
          },
        });
        await tx.journalEntryLine.createMany({
          data: [
            {
              journalEntryId: rev.id,
              lineNumber: 1,
              accountId: origLines[0].accountId,
              creditAmount: origLines[0].debitAmount,
              creditBase: origLines[0].debitBase,
              reversedLineId: origLines[0].id,
            },
            {
              journalEntryId: rev.id,
              lineNumber: 2,
              accountId: origLines[1].accountId,
              debitAmount: origLines[1].creditAmount,
              debitBase: origLines[1].creditBase,
              reversedLineId: origLines[0].id,
            },
          ],
        });
      }),
    ).rejects.toThrow();
  });

  it('rejects incorrect swapped transaction amounts on a reversal line', async () => {
    const p2 = await prisma.accountingPeriod.findUniqueOrThrow({ where: { id: periodOpen2Id } });
    const { je: orig, lines: origLines } = await postValidJournal();

    await expect(
      prisma.$transaction(async (tx) => {
        const rev = await tx.journalEntry.create({
          data: {
            entryNumber: nextEntryNo(),
            entryDate: p2.startDate,
            postingDate: p2.startDate,
            fiscalYearId: fyOpenId,
            accountingPeriodId: periodOpen2Id,
            sourceType: 'REVERSAL',
            reversedEntryId: orig.id,
            reversalReason: 'Wrong txn amount',
            currencyId: orig.currencyId,
            baseCurrencyId: orig.baseCurrencyId,
            exchangeRate: orig.exchangeRate,
            description: 'Wrong txn amount',
            status: 'DRAFT',
            totalDebitBase: orig.totalCreditBase,
            totalCreditBase: orig.totalDebitBase,
            createdById: actorId,
          },
        });
        await tx.journalEntryLine.createMany({
          data: [
            {
              journalEntryId: rev.id,
              lineNumber: 1,
              accountId: origLines[0].accountId,
              creditAmount: new Prisma.Decimal('90.000000'),
              creditBase: origLines[0].debitBase,
              reversedLineId: origLines[0].id,
            },
            {
              journalEntryId: rev.id,
              lineNumber: 2,
              accountId: origLines[1].accountId,
              debitAmount: new Prisma.Decimal('90.000000'),
              debitBase: origLines[1].creditBase,
              reversedLineId: origLines[1].id,
            },
          ],
        });
        await tx.journalEntry.update({
          where: { id: rev.id },
          data: { status: 'POSTED', postedById: actorId, postedAt: new Date() },
        });
        await tx.journalEntry.update({ where: { id: orig.id }, data: { status: 'REVERSED' } });
      }),
    ).rejects.toThrow();
    expect((await prisma.journalEntry.findUniqueOrThrow({ where: { id: orig.id } })).status).toBe(
      'POSTED',
    );
  });

  it('rejects incorrect swapped base amounts on a reversal line', async () => {
    const p2 = await prisma.accountingPeriod.findUniqueOrThrow({ where: { id: periodOpen2Id } });
    const { je: orig, lines: origLines } = await postValidJournal();

    await expect(
      prisma.$transaction(async (tx) => {
        const rev = await tx.journalEntry.create({
          data: {
            entryNumber: nextEntryNo(),
            entryDate: p2.startDate,
            postingDate: p2.startDate,
            fiscalYearId: fyOpenId,
            accountingPeriodId: periodOpen2Id,
            sourceType: 'REVERSAL',
            reversedEntryId: orig.id,
            reversalReason: 'Wrong base amount',
            currencyId: orig.currencyId,
            baseCurrencyId: orig.baseCurrencyId,
            exchangeRate: orig.exchangeRate,
            description: 'Wrong base amount',
            status: 'DRAFT',
            totalDebitBase: new Prisma.Decimal('90.000000'),
            totalCreditBase: new Prisma.Decimal('90.000000'),
            createdById: actorId,
          },
        });
        await tx.journalEntryLine.createMany({
          data: [
            {
              journalEntryId: rev.id,
              lineNumber: 1,
              accountId: origLines[0].accountId,
              creditAmount: origLines[0].debitAmount,
              creditBase: new Prisma.Decimal('90.000000'),
              reversedLineId: origLines[0].id,
            },
            {
              journalEntryId: rev.id,
              lineNumber: 2,
              accountId: origLines[1].accountId,
              debitAmount: origLines[1].creditAmount,
              debitBase: new Prisma.Decimal('90.000000'),
              reversedLineId: origLines[1].id,
            },
          ],
        });
        await tx.journalEntry.update({
          where: { id: rev.id },
          data: { status: 'POSTED', postedById: actorId, postedAt: new Date() },
        });
        await tx.journalEntry.update({ where: { id: orig.id }, data: { status: 'REVERSED' } });
      }),
    ).rejects.toThrow();
    expect((await prisma.journalEntry.findUniqueOrThrow({ where: { id: orig.id } })).status).toBe(
      'POSTED',
    );
  });

  it('rejects an incorrect isRoundingAdjustment flag on a reversal line', async () => {
    const p2 = await prisma.accountingPeriod.findUniqueOrThrow({ where: { id: periodOpen2Id } });
    const { je: orig, lines: origLines } = await postValidJournal();

    await expect(
      prisma.$transaction(async (tx) => {
        const rev = await tx.journalEntry.create({
          data: {
            entryNumber: nextEntryNo(),
            entryDate: p2.startDate,
            postingDate: p2.startDate,
            fiscalYearId: fyOpenId,
            accountingPeriodId: periodOpen2Id,
            sourceType: 'REVERSAL',
            reversedEntryId: orig.id,
            reversalReason: 'Wrong rounding flag',
            currencyId: orig.currencyId,
            baseCurrencyId: orig.baseCurrencyId,
            exchangeRate: orig.exchangeRate,
            description: 'Wrong rounding flag',
            status: 'DRAFT',
            totalDebitBase: orig.totalCreditBase,
            totalCreditBase: orig.totalDebitBase,
            createdById: actorId,
          },
        });
        await tx.journalEntryLine.createMany({
          data: [
            {
              journalEntryId: rev.id,
              lineNumber: 1,
              accountId: origLines[0].accountId,
              creditAmount: 0,
              creditBase: origLines[0].debitBase,
              isRoundingAdjustment: true,
              reversedLineId: origLines[0].id,
            },
            {
              journalEntryId: rev.id,
              lineNumber: 2,
              accountId: origLines[1].accountId,
              debitAmount: origLines[1].creditAmount,
              debitBase: origLines[1].creditBase,
              reversedLineId: origLines[1].id,
            },
          ],
        });
        await tx.journalEntry.update({
          where: { id: rev.id },
          data: { status: 'POSTED', postedById: actorId, postedAt: new Date() },
        });
        await tx.journalEntry.update({ where: { id: orig.id }, data: { status: 'REVERSED' } });
      }),
    ).rejects.toThrow();
  });

  it('rejects a header currencyId mismatch on a reversal journal', async () => {
    const p2 = await prisma.accountingPeriod.findUniqueOrThrow({ where: { id: periodOpen2Id } });
    const { je: orig, lines: origLines } = await postValidJournal();

    await expect(
      prisma.$transaction(async (tx) => {
        const rev = await tx.journalEntry.create({
          data: {
            entryNumber: nextEntryNo(),
            entryDate: p2.startDate,
            postingDate: p2.startDate,
            fiscalYearId: fyOpenId,
            accountingPeriodId: periodOpen2Id,
            sourceType: 'REVERSAL',
            reversedEntryId: orig.id,
            reversalReason: 'Currency mismatch',
            currencyId: fxCurrencyId,
            baseCurrencyId: orig.baseCurrencyId,
            exchangeRate: orig.exchangeRate,
            description: 'Currency mismatch',
            status: 'DRAFT',
            totalDebitBase: orig.totalCreditBase,
            totalCreditBase: orig.totalDebitBase,
            createdById: actorId,
          },
        });
        await tx.journalEntryLine.createMany({
          data: origLines.map((ol, idx) => ({
            journalEntryId: rev.id,
            lineNumber: idx + 1,
            accountId: ol.accountId,
            debitAmount: ol.creditAmount,
            creditAmount: ol.debitAmount,
            debitBase: ol.creditBase,
            creditBase: ol.debitBase,
            reversedLineId: ol.id,
          })),
        });
        await tx.journalEntry.update({
          where: { id: rev.id },
          data: { status: 'POSTED', postedById: actorId, postedAt: new Date() },
        });
        await tx.journalEntry.update({ where: { id: orig.id }, data: { status: 'REVERSED' } });
      }),
    ).rejects.toThrow();
  });

  it('rejects a header exchangeRate mismatch on a reversal journal', async () => {
    const p2 = await prisma.accountingPeriod.findUniqueOrThrow({ where: { id: periodOpen2Id } });
    const { je: orig, lines: origLines } = await postValidJournal({
      currencyId: fxCurrencyId,
      exchangeRate: '2.000000',
      amt: '10.000000',
      baseAmt: '20.000000',
    });

    await expect(
      prisma.$transaction(async (tx) => {
        const rev = await tx.journalEntry.create({
          data: {
            entryNumber: nextEntryNo(),
            entryDate: p2.startDate,
            postingDate: p2.startDate,
            fiscalYearId: fyOpenId,
            accountingPeriodId: periodOpen2Id,
            sourceType: 'REVERSAL',
            reversedEntryId: orig.id,
            reversalReason: 'Rate mismatch',
            currencyId: orig.currencyId,
            baseCurrencyId: orig.baseCurrencyId,
            exchangeRate: new Prisma.Decimal('3.000000'),
            description: 'Rate mismatch',
            status: 'DRAFT',
            totalDebitBase: orig.totalCreditBase,
            totalCreditBase: orig.totalDebitBase,
            createdById: actorId,
          },
        });
        await tx.journalEntryLine.createMany({
          data: origLines.map((ol, idx) => ({
            journalEntryId: rev.id,
            lineNumber: idx + 1,
            accountId: ol.accountId,
            debitAmount: ol.creditAmount,
            creditAmount: ol.debitAmount,
            debitBase: ol.creditBase,
            creditBase: ol.debitBase,
            reversedLineId: ol.id,
          })),
        });
        await tx.journalEntry.update({
          where: { id: rev.id },
          data: { status: 'POSTED', postedById: actorId, postedAt: new Date() },
        });
        await tx.journalEntry.update({ where: { id: orig.id }, data: { status: 'REVERSED' } });
      }),
    ).rejects.toThrow();
  });

  it('rejects reversing a REVERSAL journal (reversal chain prohibited)', async () => {
    const p2 = await prisma.accountingPeriod.findUniqueOrThrow({ where: { id: periodOpen2Id } });
    const { je: orig, lines: origLines } = await postValidJournal();

    const postedRev = await prisma.$transaction(async (tx) => {
      const rev = await tx.journalEntry.create({
        data: {
          entryNumber: nextEntryNo(),
          entryDate: p2.startDate,
          postingDate: p2.startDate,
          fiscalYearId: fyOpenId,
          accountingPeriodId: periodOpen2Id,
          sourceType: 'REVERSAL',
          reversedEntryId: orig.id,
          reversalReason: 'First reversal',
          currencyId: orig.currencyId,
          baseCurrencyId: orig.baseCurrencyId,
          exchangeRate: orig.exchangeRate,
          description: 'First reversal',
          status: 'DRAFT',
          totalDebitBase: orig.totalCreditBase,
          totalCreditBase: orig.totalDebitBase,
          createdById: actorId,
        },
      });
      await tx.journalEntryLine.createMany({
        data: origLines.map((ol, idx) => ({
          journalEntryId: rev.id,
          lineNumber: idx + 1,
          accountId: ol.accountId,
          debitAmount: ol.creditAmount,
          creditAmount: ol.debitAmount,
          debitBase: ol.creditBase,
          creditBase: ol.debitBase,
          reversedLineId: ol.id,
        })),
      });
      const posted = await tx.journalEntry.update({
        where: { id: rev.id },
        data: { status: 'POSTED', postedById: actorId, postedAt: new Date() },
      });
      await tx.journalEntry.update({ where: { id: orig.id }, data: { status: 'REVERSED' } });
      return posted;
    });

    const revLines = await prisma.journalEntryLine.findMany({
      where: { journalEntryId: postedRev.id },
    });

    await expect(
      prisma.$transaction(async (tx) => {
        const rev2 = await tx.journalEntry.create({
          data: {
            entryNumber: nextEntryNo(),
            entryDate: p2.startDate,
            postingDate: p2.startDate,
            fiscalYearId: fyOpenId,
            accountingPeriodId: periodOpen2Id,
            sourceType: 'REVERSAL',
            reversedEntryId: postedRev.id,
            reversalReason: 'Chained reversal',
            currencyId: postedRev.currencyId,
            baseCurrencyId: postedRev.baseCurrencyId,
            exchangeRate: postedRev.exchangeRate,
            description: 'Chained reversal',
            status: 'DRAFT',
            totalDebitBase: postedRev.totalCreditBase,
            totalCreditBase: postedRev.totalDebitBase,
            createdById: actorId,
          },
        });
        await tx.journalEntryLine.createMany({
          data: revLines.map((rl, idx) => ({
            journalEntryId: rev2.id,
            lineNumber: idx + 1,
            accountId: rl.accountId,
            debitAmount: rl.creditAmount,
            creditAmount: rl.debitAmount,
            debitBase: rl.creditBase,
            creditBase: rl.debitBase,
            reversedLineId: rl.id,
          })),
        });
        await tx.journalEntry.update({
          where: { id: rev2.id },
          data: { status: 'POSTED', postedById: actorId, postedAt: new Date() },
        });
        await tx.journalEntry.update({
          where: { id: postedRev.id },
          data: { status: 'REVERSED' },
        });
      }),
    ).rejects.toThrow();
  });

  it('rejects a self-reversal journal (reversedEntryId equals id)', async () => {
    const d = await openPeriodStart();
    const selfId = randomUUID();

    await expect(
      prisma.journalEntry.create({
        data: {
          id: selfId,
          entryDate: d,
          fiscalYearId: fyOpenId,
          accountingPeriodId: periodOpenId,
          sourceType: 'REVERSAL',
          reversedEntryId: selfId,
          reversalReason: 'Self reversal',
          currencyId: baseCurrencyId,
          baseCurrencyId,
          description: 'Self reversal',
          createdById: actorId,
        },
      }),
    ).rejects.toThrow();
  });

  it('accepts a valid positive rounding-adjustment line using configured fxGainLossAccountId and its exact reversal', async () => {
    const d = await openPeriodStart();
    const p2 = await prisma.accountingPeriod.findUniqueOrThrow({ where: { id: periodOpen2Id } });

    const { je: orig, lines: origLines } = await prisma.$transaction(async (tx) => {
      const je = await tx.journalEntry.create({
        data: {
          entryNumber: nextEntryNo(),
          entryDate: d,
          postingDate: d,
          fiscalYearId: fyOpenId,
          accountingPeriodId: periodOpenId,
          currencyId: fxCurrencyId,
          baseCurrencyId,
          exchangeRate: new Prisma.Decimal('1.000000'),
          description: 'Valid rounding adjustment',
          status: 'DRAFT',
          totalDebitBase: new Prisma.Decimal('100.010000'),
          totalCreditBase: new Prisma.Decimal('100.010000'),
          createdById: actorId,
        },
      });
      await tx.journalEntryLine.createMany({
        data: [
          {
            journalEntryId: je.id,
            lineNumber: 1,
            accountId: arAccountId,
            debitAmount: new Prisma.Decimal('100.000000'),
            debitBase: new Prisma.Decimal('100.010000'),
          },
          {
            journalEntryId: je.id,
            lineNumber: 2,
            accountId: apAccountId,
            creditAmount: new Prisma.Decimal('100.000000'),
            creditBase: new Prisma.Decimal('100.000000'),
          },
          {
            journalEntryId: je.id,
            lineNumber: 3,
            accountId: fxAccountId,
            isRoundingAdjustment: true,
            creditAmount: new Prisma.Decimal('0.000000'),
            creditBase: new Prisma.Decimal('0.010000'),
          },
        ],
      });
      const posted = await tx.journalEntry.update({
        where: { id: je.id },
        data: { status: 'POSTED', postedById: actorId, postedAt: new Date() },
      });
      const lines = await tx.journalEntryLine.findMany({
        where: { journalEntryId: je.id },
        orderBy: { lineNumber: 'asc' },
      });
      return { je: posted, lines };
    });

    expect(orig.status).toBe('POSTED');
    expect(origLines[2].isRoundingAdjustment).toBe(true);

    const rev = await prisma.$transaction(async (tx) => {
      const revJe = await tx.journalEntry.create({
        data: {
          entryNumber: nextEntryNo(),
          entryDate: p2.startDate,
          postingDate: p2.startDate,
          fiscalYearId: fyOpenId,
          accountingPeriodId: periodOpen2Id,
          sourceType: 'REVERSAL',
          reversedEntryId: orig.id,
          reversalReason: 'Reverse rounding entry',
          currencyId: orig.currencyId,
          baseCurrencyId: orig.baseCurrencyId,
          exchangeRate: orig.exchangeRate,
          description: 'Reverse rounding entry',
          status: 'DRAFT',
          totalDebitBase: orig.totalCreditBase,
          totalCreditBase: orig.totalDebitBase,
          createdById: actorId,
        },
      });
      await tx.journalEntryLine.createMany({
        data: origLines.map((ol, idx) => ({
          journalEntryId: revJe.id,
          lineNumber: idx + 1,
          accountId: ol.accountId,
          debitAmount: ol.creditAmount,
          creditAmount: ol.debitAmount,
          debitBase: ol.creditBase,
          creditBase: ol.debitBase,
          isRoundingAdjustment: ol.isRoundingAdjustment,
          reversedLineId: ol.id,
        })),
      });
      const postedRev = await tx.journalEntry.update({
        where: { id: revJe.id },
        data: { status: 'POSTED', postedById: actorId, postedAt: new Date() },
      });
      await tx.journalEntry.update({ where: { id: orig.id }, data: { status: 'REVERSED' } });
      return postedRev;
    });
    expect(rev.status).toBe('POSTED');
  });

  it('serializes concurrent zero-base line INSERT against concurrent posting via FOR SHARE and rejects with 23514', async () => {
    const d = await openPeriodStart();
    const draft = await prisma.journalEntry.create({
      data: {
        entryNumber: nextEntryNo(),
        entryDate: d,
        postingDate: d,
        fiscalYearId: fyOpenId,
        accountingPeriodId: periodOpenId,
        currencyId: fxCurrencyId,
        baseCurrencyId,
        exchangeRate: new Prisma.Decimal('0.000040'),
        description: 'Concurrent INSERT vs POST race test',
        status: 'DRAFT',
        totalDebitBase: new Prisma.Decimal('0.000000'),
        totalCreditBase: new Prisma.Decimal('0.000000'),
        createdById: actorId,
      },
    });

    const prismaA = new PrismaClient({ datasources: { db: { url: testDbUrl } } });
    const prismaB = new PrismaClient({ datasources: { db: { url: testDbUrl } } });
    await Promise.all([prismaA.$connect(), prismaB.$connect()]);

    let releaseA: () => void = () => {};
    const latchA = new Promise<void>((resolve) => {
      releaseA = resolve;
    });
    let markAReady: () => void = () => {};
    const aReady = new Promise<void>((resolve) => {
      markAReady = resolve;
    });

    let pidA = 0;

    try {
      const txAPromise = prismaA.$transaction(
        async (txA) => {
          await txA.$executeRawUnsafe(`SET LOCAL application_name = 'gl_race_tx_a'`);
          const [pidRow] = await txA.$queryRawUnsafe<Array<{ pid: number }>>(
            `SELECT pg_backend_pid() AS pid`,
          );
          pidA = pidRow.pid;

          await txA.$queryRaw`
            SELECT id FROM journal_entries WHERE id = ${draft.id}::uuid FOR UPDATE
          `;

          await txA.journalEntryLine.createMany({
            data: [
              {
                journalEntryId: draft.id,
                lineNumber: 1,
                accountId: arAccountId,
                debitAmount: new Prisma.Decimal('10.000000'),
                debitBase: new Prisma.Decimal('0.000000'),
              },
              {
                journalEntryId: draft.id,
                lineNumber: 2,
                accountId: apAccountId,
                creditAmount: new Prisma.Decimal('10.000000'),
                creditBase: new Prisma.Decimal('0.000000'),
              },
            ],
          });

          await txA.journalEntry.update({
            where: { id: draft.id },
            data: {
              status: 'POSTED',
              postedById: actorId,
              postedAt: new Date(),
            },
          });

          markAReady();
          await latchA;
        },
        { timeout: 15000 },
      );

      await aReady;

      const txBPromise = prismaB
        .$transaction(
          async (txB) => {
            await txB.$executeRawUnsafe(`SET LOCAL application_name = 'gl_race_tx_b'`);
            await txB.journalEntryLine.createMany({
              data: [
                {
                  journalEntryId: draft.id,
                  lineNumber: 3,
                  accountId: arAccountId,
                  debitAmount: new Prisma.Decimal('0.010000'),
                  debitBase: new Prisma.Decimal('0.000000'),
                },
                {
                  journalEntryId: draft.id,
                  lineNumber: 4,
                  accountId: apAccountId,
                  creditAmount: new Prisma.Decimal('0.010000'),
                  creditBase: new Prisma.Decimal('0.000000'),
                },
              ],
            });
          },
          { timeout: 15000 },
        )
        .then(
          () => ({ ok: true as const }),
          (err: unknown) => ({ ok: false as const, err }),
        );

      // Verify via pg_stat_activity & pg_blocking_pids that Transaction B is blocked by Transaction A
      let blockedByA = false;
      for (let attempt = 0; attempt < 50; attempt += 1) {
        const rows = await prisma.$queryRawUnsafe<
          Array<{ pid: number; blocking_pids: number[] }>
        >(
          `SELECT pid, pg_blocking_pids(pid) AS blocking_pids
           FROM pg_stat_activity
           WHERE application_name = 'gl_race_tx_b'`,
        );
        if (rows.some((r) => r.blocking_pids.includes(pidA))) {
          blockedByA = true;
          break;
        }
        await new Promise((r) => setTimeout(r, 20));
      }
      expect(blockedByA).toBe(true);

      // Release Transaction A so it commits POSTED, unblocking Transaction B
      releaseA();
      await txAPromise;

      const bResult = await txBPromise;
      expect(bResult.ok).toBe(false);
      if (!bResult.ok) {
        const msg = bResult.err instanceof Error ? bResult.err.message : String(bResult.err);
        expect(msg).toContain('23514');
      }

      const persisted = await prisma.journalEntry.findUniqueOrThrow({ where: { id: draft.id } });
      expect(persisted.status).toBe('POSTED');
      expect(await prisma.journalEntryLine.count({ where: { journalEntryId: draft.id } })).toBe(2);

      // Normal DRAFT -> lines -> POSTED transaction still succeeds
      const normal = await postValidJournal();
      expect(normal.je.status).toBe('POSTED');
    } finally {
      releaseA();
      await Promise.allSettled([prismaA.$disconnect(), prismaB.$disconnect()]);
    }
  });
});
