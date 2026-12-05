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
import { VendorRateCardsController } from './vendor-rate-cards.controller.js';
import { VendorRateCardsService } from './vendor-rate-cards.service.js';
import { VendorsController } from './vendors.controller.js';
import { VendorsService } from './vendors.service.js';

describe('Vendors & VendorRateCards RBAC & Validation Integration', () => {
  const userId = '11111111-1111-4111-8111-111111111111';
  const vendorId = '22222222-2222-4222-8222-222222222222';
  const currencyId = '33333333-3333-4333-8333-333333333333';
  const chargeCodeId = '44444444-4444-4444-8444-444444444444';
  const rateCardId = '55555555-5555-4555-8555-555555555555';

  let app: INestApplication;
  let jwtService: JwtService;
  let prismaMock: { user: { findUnique: ReturnType<typeof vi.fn> } };
  let vendorsServiceMock: Record<string, ReturnType<typeof vi.fn>>;
  let rateCardsServiceMock: Record<string, ReturnType<typeof vi.fn>>;

  beforeEach(async () => {
    prismaMock = { user: { findUnique: vi.fn() } };
    vendorsServiceMock = {
      createVendor: vi.fn().mockResolvedValue({ id: vendorId, code: 'V1' }),
      listVendors: vi.fn().mockResolvedValue({
        data: [],
        meta: { page: 1, limit: 50, total: 0, totalPages: 0 },
      }),
      getVendorById: vi.fn().mockResolvedValue({ id: vendorId, code: 'V1' }),
      updateVendor: vi.fn().mockResolvedValue({ id: vendorId, code: 'V1' }),
      deactivateVendor: vi
        .fn()
        .mockResolvedValue({ id: vendorId, isActive: false }),
      upsertVendorCurrency: vi.fn().mockResolvedValue({ id: vendorId }),
      deactivateVendorCurrency: vi.fn().mockResolvedValue({ id: vendorId }),
      setDefaultCurrency: vi.fn().mockResolvedValue({ id: vendorId }),
    };
    rateCardsServiceMock = {
      createRateCard: vi.fn().mockResolvedValue({ id: rateCardId }),
      listRateCards: vi.fn().mockResolvedValue({
        data: [],
        meta: { page: 1, limit: 50, total: 0, totalPages: 0 },
      }),
      getRateCardById: vi.fn().mockResolvedValue({ id: rateCardId }),
      updateRateCard: vi.fn().mockResolvedValue({ id: rateCardId }),
      deactivateRateCard: vi
        .fn()
        .mockResolvedValue({ id: rateCardId, isActive: false }),
    };

    const moduleRef: TestingModule = await Test.createTestingModule({
      imports: [
        ConfigModule.forRoot({
          isGlobal: true,
          ignoreEnvFile: true,
          load: [
            () => ({
              JWT_ACCESS_SECRET: 'vendors-rbac-secret',
              JWT_ACCESS_EXPIRES_IN: '15m',
              JWT_REFRESH_SECRET: 'vendors-refresh-secret',
              JWT_REFRESH_EXPIRES_IN: '7d',
            }),
          ],
        }),
        DatabaseModule,
        AuthModule,
      ],
      controllers: [VendorsController, VendorRateCardsController],
      providers: [
        { provide: VendorsService, useValue: vendorsServiceMock },
        { provide: VendorRateCardsService, useValue: rateCardsServiceMock },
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
      name: 'Vendor Test User',
      email: 'vendor@erp.local',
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
    return jwtService.sign({ sub: userId, email: 'vendor@erp.local' });
  }

  it('rejects unauthenticated requests with 401 across all 13 endpoints', async () => {
    await request(app.getHttpServer())
      .post('/vendors')
      .send({ code: 'V1', name: 'V1' })
      .expect(401);
    await request(app.getHttpServer()).get('/vendors').expect(401);
    await request(app.getHttpServer()).get(`/vendors/${vendorId}`).expect(401);
    await request(app.getHttpServer())
      .patch(`/vendors/${vendorId}`)
      .send({ name: 'V2' })
      .expect(401);
    await request(app.getHttpServer())
      .patch(`/vendors/${vendorId}/deactivate`)
      .expect(401);
    await request(app.getHttpServer())
      .put(`/vendors/${vendorId}/currencies`)
      .send({ currencyId })
      .expect(401);
    await request(app.getHttpServer())
      .patch(`/vendors/${vendorId}/currencies/${currencyId}/deactivate`)
      .expect(401);
    await request(app.getHttpServer())
      .patch(`/vendors/${vendorId}/default-currency`)
      .send({ currencyId })
      .expect(401);

    await request(app.getHttpServer())
      .post('/vendor-rate-cards')
      .send({
        vendorId,
        chargeCodeId,
        currencyId,
        rate: '100',
        validFrom: '2026-12-01',
      })
      .expect(401);
    await request(app.getHttpServer()).get('/vendor-rate-cards').expect(401);
    await request(app.getHttpServer())
      .get(`/vendor-rate-cards/${rateCardId}`)
      .expect(401);
    await request(app.getHttpServer())
      .patch(`/vendor-rate-cards/${rateCardId}`)
      .send({ rate: '200' })
      .expect(401);
    await request(app.getHttpServer())
      .patch(`/vendor-rate-cards/${rateCardId}/deactivate`)
      .expect(401);
  });

  it('enforces vendors.create, vendors.read, vendors.update, and vendors.deactivate independently', async () => {
    const readToken = signTokenForPermissions(['vendors.read']);
    await request(app.getHttpServer())
      .get('/vendors')
      .set('Authorization', `Bearer ${readToken}`)
      .expect(200);
    await request(app.getHttpServer())
      .get('/vendor-rate-cards')
      .set('Authorization', `Bearer ${readToken}`)
      .expect(200);
    await request(app.getHttpServer())
      .post('/vendors')
      .set('Authorization', `Bearer ${readToken}`)
      .send({ code: 'V1', name: 'V1' })
      .expect(403);
    await request(app.getHttpServer())
      .post('/vendor-rate-cards')
      .set('Authorization', `Bearer ${readToken}`)
      .send({
        vendorId,
        chargeCodeId,
        currencyId,
        rate: '100',
        validFrom: '2026-12-01',
      })
      .expect(403);

    const updateToken = signTokenForPermissions(['vendors.update']);
    await request(app.getHttpServer())
      .put(`/vendors/${vendorId}/currencies`)
      .set('Authorization', `Bearer ${updateToken}`)
      .send({ currencyId, isDefault: true })
      .expect(200);
    await request(app.getHttpServer())
      .patch(`/vendors/${vendorId}/default-currency`)
      .set('Authorization', `Bearer ${updateToken}`)
      .send({ currencyId: null })
      .expect(200);
    await request(app.getHttpServer())
      .patch(`/vendors/${vendorId}/deactivate`)
      .set('Authorization', `Bearer ${updateToken}`)
      .expect(403);
    await request(app.getHttpServer())
      .patch(`/vendor-rate-cards/${rateCardId}/deactivate`)
      .set('Authorization', `Bearer ${updateToken}`)
      .expect(403);

    const deactivateToken = signTokenForPermissions(['vendors.deactivate']);
    await request(app.getHttpServer())
      .patch(`/vendors/${vendorId}/deactivate`)
      .set('Authorization', `Bearer ${deactivateToken}`)
      .expect(200);
    await request(app.getHttpServer())
      .patch(`/vendor-rate-cards/${rateCardId}/deactivate`)
      .set('Authorization', `Bearer ${deactivateToken}`)
      .expect(200);
  });

  it('rejects invalid enums, negative/over-precision rates, isActive on PATCH, and unknown fields with 400', async () => {
    const adminToken = signTokenForPermissions([
      'vendors.create',
      'vendors.update',
    ]);

    await request(app.getHttpServer())
      .post('/vendors')
      .set('Authorization', `Bearer ${adminToken}`)
      .send({ code: 'V1', name: 'V1', vendorType: 'INVALID_TYPE' })
      .expect(400);

    await request(app.getHttpServer())
      .patch(`/vendors/${vendorId}`)
      .set('Authorization', `Bearer ${adminToken}`)
      .send({ isActive: false })
      .expect(400);

    await request(app.getHttpServer())
      .patch(`/vendors/${vendorId}/default-currency`)
      .set('Authorization', `Bearer ${adminToken}`)
      .send({})
      .expect(400);

    await request(app.getHttpServer())
      .post('/vendor-rate-cards')
      .set('Authorization', `Bearer ${adminToken}`)
      .send({
        vendorId,
        chargeCodeId,
        currencyId,
        rate: '-5',
        validFrom: '2026-12-01',
      })
      .expect(400);

    await request(app.getHttpServer())
      .post('/vendor-rate-cards')
      .set('Authorization', `Bearer ${adminToken}`)
      .send({
        vendorId,
        chargeCodeId,
        currencyId,
        rate: '10.12345',
        validFrom: '2026-12-01',
      })
      .expect(400);

    await request(app.getHttpServer())
      .patch(`/vendor-rate-cards/${rateCardId}`)
      .set('Authorization', `Bearer ${adminToken}`)
      .send({ isActive: false })
      .expect(400);

    expect(vendorsServiceMock.createVendor).not.toHaveBeenCalled();
    expect(vendorsServiceMock.updateVendor).not.toHaveBeenCalled();
    expect(vendorsServiceMock.setDefaultCurrency).not.toHaveBeenCalled();
    expect(rateCardsServiceMock.createRateCard).not.toHaveBeenCalled();
    expect(rateCardsServiceMock.updateRateCard).not.toHaveBeenCalled();
  });
});
