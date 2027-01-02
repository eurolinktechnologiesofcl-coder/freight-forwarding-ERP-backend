import {
  BadRequestException,
  ConflictException,
  NotFoundException,
  UnprocessableEntityException,
} from '@nestjs/common';
import {
  EnquiryStatus,
  LeadStatus,
  Prisma,
  QuotationStatus,
  QuotationVersionStatus,
  TaxScope,
} from '@prisma/client';
import { vi } from 'vitest';
import type { PrismaService } from '../database/prisma.service.js';
import { getDefaultQuotationTerms } from './quotation-format.util.js';
import { QuotationsService } from './quotations.service.js';

describe('QuotationsService Unit', () => {
  const actorId = '11111111-1111-4111-8111-111111111111';
  const quotationId = '22222222-2222-4222-8222-222222222222';
  const versionId = '33333333-3333-4333-8333-333333333333';
  const enquiryId = '44444444-4444-4444-8444-444444444444';
  const currencyId = '55555555-5555-4555-8555-555555555555';
  const chargeCodeId = '66666666-6666-4666-8666-666666666666';
  const taxTypeId = '77777777-7777-4777-8777-777777777777';

  let txMock: {
    $queryRaw: ReturnType<typeof vi.fn>;
    accountingConfig: { findFirst: ReturnType<typeof vi.fn> };
    currency: { findFirst: ReturnType<typeof vi.fn> };
    exchangeRate: { findFirst: ReturnType<typeof vi.fn> };
    quotation: {
      findUnique: ReturnType<typeof vi.fn>;
      findUniqueOrThrow: ReturnType<typeof vi.fn>;
      create: ReturnType<typeof vi.fn>;
      update: ReturnType<typeof vi.fn>;
    };
    quotationVersion: {
      findFirst: ReturnType<typeof vi.fn>;
      create: ReturnType<typeof vi.fn>;
      update: ReturnType<typeof vi.fn>;
    };
    quotationLine: {
      deleteMany: ReturnType<typeof vi.fn>;
      createMany: ReturnType<typeof vi.fn>;
      findMany: ReturnType<typeof vi.fn>;
      update: ReturnType<typeof vi.fn>;
    };
    quotationFollowUp: {
      create: ReturnType<typeof vi.fn>;
      update: ReturnType<typeof vi.fn>;
    };
    auditLog: { create: ReturnType<typeof vi.fn> };
  };
  let prismaMock: {
    $transaction: ReturnType<typeof vi.fn>;
    salesEnquiry: { findUnique: ReturnType<typeof vi.fn> };
    costingVersion: { findUnique: ReturnType<typeof vi.fn> };
    quotation: {
      findMany: ReturnType<typeof vi.fn>;
      count: ReturnType<typeof vi.fn>;
      findUnique: ReturnType<typeof vi.fn>;
    };
    quotationVersion: { findFirst: ReturnType<typeof vi.fn> };
  };
  let service: QuotationsService;

  beforeEach(() => {
    txMock = {
      $queryRaw: vi.fn(),
      accountingConfig: {
        findFirst: vi.fn().mockResolvedValue({ baseCurrencyId: currencyId }),
      },
      currency: { findFirst: vi.fn().mockResolvedValue(null) },
      exchangeRate: { findFirst: vi.fn().mockResolvedValue(null) },
      quotation: {
        findUnique: vi.fn().mockResolvedValue(null),
        findUniqueOrThrow: vi.fn().mockResolvedValue({
          id: quotationId,
          quotationNo: 'QUO-001',
          currentVersionId: versionId,
        }),
        create: vi.fn().mockResolvedValue({
          id: quotationId,
          quotationNo: 'QUO-001',
          enquiryId,
        }),
        update: vi.fn().mockResolvedValue({ id: quotationId }),
      },
      quotationVersion: {
        findFirst: vi.fn().mockResolvedValue(null),
        create: vi.fn().mockResolvedValue({
          id: versionId,
          versionNo: 1,
        }),
        update: vi.fn().mockResolvedValue({ id: versionId }),
      },
      quotationLine: {
        deleteMany: vi.fn().mockResolvedValue({ count: 0 }),
        createMany: vi.fn().mockResolvedValue({ count: 1 }),
        findMany: vi.fn().mockResolvedValue([]),
        update: vi.fn().mockResolvedValue({ id: 'line-1' }),
      },
      quotationFollowUp: {
        create: vi.fn().mockResolvedValue({
          id: 'fu-1',
          quotationId,
          remindAt: new Date('2026-12-10T10:00:00.000Z'),
          assignedToId: actorId,
          isCompleted: false,
          notes: 'Call',
        }),
        update: vi.fn().mockResolvedValue({
          id: 'fu-1',
          quotationId,
          remindAt: new Date('2026-12-10T10:00:00.000Z'),
          assignedToId: actorId,
          isCompleted: true,
          notes: 'Done',
        }),
      },
      auditLog: { create: vi.fn().mockResolvedValue({ id: 'audit-1' }) },
    };

    prismaMock = {
      $transaction: vi.fn((cb: (tx: unknown) => unknown) => cb(txMock)),
      salesEnquiry: {
        findUnique: vi.fn().mockResolvedValue({ customerId: null }),
      },
      costingVersion: { findUnique: vi.fn().mockResolvedValue(null) },
      quotation: {
        findMany: vi.fn().mockResolvedValue([]),
        count: vi.fn().mockResolvedValue(0),
        findUnique: vi.fn().mockResolvedValue(null),
      },
      quotationVersion: { findFirst: vi.fn().mockResolvedValue(null) },
    };

    service = new QuotationsService(prismaMock as unknown as PrismaService);
  });

  it('rejects duplicate lineNo and invalid validUntil dates', async () => {
    await expect(
      service.createQuotation(
        {
          quotationNo: 'QUO-1',
          enquiryId,
          currencyId,
          validUntil: '2026-12-31',
          lines: [
            {
              lineNo: 1,
              chargeCodeId,
              quantity: 1,
              unitPrice: 100,
            },
            {
              lineNo: 1,
              chargeCodeId,
              quantity: 2,
              unitPrice: 50,
            },
          ],
        },
        actorId,
      ),
    ).rejects.toThrow(BadRequestException);

    await expect(
      service.createQuotation(
        {
          quotationNo: 'QUO-1',
          enquiryId,
          currencyId,
          validUntil: '2026-02-31',
        },
        actorId,
      ),
    ).rejects.toThrow(BadRequestException);
  });

  it('creates quotation + DRAFT v1 with Decimal tax calculation and AuditLog', async () => {
    txMock.$queryRaw
      .mockResolvedValueOnce([
        {
          id: enquiryId,
          status: EnquiryStatus.OPEN,
          enquiry_no: 'ENQ-1',
          customer_id: null,
        },
      ])
      .mockResolvedValueOnce([
        {
          id: currencyId,
          code: 'KWD',
          decimal_places: 3,
          is_base: true,
          is_active: true,
        },
      ])
      .mockResolvedValueOnce([{ id: chargeCodeId, is_active: true }])
      .mockResolvedValueOnce([
        {
          id: taxTypeId,
          code: 'VAT5',
          percentage: '5.000',
          scope: TaxScope.PER_CHARGE_CODE,
          is_active: true,
        },
      ]);

    const res = await service.createQuotation(
      {
        quotationNo: ' quo-001 ',
        enquiryId,
        currencyId,
        validUntil: '2026-12-31',
        lines: [
          {
            lineNo: 1,
            chargeCodeId,
            description: 'Ocean Freight',
            quantity: 2,
            unitPrice: 100.5,
            taxTypeId,
          },
        ],
      },
      actorId,
    );

    expect(res.quotationNo).toBe('QUO-001');
    expect(txMock.quotationVersion.create).toHaveBeenCalledWith(
      expect.objectContaining({
        data: expect.objectContaining({
          versionNo: 1,
          status: QuotationVersionStatus.DRAFT,
          isLocked: false,
          subtotal: new Prisma.Decimal('201'),
          taxTotal: new Prisma.Decimal('10.05'),
          totalAmount: new Prisma.Decimal('211.05'),
        }),
      }),
    );
    expect(txMock.auditLog.create).toHaveBeenCalledWith(
      expect.objectContaining({
        data: expect.objectContaining({
          module: 'QUOTATIONS',
          action: 'QUOTATION_CREATED',
        }),
      }),
    );
  });

  it('rejects PER_DOCUMENT TaxType scope and unitPrice exceeding currency decimals', async () => {
    txMock.$queryRaw
      .mockResolvedValueOnce([
        {
          id: enquiryId,
          status: EnquiryStatus.OPEN,
          enquiry_no: 'ENQ-1',
          customer_id: null,
        },
      ])
      .mockResolvedValueOnce([
        {
          id: currencyId,
          code: 'USD',
          decimal_places: 2,
          is_base: true,
          is_active: true,
        },
      ])
      .mockResolvedValueOnce([{ id: chargeCodeId, is_active: true }])
      .mockResolvedValueOnce([
        {
          id: taxTypeId,
          code: 'DOCVAT',
          percentage: '5.000',
          scope: TaxScope.PER_DOCUMENT,
          is_active: true,
        },
      ]);

    await expect(
      service.createQuotation(
        {
          quotationNo: 'QUO-DOC-TAX',
          enquiryId,
          currencyId,
          validUntil: '2026-12-31',
          lines: [
            {
              lineNo: 1,
              chargeCodeId,
              quantity: 1,
              unitPrice: 100,
              taxTypeId,
            },
          ],
        },
        actorId,
      ),
    ).rejects.toThrow(UnprocessableEntityException);

    txMock.$queryRaw
      .mockResolvedValueOnce([
        {
          id: enquiryId,
          status: EnquiryStatus.OPEN,
          enquiry_no: 'ENQ-1',
          customer_id: null,
        },
      ])
      .mockResolvedValueOnce([
        {
          id: currencyId,
          code: 'USD',
          decimal_places: 2,
          is_base: true,
          is_active: true,
        },
      ])
      .mockResolvedValueOnce([{ id: chargeCodeId, is_active: true }]);

    await expect(
      service.createQuotation(
        {
          quotationNo: 'QUO-DEC',
          enquiryId,
          currencyId,
          validUntil: '2026-12-31',
          lines: [
            {
              lineNo: 1,
              chargeCodeId,
              quantity: 1,
              unitPrice: 10.123,
            },
          ],
        },
        actorId,
      ),
    ).rejects.toThrow(UnprocessableEntityException);
  });

  it('rejects editing locked QuotationVersion and missing Quotation on detail', async () => {
    prismaMock.quotationVersion.findFirst.mockResolvedValueOnce({
      id: versionId,
      currencyId,
      costingVersionId: null,
      documentTemplateId: null,
      quotation: { enquiryId, customerId: null },
    });

    txMock.$queryRaw
      .mockResolvedValueOnce([
        {
          id: enquiryId,
          status: EnquiryStatus.OPEN,
          enquiry_no: 'ENQ-1',
          customer_id: null,
        },
      ])
      .mockResolvedValueOnce([
        {
          id: currencyId,
          code: 'KWD',
          decimal_places: 3,
          is_base: true,
          is_active: true,
        },
      ])
      .mockResolvedValueOnce([
        {
          id: quotationId,
          quotation_no: 'QUO-1',
          enquiry_id: enquiryId,
          customer_id: null,
          current_version_id: versionId,
          approved_version_id: null,
          status: QuotationStatus.DRAFT,
        },
      ])
      .mockResolvedValueOnce([
        {
          id: versionId,
          quotation_id: quotationId,
          version_no: 1,
          costing_version_id: null,
          document_template_id: null,
          currency_id: currencyId,
          exchange_rate_snapshot: 1,
          valid_until: new Date('2026-12-31'),
          status: QuotationVersionStatus.DRAFT,
          is_locked: true,
        },
      ]);

    await expect(
      service.updateDraftVersion(
        quotationId,
        versionId,
        { validUntil: '2027-01-01' },
        actorId,
      ),
    ).rejects.toThrow(ConflictException);

    prismaMock.quotation.findUnique.mockResolvedValueOnce(null);
    await expect(service.getQuotationById(quotationId)).rejects.toThrow(
      NotFoundException,
    );
  });

  it('validates lifecycle transitions and follow-up immutability in unit tests', async () => {
    // sendQuotation rejects DRAFT
    txMock.$queryRaw.mockResolvedValueOnce([
      {
        id: quotationId,
        quotation_no: 'QUO-1',
        enquiry_id: enquiryId,
        customer_id: null,
        current_version_id: versionId,
        approved_version_id: null,
        status: QuotationStatus.DRAFT,
      },
    ]);
    await expect(service.sendQuotation(quotationId, actorId)).rejects.toThrow(
      ConflictException,
    );

    // markLost rejects empty whitespace reason
    await expect(
      service.markLost(quotationId, { reason: '   ' }, actorId),
    ).rejects.toThrow(BadRequestException);

    // markExpired rejects terminal WON
    txMock.$queryRaw.mockResolvedValueOnce([
      {
        id: quotationId,
        quotation_no: 'QUO-1',
        enquiry_id: enquiryId,
        customer_id: null,
        current_version_id: versionId,
        approved_version_id: versionId,
        status: QuotationStatus.WON,
      },
    ]);
    await expect(
      service.markExpired(quotationId, { reason: 'Expired' }, actorId),
    ).rejects.toThrow(ConflictException);

    // updateFollowUp rejects completed follow-up
    txMock.$queryRaw
      .mockResolvedValueOnce([
        {
          id: quotationId,
          quotation_no: 'QUO-1',
          enquiry_id: enquiryId,
          customer_id: null,
          current_version_id: versionId,
          approved_version_id: versionId,
          status: QuotationStatus.SENT,
        },
      ])
      .mockResolvedValueOnce([
        {
          id: 'fu-1',
          quotation_id: quotationId,
          remind_at: new Date('2026-12-10T10:00:00.000Z'),
          assigned_to_id: actorId,
          is_completed: true,
          notes: 'Done',
        },
      ]);
    await expect(
      service.updateFollowUp(quotationId, 'fu-1', { notes: 'Edit' }, actorId),
    ).rejects.toThrow(ConflictException);
  });

  it('createVersion persists per-line basis and customized multi-line termsAndConditions', async () => {
    const secondChargeCodeId = '88888888-8888-4888-8888-888888888888';
    const customTerms = '1. Custom Sea FCL Rate.\n2. Valid 7 days only.';

    prismaMock.quotation.findUnique.mockResolvedValueOnce({
      id: quotationId,
      enquiryId,
      customerId: null,
    });
    txMock.$queryRaw
      .mockResolvedValueOnce([
        {
          id: enquiryId,
          status: EnquiryStatus.OPEN,
          enquiry_no: 'ENQ-1',
          customer_id: null,
        },
      ])
      .mockResolvedValueOnce([
        {
          id: currencyId,
          code: 'KWD',
          decimal_places: 3,
          is_base: true,
          is_active: true,
        },
      ])
      .mockResolvedValueOnce([{ id: chargeCodeId, is_active: true }])
      .mockResolvedValueOnce([{ id: secondChargeCodeId, is_active: true }])
      .mockResolvedValueOnce([
        {
          id: quotationId,
          quotation_no: 'QUO-001',
          enquiry_id: enquiryId,
          customer_id: null,
          current_version_id: versionId,
          approved_version_id: null,
          status: QuotationStatus.DRAFT,
        },
      ]);
    txMock.quotationVersion.findFirst.mockResolvedValueOnce({ versionNo: 1 });

    await service.createVersion(
      quotationId,
      {
        currencyId,
        validUntil: '2027-02-01',
        termsAndConditions: customTerms,
        lines: [
          {
            lineNo: 1,
            chargeCodeId,
            description: 'Ocean Freight 40ft',
            basis: 'PER_CONTAINER',
            quantity: 2,
            unitPrice: 500,
          },
          {
            lineNo: 2,
            chargeCodeId: secondChargeCodeId,
            description: 'Ex-Works Pickup',
            basis: 'EX_WORKS',
            quantity: 1,
            unitPrice: 150,
          },
        ],
      },
      actorId,
    );

    expect(txMock.quotationVersion.create).toHaveBeenCalledWith(
      expect.objectContaining({
        data: expect.objectContaining({
          versionNo: 2,
          termsAndConditions: customTerms,
          lines: {
            create: [
              expect.objectContaining({
                lineNo: 1,
                chargeCodeId,
                basis: 'PER_CONTAINER',
              }),
              expect.objectContaining({
                lineNo: 2,
                chargeCodeId: secondChargeCodeId,
                basis: 'EX_WORKS',
              }),
            ],
          },
        }),
      }),
    );
  });

  it('createVersion applies default mode terms when termsAndConditions is omitted', async () => {
    prismaMock.quotation.findUnique.mockResolvedValueOnce({
      id: quotationId,
      enquiryId,
      customerId: null,
    });
    txMock.$queryRaw
      .mockResolvedValueOnce([
        {
          id: enquiryId,
          status: EnquiryStatus.OPEN,
          enquiry_no: 'ENQ-1',
          customer_id: null,
        },
      ])
      .mockResolvedValueOnce([
        {
          id: currencyId,
          code: 'KWD',
          decimal_places: 3,
          is_base: true,
          is_active: true,
        },
      ])
      .mockResolvedValueOnce([{ id: chargeCodeId, is_active: true }])
      .mockResolvedValueOnce([
        {
          id: quotationId,
          quotation_no: 'QUO-001',
          enquiry_id: enquiryId,
          customer_id: null,
          current_version_id: versionId,
          approved_version_id: null,
          status: QuotationStatus.DRAFT,
        },
      ]);
    txMock.quotationVersion.findFirst.mockResolvedValueOnce({ versionNo: 1 });
    (txMock as Record<string, unknown>).salesEnquiry = {
      findUnique: vi.fn().mockResolvedValue({
        mode: 'SEA',
        lead: { operationsDetails: { loadType: 'FCL' } },
      }),
    };

    await service.createVersion(
      quotationId,
      {
        currencyId,
        validUntil: '2027-02-01',
        lines: [
          {
            lineNo: 1,
            chargeCodeId,
            basis: 'PER_CONTAINER',
            quantity: 1,
            unitPrice: 400,
          },
        ],
      },
      actorId,
    );

    expect(txMock.quotationVersion.create).toHaveBeenCalledWith(
      expect.objectContaining({
        data: expect.objectContaining({
          termsAndConditions: getDefaultQuotationTerms('SEA', 'FCL'),
        }),
      }),
    );
  });

  it('getQuotationById selects basis in nested version lines', async () => {
    prismaMock.quotation.findUnique.mockResolvedValueOnce({
      id: quotationId,
      versions: [
        {
          id: versionId,
          lines: [{ id: 'line-1', lineNo: 1, basis: 'PER_CBM' }],
        },
      ],
    });

    const detail = await service.getQuotationById(quotationId);
    expect(detail.versions[0].lines[0].basis).toBe('PER_CBM');
    expect(prismaMock.quotation.findUnique).toHaveBeenCalledWith(
      expect.objectContaining({
        where: { id: quotationId },
        select: expect.objectContaining({
          versions: expect.objectContaining({
            select: expect.objectContaining({
              lines: expect.objectContaining({
                select: expect.objectContaining({
                  basis: true,
                }),
              }),
            }),
          }),
        }),
      }),
    );
  });

  describe('archived Lead protection and Lead -> SalesEnquiry lock ordering', () => {
    const leadId = '88888888-8888-4888-8888-888888888888';

    const getSqlText = (callArg: unknown): string => {
      if (Array.isArray(callArg)) {
        return callArg.join(' ');
      }
      if (
        callArg &&
        typeof callArg === 'object' &&
        'strings' in callArg &&
        Array.isArray((callArg as { strings: unknown }).strings)
      ) {
        return (callArg as { strings: string[] }).strings.join(' ');
      }
      return String(callArg);
    };

    it('1. rejects quotation creation when linked Lead is ARCHIVED and locks Lead before SalesEnquiry', async () => {
      const lockOrder: string[] = [];
      prismaMock.salesEnquiry.findUnique.mockResolvedValueOnce({
        customerId: null,
        leadId,
      });
      txMock.$queryRaw.mockImplementation(async (arg: unknown) => {
        const sql = getSqlText(arg);
        if (sql.includes('FROM leads')) {
          lockOrder.push('lock_lead');
          return [{ id: leadId, status: LeadStatus.ARCHIVED }];
        }
        if (sql.includes('FROM sales_enquiries')) {
          lockOrder.push('lock_sales_enquiry');
          return [
            {
              id: enquiryId,
              status: EnquiryStatus.OPEN,
              enquiry_no: 'ENQ-001',
              customer_id: null,
              lead_id: leadId,
            },
          ];
        }
        return [];
      });

      await expect(
        service.createQuotation(
          {
            quotationNo: 'QUO-ARCH-001',
            enquiryId,
            currencyId,
            validUntil: '2027-02-01',
            lines: [
              {
                lineNo: 1,
                chargeCodeId,
                quantity: 1,
                unitPrice: 100,
              },
            ],
          },
          actorId,
        ),
      ).rejects.toThrow(ConflictException);

      expect(lockOrder).toEqual(['lock_lead']);
      expect(txMock.quotation.create).not.toHaveBeenCalled();
    });

    it('2. allows quotation creation for active Lead with OPEN SalesEnquiry and locks Lead before SalesEnquiry', async () => {
      const lockOrder: string[] = [];
      prismaMock.salesEnquiry.findUnique.mockResolvedValueOnce({
        customerId: null,
        leadId,
      });
      txMock.$queryRaw.mockImplementation(async (arg: unknown) => {
        const sql = getSqlText(arg);
        if (sql.includes('FROM leads')) {
          lockOrder.push('lock_lead');
          return [{ id: leadId, status: LeadStatus.CONVERTED }];
        }
        if (sql.includes('FROM sales_enquiries')) {
          lockOrder.push('lock_sales_enquiry');
          return [
            {
              id: enquiryId,
              status: EnquiryStatus.OPEN,
              enquiry_no: 'ENQ-001',
              customer_id: null,
              lead_id: leadId,
            },
          ];
        }
        if (sql.includes('FROM currencies')) {
          return [
            {
              id: currencyId,
              code: 'KWD',
              decimal_places: 3,
              is_base: true,
              is_active: true,
            },
          ];
        }
        if (sql.includes('FROM charge_codes')) {
          return [{ id: chargeCodeId, is_active: true }];
        }
        return [];
      });
      (txMock as Record<string, unknown>).salesEnquiry = {
        findUnique: vi.fn().mockResolvedValue({
          mode: 'SEA',
          lead: { operationsDetails: null },
        }),
        update: vi.fn().mockResolvedValue({ id: enquiryId }),
      };

      await service.createQuotation(
        {
          quotationNo: 'QUO-ACT-001',
          enquiryId,
          currencyId,
          validUntil: '2027-02-01',
          lines: [
            {
              lineNo: 1,
              chargeCodeId,
              quantity: 1,
              unitPrice: 250,
            },
          ],
        },
        actorId,
      );

      expect(lockOrder).toEqual(['lock_lead', 'lock_sales_enquiry']);
      expect(txMock.quotation.create).toHaveBeenCalledTimes(1);
    });

    it('3. allows quotation creation for SalesEnquiry without a linked Lead', async () => {
      const lockOrder: string[] = [];
      prismaMock.salesEnquiry.findUnique.mockResolvedValueOnce({
        customerId: null,
        leadId: null,
      });
      txMock.$queryRaw.mockImplementation(async (arg: unknown) => {
        const sql = getSqlText(arg);
        if (sql.includes('FROM leads')) {
          lockOrder.push('lock_lead');
          return [];
        }
        if (sql.includes('FROM sales_enquiries')) {
          lockOrder.push('lock_sales_enquiry');
          return [
            {
              id: enquiryId,
              status: EnquiryStatus.OPEN,
              enquiry_no: 'ENQ-NOLEAD',
              customer_id: null,
              lead_id: null,
            },
          ];
        }
        if (sql.includes('FROM currencies')) {
          return [
            {
              id: currencyId,
              code: 'KWD',
              decimal_places: 3,
              is_base: true,
              is_active: true,
            },
          ];
        }
        if (sql.includes('FROM charge_codes')) {
          return [{ id: chargeCodeId, is_active: true }];
        }
        return [];
      });
      (txMock as Record<string, unknown>).salesEnquiry = {
        findUnique: vi.fn().mockResolvedValue({
          mode: 'AIR',
          lead: null,
        }),
        update: vi.fn().mockResolvedValue({ id: enquiryId }),
      };

      await service.createQuotation(
        {
          quotationNo: 'QUO-NOLEAD-001',
          enquiryId,
          currencyId,
          validUntil: '2027-02-01',
          lines: [
            {
              lineNo: 1,
              chargeCodeId,
              quantity: 1,
              unitPrice: 150,
            },
          ],
        },
        actorId,
      );

      expect(lockOrder).toEqual(['lock_sales_enquiry']);
      expect(txMock.quotation.create).toHaveBeenCalledTimes(1);
    });
  });

  describe('client-provided mode-based Terms and Conditions', () => {
    it('returns identical 13-clause Sea Freight terms for SEA+LCL and SEA+FCL', () => {
      const lcl = getDefaultQuotationTerms('SEA', 'LCL');
      const fcl = getDefaultQuotationTerms('SEA', 'FCL');

      expect(lcl).toBe(fcl);
      expect(lcl).toContain('1. Subject to local charges and agent handling fee.');
      expect(lcl).toContain('7. Subject to VGM (if applicable).');
      expect(lcl).toContain('9. Congestion surcharge at Shuwaikh Port (if applicable).');
      expect(lcl).toContain('13. Payment terms: On arrival of cargo.');
    });

    it('returns 14-clause Air Freight terms with 1:6 (167 KG) ratio for AIR+AIR_CARGO', () => {
      const air = getDefaultQuotationTerms('AIR', 'AIR_CARGO');

      expect(air).toContain('4. Air freight volume ratio: 1:6 (1 CBM = 167 KG).');
      expect(air).toContain('7. Rates are subject to applicable surcharges (FSC, SSC, WRS) in the tariff at shipment time. Changes will be applied as actual.');
      expect(air).toContain('8. Quoted rates are subject to applicable surcharges in effect at shipment time. Only surcharges included in the current tariff at quotation time are covered.');
      expect(air).toContain('14. Shipper/consignee must provide all necessary shipment documents.');
    });

    it('returns 14-clause Courier terms with 1:5 (200 KG) ratio when loadType is COURIER', () => {
      const courier = getDefaultQuotationTerms('AIR', 'COURIER');

      expect(courier).toContain('Courier Terms & Conditions:');
      expect(courier).toContain('4. Air Freight is calculated based on a volume ratio of 1:5 (1 CBM = 200 KG).');
      expect(courier).not.toContain('167 KG');
      expect(courier).toContain('14. Shipper/consignee must provide all necessary shipment documents.');
    });

    it('preserves existing saved version termsAndConditions and manual edits in updateDraftVersion', async () => {
      const customDraftTerms = 'Custom negotiated terms v1';
      prismaMock.quotationVersion.findFirst.mockResolvedValueOnce({
        id: versionId,
        quotationId,
        versionNo: 1,
        isLocked: false,
        status: QuotationVersionStatus.DRAFT,
        currencyId,
        documentTemplateId: null,
        costingVersionId: null,
        quotation: {
          id: quotationId,
          enquiryId,
          customerId: null,
          status: QuotationStatus.DRAFT,
        },
      });
      prismaMock.salesEnquiry.findUnique.mockResolvedValueOnce({
        customerId: null,
        leadId: null,
      });
      txMock.$queryRaw
        .mockResolvedValueOnce([
          {
            id: enquiryId,
            status: EnquiryStatus.OPEN,
            enquiry_no: 'ENQ-001',
            customer_id: null,
            lead_id: null,
          },
        ])
        .mockResolvedValueOnce([
          {
            id: currencyId,
            code: 'KWD',
            decimal_places: 3,
            is_base: true,
            is_active: true,
          },
        ])
        .mockResolvedValueOnce([
          {
            id: quotationId,
            quotation_no: 'QUO-001',
            enquiry_id: enquiryId,
            customer_id: null,
            current_version_id: versionId,
            approved_version_id: null,
            status: QuotationStatus.DRAFT,
          },
        ])
        .mockResolvedValueOnce([
          {
            id: versionId,
            quotation_id: quotationId,
            version_no: 1,
            currency_id: currencyId,
            exchange_rate_snapshot: '1.000000',
            valid_until: new Date('2027-02-01'),
            status: QuotationVersionStatus.DRAFT,
            is_locked: false,
          },
        ]);

      await service.updateDraftVersion(
        quotationId,
        versionId,
        { termsAndConditions: customDraftTerms },
        actorId,
      );

      expect(txMock.quotationVersion.update).toHaveBeenCalledWith(
        expect.objectContaining({
          where: { id: versionId },
          data: expect.objectContaining({
            termsAndConditions: customDraftTerms,
          }),
        }),
      );
    });
  });
});
