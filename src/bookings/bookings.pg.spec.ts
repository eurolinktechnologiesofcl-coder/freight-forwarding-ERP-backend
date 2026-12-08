import {
  ConflictException,
  NotFoundException,
  UnprocessableEntityException,
} from '@nestjs/common';
import {
  BookingStatus,
  EnquiryStatus,
  JobBudgetStatus,
  JobCreditCheckStatus,
  JobOperationalStatus,
  PortType,
  PrismaClient,
  QuotationStatus,
  QuotationVersionStatus,
  TransportMode,
} from '@prisma/client';
import { randomUUID } from 'node:crypto';
import { vi } from 'vitest';
import { PrismaService } from '../database/prisma.service.js';
import { BookingsService } from './bookings.service.js';

const testDbUrl = process.env.TEST_DATABASE_URL;

describe.skipIf(!testDbUrl)('Bookings SAL-07 Slice 1 PG Integration', () => {
  let prisma: PrismaClient;
  let prisma2: PrismaClient;
  let bookingsService: BookingsService;
  let bookingsService2: BookingsService;

  const runSuffix = randomUUID().slice(0, 6).toUpperCase();
  const testStartTime = new Date();

  let actorId: string;
  let customerId: string;
  let inactiveCustomerId: string;
  let countryId: string;
  let originPortId: string;
  let destinationPortId: string;
  let inactivePortId: string;
  let incotermId: string;
  let baseCurrencyId: string;
  let enquiryId: string;

  const createdQuotationIds: string[] = [];
  const createdBookingIds: string[] = [];

  beforeAll(async () => {
    prisma = new PrismaClient();
    prisma2 = new PrismaClient();
    await prisma.$connect();
    await prisma2.$connect();

    bookingsService = new BookingsService(prisma as unknown as PrismaService);
    bookingsService2 = new BookingsService(prisma2 as unknown as PrismaService);

    const user = await prisma.user.create({
      data: {
        email: `bkg-sal07-${runSuffix.toLowerCase()}@example.com`,
        passwordHash: 'hashed-password',
        name: `Booking Tester ${runSuffix}`,
        isActive: true,
      },
    });
    actorId = user.id;

    const currency = await prisma.currency.findFirstOrThrow({
      where: { isBase: true, isActive: true },
    });
    baseCurrencyId = currency.id;

    const country = await prisma.country.create({
      data: {
        code: `B${runSuffix.slice(0, 2)}`,
        name: `Booking Country ${runSuffix}`,
        isActive: true,
      },
    });
    countryId = country.id;

    const originPort = await prisma.port.create({
      data: {
        code: `BO${runSuffix}`,
        name: `Origin Port ${runSuffix}`,
        portType: PortType.SEA,
        countryId,
        isActive: true,
      },
    });
    originPortId = originPort.id;

    const destinationPort = await prisma.port.create({
      data: {
        code: `BD${runSuffix}`,
        name: `Dest Port ${runSuffix}`,
        portType: PortType.SEA,
        countryId,
        isActive: true,
      },
    });
    destinationPortId = destinationPort.id;

    const inactivePort = await prisma.port.create({
      data: {
        code: `BI${runSuffix}`,
        name: `Inactive Port ${runSuffix}`,
        portType: PortType.SEA,
        countryId,
        isActive: false,
      },
    });
    inactivePortId = inactivePort.id;

    const incoterm = await prisma.incoterm.create({
      data: {
        code: `F${runSuffix.slice(0, 4)}`,
        name: `Incoterm ${runSuffix}`,
        isActive: true,
      },
    });
    incotermId = incoterm.id;

    const customer = await prisma.customer.create({
      data: {
        code: `BCUST-${runSuffix}`,
        name: `Booking Customer ${runSuffix}`,
        isActive: true,
      },
    });
    customerId = customer.id;

    const inactiveCustomer = await prisma.customer.create({
      data: {
        code: `BICUST-${runSuffix}`,
        name: `Inactive Booking Customer ${runSuffix}`,
        isActive: false,
      },
    });
    inactiveCustomerId = inactiveCustomer.id;

    const enquiry = await prisma.salesEnquiry.create({
      data: {
        enquiryNo: `ENQ-BKG-${runSuffix}`,
        customerId,
        originPortId,
        destinationPortId,
        mode: TransportMode.SEA,
        incotermId,
        status: EnquiryStatus.QUOTED,
        createdById: actorId,
      },
    });
    enquiryId = enquiry.id;
  });

  afterAll(async () => {
    if (createdBookingIds.length > 0) {
      await prisma.job.deleteMany({
        where: { bookingId: { in: createdBookingIds } },
      });
      await prisma.booking.deleteMany({
        where: { id: { in: createdBookingIds } },
      });
    }
    if (createdQuotationIds.length > 0) {
      await prisma.quotation.updateMany({
        where: { id: { in: createdQuotationIds } },
        data: { currentVersionId: null, approvedVersionId: null },
      });
      await prisma.quotationVersion.deleteMany({
        where: { quotationId: { in: createdQuotationIds } },
      });
      await prisma.quotation.deleteMany({
        where: { id: { in: createdQuotationIds } },
      });
    }
    if (actorId) {
      await prisma.auditLog.deleteMany({
        where: { userId: actorId, createdAt: { gte: testStartTime } },
      });
    }
    if (enquiryId) {
      await prisma.salesEnquiry.deleteMany({ where: { id: enquiryId } });
    }
    await prisma.salesEnquiry.deleteMany({
      where: { enquiryNo: { startsWith: `ENQ-BKG-${runSuffix}-` } },
    });
    const custIds = [customerId, inactiveCustomerId].filter(Boolean);
    if (custIds.length > 0) {
      await prisma.customer.deleteMany({
        where: { id: { in: custIds } },
      });
    }
    if (incotermId) {
      await prisma.incoterm.deleteMany({ where: { id: incotermId } });
    }
    const portIds = [originPortId, destinationPortId, inactivePortId].filter(
      Boolean,
    );
    if (portIds.length > 0) {
      await prisma.port.deleteMany({
        where: { id: { in: portIds } },
      });
    }
    if (countryId) {
      await prisma.country.deleteMany({ where: { id: countryId } });
    }
    if (actorId) {
      await prisma.user.deleteMany({ where: { id: actorId } });
    }

    await prisma.$disconnect();
    await prisma2.$disconnect();
  });

  async function createApprovedQuotation(opts?: {
    quotationStatus?: QuotationStatus;
    versionStatus?: QuotationVersionStatus;
    isLocked?: boolean;
    withApprovedVersionId?: boolean;
    customerId?: string | null;
    originPortId?: string | null;
    suffix?: string;
  }) {
    const tag = opts?.suffix ?? randomUUID().slice(0, 6).toUpperCase();
    let targetEnquiryId = enquiryId;
    if (opts?.originPortId !== undefined) {
      const customEnq = await prisma.salesEnquiry.create({
        data: {
          enquiryNo: `ENQ-BKG-${runSuffix}-${tag}`,
          customerId: opts.customerId ?? customerId,
          originPortId: opts.originPortId,
          destinationPortId,
          mode: TransportMode.SEA,
          incotermId,
          status: EnquiryStatus.QUOTED,
          createdById: actorId,
        },
      });
      targetEnquiryId = customEnq.id;
    }

    const quotation = await prisma.quotation.create({
      data: {
        quotationNo: `QTN-BKG-${runSuffix}-${tag}`,
        customerId:
          opts && 'customerId' in opts ? opts.customerId : customerId,
        enquiryId: targetEnquiryId,
        status: opts?.quotationStatus ?? QuotationStatus.APPROVED,
        createdById: actorId,
      },
    });
    createdQuotationIds.push(quotation.id);

    const version = await prisma.quotationVersion.create({
      data: {
        quotationId: quotation.id,
        versionNo: 1,
        currencyId: baseCurrencyId,
        exchangeRateSnapshot: 1,
        subtotal: 1000,
        taxTotal: 0,
        totalAmount: 1000,
        validUntil: new Date(Date.now() + 7 * 86400_000),
        status: opts?.versionStatus ?? QuotationVersionStatus.APPROVED,
        isLocked: opts?.isLocked ?? true,
        createdById: actorId,
        approvedById: actorId,
        approvedAt: new Date(),
      },
    });

    await prisma.quotation.update({
      where: { id: quotation.id },
      data: {
        currentVersionId: version.id,
        approvedVersionId:
          opts?.withApprovedVersionId === false ? null : version.id,
      },
    });

    return { quotation, version };
  }

  it('converts an APPROVED quotation without requiring WON, leaves Quotation status unchanged, and creates no Job', async () => {
    const { quotation, version } = await createApprovedQuotation({
      quotationStatus: QuotationStatus.APPROVED,
    });

    const booking = await bookingsService.createFromQuotation(
      quotation.id,
      {},
      actorId,
    );
    createdBookingIds.push(booking.id);

    expect(booking.bookingNo).toMatch(/^BKG-\d{6}$/);
    expect(booking.status).toBe(BookingStatus.PENDING_CONFIRMATION);
    expect(booking.confirmedAt).toBeNull();
    expect(booking.quotationVersionId).toBe(version.id);
    expect(booking.customerId).toBe(customerId);
    expect(booking.mode).toBe(TransportMode.SEA);
    expect(booking.originPortId).toBe(originPortId);
    expect(booking.destinationPortId).toBe(destinationPortId);
    expect(booking.incotermId).toBe(incotermId);
    expect(booking.job).toBeNull();

    const refreshedQuotation = await prisma.quotation.findUniqueOrThrow({
      where: { id: quotation.id },
    });
    expect(refreshedQuotation.status).toBe(QuotationStatus.APPROVED);

    const jobCount = await prisma.job.count({
      where: { bookingId: booking.id },
    });
    expect(jobCount).toBe(0);

    const audit = await prisma.auditLog.findFirst({
      where: {
        userId: actorId,
        module: 'BOOKINGS',
        action: 'BOOKING_CREATED_FROM_QUOTATION',
        description: { contains: booking.id },
      },
    });
    expect(audit).not.toBeNull();
  });

  it('converts a SENT quotation with an approved version without requiring WON', async () => {
    const { quotation } = await createApprovedQuotation({
      quotationStatus: QuotationStatus.SENT,
    });

    const booking = await bookingsService.createFromQuotation(
      quotation.id,
      {},
      actorId,
    );
    createdBookingIds.push(booking.id);

    expect(booking.status).toBe(BookingStatus.PENDING_CONFIRMATION);
    const refreshed = await prisma.quotation.findUniqueOrThrow({
      where: { id: quotation.id },
    });
    expect(refreshed.status).toBe(QuotationStatus.SENT);
  });

  it.each([QuotationStatus.LOST, QuotationStatus.EXPIRED])(
    'rejects conversion for %s quotation',
    async (status) => {
      const { quotation } = await createApprovedQuotation({
        quotationStatus: status,
      });

      await expect(
        bookingsService.createFromQuotation(quotation.id, {}, actorId),
      ).rejects.toThrow(ConflictException);
    },
  );

  it('rejects conversion when no approvedVersionId exists', async () => {
    const { quotation } = await createApprovedQuotation({
      quotationStatus: QuotationStatus.DRAFT,
      versionStatus: QuotationVersionStatus.DRAFT,
      isLocked: false,
      withApprovedVersionId: false,
    });

    await expect(
      bookingsService.createFromQuotation(quotation.id, {}, actorId),
    ).rejects.toThrow(UnprocessableEntityException);
  });

  it('rejects conversion when approved version is unlocked or not APPROVED', async () => {
    const { quotation: unlockedQ } = await createApprovedQuotation({
      versionStatus: QuotationVersionStatus.APPROVED,
      isLocked: false,
    });

    await expect(
      bookingsService.createFromQuotation(unlockedQ.id, {}, actorId),
    ).rejects.toThrow(ConflictException);

    const { quotation: unapprovedQ } = await createApprovedQuotation({
      versionStatus: QuotationVersionStatus.PENDING_APPROVAL,
      isLocked: true,
    });

    await expect(
      bookingsService.createFromQuotation(unapprovedQ.id, {}, actorId),
    ).rejects.toThrow(ConflictException);
  });

  it('rejects conversion when Customer is missing or inactive, or Port is inactive', async () => {
    const { quotation: noCustomerQ } = await createApprovedQuotation({
      customerId: null,
    });
    await expect(
      bookingsService.createFromQuotation(noCustomerQ.id, {}, actorId),
    ).rejects.toThrow(UnprocessableEntityException);

    const { quotation: inactiveCustQ } = await createApprovedQuotation({
      customerId: inactiveCustomerId,
    });
    await expect(
      bookingsService.createFromQuotation(inactiveCustQ.id, {}, actorId),
    ).rejects.toThrow(UnprocessableEntityException);

    const { quotation: inactivePortQ } = await createApprovedQuotation({
      originPortId: inactivePortId,
      suffix: 'INACTP',
    });
    await expect(
      bookingsService.createFromQuotation(inactivePortQ.id, {}, actorId),
    ).rejects.toThrow(UnprocessableEntityException);
  });

  it('rejects duplicate conversion with ConflictException, and allows re-conversion after cancellation', async () => {
    const { quotation } = await createApprovedQuotation();

    const first = await bookingsService.createFromQuotation(
      quotation.id,
      {},
      actorId,
    );
    createdBookingIds.push(first.id);

    await expect(
      bookingsService.createFromQuotation(quotation.id, {}, actorId),
    ).rejects.toThrow(ConflictException);

    const cancelled = await bookingsService.cancelBooking(
      first.id,
      { reason: 'Rebooking test' },
      actorId,
    );
    expect(cancelled.status).toBe(BookingStatus.CANCELLED);

    const cancelAudit = await prisma.auditLog.findFirst({
      where: {
        userId: actorId,
        module: 'BOOKINGS',
        action: 'BOOKING_CANCELLED',
        description: { contains: first.id },
      },
    });
    expect(cancelAudit).not.toBeNull();

    const second = await bookingsService.createFromQuotation(
      quotation.id,
      {},
      actorId,
    );
    createdBookingIds.push(second.id);
    expect(second.id).not.toBe(first.id);
    expect(second.bookingNo).not.toBe(first.bookingNo);
    expect(second.status).toBe(BookingStatus.PENDING_CONFIRMATION);
  });

  it('allows only one booking when two independent Prisma connections convert the same quotation concurrently', async () => {
    const { quotation } = await createApprovedQuotation();

    const results = await Promise.allSettled([
      bookingsService.createFromQuotation(quotation.id, {}, actorId),
      bookingsService2.createFromQuotation(quotation.id, {}, actorId),
    ]);

    const fulfilled = results.filter(
      (r): r is PromiseFulfilledResult<Awaited<ReturnType<BookingsService['createFromQuotation']>>> =>
        r.status === 'fulfilled',
    );
    const rejected = results.filter(
      (r): r is PromiseRejectedResult => r.status === 'rejected',
    );

    expect(fulfilled).toHaveLength(1);
    expect(rejected).toHaveLength(1);
    expect(rejected[0].reason).toBeInstanceOf(ConflictException);

    createdBookingIds.push(fulfilled[0].value.id);
  });

  it('generates unique booking numbers across concurrent conversions on independent connections', async () => {
    const quotations = await Promise.all([
      createApprovedQuotation(),
      createApprovedQuotation(),
      createApprovedQuotation(),
      createApprovedQuotation(),
    ]);

    const results = await Promise.all([
      bookingsService.createFromQuotation(quotations[0].quotation.id, {}, actorId),
      bookingsService2.createFromQuotation(quotations[1].quotation.id, {}, actorId),
      bookingsService.createFromQuotation(quotations[2].quotation.id, {}, actorId),
      bookingsService2.createFromQuotation(quotations[3].quotation.id, {}, actorId),
    ]);

    for (const b of results) {
      createdBookingIds.push(b.id);
    }

    const bookingNos = results.map((b) => b.bookingNo);
    expect(new Set(bookingNos).size).toBe(4);
    for (const no of bookingNos) {
      expect(no).toMatch(/^BKG-\d{6}$/);
    }
  });

  it('rolls back Booking creation if AuditLog write fails inside the transaction', async () => {
    const { quotation, version } = await createApprovedQuotation();

    const spy = vi
      .spyOn(
        bookingsService as unknown as { writeAuditLog: () => Promise<void> },
        'writeAuditLog',
      )
      .mockRejectedValueOnce(new Error('Simulated audit failure'));

    await expect(
      bookingsService.createFromQuotation(quotation.id, {}, actorId),
    ).rejects.toThrow('Simulated audit failure');

    spy.mockRestore();

    const persisted = await prisma.booking.findMany({
      where: { quotationVersionId: version.id },
    });
    expect(persisted).toHaveLength(0);
  });

  it('throws NotFoundException when getting or cancelling a non-existent booking', async () => {
    const missingId = randomUUID();
    await expect(bookingsService.getBookingById(missingId)).rejects.toThrow(
      NotFoundException,
    );
    await expect(
      bookingsService.cancelBooking(missingId, {}, actorId),
    ).rejects.toThrow(NotFoundException);
  });

  it('confirms a PENDING_CONFIRMATION booking, creates one Job with JOB-YYYYMM-NNNNN and PENDING budget/credit statuses, and preserves quotation snapshots', async () => {
    const { quotation, version } = await createApprovedQuotation({
      quotationStatus: QuotationStatus.APPROVED,
    });

    const booking = await bookingsService.createFromQuotation(
      quotation.id,
      {},
      actorId,
    );
    createdBookingIds.push(booking.id);

    const confirmed = await bookingsService.confirmBooking(booking.id, actorId);

    expect(confirmed.status).toBe(BookingStatus.CONFIRMED);
    expect(confirmed.confirmedAt).toBeInstanceOf(Date);
    expect(confirmed.job).not.toBeNull();
    expect(confirmed.job?.jobNo).toMatch(/^JOB-\d{6}-\d{5}$/);
    expect(confirmed.job?.operationalStatus).toBe(JobOperationalStatus.CREATED);
    expect(confirmed.job?.budgetStatus).toBe(JobBudgetStatus.PENDING);
    expect(confirmed.job?.creditCheckStatus).toBe(JobCreditCheckStatus.PENDING);
    expect(confirmed.job?.budgetRevenueTotal).toBeNull();
    expect(confirmed.job?.budgetCostTotal).toBeNull();
    expect(confirmed.job?.currencyId).toBe(baseCurrencyId);
    expect(confirmed.job?.isCreditHold).toBe(false);

    const dbJob = await prisma.job.findUniqueOrThrow({
      where: { bookingId: booking.id },
    });
    expect(dbJob.customerId).toBe(customerId);
    expect(dbJob.jobNo).toBe(confirmed.job?.jobNo);

    // Quotation & version financial snapshots remain untouched
    const refreshedVersion = await prisma.quotationVersion.findUniqueOrThrow({
      where: { id: version.id },
    });
    expect(refreshedVersion.totalAmount.toString()).toBe('1000');
    expect(refreshedVersion.costingVersionId).toBeNull();

    // AuditLog entries for both BOOKINGS and JOBS
    const bookingAudit = await prisma.auditLog.findFirst({
      where: {
        userId: actorId,
        module: 'BOOKINGS',
        action: 'BOOKING_CONFIRMED',
        description: { contains: booking.id },
      },
    });
    const jobAudit = await prisma.auditLog.findFirst({
      where: {
        userId: actorId,
        module: 'JOBS',
        action: 'JOB_CREATED_FROM_BOOKING',
        description: { contains: dbJob.id },
      },
    });
    expect(bookingAudit).not.toBeNull();
    expect(jobAudit).not.toBeNull();
  });

  it('rejects duplicate confirmation, cancelled booking confirmation, mismatched approvedVersionId, and unlocked version', async () => {
    const { quotation, version } = await createApprovedQuotation();
    const booking = await bookingsService.createFromQuotation(
      quotation.id,
      {},
      actorId,
    );
    createdBookingIds.push(booking.id);

    // Duplicate confirmation
    await bookingsService.confirmBooking(booking.id, actorId);
    await expect(
      bookingsService.confirmBooking(booking.id, actorId),
    ).rejects.toThrow(ConflictException);

    // Cancelled booking confirmation
    const { quotation: q2 } = await createApprovedQuotation();
    const b2 = await bookingsService.createFromQuotation(q2.id, {}, actorId);
    createdBookingIds.push(b2.id);
    await bookingsService.cancelBooking(b2.id, { reason: 'Cancelled' }, actorId);
    await expect(bookingsService.confirmBooking(b2.id, actorId)).rejects.toThrow(
      ConflictException,
    );

    // Mismatched approvedVersionId
    const { quotation: q3 } = await createApprovedQuotation();
    const b3 = await bookingsService.createFromQuotation(q3.id, {}, actorId);
    createdBookingIds.push(b3.id);
    await prisma.quotation.update({
      where: { id: q3.id },
      data: { approvedVersionId: null },
    });
    await expect(bookingsService.confirmBooking(b3.id, actorId)).rejects.toThrow(
      ConflictException,
    );

    // Unlocked version
    const { quotation: q4, version: v4 } = await createApprovedQuotation();
    const b4 = await bookingsService.createFromQuotation(q4.id, {}, actorId);
    createdBookingIds.push(b4.id);
    await prisma.quotationVersion.update({
      where: { id: v4.id },
      data: { isLocked: false },
    });
    await expect(bookingsService.confirmBooking(b4.id, actorId)).rejects.toThrow(
      ConflictException,
    );

    // Confirm original versionId was unaffected
    expect(version.id).toBeDefined();
  });

  it('allows only one Job when two independent Prisma connections confirm the same booking concurrently', async () => {
    const { quotation } = await createApprovedQuotation();
    const booking = await bookingsService.createFromQuotation(
      quotation.id,
      {},
      actorId,
    );
    createdBookingIds.push(booking.id);

    const results = await Promise.allSettled([
      bookingsService.confirmBooking(booking.id, actorId),
      bookingsService2.confirmBooking(booking.id, actorId),
    ]);

    const fulfilled = results.filter((r) => r.status === 'fulfilled');
    const rejected = results.filter(
      (r): r is PromiseRejectedResult => r.status === 'rejected',
    );

    expect(fulfilled).toHaveLength(1);
    expect(rejected).toHaveLength(1);
    expect(rejected[0].reason).toBeInstanceOf(ConflictException);

    const jobs = await prisma.job.findMany({
      where: { bookingId: booking.id },
    });
    expect(jobs).toHaveLength(1);
  });

  it('generates unique JOB-YYYYMM-NNNNN numbers across concurrent confirmations on independent connections', async () => {
    const pairs = await Promise.all([
      createApprovedQuotation(),
      createApprovedQuotation(),
      createApprovedQuotation(),
      createApprovedQuotation(),
    ]);
    const bookings = await Promise.all(
      pairs.map((p) =>
        bookingsService.createFromQuotation(p.quotation.id, {}, actorId),
      ),
    );
    for (const b of bookings) {
      createdBookingIds.push(b.id);
    }

    const confirmed = await Promise.all([
      bookingsService.confirmBooking(bookings[0].id, actorId),
      bookingsService2.confirmBooking(bookings[1].id, actorId),
      bookingsService.confirmBooking(bookings[2].id, actorId),
      bookingsService2.confirmBooking(bookings[3].id, actorId),
    ]);

    const jobNos = confirmed.map((c) => c.job!.jobNo);
    expect(new Set(jobNos).size).toBe(4);
    for (const jobNo of jobNos) {
      expect(jobNo).toMatch(/^JOB-\d{6}-\d{5}$/);
    }
  });

  it('rolls back Booking confirmation and Job creation if AuditLog write fails inside the transaction', async () => {
    const { quotation } = await createApprovedQuotation();
    const booking = await bookingsService.createFromQuotation(
      quotation.id,
      {},
      actorId,
    );
    createdBookingIds.push(booking.id);

    const spy = vi
      .spyOn(
        bookingsService as unknown as { writeAuditLog: () => Promise<void> },
        'writeAuditLog',
      )
      .mockRejectedValueOnce(new Error('Simulated confirm audit failure'));

    await expect(
      bookingsService.confirmBooking(booking.id, actorId),
    ).rejects.toThrow('Simulated confirm audit failure');

    spy.mockRestore();

    const refreshedBooking = await prisma.booking.findUniqueOrThrow({
      where: { id: booking.id },
    });
    expect(refreshedBooking.status).toBe(BookingStatus.PENDING_CONFIRMATION);
    expect(refreshedBooking.confirmedAt).toBeNull();

    const jobs = await prisma.job.findMany({
      where: { bookingId: booking.id },
    });
    expect(jobs).toHaveLength(0);
  });
});
