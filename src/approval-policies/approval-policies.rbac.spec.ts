import { ValidationPipe, type INestApplication } from '@nestjs/common';
import { ConfigModule } from '@nestjs/config';
import { APP_GUARD } from '@nestjs/core';
import { JwtService } from '@nestjs/jwt';
import { Test, type TestingModule } from '@nestjs/testing';
import { ApprovalEntityType } from '@prisma/client';
import request from 'supertest';
import { vi } from 'vitest';
import { AuthModule } from '../auth/auth.module.js';
import { JwtAuthGuard } from '../auth/guards/jwt-auth.guard.js';
import { PermissionsGuard } from '../auth/guards/permissions.guard.js';
import { DatabaseModule } from '../database/database.module.js';
import { PrismaService } from '../database/prisma.service.js';
import { ApprovalPoliciesController } from './approval-policies.controller.js';
import { ApprovalPoliciesService } from './approval-policies.service.js';

describe('ApprovalPolicies RBAC & Validation Integration', () => {
  const userId = '11111111-1111-4111-8111-111111111111';
  const policyId = '22222222-2222-4222-8222-222222222222';
  const roleId = '33333333-3333-4333-8333-333333333333';

  let app: INestApplication;
  let jwtService: JwtService;
  let prismaMock: { user: { findUnique: ReturnType<typeof vi.fn> } };
  let serviceMock: Record<string, ReturnType<typeof vi.fn>>;

  beforeEach(async () => {
    prismaMock = { user: { findUnique: vi.fn() } };
    serviceMock = {
      createPolicy: vi.fn().mockResolvedValue({ id: policyId }),
      listPolicies: vi.fn().mockResolvedValue({
        data: [],
        meta: { page: 1, limit: 50, total: 0, totalPages: 0 },
      }),
      getPolicyById: vi.fn().mockResolvedValue({ id: policyId }),
      updatePolicy: vi.fn().mockResolvedValue({ id: policyId }),
      deactivatePolicy: vi
        .fn()
        .mockResolvedValue({ id: policyId, isActive: false }),
    };

    const moduleRef: TestingModule = await Test.createTestingModule({
      imports: [
        ConfigModule.forRoot({
          isGlobal: true,
          ignoreEnvFile: true,
          load: [
            () => ({
              JWT_ACCESS_SECRET: 'ap-pol-rbac-secret',
              JWT_ACCESS_EXPIRES_IN: '15m',
              JWT_REFRESH_SECRET: 'ap-pol-refresh-secret',
              JWT_REFRESH_EXPIRES_IN: '7d',
            }),
          ],
        }),
        DatabaseModule,
        AuthModule,
      ],
      controllers: [ApprovalPoliciesController],
      providers: [
        { provide: ApprovalPoliciesService, useValue: serviceMock },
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
    roleName = 'Finance Controller',
  ) {
    prismaMock.user.findUnique.mockResolvedValue({
      id: userId,
      email: 'fc@example.com',
      name: 'Finance Controller',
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
    return jwtService.sign({ sub: userId, email: 'fc@example.com' });
  }

  it('rejects unauthenticated requests with 401 across all 5 endpoints', async () => {
    await request(app.getHttpServer())
      .post('/approval-policies')
      .send({})
      .expect(401);
    await request(app.getHttpServer()).get('/approval-policies').expect(401);
    await request(app.getHttpServer())
      .get(`/approval-policies/${policyId}`)
      .expect(401);
    await request(app.getHttpServer())
      .patch(`/approval-policies/${policyId}`)
      .send({})
      .expect(401);
    await request(app.getHttpServer())
      .post(`/approval-policies/${policyId}/deactivate`)
      .expect(401);
  });

  it('enforces default-deny RBAC including System Administrator without explicit permission', async () => {
    const adminNoPermToken = signTokenForPermissions([], 'System Administrator');
    await request(app.getHttpServer())
      .post('/approval-policies')
      .set('Authorization', `Bearer ${adminNoPermToken}`)
      .send({
        code: 'POL-1',
        name: 'Policy 1',
        entityType: ApprovalEntityType.AP_BILL,
        steps: [{ stepOrder: 1, roleId }],
      })
      .expect(403);

    const readOnlyToken = signTokenForPermissions(['approval_rules.read']);
    await request(app.getHttpServer())
      .get('/approval-policies')
      .set('Authorization', `Bearer ${readOnlyToken}`)
      .expect(200);
    await request(app.getHttpServer())
      .post('/approval-policies')
      .set('Authorization', `Bearer ${readOnlyToken}`)
      .send({
        code: 'POL-1',
        name: 'Policy 1',
        entityType: ApprovalEntityType.AP_BILL,
        steps: [{ stepOrder: 1, roleId }],
      })
      .expect(403);
    await request(app.getHttpServer())
      .patch(`/approval-policies/${policyId}`)
      .set('Authorization', `Bearer ${readOnlyToken}`)
      .send({ name: 'Updated' })
      .expect(403);
    await request(app.getHttpServer())
      .post(`/approval-policies/${policyId}/deactivate`)
      .set('Authorization', `Bearer ${readOnlyToken}`)
      .expect(403);

    expect(serviceMock.createPolicy).not.toHaveBeenCalled();
  });

  it('validates DTOs and routes authorized requests to ApprovalPoliciesService', async () => {
    const token = signTokenForPermissions([
      'approval_rules.create',
      'approval_rules.read',
      'approval_rules.update',
      'approval_rules.deactivate',
    ]);

    await request(app.getHttpServer())
      .post('/approval-policies')
      .set('Authorization', `Bearer ${token}`)
      .send({
        code: ' pol-100 ',
        name: ' Policy 100 ',
        entityType: ApprovalEntityType.COSTING_VERSION,
        steps: [{ stepOrder: 1, roleId }],
      })
      .expect(201);
    expect(serviceMock.createPolicy).toHaveBeenCalledWith(
      expect.objectContaining({ code: 'POL-100' }),
      userId,
    );

    await request(app.getHttpServer())
      .post('/approval-policies')
      .set('Authorization', `Bearer ${token}`)
      .send({
        code: 'POL-BAD',
        name: 'Bad',
        entityType: ApprovalEntityType.COSTING_VERSION,
        steps: [],
      })
      .expect(400);

    await request(app.getHttpServer())
      .get(`/approval-policies/${policyId}`)
      .set('Authorization', `Bearer ${token}`)
      .expect(200);

    await request(app.getHttpServer())
      .patch(`/approval-policies/${policyId}`)
      .set('Authorization', `Bearer ${token}`)
      .send({ name: 'Renamed' })
      .expect(200);

    await request(app.getHttpServer())
      .post(`/approval-policies/${policyId}/deactivate`)
      .set('Authorization', `Bearer ${token}`)
      .expect(200);
  });
});
