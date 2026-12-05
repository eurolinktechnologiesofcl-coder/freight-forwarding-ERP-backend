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
import {
  DocumentChecklistRulesController,
  JobDocumentChecklistsController,
} from './document-checklists.controller.js';
import { DocumentChecklistsService } from './document-checklists.service.js';

describe('DocumentChecklists RBAC & Validation Integration', () => {
  const jobId = '11111111-1111-4111-8111-111111111111';
  const itemId = '22222222-2222-4222-8222-222222222222';
  const userId = '33333333-3333-4333-8333-333333333333';

  let app: INestApplication;
  let jwtService: JwtService;
  let prismaMock: { user: { findUnique: ReturnType<typeof vi.fn> } };
  let checklistsServiceMock: Record<string, ReturnType<typeof vi.fn>>;

  beforeEach(async () => {
    prismaMock = {
      user: {
        findUnique: vi.fn(),
      },
    };
    checklistsServiceMock = {
      createRule: vi.fn().mockResolvedValue({ id: 'rule-1' }),
      listRules: vi.fn().mockResolvedValue([]),
      updateRule: vi.fn().mockResolvedValue({ id: 'rule-1' }),
      generateJobChecklist: vi.fn().mockResolvedValue({ jobId, isReadyForClosure: true, items: [] }),
      getJobChecklist: vi.fn().mockResolvedValue({ jobId, isReadyForClosure: true, items: [] }),
      listWaiverLogs: vi.fn().mockResolvedValue([]),
      requestWaiver: vi.fn().mockResolvedValue({ id: itemId, waiverStatus: 'PENDING' }),
      approveWaiver: vi.fn().mockResolvedValue({ id: itemId, status: 'WAIVED' }),
      rejectWaiver: vi.fn().mockResolvedValue({ id: itemId, waiverStatus: 'REJECTED' }),
    };

    const moduleRef: TestingModule = await Test.createTestingModule({
      imports: [
        ConfigModule.forRoot({
          isGlobal: true,
          ignoreEnvFile: true,
          load: [
            () => ({
              JWT_ACCESS_SECRET: 'checklists-rbac-secret',
              JWT_ACCESS_EXPIRES_IN: '15m',
              JWT_REFRESH_SECRET: 'checklists-refresh-secret',
              JWT_REFRESH_EXPIRES_IN: '7d',
            }),
          ],
        }),
        DatabaseModule,
        AuthModule,
      ],
      controllers: [DocumentChecklistRulesController, JobDocumentChecklistsController],
      providers: [
        { provide: DocumentChecklistsService, useValue: checklistsServiceMock },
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
      name: 'Test User',
      email: 'user@example.com',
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
      email: 'user@example.com',
      roles: ['Operations Executive'],
    });
  }

  it('rejects unauthenticated requests with 401', async () => {
    await request(app.getHttpServer()).get('/document-checklist-rules').expect(401);
    await request(app.getHttpServer()).get(`/jobs/${jobId}/checklist`).expect(401);
  });

  it('enforces exact RBAC permissions across rule and waiver endpoints', async () => {
    const opsToken = mockUserWithPermissions([
      'documents.read',
      'document_checklists.waive_request',
    ]);

    await request(app.getHttpServer())
      .get('/document-checklist-rules')
      .set('Authorization', `Bearer ${opsToken}`)
      .expect(403);

    await request(app.getHttpServer())
      .post(`/jobs/${jobId}/checklist/${itemId}/waive-approve`)
      .set('Authorization', `Bearer ${opsToken}`)
      .send({ decisionReason: 'Approved' })
      .expect(403);

    await request(app.getHttpServer())
      .get(`/jobs/${jobId}/checklist`)
      .set('Authorization', `Bearer ${opsToken}`)
      .expect(200);

    await request(app.getHttpServer())
      .post(`/jobs/${jobId}/checklist/${itemId}/waive-request`)
      .set('Authorization', `Bearer ${opsToken}`)
      .send({ reason: '   ' })
      .expect(400);

    await request(app.getHttpServer())
      .post(`/jobs/${jobId}/checklist/${itemId}/waive-request`)
      .set('Authorization', `Bearer ${opsToken}`)
      .send({ reason: 'Customer delayed original COO' })
      .expect(201);
  });
});
