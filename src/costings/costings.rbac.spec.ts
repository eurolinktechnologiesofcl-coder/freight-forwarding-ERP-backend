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
import { CostingsController } from './costings.controller.js';
import { CostingsService } from './costings.service.js';

describe('Costings RBAC & Validation Integration', () => {
  const userId = '11111111-1111-4111-8111-111111111111';
  const costingId = '22222222-2222-4222-8222-222222222222';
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
      createCosting: vi.fn().mockResolvedValue({ id: costingId }),
      listCostings: vi.fn().mockResolvedValue({
        data: [],
        meta: { page: 1, limit: 50, total: 0, totalPages: 0 },
      }),
      getCostingById: vi.fn().mockResolvedValue({ id: costingId }),
      createVersion: vi.fn().mockResolvedValue({ id: costingId }),
      updateDraftVersion: vi.fn().mockResolvedValue({ id: costingId }),
      submitVersionForApproval: vi.fn().mockResolvedValue({
        approvalRequest: { id: 'req-1' },
        costingVersion: { id: versionId, status: 'PENDING_APPROVAL' },
      }),
    };

    const moduleRef: TestingModule = await Test.createTestingModule({
      imports: [
        ConfigModule.forRoot({
          isGlobal: true,
          ignoreEnvFile: true,
          load: [
            () => ({
              JWT_ACCESS_SECRET: 'costings-rbac-secret',
              JWT_ACCESS_EXPIRES_IN: '15m',
              JWT_REFRESH_SECRET: 'costings-refresh-secret',
              JWT_REFRESH_EXPIRES_IN: '7d',
            }),
          ],
        }),
        DatabaseModule,
        AuthModule,
      ],
      controllers: [CostingsController],
      providers: [
        { provide: CostingsService, useValue: serviceMock },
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

  it('rejects unauthenticated requests with 401 across all 5 endpoints', async () => {
    const server = app.getHttpServer();
    await request(server).post('/costings').send({}).expect(401);
    await request(server).get('/costings').expect(401);
    await request(server).get(`/costings/${costingId}`).expect(401);
    await request(server).post(`/costings/${costingId}/versions`).send({}).expect(401);
    await request(server)
      .patch(`/costings/${costingId}/versions/${versionId}`)
      .send({})
      .expect(401);
    await request(server)
      .post(`/costings/${costingId}/versions/${versionId}/submit`)
      .expect(401);
  });

  it('enforces exact costings permissions and rejects System Administrator', async () => {
    const server = app.getHttpServer();
    const sysAdminToken = signTokenForPermissions(
      ['users.read', 'audit_logs.read'],
      'System Administrator',
    );

    const createPayload = {
      costingNo: 'CST-1',
      enquiryId,
      currencyId,
      validUntil: '2026-12-31',
    };

    await request(server)
      .post('/costings')
      .set('Authorization', `Bearer ${sysAdminToken}`)
      .send(createPayload)
      .expect(403);
    await request(server)
      .get('/costings')
      .set('Authorization', `Bearer ${sysAdminToken}`)
      .expect(403);
    await request(server)
      .post(`/costings/${costingId}/versions`)
      .set('Authorization', `Bearer ${sysAdminToken}`)
      .send({ currencyId, validUntil: '2026-12-31' })
      .expect(403);
    await request(server)
      .patch(`/costings/${costingId}/versions/${versionId}`)
      .set('Authorization', `Bearer ${sysAdminToken}`)
      .send({ validUntil: '2026-12-31' })
      .expect(403);
    await request(server)
      .post(`/costings/${costingId}/versions/${versionId}/submit`)
      .set('Authorization', `Bearer ${sysAdminToken}`)
      .expect(403);

    const readOnlyToken = signTokenForPermissions(['costings.read']);
    await request(server)
      .get('/costings')
      .set('Authorization', `Bearer ${readOnlyToken}`)
      .expect(200);
    await request(server)
      .get(`/costings/${costingId}`)
      .set('Authorization', `Bearer ${readOnlyToken}`)
      .expect(200);
    await request(server)
      .post('/costings')
      .set('Authorization', `Bearer ${readOnlyToken}`)
      .send(createPayload)
      .expect(403);

    const salesToken = signTokenForPermissions([
      'costings.create',
      'costings.read',
      'costings.update',
    ]);
    await request(server)
      .post('/costings')
      .set('Authorization', `Bearer ${salesToken}`)
      .send(createPayload)
      .expect(201);
    await request(server)
      .post(`/costings/${costingId}/versions`)
      .set('Authorization', `Bearer ${salesToken}`)
      .send({ currencyId, validUntil: '2026-12-31' })
      .expect(201);
    await request(server)
      .patch(`/costings/${costingId}/versions/${versionId}`)
      .set('Authorization', `Bearer ${salesToken}`)
      .send({ validUntil: '2026-12-31' })
      .expect(200);
    await request(server)
      .post(`/costings/${costingId}/versions/${versionId}/submit`)
      .set('Authorization', `Bearer ${salesToken}`)
      .expect(200);
  });

  it('validates DTOs: rejects negative buyingRate, invalid UUID, and limit > 100', async () => {
    const server = app.getHttpServer();
    const token = signTokenForPermissions([
      'costings.create',
      'costings.read',
    ]);

    await request(server)
      .post('/costings')
      .set('Authorization', `Bearer ${token}`)
      .send({
        costingNo: 'CST-1',
        enquiryId,
        currencyId,
        validUntil: '2026-12-31',
        lines: [
          {
            lineNo: 1,
            chargeCodeId: 'not-uuid',
            buyingRate: -1,
            sellingRate: 10,
            currencyId,
          },
        ],
      })
      .expect(400);

    await request(server)
      .get('/costings?limit=101')
      .set('Authorization', `Bearer ${token}`)
      .expect(400);
  });
});
