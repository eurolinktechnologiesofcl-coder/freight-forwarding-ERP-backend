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
import { AccountingConfigController } from './accounting-config.controller.js';
import { AccountingConfigService } from './accounting-config.service.js';

describe('AccountingConfig RBAC & Validation Integration', () => {
  const userId = '11111111-1111-4111-8111-111111111111';
  const uuid1 = '22222222-2222-4222-8222-222222222222';
  const uuid2 = '33333333-3333-4333-8333-333333333333';
  const uuid3 = '44444444-4444-4444-8444-444444444444';
  const uuid4 = '55555555-5555-4555-8555-555555555555';
  const uuid5 = '66666666-6666-4666-8666-666666666666';

  let app: INestApplication;
  let jwtService: JwtService;
  let prismaMock: { user: { findUnique: ReturnType<typeof vi.fn> } };
  let serviceMock: Record<string, ReturnType<typeof vi.fn>>;

  beforeEach(async () => {
    prismaMock = {
      user: { findUnique: vi.fn() },
    };
    serviceMock = {
      getActiveConfig: vi.fn().mockResolvedValue({ id: uuid1 }),
      createConfig: vi.fn().mockResolvedValue({ id: uuid1 }),
      updateConfig: vi.fn().mockResolvedValue({ id: uuid1 }),
    };

    const moduleRef: TestingModule = await Test.createTestingModule({
      imports: [
        ConfigModule.forRoot({
          isGlobal: true,
          ignoreEnvFile: true,
          load: [
            () => ({
              JWT_ACCESS_SECRET: 'ac-rbac-secret',
              JWT_ACCESS_EXPIRES_IN: '15m',
              JWT_REFRESH_SECRET: 'ac-refresh-secret',
              JWT_REFRESH_EXPIRES_IN: '7d',
            }),
          ],
        }),
        DatabaseModule,
        AuthModule,
      ],
      controllers: [AccountingConfigController],
      providers: [
        { provide: AccountingConfigService, useValue: serviceMock },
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
    await request(app.getHttpServer()).get('/accounting-config').expect(401);
  });

  it('allows Accountant (accounting_config.read only) to GET but blocks POST and PATCH with 403', async () => {
    const token = mockUserWithPermissions(['accounting_config.read']);

    await request(app.getHttpServer())
      .get('/accounting-config')
      .set('Authorization', `Bearer ${token}`)
      .expect(200);

    await request(app.getHttpServer())
      .post('/accounting-config')
      .set('Authorization', `Bearer ${token}`)
      .send({
        baseCurrencyId: uuid1,
        arControlAccountId: uuid2,
        apControlAccountId: uuid3,
        fxGainLossAccountId: uuid4,
        retainedEarningsAccountId: uuid5,
      })
      .expect(403);

    await request(app.getHttpServer())
      .patch('/accounting-config')
      .set('Authorization', `Bearer ${token}`)
      .send({ fiscalYearStartMonth: 4 })
      .expect(403);
  });

  it('blocks unrelated roles without accounting_config.read from GET', async () => {
    const token = mockUserWithPermissions(['jobs.read']);

    await request(app.getHttpServer())
      .get('/accounting-config')
      .set('Authorization', `Bearer ${token}`)
      .expect(403);
  });

  it('allows Finance Controller permissions (read + update) and validates DTOs', async () => {
    const token = mockUserWithPermissions([
      'accounting_config.read',
      'accounting_config.update',
    ]);

    await request(app.getHttpServer())
      .post('/accounting-config')
      .set('Authorization', `Bearer ${token}`)
      .send({ baseCurrencyId: 'not-a-uuid' })
      .expect(400);

    await request(app.getHttpServer())
      .post('/accounting-config')
      .set('Authorization', `Bearer ${token}`)
      .send({
        baseCurrencyId: uuid1,
        fiscalYearStartMonth: 1,
        arControlAccountId: uuid2,
        apControlAccountId: uuid3,
        fxGainLossAccountId: uuid4,
        retainedEarningsAccountId: uuid5,
      })
      .expect(201);

    await request(app.getHttpServer())
      .patch('/accounting-config')
      .set('Authorization', `Bearer ${token}`)
      .send({ fiscalYearStartMonth: 13 })
      .expect(400);

    await request(app.getHttpServer())
      .patch('/accounting-config')
      .set('Authorization', `Bearer ${token}`)
      .send({ fiscalYearStartMonth: 4 })
      .expect(200);
  });
});
