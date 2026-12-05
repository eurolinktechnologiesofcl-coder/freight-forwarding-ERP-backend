import { ConflictException, NotFoundException } from '@nestjs/common';
import { CarrierType, Prisma } from '@prisma/client';
import { vi } from 'vitest';
import { PrismaService } from '../database/prisma.service.js';
import { CarriersService } from './carriers.service.js';

describe('CarriersService', () => {
  const actorId = '11111111-1111-4111-8111-111111111111';
  const carrierId = '22222222-2222-4222-8222-222222222222';

  let txMock: {
    $queryRaw: ReturnType<typeof vi.fn>;
    carrier: {
      findUnique: ReturnType<typeof vi.fn>;
      create: ReturnType<typeof vi.fn>;
      update: ReturnType<typeof vi.fn>;
    };
    carrierBooking: { count: ReturnType<typeof vi.fn> };
    auditLog: { create: ReturnType<typeof vi.fn> };
  };

  let prismaMock: {
    $transaction: ReturnType<typeof vi.fn>;
    carrier: {
      findMany: ReturnType<typeof vi.fn>;
      count: ReturnType<typeof vi.fn>;
      findUnique: ReturnType<typeof vi.fn>;
    };
  };

  let service: CarriersService;

  beforeEach(() => {
    txMock = {
      $queryRaw: vi.fn(),
      carrier: {
        findUnique: vi.fn(),
        create: vi.fn(),
        update: vi.fn(),
      },
      carrierBooking: { count: vi.fn().mockResolvedValue(0) },
      auditLog: { create: vi.fn().mockResolvedValue({}) },
    };

    prismaMock = {
      $transaction: vi.fn(
        async (fn: (tx: typeof txMock) => Promise<unknown>) => fn(txMock),
      ),
      carrier: {
        findMany: vi.fn().mockResolvedValue([]),
        count: vi.fn().mockResolvedValue(0),
        findUnique: vi.fn(),
      },
    };

    service = new CarriersService(prismaMock as unknown as PrismaService);
  });

  it('creates a carrier with normalized code/scac/email and writes audit log', async () => {
    txMock.carrier.findUnique.mockResolvedValue(null);
    txMock.carrier.create.mockResolvedValue({
      id: carrierId,
      code: 'MAERSK',
      name: 'Maersk Line',
      carrierType: CarrierType.OCEAN,
      scacOrIataCode: 'MAEU',
      contactEmail: 'ops@maersk.example',
      phone: '+965-1111',
      isActive: true,
    });

    const result = await service.createCarrier(
      {
        code: ' maersk ',
        name: ' Maersk Line ',
        carrierType: CarrierType.OCEAN,
        scacOrIataCode: ' maeu ',
        contactEmail: ' Ops@Maersk.Example ',
        phone: ' +965-1111 ',
      },
      actorId,
    );

    expect(txMock.carrier.create).toHaveBeenCalledWith(
      expect.objectContaining({
        data: {
          code: 'MAERSK',
          name: 'Maersk Line',
          carrierType: CarrierType.OCEAN,
          scacOrIataCode: 'MAEU',
          contactEmail: 'ops@maersk.example',
          phone: '+965-1111',
          isActive: true,
        },
      }),
    );
    expect(txMock.auditLog.create).toHaveBeenCalledWith(
      expect.objectContaining({
        data: expect.objectContaining({
          module: 'CARRIERS',
          action: 'CARRIER_CREATED',
        }),
      }),
    );
    expect(result.code).toBe('MAERSK');
  });

  it('rejects duplicate code / P2002 with ConflictException', async () => {
    txMock.carrier.findUnique.mockResolvedValue(null);
    txMock.carrier.create.mockRejectedValue(
      new Prisma.PrismaClientKnownRequestError('Unique constraint failed', {
        code: 'P2002',
        clientVersion: '6.19.3',
      }),
    );

    await expect(
      service.createCarrier(
        { code: 'maersk', name: 'Maersk', carrierType: CarrierType.OCEAN },
        actorId,
      ),
    ).rejects.toThrow(ConflictException);
  });

  it('lists carriers with carrierType, isActive, and search filters', async () => {
    prismaMock.carrier.findMany.mockResolvedValue([
      { id: carrierId, code: 'EK', name: 'Emirates SkyCargo', carrierType: CarrierType.AIR },
    ]);
    prismaMock.carrier.count.mockResolvedValue(1);

    const result = await service.listCarriers({
      page: 1,
      limit: 25,
      isActive: true,
      carrierType: CarrierType.AIR,
      search: 'EK',
    });

    expect(result.meta.total).toBe(1);
    expect(prismaMock.carrier.findMany).toHaveBeenCalledWith(
      expect.objectContaining({
        where: expect.objectContaining({
          isActive: true,
          carrierType: CarrierType.AIR,
        }),
        orderBy: [{ code: 'asc' }, { id: 'asc' }],
      }),
    );
  });

  it('throws NotFoundException when getCarrierById misses', async () => {
    prismaMock.carrier.findUnique.mockResolvedValue(null);
    await expect(service.getCarrierById(carrierId)).rejects.toThrow(
      NotFoundException,
    );
  });

  it('updates carrier with FOR UPDATE lock and writes audit log', async () => {
    txMock.$queryRaw.mockResolvedValue([
      {
        id: carrierId,
        code: 'MAERSK',
        name: 'Maersk',
        carrier_type: CarrierType.OCEAN,
        scac_or_iata_code: 'MAEU',
        contact_email: null,
        phone: null,
        is_active: true,
      },
    ]);
    txMock.carrier.findUnique.mockResolvedValue(null);
    txMock.carrier.update.mockResolvedValue({
      id: carrierId,
      code: 'MAEU',
      name: 'Maersk Line',
      carrierType: CarrierType.OCEAN,
      scacOrIataCode: 'MAEU',
      contactEmail: 'ops@maeu.example',
      phone: null,
      isActive: true,
    });

    const updated = await service.updateCarrier(
      carrierId,
      { code: ' maeu ', name: ' Maersk Line ', contactEmail: 'ops@maeu.example' },
      actorId,
    );

    expect(updated.code).toBe('MAEU');
    expect(txMock.auditLog.create).toHaveBeenCalledWith(
      expect.objectContaining({
        data: expect.objectContaining({ action: 'CARRIER_UPDATED' }),
      }),
    );
  });

  it('blocks deactivation when BOOKED or CONFIRMED carrier bookings exist', async () => {
    txMock.$queryRaw.mockResolvedValue([
      {
        id: carrierId,
        code: 'MAERSK',
        name: 'Maersk',
        carrier_type: CarrierType.OCEAN,
        scac_or_iata_code: null,
        contact_email: null,
        phone: null,
        is_active: true,
      },
    ]);
    txMock.carrierBooking.count.mockResolvedValueOnce(1);

    await expect(
      service.deactivateCarrier(carrierId, actorId),
    ).rejects.toThrow(ConflictException);
  });

  it('deactivates carrier when no active bookings exist', async () => {
    txMock.$queryRaw.mockResolvedValue([
      {
        id: carrierId,
        code: 'MAERSK',
        name: 'Maersk',
        carrier_type: CarrierType.OCEAN,
        scac_or_iata_code: null,
        contact_email: null,
        phone: null,
        is_active: true,
      },
    ]);
    txMock.carrier.update.mockResolvedValue({
      id: carrierId,
      code: 'MAERSK',
      name: 'Maersk',
      carrierType: CarrierType.OCEAN,
      isActive: false,
    });

    const result = await service.deactivateCarrier(carrierId, actorId);
    expect(result.isActive).toBe(false);
    expect(txMock.auditLog.create).toHaveBeenCalledWith(
      expect.objectContaining({
        data: expect.objectContaining({ action: 'CARRIER_DEACTIVATED' }),
      }),
    );
  });
});
