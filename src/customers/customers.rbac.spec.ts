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
import { CustomersController } from './customers.controller.js';
import { CustomersService } from './customers.service.js';

describe('Customers RBAC & Validation Integration', () => {
  const userId = '11111111-1111-4111-8111-111111111111';
  const customerId = '22222222-2222-4222-8222-222222222222';
  const currencyId = '33333333-3333-4333-8333-333333333333';

  let app: INestApplication;
  let jwtService: JwtService;
  let prismaMock: { user: { findUnique: ReturnType<typeof vi.fn> } };
  let serviceMock: Record<string, ReturnType<typeof vi.fn>>;

  beforeEach(async () => {
    prismaMock = { user: { findUnique: vi.fn() } };
    serviceMock = {
      createCustomer: vi.fn().mockResolvedValue({ id: customerId, code: 'C1' }),
      listCustomers: vi.fn().mockResolvedValue({
        data: [],
        meta: { page: 1, limit: 50, total: 0, totalPages: 0 },
      }),
      getCustomerById: vi.fn().mockResolvedValue({ id: customerId, code: 'C1' }),
      updateCustomer: vi.fn().mockResolvedValue({ id: customerId, code: 'C1' }),
      deactivateCustomer: vi
        .fn()
        .mockResolvedValue({ id: customerId, isActive: false }),
      getCustomerCreditProfile: vi.fn().mockResolvedValue(null),
      upsertCustomerCreditProfile: vi
        .fn()
        .mockResolvedValue({ customerId, currencyId, creditLimit: '1000.0000' }),
      holdCustomerCredit: vi
        .fn()
        .mockResolvedValue({ customerId, isOnHold: true }),
      releaseCustomerCredit: vi
        .fn()
        .mockResolvedValue({ customerId, isOnHold: false }),
    };

    const moduleRef: TestingModule = await Test.createTestingModule({
      imports: [
        ConfigModule.forRoot({
          isGlobal: true,
          ignoreEnvFile: true,
          load: [
            () => ({
              JWT_ACCESS_SECRET: 'customers-rbac-secret',
              JWT_ACCESS_EXPIRES_IN: '15m',
              JWT_REFRESH_SECRET: 'customers-refresh-secret',
              JWT_REFRESH_EXPIRES_IN: '7d',
            }),
          ],
        }),
        DatabaseModule,
        AuthModule,
      ],
      controllers: [CustomersController],
      providers: [
        { provide: CustomersService, useValue: serviceMock },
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
      name: 'Customer Test User',
      email: 'cust@erp.local',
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
    return jwtService.sign({ sub: userId, email: 'cust@erp.local' });
  }

  it('rejects unauthenticated requests with 401 on all 9 endpoints', async () => {
    await request(app.getHttpServer())
      .post('/customers')
      .send({ code: 'C1', name: 'Customer 1' })
      .expect(401);
    await request(app.getHttpServer()).get('/customers').expect(401);
    await request(app.getHttpServer())
      .get(`/customers/${customerId}`)
      .expect(401);
    await request(app.getHttpServer())
      .patch(`/customers/${customerId}`)
      .send({ name: 'Updated' })
      .expect(401);
    await request(app.getHttpServer())
      .patch(`/customers/${customerId}/deactivate`)
      .expect(401);
    await request(app.getHttpServer())
      .get(`/customers/${customerId}/credit-profile`)
      .expect(401);
    await request(app.getHttpServer())
      .put(`/customers/${customerId}/credit-profile`)
      .send({ currencyId, creditLimit: '1000' })
      .expect(401);
    await request(app.getHttpServer())
      .patch(`/customers/${customerId}/credit-profile/hold`)
      .send({ holdReason: 'Overdue' })
      .expect(401);
    await request(app.getHttpServer())
      .patch(`/customers/${customerId}/credit-profile/release`)
      .expect(401);
  });

  it('enforces each customer and customer_credit permission independently', async () => {
    const readOnlyToken = signTokenForPermissions(['customers.read']);
    await request(app.getHttpServer())
      .get('/customers')
      .set('Authorization', `Bearer ${readOnlyToken}`)
      .expect(200);
    await request(app.getHttpServer())
      .get(`/customers/${customerId}`)
      .set('Authorization', `Bearer ${readOnlyToken}`)
      .expect(200);
    await request(app.getHttpServer())
      .post('/customers')
      .set('Authorization', `Bearer ${readOnlyToken}`)
      .send({ code: 'C1', name: 'Customer 1' })
      .expect(403);
    await request(app.getHttpServer())
      .patch(`/customers/${customerId}`)
      .set('Authorization', `Bearer ${readOnlyToken}`)
      .send({ name: 'Updated' })
      .expect(403);
    await request(app.getHttpServer())
      .patch(`/customers/${customerId}/deactivate`)
      .set('Authorization', `Bearer ${readOnlyToken}`)
      .expect(403);
    await request(app.getHttpServer())
      .get(`/customers/${customerId}/credit-profile`)
      .set('Authorization', `Bearer ${readOnlyToken}`)
      .expect(403);

    const creditReadToken = signTokenForPermissions(['customer_credit.read']);
    await request(app.getHttpServer())
      .get(`/customers/${customerId}/credit-profile`)
      .set('Authorization', `Bearer ${creditReadToken}`)
      .expect(200);
    await request(app.getHttpServer())
      .get(`/customers/${customerId}`)
      .set('Authorization', `Bearer ${creditReadToken}`)
      .expect(403);
    await request(app.getHttpServer())
      .put(`/customers/${customerId}/credit-profile`)
      .set('Authorization', `Bearer ${creditReadToken}`)
      .send({ currencyId, creditLimit: '1000' })
      .expect(403);

    const limitToken = signTokenForPermissions(['customer_credit.limit_update']);
    await request(app.getHttpServer())
      .put(`/customers/${customerId}/credit-profile`)
      .set('Authorization', `Bearer ${limitToken}`)
      .send({ currencyId, creditLimit: '1000.25' })
      .expect(200);
    await request(app.getHttpServer())
      .patch(`/customers/${customerId}/credit-profile/hold`)
      .set('Authorization', `Bearer ${limitToken}`)
      .send({ holdReason: 'Hold' })
      .expect(403);

    const holdToken = signTokenForPermissions(['customer_credit.hold']);
    await request(app.getHttpServer())
      .patch(`/customers/${customerId}/credit-profile/hold`)
      .set('Authorization', `Bearer ${holdToken}`)
      .send({ holdReason: 'Overdue' })
      .expect(200);
    await request(app.getHttpServer())
      .patch(`/customers/${customerId}/credit-profile/release`)
      .set('Authorization', `Bearer ${holdToken}`)
      .expect(403);

    const releaseToken = signTokenForPermissions(['customer_credit.release']);
    await request(app.getHttpServer())
      .patch(`/customers/${customerId}/credit-profile/release`)
      .set('Authorization', `Bearer ${releaseToken}`)
      .expect(200);
  });

  it('rejects invalid UUID, email, negative numbers, >4 decimals, isActive on PATCH, and unknown fields with 400', async () => {
    const adminToken = signTokenForPermissions([
      'customers.read',
      'customers.create',
      'customers.update',
      'customer_credit.limit_update',
      'customer_credit.hold',
    ]);

    await request(app.getHttpServer())
      .get('/customers/not-a-uuid')
      .set('Authorization', `Bearer ${adminToken}`)
      .expect(400);

    await request(app.getHttpServer())
      .post('/customers')
      .set('Authorization', `Bearer ${adminToken}`)
      .send({ code: 'C1', name: 'Cust', email: 'not-an-email' })
      .expect(400);

    await request(app.getHttpServer())
      .post('/customers')
      .set('Authorization', `Bearer ${adminToken}`)
      .send({ code: 'C1', name: 'Cust', paymentTermsDays: -1 })
      .expect(400);

    await request(app.getHttpServer())
      .post('/customers')
      .set('Authorization', `Bearer ${adminToken}`)
      .send({ code: 'C1', name: 'Cust', extraField: 'bad' })
      .expect(400);

    await request(app.getHttpServer())
      .patch(`/customers/${customerId}`)
      .set('Authorization', `Bearer ${adminToken}`)
      .send({ isActive: false })
      .expect(400);

    await request(app.getHttpServer())
      .put(`/customers/${customerId}/credit-profile`)
      .set('Authorization', `Bearer ${adminToken}`)
      .send({ currencyId, creditLimit: '-10' })
      .expect(400);

    await request(app.getHttpServer())
      .put(`/customers/${customerId}/credit-profile`)
      .set('Authorization', `Bearer ${adminToken}`)
      .send({ currencyId, creditLimit: '10.12345' })
      .expect(400);

    await request(app.getHttpServer())
      .patch(`/customers/${customerId}/credit-profile/hold`)
      .set('Authorization', `Bearer ${adminToken}`)
      .send({ holdReason: '   ' })
      .expect(400);

    expect(serviceMock.createCustomer).not.toHaveBeenCalled();
    expect(serviceMock.updateCustomer).not.toHaveBeenCalled();
    expect(serviceMock.upsertCustomerCreditProfile).not.toHaveBeenCalled();
    expect(serviceMock.holdCustomerCredit).not.toHaveBeenCalled();
  });

  it('supports empty and partial PATCH updates including explicit null', async () => {
    const updateToken = signTokenForPermissions(['customers.update']);

    await request(app.getHttpServer())
      .patch(`/customers/${customerId}`)
      .set('Authorization', `Bearer ${updateToken}`)
      .send({})
      .expect(200);
    expect(serviceMock.updateCustomer).toHaveBeenCalledWith(
      customerId,
      {},
      userId,
    );

    await request(app.getHttpServer())
      .patch(`/customers/${customerId}`)
      .set('Authorization', `Bearer ${updateToken}`)
      .send({ email: null, paymentTermsDays: 15 })
      .expect(200);
    expect(serviceMock.updateCustomer).toHaveBeenCalledWith(
      customerId,
      { email: null, paymentTermsDays: 15 },
      userId,
    );
  });
});
