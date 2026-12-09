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
import { BookingsController } from './bookings.controller.js';
import { BookingsService } from './bookings.service.js';

describe('Bookings RBAC & Validation Integration', () => {
  const userId = '11111111-1111-4111-8111-111111111111';
  const quotationId = '22222222-2222-4222-8222-222222222222';
  const bookingId = '33333333-3333-4333-8333-333333333333';

  let app: INestApplication;
  let jwtService: JwtService;
  let prismaMock: { user: { findUnique: ReturnType<typeof vi.fn> } };
  let serviceMock: Record<string, ReturnType<typeof vi.fn>>;

  beforeEach(async () => {
    prismaMock = { user: { findUnique: vi.fn() } };
    serviceMock = {
      createFromQuotation: vi
        .fn()
        .mockResolvedValue({ id: bookingId, bookingNo: 'BKG-000001' }),
      listBookings: vi.fn().mockResolvedValue({
        data: [],
        meta: { page: 1, limit: 50, total: 0, totalPages: 0 },
      }),
      getBookingById: vi.fn().mockResolvedValue({ id: bookingId }),
      confirmBooking: vi
        .fn()
        .mockResolvedValue({ id: bookingId, status: 'CONFIRMED' }),
      cancelBooking: vi
        .fn()
        .mockResolvedValue({ id: bookingId, status: 'CANCELLED' }),
    };

    const moduleRef: TestingModule = await Test.createTestingModule({
      imports: [
        ConfigModule.forRoot({
          isGlobal: true,
          ignoreEnvFile: true,
          load: [
            () => ({
              JWT_ACCESS_SECRET: 'bookings-rbac-secret',
              JWT_ACCESS_EXPIRES_IN: '15m',
              JWT_REFRESH_SECRET: 'bookings-refresh-secret',
              JWT_REFRESH_EXPIRES_IN: '7d',
            }),
          ],
        }),
        DatabaseModule,
        AuthModule,
      ],
      controllers: [BookingsController],
      providers: [
        { provide: BookingsService, useValue: serviceMock },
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

  function signToken(permissions: string[], roleName = 'Sales / Customer Service') {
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

  it('rejects unauthenticated requests with 401', async () => {
    await request(app.getHttpServer())
      .post(`/bookings/from-quotation/${quotationId}`)
      .send({})
      .expect(401);

    await request(app.getHttpServer()).get('/bookings').expect(401);
    await request(app.getHttpServer()).get(`/bookings/${bookingId}`).expect(401);
    await request(app.getHttpServer())
      .post(`/bookings/${bookingId}/cancel`)
      .send({})
      .expect(401);

    await request(app.getHttpServer())
      .post(`/bookings/${bookingId}/confirm`)
      .send({})
      .expect(401);
  });

  it('rejects unauthorized users lacking bookings.* permissions with 403', async () => {
    const token = signToken(['quotations.read']);

    await request(app.getHttpServer())
      .post(`/bookings/from-quotation/${quotationId}`)
      .set('Authorization', `Bearer ${token}`)
      .send({})
      .expect(403);

    await request(app.getHttpServer())
      .get('/bookings')
      .set('Authorization', `Bearer ${token}`)
      .expect(403);

    await request(app.getHttpServer())
      .get(`/bookings/${bookingId}`)
      .set('Authorization', `Bearer ${token}`)
      .expect(403);

    await request(app.getHttpServer())
      .post(`/bookings/${bookingId}/cancel`)
      .set('Authorization', `Bearer ${token}`)
      .send({})
      .expect(403);

    await request(app.getHttpServer())
      .post(`/bookings/${bookingId}/confirm`)
      .set('Authorization', `Bearer ${token}`)
      .send({})
      .expect(403);

    // System Administrator without explicit bookings.confirm permission is still forbidden
    const sysAdminNoPermToken = signToken(
      ['bookings.read'],
      'System Administrator',
    );
    await request(app.getHttpServer())
      .post(`/bookings/${bookingId}/confirm`)
      .set('Authorization', `Bearer ${sysAdminNoPermToken}`)
      .send({})
      .expect(403);
  });

  it('allows Sales with bookings.create and bookings.read, and Operations with bookings.cancel', async () => {
    const salesToken = signToken(['bookings.create', 'bookings.read']);

    await request(app.getHttpServer())
      .post(`/bookings/from-quotation/${quotationId}`)
      .set('Authorization', `Bearer ${salesToken}`)
      .send({})
      .expect(201);

    await request(app.getHttpServer())
      .get('/bookings')
      .set('Authorization', `Bearer ${salesToken}`)
      .expect(200);

    await request(app.getHttpServer())
      .get(`/bookings/${bookingId}`)
      .set('Authorization', `Bearer ${salesToken}`)
      .expect(200);

    // Sales without bookings.cancel cannot cancel
    await request(app.getHttpServer())
      .post(`/bookings/${bookingId}/cancel`)
      .set('Authorization', `Bearer ${salesToken}`)
      .send({})
      .expect(403);

    const opsToken = signToken(['bookings.cancel', 'bookings.confirm'], 'Operations Executive');
    await request(app.getHttpServer())
      .post(`/bookings/${bookingId}/confirm`)
      .set('Authorization', `Bearer ${opsToken}`)
      .send({})
      .expect(200);

    await request(app.getHttpServer())
      .post(`/bookings/${bookingId}/cancel`)
      .set('Authorization', `Bearer ${opsToken}`)
      .send({ reason: 'Cancelled by ops' })
      .expect(200);
  });
});
