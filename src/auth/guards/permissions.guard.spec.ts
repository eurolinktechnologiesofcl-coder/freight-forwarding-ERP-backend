import { type ExecutionContext, ForbiddenException } from '@nestjs/common';
import { Reflector } from '@nestjs/core';
import { vi } from 'vitest';
import type { PrismaService } from '../../database/prisma.service.js';
import { ALLOW_AUTHENTICATED_KEY } from '../decorators/allow-authenticated.decorator.js';
import { IS_PUBLIC_KEY } from '../decorators/public.decorator.js';
import { REQUIRED_PERMISSIONS_KEY } from '../decorators/require-permissions.decorator.js';
import type { AuthenticatedUser } from '../strategies/jwt.strategy.js';
import { PermissionsGuard } from './permissions.guard.js';

function createHttpContext(user?: AuthenticatedUser): ExecutionContext {
  return {
    getHandler: () => ({}),
    getClass: () => ({}),
    switchToHttp: () => ({
      getRequest: () => ({ user }),
    }),
  } as unknown as ExecutionContext;
}

function createReflectorMock(options: {
  isPublic?: boolean;
  allowAuthenticated?: boolean;
  requiredPermissions?: string[];
}): Reflector {
  return {
    getAllAndOverride: vi.fn((key: string) => {
      if (key === IS_PUBLIC_KEY) return options.isPublic ?? false;
      if (key === ALLOW_AUTHENTICATED_KEY)
        return options.allowAuthenticated ?? false;
      if (key === REQUIRED_PERMISSIONS_KEY) return options.requiredPermissions;
      return undefined;
    }),
  } as unknown as Reflector;
}

describe('PermissionsGuard', () => {
  let prismaService: {
    user: {
      findUnique: ReturnType<typeof vi.fn>;
    };
  };

  beforeEach(() => {
    prismaService = {
      user: {
        findUnique: vi.fn(),
      },
    };
  });

  it('bypasses permission checks on @Public() routes', async () => {
    const guard = new PermissionsGuard(
      createReflectorMock({ isPublic: true }),
      prismaService as unknown as PrismaService,
    );

    await expect(guard.canActivate(createHttpContext())).resolves.toBe(true);
    expect(prismaService.user.findUnique).not.toHaveBeenCalled();
  });

  it('allows authenticated users on @AllowAuthenticated() routes without specific permissions', async () => {
    const guard = new PermissionsGuard(
      createReflectorMock({ allowAuthenticated: true }),
      prismaService as unknown as PrismaService,
    );

    const user: AuthenticatedUser = {
      id: 'user-1',
      name: 'Alice',
      email: 'alice@example.com',
      roles: [],
    };

    await expect(guard.canActivate(createHttpContext(user))).resolves.toBe(
      true,
    );
    expect(prismaService.user.findUnique).not.toHaveBeenCalled();
  });

  it('rejects unauthenticated requests on @AllowAuthenticated() routes with ForbiddenException', async () => {
    const guard = new PermissionsGuard(
      createReflectorMock({ allowAuthenticated: true }),
      prismaService as unknown as PrismaService,
    );

    await expect(guard.canActivate(createHttpContext())).rejects.toThrow(
      ForbiddenException,
    );
  });

  it('rejects endpoints without @AllowAuthenticated() or @RequirePermissions() (default-deny 403)', async () => {
    const guard = new PermissionsGuard(
      createReflectorMock({}),
      prismaService as unknown as PrismaService,
    );

    const user: AuthenticatedUser = {
      id: 'user-1',
      name: 'Alice',
      email: 'alice@example.com',
      roles: ['System Administrator'],
    };

    await expect(guard.canActivate(createHttpContext(user))).rejects.toThrow(
      new ForbiddenException('Endpoint has no authorization policy'),
    );
    expect(prismaService.user.findUnique).not.toHaveBeenCalled();
  });

  it('grants access when user has all required permissions from a single role', async () => {
    const guard = new PermissionsGuard(
      createReflectorMock({
        requiredPermissions: ['jobs.create', 'jobs.read'],
      }),
      prismaService as unknown as PrismaService,
    );

    prismaService.user.findUnique.mockResolvedValue({
      isActive: true,
      userRoles: [
        {
          role: {
            rolePermissions: [
              { permission: { name: 'jobs.create' } },
              { permission: { name: 'jobs.read' } },
              { permission: { name: 'jobs.update' } },
            ],
          },
        },
      ],
    });

    const user: AuthenticatedUser = {
      id: 'user-1',
      name: 'Ops',
      email: 'ops@example.com',
      roles: ['Operations Executive'],
    };

    await expect(guard.canActivate(createHttpContext(user))).resolves.toBe(
      true,
    );
  });

  it('combines permissions across multiple assigned roles (multi-role union)', async () => {
    const guard = new PermissionsGuard(
      createReflectorMock({
        requiredPermissions: ['jobs.create', 'ar_invoices.create'],
      }),
      prismaService as unknown as PrismaService,
    );

    prismaService.user.findUnique.mockResolvedValue({
      isActive: true,
      userRoles: [
        {
          role: {
            rolePermissions: [{ permission: { name: 'jobs.create' } }],
          },
        },
        {
          role: {
            rolePermissions: [{ permission: { name: 'ar_invoices.create' } }],
          },
        },
      ],
    });

    const user: AuthenticatedUser = {
      id: 'user-2',
      name: 'Multi Role',
      email: 'multi@example.com',
      roles: ['Operations Executive', 'Accounts Receivable Officer'],
    };

    await expect(guard.canActivate(createHttpContext(user))).resolves.toBe(
      true,
    );
  });

  it('rejects with 403 when user is missing one of the required permissions', async () => {
    const guard = new PermissionsGuard(
      createReflectorMock({
        requiredPermissions: ['jobs.create', 'jobs.close'],
      }),
      prismaService as unknown as PrismaService,
    );

    prismaService.user.findUnique.mockResolvedValue({
      isActive: true,
      userRoles: [
        {
          role: {
            rolePermissions: [{ permission: { name: 'jobs.create' } }],
          },
        },
      ],
    });

    const user: AuthenticatedUser = {
      id: 'user-1',
      name: 'Ops',
      email: 'ops@example.com',
      roles: ['Operations Executive'],
    };

    await expect(guard.canActivate(createHttpContext(user))).rejects.toThrow(
      new ForbiddenException('Insufficient permissions'),
    );
  });

  it('rejects users without any assigned roles', async () => {
    const guard = new PermissionsGuard(
      createReflectorMock({ requiredPermissions: ['jobs.read'] }),
      prismaService as unknown as PrismaService,
    );

    prismaService.user.findUnique.mockResolvedValue({
      isActive: true,
      userRoles: [],
    });

    const user: AuthenticatedUser = {
      id: 'user-no-roles',
      name: 'No Roles',
      email: 'noroles@example.com',
      roles: [],
    };

    await expect(guard.canActivate(createHttpContext(user))).rejects.toThrow(
      new ForbiddenException('Insufficient permissions'),
    );
  });

  it('does not allow System Administrator to bypass permission checks', async () => {
    const guard = new PermissionsGuard(
      createReflectorMock({ requiredPermissions: ['ap_bills.approve'] }),
      prismaService as unknown as PrismaService,
    );

    prismaService.user.findUnique.mockResolvedValue({
      isActive: true,
      userRoles: [
        {
          role: {
            rolePermissions: [
              { permission: { name: 'users.create' } },
              { permission: { name: 'roles.assign' } },
            ],
          },
        },
      ],
    });

    const sysAdmin: AuthenticatedUser = {
      id: 'admin-1',
      name: 'SysAdmin',
      email: 'admin@example.com',
      roles: ['System Administrator'],
    };

    await expect(
      guard.canActivate(createHttpContext(sysAdmin)),
    ).rejects.toThrow(new ForbiddenException('Insufficient permissions'));
  });

  it('rejects inactive users even if roles exist in the JWT', async () => {
    const guard = new PermissionsGuard(
      createReflectorMock({ requiredPermissions: ['jobs.read'] }),
      prismaService as unknown as PrismaService,
    );

    prismaService.user.findUnique.mockResolvedValue({
      isActive: false,
      userRoles: [
        {
          role: {
            rolePermissions: [{ permission: { name: 'jobs.read' } }],
          },
        },
      ],
    });

    const user: AuthenticatedUser = {
      id: 'user-inactive',
      name: 'Inactive',
      email: 'inactive@example.com',
      roles: ['Operations Executive'],
    };

    await expect(guard.canActivate(createHttpContext(user))).rejects.toThrow(
      new ForbiddenException('Access denied'),
    );
  });
});
