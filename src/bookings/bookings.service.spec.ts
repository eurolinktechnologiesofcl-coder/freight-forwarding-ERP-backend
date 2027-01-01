import {
  ConflictException,
  NotFoundException,
  UnprocessableEntityException,
} from '@nestjs/common';
import {
  BookingStatus,
  JobBudgetStatus,
  JobCreditCheckStatus,
  JobOperationalStatus,
  Prisma,
  QuotationStatus,
  QuotationVersionStatus,
  TransportMode,
} from '@prisma/client';
import { vi } from 'vitest';
import type { PrismaService } from '../database/prisma.service.js';
import { BookingsService } from './bookings.service.js';

describe('BookingsService (unit)', () => {
  const actorId = '11111111-1111-4111-8111-111111111111';
  const quotationId = '22222222-2222-4222-8222-222222222222';
  const versionId = '33333333-3333-4333-8333-333333333333';
  const customerId = '44444444-4444-4444-8444-444444444444';
  const enquiryId = '55555555-5555-4555-8555-555555555555';
  const originPortId = '66666666-6666-4666-8666-666666666666';
  const destinationPortId = '77777777-7777-4777-8777-777777777777';
  const incotermId = '88888888-8888-4888-8888-888888888888';
  const bookingId = '99999999-9999-4999-8999-999999999999';
  const jobId = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa';
  const currencyId = 'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb';

  function makeService(queryResponses: unknown[][]) {
    let queryIdx = 0;
    const tx = {
      $queryRaw: vi.fn().mockImplementation(() => {
        const res = queryResponses[queryIdx] ?? [];
        queryIdx += 1;
        return Promise.resolve(res);
      }),
      booking: {
        create: vi.fn().mockResolvedValue({
          id: bookingId,
          bookingNo: 'BKG-000001',
          quotationVersionId: versionId,
          customerId,
          branchId: null,
          mode: TransportMode.SEA,
          originPortId,
          destinationPortId,
          incotermId,
          status: BookingStatus.PENDING_CONFIRMATION,
          confirmedAt: null,
          createdById: actorId,
          job: null,
        }),
        update: vi.fn().mockResolvedValue({
          id: bookingId,
          bookingNo: 'BKG-000001',
          status: BookingStatus.CANCELLED,
        }),
        findUniqueOrThrow: vi.fn().mockResolvedValue({
          id: bookingId,
          bookingNo: 'BKG-000001',
          status: BookingStatus.CONFIRMED,
          confirmedAt: new Date(),
          job: {
            id: jobId,
            jobNo: 'JOB-202612-00001',
            operationalStatus: JobOperationalStatus.CREATED,
            budgetStatus: JobBudgetStatus.PENDING,
            creditCheckStatus: JobCreditCheckStatus.PENDING,
            budgetRevenueTotal: null,
            budgetCostTotal: null,
            currencyId,
            exchangeRateSnapshot: new Prisma.Decimal('1'),
            isCreditHold: false,
          },
        }),
      },
      job: {
        create: vi.fn().mockResolvedValue({
          id: jobId,
          jobNo: 'JOB-202612-00001',
          bookingId,
          customerId,
          budgetStatus: JobBudgetStatus.PENDING,
          creditCheckStatus: JobCreditCheckStatus.PENDING,
          budgetRevenueTotal: null,
          budgetCostTotal: null,
          operationalStatus: JobOperationalStatus.CREATED,
          isCreditHold: false,
        }),
      },
      auditLog: {
        create: vi.fn().mockResolvedValue({ id: 'audit-1' }),
      },
    };

    const prisma = {
      $transaction: vi.fn((cb: (client: typeof tx) => Promise<unknown>) =>
        cb(tx),
      ),
      booking: {
        findMany: vi.fn().mockResolvedValue([]),
        count: vi.fn().mockResolvedValue(0),
        findUnique: vi.fn().mockResolvedValue(null),
      },
    };

    return {
      service: new BookingsService(prisma as unknown as PrismaService),
      prisma,
      tx,
    };
  }

  it('converts a WON quotation with an approved, locked version and records AuditLog', async () => {
    const { service, tx } = makeService([
      [
        {
          id: quotationId,
          quotation_no: 'QTN-0001',
          enquiry_id: enquiryId,
          customer_id: customerId,
          approved_version_id: versionId,
          status: QuotationStatus.WON,
        },
      ],
      [
        {
          id: versionId,
          quotation_id: quotationId,
          version_no: 1,
          status: QuotationVersionStatus.APPROVED,
          is_locked: true,
        },
      ],
      [], // no existing active booking
      [{ id: customerId, is_active: true }],
      [
        {
          id: enquiryId,
          mode: TransportMode.SEA,
          origin_port_id: originPortId,
          destination_port_id: destinationPortId,
          incoterm_id: incotermId,
        },
      ],
      [{ id: originPortId, is_active: true }],
      [{ id: destinationPortId, is_active: true }],
      [{ id: incotermId, is_active: true }],
      [{ seq: 1n }],
    ]);

    const result = await service.createFromQuotation(quotationId, {}, actorId);

    expect(result.bookingNo).toBe('BKG-000001');
    expect(result.status).toBe(BookingStatus.PENDING_CONFIRMATION);
    expect(result.confirmedAt).toBeNull();
    expect(result.job).toBeNull();
    expect(tx.booking.create).toHaveBeenCalledWith(
      expect.objectContaining({
        data: expect.objectContaining({
          quotationVersionId: versionId,
          customerId,
          mode: TransportMode.SEA,
          status: BookingStatus.PENDING_CONFIRMATION,
          confirmedAt: null,
        }),
      }),
    );
    expect(tx.auditLog.create).toHaveBeenCalledWith({
      data: expect.objectContaining({
        userId: actorId,
        module: 'BOOKINGS',
        action: 'BOOKING_CREATED_FROM_QUOTATION',
      }),
    });
  });

  it('throws NotFoundException when quotation does not exist', async () => {
    const { service } = makeService([[]]);
    await expect(
      service.createFromQuotation(quotationId, {}, actorId),
    ).rejects.toThrow(NotFoundException);
  });

  it.each([
    QuotationStatus.DRAFT,
    QuotationStatus.PENDING_APPROVAL,
    QuotationStatus.APPROVED,
    QuotationStatus.SENT,
    QuotationStatus.LOST,
    QuotationStatus.EXPIRED,
  ])('rejects creating booking from %s quotation', async (status) => {
      const { service } = makeService([
        [
          {
            id: quotationId,
            quotation_no: 'QTN-0001',
            enquiry_id: enquiryId,
            customer_id: customerId,
            approved_version_id: versionId,
            status,
          },
        ],
      ]);

      await expect(
        service.createFromQuotation(quotationId, {}, actorId),
      ).rejects.toThrow(ConflictException);
    },
  );

  it('rejects quotation with no approvedVersionId', async () => {
    const { service } = makeService([
      [
        {
          id: quotationId,
          quotation_no: 'QTN-0001',
          enquiry_id: enquiryId,
          customer_id: customerId,
          approved_version_id: null,
          status: QuotationStatus.WON,
        },
      ],
    ]);

    await expect(
      service.createFromQuotation(quotationId, {}, actorId),
    ).rejects.toThrow(UnprocessableEntityException);
  });

  it('rejects when approved version is not APPROVED or not locked', async () => {
    const { service } = makeService([
      [
        {
          id: quotationId,
          quotation_no: 'QTN-0001',
          enquiry_id: enquiryId,
          customer_id: customerId,
          approved_version_id: versionId,
          status: QuotationStatus.WON,
        },
      ],
      [
        {
          id: versionId,
          quotation_id: quotationId,
          version_no: 1,
          status: QuotationVersionStatus.APPROVED,
          is_locked: false,
        },
      ],
    ]);

    await expect(
      service.createFromQuotation(quotationId, {}, actorId),
    ).rejects.toThrow(ConflictException);
  });

  it('rejects duplicate active booking with ConflictException', async () => {
    const { service } = makeService([
      [
        {
          id: quotationId,
          quotation_no: 'QTN-0001',
          enquiry_id: enquiryId,
          customer_id: customerId,
          approved_version_id: versionId,
          status: QuotationStatus.WON,
        },
      ],
      [
        {
          id: versionId,
          quotation_id: quotationId,
          version_no: 1,
          status: QuotationVersionStatus.APPROVED,
          is_locked: true,
        },
      ],
      [
        {
          id: bookingId,
          booking_no: 'BKG-000001',
          quotation_version_id: versionId,
          status: BookingStatus.PENDING_CONFIRMATION,
        },
      ],
    ]);

    await expect(
      service.createFromQuotation(quotationId, {}, actorId),
    ).rejects.toThrow(ConflictException);
  });

  it('maps Prisma P2002 unique constraint violation to ConflictException', async () => {
    const { service, tx } = makeService([
      [
        {
          id: quotationId,
          quotation_no: 'QTN-0001',
          enquiry_id: enquiryId,
          customer_id: customerId,
          approved_version_id: versionId,
          status: QuotationStatus.WON,
        },
      ],
      [
        {
          id: versionId,
          quotation_id: quotationId,
          version_no: 1,
          status: QuotationVersionStatus.APPROVED,
          is_locked: true,
        },
      ],
      [],
      [{ id: customerId, is_active: true }],
      [
        {
          id: enquiryId,
          mode: TransportMode.SEA,
          origin_port_id: null,
          destination_port_id: null,
          incoterm_id: null,
        },
      ],
      [{ seq: 1n }],
    ]);

    tx.booking.create.mockRejectedValueOnce(
      new Prisma.PrismaClientKnownRequestError('Unique constraint failed', {
        code: 'P2002',
        clientVersion: '6.19.3',
      }),
    );

    await expect(
      service.createFromQuotation(quotationId, {}, actorId),
    ).rejects.toThrow(ConflictException);
  });

  it('rejects quotation without linked customer', async () => {
    const { service } = makeService([
      [
        {
          id: quotationId,
          quotation_no: 'QTN-0001',
          enquiry_id: enquiryId,
          customer_id: null,
          approved_version_id: versionId,
          status: QuotationStatus.WON,
        },
      ],
      [
        {
          id: versionId,
          quotation_id: quotationId,
          version_no: 1,
          status: QuotationVersionStatus.APPROVED,
          is_locked: true,
        },
      ],
      [],
    ]);

    await expect(
      service.createFromQuotation(quotationId, {}, actorId),
    ).rejects.toThrow(UnprocessableEntityException);
  });

  it('rejects inactive customer', async () => {
    const { service } = makeService([
      [
        {
          id: quotationId,
          quotation_no: 'QTN-0001',
          enquiry_id: enquiryId,
          customer_id: customerId,
          approved_version_id: versionId,
          status: QuotationStatus.WON,
        },
      ],
      [
        {
          id: versionId,
          quotation_id: quotationId,
          version_no: 1,
          status: QuotationVersionStatus.APPROVED,
          is_locked: true,
        },
      ],
      [],
      [{ id: customerId, is_active: false }],
    ]);

    await expect(
      service.createFromQuotation(quotationId, {}, actorId),
    ).rejects.toThrow(UnprocessableEntityException);
  });

  it('cancels a PENDING_CONFIRMATION booking and records AuditLog', async () => {
    const { service, tx } = makeService([
      [
        {
          id: bookingId,
          booking_no: 'BKG-000001',
          quotation_version_id: versionId,
          status: BookingStatus.PENDING_CONFIRMATION,
        },
      ],
      [], // no Job exists
    ]);

    const result = await service.cancelBooking(
      bookingId,
      { reason: 'Customer deferred shipment' },
      actorId,
    );

    expect(result.status).toBe(BookingStatus.CANCELLED);
    expect(tx.auditLog.create).toHaveBeenCalledWith({
      data: expect.objectContaining({
        userId: actorId,
        module: 'BOOKINGS',
        action: 'BOOKING_CANCELLED',
      }),
    });
  });

  it('rejects cancelling an already CANCELLED booking', async () => {
    const { service } = makeService([
      [
        {
          id: bookingId,
          booking_no: 'BKG-000001',
          quotation_version_id: versionId,
          status: BookingStatus.CANCELLED,
        },
      ],
    ]);

    await expect(
      service.cancelBooking(bookingId, {}, actorId),
    ).rejects.toThrow(ConflictException);
  });

  it('confirms a PENDING_CONFIRMATION booking with null costingVersionId, leaves budget/credit PENDING, and creates no zero-cost rows', async () => {
    const { service, tx } = makeService([
      [{ id: bookingId, quotation_id: quotationId }],
      [
        {
          id: quotationId,
          quotation_no: 'QTN-0001',
          enquiry_id: enquiryId,
          customer_id: customerId,
          approved_version_id: versionId,
          status: QuotationStatus.WON,
        },
      ],
      [{ quotation_version_id: versionId }],
      [
        {
          id: versionId,
          quotation_id: quotationId,
          version_no: 1,
          costing_version_id: null,
          currency_id: currencyId,
          exchange_rate_snapshot: new Prisma.Decimal('1'),
          status: QuotationVersionStatus.APPROVED,
          is_locked: true,
        },
      ],
      [
        {
          id: bookingId,
          booking_no: 'BKG-000001',
          quotation_version_id: versionId,
          customer_id: customerId,
          branch_id: null,
          mode: TransportMode.SEA,
          origin_port_id: originPortId,
          destination_port_id: destinationPortId,
          incoterm_id: incotermId,
          status: BookingStatus.PENDING_CONFIRMATION,
        },
      ],
      [], // no existing job
      [{ id: customerId, is_active: true }],
      [{ id: currencyId, is_active: true }],
      [{ id: originPortId, is_active: true }],
      [{ id: destinationPortId, is_active: true }],
      [{ seq: 1n }],
    ]);

    const result = await service.confirmBooking(bookingId, actorId);

    expect(result.status).toBe(BookingStatus.CONFIRMED);
    expect(result.job?.budgetStatus).toBe(JobBudgetStatus.PENDING);
    expect(result.job?.creditCheckStatus).toBe(JobCreditCheckStatus.PENDING);
    expect(result.job?.budgetRevenueTotal).toBeNull();
    expect(result.job?.budgetCostTotal).toBeNull();
    expect(result.job?.isCreditHold).toBe(false);
    expect(tx.job.create).toHaveBeenCalledWith({
      data: expect.objectContaining({
        bookingId,
        customerId,
        currencyId,
        budgetRevenueTotal: null,
        budgetCostTotal: null,
        budgetStatus: JobBudgetStatus.PENDING,
        creditCheckStatus: JobCreditCheckStatus.PENDING,
        operationalStatus: JobOperationalStatus.CREATED,
        isCreditHold: false,
      }),
    });
    expect(tx.auditLog.create).toHaveBeenCalledTimes(2);
  });

  it.each([BookingStatus.CONFIRMED, BookingStatus.CANCELLED])(
    'rejects confirming booking in %s status',
    async (status) => {
      const { service } = makeService([
        [{ id: bookingId, quotation_id: quotationId }],
        [
          {
            id: quotationId,
            quotation_no: 'QTN-0001',
            enquiry_id: enquiryId,
            customer_id: customerId,
            approved_version_id: versionId,
            status: QuotationStatus.WON,
          },
        ],
        [{ quotation_version_id: versionId }],
        [
          {
            id: versionId,
            quotation_id: quotationId,
            version_no: 1,
            costing_version_id: null,
            currency_id: currencyId,
            exchange_rate_snapshot: new Prisma.Decimal('1'),
            status: QuotationVersionStatus.APPROVED,
            is_locked: true,
          },
        ],
        [
          {
            id: bookingId,
            booking_no: 'BKG-000001',
            quotation_version_id: versionId,
            customer_id: customerId,
            branch_id: null,
            mode: TransportMode.SEA,
            origin_port_id: originPortId,
            destination_port_id: destinationPortId,
            incoterm_id: incotermId,
            status,
          },
        ],
      ]);

      await expect(service.confirmBooking(bookingId, actorId)).rejects.toThrow(
        ConflictException,
      );
    },
  );

  it('rejects confirming booking when Job already exists', async () => {
    const { service } = makeService([
      [{ id: bookingId, quotation_id: quotationId }],
      [
        {
          id: quotationId,
          quotation_no: 'QTN-0001',
          enquiry_id: enquiryId,
          customer_id: customerId,
          approved_version_id: versionId,
          status: QuotationStatus.WON,
        },
      ],
      [{ quotation_version_id: versionId }],
      [
        {
          id: versionId,
          quotation_id: quotationId,
          version_no: 1,
          costing_version_id: null,
          currency_id: currencyId,
          exchange_rate_snapshot: new Prisma.Decimal('1'),
          status: QuotationVersionStatus.APPROVED,
          is_locked: true,
        },
      ],
      [
        {
          id: bookingId,
          booking_no: 'BKG-000001',
          quotation_version_id: versionId,
          customer_id: customerId,
          branch_id: null,
          mode: TransportMode.SEA,
          origin_port_id: originPortId,
          destination_port_id: destinationPortId,
          incoterm_id: incotermId,
          status: BookingStatus.PENDING_CONFIRMATION,
        },
      ],
      [{ id: jobId, job_no: 'JOB-202612-00001' }],
    ]);

    await expect(service.confirmBooking(bookingId, actorId)).rejects.toThrow(
      ConflictException,
    );
  });

  it('rejects confirming booking when quotation approvedVersionId no longer matches or customer is inactive', async () => {
    const { service: mismatchedService } = makeService([
      [{ id: bookingId, quotation_id: quotationId }],
      [
        {
          id: quotationId,
          quotation_no: 'QTN-0001',
          enquiry_id: enquiryId,
          customer_id: customerId,
          approved_version_id: 'cccccccc-cccc-4ccc-8ccc-cccccccccccc',
          status: QuotationStatus.WON,
        },
      ],
      [{ quotation_version_id: versionId }],
      [
        {
          id: versionId,
          quotation_id: quotationId,
          version_no: 1,
          costing_version_id: null,
          currency_id: currencyId,
          exchange_rate_snapshot: new Prisma.Decimal('1'),
          status: QuotationVersionStatus.APPROVED,
          is_locked: true,
        },
      ],
      [
        {
          id: bookingId,
          booking_no: 'BKG-000001',
          quotation_version_id: versionId,
          customer_id: customerId,
          branch_id: null,
          mode: TransportMode.SEA,
          origin_port_id: originPortId,
          destination_port_id: destinationPortId,
          incoterm_id: incotermId,
          status: BookingStatus.PENDING_CONFIRMATION,
        },
      ],
      [],
    ]);

    await expect(
      mismatchedService.confirmBooking(bookingId, actorId),
    ).rejects.toThrow(ConflictException);

    const { service: inactiveCustService } = makeService([
      [{ id: bookingId, quotation_id: quotationId }],
      [
        {
          id: quotationId,
          quotation_no: 'QTN-0001',
          enquiry_id: enquiryId,
          customer_id: customerId,
          approved_version_id: versionId,
          status: QuotationStatus.WON,
        },
      ],
      [{ quotation_version_id: versionId }],
      [
        {
          id: versionId,
          quotation_id: quotationId,
          version_no: 1,
          costing_version_id: null,
          currency_id: currencyId,
          exchange_rate_snapshot: new Prisma.Decimal('1'),
          status: QuotationVersionStatus.APPROVED,
          is_locked: true,
        },
      ],
      [
        {
          id: bookingId,
          booking_no: 'BKG-000001',
          quotation_version_id: versionId,
          customer_id: customerId,
          branch_id: null,
          mode: TransportMode.SEA,
          origin_port_id: originPortId,
          destination_port_id: destinationPortId,
          incoterm_id: incotermId,
          status: BookingStatus.PENDING_CONFIRMATION,
        },
      ],
      [],
      [{ id: customerId, is_active: false }],
    ]);

    await expect(
      inactiveCustService.confirmBooking(bookingId, actorId),
    ).rejects.toThrow(UnprocessableEntityException);
  });

  describe('confirmBooking quotationCarrierCharges snapshot', () => {
    function makeConfirmResponses(overrides?: {
      courierCharges?: Prisma.Decimal | string | null;
      versionTotalAmount?: Prisma.Decimal | string | null;
      exchangeRateSnapshot?: Prisma.Decimal;
    }) {
      return [
        [{ id: bookingId, quotation_id: quotationId }],
        [
          {
            id: quotationId,
            quotation_no: 'QTN-2026-0001',
            enquiry_id: enquiryId,
            customer_id: customerId,
            approved_version_id: versionId,
            status: QuotationStatus.WON,
            courier_charges: overrides?.courierCharges ?? null,
          },
        ],
        [{ quotation_version_id: versionId }],
        [
          {
            id: versionId,
            quotation_id: quotationId,
            version_no: 1,
            costing_version_id: null,
            currency_id: currencyId,
            exchange_rate_snapshot:
              overrides?.exchangeRateSnapshot ?? new Prisma.Decimal('0.332223'),
            total_amount: overrides?.versionTotalAmount ?? null,
            status: QuotationVersionStatus.APPROVED,
            is_locked: true,
          },
        ],
        [
          {
            id: bookingId,
            booking_no: 'BKG-000199',
            quotation_version_id: versionId,
            customer_id: customerId,
            branch_id: null,
            mode: TransportMode.SEA,
            origin_port_id: originPortId,
            destination_port_id: destinationPortId,
            incoterm_id: incotermId,
            status: BookingStatus.PENDING_CONFIRMATION,
          },
        ],
        [], // no existing job
        [{ id: customerId, is_active: true }],
        [{ id: currencyId, is_active: true }],
        [{ id: originPortId, is_active: true }],
        [{ id: destinationPortId, is_active: true }],
        [{ seq: 1n }],
      ];
    }

    it('stores QuotationVersion.total_amount (INR 2,000) in quotationCarrierCharges for header-only approved quotation without creating JobBudgetLine', async () => {
      const { service, tx } = makeService(
        makeConfirmResponses({
          courierCharges: new Prisma.Decimal('2000'),
          versionTotalAmount: new Prisma.Decimal('2000'),
        }),
      );
      const txAny = tx as Record<string, unknown>;
      txAny.quotationLine = { findMany: vi.fn().mockResolvedValue([]) };
      txAny.jobBudgetLine = { createMany: vi.fn() };

      const result = await service.confirmBooking(bookingId, actorId);

      expect(result.status).toBe(BookingStatus.CONFIRMED);
      expect(tx.job.create).toHaveBeenCalledWith({
        data: expect.objectContaining({
          currencyId,
          exchangeRateSnapshot: new Prisma.Decimal('0.332223'),
          quotationCarrierCharges: new Prisma.Decimal('2000'),
        }),
      });
      expect(
        (txAny.jobBudgetLine as { createMany: ReturnType<typeof vi.fn> })
          .createMany,
      ).not.toHaveBeenCalled();
    });

    it('sets quotationCarrierCharges to null when approved quotation has itemized quotation lines', async () => {
      const { service, tx } = makeService(
        makeConfirmResponses({
          courierCharges: new Prisma.Decimal('2000'),
          versionTotalAmount: new Prisma.Decimal('1500'),
        }),
      );
      const chargeCodeId = 'cccccccc-cccc-4ccc-8ccc-cccccccccccc';
      const txAny = tx as Record<string, unknown>;
      txAny.quotationLine = {
        findMany: vi.fn().mockResolvedValue([
          { chargeCodeId, lineTotal: new Prisma.Decimal('1500') },
        ]),
      };
      txAny.jobBudgetLine = { createMany: vi.fn().mockResolvedValue({ count: 1 }) };

      await service.confirmBooking(bookingId, actorId);

      expect(tx.job.create).toHaveBeenCalledWith({
        data: expect.objectContaining({
          quotationCarrierCharges: null,
          budgetRevenueTotal: new Prisma.Decimal('1500'),
        }),
      });
      expect(
        (txAny.jobBudgetLine as { createMany: ReturnType<typeof vi.fn> })
          .createMany,
      ).toHaveBeenCalledTimes(1);
    });

    it('uses locked approved version total_amount instead of mutable quotation.courier_charges header', async () => {
      const { service, tx } = makeService(
        makeConfirmResponses({
          courierCharges: new Prisma.Decimal('3500'),
          versionTotalAmount: new Prisma.Decimal('2000'),
        }),
      );
      const txAny = tx as Record<string, unknown>;
      txAny.quotationLine = { findMany: vi.fn().mockResolvedValue([]) };
      txAny.jobBudgetLine = { createMany: vi.fn() };

      await service.confirmBooking(bookingId, actorId);

      expect(tx.job.create).toHaveBeenCalledWith({
        data: expect.objectContaining({
          quotationCarrierCharges: new Prisma.Decimal('2000'),
        }),
      });
      expect(
        (txAny.jobBudgetLine as { createMany: ReturnType<typeof vi.fn> })
          .createMany,
      ).not.toHaveBeenCalled();
    });

    it('keeps quotationCarrierCharges null when approved version total_amount is null', async () => {
      const { service, tx } = makeService(
        makeConfirmResponses({
          courierCharges: null,
          versionTotalAmount: null,
        }),
      );
      const txAny = tx as Record<string, unknown>;
      txAny.quotationLine = { findMany: vi.fn().mockResolvedValue([]) };
      txAny.jobBudgetLine = { createMany: vi.fn() };

      await service.confirmBooking(bookingId, actorId);

      expect(tx.job.create).toHaveBeenCalledWith({
        data: expect.objectContaining({
          quotationCarrierCharges: null,
        }),
      });
      expect(
        (txAny.jobBudgetLine as { createMany: ReturnType<typeof vi.fn> })
          .createMany,
      ).not.toHaveBeenCalled();
    });
  });

  describe('generateBookingPdf', () => {
    it('renders persisted and fallback package CBM and Total CBM in Booking PDF', async () => {
      const bookingFindUnique = vi.fn().mockResolvedValue({
        id: bookingId,
        bookingNo: 'BKG-0001',
        bookingDate: new Date('2027-01-01T00:00:00.000Z'),
        createdAt: new Date('2027-01-01T00:00:00.000Z'),
        status: 'CONFIRMED',
        mode: 'SEA',
        customer: { name: 'Apex Co', code: 'CUS-0001' },
        originPort: { code: 'INMAA', name: 'Chennai' },
        destinationPort: { code: 'KWKWI', name: 'Kuwait' },
        incoterm: { code: 'FOB', name: 'Free on Board' },
        quotationVersion: {
          quotation: {
            quotationNo: 'QTN-2027-0001',
            enquiry: {
              cargoDescription: 'Machinery',
              commodityDescription: 'Parts',
              weight: new Prisma.Decimal('20.000'),
              packageCount: 2,
              packageDimensions: [
                {
                  packageNo: 1,
                  length: 100,
                  width: 50,
                  height: 40,
                  unit: 'cm',
                  weight: 12.5,
                  cbm: 0.2,
                },
                {
                  packageNo: 2,
                  length: 100,
                  width: 100,
                  height: 50,
                  unit: 'cm',
                  weight: 7.5,
                },
              ],
              lead: {
                notes: 'Handle with care',
                operationsDetails: { loadType: 'LCL' },
              },
            },
          },
        },
        job: {
          id: 'job-1',
          jobNo: 'SEA-01-2027-00001',
          status: 'CREATED',
          directDetails: null,
        },
      });
      const prismaMock = {
        booking: { findUnique: bookingFindUnique },
        jobBudgetLine: {
          findMany: vi.fn().mockResolvedValue([
            {
              quantity: '1',
              budgetCost: '450.00',
              chargeCode: { code: 'FRT', name: 'Ocean Freight' },
              vendor: { name: 'Overseas Agent Partner' },
              currency: { code: 'USD' },
            },
          ]),
        },
      } as never;
      const svc = new BookingsService(prismaMock);
      const pdf = await svc.generateBookingPdf(bookingId);
      const pdfText = pdf.buffer.toString('latin1');

      expect(pdf.filename).toBe('SEA-01-2027-00001.pdf');
      expect(pdfText).toContain('0.2000 CBM');
      expect(pdfText).toContain('Total CBM:');
      expect(pdfText).toContain('0.7000 CBM');
      expect(pdfText).toContain('APEX GLOBAL LOGISTICS');
      expect(pdfText).toContain('Office #5, Floor 5, Arbeed Gallery');
      expect(pdfText).toContain('Habib Munawer Street');
      expect(pdfText).toContain('Farwaniya - Kuwait');
      expect(pdfText).toContain('+965 55404634');
      expect(pdfText).toContain('info.kw@apexfls.com');
      expect(pdfText).toContain('450.00');
      expect(pdfText).not.toContain('Budget Revenue');
      expect(pdfText).not.toContain('Selling Rate');
      expect(pdfText).not.toContain('Profit');
      expect(pdfText).not.toContain('Margin');
    });

    it.each([
      QuotationStatus.DRAFT,
      QuotationStatus.PENDING_APPROVAL,
      QuotationStatus.APPROVED,
      QuotationStatus.SENT,
      QuotationStatus.LOST,
      QuotationStatus.EXPIRED,
    ])('rejects confirming booking when quotation status is %s', async (status) => {
      const { service } = makeService([
        [{ id: bookingId, quotation_id: quotationId }],
        [
          {
            id: quotationId,
            quotation_no: 'QTN-0001',
            enquiry_id: enquiryId,
            customer_id: customerId,
            approved_version_id: versionId,
            status,
          },
        ],
        [{ quotation_version_id: versionId }],
        [
          {
            id: versionId,
            quotation_id: quotationId,
            version_no: 1,
            costing_version_id: null,
            currency_id: currencyId,
            exchange_rate_snapshot: new Prisma.Decimal('1'),
            status: QuotationVersionStatus.APPROVED,
            is_locked: true,
          },
        ],
        [
          {
            id: bookingId,
            booking_no: 'BKG-000001',
            quotation_version_id: versionId,
            customer_id: customerId,
            branch_id: null,
            mode: TransportMode.SEA,
            origin_port_id: null,
            destination_port_id: null,
            incoterm_id: null,
            status: BookingStatus.PENDING_CONFIRMATION,
          },
        ],
        [],
      ]);

      await expect(
        service.confirmBooking(bookingId, actorId),
      ).rejects.toThrow(ConflictException);
    });

    it('records actual FINALIZED budgetStatus in JOB_CREATED_FROM_BOOKING audit log', async () => {
      const testBranchId = 'branch-1';
      const testOriginPortId = 'origin-port-1';
      const testDestinationPortId = 'dest-port-1';
      const { service, tx } = makeService([
        [{ id: bookingId, quotation_id: quotationId }],
        [
          {
            id: quotationId,
            quotation_no: 'QTN-0001',
            enquiry_id: enquiryId,
            customer_id: customerId,
            approved_version_id: versionId,
            status: QuotationStatus.WON,
            courier_charges: null,
          },
        ],
        [{ quotation_version_id: versionId }],
        [
          {
            id: versionId,
            quotation_id: quotationId,
            version_no: 1,
            costing_version_id: null,
            currency_id: currencyId,
            exchange_rate_snapshot: new Prisma.Decimal('1'),
            total_amount: new Prisma.Decimal('1500.00'),
            status: QuotationVersionStatus.APPROVED,
            is_locked: true,
          },
        ],
        [
          {
            id: bookingId,
            booking_no: 'BKG-000001',
            quotation_version_id: versionId,
            customer_id: customerId,
            branch_id: testBranchId,
            mode: TransportMode.SEA,
            origin_port_id: testOriginPortId,
            destination_port_id: testDestinationPortId,
            incoterm_id: null,
            status: BookingStatus.PENDING_CONFIRMATION,
          },
        ],
        [],
        [{ id: customerId, is_active: true }],
        [{ id: currencyId, is_active: true }],
        [{ id: testBranchId, is_active: true }],
        [{ id: testOriginPortId, is_active: true }],
        [{ id: testDestinationPortId, is_active: true }],
        [{ seq: 42n }],
      ]);

      const txAny = tx as Record<string, unknown>;
      txAny.quotationLine = {
        findMany: vi.fn().mockResolvedValue([
          {
            id: 'qline-1',
            chargeCodeId: 'cc-1',
            lineTotal: new Prisma.Decimal('1500.00'),
          },
        ]),
      };
      txAny.jobBudgetLine = { createMany: vi.fn() };
      tx.job.create.mockResolvedValue({
        id: 'job-finalized-1',
        jobNo: 'SEA-01-2027-00042',
        bookingId,
        customerId,
        currencyId,
        budgetStatus: JobBudgetStatus.FINALIZED,
        creditCheckStatus: JobCreditCheckStatus.PENDING,
        operationalStatus: JobOperationalStatus.CREATED,
      });

      await service.confirmBooking(bookingId, actorId);

      const jobAuditCall = tx.auditLog.create.mock.calls.find(
        (call) => call[0]?.data?.action === 'JOB_CREATED_FROM_BOOKING',
      );
      expect(jobAuditCall).toBeDefined();
      const desc = JSON.parse(jobAuditCall![0].data.description);
      expect(desc.budgetStatus).toBe(JobBudgetStatus.FINALIZED);
    });
  });
});
