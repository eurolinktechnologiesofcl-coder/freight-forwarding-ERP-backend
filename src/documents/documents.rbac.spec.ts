import { ValidationPipe, type INestApplication } from '@nestjs/common';
import { ConfigModule } from '@nestjs/config';
import { APP_GUARD } from '@nestjs/core';
import { JwtService } from '@nestjs/jwt';
import { MulterModule } from '@nestjs/platform-express';
import { Test, type TestingModule } from '@nestjs/testing';
import request from 'supertest';
import { vi } from 'vitest';
import { AuthModule } from '../auth/auth.module.js';
import { JwtAuthGuard } from '../auth/guards/jwt-auth.guard.js';
import { PermissionsGuard } from '../auth/guards/permissions.guard.js';
import { DatabaseModule } from '../database/database.module.js';
import { PrismaService } from '../database/prisma.service.js';
import { DocumentsController } from './documents.controller.js';
import { DocumentsService } from './documents.service.js';

describe('DocumentsController RBAC & Validation Integration', () => {
  const jobId = '11111111-1111-4111-8111-111111111111';
  const docId = '22222222-2222-4222-8222-222222222222';
  const verId = '33333333-3333-4333-8333-333333333333';
  const userId = '44444444-4444-4444-8444-444444444444';

  let app: INestApplication;
  let jwtService: JwtService;
  let prismaMock: { user: { findUnique: ReturnType<typeof vi.fn> } };
  let documentsServiceMock: Record<string, ReturnType<typeof vi.fn>>;

  beforeEach(async () => {
    prismaMock = {
      user: {
        findUnique: vi.fn(),
      },
    };
    documentsServiceMock = {
      uploadDocument: vi.fn().mockResolvedValue({ id: docId }),
      createDocumentVersion: vi.fn().mockResolvedValue({ id: verId }),
      listJobDocuments: vi.fn().mockResolvedValue([]),
      getJobDocument: vi.fn().mockResolvedValue({ id: docId }),
      listDocumentVersions: vi.fn().mockResolvedValue([]),
      getVersionDownloadStream: vi.fn(),
      verifyVersion: vi.fn().mockResolvedValue({ id: verId, status: 'VERIFIED' }),
      rejectVersion: vi.fn().mockResolvedValue({ id: verId, status: 'REJECTED' }),
      archiveDocument: vi.fn().mockResolvedValue({ id: docId, isArchived: true }),
    };

    const moduleRef: TestingModule = await Test.createTestingModule({
      imports: [
        ConfigModule.forRoot({
          isGlobal: true,
          ignoreEnvFile: true,
          load: [
            () => ({
              JWT_ACCESS_SECRET: 'docs-rbac-test-secret',
              JWT_ACCESS_EXPIRES_IN: '15m',
              JWT_REFRESH_SECRET: 'docs-rbac-refresh-secret',
              JWT_REFRESH_EXPIRES_IN: '7d',
            }),
          ],
        }),
        DatabaseModule,
        AuthModule,
        MulterModule.register({
          limits: {
            fileSize: 64,
            files: 1,
          },
        }),
      ],
      controllers: [DocumentsController],
      providers: [
        { provide: DocumentsService, useValue: documentsServiceMock },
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
    await request(app.getHttpServer()).get(`/jobs/${jobId}/documents`).expect(401);
  });

  it('rejects requests missing required permissions with 403', async () => {
    const token = mockUserWithPermissions(['documents.read']);

    await request(app.getHttpServer())
      .post(`/jobs/${jobId}/documents/${docId}/versions/${verId}/verify`)
      .set('Authorization', `Bearer ${token}`)
      .expect(403);

    await request(app.getHttpServer())
      .post(`/jobs/${jobId}/documents/${docId}/archive`)
      .set('Authorization', `Bearer ${token}`)
      .expect(403);
  });

  it('allows authorized verify/reject/archive requests and validates rejectionReason DTO', async () => {
    const token = mockUserWithPermissions([
      'documents.verify',
      'documents.reject',
      'documents.archive',
    ]);

    await request(app.getHttpServer())
      .post(`/jobs/${jobId}/documents/${docId}/versions/${verId}/verify`)
      .set('Authorization', `Bearer ${token}`)
      .expect(201);

    await request(app.getHttpServer())
      .post(`/jobs/${jobId}/documents/${docId}/versions/${verId}/reject`)
      .set('Authorization', `Bearer ${token}`)
      .send({ rejectionReason: '   ' })
      .expect(400);

    await request(app.getHttpServer())
      .post(`/jobs/${jobId}/documents/${docId}/versions/${verId}/reject`)
      .set('Authorization', `Bearer ${token}`)
      .send({ rejectionReason: 'Illegible scan' })
      .expect(201);

    await request(app.getHttpServer())
      .post(`/jobs/${jobId}/documents/${docId}/archive`)
      .set('Authorization', `Bearer ${token}`)
      .expect(201);
  });

  it('rejects oversized uploads (413) and multi-file uploads (400) at the Multer layer', async () => {
    const token = mockUserWithPermissions(['documents.upload', 'documents.version_create']);

    await request(app.getHttpServer())
      .post(`/jobs/${jobId}/documents`)
      .set('Authorization', `Bearer ${token}`)
      .field('documentType', 'BOL')
      .field('title', 'Too Big')
      .attach('file', Buffer.alloc(128, 0x41), {
        filename: 'big.pdf',
        contentType: 'application/pdf',
      })
      .expect(413);

    await request(app.getHttpServer())
      .post(`/jobs/${jobId}/documents/${docId}/versions`)
      .set('Authorization', `Bearer ${token}`)
      .attach('file', Buffer.from('%PDF-1.4 a'), {
        filename: 'a.pdf',
        contentType: 'application/pdf',
      })
      .attach('file', Buffer.from('%PDF-1.4 b'), {
        filename: 'b.pdf',
        contentType: 'application/pdf',
      })
      .expect(400);

    expect(documentsServiceMock.uploadDocument).not.toHaveBeenCalled();
    expect(documentsServiceMock.createDocumentVersion).not.toHaveBeenCalled();
  });
});
