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
import { ApBillsController } from './ap-bills.controller.js';
import { ApBillsService } from './ap-bills.service.js';
import { ApMatchingService } from './ap-matching.service.js';

describe('ApBills RBAC & Validation Integration', () => {
  const userId = '11111111-1111-4111-8111-111111111111';
  const billId = '22222222-2222-4222-8222-222222222222';
  const lineId = '33333333-3333-4333-8333-333333333333';
  const vendorId = '44444444-4444-4444-8444-444444444444';
  const currencyId = '55555555-5555-4555-8555-555555555555';
  const accountId = '66666666-6666-4666-8666-666666666666';

  const validCreatePayload = {
    vendorId,
    vendorInvoiceNumber: 'VINV-1001',
    invoiceDate: '2026-01-10',
    currencyId,
    exchangeRate: '3.6725',
    lines: [
      {
        expenseAccountId: accountId,
        description: 'Ocean freight',
        quantity: '1',
        unitPrice: '100.00',
      },
    ],
  };

  let app: INestApplication;
  let jwtService: JwtService;
  let prismaMock: { user: { findUnique: ReturnType<typeof vi.fn> } };
  let serviceMock: Record<string, ReturnType<typeof vi.fn>>;

  beforeEach(async () => {
    prismaMock = { user: { findUnique: vi.fn() } };
    serviceMock = {
      createDraft: vi.fn().mockResolvedValue({ id: billId, status: 'DRAFT' }),
      listBills: vi.fn().mockResolvedValue({ items: [], total: 0, page: 1, pageSize: 25 }),
      getBillById: vi.fn().mockResolvedValue({ id: billId, status: 'DRAFT', lines: [] }),
      updateDraft: vi.fn().mockResolvedValue({ id: billId, status: 'DRAFT' }),
      addLine: vi.fn().mockResolvedValue({ id: billId, status: 'DRAFT' }),
      updateLine: vi.fn().mockResolvedValue({ id: billId, status: 'DRAFT' }),
      deleteLine: vi.fn().mockResolvedValue({ id: billId, status: 'DRAFT' }),
      submitDraft: vi.fn().mockResolvedValue({ id: 'req-1', status: 'PENDING' }),
      voidDraft: vi.fn().mockResolvedValue({ id: billId, status: 'VOIDED' }),
      postBill: vi.fn().mockResolvedValue({ id: billId, status: 'POSTED' }),
      previewFxRate: vi.fn().mockResolvedValue({
        currencyId,
        currencyCode: 'INR',
        baseCurrencyId: currencyId,
        baseCurrencyCode: 'KWD',
        invoiceDate: '2026-01-10',
        rate: '0.003600',
        fxRateSource: 'EXCHANGE_RATE_MASTER',
        rateAvailable: true,
        canOverrideFx: false,
      }),
    };

    const moduleRef: TestingModule = await Test.createTestingModule({
      imports: [
        ConfigModule.forRoot({
          isGlobal: true,
          ignoreEnvFile: true,
          load: [
            () => ({
              JWT_ACCESS_SECRET: 'test-access-secret-123456',
              JWT_ACCESS_EXPIRES_IN: '15m',
              JWT_REFRESH_SECRET: 'test-refresh-secret-123456',
              JWT_REFRESH_EXPIRES_IN: '7d',
            }),
          ],
        }),
        DatabaseModule,
        AuthModule,
      ],
      controllers: [ApBillsController],
      providers: [
        { provide: ApBillsService, useValue: serviceMock },
        { provide: ApMatchingService, useValue: {} },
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
        forbidNonWhitelisted: true,
        transform: true,
      }),
    );
    await app.init();
    jwtService = moduleRef.get(JwtService);
  });

  afterEach(async () => {
    await app.close();
  });

  function signUserWithPermissions(permissions: string[], roleName = 'Accountant') {
    prismaMock.user.findUnique.mockResolvedValue({
      id: userId,
      email: 'ap@test.local',
      name: 'AP User',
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
    return jwtService.sign(
      { sub: userId, email: 'ap@test.local', roles: [roleName] },
      { secret: 'test-access-secret-123456', expiresIn: '15m' },
    );
  }

  it('rejects unauthenticated requests with 401 on all 7 AP bill endpoints', async () => {
    const server = app.getHttpServer();
    await request(server).post('/ap-bills').send(validCreatePayload).expect(401);
    await request(server).get('/ap-bills').expect(401);
    await request(server).get(`/ap-bills/${billId}`).expect(401);
    await request(server).patch(`/ap-bills/${billId}`).send({ notes: 'test' }).expect(401);
    await request(server).post(`/ap-bills/${billId}/lines`).send(validCreatePayload.lines[0]).expect(401);
    await request(server).patch(`/ap-bills/${billId}/lines/${lineId}`).send({ description: 'upd' }).expect(401);
    await request(server).delete(`/ap-bills/${billId}/lines/${lineId}`).expect(401);
    await request(server).post(`/ap-bills/${billId}/submit`).expect(401);
    await request(server)
      .post(`/ap-bills/${billId}/post`)
      .send({ fiscalYearId: vendorId, accountingPeriodId: currencyId })
      .expect(401);
  });

  it('rejects users without exact AP bill permissions and rejects wildcard/admin bypasses on all 7 endpoints', async () => {
    const adminWildcardToken = signUserWithPermissions(
      ['*', 'ap_bills.*', 'journals.read'],
      'System Administrator',
    );
    const server = app.getHttpServer();

    await request(server)
      .post('/ap-bills')
      .set('Authorization', `Bearer ${adminWildcardToken}`)
      .send(validCreatePayload)
      .expect(403);
    await request(server)
      .get('/ap-bills')
      .set('Authorization', `Bearer ${adminWildcardToken}`)
      .expect(403);
    await request(server)
      .get(`/ap-bills/${billId}`)
      .set('Authorization', `Bearer ${adminWildcardToken}`)
      .expect(403);
    await request(server)
      .patch(`/ap-bills/${billId}`)
      .set('Authorization', `Bearer ${adminWildcardToken}`)
      .send({ notes: 'blocked' })
      .expect(403);
    await request(server)
      .post(`/ap-bills/${billId}/lines`)
      .set('Authorization', `Bearer ${adminWildcardToken}`)
      .send(validCreatePayload.lines[0])
      .expect(403);
    await request(server)
      .patch(`/ap-bills/${billId}/lines/${lineId}`)
      .set('Authorization', `Bearer ${adminWildcardToken}`)
      .send({ description: 'blocked' })
      .expect(403);
    await request(server)
      .delete(`/ap-bills/${billId}/lines/${lineId}`)
      .set('Authorization', `Bearer ${adminWildcardToken}`)
      .expect(403);
    await request(server)
      .post(`/ap-bills/${billId}/submit`)
      .set('Authorization', `Bearer ${adminWildcardToken}`)
      .expect(403);
    await request(server)
      .post(`/ap-bills/${billId}/post`)
      .set('Authorization', `Bearer ${adminWildcardToken}`)
      .send({ fiscalYearId: vendorId, accountingPeriodId: currencyId })
      .expect(403);

    // ap_bills.read alone cannot create, update, or submit
    const readOnlyToken = signUserWithPermissions(['ap_bills.read']);
    await request(server)
      .get('/ap-bills')
      .set('Authorization', `Bearer ${readOnlyToken}`)
      .expect(200);
    await request(server)
      .post('/ap-bills')
      .set('Authorization', `Bearer ${readOnlyToken}`)
      .send(validCreatePayload)
      .expect(403);
    await request(server)
      .patch(`/ap-bills/${billId}`)
      .set('Authorization', `Bearer ${readOnlyToken}`)
      .send({ notes: 'blocked' })
      .expect(403);
  });

  it('allows authorized calls and rejects unknown properties and client-calculated totals with 400', async () => {
    const token = signUserWithPermissions([
      'ap_bills.create',
      'ap_bills.read',
      'ap_bills.update',
      'ap_bills.submit',
      'ap_bills.post',
    ]);
    const server = app.getHttpServer();

    await request(server)
      .post('/ap-bills')
      .set('Authorization', `Bearer ${token}`)
      .send(validCreatePayload)
      .expect(201);
    await request(server)
      .get('/ap-bills')
      .set('Authorization', `Bearer ${token}`)
      .expect(200);
    await request(server)
      .get(`/ap-bills/${billId}`)
      .set('Authorization', `Bearer ${token}`)
      .expect(200);
    await request(server)
      .patch(`/ap-bills/${billId}`)
      .set('Authorization', `Bearer ${token}`)
      .send({ notes: 'updated' })
      .expect(200);
    await request(server)
      .post(`/ap-bills/${billId}/lines`)
      .set('Authorization', `Bearer ${token}`)
      .send(validCreatePayload.lines[0])
      .expect(201);
    await request(server)
      .patch(`/ap-bills/${billId}/lines/${lineId}`)
      .set('Authorization', `Bearer ${token}`)
      .send({ description: 'updated line' })
      .expect(200);
    await request(server)
      .delete(`/ap-bills/${billId}/lines/${lineId}`)
      .set('Authorization', `Bearer ${token}`)
      .expect(200);
    await request(server)
      .post(`/ap-bills/${billId}/submit`)
      .set('Authorization', `Bearer ${token}`)
      .expect(200);
    await request(server)
      .post(`/ap-bills/${billId}/post`)
      .set('Authorization', `Bearer ${token}`)
      .send({ fiscalYearId: vendorId, accountingPeriodId: currencyId })
      .expect(200);

    // Reject client-supplied calculated totals & unknown fields
    for (const forbiddenField of [
      { subtotalAmount: '100.00' },
      { taxAmount: '5.00' },
      { totalAmount: '105.00' },
      { subtotalBase: '367.25' },
      { taxBase: '18.36' },
      { roundingBase: '0.00' },
      { totalBase: '385.61' },
      { status: 'POSTED' },
      { unknownProp: 'x' },
    ]) {
      await request(server)
        .post('/ap-bills')
        .set('Authorization', `Bearer ${token}`)
        .send({ ...validCreatePayload, ...forbiddenField })
        .expect(400);
    }

    await request(server)
      .get('/ap-bills/not-a-uuid')
      .set('Authorization', `Bearer ${token}`)
      .expect(400);

    // PostApBillDto HTTP 400 validation
    await request(server)
      .post(`/ap-bills/${billId}/post`)
      .set('Authorization', `Bearer ${token}`)
      .send({ fiscalYearId: 'not-a-uuid', accountingPeriodId: currencyId })
      .expect(400);
    await request(server)
      .post(`/ap-bills/${billId}/post`)
      .set('Authorization', `Bearer ${token}`)
      .send({ fiscalYearId: vendorId, accountingPeriodId: 'not-a-uuid' })
      .expect(400);
    await request(server)
      .post(`/ap-bills/${billId}/post`)
      .set('Authorization', `Bearer ${token}`)
      .send({
        fiscalYearId: vendorId,
        accountingPeriodId: currencyId,
        postingDate: 'not-a-date',
      })
      .expect(400);
  });

  it('enforces ap_bills.cancel on POST /ap-bills/:id/void', async () => {
    const tokenNoPerm = signUserWithPermissions(['ap_bills.read', 'ap_bills.create']);
    const denied = await request(app.getHttpServer())
      .post(`/ap-bills/${billId}/void`)
      .set('Authorization', `Bearer ${tokenNoPerm}`)
      .send({ reason: 'Not allowed' });
    expect(denied.status).toBe(403);

    const tokenCancel = signUserWithPermissions(['ap_bills.cancel']);
    const allowed = await request(app.getHttpServer())
      .post(`/ap-bills/${billId}/void`)
      .set('Authorization', `Bearer ${tokenCancel}`)
      .send({ reason: 'Abandoned draft' });
    expect(allowed.status).toBe(200);
    expect(serviceMock.voidDraft).toHaveBeenCalledWith(
      billId,
      { reason: 'Abandoned draft' },
      userId,
    );
  });
});
