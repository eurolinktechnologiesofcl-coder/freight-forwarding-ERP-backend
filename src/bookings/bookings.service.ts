import {
  ConflictException,
  Injectable,
  NotFoundException,
  UnprocessableEntityException,
} from '@nestjs/common';
import {
  BookingStatus,
  JobBudgetLineApprovalStatus,
  JobBudgetLineSource,
  JobBudgetStatus,
  JobCreditCheckStatus,
  JobOperationalStatus,
  Prisma,
  QuotationStatus,
  QuotationVersionStatus,
  TransportMode,
} from '@prisma/client';
import { PrismaService } from '../database/prisma.service.js';
import { buildJobBookingPdf } from '../jobs/job-pdf.util.js';
import { formatQuotationFreightMode } from '../quotations/quotation-format.util.js';
import type { CancelBookingDto } from './dto/cancel-booking.dto.js';
import type { CreateBookingFromQuotationDto } from './dto/create-booking-from-quotation.dto.js';
import type { ListBookingsQueryDto } from './dto/list-bookings-query.dto.js';

export interface PaginationMeta {
  page: number;
  limit: number;
  total: number;
  totalPages: number;
}

export interface PaginatedResult<T> {
  data: T[];
  meta: PaginationMeta;
}

interface LockedQuotationRow {
  id: string;
  quotation_no: string;
  enquiry_id: string;
  customer_id: string | null;
  approved_version_id: string | null;
  status: QuotationStatus;
  courier_charges?: Prisma.Decimal | string | null;
}

interface LockedQuotationVersionRow {
  id: string;
  quotation_id: string;
  version_no: number;
  costing_version_id: string | null;
  currency_id: string;
  exchange_rate_snapshot: Prisma.Decimal | string;
  total_amount?: Prisma.Decimal | string | null;
  status: QuotationVersionStatus;
  is_locked: boolean;
}

interface LockedActiveRow {
  id: string;
  is_active: boolean;
}

interface LockedEnquiryRow {
  id: string;
  mode: TransportMode;
  origin_port_id: string | null;
  destination_port_id: string | null;
  incoterm_id: string | null;
}

interface LockedBookingRow {
  id: string;
  booking_no: string;
  quotation_version_id: string;
  customer_id: string;
  branch_id: string | null;
  mode: TransportMode;
  origin_port_id: string | null;
  destination_port_id: string | null;
  incoterm_id: string | null;
  status: BookingStatus;
}

const bookingInclude = {
  quotationVersion: {
    select: {
      id: true,
      quotationId: true,
      versionNo: true,
      status: true,
      isLocked: true,
      validUntil: true,
      currencyId: true,
      subtotal: true,
      taxTotal: true,
      totalAmount: true,
      quotation: {
        select: {
          id: true,
          quotationNo: true,
          status: true,
          enquiryId: true,
          enquiry: {
            select: {
              id: true,
              enquiryNo: true,
              cargoDescription: true,
              commodityDescription: true,
              weight: true,
              packageCount: true,
              packageDimensions: true,
              lead: {
                select: {
                  id: true,
                  customerName: true,
                  origin: true,
                  destination: true,
                  notes: true,
                  operationsDetails: true,
                },
              },
            },
          },
        },
      },
    },
  },
  customer: {
    select: {
      id: true,
      code: true,
      name: true,
      isActive: true,
    },
  },
  branch: {
    select: {
      id: true,
      code: true,
      name: true,
    },
  },
  originPort: {
    select: {
      id: true,
      code: true,
      name: true,
    },
  },
  destinationPort: {
    select: {
      id: true,
      code: true,
      name: true,
    },
  },
  incoterm: {
    select: {
      id: true,
      code: true,
      name: true,
    },
  },
  createdBy: {
    select: {
      id: true,
      email: true,
      name: true,
    },
  },
  job: {
    select: {
      id: true,
      jobNo: true,
      operationalStatus: true,
      budgetStatus: true,
      creditCheckStatus: true,
      budgetRevenueTotal: true,
      budgetCostTotal: true,
      currencyId: true,
      exchangeRateSnapshot: true,
      isCreditHold: true,
    },
  },
} satisfies Prisma.BookingInclude;

const APEX_KUWAIT_BOOKING_CONTACT = {
  contactName: 'APEX GLOBAL LOGISTICS',
  phone: '+965 55404634',
  email: 'info.kw@apexfls.com',
} as const;

@Injectable()
export class BookingsService {
  constructor(private readonly prisma: PrismaService) {}

  async createFromQuotation(
    quotationId: string,
    dto: CreateBookingFromQuotationDto,
    actorId: string,
  ) {
    try {
      return await this.prisma.$transaction(async (tx) => {
        const quotationRows = await tx.$queryRaw<LockedQuotationRow[]>`
          SELECT id, quotation_no, enquiry_id, customer_id, approved_version_id, status, courier_charges
          FROM quotations
          WHERE id = ${quotationId}::uuid
          FOR UPDATE
        `;
        const quotation = quotationRows[0];
        if (!quotation) {
          throw new NotFoundException(`Quotation ${quotationId} not found`);
        }

        if (quotation.status !== QuotationStatus.WON) {
          throw new ConflictException(
            `Cannot convert Quotation ${quotation.quotation_no} with status ${quotation.status} to a booking; only WON quotations can be converted`,
          );
        }

        if (!quotation.approved_version_id) {
          throw new UnprocessableEntityException(
            `Quotation ${quotation.quotation_no} does not have an approved version`,
          );
        }

        const versionRows = await tx.$queryRaw<LockedQuotationVersionRow[]>`
          SELECT id, quotation_id, version_no, status, is_locked
          FROM quotation_versions
          WHERE id = ${quotation.approved_version_id}::uuid
            AND quotation_id = ${quotationId}::uuid
          FOR UPDATE
        `;
        const approvedVersion = versionRows[0];
        if (!approvedVersion) {
          throw new UnprocessableEntityException(
            `Approved version ${quotation.approved_version_id} not found for Quotation ${quotation.quotation_no}`,
          );
        }

        if (
          approvedVersion.status !== QuotationVersionStatus.APPROVED ||
          !approvedVersion.is_locked
        ) {
          throw new ConflictException(
            `Quotation version ${approvedVersion.id} must be APPROVED and locked before converting to a booking`,
          );
        }

        const existingActiveBookings = await tx.$queryRaw<LockedBookingRow[]>`
          SELECT id, booking_no, quotation_version_id, status
          FROM bookings
          WHERE quotation_version_id = ${approvedVersion.id}::uuid
            AND status IN ('PENDING_CONFIRMATION', 'CONFIRMED')
          ORDER BY id ASC
          FOR UPDATE
        `;
        if (existingActiveBookings.length > 0) {
          throw new ConflictException(
            `An active booking (${existingActiveBookings[0].booking_no}) already exists for quotation version ${approvedVersion.id}`,
          );
        }

        if (!quotation.customer_id) {
          throw new UnprocessableEntityException(
            `Quotation ${quotation.quotation_no} must have a linked customer before converting to a booking`,
          );
        }

        await this.assertCustomerActive(tx, quotation.customer_id);

        const enquiryRows = await tx.$queryRaw<LockedEnquiryRow[]>`
          SELECT id, mode, origin_port_id, destination_port_id, incoterm_id
          FROM sales_enquiries
          WHERE id = ${quotation.enquiry_id}::uuid
          FOR SHARE
        `;
        const enquiry = enquiryRows[0];
        if (!enquiry) {
          throw new UnprocessableEntityException(
            `SalesEnquiry ${quotation.enquiry_id} not found`,
          );
        }

        if (enquiry.origin_port_id) {
          await this.assertPortActive(
            tx,
            enquiry.origin_port_id,
            'Origin Port',
          );
        }
        if (enquiry.destination_port_id) {
          await this.assertPortActive(
            tx,
            enquiry.destination_port_id,
            'Destination Port',
          );
        }
        if (enquiry.incoterm_id) {
          await this.assertIncotermActive(tx, enquiry.incoterm_id);
        }
        if (dto.branchId) {
          await this.assertBranchActive(tx, dto.branchId);
        }

        const bookingNo = await this.allocateBookingNumber(tx);

        const created = await tx.booking.create({
          data: {
            bookingNo,
            quotationVersionId: approvedVersion.id,
            customerId: quotation.customer_id,
            branchId: dto.branchId ?? null,
            mode: enquiry.mode,
            originPortId: enquiry.origin_port_id,
            destinationPortId: enquiry.destination_port_id,
            incotermId: enquiry.incoterm_id,
            status: BookingStatus.PENDING_CONFIRMATION,
            confirmedAt: null,
            createdById: actorId,
          },
          include: bookingInclude,
        });

        await this.writeAuditLog(
          tx,
          actorId,
          'BOOKING_CREATED_FROM_QUOTATION',
          {
            entityType: 'Booking',
            entityId: created.id,
            bookingNo: created.bookingNo,
            quotationId: quotation.id,
            quotationNo: quotation.quotation_no,
            quotationStatus: quotation.status,
            quotationVersionId: approvedVersion.id,
            versionNo: approvedVersion.version_no,
            customerId: quotation.customer_id,
            status: created.status,
          },
        );

        return created;
      });
    } catch (error) {
      if (
        error instanceof Prisma.PrismaClientKnownRequestError &&
        error.code === 'P2002'
      ) {
        throw new ConflictException(
          `An active booking already exists for Quotation ${quotationId} or booking number conflicted`,
        );
      }
      throw error;
    }
  }

  async listBookings(
    query: ListBookingsQueryDto,
  ): Promise<PaginatedResult<Prisma.BookingGetPayload<{ include: typeof bookingInclude }>>> {
    const page = query.page ?? 1;
    const limit = query.limit ?? 50;
    const skip = (page - 1) * limit;

    const where: Prisma.BookingWhereInput = {};
    if (query.customerId) {
      where.customerId = query.customerId;
    }
    if (query.quotationVersionId) {
      where.quotationVersionId = query.quotationVersionId;
    }
    if (query.status) {
      where.status = query.status;
    }
    if (query.mode) {
      where.mode = query.mode;
    }
    if (query.search) {
      where.OR = [
        { bookingNo: { contains: query.search, mode: 'insensitive' } },
        { customer: { name: { contains: query.search, mode: 'insensitive' } } },
        { customer: { code: { contains: query.search, mode: 'insensitive' } } },
      ];
    }

    const [data, total] = await Promise.all([
      this.prisma.booking.findMany({
        where,
        include: bookingInclude,
        orderBy: [{ createdAt: 'desc' }, { id: 'desc' }],
        skip,
        take: limit,
      }),
      this.prisma.booking.count({ where }),
    ]);

    return {
      data,
      meta: {
        page,
        limit,
        total,
        totalPages: total === 0 ? 0 : Math.ceil(total / limit),
      },
    };
  }

  async getBookingById(id: string) {
    const booking = await this.prisma.booking.findUnique({
      where: { id },
      include: bookingInclude,
    });
    if (!booking) {
      throw new NotFoundException(`Booking ${id} not found`);
    }
    return booking;
  }

  async cancelBooking(id: string, dto: CancelBookingDto, actorId: string) {
    const reason = dto.reason?.trim() ? dto.reason.trim() : null;

    return this.prisma.$transaction(async (tx) => {
      const bookingRows = await tx.$queryRaw<LockedBookingRow[]>`
        SELECT id, booking_no, quotation_version_id, status
        FROM bookings
        WHERE id = ${id}::uuid
        FOR UPDATE
      `;
      const booking = bookingRows[0];
      if (!booking) {
        throw new NotFoundException(`Booking ${id} not found`);
      }

      if (booking.status === BookingStatus.CANCELLED) {
        throw new ConflictException(
          `Booking ${booking.booking_no} is already CANCELLED`,
        );
      }

      const jobRows = await tx.$queryRaw<Array<{ id: string; job_no: string }>>`
        SELECT id, job_no
        FROM jobs
        WHERE booking_id = ${id}::uuid
        FOR SHARE
      `;
      if (jobRows.length > 0) {
        throw new ConflictException(
          `Cannot cancel Booking ${booking.booking_no} because Job ${jobRows[0].job_no} already exists`,
        );
      }

      const updated = await tx.booking.update({
        where: { id },
        data: {
          status: BookingStatus.CANCELLED,
          cancelReason: reason,
        },
        include: bookingInclude,
      });

      await this.writeAuditLog(tx, actorId, 'BOOKING_CANCELLED', {
        entityType: 'Booking',
        entityId: id,
        bookingNo: booking.booking_no,
        before: { status: booking.status },
        after: {
          status: BookingStatus.CANCELLED,
          reason,
        },
      });

      return updated;
    });
  }

  async confirmBooking(id: string, actorId: string) {
    try {
      return await this.prisma.$transaction(async (tx) => {
        const refRows = await tx.$queryRaw<
          Array<{ id: string; quotation_id: string }>
        >`
          SELECT b.id, qv.quotation_id
          FROM bookings b
          JOIN quotation_versions qv ON qv.id = b.quotation_version_id
          WHERE b.id = ${id}::uuid
        `;
        const ref = refRows[0];
        if (!ref) {
          throw new NotFoundException(`Booking ${id} not found`);
        }

        // Canonical lock order: quotations -> quotation_versions -> bookings
        const quotationRows = await tx.$queryRaw<LockedQuotationRow[]>`
          SELECT id, quotation_no, enquiry_id, customer_id, approved_version_id, status, courier_charges
          FROM quotations
          WHERE id = ${ref.quotation_id}::uuid
          FOR UPDATE
        `;
        const quotation = quotationRows[0];
        if (!quotation) {
          throw new NotFoundException(`Quotation ${ref.quotation_id} not found`);
        }

        const bookingPreRows = await tx.$queryRaw<
          Array<{ quotation_version_id: string }>
        >`
          SELECT quotation_version_id
          FROM bookings
          WHERE id = ${id}::uuid
        `;
        const targetVersionId = bookingPreRows[0]?.quotation_version_id;
        if (!targetVersionId) {
          throw new NotFoundException(`Booking ${id} not found`);
        }

        const versionRows = await tx.$queryRaw<LockedQuotationVersionRow[]>`
          SELECT id, quotation_id, version_no, costing_version_id, currency_id, exchange_rate_snapshot, total_amount, status, is_locked
          FROM quotation_versions
          WHERE id = ${targetVersionId}::uuid
            AND quotation_id = ${quotation.id}::uuid
          FOR UPDATE
        `;
        const version = versionRows[0];
        if (!version) {
          throw new UnprocessableEntityException(
            `Quotation version ${targetVersionId} not found for Quotation ${quotation.quotation_no}`,
          );
        }

        const bookingRows = await tx.$queryRaw<LockedBookingRow[]>`
          SELECT id, booking_no, quotation_version_id, customer_id, branch_id, mode, origin_port_id, destination_port_id, incoterm_id, status
          FROM bookings
          WHERE id = ${id}::uuid
          FOR UPDATE
        `;
        const booking = bookingRows[0];
        if (!booking) {
          throw new NotFoundException(`Booking ${id} not found`);
        }

        if (booking.status !== BookingStatus.PENDING_CONFIRMATION) {
          throw new ConflictException(
            `Booking ${booking.booking_no} cannot be confirmed from status ${booking.status}`,
          );
        }

        const existingJobs = await tx.$queryRaw<
          Array<{ id: string; job_no: string }>
        >`
          SELECT id, job_no
          FROM jobs
          WHERE booking_id = ${booking.id}::uuid
          FOR SHARE
        `;
        if (existingJobs.length > 0) {
          throw new ConflictException(
            `Booking ${booking.booking_no} already has Job ${existingJobs[0].job_no}`,
          );
        }

        if (quotation.status !== QuotationStatus.WON) {
          throw new ConflictException(
            `Cannot confirm Booking ${booking.booking_no} because Quotation ${quotation.quotation_no} has status ${quotation.status}; only WON quotations can be confirmed`,
          );
        }

        if (quotation.approved_version_id !== booking.quotation_version_id) {
          throw new ConflictException(
            `Booking ${booking.booking_no} references quotation version ${booking.quotation_version_id}, which is not the active approved version of Quotation ${quotation.quotation_no}`,
          );
        }

        if (
          version.status !== QuotationVersionStatus.APPROVED ||
          !version.is_locked
        ) {
          throw new ConflictException(
            `Quotation version ${version.id} must be APPROVED and locked before confirming Booking ${booking.booking_no}`,
          );
        }

        await this.assertCustomerActive(tx, booking.customer_id);
        await this.assertCurrencyActive(tx, version.currency_id);
        if (booking.branch_id) {
          await this.assertBranchActive(tx, booking.branch_id);
        }
        if (booking.origin_port_id) {
          await this.assertPortActive(
            tx,
            booking.origin_port_id,
            'Origin Port',
          );
        }
        if (booking.destination_port_id) {
          await this.assertPortActive(
            tx,
            booking.destination_port_id,
            'Destination Port',
          );
        }

        const confirmedAt = new Date();
        const jobNo = await this.allocateJobNumber(
          tx,
          confirmedAt,
          booking.mode,
        );

        const quotationLines =
          typeof tx.quotationLine?.findMany === 'function'
            ? await tx.quotationLine.findMany({
                where: { quotationVersionId: version.id },
                orderBy: { lineNo: 'asc' },
                select: {
                  chargeCodeId: true,
                  lineTotal: true,
                },
              })
            : [];

        const hasBudgetLines = quotationLines.length > 0;
        const quotationCarrierCharges =
          !hasBudgetLines &&
          version.total_amount !== null &&
          version.total_amount !== undefined
            ? new Prisma.Decimal(version.total_amount)
            : null;
        const fallbackRevenueRaw =
          quotation.courier_charges ?? version.total_amount ?? null;
        const hasFallbackRevenue =
          fallbackRevenueRaw !== null &&
          fallbackRevenueRaw !== undefined &&
          new Prisma.Decimal(fallbackRevenueRaw).gt(0);
        const budgetRevenueTotal = hasBudgetLines
          ? quotationLines.reduce(
              (sum, line) => sum.add(new Prisma.Decimal(line.lineTotal)),
              new Prisma.Decimal(0),
            )
          : hasFallbackRevenue
            ? new Prisma.Decimal(fallbackRevenueRaw)
            : null;
        const budgetCostTotal =
          hasBudgetLines || hasFallbackRevenue ? new Prisma.Decimal(0) : null;
        const budgetStatus =
          hasBudgetLines || hasFallbackRevenue
            ? JobBudgetStatus.FINALIZED
            : JobBudgetStatus.PENDING;

        await tx.booking.update({
          where: { id: booking.id },
          data: {
            status: BookingStatus.CONFIRMED,
            confirmedAt,
          },
        });

        const createdJob = await tx.job.create({
          data: {
            jobNo,
            bookingId: booking.id,
            customerId: booking.customer_id,
            branchId: booking.branch_id,
            mode: booking.mode,
            originPortId: booking.origin_port_id,
            destinationPortId: booking.destination_port_id,
            currencyId: version.currency_id,
            exchangeRateSnapshot: version.exchange_rate_snapshot,
            quotationCarrierCharges,
            budgetRevenueTotal,
            budgetCostTotal,
            budgetStatus,
            creditCheckStatus: JobCreditCheckStatus.PENDING,
            operationalStatus: JobOperationalStatus.CREATED,
            isCreditHold: false,
            isReadOnly: false,
            createdById: actorId,
          },
        });

        if (hasBudgetLines && typeof tx.jobBudgetLine?.createMany === 'function') {
          await tx.jobBudgetLine.createMany({
            data: quotationLines.map((line) => ({
              jobId: createdJob.id,
              chargeCodeId: line.chargeCodeId,
              budgetCost: new Prisma.Decimal(0),
              budgetRevenue: new Prisma.Decimal(line.lineTotal),
              currencyId: version.currency_id,
              exchangeRateSnapshot: version.exchange_rate_snapshot,
              source: JobBudgetLineSource.QUOTATION,
              approvalStatus: JobBudgetLineApprovalStatus.APPROVED,
            })),
          });
        }

        await this.writeAuditLog(tx, actorId, 'BOOKING_CONFIRMED', {
          entityType: 'Booking',
          entityId: booking.id,
          bookingNo: booking.booking_no,
          before: { status: booking.status },
          after: {
            status: BookingStatus.CONFIRMED,
            confirmedAt: confirmedAt.toISOString(),
            jobId: createdJob.id,
            jobNo: createdJob.jobNo,
          },
        });

        await this.writeAuditLog(
          tx,
          actorId,
          'JOB_CREATED_FROM_BOOKING',
          {
            entityType: 'Job',
            entityId: createdJob.id,
            jobNo: createdJob.jobNo,
            bookingId: booking.id,
            bookingNo: booking.booking_no,
            quotationId: quotation.id,
            quotationVersionId: version.id,
            costingVersionId: version.costing_version_id,
            customerId: booking.customer_id,
            currencyId: version.currency_id,
            budgetStatus: createdJob.budgetStatus,
            creditCheckStatus: JobCreditCheckStatus.PENDING,
            operationalStatus: JobOperationalStatus.CREATED,
          },
          'JOBS',
        );

        const confirmedBooking = await tx.booking.findUniqueOrThrow({
          where: { id: booking.id },
          include: bookingInclude,
        });

        return confirmedBooking;
      });
    } catch (error) {
      if (
        error instanceof Prisma.PrismaClientKnownRequestError &&
        error.code === 'P2002'
      ) {
        throw new ConflictException(
          `Booking ${id} has already been confirmed or a Job already exists`,
        );
      }
      throw error;
    }
  }

  private async allocateBookingNumber(
    tx: Prisma.TransactionClient,
  ): Promise<string> {
    const rows = await tx.$queryRaw<Array<{ seq: bigint }>>`
      SELECT nextval('booking_no_seq') AS seq
    `;
    return `BKG-${String(rows[0].seq).padStart(6, '0')}`;
  }

  private async allocateJobNumber(
    tx: Prisma.TransactionClient,
    now: Date,
    mode: TransportMode,
  ): Promise<string> {
    const rows = await tx.$queryRaw<Array<{ seq: bigint }>>`
      SELECT nextval('job_no_seq') AS seq
    `;
    const mm = String(now.getUTCMonth() + 1).padStart(2, '0');
    const yyyy = String(now.getUTCFullYear());
    const nnnnn = String(rows[0].seq).padStart(5, '0');
    return `${mode}-${mm}-${yyyy}-${nnnnn}`;
  }

  private async assertCustomerActive(
    tx: Prisma.TransactionClient,
    customerId: string,
  ) {
    const rows = await tx.$queryRaw<LockedActiveRow[]>`
      SELECT id, is_active
      FROM customers
      WHERE id = ${customerId}::uuid
      FOR SHARE
    `;
    if (!rows[0]) {
      throw new UnprocessableEntityException(
        `Customer ${customerId} not found`,
      );
    }
    if (!rows[0].is_active) {
      throw new UnprocessableEntityException(
        `Customer ${customerId} is inactive`,
      );
    }
  }

  private async assertPortActive(
    tx: Prisma.TransactionClient,
    portId: string,
    label: string,
  ) {
    const rows = await tx.$queryRaw<LockedActiveRow[]>`
      SELECT id, is_active
      FROM ports
      WHERE id = ${portId}::uuid
      FOR SHARE
    `;
    if (!rows[0]) {
      throw new UnprocessableEntityException(`${label} ${portId} not found`);
    }
    if (!rows[0].is_active) {
      throw new UnprocessableEntityException(`${label} ${portId} is inactive`);
    }
  }

  private async assertIncotermActive(
    tx: Prisma.TransactionClient,
    incotermId: string,
  ) {
    const rows = await tx.$queryRaw<LockedActiveRow[]>`
      SELECT id, is_active
      FROM incoterms
      WHERE id = ${incotermId}::uuid
      FOR SHARE
    `;
    if (!rows[0]) {
      throw new UnprocessableEntityException(
        `Incoterm ${incotermId} not found`,
      );
    }
    if (!rows[0].is_active) {
      throw new UnprocessableEntityException(
        `Incoterm ${incotermId} is inactive`,
      );
    }
  }

  private async assertBranchActive(
    tx: Prisma.TransactionClient,
    branchId: string,
  ) {
    const rows = await tx.$queryRaw<LockedActiveRow[]>`
      SELECT id, is_active
      FROM branches
      WHERE id = ${branchId}::uuid
      FOR SHARE
    `;
    if (!rows[0]) {
      throw new UnprocessableEntityException(`Branch ${branchId} not found`);
    }
    if (!rows[0].is_active) {
      throw new UnprocessableEntityException(`Branch ${branchId} is inactive`);
    }
  }

  private async assertCurrencyActive(
    tx: Prisma.TransactionClient,
    currencyId: string,
  ) {
    const rows = await tx.$queryRaw<LockedActiveRow[]>`
      SELECT id, is_active
      FROM currencies
      WHERE id = ${currencyId}::uuid
      FOR SHARE
    `;
    if (!rows[0]) {
      throw new UnprocessableEntityException(
        `Currency ${currencyId} not found`,
      );
    }
    if (!rows[0].is_active) {
      throw new UnprocessableEntityException(
        `Currency ${currencyId} is inactive`,
      );
    }
  }

  private async writeAuditLog(
    tx: Prisma.TransactionClient,
    userId: string,
    action: string,
    details: Record<string, unknown>,
    module: 'BOOKINGS' | 'JOBS' = 'BOOKINGS',
  ) {
    await tx.auditLog.create({
      data: {
        userId,
        module,
        action,
        description: JSON.stringify(details),
      },
    });
  }

  async generateBookingPdf(id: string): Promise<{
    filename: string;
    buffer: Buffer;
  }> {
    const booking = await this.getBookingById(id);
    const enq = booking.quotationVersion?.quotation?.enquiry;
    const lead = enq?.lead;
    const leadOps = (lead?.operationsDetails ?? {}) as {
      loadType?: string;
    };

    const origin = booking.originPort
      ? `${booking.originPort.code} - ${booking.originPort.name}`
      : (lead?.origin ?? '-');
    const destination = booking.destinationPort
      ? `${booking.destinationPort.code} - ${booking.destinationPort.name}`
      : (lead?.destination ?? '-');

    const detailRows: Array<[string, string]> = [];
    if (booking.incoterm) {
      detailRows.push([
        'Incoterm',
        `${booking.incoterm.code} - ${booking.incoterm.name}`,
      ]);
    }
    if (leadOps?.loadType) {
      detailRows.push(['Load Type', leadOps.loadType]);
    }
    if (enq?.cargoDescription) {
      detailRows.push(['Cargo Description', enq.cargoDescription]);
    }
    if (enq?.commodityDescription) {
      detailRows.push(['Commodity', enq.commodityDescription]);
    }
    if (enq?.weight !== null && enq?.weight !== undefined) {
      detailRows.push(['Gross Weight', `${String(enq.weight)} kg`]);
    }
    if (enq?.packageCount !== null && enq?.packageCount !== undefined) {
      detailRows.push(['Number of Packages', String(enq.packageCount)]);
    }
    if (Array.isArray(enq?.packageDimensions) && enq.packageDimensions.length > 0) {
      let totalCbm = 0;
      const dimStr = enq.packageDimensions
        .map((rawD: unknown, idx: number) => {
          const d = (rawD && typeof rawD === 'object'
            ? rawD
            : {}) as Record<string, unknown>;
          const l = Number(d.length ?? 0);
          const w = Number(d.width ?? 0);
          const h = Number(d.height ?? 0);
          const u = String(d.unit ?? 'cm').toLowerCase();
          let cbmNum =
            d.cbm !== null && d.cbm !== undefined && Number.isFinite(Number(d.cbm))
              ? Number(d.cbm)
              : 0;
          if (!(cbmNum > 0) && l > 0 && w > 0 && h > 0) {
            const vol = l * w * h;
            cbmNum =
              u === 'm'
                ? vol
                : u === 'mm'
                  ? vol / 1_000_000_000
                  : u === 'in'
                    ? vol * 0.000016387064
                    : vol / 1_000_000;
          }
          totalCbm += cbmNum;
          const cbm = cbmNum > 0 ? ` (${cbmNum.toFixed(4)} CBM)` : '';
          const pkgWeight =
            d.weight !== null &&
            d.weight !== undefined &&
            Number(d.weight) > 0
              ? `, ${Number(d.weight)} kg`
              : '';
          return `#${idx + 1}: ${d.length ?? '-'}x${d.width ?? '-'}x${d.height ?? '-'} ${u}${cbm}${pkgWeight}`;
        })
        .join('; ');
      detailRows.push(['Package Dimensions', dimStr]);
      if (totalCbm > 0) {
        detailRows.push(['Total CBM', `${totalCbm.toFixed(4)} CBM`]);
      }
    }
    if (lead?.notes) {
      detailRows.push(['Notes', lead.notes]);
    }

    const jobBudgetLines = booking.job?.id
      ? await this.prisma.jobBudgetLine.findMany({
          where: { jobId: booking.job.id, deletedAt: null },
          orderBy: { createdAt: 'asc' },
          select: {
            quantity: true,
            budgetCost: true,
            chargeCode: { select: { code: true, name: true } },
            vendor: { select: { name: true } },
            currency: { select: { code: true } },
          },
        })
      : [];

    const buffer = buildJobBookingPdf({
      jobNo: booking.job?.jobNo ?? booking.bookingNo,
      jobTypeLabel: booking.job
        ? 'Confirmed Booking / Job'
        : 'Booking Confirmation',
      createdDate: booking.createdAt.toISOString().slice(0, 10),
      mode: formatQuotationFreightMode(booking.mode, leadOps?.loadType ?? null),
      status: booking.status,
      customerName: booking.customer?.name ?? lead?.customerName ?? '-',
      customerCode: booking.customer?.code ?? '-',
      origin,
      destination,
      currencyCode: '-',
      quotationNo: booking.quotationVersion?.quotation?.quotationNo ?? null,
      bookingNo: booking.bookingNo,
      localContactName: APEX_KUWAIT_BOOKING_CONTACT.contactName,
      localContactPhone: APEX_KUWAIT_BOOKING_CONTACT.phone,
      localContactEmail: APEX_KUWAIT_BOOKING_CONTACT.email,
      detailRows,
      vendorRateLines: jobBudgetLines.map((bl) => ({
        chargeCode: bl.chargeCode
          ? `${bl.chargeCode.code} - ${bl.chargeCode.name}`
          : '-',
        vendorName: bl.vendor?.name ?? '-',
        quantity: Number(bl.quantity ?? 1).toFixed(2),
        cost: Number(bl.budgetCost ?? 0).toFixed(2),
        currencyCode: bl.currency?.code ?? '-',
      })),
    });

    return {
      filename: `${booking.job?.jobNo ?? booking.bookingNo}.pdf`,
      buffer,
    };
  }
}
