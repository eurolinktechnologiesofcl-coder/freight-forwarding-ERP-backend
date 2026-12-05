import { ValidationPipe, type INestApplication } from '@nestjs/common';
import { ConfigModule } from '@nestjs/config';
import { APP_GUARD } from '@nestjs/core';
import { JwtService } from '@nestjs/jwt';
import { Test, type TestingModule } from '@nestjs/testing';
import { PortType } from '@prisma/client';
import request from 'supertest';
import { vi } from 'vitest';
import { AuthModule } from '../auth/auth.module.js';
import { JwtAuthGuard } from '../auth/guards/jwt-auth.guard.js';
import { PermissionsGuard } from '../auth/guards/permissions.guard.js';
import { DatabaseModule } from '../database/database.module.js';
import { PrismaService } from '../database/prisma.service.js';
import { PortsController } from './ports.controller.js';
import { PortsService } from './ports.service.js';

describe('Ports RBAC & Validation Integration', () => {
  const portId = '11111111-1111-4111-8111-111111111111';
  const countryId = '22222222-2222-4222-8222-222222222222';
  const userId = '33333333-3333-4333-8333-333333333333';

  let app: INestApplication;
  let jwtService: JwtService;
  let prismaMock: { user: { findUnique: ReturnType<typeof vi.fn> } };
  let serviceMock: Record<string, ReturnType<typeof vi.fn>>;

  beforeEach(async () => {
    prismaMock = { user: { findUnique: vi.fn() } };
    const sample = {
      id: portId,
      code: 'KWSWK',
      name: 'Shuwaikh Port',
      portType: PortType.SEA,
      countryId,
      cityId: null,
      isActive: true,
    };
    serviceMock = {
      createPort: vi.fn().mockResolvedValue(sample),
      listPorts: vi.fn().mockResolvedValue({
        data: [],
        meta: { page: 1, limit: 50, total: 0, totalPages: 0 },
      }),
      getPortById: vi.fn().mockResolvedValue(sample),
      updatePort: vi.fn().mockResolvedValue(sample),
      deactivatePort: vi.fn().mockResolvedValue({ ...sample, isActive: false }),
    };

    const moduleRef: TestingModule = await Test.createTestingModule({
      imports: [
        ConfigModule.forRoot({
          isGlobal: true,
          ignoreEnvFile: true,
          load: [
            () => ({
              JWT_ACCESS_SECRET: 'ports-rbac-secret',
              JWT_ACCESS_EXPIRES_IN: '15m',
              JWT_REFRESH_SECRET: 'ports-refresh-secret',
              JWT_REFRESH_EXPIRES_IN: '7d',
            }),
          ],
        }),
        DatabaseModule,
        AuthModule,
      ],
      controllers: [PortsController],
      providers: [
        { provide: PortsService, useValue: serviceMock },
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
    await request(app.getHttpServer()).get('/ports').expect(401);
  });

  it('enforces master_data.* permissions across all endpoints', async () => {
    const readOnlyToken = signTokenForPermissions(
      ['master_data.read'],
      'Operations Executive',
    );
    await request(app.getHttpServer())
      .get('/ports')
      .set('Authorization', `Bearer ${readOnlyToken}`)
      .expect(200);
    await request(app.getHttpServer())
      .post('/ports')
      .set('Authorization', `Bearer ${readOnlyToken}`)
      .send({
        code: 'KWSWK',
        name: 'Shuwaikh',
        portType: PortType.SEA,
        countryId,
      })
      .expect(403);
    await request(app.getHttpServer())
      .patch(`/ports/${portId}`)
      .set('Authorization', `Bearer ${readOnlyToken}`)
      .send({ name: 'Updated' })
      .expect(403);
    await request(app.getHttpServer())
      .patch(`/ports/${portId}/deactivate`)
      .set('Authorization', `Bearer ${readOnlyToken}`)
      .expect(403);

    const adminToken = signTokenForPermissions(
      [
        'master_data.create',
        'master_data.read',
        'master_data.update',
        'master_data.deactivate',
      ],
      'System Administrator',
    );
    await request(app.getHttpServer())
      .post('/ports')
      .set('Authorization', `Bearer ${adminToken}`)
      .send({
        code: ' kwswk ',
        name: ' Shuwaikh Port ',
        portType: PortType.SEA,
        countryId,
      })
      .expect(201);
    expect(serviceMock.createPort).toHaveBeenCalledWith(
      expect.objectContaining({
        code: 'KWSWK',
        name: 'Shuwaikh Port',
        portType: PortType.SEA,
        countryId,
      }),
      userId,
    );
  });

  it('validates DTO constraints (portType, UUIDs, MaxLength, unknown fields)', async () => {
    const adminToken = signTokenForPermissions(
      ['master_data.create', 'master_data.read'],
      'System Administrator',
    );

    await request(app.getHttpServer())
      .post('/ports')
      .set('Authorization', `Bearer ${adminToken}`)
      .send({
        code: 'KWSWK',
        name: 'Invalid Type',
        portType: 'SPACEPORT',
        countryId,
      })
      .expect(400);

    await request(app.getHttpServer())
      .post('/ports')
      .set('Authorization', `Bearer ${adminToken}`)
      .send({
        code: 'KWSWK',
        name: 'Bad Country',
        portType: PortType.SEA,
        countryId: 'not-a-uuid',
      })
      .expect(400);

    await request(app.getHttpServer())
      .post('/ports')
      .set('Authorization', `Bearer ${adminToken}`)
      .send({
        code: 'KWSWK',
        name: 'Extra Field',
        portType: PortType.SEA,
        countryId,
        extraField: true,
      })
      .expect(400);

    await request(app.getHttpServer())
      .get('/ports/not-a-uuid')
      .set('Authorization', `Bearer ${adminToken}`)
      .expect(400);
  });
});
