import { BadRequestException, ForbiddenException } from '@nestjs/common';
import {
  AccountType,
  ArInvoiceStatus,
  JobBudgetLineApprovalStatus,
  Prisma,
} from '@prisma/client';
import { vi } from 'vitest';
import type { PrismaService } from '../database/prisma.service.js';
import { ArInvoicesService } from './ar-invoices.service.js';

describe('ArInvoicesService', () => {
  const invoiceId = '11111111-1111-4111-8111-111111111111';
  const creatorId = '22222222-2222-4222-8222-222222222222';
  const approverId = '33333333-3333-4333-8333-333333333333';

  let service: ArInvoicesService;
  let prismaMock: {
    job: { findUnique: ReturnType<typeof vi.fn> };
    $transaction: ReturnType<typeof vi.fn>;
  };
  let txMock: {
    $executeRaw: ReturnType<typeof vi.fn>;
    accountingConfig: { findFirst: ReturnType<typeof vi.fn> };
    customer: { findUnique: ReturnType<typeof vi.fn> };
    job: { findUnique: ReturnType<typeof vi.fn> };
    user: { findUnique: ReturnType<typeof vi.fn> };
    chartOfAccount: { findMany: ReturnType<typeof vi.fn> };
    chargeCode: { findMany: ReturnType<typeof vi.fn> };
    taxType: { findMany: ReturnType<typeof vi.fn> };
    currency: { findMany: ReturnType<typeof vi.fn>; findUnique: ReturnType<typeof vi.fn> };
    arInvoice: {
      findUnique: ReturnType<typeof vi.fn>;
      create: ReturnType<typeof vi.fn>;
      update: ReturnType<typeof vi.fn>;
    };
    auditLog: { create: ReturnType<typeof vi.fn> };
  };

  beforeEach(() => {
    txMock = {
      $executeRaw: vi.fn().mockResolvedValue(1),
      accountingConfig: {
        findFirst: vi.fn().mockResolvedValue({
          id: 'cfg-1',
          baseCurrencyId: 'curr-kwd',
          arControlAccountId: 'acc-ar',
        }),
      },
      customer: {
        findUnique: vi.fn().mockResolvedValue({
          id: 'cust-1',
          name: 'varsha customer',
          paymentTermsDays: 30,
        }),
      },
      job: {
        findUnique: vi.fn().mockResolvedValue({
          id: 'job-1',
          customerId: 'cust-1',
          isReadOnly: false,
          closureStatus: 'OPEN',
        }),
      },
      user: {
        findUnique: vi.fn().mockResolvedValue({
          isActive: true,
          userRoles: [{ role: { name: 'Accounts Receivable Officer' } }],
        }),
      },
      chartOfAccount: {
        findMany: vi.fn().mockResolvedValue([
          {
            id: 'rev-4010',
            accountCode: '4010',
            accountType: AccountType.REVENUE,
            isActive: true,
            isPosting: true,
          },
        ]),
      },
      chargeCode: {
        findMany: vi.fn().mockResolvedValue([
          {
            id: 'cc-doc',
            code: 'DOC',
            isActive: true,
            revenueAccount: {
              id: 'rev-4010',
              accountCode: '4010',
              accountType: AccountType.REVENUE,
              isActive: true,
              isPosting: true,
            },
          },
        ]),
      },
      taxType: {
        findMany: vi.fn().mockResolvedValue([]),
      },
      currency: {
        findMany: vi.fn().mockResolvedValue([
          { id: 'curr-inr', code: 'INR', decimalPlaces: 2, isActive: true },
          { id: 'curr-kwd', code: 'KWD', decimalPlaces: 3, isActive: true },
        ]),
        findUnique: vi.fn().mockResolvedValue({
          id: 'curr-kwd',
          code: 'KWD',
          decimalPlaces: 3,
          isActive: true,
        }),
      },
      arInvoice: {
        findUnique: vi.fn(),
        create: vi.fn().mockImplementation(async ({ data }) => ({
          id: invoiceId,
          ...data,
        })),
        update: vi.fn().mockImplementation(async ({ data }) => ({
          id: invoiceId,
          status: data.status,
        })),
      },
      auditLog: { create: vi.fn().mockResolvedValue({}) },
    };

    prismaMock = {
      job: { findUnique: vi.fn() },
      $transaction: vi.fn(async (cb: (tx: typeof txMock) => unknown) => cb(txMock)),
    };

    service = new ArInvoicesService(prismaMock as unknown as PrismaService);
  });

  it('allows creator/submitter as well as another authorised approver to approveInvoice', async () => {
    txMock.arInvoice.findUnique.mockResolvedValueOnce({
      id: invoiceId,
      invoiceNumber: 'INV-202612-000001',
      status: ArInvoiceStatus.PENDING_APPROVAL,
      createdById: creatorId,
      submittedById: creatorId,
    });

    const selfApproved = await service.approveInvoice(invoiceId, creatorId);
    expect(selfApproved.status).toBe(ArInvoiceStatus.APPROVED);

    txMock.arInvoice.findUnique.mockResolvedValueOnce({
      id: invoiceId,
      invoiceNumber: 'INV-202612-000001',
      status: ArInvoiceStatus.PENDING_APPROVAL,
      createdById: creatorId,
      submittedById: creatorId,
    });

    const approved = await service.approveInvoice(invoiceId, approverId);
    expect(approved.status).toBe(ArInvoiceStatus.APPROVED);
  });

  describe('getJobBillableCharges (Job Budget Eligibility)', () => {
    it('queries only active (deletedAt: null) and APPROVED budget lines and returns empty array without budgetRevenueTotal fallback', async () => {
      prismaMock.job.findUnique.mockResolvedValueOnce({
        id: 'job-1',
        jobNo: 'JOB-202612-00003',
        customerId: 'cust-1',
        customer: { id: 'cust-1', name: 'varsha customer', paymentTermsDays: 30 },
        currencyId: 'curr-inr',
        currency: { id: 'curr-inr', code: 'INR' },
        budgetRevenueTotal: '5000',
        budgetLines: [],
      });

      const emptyRes = await service.getJobBillableCharges('job-1');
      expect(prismaMock.job.findUnique).toHaveBeenCalledWith(
        expect.objectContaining({
          where: { id: 'job-1' },
          include: expect.objectContaining({
            budgetLines: expect.objectContaining({
              where: {
                deletedAt: null,
                approvalStatus: JobBudgetLineApprovalStatus.APPROVED,
                budgetRevenue: { gt: new Prisma.Decimal(0) },
              },
            }),
          }),
        }),
      );
      expect(emptyRes.charges).toEqual([]);

      prismaMock.job.findUnique.mockResolvedValueOnce({
        id: 'job-1',
        jobNo: 'JOB-202612-00003',
        customerId: 'cust-1',
        customer: { id: 'cust-1', name: 'varsha customer', paymentTermsDays: 30 },
        currencyId: 'curr-inr',
        currency: { id: 'curr-inr', code: 'INR' },
        budgetRevenueTotal: '1000',
        budgetLines: [
          {
            chargeCodeId: 'cc-doc',
            budgetRevenue: '1000',
            chargeCode: {
              id: 'cc-doc',
              code: 'DOC',
              name: 'documentation',
              revenueAccountId: 'rev-4010',
            },
          },
        ],
      });

      const res = await service.getJobBillableCharges('job-1');
      expect(res.charges).toHaveLength(1);
      expect(res.charges[0]).toMatchObject({
        chargeCodeId: 'cc-doc',
        chargeCode: 'DOC',
        revenueAccountId: 'rev-4010',
        unitPrice: '1000',
      });
    });

    it('exposes quotationCarrierCharges and exchangeRateSnapshot as read-only reference metadata without adding to charges[]', async () => {
      prismaMock.job.findUnique.mockResolvedValueOnce({
        id: 'job-2',
        jobNo: 'JOB-202612-00058',
        customerId: 'cust-1',
        customer: { id: 'cust-1', name: 'varsha suresh', paymentTermsDays: 30 },
        currencyId: 'curr-inr',
        currency: { id: 'curr-inr', code: 'INR' },
        exchangeRateSnapshot: '0.332223',
        quotationCarrierCharges: '2000.0000',
        budgetRevenueTotal: '0',
        budgetLines: [],
      });

      const withRef = await service.getJobBillableCharges('job-2');
      expect(withRef.quotationCarrierCharges).toBe('2000.0000');
      expect(withRef.exchangeRateSnapshot).toBe('0.332223');
      expect(withRef.currencyCode).toBe('INR');
      expect(withRef.charges).toEqual([]);

      prismaMock.job.findUnique.mockResolvedValueOnce({
        id: 'job-3',
        jobNo: 'JOB-202612-00059',
        customerId: 'cust-1',
        customer: { id: 'cust-1', name: 'varsha suresh', paymentTermsDays: 30 },
        currencyId: 'curr-inr',
        currency: { id: 'curr-inr', code: 'INR' },
        exchangeRateSnapshot: '0.332223',
        quotationCarrierCharges: null,
        budgetRevenueTotal: '0',
        budgetLines: [],
      });

      const withoutRef = await service.getJobBillableCharges('job-3');
      expect(withoutRef.quotationCarrierCharges).toBeNull();
      expect(withoutRef.charges).toEqual([]);
    });

    it('includes only active, APPROVED, positive-revenue lines and excludes zero, negative, draft, and deleted lines', async () => {
      const candidateLines = [
        {
          chargeCodeId: 'cc-frt-rev',
          budgetRevenue: new Prisma.Decimal('1000'),
          approvalStatus: JobBudgetLineApprovalStatus.APPROVED,
          deletedAt: null,
          chargeCode: {
            id: 'cc-frt-rev',
            code: 'FRT',
            name: 'Freight',
            revenueAccountId: 'rev-7000',
          },
        },
        {
          chargeCodeId: 'cc-frt-cost',
          budgetRevenue: new Prisma.Decimal('0'),
          approvalStatus: JobBudgetLineApprovalStatus.APPROVED,
          deletedAt: null,
          chargeCode: {
            id: 'cc-frt-cost',
            code: 'FRT',
            name: 'Freight',
            revenueAccountId: 'rev-7000',
          },
        },
        {
          chargeCodeId: 'cc-doc-neg',
          budgetRevenue: new Prisma.Decimal('-100'),
          approvalStatus: JobBudgetLineApprovalStatus.APPROVED,
          deletedAt: null,
          chargeCode: {
            id: 'cc-doc-neg',
            code: 'DOC',
            name: 'Documentation',
            revenueAccountId: 'rev-4010',
          },
        },
        {
          chargeCodeId: 'cc-hnd-draft',
          budgetRevenue: new Prisma.Decimal('500'),
          approvalStatus: JobBudgetLineApprovalStatus.DRAFT,
          deletedAt: null,
          chargeCode: {
            id: 'cc-hnd-draft',
            code: 'HND',
            name: 'Handling',
            revenueAccountId: 'rev-4020',
          },
        },
        {
          chargeCodeId: 'cc-doc-del',
          budgetRevenue: new Prisma.Decimal('500'),
          approvalStatus: JobBudgetLineApprovalStatus.APPROVED,
          deletedAt: new Date('2026-12-22T10:00:00Z'),
          chargeCode: {
            id: 'cc-doc-del',
            code: 'DOC',
            name: 'Documentation',
            revenueAccountId: 'rev-4010',
          },
        },
      ];

      prismaMock.job.findUnique.mockImplementationOnce(
        (args: {
          include: {
            budgetLines: {
              where: {
                deletedAt: null;
                approvalStatus: JobBudgetLineApprovalStatus;
                budgetRevenue: { gt: Prisma.Decimal };
              };
            };
          };
        }) => {
          const w = args.include.budgetLines.where;
          const filtered = candidateLines.filter(
            (line) =>
              line.deletedAt === w.deletedAt &&
              line.approvalStatus === w.approvalStatus &&
              line.budgetRevenue.gt(w.budgetRevenue.gt),
          );
          return Promise.resolve({
            id: 'job-filter',
            jobNo: 'JOB-202612-00060',
            customerId: 'cust-1',
            customer: { id: 'cust-1', name: 'varsha suresh', paymentTermsDays: 30 },
            currencyId: 'curr-inr',
            currency: { id: 'curr-inr', code: 'INR' },
            exchangeRateSnapshot: new Prisma.Decimal('0.332223'),
            quotationCarrierCharges: new Prisma.Decimal('2000'),
            budgetLines: filtered,
          });
        },
      );

      const res = await service.getJobBillableCharges('job-filter');
      expect(res.quotationCarrierCharges).toBe('2000');
      expect(res.charges).toEqual([
        {
          chargeCodeId: 'cc-frt-rev',
          chargeCode: 'FRT',
          description: 'Freight',
          revenueAccountId: 'rev-7000',
          quantity: '1',
          unitPrice: '1000',
        },
      ]);
    });
  });

  describe('createDraft (Revenue GL, Reference Validation & Sales Restriction)', () => {
    const validDto = {
      customerId: 'cust-1',
      jobId: 'job-1',
      currencyId: 'curr-inr',
      exchangeRate: '0.003352',
      invoiceDate: '2026-12-18',
      lines: [
        {
          chargeCodeId: 'cc-doc',
          revenueAccountId: 'rev-4010',
          description: 'documentation',
          quantity: '1',
          unitPrice: '1000',
        },
      ],
    };

    it('rejects missing, nonexistent, inactive, non-postable, and non-REVENUE accounts', async () => {
      // Missing revenueAccountId
      await expect(
        service.createDraft(
          {
            ...validDto,
            lines: [{ ...validDto.lines[0], revenueAccountId: '' }],
          },
          creatorId,
          ['Accounts Receivable Officer'],
        ),
      ).rejects.toThrow(BadRequestException);

      // Nonexistent account
      txMock.chartOfAccount.findMany.mockResolvedValueOnce([]);
      await expect(
        service.createDraft(validDto, creatorId, ['Accounts Receivable Officer']),
      ).rejects.toThrow(BadRequestException);

      // Inactive account
      txMock.chartOfAccount.findMany.mockResolvedValueOnce([
        {
          id: 'rev-4010',
          accountCode: '4010',
          accountType: AccountType.REVENUE,
          isActive: false,
          isPosting: true,
        },
      ]);
      await expect(
        service.createDraft(validDto, creatorId, ['Accounts Receivable Officer']),
      ).rejects.toThrow(BadRequestException);

      // Non-postable account
      txMock.chartOfAccount.findMany.mockResolvedValueOnce([
        {
          id: 'rev-4010',
          accountCode: '4010',
          accountType: AccountType.REVENUE,
          isActive: true,
          isPosting: false,
        },
      ]);
      await expect(
        service.createDraft(validDto, creatorId, ['Accounts Receivable Officer']),
      ).rejects.toThrow(BadRequestException);

      // Non-REVENUE account
      txMock.chartOfAccount.findMany.mockResolvedValueOnce([
        {
          id: 'rev-4010',
          accountCode: '5010',
          accountType: AccountType.EXPENSE,
          isActive: true,
          isPosting: true,
        },
      ]);
      await expect(
        service.createDraft(validDto, creatorId, ['Accounts Receivable Officer']),
      ).rejects.toThrow(BadRequestException);
    });

    it('rejects inactive Charge Code and inactive Tax Type', async () => {
      txMock.chargeCode.findMany.mockResolvedValueOnce([
        { id: 'cc-doc', code: 'DOC', isActive: false, revenueAccount: null },
      ]);
      await expect(
        service.createDraft(validDto, creatorId, ['Accounts Receivable Officer']),
      ).rejects.toThrow(BadRequestException);

      txMock.taxType.findMany.mockResolvedValueOnce([
        { id: 'tax-1', code: 'VAT5', percentage: 5, isActive: false, ledgerAccountId: 'acc-tax' },
      ]);
      await expect(
        service.createDraft(
          {
            ...validDto,
            lines: [{ ...validDto.lines[0], taxTypeId: 'tax-1' }],
          },
          creatorId,
          ['Accounts Receivable Officer'],
        ),
      ).rejects.toThrow(BadRequestException);
    });

    it('denies Sales / Customer Service from creating/modifying invoice amounts using trusted role data', async () => {
      txMock.user.findUnique.mockResolvedValueOnce({
        isActive: true,
        userRoles: [{ role: { name: 'Sales / Customer Service' } }],
      });

      // Even if a forged payload included extra role fields, DB/authenticated roles block Sales
      await expect(
        service.createDraft(
          { ...validDto, role: 'Finance Controller' } as typeof validDto,
          creatorId,
          ['Accounts Receivable Officer'],
        ),
      ).rejects.toThrow(ForbiddenException);

      // Also blocked via actorRoles alone
      await expect(
        service.createDraft(validDto, creatorId, ['Sales / Customer Service']),
      ).rejects.toThrow(ForbiddenException);
    });

    it('allows authorised non-Sales user with valid REVENUE account, Charge Code, and Tax Type', async () => {
      const created = await service.createDraft(validDto, creatorId, [
        'Accounts Receivable Officer',
      ]);
      expect(created.status).toBe(ArInvoiceStatus.DRAFT);
      expect(txMock.arInvoice.create).toHaveBeenCalledTimes(1);
    });

    it('allows valid Revenue GL override when Charge Code has a different mapped REVENUE account', async () => {
      txMock.chartOfAccount.findMany.mockResolvedValueOnce([
        {
          id: 'rev-1005',
          accountCode: '1005',
          accountType: AccountType.REVENUE,
          isActive: true,
          isPosting: true,
        },
      ]);
      txMock.chargeCode.findMany.mockResolvedValueOnce([
        {
          id: 'cc-doc',
          code: 'DOC',
          isActive: true,
          revenueAccount: {
            id: 'rev-1002',
            accountCode: '1002',
            accountType: AccountType.REVENUE,
            isActive: true,
            isPosting: true,
          },
        },
      ]);

      const created = await service.createDraft(
        {
          ...validDto,
          lines: [{ ...validDto.lines[0], revenueAccountId: 'rev-1005' }],
        },
        creatorId,
        ['Accounts Receivable Officer'],
      );

      expect(created.status).toBe(ArInvoiceStatus.DRAFT);
      expect(txMock.arInvoice.create).toHaveBeenCalledWith(
        expect.objectContaining({
          data: expect.objectContaining({
            lines: {
              create: [
                expect.objectContaining({
                  chargeCodeId: 'cc-doc',
                  revenueAccountId: 'rev-1005',
                }),
              ],
            },
          }),
        }),
      );
    });

    it('allows Charge Code without Revenue GL mapping when invoice line supplies a valid REVENUE account', async () => {
      txMock.chartOfAccount.findMany.mockResolvedValueOnce([
        {
          id: 'rev-1005',
          accountCode: '1005',
          accountType: AccountType.REVENUE,
          isActive: true,
          isPosting: true,
        },
      ]);
      txMock.chargeCode.findMany.mockResolvedValueOnce([
        {
          id: 'cc-doc',
          code: 'DOC',
          isActive: true,
          revenueAccount: null,
        },
      ]);

      const created = await service.createDraft(
        {
          ...validDto,
          lines: [{ ...validDto.lines[0], revenueAccountId: 'rev-1005' }],
        },
        creatorId,
        ['Accounts Receivable Officer'],
      );

      expect(created.status).toBe(ArInvoiceStatus.DRAFT);
      expect(txMock.arInvoice.create).toHaveBeenCalledWith(
        expect.objectContaining({
          data: expect.objectContaining({
            lines: {
              create: [
                expect.objectContaining({
                  chargeCodeId: 'cc-doc',
                  revenueAccountId: 'rev-1005',
                }),
              ],
            },
          }),
        }),
      );
    });
  });

  describe('AR Transaction-Level Exchange Rate & KWD Rounding (Phase 5H-B)', () => {
    const validInrDto = {
      customerId: 'cust-1',
      jobId: 'job-1',
      currencyId: 'curr-inr',
      exchangeRate: '0.0036',
      invoiceDate: '2026-12-22',
      lines: [
        {
          chargeCodeId: 'cc-doc',
          revenueAccountId: 'rev-4010',
          description: 'Freight & Handling',
          quantity: '1',
          unitPrice: '1400',
        },
      ],
    };

    it('accepts INR 1,400 invoice with manual rate 0.0036 and no Master Data, yielding KWD 5.040', async () => {
      await service.createDraft(validInrDto, creatorId, [
        'Accounts Receivable Officer',
      ]);

      const createData = txMock.arInvoice.create.mock.calls[0][0].data;
      expect(createData.exchangeRate.toFixed(6)).toBe('0.003600');
      expect(createData.subtotalAmount.toFixed(2)).toBe('1400.00');
      expect(createData.subtotalBase.toFixed(3)).toBe('5.040');
      expect(createData.totalBase.toFixed(3)).toBe('5.040');
    });

    it('rejects foreign-currency invoice without a supplied rate and rejects zero/negative rates', async () => {
      await expect(
        service.createDraft(
          { ...validInrDto, exchangeRate: undefined },
          creatorId,
          ['Accounts Receivable Officer'],
        ),
      ).rejects.toThrow(BadRequestException);

      await expect(
        service.createDraft(
          { ...validInrDto, exchangeRate: '0' },
          creatorId,
          ['Accounts Receivable Officer'],
        ),
      ).rejects.toThrow(BadRequestException);

      await expect(
        service.createDraft(
          { ...validInrDto, exchangeRate: '-0.0036' },
          creatorId,
          ['Accounts Receivable Officer'],
        ),
      ).rejects.toThrow(BadRequestException);
    });

    it('enforces exchangeRate = 1 for KWD base-currency invoices', async () => {
      await expect(
        service.createDraft(
          {
            ...validInrDto,
            currencyId: 'curr-kwd',
            exchangeRate: '1.05',
          },
          creatorId,
          ['Accounts Receivable Officer'],
        ),
      ).rejects.toThrow(BadRequestException);

      await service.createDraft(
        {
          ...validInrDto,
          currencyId: 'curr-kwd',
          exchangeRate: '1',
        },
        creatorId,
        ['Accounts Receivable Officer'],
      );
      const createData = txMock.arInvoice.create.mock.calls[0][0].data;
      expect(createData.exchangeRate.toFixed(6)).toBe('1.000000');
      expect(createData.totalBase.toFixed(3)).toBe('1400.000');
    });

    it('rounds tax and total to 3 KWD decimal places using ROUND_HALF_UP and creates balanced posted journal', async () => {
      txMock.taxType.findMany.mockResolvedValueOnce([
        {
          id: 'tax-5',
          code: 'VAT5',
          percentage: 5,
          isActive: true,
          ledgerAccountId: 'acc-output-tax',
        },
      ]);

      await service.createDraft(
        {
          ...validInrDto,
          exchangeRate: '0.003555',
          lines: [
            {
              chargeCodeId: 'cc-doc',
              revenueAccountId: 'rev-4010',
              description: 'Taxable freight',
              quantity: '1',
              unitPrice: '100',
              taxTypeId: 'tax-5',
            },
          ],
        },
        creatorId,
        ['Accounts Receivable Officer'],
      );

      const createData = txMock.arInvoice.create.mock.calls[0][0].data;
      // 100 * 0.003555 = 0.3555 -> 0.356 KWD
      // 5 * 0.003555 = 0.017775 -> 0.018 KWD
      // 105 * 0.003555 = 0.373275 -> 0.373 KWD
      expect(createData.subtotalBase.toFixed(3)).toBe('0.356');
      expect(createData.taxBase.toFixed(3)).toBe('0.018');
      expect(createData.totalBase.toFixed(3)).toBe('0.373');

      // Verify postInvoice balances journal creditBase sum to inv.totalBase (0.373 KWD)
      const invId = 'inv-post-1';
      txMock.arInvoice.findUnique.mockResolvedValueOnce({
        id: invId,
        invoiceNumber: 'INV-202612-00001',
        status: ArInvoiceStatus.APPROVED,
        customerId: 'cust-1',
        jobId: 'job-1',
        currencyId: 'curr-inr',
        baseCurrencyId: 'curr-kwd',
        exchangeRate: createData.exchangeRate,
        invoiceDate: new Date('2026-12-22'),
        totalAmount: createData.totalAmount,
        totalBase: createData.totalBase,
        customer: { name: 'varsha customer' },
        lines: [
          {
            revenueAccountId: 'rev-4010',
            jobId: 'job-1',
            description: 'Taxable freight',
            lineSubtotal: createData.lines.create[0].lineSubtotal,
            taxAmount: createData.lines.create[0].taxAmount,
            taxAccountId: 'acc-output-tax',
          },
        ],
      });
      const fullTx = {
        ...txMock,
        accountingPeriod: {
          findFirst: vi.fn().mockResolvedValue({
            id: 'period-1',
            fiscalYearId: 'fy-1',
            status: 'OPEN',
            startDate: new Date('2026-12-01'),
            endDate: new Date('2026-12-31'),
          }),
        },
        $queryRaw: vi.fn().mockResolvedValue([
          {
            id: 'period-1',
            fiscal_year_id: 'fy-1',
            status: 'OPEN',
            start_date: new Date('2026-12-01'),
            end_date: new Date('2026-12-31'),
          },
        ]),
        $queryRawUnsafe: vi.fn().mockResolvedValue([{ count: BigInt(0) }]),
        journalEntry: {
          create: vi.fn().mockResolvedValue({ id: 'je-1' }),
          update: vi.fn().mockResolvedValue({ id: 'je-1', status: 'POSTED' }),
        },
        job: {
          ...txMock.job,
          update: vi.fn().mockResolvedValue({}),
        },
      };
      prismaMock.$transaction.mockImplementationOnce(
        async (cb: (tx: typeof fullTx) => unknown) => cb(fullTx),
      );

      await service.postInvoice(invId, creatorId);

      const jeData = fullTx.journalEntry.create.mock.calls[0][0].data;
      const lines = jeData.lines.create as Array<{
        debitBase: { toNumber: () => number };
        creditBase: { toNumber: () => number };
      }>;
      const sumDebit = lines.reduce((s, l) => s + Number(l.debitBase), 0);
      const sumCredit = lines.reduce((s, l) => s + Number(l.creditBase), 0);
      expect(sumDebit.toFixed(3)).toBe('0.373');
      expect(sumCredit.toFixed(3)).toBe('0.373');
    });
  });
});
