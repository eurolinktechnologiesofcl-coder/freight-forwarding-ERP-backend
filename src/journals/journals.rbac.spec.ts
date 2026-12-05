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
import { JournalsController } from './journals.controller.js';
import { JournalsService } from './journals.service.js';

describe('Journals RBAC & Validation Integration', () => {
  const userId = '11111111-1111-4111-8111-111111111111';
  const journalId = '22222222-2222-4222-8222-222222222222';
  const fyId = '33333333-3333-4333-8333-333333333333';
  const apId = '44444444-4444-4444-8444-444444444444';
  const curId = '55555555-5555-4555-8555-555555555555';
  const acc1Id = '66666666-6666-4666-8666-666666666666';
  const acc2Id = '77777777-7777-4777-8777-777777777777';

  const validCreatePayload = {
    entryDate: '2026-01-15',
    fiscalYearId: fyId,
    accountingPeriodId: apId,
    currencyId: curId,
    description: 'RBAC test journal',
    lines: [
      { accountId: acc1Id, debitAmount: '100.00', creditAmount: '0' },
      { accountId: acc2Id, debitAmount: '0', creditAmount: '100.00' },
    ],
  };

  const validReversePayload = {
    reversalReason: 'Wrong period',
    entryDate: '2026-01-20',
    fiscalYearId: fyId,
    accountingPeriodId: apId,
  };

  let app: INestApplication;
  let jwtService: JwtService;
  let prismaMock: { user: { findUnique: ReturnType<typeof vi.fn> } };
  let serviceMock: Record<string, ReturnType<typeof vi.fn>>;

  beforeEach(async () => {
    prismaMock = {
      user: { findUnique: vi.fn() },
    };
    serviceMock = {
      createDraft: vi.fn().mockResolvedValue({ id: journalId, status: 'DRAFT' }),
      listJournals: vi.fn().mockResolvedValue({ items: [], total: 0, page: 1, pageSize: 25 }),
      getJournalById: vi.fn().mockResolvedValue({ id: journalId, status: 'DRAFT' }),
      updateDraft: vi.fn().mockResolvedValue({ id: journalId, status: 'DRAFT' }),
      submitDraft: vi.fn().mockResolvedValue({ id: journalId, status: 'PENDING_APPROVAL' }),
      postJournal: vi.fn().mockResolvedValue({ id: journalId, status: 'POSTED' }),
      voidJournal: vi.fn().mockResolvedValue({ id: journalId, status: 'VOIDED' }),
      createReversalDraft: vi.fn().mockResolvedValue({
        id: '88888888-8888-4888-8888-888888888888',
        status: 'DRAFT',
        sourceType: 'REVERSAL',
      }),
    };

    const moduleRef: TestingModule = await Test.createTestingModule({
      imports: [
        ConfigModule.forRoot({
          isGlobal: true,
          ignoreEnvFile: true,
          load: [
            () => ({
              JWT_ACCESS_SECRET: 'journals-rbac-secret',
              JWT_ACCESS_EXPIRES_IN: '15m',
              JWT_REFRESH_SECRET: 'journals-refresh-secret',
              JWT_REFRESH_EXPIRES_IN: '7d',
            }),
          ],
        }),
        DatabaseModule,
        AuthModule,
      ],
      controllers: [JournalsController],
      providers: [
        { provide: JournalsService, useValue: serviceMock },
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

  function signTokenForPermissions(permissions: string[]): string {
    prismaMock.user.findUnique.mockResolvedValue({
      id: userId,
      name: 'Journal Tester',
      email: 'journals@example.com',
      isActive: true,
      userRoles: [
        {
          role: {
            rolePermissions: permissions.map((name) => ({
              permission: { name },
            })),
          },
        },
      ],
    });
    return jwtService.sign({ sub: userId, email: 'journals@example.com' });
  }

  it('rejects unauthenticated requests with 401 on all journal endpoints', async () => {
    await request(app.getHttpServer()).post('/journals').send(validCreatePayload).expect(401);
    await request(app.getHttpServer()).get('/journals').expect(401);
    await request(app.getHttpServer()).get(`/journals/${journalId}`).expect(401);
    await request(app.getHttpServer()).patch(`/journals/${journalId}`).send({ description: 'upd' }).expect(401);
    await request(app.getHttpServer()).post(`/journals/${journalId}/submit`).send({}).expect(401);
    await request(app.getHttpServer()).post(`/journals/${journalId}/post`).send({}).expect(401);
    await request(app.getHttpServer()).post(`/journals/${journalId}/void`).send({ voidReason: 'err' }).expect(401);
    await request(app.getHttpServer()).post(`/journals/${journalId}/reverse`).send(validReversePayload).expect(401);
  });

  it('rejects users without exact journal permissions (including System Administrator without journals.*)', async () => {
    const adminNoJournals = signTokenForPermissions(['users.create', 'roles.read', 'approvals.approve']);

    await request(app.getHttpServer())
      .post('/journals')
      .set('Authorization', `Bearer ${adminNoJournals}`)
      .send(validCreatePayload)
      .expect(403);
    await request(app.getHttpServer())
      .get('/journals')
      .set('Authorization', `Bearer ${adminNoJournals}`)
      .expect(403);
    await request(app.getHttpServer())
      .get(`/journals/${journalId}`)
      .set('Authorization', `Bearer ${adminNoJournals}`)
      .expect(403);
    await request(app.getHttpServer())
      .patch(`/journals/${journalId}`)
      .set('Authorization', `Bearer ${adminNoJournals}`)
      .send({ description: 'upd' })
      .expect(403);
    await request(app.getHttpServer())
      .post(`/journals/${journalId}/submit`)
      .set('Authorization', `Bearer ${adminNoJournals}`)
      .send({})
      .expect(403);
    await request(app.getHttpServer())
      .post(`/journals/${journalId}/post`)
      .set('Authorization', `Bearer ${adminNoJournals}`)
      .send({})
      .expect(403);
    await request(app.getHttpServer())
      .post(`/journals/${journalId}/void`)
      .set('Authorization', `Bearer ${adminNoJournals}`)
      .send({ voidReason: 'err' })
      .expect(403);
    await request(app.getHttpServer())
      .post(`/journals/${journalId}/reverse`)
      .set('Authorization', `Bearer ${adminNoJournals}`)
      .send(validReversePayload)
      .expect(403);
  });

  it('allows authorized calls and rejects protected fields or invalid DTOs with 400', async () => {
    const fullJournalToken = signTokenForPermissions([
      'journals.create',
      'journals.read',
      'journals.update',
      'journals.submit',
      'journals.post',
      'journals.void',
      'journals.reverse',
    ]);

    await request(app.getHttpServer())
      .post('/journals')
      .set('Authorization', `Bearer ${fullJournalToken}`)
      .send(validCreatePayload)
      .expect(201);
    await request(app.getHttpServer())
      .get('/journals')
      .set('Authorization', `Bearer ${fullJournalToken}`)
      .expect(200);
    await request(app.getHttpServer())
      .get(`/journals/${journalId}`)
      .set('Authorization', `Bearer ${fullJournalToken}`)
      .expect(200);
    await request(app.getHttpServer())
      .patch(`/journals/${journalId}`)
      .set('Authorization', `Bearer ${fullJournalToken}`)
      .send({ description: 'Updated desc' })
      .expect(200);
    await request(app.getHttpServer())
      .post(`/journals/${journalId}/submit`)
      .set('Authorization', `Bearer ${fullJournalToken}`)
      .send({})
      .expect(200);
    await request(app.getHttpServer())
      .post(`/journals/${journalId}/post`)
      .set('Authorization', `Bearer ${fullJournalToken}`)
      .send({})
      .expect(200);
    await request(app.getHttpServer())
      .post(`/journals/${journalId}/void`)
      .set('Authorization', `Bearer ${fullJournalToken}`)
      .send({ voidReason: 'Duplicate draft' })
      .expect(200);

    // Rejects protected fields (status, entryNumber) via forbidNonWhitelisted
    await request(app.getHttpServer())
      .post('/journals')
      .set('Authorization', `Bearer ${fullJournalToken}`)
      .send({ ...validCreatePayload, status: 'POSTED' })
      .expect(400);
    await request(app.getHttpServer())
      .post('/journals')
      .set('Authorization', `Bearer ${fullJournalToken}`)
      .send({ ...validCreatePayload, entryNumber: 'JE-000001' })
      .expect(400);

    // Rejects < 2 lines
    await request(app.getHttpServer())
      .post('/journals')
      .set('Authorization', `Bearer ${fullJournalToken}`)
      .send({ ...validCreatePayload, lines: [validCreatePayload.lines[0]] })
      .expect(400);

    // Reverse endpoint: 201 with journals.reverse, 400 on blank reason or missing calendar fields
    await request(app.getHttpServer())
      .post(`/journals/${journalId}/reverse`)
      .set('Authorization', `Bearer ${fullJournalToken}`)
      .send(validReversePayload)
      .expect(201);
    expect(serviceMock.createReversalDraft).toHaveBeenCalledWith(
      journalId,
      validReversePayload,
      userId,
    );

    await request(app.getHttpServer())
      .post(`/journals/${journalId}/reverse`)
      .set('Authorization', `Bearer ${fullJournalToken}`)
      .send({ ...validReversePayload, reversalReason: '   ' })
      .expect(400);

    await request(app.getHttpServer())
      .post(`/journals/${journalId}/reverse`)
      .set('Authorization', `Bearer ${fullJournalToken}`)
      .send({ reversalReason: 'Missing calendar' })
      .expect(400);

    await request(app.getHttpServer())
      .post(`/journals/${journalId}/reverse`)
      .set('Authorization', `Bearer ${fullJournalToken}`)
      .send({ ...validReversePayload, sourceType: 'MANUAL' })
      .expect(400);
  });
});
