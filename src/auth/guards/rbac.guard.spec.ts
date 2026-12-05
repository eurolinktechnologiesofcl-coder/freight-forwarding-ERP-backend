import { Controller, Get, type INestApplication } from '@nestjs/common';
import { ConfigModule } from '@nestjs/config';
import { APP_GUARD } from '@nestjs/core';
import { JwtService } from '@nestjs/jwt';
import { Test, TestingModule } from '@nestjs/testing';
import request from 'supertest';
import { vi } from 'vitest';
import { DatabaseModule } from '../../database/database.module.js';
import { PrismaService } from '../../database/prisma.service.js';
import { AuthModule } from '../auth.module.js';
import { AllowAuthenticated } from '../decorators/allow-authenticated.decorator.js';
import { Public } from '../decorators/public.decorator.js';
import { RequirePermissions } from '../decorators/require-permissions.decorator.js';
import { JwtAuthGuard } from './jwt-auth.guard.js';
import { PermissionsGuard } from './permissions.guard.js';

@Controller('rbac-test')
class RbacTestController {
  @Public()
  @Get('public')
  getPublic() {
    return { ok: true };
  }

  @AllowAuthenticated()
  @Get('authenticated')
  getAuthenticated() {
    return { ok: true };
  }

  @Get('no-policy')
  getNoPolicy() {
    return { ok: true };
  }

  @RequirePermissions('jobs.create', 'ar_invoices.create')
  @Get('multi-perm')
  getMultiPerm() {
    return { ok: true };
  }

  @RequirePermissions('ap_bills.approve')
  @Get('ap-approve')
  getApApprove() {
    return { ok: true };
  }
}

describe('Global RBAC Guard Pipeline (JwtAuthGuard -> PermissionsGuard)', () => {
  let app: INestApplication;
  let jwtService: JwtService;
  let prismaService: {
    user: {
      findUnique: ReturnType<typeof vi.fn>;
    };
  };

  beforeEach(async () => {
    prismaService = {
      user: {
        findUnique: vi.fn(),
      },
    };

    const moduleRef: TestingModule = await Test.createTestingModule({
      imports: [
        ConfigModule.forRoot({
          isGlobal: true,
          ignoreEnvFile: true,
          load: [
            () => ({
              JWT_ACCESS_SECRET: 'rbac-test-access-secret',
              JWT_ACCESS_EXPIRES_IN: '15m',
              JWT_REFRESH_SECRET: 'rbac-test-refresh-secret',
              JWT_REFRESH_EXPIRES_IN: '7d',
            }),
          ],
        }),
        DatabaseModule,
        AuthModule,
      ],
      controllers: [RbacTestController],
      providers: [
        { provide: APP_GUARD, useClass: JwtAuthGuard },
        { provide: APP_GUARD, useClass: PermissionsGuard },
      ],
    })
      .overrideProvider(PrismaService)
      .useValue(prismaService)
      .compile();

    app = moduleRef.createNestApplication();
    await app.init();
    jwtService = moduleRef.get(JwtService);
  });

  afterEach(async () => {
    await app?.close();
  });

  it('allows @Public() route without a JWT', async () => {
    await request(app.getHttpServer())
      .get('/rbac-test/public')
      .expect(200)
      .expect({ ok: true });
  });

  it('rejects protected routes without a JWT with 401', async () => {
    await request(app.getHttpServer())
      .get('/rbac-test/authenticated')
      .expect(401);

    await request(app.getHttpServer())
      .get('/rbac-test/multi-perm')
      .expect(401);
  });

  it('allows @AllowAuthenticated() route with a valid JWT', async () => {
    prismaService.user.findUnique.mockResolvedValue({
      id: 'user-1',
      name: 'Alice',
      email: 'alice@example.com',
      isActive: true,
      userRoles: [],
    });

    const token = await jwtService.signAsync({
      sub: 'user-1',
      email: 'alice@example.com',
      roles: [],
    });

    await request(app.getHttpServer())
      .get('/rbac-test/authenticated')
      .set('Authorization', `Bearer ${token}`)
      .expect(200)
      .expect({ ok: true });
  });

  it('rejects endpoint without authorization policy with 403', async () => {
    prismaService.user.findUnique.mockResolvedValue({
      id: 'user-1',
      name: 'Alice',
      email: 'alice@example.com',
      isActive: true,
      userRoles: [{ role: { name: 'System Administrator' } }],
    });

    const token = await jwtService.signAsync({
      sub: 'user-1',
      email: 'alice@example.com',
      roles: ['System Administrator'],
    });

    await request(app.getHttpServer())
      .get('/rbac-test/no-policy')
      .set('Authorization', `Bearer ${token}`)
      .expect(403);
  });

  it('grants access when multi-role permissions satisfy all @RequirePermissions()', async () => {
    prismaService.user.findUnique
      .mockResolvedValueOnce({
        id: 'user-2',
        name: 'Multi',
        email: 'multi@example.com',
        isActive: true,
        userRoles: [
          { role: { name: 'Operations Executive' } },
          { role: { name: 'Accounts Receivable Officer' } },
        ],
      })
      .mockResolvedValueOnce({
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

    const token = await jwtService.signAsync({
      sub: 'user-2',
      email: 'multi@example.com',
      roles: ['Operations Executive', 'Accounts Receivable Officer'],
    });

    await request(app.getHttpServer())
      .get('/rbac-test/multi-perm')
      .set('Authorization', `Bearer ${token}`)
      .expect(200)
      .expect({ ok: true });
  });

  it('rejects System Administrator when ap_bills.approve is not in role_permissions (403)', async () => {
    prismaService.user.findUnique
      .mockResolvedValueOnce({
        id: 'admin-1',
        name: 'SysAdmin',
        email: 'admin@example.com',
        isActive: true,
        userRoles: [{ role: { name: 'System Administrator' } }],
      })
      .mockResolvedValueOnce({
        isActive: true,
        userRoles: [
          {
            role: {
              rolePermissions: [{ permission: { name: 'users.create' } }],
            },
          },
        ],
      });

    const token = await jwtService.signAsync({
      sub: 'admin-1',
      email: 'admin@example.com',
      roles: ['System Administrator'],
    });

    await request(app.getHttpServer())
      .get('/rbac-test/ap-approve')
      .set('Authorization', `Bearer ${token}`)
      .expect(403);
  });
});
