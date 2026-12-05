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
import { JobMilestonesController, MilestoneTypesController } from './milestones.controller.js';
import { MilestonesService } from './milestones.service.js';

describe('Milestones RBAC & Validation Integration', () => {
  const jobId = '11111111-1111-4111-8111-111111111111';
  const typeId = '22222222-2222-4222-8222-222222222222';
  const milestoneId = '33333333-3333-4333-8333-333333333333';
  const userId = '44444444-4444-4444-8444-444444444444';

  let app: INestApplication;
  let jwtService: JwtService;
  let prismaMock: { user: { findUnique: ReturnType<typeof vi.fn> } };
  let milestonesServiceMock: Record<string, ReturnType<typeof vi.fn>>;

  beforeEach(async () => {
    prismaMock = {
      user: { findUnique: vi.fn() },
    };
    milestonesServiceMock = {
      createMilestoneType: vi.fn().mockResolvedValue({ id: typeId }),
      listMilestoneTypes: vi.fn().mockResolvedValue([]),
      updateMilestoneType: vi.fn().mockResolvedValue({ id: typeId }),
      listAvailableTypesForJob: vi.fn().mockResolvedValue([]),
      createJobMilestone: vi.fn().mockResolvedValue({ id: milestoneId }),
      listJobMilestones: vi.fn().mockResolvedValue([]),
      getJobMilestoneHistory: vi.fn().mockResolvedValue([]),
      updateJobMilestone: vi.fn().mockResolvedValue({ id: milestoneId }),
      cancelJobMilestone: vi.fn().mockResolvedValue({ id: milestoneId, status: 'CANCELLED' }),
    };

    const moduleRef: TestingModule = await Test.createTestingModule({
      imports: [
        ConfigModule.forRoot({
          isGlobal: true,
          ignoreEnvFile: true,
          load: [
            () => ({
              JWT_ACCESS_SECRET: 'milestones-rbac-secret',
              JWT_ACCESS_EXPIRES_IN: '15m',
              JWT_REFRESH_SECRET: 'milestones-refresh-secret',
              JWT_REFRESH_EXPIRES_IN: '7d',
            }),
          ],
        }),
        DatabaseModule,
        AuthModule,
      ],
      controllers: [MilestoneTypesController, JobMilestonesController],
      providers: [
        { provide: MilestonesService, useValue: milestonesServiceMock },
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

  function mockUserWithPermissions(permissions: string[]): string {
    prismaMock.user.findUnique.mockResolvedValue({
      id: userId,
      name: 'Ops User',
      email: 'ops@example.com',
      isActive: true,
      userRoles: [
        {
          role: {
            name: 'Operations Executive',
            rolePermissions: permissions.map((name) => ({ permission: { name } })),
          },
        },
      ],
    });

    return jwtService.sign({
      sub: userId,
      email: 'ops@example.com',
      roles: ['Operations Executive'],
    });
  }

  it('rejects unauthenticated requests with 401', async () => {
    await request(app.getHttpServer()).get('/milestone-types').expect(401);
    await request(app.getHttpServer()).get(`/jobs/${jobId}/milestones`).expect(401);
  });

  it('prevents ordinary Ops users from managing milestone_types and enforces cancel permission', async () => {
    const opsToken = mockUserWithPermissions([
      'milestones.read',
      'milestones.create',
      'milestones.update',
    ]);

    await request(app.getHttpServer())
      .post('/milestone-types')
      .set('Authorization', `Bearer ${opsToken}`)
      .send({ code: 'GATE_IN', name: 'Gate In', defaultSequence: 1 })
      .expect(403);

    await request(app.getHttpServer())
      .post(`/jobs/${jobId}/milestones/${milestoneId}/cancel`)
      .set('Authorization', `Bearer ${opsToken}`)
      .send({ reason: 'Changed' })
      .expect(403);

    const cancelToken = mockUserWithPermissions(['milestones.cancel']);
    await request(app.getHttpServer())
      .post(`/jobs/${jobId}/milestones/${milestoneId}/cancel`)
      .set('Authorization', `Bearer ${cancelToken}`)
      .send({ reason: '   ' })
      .expect(400);

    await request(app.getHttpServer())
      .post(`/jobs/${jobId}/milestones/${milestoneId}/cancel`)
      .set('Authorization', `Bearer ${cancelToken}`)
      .send({ reason: 'Port skipped' })
      .expect(201);
  });
});
