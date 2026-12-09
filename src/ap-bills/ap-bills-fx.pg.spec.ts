import { ForbiddenException, UnprocessableEntityException } from '@nestjs/common';
import { AccountType, Prisma, PrismaClient } from '@prisma/client';
import { ApprovalWorkflowPolicyService } from '../approvals/approval-workflow-policy.service.js';
import { ApprovalsService } from '../approvals/approvals.service.js';
import type { PrismaService } from '../database/prisma.service.js';
import { ExchangeRatesService } from '../exchange-rates/exchange-rates.service.js';
import { JournalsService } from '../journals/journals.service.js';
import { ApBillsService } from './ap-bills.service.js';

const testDbUrl =
  process.env.DATABASE_URL ??
  'postgresql://postgres:Maadhuas%4030@localhost:5432/freight_forwarding_erp_test?schema=public';

describe('ApBills Automatic FX Rate & Controlled Override (PostgreSQL)', () => {
  const runSuffix = Date.now().toString(36).toUpperCase();

  let prisma: PrismaClient;
  let service: ApBillsService;
  let exchangeRatesService: ExchangeRatesService;

  let regularUserId: string;
  let financeUserId: string;
  let roleId: string;
  let permId: string;
  let createdPerm = false;

  let baseCurrencyId: string;
  let inrCurrencyId: string;
  let usdCurrencyId: string;
  let missingRateCurrencyId: string;
  let vendorId: string;
  let expenseAccountId: string;
  let apControlAccountId: string;
  let fxGainLossAccountId: string;
  let accountingConfigId: string;
  let prevBaseCurrencyId: string | null = null;
  let createdConfig = false;

  const createdBillIds: string[] = [];
  const createdRateIds: string[] = [];

  beforeAll(async () => {
    prisma = new PrismaClient({ datasources: { db: { url: testDbUrl } } });
    await prisma.$connect();

    const [dbRow] = await prisma.$queryRawUnsafe<Array<{ db: string }>>(
      'SELECT current_database() AS db',
    );
    if (dbRow?.db !== 'freight_forwarding_erp_test') {
      throw new Error(`Refusing to run PG tests against "${dbRow?.db}"`);
    }

    exchangeRatesService = new ExchangeRatesService(
      prisma as unknown as PrismaService,
    );
    const workflowPolicy = new ApprovalWorkflowPolicyService(
      prisma as unknown as PrismaService,
    );
    const journalsService = new JournalsService(
      prisma as unknown as PrismaService,
      workflowPolicy,
    );
    service = new ApBillsService(
      prisma as unknown as PrismaService,
      {} as ApprovalsService,
      journalsService,
      workflowPolicy,
      exchangeRatesService,
    );

    regularUserId = (
      await prisma.user.create({
        data: {
          email: `apfx-reg-${runSuffix.toLowerCase()}@test.local`,
          passwordHash: 'test-hash',
          name: 'AP FX Regular User',
        },
      })
    ).id;

    financeUserId = (
      await prisma.user.create({
        data: {
          email: `apfx-fin-${runSuffix.toLowerCase()}@test.local`,
          passwordHash: 'test-hash',
          name: 'AP FX Finance User',
        },
      })
    ).id;

    let perm = await prisma.permission.findUnique({
      where: { name: 'ap_bills.override_fx' },
    });
    if (!perm) {
      perm = await prisma.permission.create({
        data: {
          name: 'ap_bills.override_fx',
          description: 'Override automatic FX rate on vendor bills',
        },
      });
      createdPerm = true;
    }
    permId = perm.id;

    const role = await prisma.role.create({
      data: {
        name: `FX_FIN_${runSuffix}`,
        description: 'Temp FX override test role',
      },
    });
    roleId = role.id;
    await prisma.rolePermission.create({
      data: { roleId, permissionId: permId },
    });
    await prisma.userRole.create({
      data: { userId: financeUserId, roleId },
    });

    let kwd = await prisma.currency.findFirst({
      where: { isBase: true, isActive: true },
    });
    if (!kwd) {
      kwd = await prisma.currency.create({
        data: {
          code: `K${runSuffix.slice(0, 3)}`,
          name: `Base KWD ${runSuffix}`,
          decimalPlaces: 3,
          isBase: true,
        },
      });
    }
    baseCurrencyId = kwd.id;

    inrCurrencyId = (
      await prisma.currency.create({
        data: {
          code: `N${runSuffix.slice(0, 4)}`,
          name: `INR ${runSuffix}`,
          decimalPlaces: 2,
        },
      })
    ).id;
    usdCurrencyId = (
      await prisma.currency.create({
        data: {
          code: `D${runSuffix.slice(0, 4)}`,
          name: `USD ${runSuffix}`,
          decimalPlaces: 2,
        },
      })
    ).id;
    missingRateCurrencyId = (
      await prisma.currency.create({
        data: {
          code: `M${runSuffix.slice(0, 4)}`,
          name: `MissingRate ${runSuffix}`,
          decimalPlaces: 2,
        },
      })
    ).id;

    const makeCoa = (suffix: string, accountType: AccountType) =>
      prisma.chartOfAccount.create({
        data: {
          accountCode: `APFX-${runSuffix}-${suffix}`,
          name: `APFX ${suffix}`,
          accountType,
          isPosting: true,
          isActive: true,
        },
      });

    expenseAccountId = (await makeCoa('EXP', AccountType.EXPENSE)).id;
    apControlAccountId = (await makeCoa('APC', AccountType.LIABILITY)).id;
    fxGainLossAccountId = (await makeCoa('FXG', AccountType.EXPENSE)).id;

    const activeCfg = await prisma.accountingConfig.findFirst({
      where: { isActive: true },
    });
    if (activeCfg) {
      accountingConfigId = activeCfg.id;
      prevBaseCurrencyId = activeCfg.baseCurrencyId;
      if (activeCfg.baseCurrencyId !== baseCurrencyId) {
        await prisma.accountingConfig.update({
          where: { id: activeCfg.id },
          data: { baseCurrencyId },
        });
      }
    } else {
      const cfg = await prisma.accountingConfig.create({
        data: {
          baseCurrencyId,
          apControlAccountId,
          fxGainLossAccountId,
          isActive: true,
        },
      });
      accountingConfigId = cfg.id;
      createdConfig = true;
    }

    vendorId = (
      await prisma.vendor.create({
        data: {
          code: `VFX-${runSuffix}`,
          name: `FX Vendor ${runSuffix}`,
          defaultCurrencyId: inrCurrencyId,
          isActive: true,
        },
      })
    ).id;

    const r1 = await exchangeRatesService.createExchangeRate(
      {
        fromCurrencyId: inrCurrencyId,
        toCurrencyId: baseCurrencyId,
        rate: '0.003500',
        effectiveFrom: '2026-11-01T00:00:00.000Z',
        effectiveTo: '2026-12-01T00:00:00.000Z',
        source: 'CBK',
      },
      financeUserId,
    );
    const r2 = await exchangeRatesService.createExchangeRate(
      {
        fromCurrencyId: inrCurrencyId,
        toCurrencyId: baseCurrencyId,
        rate: '0.003600',
        effectiveFrom: '2026-12-01T00:00:00.000Z',
        source: 'CBK',
      },
      financeUserId,
    );
    const r3 = await exchangeRatesService.createExchangeRate(
      {
        fromCurrencyId: usdCurrencyId,
        toCurrencyId: baseCurrencyId,
        rate: '0.307500',
        effectiveFrom: '2026-12-01T00:00:00.000Z',
        source: 'CBK',
      },
      financeUserId,
    );
    createdRateIds.push(r1.id, r2.id, r3.id);
  });

  afterAll(async () => {
    try {
      if (createdBillIds.length > 0) {
        await prisma.apBillLine.deleteMany({
          where: { billId: { in: createdBillIds } },
        });
        await prisma.apBill.deleteMany({
          where: { id: { in: createdBillIds } },
        });
      }
      if (createdRateIds.length > 0) {
        await prisma.exchangeRate.deleteMany({
          where: { id: { in: createdRateIds } },
        });
      }
      if (vendorId) {
        await prisma.vendor.deleteMany({ where: { id: vendorId } });
      }
      if (createdConfig && accountingConfigId) {
        await prisma.accountingConfig.deleteMany({
          where: { id: accountingConfigId },
        });
      } else if (prevBaseCurrencyId && accountingConfigId) {
        await prisma.accountingConfig.update({
          where: { id: accountingConfigId },
          data: { baseCurrencyId: prevBaseCurrencyId },
        });
      }
      await prisma.chartOfAccount.deleteMany({
        where: {
          id: { in: [expenseAccountId, apControlAccountId, fxGainLossAccountId] },
        },
      });
      await prisma.currency.deleteMany({
        where: {
          id: { in: [inrCurrencyId, usdCurrencyId, missingRateCurrencyId] },
        },
      });
      await prisma.auditLog.deleteMany({
        where: { userId: { in: [regularUserId, financeUserId] } },
      });
      await prisma.userRole.deleteMany({ where: { roleId } });
      await prisma.rolePermission.deleteMany({ where: { roleId } });
      await prisma.role.deleteMany({ where: { id: roleId } });
      if (createdPerm && permId) {
        await prisma.permission.deleteMany({ where: { id: permId } });
      }
      await prisma.user.deleteMany({
        where: { id: { in: [regularUserId, financeUserId] } },
      });
    } finally {
      await prisma.$disconnect();
    }
  });

  it('auto-populates INR and USD rates by invoiceDate and enforces historical rate stability', async () => {
    // Historical November invoice -> gets 0.003500
    const novBill = await service.createDraft(
      {
        vendorId,
        vendorInvoiceNumber: `INV-NOV-${runSuffix}`,
        invoiceDate: '2026-11-15',
        currencyId: inrCurrencyId,
        lines: [
          {
            expenseAccountId,
            description: 'Nov Freight',
            quantity: '1',
            unitPrice: '10000',
          },
        ],
      },
      regularUserId,
    );
    createdBillIds.push(novBill.id);
    expect(new Prisma.Decimal(novBill.exchangeRate).toFixed(6)).toBe('0.003500');
    expect(novBill.fxRateSource).toBe('EXCHANGE_RATE_MASTER');

    // December invoice -> gets 0.003600 (10,000 * 0.0036 = 36)
    const decBill = await service.createDraft(
      {
        vendorId,
        vendorInvoiceNumber: `INV-DEC-${runSuffix}`,
        invoiceDate: '2026-12-09',
        currencyId: inrCurrencyId,
        lines: [
          {
            expenseAccountId,
            description: 'Dec Freight',
            quantity: '1',
            unitPrice: '10000',
          },
        ],
      },
      regularUserId,
    );
    createdBillIds.push(decBill.id);
    expect(new Prisma.Decimal(decBill.exchangeRate).toFixed(6)).toBe('0.003600');
    expect(Number(decBill.totalBase)).toBeCloseTo(36, 3);

    // USD invoice -> gets 0.307500
    const usdBill = await service.createDraft(
      {
        vendorId,
        vendorInvoiceNumber: `INV-USD-${runSuffix}`,
        invoiceDate: '2026-12-09',
        currencyId: usdCurrencyId,
        lines: [
          {
            expenseAccountId,
            description: 'USD Freight',
            quantity: '1',
            unitPrice: '100',
          },
        ],
      },
      regularUserId,
    );
    createdBillIds.push(usdBill.id);
    expect(new Prisma.Decimal(usdBill.exchangeRate).toFixed(6)).toBe('0.307500');

    // Update Exchange Rates master later (close Dec 1 rate at Dec 10, add Dec 10 rate) -> existing bills remain untouched
    await exchangeRatesService.updateExchangeRate(
      createdRateIds[1],
      { effectiveTo: '2026-12-10T00:00:00.000Z' },
      financeUserId,
    );
    const newerRate = await exchangeRatesService.createExchangeRate(
      {
        fromCurrencyId: inrCurrencyId,
        toCurrencyId: baseCurrencyId,
        rate: '0.004200',
        effectiveFrom: '2026-12-10T00:00:00.000Z',
        source: 'CBK',
      },
      financeUserId,
    );
    createdRateIds.push(newerRate.id);

    const reloadedDec = await service.getBillById(decBill.id);
    expect(new Prisma.Decimal(reloadedDec.exchangeRate).toFixed(6)).toBe('0.003600');
    expect(Number(reloadedDec.totalBase)).toBeCloseTo(36, 3);
  });

  it('rejects missing exchange rate, enforces ap_bills.override_fx, and audits override', async () => {
    await expect(
      service.createDraft(
        {
          vendorId,
          vendorInvoiceNumber: `INV-MISS-${runSuffix}`,
          invoiceDate: '2026-12-09',
          currencyId: missingRateCurrencyId,
          lines: [
            {
              expenseAccountId,
              description: 'Missing rate',
              quantity: '1',
              unitPrice: '100',
            },
          ],
        },
        regularUserId,
      ),
    ).rejects.toThrow(UnprocessableEntityException);

    // Unauthorized override rejected
    await expect(
      service.createDraft(
        {
          vendorId,
          vendorInvoiceNumber: `INV-NOAUTH-${runSuffix}`,
          invoiceDate: '2026-12-09',
          currencyId: usdCurrencyId,
          exchangeRate: '0.310000',
          fxOverrideReason: 'Unauthorized attempt',
          lines: [
            {
              expenseAccountId,
              description: 'USD',
              quantity: '1',
              unitPrice: '100',
            },
          ],
        },
        regularUserId,
      ),
    ).rejects.toThrow(ForbiddenException);

    // Authorized Finance override succeeds & logs AP_BILL_FX_OVERRIDDEN
    const overridden = await service.createDraft(
      {
        vendorId,
        vendorInvoiceNumber: `INV-OVR-${runSuffix}`,
        invoiceDate: '2026-12-09',
        currencyId: usdCurrencyId,
        exchangeRate: '0.310000',
        fxOverrideReason: 'Bank forward contract rate',
        lines: [
          {
            expenseAccountId,
            description: 'USD',
            quantity: '1',
            unitPrice: '100',
          },
        ],
      },
      financeUserId,
    );
    createdBillIds.push(overridden.id);

    expect(overridden.fxRateSource).toBe('MANUAL_OVERRIDE');
    expect(new Prisma.Decimal(overridden.fxOriginalMasterRate!).toFixed(6)).toBe('0.307500');
    expect(new Prisma.Decimal(overridden.exchangeRate).toFixed(6)).toBe('0.310000');
    expect(overridden.fxOverrideReason).toBe('Bank forward contract rate');
    expect(overridden.fxOverriddenById).toBe(financeUserId);

    const audit = await prisma.auditLog.findFirst({
      where: {
        userId: financeUserId,
        module: 'AP_BILLS',
        action: 'AP_BILL_FX_OVERRIDDEN',
      },
      orderBy: { createdAt: 'desc' },
    });
    expect(audit).not.toBeNull();
    const desc = JSON.parse(audit!.description);
    expect(desc.apBillId).toBe(overridden.id);
    expect(desc.originalMasterRate).toBe('0.307500');
    expect(desc.overriddenRate).toBe('0.310000');
    expect(desc.reason).toBe('Bank forward contract rate');
  });
});
