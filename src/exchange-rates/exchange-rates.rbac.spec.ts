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
import { ExchangeRatesController } from './exchange-rates.controller.js';
import { ExchangeRatesService } from './exchange-rates.service.js';

describe('ExchangeRates RBAC & Validation Integration', () => {
  const rateId = '11111111-1111-4111-8111-111111111111';
  const eurId = '22222222-2222-4222-8222-222222222222';
  const usdId = '33333333-3333-4333-8333-333333333333';
  const userId = '44444444-4444-4444-8444-444444444444';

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
    const sampleRate = {
      id: rateId,
      fromCurrencyId: eurId,
      toCurrencyId: usdId,
      rate: '1.085000',
      effectiveFrom: '2026-01-01T00:00:00.000Z',
      effectiveTo: null,
      source: 'ECB',
    };
    serviceMock = {
      createExchangeRate: vi.fn().mockResolvedValue(sampleRate),
      listExchangeRates: vi.fn().mockResolvedValue(emptyPage),
      getEffectiveExchangeRate: vi.fn().mockResolvedValue(sampleRate),
      getExchangeRateById: vi.fn().mockResolvedValue(sampleRate),
      updateExchangeRate: vi.fn().mockResolvedValue(sampleRate),
    };

    const moduleRef: TestingModule = await Test.createTestingModule({
      imports: [
        ConfigModule.forRoot({
          isGlobal: true,
          ignoreEnvFile: true,
          load: [
            () => ({
              JWT_ACCESS_SECRET: 'exchange-rates-rbac-secret',
              JWT_ACCESS_EXPIRES_IN: '15m',
              JWT_REFRESH_SECRET: 'exchange-rates-refresh-secret',
              JWT_REFRESH_EXPIRES_IN: '7d',
            }),
          ],
        }),
        DatabaseModule,
        AuthModule,
      ],
      controllers: [ExchangeRatesController],
      providers: [
        { provide: ExchangeRatesService, useValue: serviceMock },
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
      name: 'FX User',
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
    await request(app.getHttpServer()).get('/exchange-rates').expect(401);
    await request(app.getHttpServer())
      .get(`/exchange-rates/effective?fromCurrencyId=${eurId}&toCurrencyId=${usdId}`)
      .expect(401);
    await request(app.getHttpServer())
      .post('/exchange-rates')
      .send({
        fromCurrencyId: eurId,
        toCurrencyId: usdId,
        rate: '1.085',
        effectiveFrom: '2026-01-01T00:00:00.000Z',
      })
      .expect(401);
  });

  it('denies System Administrator from creating or updating exchange rates (403)', async () => {
    const sysAdminToken = signTokenForPermissions(
      [
        'currencies.create',
        'currencies.read',
        'currencies.update',
        'currencies.deactivate',
        'exchange_rates.read',
      ],
      'System Administrator',
    );

    await request(app.getHttpServer())
      .get('/exchange-rates')
      .set('Authorization', `Bearer ${sysAdminToken}`)
      .expect(200);

    await request(app.getHttpServer())
      .post('/exchange-rates')
      .set('Authorization', `Bearer ${sysAdminToken}`)
      .send({
        fromCurrencyId: eurId,
        toCurrencyId: usdId,
        rate: '1.085',
        effectiveFrom: '2026-01-01T00:00:00.000Z',
      })
      .expect(403);

    await request(app.getHttpServer())
      .patch(`/exchange-rates/${rateId}`)
      .set('Authorization', `Bearer ${sysAdminToken}`)
      .send({ source: 'MANUAL' })
      .expect(403);
  });

  it('denies roles without exchange_rates.read from reading exchange rates (403)', async () => {
    const collectionsToken = signTokenForPermissions(
      ['currencies.read', 'ar_invoices.read'],
      'Collections Officer',
    );

    await request(app.getHttpServer())
      .get('/exchange-rates')
      .set('Authorization', `Bearer ${collectionsToken}`)
      .expect(403);
    await request(app.getHttpServer())
      .get(
        `/exchange-rates/effective?fromCurrencyId=${eurId}&toCurrencyId=${usdId}`,
      )
      .set('Authorization', `Bearer ${collectionsToken}`)
      .expect(403);
    await request(app.getHttpServer())
      .get(`/exchange-rates/${rateId}`)
      .set('Authorization', `Bearer ${collectionsToken}`)
      .expect(403);
  });

  it('allows Finance Controller / Accountant to create, read, resolve effective, and update exchange rates', async () => {
    const financeToken = signTokenForPermissions(
      [
        'exchange_rates.create',
        'exchange_rates.read',
        'exchange_rates.update',
      ],
      'Finance Controller',
    );

    await request(app.getHttpServer())
      .post('/exchange-rates')
      .set('Authorization', `Bearer ${financeToken}`)
      .send({
        fromCurrencyId: eurId,
        toCurrencyId: usdId,
        rate: '1.085',
        effectiveFrom: '2026-01-01T00:00:00.000Z',
        source: 'ECB',
      })
      .expect(201);

    await request(app.getHttpServer())
      .get('/exchange-rates')
      .set('Authorization', `Bearer ${financeToken}`)
      .expect(200);

    await request(app.getHttpServer())
      .get(
        `/exchange-rates/effective?fromCurrencyId=${eurId}&toCurrencyId=${usdId}&asOf=2026-01-15T00:00:00.000Z`,
      )
      .set('Authorization', `Bearer ${financeToken}`)
      .expect(200);

    await request(app.getHttpServer())
      .get(`/exchange-rates/${rateId}`)
      .set('Authorization', `Bearer ${financeToken}`)
      .expect(200);

    await request(app.getHttpServer())
      .patch(`/exchange-rates/${rateId}`)
      .set('Authorization', `Bearer ${financeToken}`)
      .send({ effectiveTo: '2026-02-01T00:00:00.000Z' })
      .expect(200);
  });

  it('returns 400 on invalid DTO payloads and invalid UUIDs', async () => {
    const accountantToken = signTokenForPermissions(
      ['exchange_rates.create', 'exchange_rates.read', 'exchange_rates.update'],
      'Accountant',
    );

    await request(app.getHttpServer())
      .post('/exchange-rates')
      .set('Authorization', `Bearer ${accountantToken}`)
      .send({
        fromCurrencyId: eurId,
        toCurrencyId: usdId,
        rate: 'not-a-number',
        effectiveFrom: '2026-01-01T00:00:00.000Z',
      })
      .expect(400);

    await request(app.getHttpServer())
      .get(`/exchange-rates/effective?fromCurrencyId=bad&toCurrencyId=${usdId}`)
      .set('Authorization', `Bearer ${accountantToken}`)
      .expect(400);

    await request(app.getHttpServer())
      .patch(`/exchange-rates/${rateId}`)
      .set('Authorization', `Bearer ${accountantToken}`)
      .send({ effectiveFrom: '2026-01-05T00:00:00.000Z' })
      .expect(400);

    await request(app.getHttpServer())
      .get('/exchange-rates/not-a-uuid')
      .set('Authorization', `Bearer ${accountantToken}`)
      .expect(400);
  });
});
