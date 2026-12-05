import {
  ConflictException,
  NotFoundException,
  UnprocessableEntityException,
} from '@nestjs/common';
import { Prisma } from '@prisma/client';
import { vi } from 'vitest';
import type { PrismaService } from '../database/prisma.service.js';
import { OrgStructureService } from './org-structure.service.js';

describe('OrgStructureService (Unit)', () => {
  const actorId = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa';
  const branchId = '11111111-1111-4111-8111-111111111111';
  const deptId = '22222222-2222-4222-8222-222222222222';
  const desigId = '33333333-3333-4333-8333-333333333333';
  const countryId = '44444444-4444-4444-8444-444444444444';
  const otherCountryId = '55555555-5555-4555-8555-555555555555';
  const stateId = '66666666-6666-4666-8666-666666666666';
  const cityId = '77777777-7777-4777-8777-777777777777';

  function makePrismaMock() {
    const tx = {
      $queryRaw: vi.fn().mockResolvedValue([]),
      city: { findUnique: vi.fn() },
      branch: {
        create: vi.fn(),
        findUnique: vi.fn(),
        update: vi.fn(),
      },
      department: {
        create: vi.fn(),
        findUniqueOrThrow: vi.fn(),
        update: vi.fn(),
      },
      designation: {
        create: vi.fn(),
        findUniqueOrThrow: vi.fn(),
        update: vi.fn(),
      },
      journalEntry: { count: vi.fn().mockResolvedValue(0) },
      job: { count: vi.fn().mockResolvedValue(0) },
      booking: { count: vi.fn().mockResolvedValue(0) },
      auditLog: { create: vi.fn().mockResolvedValue({}) },
    };

    const prisma = {
      $transaction: vi.fn(async (cb: (client: typeof tx) => Promise<unknown>) =>
        cb(tx),
      ),
      branch: {
        findMany: vi.fn().mockResolvedValue([]),
        count: vi.fn().mockResolvedValue(0),
        findUnique: vi.fn(),
      },
      department: {
        findMany: vi.fn().mockResolvedValue([]),
        count: vi.fn().mockResolvedValue(0),
        findUnique: vi.fn(),
      },
      designation: {
        findMany: vi.fn().mockResolvedValue([]),
        count: vi.fn().mockResolvedValue(0),
        findUnique: vi.fn(),
      },
    };

    return { prisma, tx };
  }

  it('creates Branch with Country+City hierarchy, writes AuditLog, and maps P2002 to ConflictException', async () => {
    const { prisma, tx } = makePrismaMock();
    tx.city.findUnique.mockResolvedValue({
      id: cityId,
      stateId,
      state: { countryId },
    });
    tx.$queryRaw
      .mockResolvedValueOnce([{ id: countryId, is_active: true }])
      .mockResolvedValueOnce([{ id: stateId, country_id: countryId, is_active: true }])
      .mockResolvedValueOnce([{ id: cityId, state_id: stateId, is_active: true }]);
    tx.branch.create.mockResolvedValue({
      id: branchId,
      code: 'KWI-HQ',
      name: 'Kuwait HQ',
      countryId,
      cityId,
      isActive: true,
    });

    const service = new OrgStructureService(prisma as unknown as PrismaService);
    const created = await service.createBranch(
      { code: 'KWI-HQ', name: 'Kuwait HQ', countryId, cityId },
      actorId,
    );
    expect(created.code).toBe('KWI-HQ');
    expect(tx.auditLog.create).toHaveBeenCalledWith(
      expect.objectContaining({
        data: expect.objectContaining({
          userId: actorId,
          module: 'MASTER_DATA',
          action: 'BRANCH_CREATED',
        }),
      }),
    );

    tx.$queryRaw.mockResolvedValueOnce([{ id: countryId, is_active: true }]);
    tx.branch.create.mockRejectedValue(
      new Prisma.PrismaClientKnownRequestError('Unique', {
        code: 'P2002',
        clientVersion: '6.19.3',
      }),
    );
    await expect(
      service.createBranch({ code: 'KWI-HQ', name: 'Dup', countryId }, actorId),
    ).rejects.toThrow(ConflictException);
  });

  it('rejects Branch when City belongs to a different Country or Country/State/City is inactive', async () => {
    const { prisma, tx } = makePrismaMock();
    tx.city.findUnique.mockResolvedValue({
      id: cityId,
      stateId,
      state: { countryId: otherCountryId },
    });

    const service = new OrgStructureService(prisma as unknown as PrismaService);
    await expect(
      service.createBranch(
        { code: 'BR-1', name: 'Mismatch', countryId, cityId },
        actorId,
      ),
    ).rejects.toThrow(UnprocessableEntityException);

    // Inactive Country
    tx.$queryRaw.mockResolvedValueOnce([{ id: countryId, is_active: false }]);
    await expect(
      service.createBranch({ code: 'BR-2', name: 'Inactive C', countryId }, actorId),
    ).rejects.toThrow(UnprocessableEntityException);
  });

  it('distinguishes explicit null from omitted fields on updateBranch', async () => {
    const { prisma, tx } = makePrismaMock();
    tx.branch.findUnique.mockResolvedValue({
      id: branchId,
      code: 'BR-1',
      name: 'Branch 1',
      countryId,
      cityId: null,
      address: 'Old Address',
      phone: '12345',
      email: 'old@example.com',
    });
    tx.$queryRaw
      .mockResolvedValueOnce([{ id: countryId, is_active: true }]) // country FOR SHARE
      .mockResolvedValueOnce([
        { id: branchId, country_id: countryId, city_id: null, is_active: true },
      ]); // branch FOR UPDATE
    tx.branch.update.mockResolvedValue({
      id: branchId,
      code: 'BR-1',
      name: 'Branch 1',
      countryId,
      cityId: null,
      address: null,
      phone: '12345',
      email: null,
    });

    const service = new OrgStructureService(prisma as unknown as PrismaService);
    await service.updateBranch(
      branchId,
      { address: null, email: null },
      actorId,
    );

    expect(tx.branch.update).toHaveBeenCalledWith(
      expect.objectContaining({
        data: { address: null, email: null },
      }),
    );
  });

  it('blocks Branch deactivation when active JournalEntry, Job, or Booking dependencies exist', async () => {
    const { prisma, tx } = makePrismaMock();
    const service = new OrgStructureService(prisma as unknown as PrismaService);

    tx.$queryRaw.mockResolvedValueOnce([]);
    await expect(service.deactivateBranch(branchId, actorId)).rejects.toThrow(
      NotFoundException,
    );

    tx.$queryRaw.mockResolvedValueOnce([{ id: branchId, is_active: true }]);
    tx.journalEntry.count.mockResolvedValueOnce(1);
    await expect(service.deactivateBranch(branchId, actorId)).rejects.toThrow(
      ConflictException,
    );

    tx.$queryRaw.mockResolvedValueOnce([{ id: branchId, is_active: true }]);
    tx.journalEntry.count.mockResolvedValueOnce(0);
    tx.job.count.mockResolvedValueOnce(1);
    await expect(service.deactivateBranch(branchId, actorId)).rejects.toThrow(
      ConflictException,
    );

    tx.$queryRaw.mockResolvedValueOnce([{ id: branchId, is_active: true }]);
    tx.job.count.mockResolvedValueOnce(0);
    tx.booking.count.mockResolvedValueOnce(1);
    await expect(service.deactivateBranch(branchId, actorId)).rejects.toThrow(
      ConflictException,
    );
  });

  it('supports Department and Designation CRUD, P2002 mapping, deactivation, pagination, and AuditLog', async () => {
    const { prisma, tx } = makePrismaMock();
    tx.department.create.mockResolvedValue({
      id: deptId,
      code: 'OPS',
      name: 'Operations',
      isActive: true,
    });
    tx.$queryRaw.mockResolvedValue([{ id: deptId, is_active: true }]);
    tx.department.update.mockResolvedValue({
      id: deptId,
      code: 'OPS',
      name: 'Operations',
      isActive: false,
    });

    const service = new OrgStructureService(prisma as unknown as PrismaService);
    const dept = await service.createDepartment(
      { code: 'OPS', name: 'Operations' },
      actorId,
    );
    expect(dept.code).toBe('OPS');

    const deactDept = await service.deactivateDepartment(deptId, actorId);
    expect(deactDept.isActive).toBe(false);
    expect(tx.auditLog.create).toHaveBeenCalledWith(
      expect.objectContaining({
        data: expect.objectContaining({ action: 'DEPARTMENT_DEACTIVATED' }),
      }),
    );

    tx.designation.create.mockRejectedValue(
      new Prisma.PrismaClientKnownRequestError('Unique', {
        code: 'P2002',
        clientVersion: '6.19.3',
      }),
    );
    await expect(
      service.createDesignation({ code: 'MGR', name: 'Manager' }, actorId),
    ).rejects.toThrow(ConflictException);

    prisma.branch.findMany.mockResolvedValue([{ id: branchId, code: 'BR-1', name: 'Branch 1' }]);
    prisma.branch.count.mockResolvedValue(6);
    const list = await service.listBranches({
      page: 2,
      limit: 5,
      countryId,
      cityId,
      isActive: true,
      search: 'br',
    });
    expect(list.meta).toEqual({ page: 2, limit: 5, total: 6, totalPages: 2 });
    expect(prisma.branch.findMany).toHaveBeenCalledWith(
      expect.objectContaining({
        skip: 5,
        take: 5,
        orderBy: [{ name: 'asc' }, { id: 'asc' }],
      }),
    );

    await service.listDepartments({ isActive: true, search: 'ops' });
    await service.listDesignations({ isActive: false, search: 'mgr' });
    expect(prisma.designation.findMany).toHaveBeenCalledWith(
      expect.objectContaining({
        where: expect.objectContaining({ isActive: false }),
      }),
    );

    tx.$queryRaw.mockResolvedValueOnce([{ id: desigId, is_active: false }]);
    await expect(service.deactivateDesignation(desigId, actorId)).rejects.toThrow(
      ConflictException,
    );
  });
});
