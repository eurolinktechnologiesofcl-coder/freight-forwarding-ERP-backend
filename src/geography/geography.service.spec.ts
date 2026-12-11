import {
  ConflictException,
  NotFoundException,
  UnprocessableEntityException,
} from '@nestjs/common';
import { Prisma } from '@prisma/client';
import { vi } from 'vitest';
import type { PrismaService } from '../database/prisma.service.js';
import { GeographyService } from './geography.service.js';

describe('GeographyService (Unit)', () => {
  const actorId = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa';
  const countryId = '11111111-1111-4111-8111-111111111111';
  const stateId = '22222222-2222-4222-8222-222222222222';
  const cityId = '33333333-3333-4333-8333-333333333333';

  function makePrismaMock(txOverrides: Record<string, unknown> = {}) {
    const tx = {
      $queryRaw: vi.fn().mockResolvedValue([]),
      country: {
        create: vi.fn(),
        findUnique: vi.fn(),
        update: vi.fn(),
        count: vi.fn().mockResolvedValue(0),
      },
      state: {
        create: vi.fn(),
        findUnique: vi.fn(),
        update: vi.fn(),
        count: vi.fn().mockResolvedValue(0),
      },
      city: {
        create: vi.fn(),
        findUnique: vi.fn(),
        update: vi.fn(),
        count: vi.fn().mockResolvedValue(0),
      },
      port: { count: vi.fn().mockResolvedValue(0) },
      branch: { count: vi.fn().mockResolvedValue(0) },
      customer: { count: vi.fn().mockResolvedValue(0) },
      vendor: { count: vi.fn().mockResolvedValue(0) },
      documentChecklistRule: { count: vi.fn().mockResolvedValue(0) },
      vendorCoverage: { count: vi.fn().mockResolvedValue(0) },
      auditLog: { create: vi.fn().mockResolvedValue({}) },
      ...txOverrides,
    };

    const prisma = {
      $transaction: vi.fn(async (cb: (client: typeof tx) => Promise<unknown>) =>
        cb(tx),
      ),
      country: {
        findMany: vi.fn().mockResolvedValue([]),
        count: vi.fn().mockResolvedValue(0),
        findUnique: vi.fn(),
      },
      state: {
        findMany: vi.fn().mockResolvedValue([]),
        count: vi.fn().mockResolvedValue(0),
        findUnique: vi.fn(),
      },
      city: {
        findMany: vi.fn().mockResolvedValue([]),
        count: vi.fn().mockResolvedValue(0),
        findUnique: vi.fn(),
      },
    };

    return { prisma, tx };
  }

  it('creates country, writes AuditLog, and maps P2002 to ConflictException', async () => {
    const { prisma, tx } = makePrismaMock();
    tx.country.create.mockResolvedValue({
      id: countryId,
      code: 'KW',
      name: 'Kuwait',
      isActive: true,
    });
    const service = new GeographyService(prisma as unknown as PrismaService);

    const created = await service.createCountry(
      { code: 'KW', name: 'Kuwait' },
      actorId,
    );
    expect(created.code).toBe('KW');
    expect(tx.auditLog.create).toHaveBeenCalledWith(
      expect.objectContaining({
        data: expect.objectContaining({
          userId: actorId,
          module: 'MASTER_DATA',
          action: 'COUNTRY_CREATED',
        }),
      }),
    );

    tx.country.create.mockRejectedValue(
      new Prisma.PrismaClientKnownRequestError('Unique constraint', {
        code: 'P2002',
        clientVersion: '6.19.3',
      }),
    );
    await expect(
      service.createCountry({ code: 'KW', name: 'Kuwait' }, actorId),
    ).rejects.toThrow(ConflictException);
  });

  it('rejects state creation/update when parent country is missing or inactive', async () => {
    const { prisma, tx } = makePrismaMock();
    tx.$queryRaw.mockResolvedValue([]); // Country missing
    const service = new GeographyService(prisma as unknown as PrismaService);

    await expect(
      service.createState({ countryId, name: 'Farwaniya' }, actorId),
    ).rejects.toThrow(UnprocessableEntityException);

    tx.$queryRaw.mockResolvedValue([{ id: countryId, is_active: false }]); // Inactive
    await expect(
      service.updateState(stateId, { countryId }, actorId),
    ).rejects.toThrow(UnprocessableEntityException);
  });

  it('rejects city creation/update when parent state is missing or inactive', async () => {
    const { prisma, tx } = makePrismaMock();
    tx.$queryRaw.mockResolvedValue([{ id: stateId, is_active: false }]);
    const service = new GeographyService(prisma as unknown as PrismaService);

    await expect(
      service.createCity({ stateId, name: 'Kuwait City' }, actorId),
    ).rejects.toThrow(UnprocessableEntityException);

    await expect(
      service.updateCity(cityId, { stateId }, actorId),
    ).rejects.toThrow(UnprocessableEntityException);
  });

  it('blocks deactivation when active dependent records exist and throws NotFoundException when missing', async () => {
    const { prisma, tx } = makePrismaMock();
    const service = new GeographyService(prisma as unknown as PrismaService);

    // Missing country
    tx.$queryRaw.mockResolvedValue([]);
    await expect(service.deactivateCountry(countryId, actorId)).rejects.toThrow(
      NotFoundException,
    );

    // Country with active states
    tx.$queryRaw.mockResolvedValue([{ id: countryId, is_active: true }]);
    tx.state.count.mockResolvedValue(1);
    await expect(service.deactivateCountry(countryId, actorId)).rejects.toThrow(
      ConflictException,
    );

    // State with active cities
    tx.state.count.mockResolvedValue(0);
    tx.$queryRaw.mockResolvedValue([{ id: stateId, is_active: true }]);
    tx.city.count.mockResolvedValue(2);
    await expect(service.deactivateState(stateId, actorId)).rejects.toThrow(
      ConflictException,
    );

    // City with active ports
    tx.city.count.mockResolvedValue(0);
    tx.$queryRaw.mockResolvedValue([{ id: cityId, is_active: true }]);
    tx.port.count.mockResolvedValue(1);
    await expect(service.deactivateCity(cityId, actorId)).rejects.toThrow(
      ConflictException,
    );
  });

  it('supports pagination, filtering, and deterministic sorting on list endpoints', async () => {
    const { prisma } = makePrismaMock();
    prisma.country.findMany.mockResolvedValue([{ id: countryId, code: 'KW', name: 'Kuwait' }]);
    prisma.country.count.mockResolvedValue(11);
    prisma.state.findMany.mockResolvedValue([{ id: stateId, countryId, name: 'Farwaniya' }]);
    prisma.state.count.mockResolvedValue(1);
    prisma.city.findMany.mockResolvedValue([{ id: cityId, stateId, name: 'Farwaniya City' }]);
    prisma.city.count.mockResolvedValue(1);

    const service = new GeographyService(prisma as unknown as PrismaService);

    const countries = await service.listCountries({
      page: 2,
      limit: 5,
      isActive: true,
      search: 'kuw',
    });
    expect(countries.meta).toEqual({
      page: 2,
      limit: 5,
      total: 11,
      totalPages: 3,
    });
    expect(prisma.country.findMany).toHaveBeenCalledWith(
      expect.objectContaining({
        skip: 5,
        take: 5,
        orderBy: [{ name: 'asc' }, { id: 'asc' }],
      }),
    );

    await service.listStates({ countryId, isActive: true });
    expect(prisma.state.findMany).toHaveBeenCalledWith(
      expect.objectContaining({
        where: expect.objectContaining({ countryId, isActive: true }),
      }),
    );

    await service.listCities({ stateId, search: 'far' });
    expect(prisma.city.findMany).toHaveBeenCalledWith(
      expect.objectContaining({
        where: expect.objectContaining({
          stateId,
          name: { contains: 'far', mode: 'insensitive' },
        }),
      }),
    );
  });
});
