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
  NotificationsController,
  NotificationTemplatesController,
} from './notifications.controller.js';
import { NotificationsService } from './notifications.service.js';

describe('Notifications RBAC & Validation Integration', () => {
  const jobId = '11111111-1111-4111-8111-111111111111';
  const notifId = '22222222-2222-4222-8222-222222222222';
  const userId = '33333333-3333-4333-8333-333333333333';

  let app: INestApplication;
  let jwtService: JwtService;
  let prismaMock: { user: { findUnique: ReturnType<typeof vi.fn> } };
  let notificationsServiceMock: Record<string, ReturnType<typeof vi.fn>>;

  beforeEach(async () => {
    prismaMock = {
      user: { findUnique: vi.fn() },
    };
    notificationsServiceMock = {
      createTemplate: vi.fn().mockResolvedValue({ id: 'tpl-1' }),
      listTemplates: vi.fn().mockResolvedValue([]),
      updateTemplate: vi.fn().mockResolvedValue({ id: 'tpl-1' }),
      enqueueFromDto: vi.fn().mockResolvedValue({ id: notifId, deliveryStatus: 'QUEUED' }),
      listJobNotifications: vi.fn().mockResolvedValue([]),
      getNotificationAttempts: vi.fn().mockResolvedValue([]),
      retryNotification: vi.fn().mockResolvedValue({ id: notifId, deliveryStatus: 'QUEUED' }),
    };

    const moduleRef: TestingModule = await Test.createTestingModule({
      imports: [
        ConfigModule.forRoot({
          isGlobal: true,
          ignoreEnvFile: true,
          load: [
            () => ({
              JWT_ACCESS_SECRET: 'notifications-rbac-secret',
              JWT_ACCESS_EXPIRES_IN: '15m',
              JWT_REFRESH_SECRET: 'notifications-refresh-secret',
              JWT_REFRESH_EXPIRES_IN: '7d',
            }),
          ],
        }),
        DatabaseModule,
        AuthModule,
      ],
      controllers: [NotificationTemplatesController, NotificationsController],
      providers: [
        { provide: NotificationsService, useValue: notificationsServiceMock },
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
    await request(app.getHttpServer()).get('/notification-templates').expect(401);
    await request(app.getHttpServer()).get(`/jobs/${jobId}/notifications`).expect(401);
  });

  it('enforces exact RBAC permissions for templates, enqueue, read, and retry', async () => {
    const readOnlyToken = mockUserWithPermissions(['notifications.read']);

    await request(app.getHttpServer())
      .get('/notification-templates')
      .set('Authorization', `Bearer ${readOnlyToken}`)
      .expect(403);

    await request(app.getHttpServer())
      .post('/notifications/enqueue')
      .set('Authorization', `Bearer ${readOnlyToken}`)
      .send({ jobId, eventType: 'MILESTONE_UPDATED', idempotencyKey: 'k1' })
      .expect(403);

    await request(app.getHttpServer())
      .post(`/notifications/${notifId}/retry`)
      .set('Authorization', `Bearer ${readOnlyToken}`)
      .expect(403);

    await request(app.getHttpServer())
      .get(`/jobs/${jobId}/notifications`)
      .set('Authorization', `Bearer ${readOnlyToken}`)
      .expect(200);

    const sendToken = mockUserWithPermissions(['notifications.send', 'notifications.retry']);
    await request(app.getHttpServer())
      .post('/notifications/enqueue')
      .set('Authorization', `Bearer ${sendToken}`)
      .send({ jobId, eventType: 'POD_VERIFIED', idempotencyKey: 'k2' })
      .expect(201);

    await request(app.getHttpServer())
      .post(`/notifications/${notifId}/retry`)
      .set('Authorization', `Bearer ${sendToken}`)
      .expect(201);
  });
});
