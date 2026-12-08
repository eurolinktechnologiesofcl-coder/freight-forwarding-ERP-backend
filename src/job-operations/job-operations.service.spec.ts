import {
  ConflictException,
  NotFoundException,
  UnprocessableEntityException,
} from '@nestjs/common';
import { CarrierBookingStatus, JobOperationalStatus } from '@prisma/client';
import { describe, expect, it, vi } from 'vitest';
import { JobOperationsService } from './job-operations.service.js';

function createPrismaMock() {
  const tx = {
    job: {
      findUnique: vi.fn(),
      update: vi.fn(),
    },
    carrier: { findUnique: vi.fn() },
    currency: { findUnique: vi.fn() },
    vendor: { findUnique: vi.fn() },
    containerType: { findUnique: vi.fn() },
    chargeCode: { findUnique: vi.fn() },
    carrierBooking: {
      create: vi.fn(),
      findFirst: vi.fn(),
      update: vi.fn(),
    },
    jobTransport: { create: vi.fn() },
    jobAdditionalCost: { create: vi.fn() },
    auditLog: { create: vi.fn() },
  };

  const prisma = {
    carrierBooking: { findMany: vi.fn() },
    jobTransport: { findMany: vi.fn() },
    jobAdditionalCost: { findMany: vi.fn() },
    $transaction: vi.fn((cb: (client: typeof tx) => unknown) => cb(tx)),
    tx,
  };

  return prisma;
}

describe('JobOperationsService', () => {
  it('lists overview across carrierBookings, transports, and additionalCosts', async () => {
    const prisma = createPrismaMock();
    prisma.carrierBooking.findMany.mockResolvedValue([{ id: 'cb-1' }]);
    prisma.jobTransport.findMany.mockResolvedValue([{ id: 'tr-1' }]);
    prisma.jobAdditionalCost.findMany.mockResolvedValue([{ id: 'ac-1' }]);

    const service = new JobOperationsService(prisma as never);
    const res = await service.listOverview({});

    expect(res.carrierBookings).toHaveLength(1);
    expect(res.transports).toHaveLength(1);
    expect(res.additionalCosts).toHaveLength(1);
  });

  it('rejects carrier booking when job is on credit hold', async () => {
    const prisma = createPrismaMock();
    prisma.tx.job.findUnique.mockResolvedValue({
      id: 'job-1',
      jobNo: 'JOB-1',
      closureStatus: 'OPEN',
      operationalStatus: JobOperationalStatus.CREATED,
      isCreditHold: true,
      isReadOnly: false,
    });

    const service = new JobOperationsService(prisma as never);
    await expect(
      service.createCarrierBooking(
        'job-1',
        {
          carrierId: 'car-1',
          carrierBookingRef: 'MAEU-123',
          committedCost: 500,
          currencyId: 'cur-1',
        },
        'user-1',
      ),
    ).rejects.toThrow(UnprocessableEntityException);
  });

  it('rejects operations on closed jobs', async () => {
    const prisma = createPrismaMock();
    prisma.tx.job.findUnique.mockResolvedValue({
      id: 'job-1',
      jobNo: 'JOB-1',
      closureStatus: 'CLOSED',
      operationalStatus: JobOperationalStatus.DELIVERED,
      isCreditHold: false,
      isReadOnly: true,
    });

    const service = new JobOperationsService(prisma as never);
    await expect(
      service.createAdditionalCost(
        'job-1',
        {
          chargeCodeId: 'cc-1',
          amount: 100,
          currencyId: 'cur-1',
          reason: 'Demurrage',
        },
        'user-1',
      ),
    ).rejects.toThrow(ConflictException);
  });

  it('creates carrier booking and advances job status to BOOKED', async () => {
    const prisma = createPrismaMock();
    prisma.tx.job.findUnique.mockResolvedValue({
      id: 'job-1',
      jobNo: 'JOB-1',
      closureStatus: 'OPEN',
      operationalStatus: JobOperationalStatus.CREATED,
      isCreditHold: false,
      isReadOnly: false,
    });
    prisma.tx.carrier.findUnique.mockResolvedValue({ id: 'car-1', isActive: true });
    prisma.tx.currency.findUnique.mockResolvedValue({ id: 'cur-1', isActive: true });
    prisma.tx.carrierBooking.create.mockResolvedValue({
      id: 'cb-1',
      carrierBookingRef: 'MAEU-999',
      status: CarrierBookingStatus.BOOKED,
    });

    const service = new JobOperationsService(prisma as never);
    const created = await service.createCarrierBooking(
      'job-1',
      {
        carrierId: 'car-1',
        carrierBookingRef: 'MAEU-999',
        committedCost: 1200,
        currencyId: 'cur-1',
      },
      'user-1',
    );

    expect(created.carrierBookingRef).toBe('MAEU-999');
    expect(prisma.tx.job.update).toHaveBeenCalledWith({
      where: { id: 'job-1' },
      data: { operationalStatus: JobOperationalStatus.BOOKED },
    });
    expect(prisma.tx.auditLog.create).toHaveBeenCalledTimes(1);
  });

  it('creates transport and advances job status to IN_HANDLING', async () => {
    const prisma = createPrismaMock();
    prisma.tx.job.findUnique.mockResolvedValue({
      id: 'job-1',
      jobNo: 'JOB-1',
      closureStatus: 'OPEN',
      operationalStatus: JobOperationalStatus.BOOKED,
      isCreditHold: false,
      isReadOnly: false,
    });
    prisma.tx.jobTransport.create.mockResolvedValue({
      id: 'tr-1',
      containerNo: 'MSKU1234567',
    });

    const service = new JobOperationsService(prisma as never);
    const created = await service.createTransport(
      'job-1',
      { containerNo: 'MSKU1234567', sealNo: 'SL-1' },
      'user-1',
    );

    expect(created.containerNo).toBe('MSKU1234567');
    expect(prisma.tx.job.update).toHaveBeenCalledWith({
      where: { id: 'job-1' },
      data: { operationalStatus: JobOperationalStatus.IN_HANDLING },
    });
  });

  it('throws NotFoundException when job does not exist', async () => {
    const prisma = createPrismaMock();
    prisma.tx.job.findUnique.mockResolvedValue(null);

    const service = new JobOperationsService(prisma as never);
    await expect(
      service.createTransport('missing', { vehicleNo: 'V-1' }, 'user-1'),
    ).rejects.toThrow(NotFoundException);
  });
});
