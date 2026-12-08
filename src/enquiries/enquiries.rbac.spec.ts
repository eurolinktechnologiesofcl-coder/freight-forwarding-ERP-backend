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
import { EnquiriesController } from './enquiries.controller.js';
import { EnquiriesService } from './enquiries.service.js';

describe('Enquiries RBAC & Validation Integration', () => {
  const userId = '11111111-1111-4111-8111-111111111111';
  const enquiryId = '22222222-2222-4222-8222-222222222222';
  const customerId = '33333333-3333-4333-8333-333333333333';

  let app: INestApplication;
  let jwtService: JwtService;
  let prismaMock: { user: { findUnique: ReturnType<typeof vi.fn> } };
  let serviceMock: Record<string, ReturnType<typeof vi.fn>>;

  beforeEach(async () => {
    prismaMock = { user: { findUnique: vi.fn() } };
    serviceMock = {
      createEnquiry: vi.fn().mockResolvedValue({ id: enquiryId }),
      listEnquiries: vi.fn().mockResolvedValue({
        data: [],
        meta: { page: 1, limit: 50, total: 0, totalPages: 0 },
      }),
      getEnquiryById: vi.fn().mockResolvedValue({ id: enquiryId }),
      updateEnquiry: vi.fn().mockResolvedValue({ id: enquiryId }),
      assignEnquiry: vi.fn().mockResolvedValue({ id: enquiryId }),
      cancelEnquiry: vi
        .fn()
        .mockResolvedValue({ id: enquiryId, status: 'CANCELLED' }),
    };

    const moduleRef: TestingModule = await Test.createTestingModule({
      imports: [
        ConfigModule.forRoot({
          isGlobal: true,
          ignoreEnvFile: true,
          load: [
            () => ({
              JWT_ACCESS_SECRET: 'enquiries-rbac-secret',
              JWT_ACCESS_EXPIRES_IN: '15m',
              JWT_REFRESH_SECRET: 'enquiries-refresh-secret',
              JWT_REFRESH_EXPIRES_IN: '7d',
            }),
          ],
        }),
        DatabaseModule,
        AuthModule,
      ],
      controllers: [EnquiriesController],
      providers: [
        { provide: EnquiriesService, useValue: serviceMock },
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

    return jwtService.sign({
      sub: userId,
      email: 'sales@example.com',
    });
  }

  it('rejects unauthenticated requests with 401 across all 6 endpoints', async () => {
    const server = app.getHttpServer();
    await request(server).post('/enquiries').send({}).expect(401);
    await request(server).get('/enquiries').expect(401);
    await request(server).get(`/enquiries/${enquiryId}`).expect(401);
    await request(server).patch(`/enquiries/${enquiryId}`).send({}).expect(401);
    await request(server)
      .patch(`/enquiries/${enquiryId}/assign`)
      .send({ assignedToId: null })
      .expect(401);
    await request(server)
      .patch(`/enquiries/${enquiryId}/cancel`)
      .send({})
      .expect(401);
  });

  it('enforces exact enquiry permissions and rejects System Administrator without enquiry permissions', async () => {
    const server = app.getHttpServer();
    const sysAdminToken = signTokenForPermissions(
      ['users.read', 'audit_logs.read'],
      'System Administrator',
    );

    await request(server)
      .post('/enquiries')
      .set('Authorization', `Bearer ${sysAdminToken}`)
      .send({ enquiryNo: 'ENQ-1', mode: TransportMode.SEA, customerId })
      .expect(403);
    await request(server)
      .get('/enquiries')
      .set('Authorization', `Bearer ${sysAdminToken}`)
      .expect(403);
    await request(server)
      .get(`/enquiries/${enquiryId}`)
      .set('Authorization', `Bearer ${sysAdminToken}`)
      .expect(403);
    await request(server)
      .patch(`/enquiries/${enquiryId}`)
      .set('Authorization', `Bearer ${sysAdminToken}`)
      .send({ cargoDescription: 'X' })
      .expect(403);
    await request(server)
      .patch(`/enquiries/${enquiryId}/assign`)
      .set('Authorization', `Bearer ${sysAdminToken}`)
      .send({ assignedToId: null })
      .expect(403);
    await request(server)
      .patch(`/enquiries/${enquiryId}/cancel`)
      .set('Authorization', `Bearer ${sysAdminToken}`)
      .send({})
      .expect(403);

    const updateWithoutCancelToken = signTokenForPermissions([
      'enquiries.create',
      'enquiries.read',
      'enquiries.update',
      'enquiries.assign',
    ]);

    await request(server)
      .post('/enquiries')
      .set('Authorization', `Bearer ${updateWithoutCancelToken}`)
      .send({ enquiryNo: 'enq-1', mode: TransportMode.SEA, customerId })
      .expect(201);
    await request(server)
      .get('/enquiries')
      .set('Authorization', `Bearer ${updateWithoutCancelToken}`)
      .expect(200);
    await request(server)
      .patch(`/enquiries/${enquiryId}`)
      .set('Authorization', `Bearer ${updateWithoutCancelToken}`)
      .send({ cargoDescription: 'Updated' })
      .expect(200);
    await request(server)
      .patch(`/enquiries/${enquiryId}/cancel`)
      .set('Authorization', `Bearer ${updateWithoutCancelToken}`)
      .send({ reason: 'Withdrawn' })
      .expect(403);
    expect(serviceMock.cancelEnquiry).not.toHaveBeenCalled();

    const cancelToken = signTokenForPermissions(['enquiries.cancel']);
    await request(server)
      .patch(`/enquiries/${enquiryId}/cancel`)
      .set('Authorization', `Bearer ${cancelToken}`)
      .send({ reason: 'Withdrawn' })
      .expect(200);
    expect(serviceMock.cancelEnquiry).toHaveBeenCalledTimes(1);
  });

  it('validates DTOs: requires customerId on POST, rejects status on PATCH, and bounds pagination', async () => {
    const server = app.getHttpServer();
    const token = signTokenForPermissions([
      'enquiries.create',
      'enquiries.read',
      'enquiries.update',
    ]);

    await request(server)
      .post('/enquiries')
      .set('Authorization', `Bearer ${token}`)
      .send({ enquiryNo: 'ENQ-1', mode: TransportMode.SEA })
      .expect(400);

    await request(server)
      .patch(`/enquiries/${enquiryId}`)
      .set('Authorization', `Bearer ${token}`)
      .send({ status: 'QUOTED' })
      .expect(400);

    await request(server)
      .get('/enquiries?limit=101')
      .set('Authorization', `Bearer ${token}`)
      .expect(400);

    expect(serviceMock.createEnquiry).not.toHaveBeenCalled();
    expect(serviceMock.updateEnquiry).not.toHaveBeenCalled();
  });
});
