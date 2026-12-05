import { ValidationPipe, type INestApplication } from '@nestjs/common';
import { ConfigModule } from '@nestjs/config';
import { APP_GUARD } from '@nestjs/core';
import { JwtService } from '@nestjs/jwt';
import { Test, type TestingModule } from '@nestjs/testing';
import { CarrierType } from '@prisma/client';
import request from 'supertest';
import { vi } from 'vitest';
import { AuthModule } from '../auth/auth.module.js';
import { JwtAuthGuard } from '../auth/guards/jwt-auth.guard.js';
import { PermissionsGuard } from '../auth/guards/permissions.guard.js';
import { DatabaseModule } from '../database/database.module.js';
import { PrismaService } from '../database/prisma.service.js';
import { CarriersController } from './carriers.controller.js';
import { CarriersService } from './carriers.service.js';

describe('Carriers RBAC & Validation Integration', () => {
  const carrierId = '11111111-1111-4111-8111-111111111111';
  const userId = '22222222-2222-4222-8222-222222222222';

  let app: INestApplication;
  let jwtService: JwtService;
  let prismaMock: { user: { findUnique: ReturnType<typeof vi.fn> } };
  let serviceMock: Record<string, ReturnType<typeof vi.fn>>;

  beforeEach(async () => {
    prismaMock = { user: { findUnique: vi.fn() } };
    const sample = {
      id: carrierId,
      code: 'MAERSK',
      name: 'Maersk Line',
      carrierType: CarrierType.OCEAN,
      isActive: true,
    };
    serviceMock = {
      createCarrier: vi.fn().mockResolvedValue(sample),
      listCarriers: vi.fn().mockResolvedValue({
        data: [],
        meta: { page: 1, limit: 50, total: 0, totalPages: 0 },
      }),
      getCarrierById: vi.fn().mockResolvedValue(sample),
      updateCarrier: vi.fn().mockResolvedValue(sample),
      deactivateCarrier: vi.fn().mockResolvedValue({ ...sample, isActive: false }),
    };

    const moduleRef: TestingModule = await Test.createTestingModule({
      imports: [
        ConfigModule.forRoot({
          isGlobal: true,
          ignoreEnvFile: true,
          load: [
            () => ({
              JWT_ACCESS_SECRET: 'carriers-rbac-secret',
              JWT_ACCESS_EXPIRES_IN: '15m',
              JWT_REFRESH_SECRET: 'carriers-refresh-secret',
              JWT_REFRESH_EXPIRES_IN: '7d',
            }),
          ],
        }),
        DatabaseModule,
        AuthModule,
      ],
      controllers: [CarriersController],
      providers: [
        { provide: CarriersService, useValue: serviceMock },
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
      name: 'Ops User',
      email: 'ops@erp.local',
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
    return jwtService.sign({ sub: userId, email: 'ops@erp.local' });
  }

  it('rejects unauthenticated requests with 401', async () => {
    await request(app.getHttpServer()).get('/carriers').expect(401);
  });

  it('enforces carriers.* permissions (System Admin read-only, Ops Exec full)', async () => {
    const sysAdminToken = signTokenForPermissions(['carriers.read'], 'System Administrator');
    await request(app.getHttpServer())
      .get('/carriers')
      .set('Authorization', `Bearer ${sysAdminToken}`)
      .expect(200);
    await request(app.getHttpServer())
      .post('/carriers')
      .set('Authorization', `Bearer ${sysAdminToken}`)
      .send({ code: 'MAERSK', name: 'Maersk', carrierType: CarrierType.OCEAN })
      .expect(403);

    const opsToken = signTokenForPermissions(
      ['carriers.create', 'carriers.read', 'carriers.update', 'carriers.deactivate'],
      'Operations Executive',
    );
    await request(app.getHttpServer())
      .post('/carriers')
      .set('Authorization', `Bearer ${opsToken}`)
      .send({
        code: ' maersk ',
        name: ' Maersk Line ',
        carrierType: CarrierType.OCEAN,
        contactEmail: ' ops@maersk.example ',
      })
      .expect(201);
    expect(serviceMock.createCarrier).toHaveBeenCalledWith(
      expect.objectContaining({
        code: 'MAERSK',
        name: 'Maersk Line',
        carrierType: CarrierType.OCEAN,
        contactEmail: 'ops@maersk.example',
      }),
      userId,
    );
  });

  it('validates carrierType enum and contactEmail format', async () => {
    const opsToken = signTokenForPermissions(['carriers.create'], 'Operations Executive');
    await request(app.getHttpServer())
      .post('/carriers')
      .set('Authorization', `Bearer ${opsToken}`)
      .send({ code: 'BAD', name: 'Bad Carrier', carrierType: 'SPACE' })
      .expect(400);

    await request(app.getHttpServer())
      .post('/carriers')
      .set('Authorization', `Bearer ${opsToken}`)
      .send({
        code: 'BAD',
        name: 'Bad Carrier',
        carrierType: CarrierType.AIR,
        contactEmail: 'not-an-email',
      })
      .expect(400);
  });
});
