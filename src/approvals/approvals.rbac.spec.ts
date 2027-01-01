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
import { ApprovalsController } from './approvals.controller.js';
import { ApprovalsService } from './approvals.service.js';

describe('Approvals RBAC & Validation Integration', () => {
  const userId = '11111111-1111-4111-8111-111111111111';
  const requestId = '22222222-2222-4222-8222-222222222222';

  let app: INestApplication;
  let jwtService: JwtService;
  let prismaMock: { user: { findUnique: ReturnType<typeof vi.fn> } };
  let serviceMock: Record<string, ReturnType<typeof vi.fn>>;

  beforeEach(async () => {
    prismaMock = {
      user: { findUnique: vi.fn() },
    };
    serviceMock = {
      listRequests: vi.fn().mockResolvedValue({ items: [], total: 0, page: 1, pageSize: 25 }),
      getRequestById: vi.fn().mockResolvedValue({ id: requestId }),
      approveRequest: vi.fn().mockResolvedValue({ id: requestId, status: 'APPROVED' }),
      rejectRequest: vi.fn().mockResolvedValue({ id: requestId, status: 'REJECTED' }),
      skipStep: vi.fn().mockResolvedValue({ id: requestId, status: 'PENDING' }),
    };

    const moduleRef: TestingModule = await Test.createTestingModule({
      imports: [
        ConfigModule.forRoot({
          isGlobal: true,
          ignoreEnvFile: true,
          load: [
            () => ({
              JWT_ACCESS_SECRET: 'approvals-rbac-secret',
              JWT_ACCESS_EXPIRES_IN: '15m',
              JWT_REFRESH_SECRET: 'approvals-refresh-secret',
              JWT_REFRESH_EXPIRES_IN: '7d',
            }),
          ],
        }),
        DatabaseModule,
        AuthModule,
      ],
      controllers: [ApprovalsController],
      providers: [
        { provide: ApprovalsService, useValue: serviceMock },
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

  function signTokenForRoles(rolePermissions: string[][]): string {
    prismaMock.user.findUnique.mockResolvedValue({
      id: userId,
      name: 'Approval Tester',
      email: 'approvals@example.com',
      isActive: true,
      userRoles: rolePermissions.map((perms) => ({
        role: {
          rolePermissions: perms.map((name) => ({
            permission: { name },
          })),
        },
      })),
    });
    return jwtService.sign({
      sub: userId,
      email: 'approvals@example.com',
    });
  }

  it('rejects unauthenticated requests with 401 on all approval endpoints', async () => {
    await request(app.getHttpServer()).get('/approvals').expect(401);
    await request(app.getHttpServer()).get(`/approvals/${requestId}`).expect(401);
    await request(app.getHttpServer()).post(`/approvals/${requestId}/approve`).send({}).expect(401);
    await request(app.getHttpServer())
      .post(`/approvals/${requestId}/reject`)
      .send({ comment: 'no' })
      .expect(401);
    await request(app.getHttpServer())
      .post(`/approvals/${requestId}/skip`)
      .send({ comment: 'skip' })
      .expect(401);
  });

  it('rejects users without required permissions (including System Administrator without approvals.*)', async () => {
    const adminWithoutApprovalsToken = signTokenForRoles([
      ['users.create', 'roles.read', 'audit_logs.read'],
    ]);

    await request(app.getHttpServer())
      .get('/approvals')
      .set('Authorization', `Bearer ${adminWithoutApprovalsToken}`)
      .expect(403);
    await request(app.getHttpServer())
      .get(`/approvals/${requestId}`)
      .set('Authorization', `Bearer ${adminWithoutApprovalsToken}`)
      .expect(403);
    await request(app.getHttpServer())
      .post(`/approvals/${requestId}/approve`)
      .set('Authorization', `Bearer ${adminWithoutApprovalsToken}`)
      .send({})
      .expect(403);
    await request(app.getHttpServer())
      .post(`/approvals/${requestId}/reject`)
      .set('Authorization', `Bearer ${adminWithoutApprovalsToken}`)
      .send({ comment: 'denied' })
      .expect(403);
    await request(app.getHttpServer())
      .post(`/approvals/${requestId}/skip`)
      .set('Authorization', `Bearer ${adminWithoutApprovalsToken}`)
      .send({ comment: 'skip' })
      .expect(403);
  });

  it('enforces exact permission per endpoint and supports multi-role permission union', async () => {
    const readOnlyToken = signTokenForRoles([['approvals.read']]);
    await request(app.getHttpServer())
      .get('/approvals')
      .set('Authorization', `Bearer ${readOnlyToken}`)
      .expect(200);
    await request(app.getHttpServer())
      .get(`/approvals/${requestId}`)
      .set('Authorization', `Bearer ${readOnlyToken}`)
      .expect(200);
    await request(app.getHttpServer())
      .post(`/approvals/${requestId}/approve`)
      .set('Authorization', `Bearer ${readOnlyToken}`)
      .send({})
      .expect(403);
    await request(app.getHttpServer())
      .post(`/approvals/${requestId}/skip`)
      .set('Authorization', `Bearer ${readOnlyToken}`)
      .send({ comment: 'skip' })
      .expect(403);
    await request(app.getHttpServer())
      .post(`/approvals/${requestId}/reject`)
      .set('Authorization', `Bearer ${readOnlyToken}`)
      .send({ comment: 'no' })
      .expect(403);

    // Multi-role union: role 1 has approvals.approve, role 2 has approvals.reject
    const unionToken = signTokenForRoles([['approvals.approve'], ['approvals.reject']]);
    await request(app.getHttpServer())
      .post(`/approvals/${requestId}/approve`)
      .set('Authorization', `Bearer ${unionToken}`)
      .send({ comment: 'ok' })
      .expect(200);
    await request(app.getHttpServer())
      .post(`/approvals/${requestId}/skip`)
      .set('Authorization', `Bearer ${unionToken}`)
      .send({ comment: 'optional skip' })
      .expect(200);
    await request(app.getHttpServer())
      .post(`/approvals/${requestId}/reject`)
      .set('Authorization', `Bearer ${unionToken}`)
      .send({ comment: 'bad' })
      .expect(200);
  });

  it('validates DTOs (non-empty comment on reject and skip, UUID params)', async () => {
    const token = signTokenForRoles([['approvals.approve', 'approvals.reject', 'approvals.read']]);

    await request(app.getHttpServer())
      .post(`/approvals/${requestId}/reject`)
      .set('Authorization', `Bearer ${token}`)
      .send({ comment: '   ' })
      .expect(400);

    await request(app.getHttpServer())
      .post(`/approvals/${requestId}/skip`)
      .set('Authorization', `Bearer ${token}`)
      .send({})
      .expect(400);

    await request(app.getHttpServer())
      .get('/approvals/not-a-uuid')
      .set('Authorization', `Bearer ${token}`)
      .expect(400);
  });

  it('allows Admin with explicit approvals.* permissions to open Approval Inbox, approve, and reject', async () => {
    const adminToken = signTokenForRoles([
      ['users.create', 'roles.assign', 'approvals.read', 'approvals.approve', 'approvals.reject'],
    ]);

    await request(app.getHttpServer())
      .get('/approvals')
      .set('Authorization', `Bearer ${adminToken}`)
      .expect(200);
    await request(app.getHttpServer())
      .get(`/approvals/${requestId}`)
      .set('Authorization', `Bearer ${adminToken}`)
      .expect(200);
    await request(app.getHttpServer())
      .post(`/approvals/${requestId}/approve`)
      .set('Authorization', `Bearer ${adminToken}`)
      .send({ comment: 'Approved by Admin' })
      .expect(200);
    await request(app.getHttpServer())
      .post(`/approvals/${requestId}/reject`)
      .set('Authorization', `Bearer ${adminToken}`)
      .send({ comment: 'Rejected by Admin' })
      .expect(200);
  });
});
