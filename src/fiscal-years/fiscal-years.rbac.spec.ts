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
import { FiscalYearsController } from './fiscal-years.controller.js';
import { FiscalYearsService } from './fiscal-years.service.js';

describe('FiscalYears RBAC & Validation Integration', () => {
  const userId = '11111111-1111-4111-8111-111111111111';
  const fyId = '22222222-2222-4222-8222-222222222222';

  let app: INestApplication;
  let jwtService: JwtService;
  let prismaMock: { user: { findUnique: ReturnType<typeof vi.fn> } };
  let serviceMock: Record<string, ReturnType<typeof vi.fn>>;

  beforeEach(async () => {
    prismaMock = {
      user: { findUnique: vi.fn() },
    };
    serviceMock = {
      createFiscalYear: vi.fn().mockResolvedValue({ id: fyId }),
      listFiscalYears: vi.fn().mockResolvedValue({ data: [], meta: { page: 1, limit: 50, total: 0, totalPages: 0 } }),
      getFiscalYearById: vi.fn().mockResolvedValue({ id: fyId }),
      updateFiscalYear: vi.fn().mockResolvedValue({ id: fyId }),
    };

    const moduleRef: TestingModule = await Test.createTestingModule({
      imports: [
        ConfigModule.forRoot({
          isGlobal: true,
          ignoreEnvFile: true,
          load: [
            () => ({
              JWT_ACCESS_SECRET: 'fy-rbac-secret',
              JWT_ACCESS_EXPIRES_IN: '15m',
              JWT_REFRESH_SECRET: 'fy-refresh-secret',
              JWT_REFRESH_EXPIRES_IN: '7d',
            }),
          ],
        }),
        DatabaseModule,
        AuthModule,
      ],
      controllers: [FiscalYearsController],
      providers: [
        { provide: FiscalYearsService, useValue: serviceMock },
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
    await request(app.getHttpServer()).get('/fiscal-years').expect(401);
  });

  it('allows Accountant and Finance Controller read access but blocks create/update with 403', async () => {
    for (const role of ['Accountant', 'Finance Controller']) {
      const token = mockUserWithPermissions(role, ['fiscal_years.read']);
      await request(app.getHttpServer())
        .get('/fiscal-years')
        .set('Authorization', `Bearer ${token}`)
        .expect(200);
      await request(app.getHttpServer())
        .get(`/fiscal-years/${fyId}`)
        .set('Authorization', `Bearer ${token}`)
        .expect(200);
      await request(app.getHttpServer())
        .post('/fiscal-years')
        .set('Authorization', `Bearer ${token}`)
        .send({ code: 'FY26', name: 'FY 26', startDate: '2026-04-01', endDate: '2027-03-31' })
        .expect(403);
      await request(app.getHttpServer())
        .patch(`/fiscal-years/${fyId}`)
        .set('Authorization', `Bearer ${token}`)
        .send({ name: 'Updated' })
        .expect(403);
    }
  });

  it('allows System Administrator permissions and validates DTOs', async () => {
    const token = mockUserWithPermissions('System Administrator', [
      'fiscal_years.create',
      'fiscal_years.read',
      'fiscal_years.update',
    ]);

    await request(app.getHttpServer())
      .post('/fiscal-years')
      .set('Authorization', `Bearer ${token}`)
      .send({ code: 'FY26', name: 'FY 26', startDate: '01-04-2026', endDate: '2027-03-31' })
      .expect(400);

    await request(app.getHttpServer())
      .post('/fiscal-years')
      .set('Authorization', `Bearer ${token}`)
      .send({ code: 'FY26', name: 'FY 26', startDate: '2026-04-01', endDate: '2027-03-31' })
      .expect(201);

    await request(app.getHttpServer())
      .patch(`/fiscal-years/${fyId}`)
      .set('Authorization', `Bearer ${token}`)
      .send({ name: 'FY 2026-27' })
      .expect(200);
  });
});
