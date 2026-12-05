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
import { CurrenciesController } from './currencies.controller.js';
import { CurrenciesService } from './currencies.service.js';

describe('Currencies RBAC & Validation Integration', () => {
  const currencyId = '11111111-1111-4111-8111-111111111111';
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
    serviceMock = {
      createCurrency: vi.fn().mockResolvedValue({
        id: currencyId,
        code: 'GBP',
        name: 'British Pound',
        symbol: '£',
        decimalPlaces: 2,
        isBase: false,
        isActive: true,
      }),
      listCurrencies: vi.fn().mockResolvedValue(emptyPage),
      getCurrencyById: vi.fn().mockResolvedValue({
        id: currencyId,
        code: 'GBP',
        name: 'British Pound',
      }),
      updateCurrency: vi.fn().mockResolvedValue({
        id: currencyId,
        code: 'GBP',
        name: 'Pound Sterling',
      }),
      deactivateCurrency: vi.fn().mockResolvedValue({
        id: currencyId,
        isActive: false,
      }),
    };

    const moduleRef: TestingModule = await Test.createTestingModule({
      imports: [
        ConfigModule.forRoot({
          isGlobal: true,
          ignoreEnvFile: true,
          load: [
            () => ({
              JWT_ACCESS_SECRET: 'currencies-rbac-secret',
              JWT_ACCESS_EXPIRES_IN: '15m',
              JWT_REFRESH_SECRET: 'currencies-refresh-secret',
              JWT_REFRESH_EXPIRES_IN: '7d',
            }),
          ],
        }),
        DatabaseModule,
        AuthModule,
      ],
      controllers: [CurrenciesController],
      providers: [
        { provide: CurrenciesService, useValue: serviceMock },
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
      name: 'Currency User',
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

  it('returns 401 without bearer token', async () => {
    await request(app.getHttpServer()).get('/currencies').expect(401);
    await request(app.getHttpServer())
      .post('/currencies')
      .send({ code: 'GBP', name: 'British Pound' })
      .expect(401);
    await request(app.getHttpServer())
      .patch(`/currencies/${currencyId}/deactivate`)
      .expect(401);
  });

  it('returns 403 for roles lacking required currency permissions', async () => {
    const financeToken = signTokenForPermissions(
      ['currencies.read', 'exchange_rates.create', 'exchange_rates.update'],
      'Finance Controller',
    );

    await request(app.getHttpServer())
      .post('/currencies')
      .set('Authorization', `Bearer ${financeToken}`)
      .send({ code: 'GBP', name: 'British Pound' })
      .expect(403);

    await request(app.getHttpServer())
      .patch(`/currencies/${currencyId}`)
      .set('Authorization', `Bearer ${financeToken}`)
      .send({ name: 'Pound Sterling' })
      .expect(403);

    await request(app.getHttpServer())
      .patch(`/currencies/${currencyId}/deactivate`)
      .set('Authorization', `Bearer ${financeToken}`)
      .expect(403);

    const noReadToken = signTokenForPermissions(['customers.read'], 'Limited');
    await request(app.getHttpServer())
      .get('/currencies')
      .set('Authorization', `Bearer ${noReadToken}`)
      .expect(403);
    await request(app.getHttpServer())
      .get(`/currencies/${currencyId}`)
      .set('Authorization', `Bearer ${noReadToken}`)
      .expect(403);
  });

  it('allows System Administrator to create, read, update, and deactivate currencies', async () => {
    const adminToken = signTokenForPermissions(
      [
        'currencies.create',
        'currencies.read',
        'currencies.update',
        'currencies.deactivate',
      ],
      'System Administrator',
    );

    await request(app.getHttpServer())
      .post('/currencies')
      .set('Authorization', `Bearer ${adminToken}`)
      .send({ code: 'gbp', name: 'British Pound', symbol: '£', decimalPlaces: 2 })
      .expect(201);
    expect(serviceMock.createCurrency).toHaveBeenCalledWith(
      expect.objectContaining({ code: 'gbp', name: 'British Pound' }),
      userId,
    );

    await request(app.getHttpServer())
      .get('/currencies')
      .set('Authorization', `Bearer ${adminToken}`)
      .expect(200);

    await request(app.getHttpServer())
      .get(`/currencies/${currencyId}`)
      .set('Authorization', `Bearer ${adminToken}`)
      .expect(200);

    await request(app.getHttpServer())
      .patch(`/currencies/${currencyId}`)
      .set('Authorization', `Bearer ${adminToken}`)
      .send({ name: 'Pound Sterling' })
      .expect(200);

    await request(app.getHttpServer())
      .patch(`/currencies/${currencyId}/deactivate`)
      .set('Authorization', `Bearer ${adminToken}`)
      .expect(200);
  });

  it('returns 400 on invalid DTO payloads and invalid UUIDs', async () => {
    const adminToken = signTokenForPermissions(
      ['currencies.create', 'currencies.read', 'currencies.update'],
      'System Administrator',
    );

    await request(app.getHttpServer())
      .post('/currencies')
      .set('Authorization', `Bearer ${adminToken}`)
      .send({ code: 'TOOLONGCODE123', name: 'Invalid Code' })
      .expect(400);

    await request(app.getHttpServer())
      .post('/currencies')
      .set('Authorization', `Bearer ${adminToken}`)
      .send({ code: 'USD', name: 'Too many decimals', decimalPlaces: 7 })
      .expect(400);

    await request(app.getHttpServer())
      .patch(`/currencies/${currencyId}`)
      .set('Authorization', `Bearer ${adminToken}`)
      .send({ isBase: true })
      .expect(400);

    await request(app.getHttpServer())
      .get('/currencies/not-a-uuid')
      .set('Authorization', `Bearer ${adminToken}`)
      .expect(400);
  });
});
