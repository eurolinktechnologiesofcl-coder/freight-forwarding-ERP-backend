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
import { QuotationsController } from './quotations.controller.js';
import { QuotationsService } from './quotations.service.js';

describe('Quotations RBAC & Validation Integration', () => {
  const userId = '11111111-1111-4111-8111-111111111111';
  const quotationId = '22222222-2222-4222-8222-222222222222';
  const versionId = '33333333-3333-4333-8333-333333333333';
  const enquiryId = '44444444-4444-4444-8444-444444444444';
  const currencyId = '55555555-5555-4555-8555-555555555555';

  let app: INestApplication;
  let jwtService: JwtService;
  let prismaMock: { user: { findUnique: ReturnType<typeof vi.fn> } };
  let serviceMock: Record<string, ReturnType<typeof vi.fn>>;

  beforeEach(async () => {
    prismaMock = { user: { findUnique: vi.fn() } };
    serviceMock = {
      createQuotation: vi.fn().mockResolvedValue({ id: quotationId }),
      listQuotations: vi.fn().mockResolvedValue({
        data: [],
        meta: { page: 1, limit: 50, total: 0, totalPages: 0 },
      }),
      getQuotationById: vi.fn().mockResolvedValue({ id: quotationId }),
      createVersion: vi.fn().mockResolvedValue({ id: quotationId }),
      updateDraftVersion: vi.fn().mockResolvedValue({ id: quotationId }),
      submitVersionForApproval: vi.fn().mockResolvedValue({
        approvalRequest: { id: 'req-1' },
        quotationVersion: { id: versionId, status: 'PENDING_APPROVAL' },
      }),
      sendQuotation: vi.fn().mockResolvedValue({ id: quotationId, status: 'SENT' }),
      markWon: vi.fn().mockResolvedValue({ id: quotationId, status: 'WON' }),
      markLost: vi.fn().mockResolvedValue({ id: quotationId, status: 'LOST' }),
      markExpired: vi.fn().mockResolvedValue({ id: quotationId, status: 'EXPIRED' }),
      createFollowUp: vi.fn().mockResolvedValue({ id: 'fu-1' }),
      listFollowUps: vi.fn().mockResolvedValue({
        data: [],
        meta: { page: 1, limit: 50, total: 0, totalPages: 0 },
      }),
      updateFollowUp: vi.fn().mockResolvedValue({ id: 'fu-1', isCompleted: true }),
      listDueFollowUps: vi.fn().mockResolvedValue({
        data: [],
        meta: { page: 1, limit: 50, total: 0, totalPages: 0 },
      }),
    };

    const moduleRef: TestingModule = await Test.createTestingModule({
      imports: [
        ConfigModule.forRoot({
          isGlobal: true,
          ignoreEnvFile: true,
          load: [
            () => ({
              JWT_ACCESS_SECRET: 'quotations-rbac-secret',
              JWT_ACCESS_EXPIRES_IN: '15m',
              JWT_REFRESH_SECRET: 'quotations-refresh-secret',
              JWT_REFRESH_EXPIRES_IN: '7d',
            }),
          ],
        }),
        DatabaseModule,
        AuthModule,
      ],
      controllers: [QuotationsController],
      providers: [
        { provide: QuotationsService, useValue: serviceMock },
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

  function signTokenForPermissions(
    permissions: string[],
    roleName = 'Sales / Customer Service',
  ) {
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

  it('rejects unauthenticated requests with 401 across all 5 endpoints', async () => {
    await request(app.getHttpServer()).post('/quotations').send({}).expect(401);
    await request(app.getHttpServer()).get('/quotations').expect(401);
    await request(app.getHttpServer())
      .get(`/quotations/${quotationId}`)
      .expect(401);
    await request(app.getHttpServer())
      .post(`/quotations/${quotationId}/versions`)
      .send({})
      .expect(401);
    await request(app.getHttpServer())
      .patch(`/quotations/${quotationId}/versions/${versionId}`)
      .send({})
      .expect(401);
    await request(app.getHttpServer())
      .post(`/quotations/${quotationId}/versions/${versionId}/submit`)
      .expect(401);
    await request(app.getHttpServer())
      .post(`/quotations/${quotationId}/send`)
      .expect(401);
    await request(app.getHttpServer())
      .post(`/quotations/${quotationId}/won`)
      .send({})
      .expect(401);
    await request(app.getHttpServer())
      .post(`/quotations/${quotationId}/lost`)
      .send({ reason: 'Price' })
      .expect(401);
    await request(app.getHttpServer())
      .post(`/quotations/${quotationId}/expire`)
      .send({ reason: 'Expired' })
      .expect(401);
    await request(app.getHttpServer())
      .post(`/quotations/${quotationId}/follow-ups`)
      .send({})
      .expect(401);
    await request(app.getHttpServer())
      .get(`/quotations/${quotationId}/follow-ups`)
      .expect(401);
    await request(app.getHttpServer())
      .get('/quotations/follow-ups/due')
      .expect(401);
  });

  it('enforces default-deny RBAC including System Administrator without explicit permission', async () => {
    const adminNoPermToken = signTokenForPermissions([], 'System Administrator');
    await request(app.getHttpServer())
      .post('/quotations')
      .set('Authorization', `Bearer ${adminNoPermToken}`)
      .send({
        quotationNo: 'QUO-1',
        enquiryId,
        currencyId,
        validUntil: '2026-12-31',
      })
      .expect(403);

    const readOnlyToken = signTokenForPermissions(['quotations.read']);
    await request(app.getHttpServer())
      .get('/quotations')
      .set('Authorization', `Bearer ${readOnlyToken}`)
      .expect(200);
    await request(app.getHttpServer())
      .post('/quotations')
      .set('Authorization', `Bearer ${readOnlyToken}`)
      .send({
        quotationNo: 'QUO-1',
        enquiryId,
        currencyId,
        validUntil: '2026-12-31',
      })
      .expect(403);
    await request(app.getHttpServer())
      .post(`/quotations/${quotationId}/versions`)
      .set('Authorization', `Bearer ${readOnlyToken}`)
      .send({
        currencyId,
        validUntil: '2026-12-31',
      })
      .expect(403);
    await request(app.getHttpServer())
      .patch(`/quotations/${quotationId}/versions/${versionId}`)
      .set('Authorization', `Bearer ${readOnlyToken}`)
      .send({ validUntil: '2027-01-01' })
      .expect(403);
    await request(app.getHttpServer())
      .post(`/quotations/${quotationId}/versions/${versionId}/submit`)
      .set('Authorization', `Bearer ${readOnlyToken}`)
      .expect(403);
    await request(app.getHttpServer())
      .post(`/quotations/${quotationId}/send`)
      .set('Authorization', `Bearer ${readOnlyToken}`)
      .expect(403);
    await request(app.getHttpServer())
      .post(`/quotations/${quotationId}/won`)
      .set('Authorization', `Bearer ${readOnlyToken}`)
      .send({})
      .expect(403);
    await request(app.getHttpServer())
      .post(`/quotations/${quotationId}/lost`)
      .set('Authorization', `Bearer ${readOnlyToken}`)
      .send({ reason: 'Price' })
      .expect(403);
    await request(app.getHttpServer())
      .get('/quotations/follow-ups/due')
      .set('Authorization', `Bearer ${readOnlyToken}`)
      .expect(200);

    expect(serviceMock.createQuotation).not.toHaveBeenCalled();
  });

  it('validates DTOs and routes authorized requests to QuotationsService', async () => {
    const token = signTokenForPermissions([
      'quotations.create',
      'quotations.read',
      'quotations.update',
    ]);

    await request(app.getHttpServer())
      .post('/quotations')
      .set('Authorization', `Bearer ${token}`)
      .send({
        quotationNo: ' quo-100 ',
        enquiryId,
        currencyId,
        validUntil: '2026-12-31',
      })
      .expect(201);
    expect(serviceMock.createQuotation).toHaveBeenCalledWith(
      expect.objectContaining({ quotationNo: 'QUO-100' }),
      userId,
    );

    await request(app.getHttpServer())
      .post('/quotations')
      .set('Authorization', `Bearer ${token}`)
      .send({
        quotationNo: 'QUO-BAD',
        enquiryId,
        currencyId,
        validUntil: '2026-12-31',
        unexpectedField: true,
      })
      .expect(400);

    await request(app.getHttpServer())
      .get(`/quotations/${quotationId}`)
      .set('Authorization', `Bearer ${token}`)
      .expect(200);

    await request(app.getHttpServer())
      .post(`/quotations/${quotationId}/versions`)
      .set('Authorization', `Bearer ${token}`)
      .send({
        currencyId,
        validUntil: '2027-01-31',
      })
      .expect(201);

    await request(app.getHttpServer())
      .patch(`/quotations/${quotationId}/versions/${versionId}`)
      .set('Authorization', `Bearer ${token}`)
      .send({
        validUntil: '2027-02-28',
      })
      .expect(200);

    await request(app.getHttpServer())
      .post(`/quotations/${quotationId}/versions/${versionId}/submit`)
      .set('Authorization', `Bearer ${token}`)
      .expect(200);

    // send requires quotations.send specifically
    await request(app.getHttpServer())
      .post(`/quotations/${quotationId}/send`)
      .set('Authorization', `Bearer ${token}`)
      .expect(403);

    const sendToken = signTokenForPermissions(['quotations.send']);
    await request(app.getHttpServer())
      .post(`/quotations/${quotationId}/send`)
      .set('Authorization', `Bearer ${sendToken}`)
      .expect(200);

    const updateToken = signTokenForPermissions(['quotations.update', 'quotations.read']);
    await request(app.getHttpServer())
      .post(`/quotations/${quotationId}/won`)
      .set('Authorization', `Bearer ${updateToken}`)
      .send({ reason: 'Customer PO' })
      .expect(200);
    await request(app.getHttpServer())
      .post(`/quotations/${quotationId}/lost`)
      .set('Authorization', `Bearer ${updateToken}`)
      .send({ reason: '   ' })
      .expect(400);
    await request(app.getHttpServer())
      .post(`/quotations/${quotationId}/lost`)
      .set('Authorization', `Bearer ${updateToken}`)
      .send({ reason: 'Competitor' })
      .expect(200);
    await request(app.getHttpServer())
      .post(`/quotations/${quotationId}/expire`)
      .set('Authorization', `Bearer ${updateToken}`)
      .send({ reason: 'Validity passed' })
      .expect(200);
    await request(app.getHttpServer())
      .post(`/quotations/${quotationId}/follow-ups`)
      .set('Authorization', `Bearer ${updateToken}`)
      .send({ remindAt: '2026-12-10T10:00:00.000Z', notes: 'Call' })
      .expect(201);
    await request(app.getHttpServer())
      .get(`/quotations/${quotationId}/follow-ups`)
      .set('Authorization', `Bearer ${updateToken}`)
      .expect(200);
    await request(app.getHttpServer())
      .patch(`/quotations/${quotationId}/follow-ups/${versionId}`)
      .set('Authorization', `Bearer ${updateToken}`)
      .send({ isCompleted: true })
      .expect(200);
  });
});
