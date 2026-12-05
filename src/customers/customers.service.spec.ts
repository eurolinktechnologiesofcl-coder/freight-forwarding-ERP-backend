import {
  ConflictException,
  NotFoundException,
  UnprocessableEntityException,
} from '@nestjs/common';
import { Prisma } from '@prisma/client';
import { vi } from 'vitest';
import { PrismaService } from '../database/prisma.service.js';
import { CustomersService } from './customers.service.js';

describe('CustomersService', () => {
  const actorId = '11111111-1111-4111-8111-111111111111';
  const customerId = '22222222-2222-4222-8222-222222222222';
  const countryId = '33333333-3333-4333-8333-333333333333';
  const stateId = '44444444-4444-4444-8444-444444444444';
  const cityId = '55555555-5555-4555-8555-555555555555';
  const currencyId = '66666666-6666-4666-8666-666666666666';
  const profileId = '77777777-7777-4777-8777-777777777777';

  let txMock: {
    $executeRaw: ReturnType<typeof vi.fn>;
    $queryRaw: ReturnType<typeof vi.fn>;
    customer: {
      findUnique: ReturnType<typeof vi.fn>;
      findUniqueOrThrow: ReturnType<typeof vi.fn>;
      create: ReturnType<typeof vi.fn>;
      update: ReturnType<typeof vi.fn>;
    };
    customerCreditProfile: {
      findUnique: ReturnType<typeof vi.fn>;
      findUniqueOrThrow: ReturnType<typeof vi.fn>;
      create: ReturnType<typeof vi.fn>;
      update: ReturnType<typeof vi.fn>;
    };
    salesEnquiry: { count: ReturnType<typeof vi.fn> };
    quotation: { count: ReturnType<typeof vi.fn> };
    booking: { count: ReturnType<typeof vi.fn> };
    job: { count: ReturnType<typeof vi.fn> };
    journalEntryLine: { count: ReturnType<typeof vi.fn> };
    auditLog: { create: ReturnType<typeof vi.fn> };
  };

  let prismaMock: {
    $transaction: ReturnType<typeof vi.fn>;
    customer: {
      findMany: ReturnType<typeof vi.fn>;
      count: ReturnType<typeof vi.fn>;
      findUnique: ReturnType<typeof vi.fn>;
    };
    customerCreditProfile: {
      findUnique: ReturnType<typeof vi.fn>;
    };
  };

  let service: CustomersService;

  beforeEach(() => {
    txMock = {
      $executeRaw: vi.fn().mockResolvedValue(1),
      $queryRaw: vi.fn().mockResolvedValue([]),
      customer: {
        findUnique: vi.fn().mockResolvedValue(null),
        findUniqueOrThrow: vi.fn(),
        create: vi.fn(),
        update: vi.fn(),
      },
      customerCreditProfile: {
        findUnique: vi.fn().mockResolvedValue(null),
        findUniqueOrThrow: vi.fn(),
        create: vi.fn(),
        update: vi.fn(),
      },
      salesEnquiry: { count: vi.fn().mockResolvedValue(0) },
      quotation: { count: vi.fn().mockResolvedValue(0) },
      booking: { count: vi.fn().mockResolvedValue(0) },
      job: { count: vi.fn().mockResolvedValue(0) },
      journalEntryLine: { count: vi.fn().mockResolvedValue(0) },
      auditLog: { create: vi.fn().mockResolvedValue({}) },
    };

    prismaMock = {
      $transaction: vi.fn(
        async (fn: (tx: typeof txMock) => Promise<unknown>) => fn(txMock),
      ),
      customer: {
        findMany: vi.fn().mockResolvedValue([]),
        count: vi.fn().mockResolvedValue(0),
        findUnique: vi.fn().mockResolvedValue(null),
      },
      customerCreditProfile: {
        findUnique: vi.fn().mockResolvedValue(null),
      },
    };

    service = new CustomersService(prismaMock as unknown as PrismaService);
  });

  it('normalizes code, validates active geography & currency, creates customer and writes AuditLog', async () => {
    txMock.$queryRaw
      .mockResolvedValueOnce([{ id: countryId, is_active: true }])
      .mockResolvedValueOnce([{ id: stateId, country_id: countryId, is_active: true }])
      .mockResolvedValueOnce([
        { id: cityId, state_id: stateId, country_id: countryId, is_active: true },
      ])
      .mockResolvedValueOnce([{ id: currencyId, is_active: true }]);

    const createdRow = {
      id: customerId,
      code: 'CUST-001',
      name: 'Apex Trading',
      contactPerson: 'Ali',
      email: 'ali@apex.test',
      phone: '+965-1234',
      billingAddress: 'Kuwait City',
      countryId,
      stateId,
      cityId,
      taxRegistrationNo: 'TAX-99',
      defaultCurrencyId: currencyId,
      paymentTermsDays: 30,
      isActive: true,
    };
    txMock.customer.create.mockResolvedValue(createdRow);

    const result = await service.createCustomer(
      {
        code: ' cust-001 ',
        name: ' Apex Trading ',
        contactPerson: 'Ali',
        email: 'ali@apex.test',
        phone: '+965-1234',
        billingAddress: 'Kuwait City',
        countryId,
        stateId,
        cityId,
        taxRegistrationNo: 'TAX-99',
        defaultCurrencyId: currencyId,
        paymentTermsDays: 30,
      },
      actorId,
    );

    expect(result).toEqual(createdRow);
    expect(txMock.customer.create).toHaveBeenCalledWith(
      expect.objectContaining({
        data: expect.objectContaining({
          code: 'CUST-001',
          name: 'Apex Trading',
          createdById: actorId,
        }),
      }),
    );
    expect(txMock.auditLog.create).toHaveBeenCalledWith(
      expect.objectContaining({
        data: expect.objectContaining({
          userId: actorId,
          module: 'CUSTOMERS',
          action: 'CUSTOMER_CREATED',
        }),
      }),
    );
  });

  it('rejects geography hierarchy mismatches and inactive currency references', async () => {
    // State belongs to different country
    txMock.$queryRaw
      .mockResolvedValueOnce([{ id: countryId, is_active: true }])
      .mockResolvedValueOnce([
        { id: stateId, country_id: '99999999-9999-4999-8999-999999999999', is_active: true },
      ]);

    await expect(
      service.createCustomer(
        { code: 'C1', name: 'C1', countryId, stateId },
        actorId,
      ),
    ).rejects.toThrow(UnprocessableEntityException);

    // City belongs to state whose country != countryId (when stateId omitted)
    txMock.$queryRaw
      .mockResolvedValueOnce([{ id: countryId, is_active: true }])
      .mockResolvedValueOnce([
        {
          id: cityId,
          state_id: stateId,
          country_id: '99999999-9999-4999-8999-999999999999',
          is_active: true,
        },
      ]);

    await expect(
      service.createCustomer(
        { code: 'C2', name: 'C2', countryId, cityId },
        actorId,
      ),
    ).rejects.toThrow(UnprocessableEntityException);

    // Inactive currency
    txMock.$queryRaw.mockResolvedValueOnce([
      { id: currencyId, is_active: false },
    ]);

    await expect(
      service.createCustomer(
        { code: 'C3', name: 'C3', defaultCurrencyId: currencyId },
        actorId,
      ),
    ).rejects.toThrow(UnprocessableEntityException);
  });

  it('supports partial updates, explicit null clearing, and skips AuditLog on no-op update', async () => {
    const updatedAt = new Date('2026-12-04T10:00:00Z');
    txMock.customer.findUnique.mockResolvedValueOnce({
      id: customerId,
      countryId,
      stateId: null,
      cityId: null,
      defaultCurrencyId: currencyId,
      isActive: true,
      updatedAt,
    });
    txMock.$queryRaw
      .mockResolvedValueOnce([{ id: countryId, is_active: true }])
      .mockResolvedValueOnce([
        {
          id: customerId,
          code: 'CUST-001',
          name: 'Apex Trading',
          contact_person: 'Ali',
          email: 'ali@apex.test',
          phone: null,
          billing_address: null,
          country_id: countryId,
          state_id: null,
          city_id: null,
          tax_registration_no: null,
          default_currency_id: currencyId,
          payment_terms_days: 30,
          is_active: true,
          updated_at: updatedAt,
        },
      ]);
    txMock.customer.update.mockResolvedValueOnce({
      id: customerId,
      code: 'CUST-001',
      name: 'Apex Updated',
      defaultCurrencyId: null,
    });

    await service.updateCustomer(
      customerId,
      { name: 'Apex Updated', defaultCurrencyId: null },
      actorId,
    );

    expect(txMock.customer.update).toHaveBeenCalledWith(
      expect.objectContaining({
        data: expect.objectContaining({
          name: 'Apex Updated',
          defaultCurrencyId: null,
          countryId,
          paymentTermsDays: 30,
        }),
      }),
    );
    expect(txMock.auditLog.create).toHaveBeenCalledTimes(1);
    const auditArg = txMock.auditLog.create.mock.calls[0][0];
    const parsed = JSON.parse(auditArg.data.description);
    expect(parsed.before).toEqual({
      name: 'Apex Trading',
      defaultCurrencyId: currencyId,
    });
    expect(parsed.after).toEqual({
      name: 'Apex Updated',
      defaultCurrencyId: null,
    });

    // No-op update skips AuditLog
    txMock.auditLog.create.mockClear();
    txMock.customer.update.mockClear();
    txMock.customer.findUnique.mockResolvedValueOnce({
      id: customerId,
      countryId: null,
      stateId: null,
      cityId: null,
      defaultCurrencyId: null,
      isActive: true,
      updatedAt,
    });
    txMock.$queryRaw.mockResolvedValueOnce([
      {
        id: customerId,
        code: 'CUST-001',
        name: 'Apex Trading',
        contact_person: null,
        email: null,
        phone: null,
        billing_address: null,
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
    txMock.customer.findUniqueOrThrow.mockResolvedValueOnce({ id: customerId });

    await service.updateCustomer(customerId, {}, actorId);
    expect(txMock.customer.update).not.toHaveBeenCalled();
    expect(txMock.auditLog.create).not.toHaveBeenCalled();
  });

  it('blocks customer deactivation when active dependencies exist and succeeds when clean', async () => {
    txMock.$queryRaw.mockResolvedValueOnce([{ id: customerId, is_active: true }]);
    txMock.job.count.mockResolvedValueOnce(1);

    await expect(service.deactivateCustomer(customerId, actorId)).rejects.toThrow(
      ConflictException,
    );

    txMock.$queryRaw.mockResolvedValueOnce([{ id: customerId, is_active: true }]);
    txMock.job.count.mockResolvedValueOnce(0);
    txMock.customer.update.mockResolvedValueOnce({
      id: customerId,
      isActive: false,
    });

    const res = await service.deactivateCustomer(customerId, actorId);
    expect(res.isActive).toBe(false);
    expect(txMock.auditLog.create).toHaveBeenCalledWith(
      expect.objectContaining({
        data: expect.objectContaining({
          module: 'CUSTOMERS',
          action: 'CUSTOMER_DEACTIVATED',
        }),
      }),
    );
  });

  it('upserts credit profile with Decimal precision and enforces hold/release transitions', async () => {
    // Upsert create
    txMock.customerCreditProfile.findUnique.mockResolvedValueOnce(null);
    txMock.$queryRaw
      .mockResolvedValueOnce([{ id: currencyId, is_active: true }])
      .mockResolvedValueOnce([{ id: customerId, is_active: true }])
      .mockResolvedValueOnce([]);
    txMock.customerCreditProfile.create.mockResolvedValueOnce({
      id: profileId,
      customerId,
      currencyId,
      creditLimit: new Prisma.Decimal('12500.5000'),
      paymentTermsDays: 45,
      isOnHold: false,
    });

    const createdProfile = await service.upsertCustomerCreditProfile(
      customerId,
      { currencyId, creditLimit: '12500.5000', paymentTermsDays: 45 },
      actorId,
    );
    expect(createdProfile.creditLimit.toString()).toBe('12500.5');
    expect(txMock.auditLog.create).toHaveBeenCalledWith(
      expect.objectContaining({
        data: expect.objectContaining({
          module: 'CUSTOMER_CREDIT',
          action: 'CUSTOMER_CREDIT_PROFILE_CREATED',
        }),
      }),
    );

    // Hold when missing profile -> 404
    txMock.$queryRaw
      .mockResolvedValueOnce([{ id: customerId, is_active: true }])
      .mockResolvedValueOnce([]);
    await expect(
      service.holdCustomerCredit(customerId, { holdReason: 'Overdue' }, actorId),
    ).rejects.toThrow(NotFoundException);

    // Release when not on hold -> 409
    txMock.$queryRaw
      .mockResolvedValueOnce([{ id: customerId, is_active: true }])
      .mockResolvedValueOnce([
        {
          id: profileId,
          customer_id: customerId,
          currency_id: currencyId,
          credit_limit: '12500.5000',
          payment_terms_days: 45,
          is_on_hold: false,
          hold_reason: null,
          hold_at: null,
          hold_by_id: null,
          released_at: null,
          released_by_id: null,
          updated_at: new Date(),
        },
      ]);
    await expect(
      service.releaseCustomerCredit(customerId, actorId),
    ).rejects.toThrow(ConflictException);
  });
});
