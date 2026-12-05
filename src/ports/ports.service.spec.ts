import {
  ConflictException,
  NotFoundException,
  UnprocessableEntityException,
} from '@nestjs/common';
import { PortType, Prisma } from '@prisma/client';
import { vi } from 'vitest';
import { PrismaService } from '../database/prisma.service.js';
import { PortsService } from './ports.service.js';

describe('PortsService', () => {
  const actorId = '11111111-1111-4111-8111-111111111111';
  const portId = '22222222-2222-4222-8222-222222222222';
  const countryId = '33333333-3333-4333-8333-333333333333';
  const otherCountryId = '44444444-4444-4444-8444-444444444444';
  const cityId = '55555555-5555-4555-8555-555555555555';

  let txMock: {
    $queryRaw: ReturnType<typeof vi.fn>;
    port: {
      findUnique: ReturnType<typeof vi.fn>;
      create: ReturnType<typeof vi.fn>;
      update: ReturnType<typeof vi.fn>;
    };
    vendorRateCard: { count: ReturnType<typeof vi.fn> };
    documentChecklistRule: { count: ReturnType<typeof vi.fn> };
    salesEnquiry: { count: ReturnType<typeof vi.fn> };
    vendorRateRequest: { count: ReturnType<typeof vi.fn> };
    booking: { count: ReturnType<typeof vi.fn> };
    job: { count: ReturnType<typeof vi.fn> };
    auditLog: { create: ReturnType<typeof vi.fn> };
  };

  let prismaMock: {
    $transaction: ReturnType<typeof vi.fn>;
    port: {
      findMany: ReturnType<typeof vi.fn>;
      count: ReturnType<typeof vi.fn>;
      findUnique: ReturnType<typeof vi.fn>;
    };
  };

  let service: PortsService;

  beforeEach(() => {
    txMock = {
      $queryRaw: vi.fn(),
      port: {
        findUnique: vi.fn(),
        create: vi.fn(),
        update: vi.fn(),
      },
      vendorRateCard: { count: vi.fn().mockResolvedValue(0) },
      documentChecklistRule: { count: vi.fn().mockResolvedValue(0) },
      salesEnquiry: { count: vi.fn().mockResolvedValue(0) },
      vendorRateRequest: { count: vi.fn().mockResolvedValue(0) },
      booking: { count: vi.fn().mockResolvedValue(0) },
      job: { count: vi.fn().mockResolvedValue(0) },
      auditLog: { create: vi.fn().mockResolvedValue({}) },
    };

    prismaMock = {
      $transaction: vi.fn(
        async (fn: (tx: typeof txMock) => Promise<unknown>) => fn(txMock),
      ),
      port: {
        findMany: vi.fn().mockResolvedValue([]),
        count: vi.fn().mockResolvedValue(0),
        findUnique: vi.fn(),
      },
    };

    service = new PortsService(prismaMock as unknown as PrismaService);
  });

  it('creates a port with normalized code, locks country/city, and writes audit log', async () => {
    txMock.$queryRaw
      .mockResolvedValueOnce([{ id: countryId, is_active: true }])
      .mockResolvedValueOnce([{ id: cityId, is_active: true, country_id: countryId }]);
    txMock.port.findUnique.mockResolvedValue(null);
    txMock.port.create.mockResolvedValue({
      id: portId,
      code: 'KWSWK',
      name: 'Shuwaikh Port',
      portType: PortType.SEA,
      countryId,
      cityId,
      isActive: true,
    });

    const result = await service.createPort(
      {
        code: ' kwswk ',
        name: ' Shuwaikh Port ',
        portType: PortType.SEA,
        countryId,
        cityId,
      },
      actorId,
    );

    expect(txMock.port.create).toHaveBeenCalledWith(
      expect.objectContaining({
        data: {
          code: 'KWSWK',
          name: 'Shuwaikh Port',
          portType: PortType.SEA,
          countryId,
          cityId,
          isActive: true,
        },
      }),
    );
    expect(txMock.auditLog.create).toHaveBeenCalledWith(
      expect.objectContaining({
        data: expect.objectContaining({
          module: 'MASTER_DATA',
          action: 'PORT_CREATED',
        }),
      }),
    );
    expect(result.code).toBe('KWSWK');
  });

  it('rejects missing/inactive country, missing/inactive city, and city-country mismatch', async () => {
    txMock.$queryRaw.mockResolvedValueOnce([]);
    await expect(
      service.createPort(
        { code: 'P1', name: 'Port 1', portType: PortType.SEA, countryId },
        actorId,
      ),
    ).rejects.toThrow(NotFoundException);

    txMock.$queryRaw.mockResolvedValueOnce([{ id: countryId, is_active: false }]);
    await expect(
      service.createPort(
        { code: 'P1', name: 'Port 1', portType: PortType.SEA, countryId },
        actorId,
      ),
    ).rejects.toThrow(ConflictException);

    txMock.$queryRaw
      .mockResolvedValueOnce([{ id: countryId, is_active: true }])
      .mockResolvedValueOnce([]);
    await expect(
      service.createPort(
        { code: 'P1', name: 'Port 1', portType: PortType.SEA, countryId, cityId },
        actorId,
      ),
    ).rejects.toThrow(NotFoundException);

    txMock.$queryRaw
      .mockResolvedValueOnce([{ id: countryId, is_active: true }])
      .mockResolvedValueOnce([{ id: cityId, is_active: false, country_id: countryId }]);
    await expect(
      service.createPort(
        { code: 'P1', name: 'Port 1', portType: PortType.SEA, countryId, cityId },
        actorId,
      ),
    ).rejects.toThrow(ConflictException);

    txMock.$queryRaw
      .mockResolvedValueOnce([{ id: countryId, is_active: true }])
      .mockResolvedValueOnce([{ id: cityId, is_active: true, country_id: otherCountryId }]);
    await expect(
      service.createPort(
        { code: 'P1', name: 'Port 1', portType: PortType.SEA, countryId, cityId },
        actorId,
      ),
    ).rejects.toThrow(UnprocessableEntityException);
  });

  it('translates duplicate code / P2002 into ConflictException', async () => {
    txMock.$queryRaw.mockResolvedValueOnce([{ id: countryId, is_active: true }]);
    txMock.port.findUnique.mockResolvedValueOnce(null);
    txMock.port.create.mockRejectedValueOnce(
      new Prisma.PrismaClientKnownRequestError('Unique constraint', {
        code: 'P2002',
        clientVersion: '6.19.3',
      }),
    );

    await expect(
      service.createPort(
        { code: 'KWSWK', name: 'Shuwaikh', portType: PortType.SEA, countryId },
        actorId,
      ),
    ).rejects.toThrow(ConflictException);
  });

  it('lists ports with pagination, portType, countryId, cityId, isActive, and search', async () => {
    prismaMock.port.findMany.mockResolvedValue([
      { id: portId, code: 'KWI', name: 'Kuwait Airport', portType: PortType.AIR },
    ]);
    prismaMock.port.count.mockResolvedValue(1);

    const result = await service.listPorts({
      page: 2,
      limit: 10,
      isActive: true,
      portType: PortType.AIR,
      countryId,
      cityId,
      search: 'KWI',
    });

    expect(result.meta).toEqual({
      page: 2,
      limit: 10,
      total: 1,
      totalPages: 1,
    });
    expect(prismaMock.port.findMany).toHaveBeenCalledWith(
      expect.objectContaining({
        where: expect.objectContaining({
          isActive: true,
          portType: PortType.AIR,
          countryId,
          cityId,
        }),
        orderBy: [{ code: 'asc' }, { id: 'asc' }],
        skip: 10,
        take: 10,
      }),
    );
  });

  it('throws NotFoundException when getPortById misses', async () => {
    prismaMock.port.findUnique.mockResolvedValue(null);
    await expect(service.getPortById(portId)).rejects.toThrow(NotFoundException);
  });

  it('updates port with parent locks, stale-preread protection, and audit log', async () => {
    prismaMock.port.findUnique.mockResolvedValue({
      id: portId,
      countryId,
      cityId: null,
    });
    txMock.$queryRaw
      .mockResolvedValueOnce([{ id: countryId, is_active: true }])
      .mockResolvedValueOnce([
        {
          id: portId,
          code: 'KWSWK',
          name: 'Shuwaikh',
          port_type: PortType.SEA,
          country_id: countryId,
          city_id: null,
          is_active: true,
        },
      ]);
    txMock.port.findUnique.mockResolvedValue(null);
    txMock.port.update.mockResolvedValue({
      id: portId,
      code: 'KWSW2',
      name: 'Shuwaikh Terminal 2',
      portType: PortType.SEA,
      countryId,
      cityId: null,
      isActive: true,
    });

    const updated = await service.updatePort(
      portId,
      { code: ' kwsw2 ', name: ' Shuwaikh Terminal 2 ' },
      actorId,
    );

    expect(updated.code).toBe('KWSW2');
    expect(txMock.auditLog.create).toHaveBeenCalledWith(
      expect.objectContaining({
        data: expect.objectContaining({ action: 'PORT_UPDATED' }),
      }),
    );
  });

  it('blocks deactivation when any active dependent exists and succeeds when clean', async () => {
    txMock.$queryRaw.mockResolvedValue([
      {
        id: portId,
        code: 'KWSWK',
        name: 'Shuwaikh',
        port_type: PortType.SEA,
        country_id: countryId,
        city_id: null,
        is_active: true,
      },
    ]);

    txMock.vendorRateCard.count.mockResolvedValueOnce(1);
    await expect(service.deactivatePort(portId, actorId)).rejects.toThrow(
      ConflictException,
    );
    txMock.vendorRateCard.count.mockResolvedValueOnce(0);

    txMock.documentChecklistRule.count.mockResolvedValueOnce(1);
    await expect(service.deactivatePort(portId, actorId)).rejects.toThrow(
      ConflictException,
    );
    txMock.documentChecklistRule.count.mockResolvedValueOnce(0);

    txMock.salesEnquiry.count.mockResolvedValueOnce(1);
    await expect(service.deactivatePort(portId, actorId)).rejects.toThrow(
      ConflictException,
    );
    txMock.salesEnquiry.count.mockResolvedValueOnce(0);

    txMock.vendorRateRequest.count.mockResolvedValueOnce(1);
    await expect(service.deactivatePort(portId, actorId)).rejects.toThrow(
      ConflictException,
    );
    txMock.vendorRateRequest.count.mockResolvedValueOnce(0);

    txMock.booking.count.mockResolvedValueOnce(1);
    await expect(service.deactivatePort(portId, actorId)).rejects.toThrow(
      ConflictException,
    );
    txMock.booking.count.mockResolvedValueOnce(0);

    txMock.job.count.mockResolvedValueOnce(1);
    await expect(service.deactivatePort(portId, actorId)).rejects.toThrow(
      ConflictException,
    );
    txMock.job.count.mockResolvedValueOnce(0);

    txMock.port.update.mockResolvedValue({
      id: portId,
      code: 'KWSWK',
      isActive: false,
    });
    const deactivated = await service.deactivatePort(portId, actorId);
    expect(deactivated.isActive).toBe(false);
    expect(txMock.auditLog.create).toHaveBeenCalledWith(
      expect.objectContaining({
        data: expect.objectContaining({ action: 'PORT_DEACTIVATED' }),
      }),
    );
  });
});
