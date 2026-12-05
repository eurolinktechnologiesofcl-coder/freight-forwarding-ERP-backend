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
import { IncotermsController } from './incoterms.controller.js';
import { IncotermsService } from './incoterms.service.js';

describe('Incoterms RBAC & Validation Integration', () => {
  const incotermId = '11111111-1111-4111-8111-111111111111';
  const userId = '22222222-2222-4222-8222-222222222222';

  let app: INestApplication;
  let jwtService: JwtService;
  let prismaMock: { user: { findUnique: ReturnType<typeof vi.fn> } };
  let serviceMock: Record<string, ReturnType<typeof vi.fn>>;

  beforeEach(async () => {
    prismaMock = { user: { findUnique: vi.fn() } };
    const sample = {
      id: incotermId,
      code: 'FOB',
      name: 'Free On Board',
      description: null,
      isActive: true,
    };
    serviceMock = {
      createIncoterm: vi.fn().mockResolvedValue(sample),
      listIncoterms: vi.fn().mockResolvedValue({
        data: [],
        meta: { page: 1, limit: 50, total: 0, totalPages: 0 },
      }),
      getIncotermById: vi.fn().mockResolvedValue(sample),
      updateIncoterm: vi.fn().mockResolvedValue(sample),
      deactivateIncoterm: vi.fn().mockResolvedValue({ ...sample, isActive: false }),
    };

    const moduleRef: TestingModule = await Test.createTestingModule({
      imports: [
        ConfigModule.forRoot({
          isGlobal: true,
          ignoreEnvFile: true,
          load: [
            () => ({
              JWT_ACCESS_SECRET: 'incoterms-rbac-secret',
              JWT_ACCESS_EXPIRES_IN: '15m',
              JWT_REFRESH_SECRET: 'incoterms-refresh-secret',
              JWT_REFRESH_EXPIRES_IN: '7d',
            }),
          ],
        }),
        DatabaseModule,
        AuthModule,
      ],
      controllers: [IncotermsController],
      providers: [
        { provide: IncotermsService, useValue: serviceMock },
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
      name: 'Master User',
      email: 'user@erp.local',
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
    return jwtService.sign({ sub: userId, email: 'user@erp.local' });
  }

  it('rejects unauthenticated requests with 401', async () => {
    await request(app.getHttpServer()).get('/incoterms').expect(401);
  });

  it('enforces master_data permissions across endpoints', async () => {
    const readOnlyToken = signTokenForPermissions(['master_data.read'], 'Operations Executive');
    await request(app.getHttpServer())
      .get('/incoterms')
      .set('Authorization', `Bearer ${readOnlyToken}`)
      .expect(200);
    await request(app.getHttpServer())
      .post('/incoterms')
      .set('Authorization', `Bearer ${readOnlyToken}`)
      .send({ code: 'FOB', name: 'Free On Board' })
      .expect(403);
    await request(app.getHttpServer())
      .patch(`/incoterms/${incotermId}`)
      .set('Authorization', `Bearer ${readOnlyToken}`)
      .send({ name: 'Updated' })
      .expect(403);
    await request(app.getHttpServer())
      .patch(`/incoterms/${incotermId}/deactivate`)
      .set('Authorization', `Bearer ${readOnlyToken}`)
      .expect(403);

    const adminToken = signTokenForPermissions(
      ['master_data.create', 'master_data.read', 'master_data.update', 'master_data.deactivate'],
      'System Administrator',
    );
    await request(app.getHttpServer())
      .post('/incoterms')
      .set('Authorization', `Bearer ${adminToken}`)
      .send({ code: ' fob ', name: ' Free On Board ' })
      .expect(201);
    expect(serviceMock.createIncoterm).toHaveBeenCalledWith(
      expect.objectContaining({ code: 'FOB', name: 'Free On Board' }),
      userId,
    );
  });

  it('validates DTO constraints (MaxLength, unknown fields, UUID)', async () => {
    const adminToken = signTokenForPermissions(
      ['master_data.create', 'master_data.read'],
      'System Administrator',
    );

    await request(app.getHttpServer())
      .post('/incoterms')
      .set('Authorization', `Bearer ${adminToken}`)
      .send({ code: 'TOO_LONG_CODE_11', name: 'Invalid' })
      .expect(400);

    await request(app.getHttpServer())
      .post('/incoterms')
      .set('Authorization', `Bearer ${adminToken}`)
      .send({ code: 'FOB', name: 'Free On Board', extraField: true })
      .expect(400);

    await request(app.getHttpServer())
      .get('/incoterms/not-a-uuid')
      .set('Authorization', `Bearer ${adminToken}`)
      .expect(400);
  });
});
