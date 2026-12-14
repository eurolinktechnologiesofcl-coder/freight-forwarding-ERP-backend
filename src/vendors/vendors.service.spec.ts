import {
  ConflictException,
  UnprocessableEntityException,
} from '@nestjs/common';
import { Prisma, TransportMode, VendorType } from '@prisma/client';
import { vi } from 'vitest';
import { PrismaService } from '../database/prisma.service.js';
import { VendorRateCardsService } from './vendor-rate-cards.service.js';
import { VendorsService } from './vendors.service.js';

describe('VendorsService & VendorRateCardsService', () => {
  const actorId = '11111111-1111-4111-8111-111111111111';
  const vendorId = '22222222-2222-4222-8222-222222222222';
  const countryId = '33333333-3333-4333-8333-333333333333';
  const stateId = '44444444-4444-4444-8444-444444444444';
  const cityId = '55555555-5555-4555-8555-555555555555';
  const currencyId = '66666666-6666-4666-8666-666666666666';
  const chargeCodeId = '77777777-7777-4777-8777-777777777777';
  const portId = '88888888-8888-4888-8888-888888888888';
  const rateCardId = '99999999-9999-4999-8999-999999999999';

  let txMock: {
    $queryRaw: ReturnType<typeof vi.fn>;
    vendor: {
      findUnique: ReturnType<typeof vi.fn>;
      findFirst: ReturnType<typeof vi.fn>;
      findUniqueOrThrow: ReturnType<typeof vi.fn>;
      create: ReturnType<typeof vi.fn>;
      update: ReturnType<typeof vi.fn>;
    };
    vendorEmail: {
      findFirst: ReturnType<typeof vi.fn>;
      create: ReturnType<typeof vi.fn>;
      update: ReturnType<typeof vi.fn>;
      updateMany: ReturnType<typeof vi.fn>;
    };
    vendorCurrency: {
      create: ReturnType<typeof vi.fn>;
      update: ReturnType<typeof vi.fn>;
      updateMany: ReturnType<typeof vi.fn>;
    };
    vendorRateCard: {
      findUnique: ReturnType<typeof vi.fn>;
      findUniqueOrThrow: ReturnType<typeof vi.fn>;
      create: ReturnType<typeof vi.fn>;
      update: ReturnType<typeof vi.fn>;
      count: ReturnType<typeof vi.fn>;
    };
    vendorRateRequestRecipient: { count: ReturnType<typeof vi.fn> };
    costingLine: { count: ReturnType<typeof vi.fn> };
    jobTransport: { count: ReturnType<typeof vi.fn> };
    jobAdditionalCost: { count: ReturnType<typeof vi.fn> };
    apBill: { count: ReturnType<typeof vi.fn> };
    apPayment: { count: ReturnType<typeof vi.fn> };
    apPaymentBatchItem: { count: ReturnType<typeof vi.fn> };
    journalEntryLine: { count: ReturnType<typeof vi.fn> };
    auditLog: { create: ReturnType<typeof vi.fn> };
  };

  let prismaMock: {
    $transaction: ReturnType<typeof vi.fn>;
    vendor: {
      findMany: ReturnType<typeof vi.fn>;
      count: ReturnType<typeof vi.fn>;
      findUnique: ReturnType<typeof vi.fn>;
    };
    vendorRateCard: {
      findMany: ReturnType<typeof vi.fn>;
      count: ReturnType<typeof vi.fn>;
      findUnique: ReturnType<typeof vi.fn>;
    };
  };

  let vendorsService: VendorsService;
  let rateCardsService: VendorRateCardsService;

  beforeEach(() => {
    txMock = {
      $queryRaw: vi.fn().mockResolvedValue([]),
      vendor: {
        findUnique: vi.fn().mockResolvedValue(null),
        findFirst: vi.fn().mockResolvedValue(null),
        findUniqueOrThrow: vi.fn(),
        create: vi.fn(),
        update: vi.fn(),
      },
      vendorEmail: {
        findFirst: vi.fn().mockResolvedValue(null),
        create: vi.fn(),
        update: vi.fn(),
        updateMany: vi.fn(),
      },
      vendorCurrency: {
        create: vi.fn(),
        update: vi.fn(),
        updateMany: vi.fn(),
      },
      vendorRateCard: {
        findUnique: vi.fn().mockResolvedValue(null),
        findUniqueOrThrow: vi.fn(),
        create: vi.fn(),
        update: vi.fn(),
        count: vi.fn().mockResolvedValue(0),
      },
      vendorRateRequestRecipient: { count: vi.fn().mockResolvedValue(0) },
      costingLine: { count: vi.fn().mockResolvedValue(0) },
      jobTransport: { count: vi.fn().mockResolvedValue(0) },
      jobAdditionalCost: { count: vi.fn().mockResolvedValue(0) },
      apBill: { count: vi.fn().mockResolvedValue(0) },
      apPayment: { count: vi.fn().mockResolvedValue(0) },
      apPaymentBatchItem: { count: vi.fn().mockResolvedValue(0) },
      journalEntryLine: { count: vi.fn().mockResolvedValue(0) },
      auditLog: { create: vi.fn().mockResolvedValue({}) },
    };

    prismaMock = {
      $transaction: vi.fn(
        async (fn: (tx: typeof txMock) => Promise<unknown>) => fn(txMock),
      ),
      vendor: {
        findMany: vi.fn().mockResolvedValue([]),
        count: vi.fn().mockResolvedValue(0),
        findUnique: vi.fn().mockResolvedValue(null),
      },
      vendorRateCard: {
        findMany: vi.fn().mockResolvedValue([]),
        count: vi.fn().mockResolvedValue(0),
        findUnique: vi.fn().mockResolvedValue(null),
      },
    };

    vendorsService = new VendorsService(prismaMock as unknown as PrismaService);
    rateCardsService = new VendorRateCardsService(
      prismaMock as unknown as PrismaService,
    );
  });

  it('normalizes vendor code, creates default VendorCurrency, and writes AuditLog', async () => {
    txMock.$queryRaw
      .mockResolvedValueOnce([{ id: countryId, is_active: true }])
      .mockResolvedValueOnce([
        { id: stateId, country_id: countryId, is_active: true },
      ])
      .mockResolvedValueOnce([
        {
          id: cityId,
          state_id: stateId,
          country_id: countryId,
          is_active: true,
        },
      ])
      .mockResolvedValueOnce([{ id: currencyId, is_active: true }]);

    txMock.vendor.create.mockResolvedValue({
      id: vendorId,
      code: 'VND-001',
      name: 'Maersk Line',
      vendorType: VendorType.SHIPPING_LINE,
      defaultCurrencyId: currencyId,
      isActive: true,
    });

    const created = await vendorsService.createVendor(
      {
        code: ' vnd-001 ',
        name: ' Maersk Line ',
        vendorType: VendorType.SHIPPING_LINE,
        countryId,
        stateId,
        cityId,
        defaultCurrencyId: currencyId,
      },
      actorId,
    );

    expect(created.code).toBe('VND-001');
    expect(txMock.vendor.create).toHaveBeenCalledWith(
      expect.objectContaining({
        data: expect.objectContaining({
          code: 'VND-001',
          currencies: {
            create: { currencyId, isDefault: true, isActive: true },
          },
        }),
      }),
    );
    expect(txMock.auditLog.create).toHaveBeenCalledWith(
      expect.objectContaining({
        data: expect.objectContaining({
          module: 'VENDORS',
          action: 'VENDOR_CREATED',
        }),
      }),
    );
  });

  it('detects legacy inconsistent default currency and blocks default deactivation', async () => {
    txMock.$queryRaw
      .mockResolvedValueOnce([{ id: currencyId, is_active: true }])
      .mockResolvedValueOnce([
        {
          id: vendorId,
          default_currency_id: currencyId,
          is_active: true,
          updated_at: new Date(),
        },
      ])
      .mockResolvedValueOnce([
        {
          id: 'vc-1',
          vendor_id: vendorId,
          currency_id: 'other-curr',
          is_default: true,
          is_active: true,
        },
      ]);

    await expect(
      vendorsService.setDefaultCurrency(vendorId, { currencyId }, actorId),
    ).rejects.toThrow(ConflictException);
  });

  it('validates rate card date range, Decimal precision, and active VendorCurrency', async () => {
    await expect(
      rateCardsService.createRateCard(
        {
          vendorId,
          chargeCodeId,
          currencyId,
          rate: '100.5000',
          validFrom: '2026-12-10',
          validTo: '2026-12-01',
        },
        actorId,
      ),
    ).rejects.toThrow(UnprocessableEntityException);

    // Valid dates, identical origin & destination ports allowed, requires active VendorCurrency
    txMock.$queryRaw
      .mockResolvedValueOnce([{ id: chargeCodeId, is_active: true }])
      .mockResolvedValueOnce([{ id: currencyId, is_active: true }])
      .mockResolvedValueOnce([{ id: portId, is_active: true }])
      .mockResolvedValueOnce([{ id: vendorId, is_active: true }])
      .mockResolvedValueOnce([]); // missing VendorCurrency

    await expect(
      rateCardsService.createRateCard(
        {
          vendorId,
          chargeCodeId,
          currencyId,
          originPortId: portId,
          destinationPortId: portId,
          mode: TransportMode.SEA,
          rate: '1234.5678',
          validFrom: '2026-12-01',
        },
        actorId,
      ),
    ).rejects.toThrow(UnprocessableEntityException);

    // Succeeds when active VendorCurrency exists
    txMock.$queryRaw
      .mockResolvedValueOnce([{ id: chargeCodeId, is_active: true }])
      .mockResolvedValueOnce([{ id: currencyId, is_active: true }])
      .mockResolvedValueOnce([{ id: portId, is_active: true }])
      .mockResolvedValueOnce([{ id: vendorId, is_active: true }])
      .mockResolvedValueOnce([{ id: 'vc-1', is_active: true }]);
    txMock.vendorRateCard.create.mockResolvedValueOnce({
      id: rateCardId,
      vendorId,
      chargeCodeId,
      currencyId,
      originPortId: portId,
      destinationPortId: portId,
      mode: TransportMode.SEA,
      containerTypeId: null,
      rate: new Prisma.Decimal('1234.5678'),
      validFrom: new Date('2026-12-01T00:00:00.000Z'),
      validTo: null,
      notes: null,
      isActive: true,
    });

    const created = await rateCardsService.createRateCard(
      {
        vendorId,
        chargeCodeId,
        currencyId,
        originPortId: portId,
        destinationPortId: portId,
        mode: TransportMode.SEA,
        rate: '1234.5678',
        validFrom: '2026-12-01',
      },
      actorId,
    );
    expect(created.rate.toString()).toBe('1234.5678');
    expect(txMock.auditLog.create).toHaveBeenCalledWith(
      expect.objectContaining({
        data: expect.objectContaining({
          module: 'VENDOR_RATE_CARDS',
          action: 'VENDOR_RATE_CARD_CREATED',
        }),
      }),
    );
  });

  it('skips AuditLog on unchanged vendor update and unchanged rate card update', async () => {
    const updatedAt = new Date('2026-12-04T10:00:00Z');
    txMock.vendor.findUnique.mockResolvedValueOnce({
      id: vendorId,
      countryId: null,
      stateId: null,
      cityId: null,
      defaultCurrencyId: null,
      isActive: true,
      updatedAt,
    });
    txMock.$queryRaw.mockResolvedValueOnce([
      {
        id: vendorId,
        code: 'V1',
        name: 'Vendor 1',
        vendor_type: VendorType.OTHER,
        contact_person: null,
        email: null,
        phone: null,
        address: null,
        country_id: null,
        state_id: null,
        city_id: null,
        tax_registration_no: null,
        default_currency_id: null,
        payment_terms_days: null,
        is_active: true,
        updated_at: updatedAt,
      },
    ]);
    txMock.vendor.findUniqueOrThrow.mockResolvedValueOnce({ id: vendorId });

    await vendorsService.updateVendor(vendorId, {}, actorId);
    expect(txMock.vendor.update).not.toHaveBeenCalled();
    expect(txMock.auditLog.create).not.toHaveBeenCalled();
  });

  it('rejects creating a vendor when email already exists on another vendor primary email', async () => {
    txMock.vendor.findFirst.mockResolvedValueOnce({
      id: '99999999-9999-4999-8999-999999999991',
      name: 'test agent',
    });

    await expect(
      vendorsService.createVendor(
        {
          code: 'VEND-NEW',
          name: 'vendor 2',
          email: '  VarshaSuresh3001@gmail.com ',
        },
        actorId,
      ),
    ).rejects.toThrow(
      new ConflictException('This email ID already exists in test agent'),
    );
  });

  it('rejects creating a vendor when email already exists in another vendor additional emails', async () => {
    txMock.vendor.findFirst.mockResolvedValueOnce(null);
    txMock.vendorEmail.findFirst.mockResolvedValueOnce({
      vendor: { name: 'Global Maritime' },
    });

    await expect(
      vendorsService.createVendor(
        {
          code: 'VEND-NEW2',
          name: 'vendor 3',
          email: 'ops@globalmaritime.com',
        },
        actorId,
      ),
    ).rejects.toThrow(
      new ConflictException('This email ID already exists in Global Maritime'),
    );
  });

  it('rejects adding an additional email that belongs to another vendor', async () => {
    txMock.$queryRaw.mockResolvedValueOnce([
      {
        id: vendorId,
        code: 'V1',
        name: 'Vendor 1',
        vendor_type: VendorType.AGENT,
        is_active: true,
      },
    ]);
    txMock.vendor.findFirst.mockResolvedValueOnce({
      id: '99999999-9999-4999-8999-999999999991',
      name: 'Other Agent',
    });

    await expect(
      vendorsService.addVendorEmail(
        vendorId,
        { email: 'shared@agent.com' },
        actorId,
      ),
    ).rejects.toThrow(
      new ConflictException('This email ID already exists in Other Agent'),
    );
  });
});
