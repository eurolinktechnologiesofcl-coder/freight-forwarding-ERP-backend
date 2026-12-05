import { ValidationPipe, type INestApplication } from '@nestjs/common';
import { ConfigModule } from '@nestjs/config';
import { APP_GUARD } from '@nestjs/core';
import { JwtService } from '@nestjs/jwt';
import { Test, type TestingModule } from '@nestjs/testing';
import request from 'supertest';
import { vi } from 'vitest';
import { AuthModule } from '../auth/auth.module.js';
import { JwtAuthGuard } from '../auth/guards/jwt-auth.guard.js';
import { PermissionsGuard } from '../auth/guards/permissions.guard.js';
import { DatabaseModule } from '../database/database.module.js';
import { PrismaService } from '../database/prisma.service.js';
import { ChartOfAccountsController } from './chart-of-accounts.controller.js';
import { ChartOfAccountsService } from './chart-of-accounts.service.js';

describe('ChartOfAccounts RBAC & Validation Integration', () => {
  const accountId = '11111111-1111-4111-8111-111111111111';
  const userId = '22222222-2222-4222-8222-222222222222';

  let app: INestApplication;
  let jwtService: JwtService;
  let prismaMock: { user: { findUnique: ReturnType<typeof vi.fn> } };
  let serviceMock: Record<string, ReturnType<typeof vi.fn>>;

  beforeEach(async () => {
    prismaMock = {
      user: { findUnique: vi.fn() },
    };
    serviceMock = {
      createAccount: vi.fn().mockResolvedValue({ id: accountId, accountCode: '1000' }),
      listAccounts: vi.fn().mockResolvedValue({ data: [], meta: { page: 1, limit: 50, total: 0, totalPages: 0 } }),
      getAccountById: vi.fn().mockResolvedValue({ id: accountId, accountCode: '1000' }),
      updateAccount: vi.fn().mockResolvedValue({ id: accountId, accountCode: '1000' }),
      deactivateAccount: vi.fn().mockResolvedValue({ id: accountId, isActive: false }),
    };

    const moduleRef: TestingModule = await Test.createTestingModule({
      imports: [
        ConfigModule.forRoot({
          isGlobal: true,
          ignoreEnvFile: true,
          load: [
            () => ({
              JWT_ACCESS_SECRET: 'coa-rbac-secret',
              JWT_ACCESS_EXPIRES_IN: '15m',
              JWT_REFRESH_SECRET: 'coa-refresh-secret',
              JWT_REFRESH_EXPIRES_IN: '7d',
            }),
          ],
        }),
        DatabaseModule,
        AuthModule,
      ],
      controllers: [ChartOfAccountsController],
      providers: [
        { provide: ChartOfAccountsService, useValue: serviceMock },
        { provide: APP_GUARD, useClass: JwtAuthGuard },
        { provide: APP_GUARD, useClass: PermissionsGuard },
      ],
    })
      .overrideProvider(PrismaService)
      .useValue(prismaMock)
      .compile();

    app = moduleRef.createNestApplication();
    app.useGlobalPipes(
      new ValidationPipe({
        whitelist: true,
        transform: true,
        forbidNonWhitelisted: true,
      }),
    );
    await app.init();
    jwtService = moduleRef.get(JwtService);
  });

  afterEach(async () => {
    await app.close();
  });

  function mockUserWithPermissions(permissions: string[]): string {
    prismaMock.user.findUnique.mockResolvedValue({
      id: userId,
      name: 'Finance User',
      email: 'finance@example.com',
      isActive: true,
      userRoles: [
        {
          role: {
            name: 'Finance',
            rolePermissions: permissions.map((name) => ({ permission: { name } })),
          },
        },
      ],
    });
    return jwtService.sign({
      sub: userId,
      email: 'finance@example.com',
      roles: ['Finance'],
    });
  }

  it('rejects unauthenticated requests with 401', async () => {
    await request(app.getHttpServer()).get('/chart-of-accounts').expect(401);
  });

  it('allows Accountant (chart_of_accounts.read only) to list/get but blocks create/update/deactivate with 403', async () => {
    const token = mockUserWithPermissions(['chart_of_accounts.read']);

    await request(app.getHttpServer())
      .get('/chart-of-accounts')
      .set('Authorization', `Bearer ${token}`)
      .expect(200);

    await request(app.getHttpServer())
      .get(`/chart-of-accounts/${accountId}`)
      .set('Authorization', `Bearer ${token}`)
      .expect(200);

    await request(app.getHttpServer())
      .post('/chart-of-accounts')
      .set('Authorization', `Bearer ${token}`)
      .send({ accountCode: '1000', name: 'Cash', accountType: 'ASSET' })
      .expect(403);

    await request(app.getHttpServer())
      .patch(`/chart-of-accounts/${accountId}`)
      .set('Authorization', `Bearer ${token}`)
      .send({ name: 'Updated' })
      .expect(403);

    await request(app.getHttpServer())
      .patch(`/chart-of-accounts/${accountId}/deactivate`)
      .set('Authorization', `Bearer ${token}`)
      .expect(403);
  });

  it('blocks users without chart_of_accounts.read from reading', async () => {
    const token = mockUserWithPermissions(['jobs.read']);

    await request(app.getHttpServer())
      .get('/chart-of-accounts')
      .set('Authorization', `Bearer ${token}`)
      .expect(403);
  });

  it('allows Finance Controller permissions and validates DTOs', async () => {
    const token = mockUserWithPermissions([
      'chart_of_accounts.create',
      'chart_of_accounts.read',
      'chart_of_accounts.update',
      'chart_of_accounts.deactivate',
    ]);

    await request(app.getHttpServer())
      .post('/chart-of-accounts')
      .set('Authorization', `Bearer ${token}`)
      .send({ accountCode: '1000', name: 'Cash', accountType: 'INVALID_TYPE' })
      .expect(400);

    await request(app.getHttpServer())
      .post('/chart-of-accounts')
      .set('Authorization', `Bearer ${token}`)
      .send({ accountCode: '1000', name: 'Cash', accountType: 'ASSET' })
      .expect(201);

    await request(app.getHttpServer())
      .patch(`/chart-of-accounts/${accountId}`)
      .set('Authorization', `Bearer ${token}`)
      .send({ parentId: null, name: 'Cash Root' })
      .expect(200);

    await request(app.getHttpServer())
      .patch(`/chart-of-accounts/${accountId}/deactivate`)
      .set('Authorization', `Bearer ${token}`)
      .expect(200);
  });
});
