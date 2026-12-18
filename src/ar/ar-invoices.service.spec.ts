import { BadRequestException, ForbiddenException } from '@nestjs/common';
import {
  AccountType,
  ArInvoiceStatus,
  JobBudgetLineApprovalStatus,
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

  it('enforces maker-checker on approveInvoice and allows different approver', async () => {
    txMock.arInvoice.findUnique.mockResolvedValueOnce({
      id: invoiceId,
      invoiceNumber: 'INV-202612-000001',
      status: ArInvoiceStatus.PENDING_APPROVAL,
      createdById: creatorId,
      submittedById: creatorId,
    });

    await expect(service.approveInvoice(invoiceId, creatorId)).rejects.toThrow(
      ForbiddenException,
    );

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
});
