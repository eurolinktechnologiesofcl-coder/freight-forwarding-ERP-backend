import { ValidationPipe, type INestApplication } from '@nestjs/common';
import { ConfigModule } from '@nestjs/config';
import { APP_GUARD } from '@nestjs/core';
import { JwtService } from '@nestjs/jwt';
import { Test, type TestingModule } from '@nestjs/testing';
import { TransportMode } from '@prisma/client';
import request from 'supertest';
import { vi } from 'vitest';
import { AuthModule } from '../auth/auth.module.js';
import { JwtAuthGuard } from '../auth/guards/jwt-auth.guard.js';
import { PermissionsGuard } from '../auth/guards/permissions.guard.js';
import { DatabaseModule } from '../database/database.module.js';
import { PrismaService } from '../database/prisma.service.js';
import { RateRequestsController } from './rate-requests.controller.js';
import { RateRequestsService } from './rate-requests.service.js';

describe('RateRequests RBAC & Validation Integration', () => {
  const userId = '11111111-1111-4111-8111-111111111111';
  const rrId = '22222222-2222-4222-8222-222222222222';
  const enquiryId = '33333333-3333-4333-8333-333333333333';
  const logId = '44444444-4444-4444-8444-444444444444';

  let app: INestApplication;
  let jwtService: JwtService;
  let prismaMock: { user: { findUnique: ReturnType<typeof vi.fn> } };
  let serviceMock: Record<string, ReturnType<typeof vi.fn>>;

  beforeEach(async () => {
    prismaMock = { user: { findUnique: vi.fn() } };
    serviceMock = {
      createRateRequest: vi.fn().mockResolvedValue({ id: rrId }),
      listRateRequests: vi.fn().mockResolvedValue({
        data: [],
        meta: { page: 1, limit: 50, total: 0, totalPages: 0 },
      }),
      getRateRequestById: vi.fn().mockResolvedValue({ id: rrId }),
      updateRateRequest: vi.fn().mockResolvedValue({ id: rrId }),
      sendRateRequest: vi.fn().mockResolvedValue({ id: rrId, status: 'SENT' }),
      retryEmailLog: vi.fn().mockResolvedValue({ id: logId }),
      closeRateRequest: vi.fn().mockResolvedValue({ id: rrId, status: 'CLOSED' }),
      cancelRateRequest: vi
        .fn()
        .mockResolvedValue({ id: rrId, status: 'CANCELLED' }),
    };

    const moduleRef: TestingModule = await Test.createTestingModule({
      imports: [
        ConfigModule.forRoot({
          isGlobal: true,
          ignoreEnvFile: true,
          load: [
            () => ({
              JWT_ACCESS_SECRET: 'rr-rbac-secret',
              JWT_ACCESS_EXPIRES_IN: '15m',
              JWT_REFRESH_SECRET: 'rr-refresh-secret',
              JWT_REFRESH_EXPIRES_IN: '7d',
            }),
          ],
        }),
        DatabaseModule,
        AuthModule,
      ],
      controllers: [RateRequestsController],
      providers: [
        { provide: RateRequestsService, useValue: serviceMock },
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

  it('rejects unauthenticated requests with 401 across all 8 endpoints', async () => {
    const server = app.getHttpServer();
    await request(server).post('/rate-requests').send({}).expect(401);
    await request(server).get('/rate-requests').expect(401);
    await request(server).get(`/rate-requests/${rrId}`).expect(401);
    await request(server).patch(`/rate-requests/${rrId}`).send({}).expect(401);
    await request(server).post(`/rate-requests/${rrId}/send`).expect(401);
    await request(server)
      .post(`/rate-requests/${rrId}/email-logs/${logId}/retry`)
      .expect(401);
    await request(server)
      .patch(`/rate-requests/${rrId}/close`)
      .send({})
      .expect(401);
    await request(server)
      .patch(`/rate-requests/${rrId}/cancel`)
      .send({})
      .expect(401);
  });

  it('enforces exact rate_requests permissions and rejects System Administrator', async () => {
    const server = app.getHttpServer();
    const sysAdminToken = signTokenForPermissions(
      ['users.read', 'audit_logs.read'],
      'System Administrator',
    );

    await request(server)
      .post('/rate-requests')
      .set('Authorization', `Bearer ${sysAdminToken}`)
      .send({ requestNo: 'RR-1', enquiryId, mode: TransportMode.SEA })
      .expect(403);
    await request(server)
      .get('/rate-requests')
      .set('Authorization', `Bearer ${sysAdminToken}`)
      .expect(403);
    await request(server)
      .post(`/rate-requests/${rrId}/send`)
      .set('Authorization', `Bearer ${sysAdminToken}`)
      .expect(403);
    await request(server)
      .patch(`/rate-requests/${rrId}/cancel`)
      .set('Authorization', `Bearer ${sysAdminToken}`)
      .send({})
      .expect(403);

    const updateOnlyToken = signTokenForPermissions(['rate_requests.update']);
    await request(server)
      .patch(`/rate-requests/${rrId}`)
      .set('Authorization', `Bearer ${updateOnlyToken}`)
      .send({ notes: 'Updated' })
      .expect(200);
    await request(server)
      .patch(`/rate-requests/${rrId}/close`)
      .set('Authorization', `Bearer ${updateOnlyToken}`)
      .send({})
      .expect(200);
    await request(server)
      .post(`/rate-requests/${rrId}/send`)
      .set('Authorization', `Bearer ${updateOnlyToken}`)
      .expect(403);
    await request(server)
      .patch(`/rate-requests/${rrId}/cancel`)
      .set('Authorization', `Bearer ${updateOnlyToken}`)
      .send({})
      .expect(403);

    const cancelToken = signTokenForPermissions(['rate_requests.cancel']);
    await request(server)
      .patch(`/rate-requests/${rrId}/cancel`)
      .set('Authorization', `Bearer ${cancelToken}`)
      .send({ reason: 'Not needed' })
      .expect(200);

    const sendToken = signTokenForPermissions(['rate_requests.send']);
    await request(server)
      .post(`/rate-requests/${rrId}/send`)
      .set('Authorization', `Bearer ${sendToken}`)
      .expect(201);
    await request(server)
      .post(`/rate-requests/${rrId}/email-logs/${logId}/retry`)
      .set('Authorization', `Bearer ${sendToken}`)
      .expect(201);
  });

  it('validates DTOs: rejects status on PATCH, invalid email, and limit > 100', async () => {
    const server = app.getHttpServer();
    const token = signTokenForPermissions([
      'rate_requests.create',
      'rate_requests.read',
      'rate_requests.update',
    ]);

    await request(server)
      .patch(`/rate-requests/${rrId}`)
      .set('Authorization', `Bearer ${token}`)
      .send({ status: 'SENT' })
      .expect(400);

    await request(server)
      .post('/rate-requests')
      .set('Authorization', `Bearer ${token}`)
      .send({
        requestNo: 'RR-1',
        enquiryId,
        mode: TransportMode.SEA,
        recipients: [{ recipientEmail: 'not-an-email' }],
      })
      .expect(400);

    await request(server)
      .get('/rate-requests?limit=101')
      .set('Authorization', `Bearer ${token}`)
      .expect(400);
  });
});
