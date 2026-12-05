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
import { AgentsController } from './agents.controller.js';
import { AgentsService } from './agents.service.js';

describe('Agents RBAC & Validation Integration', () => {
  const userId = '11111111-1111-4111-8111-111111111111';
  const agentId = '22222222-2222-4222-8222-222222222222';
  const emailId = '33333333-3333-4333-8333-333333333333';
  const coverageId = '44444444-4444-4444-8444-444444444444';
  const countryId = '55555555-5555-4555-8555-555555555555';

  let app: INestApplication;
  let jwtService: JwtService;
  let prismaMock: { user: { findUnique: ReturnType<typeof vi.fn> } };
  let serviceMock: Record<string, ReturnType<typeof vi.fn>>;

  beforeEach(async () => {
    prismaMock = { user: { findUnique: vi.fn() } };
    serviceMock = {
      createAgent: vi.fn().mockResolvedValue({ id: agentId, code: 'A1' }),
      listAgents: vi.fn().mockResolvedValue({
        data: [],
        meta: { page: 1, limit: 50, total: 0, totalPages: 0 },
      }),
      getAgentById: vi.fn().mockResolvedValue({ id: agentId, code: 'A1' }),
      updateAgent: vi.fn().mockResolvedValue({ id: agentId, code: 'A1' }),
      deactivateAgent: vi
        .fn()
        .mockResolvedValue({ id: agentId, isActive: false }),
      activateAgent: vi.fn().mockResolvedValue({ id: agentId, isActive: true }),
      addAgentEmail: vi.fn().mockResolvedValue({ id: emailId }),
      updateAgentEmail: vi.fn().mockResolvedValue({ id: emailId }),
      deactivateAgentEmail: vi
        .fn()
        .mockResolvedValue({ id: emailId, isActive: false }),
      addAgentCoverage: vi.fn().mockResolvedValue({ id: coverageId }),
      updateAgentCoverage: vi.fn().mockResolvedValue({ id: coverageId }),
      deactivateAgentCoverage: vi
        .fn()
        .mockResolvedValue({ id: coverageId, isActive: false }),
    };

    const moduleRef: TestingModule = await Test.createTestingModule({
      imports: [
        ConfigModule.forRoot({
          isGlobal: true,
          ignoreEnvFile: true,
          load: [
            () => ({
              JWT_ACCESS_SECRET: 'agents-rbac-secret',
              JWT_ACCESS_EXPIRES_IN: '15m',
              JWT_REFRESH_SECRET: 'agents-refresh-secret',
              JWT_REFRESH_EXPIRES_IN: '7d',
            }),
          ],
        }),
        DatabaseModule,
        AuthModule,
      ],
      controllers: [AgentsController],
      providers: [
        { provide: AgentsService, useValue: serviceMock },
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
      name: 'Agent Test User',
      email: 'agent@erp.local',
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
    return jwtService.sign({ sub: userId, email: 'agent@erp.local' });
  }

  it('rejects unauthenticated requests with 401 across all 12 endpoints', async () => {
    await request(app.getHttpServer())
      .post('/agents')
      .send({ code: 'A1', name: 'A1' })
      .expect(401);
    await request(app.getHttpServer()).get('/agents').expect(401);
    await request(app.getHttpServer()).get(`/agents/${agentId}`).expect(401);
    await request(app.getHttpServer())
      .patch(`/agents/${agentId}`)
      .send({ name: 'A2' })
      .expect(401);
    await request(app.getHttpServer())
      .patch(`/agents/${agentId}/deactivate`)
      .expect(401);
    await request(app.getHttpServer())
      .patch(`/agents/${agentId}/activate`)
      .expect(401);
    await request(app.getHttpServer())
      .post(`/agents/${agentId}/emails`)
      .send({ email: 'a@b.com' })
      .expect(401);
    await request(app.getHttpServer())
      .patch(`/agents/${agentId}/emails/${emailId}`)
      .send({ isPrimary: true })
      .expect(401);
    await request(app.getHttpServer())
      .patch(`/agents/${agentId}/emails/${emailId}/deactivate`)
      .expect(401);
    await request(app.getHttpServer())
      .post(`/agents/${agentId}/coverages`)
      .send({ countryId })
      .expect(401);
    await request(app.getHttpServer())
      .patch(`/agents/${agentId}/coverages/${coverageId}`)
      .send({ stateId: null })
      .expect(401);
    await request(app.getHttpServer())
      .patch(`/agents/${agentId}/coverages/${coverageId}/deactivate`)
      .expect(401);
  });

  it('enforces agent and agent_coverage permissions independently', async () => {
    const readToken = signTokenForPermissions(['agents.read']);
    await request(app.getHttpServer())
      .get('/agents')
      .set('Authorization', `Bearer ${readToken}`)
      .expect(200);
    await request(app.getHttpServer())
      .post('/agents')
      .set('Authorization', `Bearer ${readToken}`)
      .send({ code: 'A1', name: 'A1' })
      .expect(403);

    const updateToken = signTokenForPermissions(['agents.update']);
    await request(app.getHttpServer())
      .post(`/agents/${agentId}/emails`)
      .set('Authorization', `Bearer ${updateToken}`)
      .send({ email: 'a@b.com' })
      .expect(201);
    await request(app.getHttpServer())
      .patch(`/agents/${agentId}/deactivate`)
      .set('Authorization', `Bearer ${updateToken}`)
      .expect(403);
    await request(app.getHttpServer())
      .post(`/agents/${agentId}/coverages`)
      .set('Authorization', `Bearer ${updateToken}`)
      .send({ countryId })
      .expect(403);

    const covCreateToken = signTokenForPermissions(['agent_coverage.create']);
    await request(app.getHttpServer())
      .post(`/agents/${agentId}/coverages`)
      .set('Authorization', `Bearer ${covCreateToken}`)
      .send({ countryId })
      .expect(201);
    await request(app.getHttpServer())
      .patch(`/agents/${agentId}/coverages/${coverageId}`)
      .set('Authorization', `Bearer ${covCreateToken}`)
      .send({ stateId: null })
      .expect(403);

    const covUpdateToken = signTokenForPermissions(['agent_coverage.update']);
    await request(app.getHttpServer())
      .patch(`/agents/${agentId}/coverages/${coverageId}/deactivate`)
      .set('Authorization', `Bearer ${covUpdateToken}`)
      .expect(200);
  });

  it('rejects invalid email, isActive on PATCH, invalid UUIDs, and unknown fields with 400', async () => {
    const adminToken = signTokenForPermissions([
      'agents.create',
      'agents.update',
      'agent_coverage.create',
      'agent_coverage.update',
    ]);

    await request(app.getHttpServer())
      .patch(`/agents/${agentId}`)
      .set('Authorization', `Bearer ${adminToken}`)
      .send({ isActive: false })
      .expect(400);

    await request(app.getHttpServer())
      .post(`/agents/${agentId}/emails`)
      .set('Authorization', `Bearer ${adminToken}`)
      .send({ email: 'not-an-email' })
      .expect(400);

    await request(app.getHttpServer())
      .patch(`/agents/${agentId}/emails/${emailId}`)
      .set('Authorization', `Bearer ${adminToken}`)
      .send({ isActive: false })
      .expect(400);

    await request(app.getHttpServer())
      .post(`/agents/${agentId}/coverages`)
      .set('Authorization', `Bearer ${adminToken}`)
      .send({ countryId: 'bad-uuid' })
      .expect(400);

    await request(app.getHttpServer())
      .patch(`/agents/${agentId}/coverages/${coverageId}`)
      .set('Authorization', `Bearer ${adminToken}`)
      .send({ extraField: true })
      .expect(400);

    expect(serviceMock.updateAgent).not.toHaveBeenCalled();
    expect(serviceMock.addAgentEmail).not.toHaveBeenCalled();
    expect(serviceMock.updateAgentEmail).not.toHaveBeenCalled();
    expect(serviceMock.addAgentCoverage).not.toHaveBeenCalled();
    expect(serviceMock.updateAgentCoverage).not.toHaveBeenCalled();
  });
});
