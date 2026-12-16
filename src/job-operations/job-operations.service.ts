import {
  ConflictException,
  Injectable,
  NotFoundException,
  UnprocessableEntityException,
} from '@nestjs/common';
import {
  CarrierBookingStatus,
  JobOperationalStatus,
  Prisma,
} from '@prisma/client';
import { PrismaService } from '../database/prisma.service.js';
import type { CreateAdditionalCostDto } from './dto/create-additional-cost.dto.js';
import type { CreateCarrierBookingDto } from './dto/create-carrier-booking.dto.js';
import type { CreateJobTransportDto } from './dto/create-job-transport.dto.js';
import type { UpdateCarrierBookingDto } from './dto/update-carrier-booking.dto.js';

const CARRIER_BOOKING_INCLUDE = {
  job: {
    select: {
      id: true,
      jobNo: true,
      mode: true,
      operationalStatus: true,
      isCreditHold: true,
      closureStatus: true,
      customer: { select: { id: true, code: true, name: true } },
      originPort: { select: { id: true, code: true, name: true } },
      destinationPort: { select: { id: true, code: true, name: true } },
    },
  },
  carrier: { select: { id: true, code: true, name: true } },
  currency: { select: { id: true, code: true, name: true } },
} satisfies Prisma.CarrierBookingInclude;

const TRANSPORT_INCLUDE = {
  job: {
    select: {
      id: true,
      jobNo: true,
      customer: { select: { id: true, code: true, name: true } },
    },
  },
  vendor: { select: { id: true, code: true, name: true } },
  containerType: { select: { id: true, code: true, name: true } },
} satisfies Prisma.JobTransportInclude;

const ADDITIONAL_COST_INCLUDE = {
  job: {
    select: {
      id: true,
      jobNo: true,
      customer: { select: { id: true, code: true, name: true } },
    },
  },
  chargeCode: { select: { id: true, code: true, name: true } },
  vendor: { select: { id: true, code: true, name: true } },
  currency: { select: { id: true, code: true, name: true } },
} satisfies Prisma.JobAdditionalCostInclude;

@Injectable()
export class JobOperationsService {
  constructor(private readonly prisma: PrismaService) {}

  async listOverview(filters: {
    jobId?: string;
    status?: CarrierBookingStatus;
    search?: string;
  }) {
    const search = filters.search?.trim();

    const [carrierBookings, transports, additionalCosts] = await Promise.all([
      this.prisma.carrierBooking.findMany({
        where: {
          ...(filters.jobId ? { jobId: filters.jobId } : {}),
          ...(filters.status ? { status: filters.status } : {}),
          ...(search
            ? {
                OR: [
                  { carrierBookingRef: { contains: search, mode: 'insensitive' } },
                  { vesselFlightNo: { contains: search, mode: 'insensitive' } },
                  { voyage: { contains: search, mode: 'insensitive' } },
                  { job: { jobNo: { contains: search, mode: 'insensitive' } } },
                  { carrier: { name: { contains: search, mode: 'insensitive' } } },
                ],
              }
            : {}),
        },
        include: CARRIER_BOOKING_INCLUDE,
        orderBy: [{ createdAt: 'desc' }, { id: 'asc' }],
        take: 100,
      }),
      this.prisma.jobTransport.findMany({
        where: {
          ...(filters.jobId ? { jobId: filters.jobId } : {}),
          ...(search
            ? {
                OR: [
                  { containerNo: { contains: search, mode: 'insensitive' } },
                  { vehicleNo: { contains: search, mode: 'insensitive' } },
                  { transporterName: { contains: search, mode: 'insensitive' } },
                  { job: { jobNo: { contains: search, mode: 'insensitive' } } },
                ],
              }
            : {}),
        },
        include: TRANSPORT_INCLUDE,
        orderBy: [{ createdAt: 'desc' }, { id: 'asc' }],
        take: 100,
      }),
      this.prisma.jobAdditionalCost.findMany({
        where: {
          ...(filters.jobId ? { jobId: filters.jobId } : {}),
          ...(search
            ? {
                OR: [
                  { reason: { contains: search, mode: 'insensitive' } },
                  { job: { jobNo: { contains: search, mode: 'insensitive' } } },
                  { chargeCode: { code: { contains: search, mode: 'insensitive' } } },
                ],
              }
            : {}),
        },
        include: ADDITIONAL_COST_INCLUDE,
        orderBy: [{ createdAt: 'desc' }, { id: 'asc' }],
        take: 100,
      }),
    ]);

    return {
      carrierBookings,
      transports,
      additionalCosts,
    };
  }

  private async assertJobOpenForOperations(
    tx: Prisma.TransactionClient,
    jobId: string,
    enforceCreditHold: boolean,
  ) {
    const job = await tx.job.findUnique({
      where: { id: jobId },
      select: {
        id: true,
        jobNo: true,
        closureStatus: true,
        operationalStatus: true,
        isCreditHold: true,
        isReadOnly: true,
      },
    });
    if (!job) {
      throw new NotFoundException(`Job ${jobId} not found`);
    }
    if (job.closureStatus === 'CLOSED' || job.isReadOnly) {
      throw new ConflictException(`Job ${job.jobNo} is closed and read-only`);
    }
    if (job.operationalStatus === JobOperationalStatus.CANCELLED) {
      throw new ConflictException(`Job ${job.jobNo} is cancelled`);
    }
    if (enforceCreditHold && job.isCreditHold) {
      throw new UnprocessableEntityException(
        `Job ${job.jobNo} is on Credit Hold. Release the hold before proceeding with operations.`,
      );
    }
    return job;
  }

  async createCarrierBooking(
    jobId: string,
    dto: CreateCarrierBookingDto,
    actorId: string,
  ) {
    return this.prisma.$transaction(async (tx) => {
      const job = await this.assertJobOpenForOperations(tx, jobId, true);

      const [carrier, currency] = await Promise.all([
        tx.carrier.findUnique({
          where: { id: dto.carrierId },
          select: { id: true, isActive: true },
        }),
        tx.currency.findUnique({
          where: { id: dto.currencyId },
          select: { id: true, isActive: true },
        }),
      ]);

      if (!carrier || !carrier.isActive) {
        throw new UnprocessableEntityException(
          `Active carrier ${dto.carrierId} not found`,
        );
      }
      if (!currency || !currency.isActive) {
        throw new UnprocessableEntityException(
          `Active currency ${dto.currencyId} not found`,
        );
      }

      const created = await tx.carrierBooking.create({
        data: {
          jobId: job.id,
          carrierId: dto.carrierId,
          carrierBookingRef: dto.carrierBookingRef.trim(),
          committedCost: new Prisma.Decimal(dto.committedCost),
          currencyId: dto.currencyId,
          exchangeRateSnapshot: new Prisma.Decimal(
            dto.exchangeRateSnapshot ?? 1,
          ),
          vesselFlightNo: dto.vesselFlightNo?.trim() || null,
          voyage: dto.voyage?.trim() || null,
          tradeDirection: dto.tradeDirection?.trim().toUpperCase() || null,
          loadType: dto.loadType?.trim().toUpperCase() || null,
          fileNumber: dto.fileNumber?.trim() || null,
          mrnNo: dto.mrnNo?.trim() || null,
          vesselOperator: dto.vesselOperator?.trim() || null,
          freightTerm: dto.freightTerm?.trim().toUpperCase() || null,
          notifyParty: dto.notifyParty?.trim() || null,
          billOfEntryNo: dto.billOfEntryNo?.trim() || null,
          blAwbDetails:
            dto.blAwbDetails !== undefined
              ? (dto.blAwbDetails as Prisma.InputJsonValue)
              : Prisma.JsonNull,
          etd: dto.etd ? new Date(dto.etd) : null,
          eta: dto.eta ? new Date(dto.eta) : null,
          status: dto.status ?? CarrierBookingStatus.BOOKED,
          createdById: actorId,
        },
        include: CARRIER_BOOKING_INCLUDE,
      });

      if (job.operationalStatus === JobOperationalStatus.CREATED) {
        await tx.job.update({
          where: { id: job.id },
          data: { operationalStatus: JobOperationalStatus.BOOKED },
        });
      }

      await tx.auditLog.create({
        data: {
          userId: actorId,
          module: 'job_operations',
          action: 'CARRIER_BOOKING_CREATED',
          description: JSON.stringify({
            jobId: job.id,
            jobNo: job.jobNo,
            carrierBookingId: created.id,
            carrierBookingRef: created.carrierBookingRef,
            committedCost: dto.committedCost,
          }),
        },
      });

      return created;
    });
  }

  async updateCarrierBooking(
    jobId: string,
    id: string,
    dto: UpdateCarrierBookingDto,
    actorId: string,
  ) {
    return this.prisma.$transaction(async (tx) => {
      const job = await this.assertJobOpenForOperations(tx, jobId, false);

      const existing = await tx.carrierBooking.findFirst({
        where: { id, jobId },
        select: { id: true, status: true },
      });
      if (!existing) {
        throw new NotFoundException(
          `CarrierBooking ${id} not found for Job ${job.jobNo}`,
        );
      }

      const updated = await tx.carrierBooking.update({
        where: { id: existing.id },
        data: {
          ...(dto.status !== undefined ? { status: dto.status } : {}),
          ...(dto.vesselFlightNo !== undefined
            ? { vesselFlightNo: dto.vesselFlightNo }
            : {}),
          ...(dto.voyage !== undefined ? { voyage: dto.voyage } : {}),
          ...(dto.tradeDirection !== undefined
            ? { tradeDirection: dto.tradeDirection }
            : {}),
          ...(dto.loadType !== undefined ? { loadType: dto.loadType } : {}),
          ...(dto.fileNumber !== undefined
            ? { fileNumber: dto.fileNumber }
            : {}),
          ...(dto.mrnNo !== undefined ? { mrnNo: dto.mrnNo } : {}),
          ...(dto.vesselOperator !== undefined
            ? { vesselOperator: dto.vesselOperator }
            : {}),
          ...(dto.freightTerm !== undefined
            ? { freightTerm: dto.freightTerm }
            : {}),
          ...(dto.notifyParty !== undefined
            ? { notifyParty: dto.notifyParty }
            : {}),
          ...(dto.billOfEntryNo !== undefined
            ? { billOfEntryNo: dto.billOfEntryNo }
            : {}),
          ...(dto.blAwbDetails !== undefined
            ? {
                blAwbDetails:
                  dto.blAwbDetails === null
                    ? Prisma.JsonNull
                    : (dto.blAwbDetails as Prisma.InputJsonValue),
              }
            : {}),
          ...(dto.etd !== undefined
            ? { etd: dto.etd ? new Date(dto.etd) : null }
            : {}),
          ...(dto.eta !== undefined
            ? { eta: dto.eta ? new Date(dto.eta) : null }
            : {}),
        },
        include: CARRIER_BOOKING_INCLUDE,
      });

      await tx.auditLog.create({
        data: {
          userId: actorId,
          module: 'job_operations',
          action: 'CARRIER_BOOKING_UPDATED',
          description: JSON.stringify({
            jobId: job.id,
            carrierBookingId: updated.id,
            status: updated.status,
          }),
        },
      });

      return updated;
    });
  }

  async createTransport(
    jobId: string,
    dto: CreateJobTransportDto,
    actorId: string,
  ) {
    return this.prisma.$transaction(async (tx) => {
      const job = await this.assertJobOpenForOperations(tx, jobId, true);

      if (dto.vendorId) {
        const vendor = await tx.vendor.findUnique({
          where: { id: dto.vendorId },
          select: { id: true, isActive: true },
        });
        if (!vendor || !vendor.isActive) {
          throw new UnprocessableEntityException(
            `Active vendor ${dto.vendorId} not found`,
          );
        }
      }

      if (dto.containerTypeId) {
        const ct = await tx.containerType.findUnique({
          where: { id: dto.containerTypeId },
          select: { id: true, isActive: true },
        });
        if (!ct || !ct.isActive) {
          throw new UnprocessableEntityException(
            `Active container type ${dto.containerTypeId} not found`,
          );
        }
      }

      const created = await tx.jobTransport.create({
        data: {
          jobId: job.id,
          vendorId: dto.vendorId ?? null,
          transporterName: dto.transporterName?.trim() || null,
          vehicleNo: dto.vehicleNo?.trim() || null,
          driverName: dto.driverName?.trim() || null,
          driverPhone: dto.driverPhone?.trim() || null,
          containerNo: dto.containerNo?.trim() || null,
          containerTypeId: dto.containerTypeId ?? null,
          sealNo: dto.sealNo?.trim() || null,
          pickupAt: dto.pickupAt ? new Date(dto.pickupAt) : null,
          stuffingAt: dto.stuffingAt ? new Date(dto.stuffingAt) : null,
          deliveredAt: dto.deliveredAt ? new Date(dto.deliveredAt) : null,
          createdById: actorId,
        },
        include: TRANSPORT_INCLUDE,
      });

      if (
        job.operationalStatus === JobOperationalStatus.CREATED ||
        job.operationalStatus === JobOperationalStatus.BOOKED
      ) {
        await tx.job.update({
          where: { id: job.id },
          data: { operationalStatus: JobOperationalStatus.IN_HANDLING },
        });
      }

      await tx.auditLog.create({
        data: {
          userId: actorId,
          module: 'job_operations',
          action: 'JOB_TRANSPORT_CREATED',
          description: JSON.stringify({
            jobId: job.id,
            jobNo: job.jobNo,
            transportId: created.id,
            containerNo: created.containerNo,
            vehicleNo: created.vehicleNo,
          }),
        },
      });

      return created;
    });
  }

  async createAdditionalCost(
    jobId: string,
    dto: CreateAdditionalCostDto,
    actorId: string,
  ) {
    return this.prisma.$transaction(async (tx) => {
      const job = await this.assertJobOpenForOperations(tx, jobId, false);

      const [chargeCode, currency] = await Promise.all([
        tx.chargeCode.findUnique({
          where: { id: dto.chargeCodeId },
          select: { id: true, isActive: true },
        }),
        tx.currency.findUnique({
          where: { id: dto.currencyId },
          select: { id: true, isActive: true },
        }),
      ]);

      if (!chargeCode || !chargeCode.isActive) {
        throw new UnprocessableEntityException(
          `Active charge code ${dto.chargeCodeId} not found`,
        );
      }
      if (!currency || !currency.isActive) {
        throw new UnprocessableEntityException(
          `Active currency ${dto.currencyId} not found`,
        );
      }

      if (dto.vendorId) {
        const vendor = await tx.vendor.findUnique({
          where: { id: dto.vendorId },
          select: { id: true, isActive: true },
        });
        if (!vendor || !vendor.isActive) {
          throw new UnprocessableEntityException(
            `Active vendor ${dto.vendorId} not found`,
          );
        }
      }

      const created = await tx.jobAdditionalCost.create({
        data: {
          jobId: job.id,
          chargeCodeId: dto.chargeCodeId,
          vendorId: dto.vendorId ?? null,
          amount: new Prisma.Decimal(dto.amount),
          currencyId: dto.currencyId,
          exchangeRateSnapshot: new Prisma.Decimal(
            dto.exchangeRateSnapshot ?? 1,
          ),
          reason: dto.reason.trim(),
          createdById: actorId,
        },
        include: ADDITIONAL_COST_INCLUDE,
      });

      await tx.auditLog.create({
        data: {
          userId: actorId,
          module: 'job_operations',
          action: 'JOB_ADDITIONAL_COST_LOGGED',
          description: JSON.stringify({
            jobId: job.id,
            jobNo: job.jobNo,
            additionalCostId: created.id,
            amount: dto.amount,
            reason: created.reason,
          }),
        },
      });

      return created;
    });
  }
}
