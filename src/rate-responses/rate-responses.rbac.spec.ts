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
import { RateResponsesController } from './rate-responses.controller.js';
import { RateResponsesService } from './rate-responses.service.js';

describe('RateResponses RBAC & Validation Integration', () => {
  const userId = '11111111-1111-4111-8111-111111111111';
  const rrId = '22222222-2222-4222-8222-222222222222';
  const recipientId = '33333333-3333-4333-8333-333333333333';
  const itemId = '44444444-4444-4444-8444-444444444444';
  const chargeCodeId = '55555555-5555-4555-8555-555555555555';
  const currencyId = '66666666-6666-4666-8666-666666666666';
  const lineId = '77777777-7777-4777-8777-777777777777';

  let app: INestApplication;
  let jwtService: JwtService;
  let prismaMock: { user: { findUnique: ReturnType<typeof vi.fn> } };
  let serviceMock: Record<string, ReturnType<typeof vi.fn>>;

  beforeEach(async () => {
    prismaMock = { user: { findUnique: vi.fn() } };
    serviceMock = {
      recordResponse: vi.fn().mockResolvedValue({ id: 'resp-1' }),
      listResponses: vi.fn().mockResolvedValue({ id: rrId, recipients: [] }),
      compareRates: vi.fn().mockResolvedValue({ rateRequestId: rrId, items: [] }),
      selectResponseLine: vi
        .fn()
        .mockResolvedValue({ rateRequestId: rrId, selectedRateResponseLineId: lineId }),
    };

    const moduleRef: TestingModule = await Test.createTestingModule({
      imports: [
        ConfigModule.forRoot({
          isGlobal: true,
          ignoreEnvFile: true,
          load: [
            () => ({
              JWT_ACCESS_SECRET: 'rresp-rbac-secret',
              JWT_ACCESS_EXPIRES_IN: '15m',
              JWT_REFRESH_SECRET: 'rresp-refresh-secret',
              JWT_REFRESH_EXPIRES_IN: '7d',
            }),
          ],
        }),
        DatabaseModule,
        AuthModule,
      ],
      controllers: [RateResponsesController],
      providers: [
        { provide: RateResponsesService, useValue: serviceMock },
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

  function signTokenForPermissions(permissions: string[], roleName = 'Sales / Customer Service') {
    prismaMock.user.findUnique.mockResolvedValue({
      id: userId,
      email: 'sales@example.com',
      name: 'Sales User',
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

    return jwtService.sign({ sub: userId, email: 'sales@example.com' });
  }

  it('rejects unauthenticated requests with 401 across all 4 endpoints', async () => {
    const server = app.getHttpServer();
    await request(server)
      .post(`/rate-requests/${rrId}/recipients/${recipientId}/responses`)
      .send({})
      .expect(401);
    await request(server)
      .get(`/rate-requests/${rrId}/responses`)
      .expect(401);
    await request(server)
      .get(`/rate-requests/${rrId}/comparison`)
      .expect(401);
    await request(server)
      .patch(`/rate-requests/${rrId}/items/${itemId}/select-response-line`)
      .send({ rateResponseLineId: null })
      .expect(401);
  });

  it('enforces exact rate_requests permissions and rejects System Administrator', async () => {
    const server = app.getHttpServer();
    const sysAdminToken = signTokenForPermissions(
      ['users.read', 'audit_logs.read'],
      'System Administrator',
    );

    const validPayload = {
      currencyId,
      lines: [
        { rateRequestItemId: itemId, chargeCodeId, amount: 100, currencyId },
      ],
    };

    await request(server)
      .post(`/rate-requests/${rrId}/recipients/${recipientId}/responses`)
      .set('Authorization', `Bearer ${sysAdminToken}`)
      .send(validPayload)
      .expect(403);
    await request(server)
      .get(`/rate-requests/${rrId}/responses`)
      .set('Authorization', `Bearer ${sysAdminToken}`)
      .expect(403);
    await request(server)
      .get(`/rate-requests/${rrId}/comparison`)
      .set('Authorization', `Bearer ${sysAdminToken}`)
      .expect(403);
    await request(server)
      .patch(`/rate-requests/${rrId}/items/${itemId}/select-response-line`)
      .set('Authorization', `Bearer ${sysAdminToken}`)
      .send({ rateResponseLineId: lineId })
      .expect(403);

    const readOnlyToken = signTokenForPermissions(['rate_requests.read']);
    await request(server)
      .get(`/rate-requests/${rrId}/responses`)
      .set('Authorization', `Bearer ${readOnlyToken}`)
      .expect(200);
    await request(server)
      .get(`/rate-requests/${rrId}/comparison`)
      .set('Authorization', `Bearer ${readOnlyToken}`)
      .expect(200);
    await request(server)
      .post(`/rate-requests/${rrId}/recipients/${recipientId}/responses`)
      .set('Authorization', `Bearer ${readOnlyToken}`)
      .send(validPayload)
      .expect(403);
    await request(server)
      .patch(`/rate-requests/${rrId}/items/${itemId}/select-response-line`)
      .set('Authorization', `Bearer ${readOnlyToken}`)
      .send({ rateResponseLineId: lineId })
      .expect(403);

    const createToken = signTokenForPermissions(['rate_requests.create']);
    await request(server)
      .post(`/rate-requests/${rrId}/recipients/${recipientId}/responses`)
      .set('Authorization', `Bearer ${createToken}`)
      .send(validPayload)
      .expect(201);

    const updateToken = signTokenForPermissions(['rate_requests.update']);
    await request(server)
      .patch(`/rate-requests/${rrId}/items/${itemId}/select-response-line`)
      .set('Authorization', `Bearer ${updateToken}`)
      .send({ rateResponseLineId: null })
      .expect(200);
  });

  it('validates DTOs: requires non-empty lines, non-negative amount, and valid UUID', async () => {
    const server = app.getHttpServer();
    const token = signTokenForPermissions([
      'rate_requests.create',
      'rate_requests.update',
    ]);

    await request(server)
      .post(`/rate-requests/${rrId}/recipients/${recipientId}/responses`)
      .set('Authorization', `Bearer ${token}`)
      .send({ currencyId, lines: [] })
      .expect(400);

    await request(server)
      .post(`/rate-requests/${rrId}/recipients/${recipientId}/responses`)
      .set('Authorization', `Bearer ${token}`)
      .send({
        currencyId,
        lines: [
          { rateRequestItemId: itemId, chargeCodeId, amount: -5, currencyId },
        ],
      })
      .expect(400);

    await request(server)
      .patch(`/rate-requests/${rrId}/items/${itemId}/select-response-line`)
      .set('Authorization', `Bearer ${token}`)
      .send({ rateResponseLineId: 'not-a-uuid' })
      .expect(400);
  });
});
