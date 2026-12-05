import { ValidationPipe, type INestApplication } from '@nestjs/common';
import { ConfigModule } from '@nestjs/config';
import { APP_GUARD } from '@nestjs/core';
import { JwtService } from '@nestjs/jwt';
import { Test, type TestingModule } from '@nestjs/testing';
import { ChargeCategory } from '@prisma/client';
import request from 'supertest';
import { vi } from 'vitest';
import { AuthModule } from '../auth/auth.module.js';
import { JwtAuthGuard } from '../auth/guards/jwt-auth.guard.js';
import { PermissionsGuard } from '../auth/guards/permissions.guard.js';
import { DatabaseModule } from '../database/database.module.js';
import { PrismaService } from '../database/prisma.service.js';
import { ChargeCodesController } from './charge-codes.controller.js';
import { ChargeCodesService } from './charge-codes.service.js';

describe('ChargeCodes RBAC & Validation Integration', () => {
  const ccId = '11111111-1111-4111-8111-111111111111';
  const userId = '22222222-2222-4222-8222-222222222222';

  let app: INestApplication;
  let jwtService: JwtService;
  let prismaMock: { user: { findUnique: ReturnType<typeof vi.fn> } };
  let serviceMock: Record<string, ReturnType<typeof vi.fn>>;

  beforeEach(async () => {
    prismaMock = { user: { findUnique: vi.fn() } };
    const sample = {
      id: ccId,
      code: 'OFRT',
      name: 'Ocean Freight',
      category: ChargeCategory.FREIGHT,
      defaultTaxTypeId: null,
      revenueAccountId: null,
      costAccountId: null,
      isActive: true,
    };
    serviceMock = {
      createChargeCode: vi.fn().mockResolvedValue(sample),
      listChargeCodes: vi.fn().mockResolvedValue({
        data: [],
        meta: { page: 1, limit: 50, total: 0, totalPages: 0 },
      }),
      getChargeCodeById: vi.fn().mockResolvedValue(sample),
      updateChargeCode: vi.fn().mockResolvedValue(sample),
      deactivateChargeCode: vi.fn().mockResolvedValue({ ...sample, isActive: false }),
    };

    const moduleRef: TestingModule = await Test.createTestingModule({
      imports: [
        ConfigModule.forRoot({
          isGlobal: true,
          ignoreEnvFile: true,
          load: [
            () => ({
              JWT_ACCESS_SECRET: 'charge-codes-rbac-secret',
              JWT_ACCESS_EXPIRES_IN: '15m',
              JWT_REFRESH_SECRET: 'charge-codes-refresh-secret',
              JWT_REFRESH_EXPIRES_IN: '7d',
            }),
          ],
        }),
        DatabaseModule,
        AuthModule,
      ],
      controllers: [ChargeCodesController],
      providers: [
        { provide: ChargeCodesService, useValue: serviceMock },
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

  function signTokenForPermissions(permissions: string[], roleName = 'Custom') {
    prismaMock.user.findUnique.mockResolvedValue({
      id: userId,
      name: 'Master User',
      email: 'user@erp.local',
      isActive: true,
      userRoles: [
        {
          role: {
            name: roleName,
            rolePermissions: permissions.map((name) => ({
              permission: { name },
            })),
          },
        },
      ],
    });
    return jwtService.sign({ sub: userId, email: 'user@erp.local' });
  }

  it('rejects unauthenticated requests with 401', async () => {
    await request(app.getHttpServer()).get('/charge-codes').expect(401);
  });

  it('enforces master_data.* permissions across all 5 endpoints', async () => {
    const readOnlyToken = signTokenForPermissions(
      ['master_data.read'],
      'Operations Executive',
    );
    await request(app.getHttpServer())
      .get('/charge-codes')
      .set('Authorization', `Bearer ${readOnlyToken}`)
      .expect(200);
    await request(app.getHttpServer())
      .get(`/charge-codes/${ccId}`)
      .set('Authorization', `Bearer ${readOnlyToken}`)
      .expect(200);
    await request(app.getHttpServer())
      .post('/charge-codes')
      .set('Authorization', `Bearer ${readOnlyToken}`)
      .send({ code: 'OFRT', name: 'Ocean', category: ChargeCategory.FREIGHT })
      .expect(403);
    await request(app.getHttpServer())
      .patch(`/charge-codes/${ccId}`)
      .set('Authorization', `Bearer ${readOnlyToken}`)
      .send({ name: 'Updated' })
      .expect(403);
    await request(app.getHttpServer())
      .patch(`/charge-codes/${ccId}/deactivate`)
      .set('Authorization', `Bearer ${readOnlyToken}`)
      .expect(403);

    const adminToken = signTokenForPermissions(
      [
        'master_data.create',
        'master_data.read',
        'master_data.update',
        'master_data.deactivate',
      ],
      'System Administrator',
    );
    await request(app.getHttpServer())
      .post('/charge-codes')
      .set('Authorization', `Bearer ${adminToken}`)
      .send({ code: ' ofrt ', name: ' Ocean Freight ', category: ChargeCategory.FREIGHT })
      .expect(201);
    expect(serviceMock.createChargeCode).toHaveBeenCalledWith(
      expect.objectContaining({
        code: 'OFRT',
        name: 'Ocean Freight',
        category: ChargeCategory.FREIGHT,
      }),
      userId,
    );
  });

  it('rejects invalid category, UUIDs, and arbitrary isActive on PATCH', async () => {
    const adminToken = signTokenForPermissions(
      ['master_data.create', 'master_data.update'],
      'System Administrator',
    );

    await request(app.getHttpServer())
      .post('/charge-codes')
      .set('Authorization', `Bearer ${adminToken}`)
      .send({ code: 'BAD', name: 'Bad', category: 'INVALID_CAT' })
      .expect(400);

    await request(app.getHttpServer())
      .post('/charge-codes')
      .set('Authorization', `Bearer ${adminToken}`)
      .send({
        code: 'BAD',
        name: 'Bad',
        category: ChargeCategory.FREIGHT,
        revenueAccountId: 'not-a-uuid',
      })
      .expect(400);

    await request(app.getHttpServer())
      .patch(`/charge-codes/${ccId}`)
      .set('Authorization', `Bearer ${adminToken}`)
      .send({ isActive: true })
      .expect(400);
  });
});
