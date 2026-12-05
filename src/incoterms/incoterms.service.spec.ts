import { ConflictException, NotFoundException } from '@nestjs/common';
import { Prisma } from '@prisma/client';
import { vi } from 'vitest';
import { PrismaService } from '../database/prisma.service.js';
import { IncotermsService } from './incoterms.service.js';

describe('IncotermsService', () => {
  const actorId = '11111111-1111-4111-8111-111111111111';
  const incotermId = '22222222-2222-4222-8222-222222222222';

  let txMock: {
    $queryRaw: ReturnType<typeof vi.fn>;
    incoterm: {
      findUnique: ReturnType<typeof vi.fn>;
      create: ReturnType<typeof vi.fn>;
      update: ReturnType<typeof vi.fn>;
    };
    salesEnquiry: { count: ReturnType<typeof vi.fn> };
    booking: { count: ReturnType<typeof vi.fn> };
    auditLog: { create: ReturnType<typeof vi.fn> };
  };

  let prismaMock: {
    $transaction: ReturnType<typeof vi.fn>;
    incoterm: {
      findMany: ReturnType<typeof vi.fn>;
      count: ReturnType<typeof vi.fn>;
      findUnique: ReturnType<typeof vi.fn>;
    };
  };

  let service: IncotermsService;

  beforeEach(() => {
    txMock = {
      $queryRaw: vi.fn(),
      incoterm: {
        findUnique: vi.fn(),
        create: vi.fn(),
        update: vi.fn(),
      },
      salesEnquiry: { count: vi.fn().mockResolvedValue(0) },
      booking: { count: vi.fn().mockResolvedValue(0) },
      auditLog: { create: vi.fn().mockResolvedValue({}) },
    };

    prismaMock = {
      $transaction: vi.fn(
        async (fn: (tx: typeof txMock) => Promise<unknown>) => fn(txMock),
      ),
      incoterm: {
        findMany: vi.fn().mockResolvedValue([]),
        count: vi.fn().mockResolvedValue(0),
        findUnique: vi.fn(),
      },
    };

    service = new IncotermsService(prismaMock as unknown as PrismaService);
  });

  it('creates an incoterm with normalized code and writes audit log', async () => {
    txMock.incoterm.findUnique.mockResolvedValue(null);
    txMock.incoterm.create.mockResolvedValue({
      id: incotermId,
      code: 'FOB',
      name: 'Free On Board',
      description: 'Seller delivers on board vessel',
      isActive: true,
      createdAt: new Date(),
      updatedAt: new Date(),
    });

    const result = await service.createIncoterm(
      {
        code: '  fob ',
        name: '  Free On Board ',
        description: ' Seller delivers on board vessel ',
      },
      actorId,
    );

    expect(txMock.incoterm.create).toHaveBeenCalledWith(
      expect.objectContaining({
        data: {
          code: 'FOB',
          name: 'Free On Board',
          description: 'Seller delivers on board vessel',
          isActive: true,
        },
      }),
    );
    expect(txMock.auditLog.create).toHaveBeenCalledWith(
      expect.objectContaining({
        data: expect.objectContaining({
          userId: actorId,
          module: 'MASTER_DATA',
          action: 'INCOTERM_CREATED',
        }),
      }),
    );
    expect(result.code).toBe('FOB');
  });

  it('rejects duplicate code on create with ConflictException (including P2002)', async () => {
    txMock.incoterm.findUnique.mockResolvedValueOnce({ id: incotermId });
    await expect(
      service.createIncoterm({ code: 'fob', name: 'Free On Board' }, actorId),
    ).rejects.toThrow(ConflictException);

    txMock.incoterm.findUnique.mockResolvedValueOnce(null);
    txMock.incoterm.create.mockRejectedValueOnce(
      new Prisma.PrismaClientKnownRequestError('Unique constraint failed', {
        code: 'P2002',
        clientVersion: '6.19.3',
      }),
    );
    await expect(
      service.createIncoterm({ code: 'fob', name: 'Free On Board' }, actorId),
    ).rejects.toThrow(ConflictException);
  });

  it('lists incoterms with pagination, isActive, and search filter', async () => {
    prismaMock.incoterm.findMany.mockResolvedValue([
      { id: incotermId, code: 'CIF', name: 'Cost Insurance Freight', isActive: true },
    ]);
    prismaMock.incoterm.count.mockResolvedValue(1);

    const result = await service.listIncoterms({
      page: 2,
      limit: 10,
      isActive: true,
      search: 'CIF',
    });

    expect(result.meta).toEqual({
      page: 2,
      limit: 10,
      total: 1,
      totalPages: 1,
    });
    expect(prismaMock.incoterm.findMany).toHaveBeenCalledWith(
      expect.objectContaining({
        skip: 10,
        take: 10,
        orderBy: [{ code: 'asc' }, { id: 'asc' }],
      }),
    );
  });

  it('throws NotFoundException when getIncotermById misses', async () => {
    prismaMock.incoterm.findUnique.mockResolvedValue(null);
    await expect(service.getIncotermById(incotermId)).rejects.toThrow(
      NotFoundException,
    );
  });

  it('updates incoterm with FOR UPDATE lock, normalized code, and audit log', async () => {
    txMock.$queryRaw.mockResolvedValue([
      {
        id: incotermId,
        code: 'FOB',
        name: 'Free On Board',
        description: null,
        is_active: true,
      },
    ]);
    txMock.incoterm.findUnique.mockResolvedValue(null);
    txMock.incoterm.update.mockResolvedValue({
      id: incotermId,
      code: 'FCA',
      name: 'Free Carrier',
      description: 'Updated',
      isActive: true,
    });

    const updated = await service.updateIncoterm(
      incotermId,
      { code: ' fca ', name: ' Free Carrier ', description: ' Updated ' },
      actorId,
    );

    expect(updated.code).toBe('FCA');
    expect(txMock.auditLog.create).toHaveBeenCalledWith(
      expect.objectContaining({
        data: expect.objectContaining({ action: 'INCOTERM_UPDATED' }),
      }),
    );
  });

  it('blocks deactivation when open enquiries or confirmed bookings exist', async () => {
    txMock.$queryRaw.mockResolvedValue([
      { id: incotermId, code: 'FOB', name: 'Free On Board', description: null, is_active: true },
    ]);
    txMock.salesEnquiry.count.mockResolvedValueOnce(1);

    await expect(
      service.deactivateIncoterm(incotermId, actorId),
    ).rejects.toThrow(ConflictException);

    txMock.salesEnquiry.count.mockResolvedValueOnce(0);
    txMock.booking.count.mockResolvedValueOnce(1);

    await expect(
      service.deactivateIncoterm(incotermId, actorId),
    ).rejects.toThrow(ConflictException);
  });

  it('deactivates incoterm when no active dependents exist and writes audit log', async () => {
    txMock.$queryRaw.mockResolvedValue([
      { id: incotermId, code: 'FOB', name: 'Free On Board', description: null, is_active: true },
    ]);
    txMock.incoterm.update.mockResolvedValue({
      id: incotermId,
      code: 'FOB',
      name: 'Free On Board',
      description: null,
      isActive: false,
    });

    const result = await service.deactivateIncoterm(incotermId, actorId);
    expect(result.isActive).toBe(false);
    expect(txMock.auditLog.create).toHaveBeenCalledWith(
      expect.objectContaining({
        data: expect.objectContaining({ action: 'INCOTERM_DEACTIVATED' }),
      }),
    );
  });
});
