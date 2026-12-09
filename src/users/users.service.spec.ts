import { ConflictException } from '@nestjs/common';
import { vi } from 'vitest';
import type { PrismaService } from '../database/prisma.service.js';
import { UsersService } from './users.service.js';

describe('UsersService', () => {
  const actorId = '11111111-1111-4111-8111-111111111111';
  const targetUserId = '22222222-2222-4222-8222-222222222222';
  const roleId = '33333333-3333-4333-8333-333333333333';

  it('creates a new internal user with roles and rejects duplicate email', async () => {
    const txMock = {
      user: {
        count: vi.fn().mockResolvedValue(4),
        create: vi.fn().mockResolvedValue({
          id: targetUserId,
          userCode: 'USR-0005',
          name: 'Jane Ops',
          email: 'jane@apex.com',
          isActive: true,
          userRoles: [{ role: { id: roleId, name: 'Operations Executive' } }],
        }),
      },
      auditLog: { create: vi.fn().mockResolvedValue({}) },
    };

    const prismaMock = {
      user: {
        findUnique: vi
          .fn()
          .mockResolvedValueOnce({ id: 'existing' })
          .mockResolvedValueOnce(null),
      },
      role: {
        count: vi.fn().mockResolvedValue(1),
      },
      $transaction: vi.fn(async (cb: (tx: typeof txMock) => unknown) => cb(txMock)),
    };

    const service = new UsersService(prismaMock as unknown as PrismaService);

    await expect(
      service.createUser(
        {
          name: 'Jane Ops',
          email: 'jane@apex.com',
          password: 'Password@123',
          roleIds: [roleId],
        },
        actorId,
      ),
    ).rejects.toThrow(ConflictException);

    const created = await service.createUser(
      {
        name: 'Jane Ops',
        email: 'jane@apex.com',
        password: 'Password@123',
        roleIds: [roleId],
      },
      actorId,
    );

    expect(created.userCode).toBe('USR-0005');
    expect(txMock.auditLog.create).toHaveBeenCalledWith(
      expect.objectContaining({
        data: expect.objectContaining({
          module: 'USERS',
          action: 'USER_CREATED',
        }),
      }),
    );
  });

  it('prevents self-deactivation and revokes refresh tokens on deactivation', async () => {
    const txMock = {
      user: {
        update: vi.fn().mockResolvedValue({
          id: targetUserId,
          email: 'jane@apex.com',
          isActive: false,
        }),
      },
      refreshToken: { updateMany: vi.fn().mockResolvedValue({ count: 1 }) },
      auditLog: { create: vi.fn().mockResolvedValue({}) },
    };

    const prismaMock = {
      user: {
        findUnique: vi.fn().mockResolvedValue({
          id: targetUserId,
          email: 'jane@apex.com',
          isActive: true,
        }),
      },
      $transaction: vi.fn(async (cb: (tx: typeof txMock) => unknown) => cb(txMock)),
    };

    const service = new UsersService(prismaMock as unknown as PrismaService);

    await expect(service.deactivateUser(actorId, actorId)).rejects.toThrow(
      ConflictException,
    );

    const deactivated = await service.deactivateUser(targetUserId, actorId);
    expect(deactivated.isActive).toBe(false);
    expect(txMock.refreshToken.updateMany).toHaveBeenCalled();
  });

  it('resets password and revokes active refresh tokens', async () => {
    const txMock = {
      user: { update: vi.fn().mockResolvedValue({ id: targetUserId }) },
      refreshToken: { updateMany: vi.fn().mockResolvedValue({ count: 2 }) },
      auditLog: { create: vi.fn().mockResolvedValue({}) },
    };

    const prismaMock = {
      user: {
        findUnique: vi.fn().mockResolvedValue({
          id: targetUserId,
          email: 'jane@apex.com',
        }),
      },
      $transaction: vi.fn(async (cb: (tx: typeof txMock) => unknown) => cb(txMock)),
    };

    const service = new UsersService(prismaMock as unknown as PrismaService);
    const res = await service.resetPassword(
      targetUserId,
      { newPassword: 'NewPassword@123' },
      actorId,
    );

    expect(res).toEqual({
      id: targetUserId,
      email: 'jane@apex.com',
      reset: true,
    });
    expect(txMock.refreshToken.updateMany).toHaveBeenCalled();
    expect(txMock.auditLog.create).toHaveBeenCalledWith(
      expect.objectContaining({
        data: expect.objectContaining({
          module: 'USERS',
          action: 'USER_PASSWORD_RESET',
        }),
      }),
    );
  });

  it('creates a custom role with permissions and assigns permissions to a role', async () => {
    const permId = '44444444-4444-4444-8444-444444444444';
    const txMock = {
      role: {
        create: vi.fn().mockResolvedValue({
          id: roleId,
          name: 'Custom Auditor',
          description: 'Read-only auditor',
          _count: { userRoles: 0, rolePermissions: 1 },
        }),
      },
      rolePermission: {
        deleteMany: vi.fn().mockResolvedValue({ count: 0 }),
        createMany: vi.fn().mockResolvedValue({ count: 1 }),
      },
      auditLog: { create: vi.fn().mockResolvedValue({}) },
    };

    const prismaMock = {
      role: {
        findUnique: vi
          .fn()
          .mockResolvedValueOnce(null)
          .mockResolvedValueOnce({ id: roleId, name: 'Custom Auditor' })
          .mockResolvedValueOnce({
            id: roleId,
            name: 'Custom Auditor',
            rolePermissions: [
              { permission: { id: permId, name: 'audit_logs.read', description: null } },
            ],
            userRoles: [],
            _count: { userRoles: 0, rolePermissions: 1 },
          }),
      },
      permission: {
        count: vi.fn().mockResolvedValue(1),
      },
      $transaction: vi.fn(async (cb: (tx: typeof txMock) => unknown) => cb(txMock)),
    };

    const service = new UsersService(prismaMock as unknown as PrismaService);

    const created = await service.createRole(
      {
        name: 'Custom Auditor',
        description: 'Read-only auditor',
        permissionIds: [permId],
      },
      actorId,
    );
    expect(created.name).toBe('Custom Auditor');

    const updated = await service.assignRolePermissions(
      roleId,
      { permissionIds: [permId] },
      actorId,
    );
    expect(txMock.rolePermission.deleteMany).toHaveBeenCalledWith({
      where: { roleId },
    });
    expect(txMock.rolePermission.createMany).toHaveBeenCalled();
    expect(updated.rolePermissions).toHaveLength(1);
  });
});
