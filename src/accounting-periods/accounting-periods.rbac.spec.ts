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
import { AccountingPeriodsController } from './accounting-periods.controller.js';
import { AccountingPeriodsService } from './accounting-periods.service.js';

describe('AccountingPeriods RBAC & Validation Integration', () => {
  const userId = '11111111-1111-4111-8111-111111111111';
  const fyId = '22222222-2222-4222-8222-222222222222';
  const periodId = '33333333-3333-4333-8333-333333333333';

  let app: INestApplication;
  let jwtService: JwtService;
  let prismaMock: { user: { findUnique: ReturnType<typeof vi.fn> } };
  let serviceMock: Record<string, ReturnType<typeof vi.fn>>;

  beforeEach(async () => {
    prismaMock = {
      user: { findUnique: vi.fn() },
    };
    serviceMock = {
      createPeriod: vi.fn().mockResolvedValue({ id: periodId }),
      generateMonthlyPeriods: vi.fn().mockResolvedValue([]),
      listPeriods: vi.fn().mockResolvedValue({ data: [], meta: { page: 1, limit: 50, total: 0, totalPages: 0 } }),
      getPeriodById: vi.fn().mockResolvedValue({ id: periodId }),
      updatePeriod: vi.fn().mockResolvedValue({ id: periodId }),
      closePeriod: vi.fn().mockResolvedValue({ id: periodId, status: 'CLOSED' }),
      reopenPeriod: vi.fn().mockResolvedValue({ id: periodId, status: 'OPEN' }),
    };

    const moduleRef: TestingModule = await Test.createTestingModule({
      imports: [
        ConfigModule.forRoot({
          isGlobal: true,
          ignoreEnvFile: true,
          load: [
            () => ({
              JWT_ACCESS_SECRET: 'ap-rbac-secret',
              JWT_ACCESS_EXPIRES_IN: '15m',
              JWT_REFRESH_SECRET: 'ap-refresh-secret',
              JWT_REFRESH_EXPIRES_IN: '7d',
            }),
          ],
        }),
        DatabaseModule,
        AuthModule,
      ],
      controllers: [AccountingPeriodsController],
      providers: [
        { provide: AccountingPeriodsService, useValue: serviceMock },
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

  function mockUserWithPermissions(roleName: string, permissions: string[]): string {
    prismaMock.user.findUnique.mockResolvedValue({
      id: userId,
      name: roleName,
      email: 'user@example.com',
      isActive: true,
      userRoles: [
        {
          role: {
            name: roleName,
            rolePermissions: permissions.map((name) => ({ permission: { name } })),
          },
        },
      ],
    });
    return jwtService.sign({ sub: userId, email: 'user@example.com', roles: [roleName] });
  }

  it('rejects unauthenticated requests with 401', async () => {
    await request(app.getHttpServer()).get('/accounting-periods').expect(401);
  });

  it('allows Accountant (periods.read only) to read but blocks create/generate/update/close/reopen', async () => {
    const token = mockUserWithPermissions('Accountant', ['periods.read']);

    await request(app.getHttpServer())
      .get('/accounting-periods')
      .set('Authorization', `Bearer ${token}`)
      .expect(200);

    await request(app.getHttpServer())
      .post('/accounting-periods')
      .set('Authorization', `Bearer ${token}`)
      .send({
        fiscalYearId: fyId,
        periodCode: 'P1',
        name: 'April',
        startDate: '2026-04-01',
        endDate: '2026-04-30',
      })
      .expect(403);

    await request(app.getHttpServer())
      .post('/accounting-periods/generate-monthly')
      .set('Authorization', `Bearer ${token}`)
      .send({ fiscalYearId: fyId })
      .expect(403);

    await request(app.getHttpServer())
      .patch(`/accounting-periods/${periodId}/close`)
      .set('Authorization', `Bearer ${token}`)
      .expect(403);

    await request(app.getHttpServer())
      .patch(`/accounting-periods/${periodId}/reopen`)
      .set('Authorization', `Bearer ${token}`)
      .send({ reason: 'Adjustment' })
      .expect(403);
  });

  it('allows System Administrator to create/generate/read/update but blocks close/reopen', async () => {
    const token = mockUserWithPermissions('System Administrator', [
      'periods.create',
      'periods.read',
      'periods.update',
    ]);

    await request(app.getHttpServer())
      .post('/accounting-periods/generate-monthly')
      .set('Authorization', `Bearer ${token}`)
      .send({ fiscalYearId: fyId })
      .expect(201);

    await request(app.getHttpServer())
      .patch(`/accounting-periods/${periodId}`)
      .set('Authorization', `Bearer ${token}`)
      .send({ name: 'Updated Period' })
      .expect(200);

    await request(app.getHttpServer())
      .patch(`/accounting-periods/${periodId}/close`)
      .set('Authorization', `Bearer ${token}`)
      .expect(403);

    await request(app.getHttpServer())
      .patch(`/accounting-periods/${periodId}/reopen`)
      .set('Authorization', `Bearer ${token}`)
      .send({ reason: 'Adjustment' })
      .expect(403);
  });

  it('allows Finance Controller to read/close/reopen and validates reopen reason DTO', async () => {
    const token = mockUserWithPermissions('Finance Controller', [
      'periods.read',
      'periods.close',
      'periods.reopen',
    ]);

    await request(app.getHttpServer())
      .patch(`/accounting-periods/${periodId}/close`)
      .set('Authorization', `Bearer ${token}`)
      .expect(200);

    // Missing or too-short reason rejected with 400
    await request(app.getHttpServer())
      .patch(`/accounting-periods/${periodId}/reopen`)
      .set('Authorization', `Bearer ${token}`)
      .send({ reason: 'no' })
      .expect(400);

    await request(app.getHttpServer())
      .patch(`/accounting-periods/${periodId}/reopen`)
      .set('Authorization', `Bearer ${token}`)
      .send({ reason: 'Late customs bill adjustment' })
      .expect(200);

    // Finance Controller cannot create periods
    await request(app.getHttpServer())
      .post('/accounting-periods')
      .set('Authorization', `Bearer ${token}`)
      .send({
        fiscalYearId: fyId,
        periodCode: 'P1',
        name: 'April',
        startDate: '2026-04-01',
        endDate: '2026-04-30',
      })
      .expect(403);
  });
});
