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
import { ContainerTypesController } from './container-types.controller.js';
import { ContainerTypesService } from './container-types.service.js';

describe('ContainerTypes RBAC & Validation Integration', () => {
  const containerTypeId = '11111111-1111-4111-8111-111111111111';
  const userId = '22222222-2222-4222-8222-222222222222';

  let app: INestApplication;
  let jwtService: JwtService;
  let prismaMock: { user: { findUnique: ReturnType<typeof vi.fn> } };
  let serviceMock: Record<string, ReturnType<typeof vi.fn>>;

  beforeEach(async () => {
    prismaMock = { user: { findUnique: vi.fn() } };
    const sample = {
      id: containerTypeId,
      code: '40HC',
      name: '40ft High Cube',
      lengthFeet: 40,
      isActive: true,
    };
    serviceMock = {
      createContainerType: vi.fn().mockResolvedValue(sample),
      listContainerTypes: vi.fn().mockResolvedValue({
        data: [],
        meta: { page: 1, limit: 50, total: 0, totalPages: 0 },
      }),
      getContainerTypeById: vi.fn().mockResolvedValue(sample),
      updateContainerType: vi.fn().mockResolvedValue(sample),
      deactivateContainerType: vi.fn().mockResolvedValue({ ...sample, isActive: false }),
    };

    const moduleRef: TestingModule = await Test.createTestingModule({
      imports: [
        ConfigModule.forRoot({
          isGlobal: true,
          ignoreEnvFile: true,
          load: [
            () => ({
              JWT_ACCESS_SECRET: 'container-types-rbac-secret',
              JWT_ACCESS_EXPIRES_IN: '15m',
              JWT_REFRESH_SECRET: 'container-types-refresh-secret',
              JWT_REFRESH_EXPIRES_IN: '7d',
            }),
          ],
        }),
        DatabaseModule,
        AuthModule,
      ],
      controllers: [ContainerTypesController],
      providers: [
        { provide: ContainerTypesService, useValue: serviceMock },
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
    await request(app.getHttpServer()).get('/container-types').expect(401);
  });

  it('enforces master_data permissions across endpoints', async () => {
    const readOnlyToken = signTokenForPermissions(['master_data.read'], 'Operations Executive');
    await request(app.getHttpServer())
      .get('/container-types')
      .set('Authorization', `Bearer ${readOnlyToken}`)
      .expect(200);
    await request(app.getHttpServer())
      .post('/container-types')
      .set('Authorization', `Bearer ${readOnlyToken}`)
      .send({ code: '20GP', name: '20ft GP', lengthFeet: 20 })
      .expect(403);
    await request(app.getHttpServer())
      .patch(`/container-types/${containerTypeId}/deactivate`)
      .set('Authorization', `Bearer ${readOnlyToken}`)
      .expect(403);

    const adminToken = signTokenForPermissions(
      ['master_data.create', 'master_data.read', 'master_data.update', 'master_data.deactivate'],
      'System Administrator',
    );
    await request(app.getHttpServer())
      .post('/container-types')
      .set('Authorization', `Bearer ${adminToken}`)
      .send({ code: ' 40hc ', name: ' 40ft High Cube ', lengthFeet: 40 })
      .expect(201);
    expect(serviceMock.createContainerType).toHaveBeenCalledWith(
      expect.objectContaining({ code: '40HC', name: '40ft High Cube', lengthFeet: 40 }),
      userId,
    );
  });

  it('rejects invalid lengthFeet <= 0 or non-integer', async () => {
    const adminToken = signTokenForPermissions(['master_data.create'], 'System Administrator');
    await request(app.getHttpServer())
      .post('/container-types')
      .set('Authorization', `Bearer ${adminToken}`)
      .send({ code: '20GP', name: '20ft GP', lengthFeet: 0 })
      .expect(400);

    await request(app.getHttpServer())
      .post('/container-types')
      .set('Authorization', `Bearer ${adminToken}`)
      .send({ code: '20GP', name: '20ft GP', lengthFeet: -10 })
      .expect(400);

    await request(app.getHttpServer())
      .post('/container-types')
      .set('Authorization', `Bearer ${adminToken}`)
      .send({ code: '20GP', name: '20ft GP', lengthFeet: 20.5 })
      .expect(400);
  });
});
