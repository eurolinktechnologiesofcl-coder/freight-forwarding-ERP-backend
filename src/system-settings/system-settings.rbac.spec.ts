import { ValidationPipe, type INestApplication } from '@nestjs/common';
import { ConfigModule } from '@nestjs/config';
import { APP_GUARD } from '@nestjs/core';
import { JwtService } from '@nestjs/jwt';
import { Test, type TestingModule } from '@nestjs/testing';
import request from 'supertest';
import { vi } from 'vitest';
import { DEFAULT_JOURNAL_WORKFLOW_POLICY } from '../approvals/approval-workflow-policy.service.js';
import { AuthModule } from '../auth/auth.module.js';
import { JwtAuthGuard } from '../auth/guards/jwt-auth.guard.js';
import { PermissionsGuard } from '../auth/guards/permissions.guard.js';
import { DatabaseModule } from '../database/database.module.js';
import { PrismaService } from '../database/prisma.service.js';
import { SystemSettingsController } from './system-settings.controller.js';
import { SystemSettingsService } from './system-settings.service.js';

describe('SystemSettings RBAC & Validation Integration', () => {
  const userId = '11111111-1111-4111-8111-111111111111';

  let app: INestApplication;
  let jwtService: JwtService;
  let prismaMock: { user: { findUnique: ReturnType<typeof vi.fn> } };
  let serviceMock: Record<string, ReturnType<typeof vi.fn>>;

  beforeEach(async () => {
    prismaMock = { user: { findUnique: vi.fn() } };
    serviceMock = {
      getJournalWorkflowPolicy: vi
        .fn()
        .mockResolvedValue({ ...DEFAULT_JOURNAL_WORKFLOW_POLICY }),
      updateJournalWorkflowPolicy: vi.fn().mockResolvedValue({
        ...DEFAULT_JOURNAL_WORKFLOW_POLICY,
        allowManualFxOverride: true,
      }),
    };

    const moduleRef: TestingModule = await Test.createTestingModule({
      imports: [
        ConfigModule.forRoot({
          isGlobal: true,
          ignoreEnvFile: true,
          load: [
            () => ({
              JWT_ACCESS_SECRET: 'system-settings-rbac-secret',
              JWT_ACCESS_EXPIRES_IN: '15m',
              JWT_REFRESH_SECRET: 'system-settings-refresh-secret',
              JWT_REFRESH_EXPIRES_IN: '7d',
            }),
          ],
        }),
        DatabaseModule,
        AuthModule,
      ],
      controllers: [SystemSettingsController],
      providers: [
        { provide: SystemSettingsService, useValue: serviceMock },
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
      name: 'Settings User',
      email: 'settings@erp.local',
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
    return jwtService.sign({ sub: userId, email: 'settings@erp.local' });
  }

  it('rejects unauthenticated requests with 401', async () => {
    await request(app.getHttpServer())
      .get('/system-settings/journal-workflow-policy')
      .expect(401);
    await request(app.getHttpServer())
      .patch('/system-settings/journal-workflow-policy')
      .send({ allowManualFxOverride: true })
      .expect(401);
  });

  it('enforces settings.read and settings.update permissions independently', async () => {
    const readOnlyToken = signTokenForPermissions(['settings.read'], 'Auditor');
    await request(app.getHttpServer())
      .get('/system-settings/journal-workflow-policy')
      .set('Authorization', `Bearer ${readOnlyToken}`)
      .expect(200);
    await request(app.getHttpServer())
      .patch('/system-settings/journal-workflow-policy')
      .set('Authorization', `Bearer ${readOnlyToken}`)
      .send({ allowManualFxOverride: true })
      .expect(403);

    const updateOnlyToken = signTokenForPermissions(
      ['settings.update'],
      'Settings Editor',
    );
    await request(app.getHttpServer())
      .get('/system-settings/journal-workflow-policy')
      .set('Authorization', `Bearer ${updateOnlyToken}`)
      .expect(403);
    await request(app.getHttpServer())
      .patch('/system-settings/journal-workflow-policy')
      .set('Authorization', `Bearer ${updateOnlyToken}`)
      .send({ allowManualFxOverride: true })
      .expect(200);

    const noSettingsToken = signTokenForPermissions(
      ['master_data.read'],
      'Operations Executive',
    );
    await request(app.getHttpServer())
      .get('/system-settings/journal-workflow-policy')
      .set('Authorization', `Bearer ${noSettingsToken}`)
      .expect(403);
    await request(app.getHttpServer())
      .patch('/system-settings/journal-workflow-policy')
      .set('Authorization', `Bearer ${noSettingsToken}`)
      .send({ allowManualFxOverride: true })
      .expect(403);

    const adminToken = signTokenForPermissions(
      ['settings.read', 'settings.update'],
      'System Administrator',
    );
    const getRes = await request(app.getHttpServer())
      .get('/system-settings/journal-workflow-policy')
      .set('Authorization', `Bearer ${adminToken}`)
      .expect(200);
    expect(Object.keys(getRes.body).sort()).toEqual(
      Object.keys(DEFAULT_JOURNAL_WORKFLOW_POLICY).sort(),
    );

    const patchRes = await request(app.getHttpServer())
      .patch('/system-settings/journal-workflow-policy')
      .set('Authorization', `Bearer ${adminToken}`)
      .send({ allowManualFxOverride: true })
      .expect(200);
    expect(Object.keys(patchRes.body).sort()).toEqual(
      Object.keys(DEFAULT_JOURNAL_WORKFLOW_POLICY).sort(),
    );
    expect(serviceMock.updateJournalWorkflowPolicy).toHaveBeenCalledWith(
      { allowManualFxOverride: true },
      userId,
    );
  });

  it('accepts empty PATCH {} and rejects invalid types, invalid enum values, and unknown fields with 400', async () => {
    const adminToken = signTokenForPermissions(
      ['settings.update'],
      'System Administrator',
    );

    const emptyRes = await request(app.getHttpServer())
      .patch('/system-settings/journal-workflow-policy')
      .set('Authorization', `Bearer ${adminToken}`)
      .send({})
      .expect(200);
    expect(Object.keys(emptyRes.body).sort()).toEqual(
      Object.keys(DEFAULT_JOURNAL_WORKFLOW_POLICY).sort(),
    );
    expect(serviceMock.updateJournalWorkflowPolicy).toHaveBeenCalledWith(
      {},
      userId,
    );

    serviceMock.updateJournalWorkflowPolicy.mockClear();

    await request(app.getHttpServer())
      .patch('/system-settings/journal-workflow-policy')
      .set('Authorization', `Bearer ${adminToken}`)
      .send({ allowManualFxOverride: 'true' })
      .expect(400);

    await request(app.getHttpServer())
      .patch('/system-settings/journal-workflow-policy')
      .set('Authorization', `Bearer ${adminToken}`)
      .send({ requireVoidReason: 1 })
      .expect(400);

    await request(app.getHttpServer())
      .patch('/system-settings/journal-workflow-policy')
      .set('Authorization', `Bearer ${adminToken}`)
      .send({ entryNumberAllocationTiming: 'ON_SUBMIT' })
      .expect(400);

    await request(app.getHttpServer())
      .patch('/system-settings/journal-workflow-policy')
      .set('Authorization', `Bearer ${adminToken}`)
      .send({ unknownSetting: true })
      .expect(400);

    expect(serviceMock.updateJournalWorkflowPolicy).not.toHaveBeenCalled();
  });
});
