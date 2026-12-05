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
import { PodController } from './pod.controller.js';
import { PodService } from './pod.service.js';

describe('PodController RBAC & Validation Integration', () => {
  const jobId = '11111111-1111-4111-8111-111111111111';
  const podId = '22222222-2222-4222-8222-222222222222';
  const userId = '33333333-3333-4333-8333-333333333333';

  let app: INestApplication;
  let jwtService: JwtService;
  let prismaMock: { user: { findUnique: ReturnType<typeof vi.fn> } };
  let podServiceMock: Record<string, ReturnType<typeof vi.fn>>;

  beforeEach(async () => {
    prismaMock = { user: { findUnique: vi.fn() } };
    podServiceMock = {
      uploadPod: vi.fn().mockResolvedValue({ id: podId }),
      listJobPods: vi.fn().mockResolvedValue([]),
      getPodHistory: vi.fn().mockResolvedValue([]),
      getPodDownloadStream: vi.fn(),
      verifyPod: vi.fn().mockResolvedValue({ id: podId, status: 'VERIFIED' }),
      rejectPod: vi.fn().mockResolvedValue({ id: podId, status: 'REJECTED' }),
    };

    const moduleRef: TestingModule = await Test.createTestingModule({
      imports: [
        ConfigModule.forRoot({
          isGlobal: true,
          ignoreEnvFile: true,
          load: [
            () => ({
              JWT_ACCESS_SECRET: 'pod-rbac-secret',
              JWT_ACCESS_EXPIRES_IN: '15m',
              JWT_REFRESH_SECRET: 'pod-refresh-secret',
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
      controllers: [PodController],
      providers: [
        { provide: PodService, useValue: podServiceMock },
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

  it('rejects unauthenticated requests with 401 and missing permissions with 403', async () => {
    await request(app.getHttpServer()).get(`/jobs/${jobId}/pod`).expect(401);

    const readToken = mockUserWithPermissions(['pod.read']);
    await request(app.getHttpServer())
      .post(`/jobs/${jobId}/pod/${podId}/verify`)
      .set('Authorization', `Bearer ${readToken}`)
      .expect(403);

    await request(app.getHttpServer())
      .post(`/jobs/${jobId}/pod/${podId}/reject`)
      .set('Authorization', `Bearer ${readToken}`)
      .send({ rejectionReason: 'Bad' })
      .expect(403);
  });

  it('enforces Multer 413/400 limits and POD reject DTO validation', async () => {
    const token = mockUserWithPermissions(['pod.upload', 'pod.verify', 'pod.reject']);

    await request(app.getHttpServer())
      .post(`/jobs/${jobId}/pod`)
      .set('Authorization', `Bearer ${token}`)
      .attach('file', Buffer.alloc(128, 0x25), {
        filename: 'big-pod.pdf',
        contentType: 'application/pdf',
      })
      .expect(413);

    await request(app.getHttpServer())
      .post(`/jobs/${jobId}/pod`)
      .set('Authorization', `Bearer ${token}`)
      .attach('file', Buffer.from('%PDF-1.4 a'), { filename: 'a.pdf', contentType: 'application/pdf' })
      .attach('file', Buffer.from('%PDF-1.4 b'), { filename: 'b.pdf', contentType: 'application/pdf' })
      .expect(400);

    await request(app.getHttpServer())
      .post(`/jobs/${jobId}/pod/${podId}/reject`)
      .set('Authorization', `Bearer ${token}`)
      .send({ rejectionReason: '   ' })
      .expect(400);

    await request(app.getHttpServer())
      .post(`/jobs/${jobId}/pod/${podId}/verify`)
      .set('Authorization', `Bearer ${token}`)
      .expect(201);
  });
});
