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
import { TaxTypesController } from './tax-types.controller.js';
import { TaxTypesService } from './tax-types.service.js';

describe('TaxTypes RBAC & Validation Integration', () => {
  const taxTypeId = '11111111-1111-4111-8111-111111111111';
  const userId = '22222222-2222-4222-8222-222222222222';

  let app: INestApplication;
  let jwtService: JwtService;
  let prismaMock: { user: { findUnique: ReturnType<typeof vi.fn> } };
  let serviceMock: Record<string, ReturnType<typeof vi.fn>>;

  beforeEach(async () => {
    prismaMock = { user: { findUnique: vi.fn() } };
    const emptyPage = {
      data: [],
      meta: { page: 1, limit: 50, total: 0, totalPages: 0 },
    };
    const sample = {
      id: taxTypeId,
      code: 'VAT5',
      name: 'VAT 5%',
      percentage: '5.000',
      scope: 'PER_CHARGE_CODE',
      isActive: true,
    };
    serviceMock = {
      createTaxType: vi.fn().mockResolvedValue(sample),
      listTaxTypes: vi.fn().mockResolvedValue(emptyPage),
      getTaxTypeById: vi.fn().mockResolvedValue(sample),
      updateTaxType: vi.fn().mockResolvedValue(sample),
      deactivateTaxType: vi.fn().mockResolvedValue({ ...sample, isActive: false }),
    };

    const moduleRef: TestingModule = await Test.createTestingModule({
      imports: [
        ConfigModule.forRoot({
          isGlobal: true,
          ignoreEnvFile: true,
          load: [
            () => ({
              JWT_ACCESS_SECRET: 'tax-types-rbac-secret',
              JWT_ACCESS_EXPIRES_IN: '15m',
              JWT_REFRESH_SECRET: 'tax-types-refresh-secret',
              JWT_REFRESH_EXPIRES_IN: '7d',
            }),
          ],
        }),
        DatabaseModule,
        AuthModule,
      ],
      controllers: [TaxTypesController],
      providers: [
        { provide: TaxTypesService, useValue: serviceMock },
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
      name: 'Tax User',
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
    return jwtService.sign({
      sub: userId,
      email: 'user@erp.local',
      roles: [roleName],
    });
  }

  it('returns 401 without authentication on all endpoints', async () => {
    await request(app.getHttpServer()).get('/tax-types').expect(401);
    await request(app.getHttpServer()).get(`/tax-types/${taxTypeId}`).expect(401);
    await request(app.getHttpServer())
      .post('/tax-types')
      .send({ code: 'VAT5', name: 'VAT 5%', percentage: '5' })
      .expect(401);
    await request(app.getHttpServer())
      .patch(`/tax-types/${taxTypeId}`)
      .send({ name: 'VAT Updated' })
      .expect(401);
    await request(app.getHttpServer())
      .patch(`/tax-types/${taxTypeId}/deactivate`)
      .expect(401);
  });

  it('allows System Administrator read access and denies create/update/deactivate (403)', async () => {
    const sysAdminToken = signTokenForPermissions(
      ['taxes.read', 'currencies.create', 'master_data.create'],
      'System Administrator',
    );

    await request(app.getHttpServer())
      .get('/tax-types')
      .set('Authorization', `Bearer ${sysAdminToken}`)
      .expect(200);

    await request(app.getHttpServer())
      .get(`/tax-types/${taxTypeId}`)
      .set('Authorization', `Bearer ${sysAdminToken}`)
      .expect(200);

    await request(app.getHttpServer())
      .post('/tax-types')
      .set('Authorization', `Bearer ${sysAdminToken}`)
      .send({ code: 'VAT5', name: 'VAT 5%', percentage: '5' })
      .expect(403);

    await request(app.getHttpServer())
      .patch(`/tax-types/${taxTypeId}`)
      .set('Authorization', `Bearer ${sysAdminToken}`)
      .send({ percentage: '10' })
      .expect(403);

    await request(app.getHttpServer())
      .patch(`/tax-types/${taxTypeId}/deactivate`)
      .set('Authorization', `Bearer ${sysAdminToken}`)
      .expect(403);
  });

  it('denies Collections Officer without taxes.read (403) and allows seeded read roles (200)', async () => {
    const collectionsToken = signTokenForPermissions(
      ['currencies.read', 'collections.read'],
      'Collections Officer',
    );
    await request(app.getHttpServer())
      .get('/tax-types')
      .set('Authorization', `Bearer ${collectionsToken}`)
      .expect(403);

    const apOfficerToken = signTokenForPermissions(
      ['taxes.read', 'ap_bills.create'],
      'Accounts Payable Officer',
    );
    await request(app.getHttpServer())
      .get('/tax-types')
      .set('Authorization', `Bearer ${apOfficerToken}`)
      .expect(200);
  });

  it('allows Finance Controller to create, read, update, and deactivate tax types', async () => {
    const fcToken = signTokenForPermissions(
      ['taxes.create', 'taxes.read', 'taxes.update', 'taxes.deactivate'],
      'Finance Controller',
    );

    await request(app.getHttpServer())
      .post('/tax-types')
      .set('Authorization', `Bearer ${fcToken}`)
      .send({ code: 'VAT5', name: 'VAT 5%', percentage: '5.000' })
      .expect(201);

    await request(app.getHttpServer())
      .get('/tax-types')
      .set('Authorization', `Bearer ${fcToken}`)
      .expect(200);

    await request(app.getHttpServer())
      .get(`/tax-types/${taxTypeId}`)
      .set('Authorization', `Bearer ${fcToken}`)
      .expect(200);

    await request(app.getHttpServer())
      .patch(`/tax-types/${taxTypeId}`)
      .set('Authorization', `Bearer ${fcToken}`)
      .send({ percentage: '10.000' })
      .expect(200);

    await request(app.getHttpServer())
      .patch(`/tax-types/${taxTypeId}/deactivate`)
      .set('Authorization', `Bearer ${fcToken}`)
      .expect(200);
  });

  it('returns 400 on invalid DTO payloads and non-UUID params', async () => {
    const fcToken = signTokenForPermissions(
      ['taxes.create', 'taxes.read', 'taxes.update'],
      'Finance Controller',
    );

    await request(app.getHttpServer())
      .post('/tax-types')
      .set('Authorization', `Bearer ${fcToken}`)
      .send({ code: 'VAT5', name: 'Bad Pct', percentage: 'abc' })
      .expect(400);

    await request(app.getHttpServer())
      .patch(`/tax-types/${taxTypeId}`)
      .set('Authorization', `Bearer ${fcToken}`)
      .send({ code: 'IMMUTABLE' })
      .expect(400);

    await request(app.getHttpServer())
      .get('/tax-types/not-a-uuid')
      .set('Authorization', `Bearer ${fcToken}`)
      .expect(400);
  });
});
