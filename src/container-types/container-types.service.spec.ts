import {
  ConflictException,
  NotFoundException,
  UnprocessableEntityException,
} from '@nestjs/common';
import { Prisma } from '@prisma/client';
import { vi } from 'vitest';
import { PrismaService } from '../database/prisma.service.js';
import { ContainerTypesService } from './container-types.service.js';

describe('ContainerTypesService', () => {
  const actorId = '11111111-1111-4111-8111-111111111111';
  const containerTypeId = '22222222-2222-4222-8222-222222222222';

  let txMock: {
    $queryRaw: ReturnType<typeof vi.fn>;
    containerType: {
      findUnique: ReturnType<typeof vi.fn>;
      create: ReturnType<typeof vi.fn>;
      update: ReturnType<typeof vi.fn>;
    };
    vendorRateCard: { count: ReturnType<typeof vi.fn> };
    vendorRateRequestItem: { count: ReturnType<typeof vi.fn> };
    jobTransport: { count: ReturnType<typeof vi.fn> };
    auditLog: { create: ReturnType<typeof vi.fn> };
  };

  let prismaMock: {
    $transaction: ReturnType<typeof vi.fn>;
    containerType: {
      findMany: ReturnType<typeof vi.fn>;
      count: ReturnType<typeof vi.fn>;
      findUnique: ReturnType<typeof vi.fn>;
    };
  };

  let service: ContainerTypesService;

  beforeEach(() => {
    txMock = {
      $queryRaw: vi.fn(),
      containerType: {
        findUnique: vi.fn(),
        create: vi.fn(),
        update: vi.fn(),
      },
      vendorRateCard: { count: vi.fn().mockResolvedValue(0) },
      vendorRateRequestItem: { count: vi.fn().mockResolvedValue(0) },
      jobTransport: { count: vi.fn().mockResolvedValue(0) },
      auditLog: { create: vi.fn().mockResolvedValue({}) },
    };

    prismaMock = {
      $transaction: vi.fn(
        async (fn: (tx: typeof txMock) => Promise<unknown>) => fn(txMock),
      ),
      containerType: {
        findMany: vi.fn().mockResolvedValue([]),
        count: vi.fn().mockResolvedValue(0),
        findUnique: vi.fn(),
      },
    };

    service = new ContainerTypesService(prismaMock as unknown as PrismaService);
  });

  it('creates a container type with normalized code and writes audit log', async () => {
    txMock.containerType.findUnique.mockResolvedValue(null);
    txMock.containerType.create.mockResolvedValue({
      id: containerTypeId,
      code: '40HC',
      name: '40ft High Cube',
      lengthFeet: 40,
      isActive: true,
    });

    const result = await service.createContainerType(
      { code: ' 40hc ', name: ' 40ft High Cube ', lengthFeet: 40 },
      actorId,
    );

    expect(txMock.containerType.create).toHaveBeenCalledWith(
      expect.objectContaining({
        data: {
          code: '40HC',
          name: '40ft High Cube',
          lengthFeet: 40,
          isActive: true,
        },
      }),
    );
    expect(txMock.auditLog.create).toHaveBeenCalledWith(
      expect.objectContaining({
        data: expect.objectContaining({ action: 'CONTAINER_TYPE_CREATED' }),
      }),
    );
    expect(result.code).toBe('40HC');
  });

  it('rejects non-positive lengthFeet', async () => {
    await expect(
      service.createContainerType(
        { code: '20GP', name: '20ft General', lengthFeet: 0 },
        actorId,
      ),
    ).rejects.toThrow(UnprocessableEntityException);
  });

  it('translates duplicate code / P2002 to ConflictException', async () => {
    txMock.containerType.findUnique.mockResolvedValue(null);
    txMock.containerType.create.mockRejectedValue(
      new Prisma.PrismaClientKnownRequestError('Unique constraint failed', {
        code: 'P2002',
        clientVersion: '6.19.3',
      }),
    );

    await expect(
      service.createContainerType({ code: '20gp', name: '20ft GP' }, actorId),
    ).rejects.toThrow(ConflictException);
  });

  it('throws NotFoundException when getContainerTypeById misses', async () => {
    prismaMock.containerType.findUnique.mockResolvedValue(null);
    await expect(service.getContainerTypeById(containerTypeId)).rejects.toThrow(
      NotFoundException,
    );
  });

  it('updates container type with FOR UPDATE lock and writes audit log', async () => {
    txMock.$queryRaw.mockResolvedValue([
      {
        id: containerTypeId,
        code: '20GP',
        name: '20ft General',
        length_feet: 20,
        is_active: true,
      },
    ]);
    txMock.containerType.findUnique.mockResolvedValue(null);
    txMock.containerType.update.mockResolvedValue({
      id: containerTypeId,
      code: '20DC',
      name: '20ft Dry Container',
      lengthFeet: 20,
      isActive: true,
    });

    const updated = await service.updateContainerType(
      containerTypeId,
      { code: ' 20dc ', name: ' 20ft Dry Container ' },
      actorId,
    );

    expect(updated.code).toBe('20DC');
    expect(txMock.auditLog.create).toHaveBeenCalledWith(
      expect.objectContaining({
        data: expect.objectContaining({ action: 'CONTAINER_TYPE_UPDATED' }),
      }),
    );
  });

  it('blocks deactivation when active rate cards, open rate requests, or active jobs exist', async () => {
    txMock.$queryRaw.mockResolvedValue([
      { id: containerTypeId, code: '20GP', name: '20ft GP', length_feet: 20, is_active: true },
    ]);
    txMock.vendorRateCard.count.mockResolvedValueOnce(1);
    await expect(
      service.deactivateContainerType(containerTypeId, actorId),
    ).rejects.toThrow(ConflictException);

    txMock.vendorRateCard.count.mockResolvedValueOnce(0);
    txMock.vendorRateRequestItem.count.mockResolvedValueOnce(1);
    await expect(
      service.deactivateContainerType(containerTypeId, actorId),
    ).rejects.toThrow(ConflictException);

    txMock.vendorRateRequestItem.count.mockResolvedValueOnce(0);
    txMock.jobTransport.count.mockResolvedValueOnce(1);
    await expect(
      service.deactivateContainerType(containerTypeId, actorId),
    ).rejects.toThrow(ConflictException);
  });

  it('deactivates container type when no active dependents exist', async () => {
    txMock.$queryRaw.mockResolvedValue([
      { id: containerTypeId, code: '20GP', name: '20ft GP', length_feet: 20, is_active: true },
    ]);
    txMock.containerType.update.mockResolvedValue({
      id: containerTypeId,
      code: '20GP',
      name: '20ft GP',
      lengthFeet: 20,
      isActive: false,
    });

    const result = await service.deactivateContainerType(containerTypeId, actorId);
    expect(result.isActive).toBe(false);
    expect(txMock.auditLog.create).toHaveBeenCalledWith(
      expect.objectContaining({
        data: expect.objectContaining({ action: 'CONTAINER_TYPE_DEACTIVATED' }),
      }),
    );
  });
});
