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
import { LedgerController } from './ledger.controller.js';
import { LedgerService } from './ledger.service.js';

describe('Ledger RBAC & Validation Integration', () => {
  const userId = '11111111-1111-4111-8111-111111111111';
  const accountId = '22222222-2222-4222-8222-222222222222';

  let app: INestApplication;
  let jwtService: JwtService;
  let prismaMock: { user: { findUnique: ReturnType<typeof vi.fn> } };
  let serviceMock: Record<string, ReturnType<typeof vi.fn>>;

  beforeEach(async () => {
    prismaMock = {
      user: { findUnique: vi.fn() },
    };
    serviceMock = {
      getGeneralLedger: vi.fn().mockResolvedValue({ rows: [] }),
      getTrialBalance: vi.fn().mockResolvedValue({ rows: [] }),
      getAccountActivity: vi.fn().mockResolvedValue({ transactionCount: 0 }),
    };

    const moduleRef: TestingModule = await Test.createTestingModule({
      imports: [
        ConfigModule.forRoot({
          isGlobal: true,
          ignoreEnvFile: true,
          load: [
            () => ({
              JWT_ACCESS_SECRET: 'ledger-rbac-secret',
              JWT_ACCESS_EXPIRES_IN: '15m',
              JWT_REFRESH_SECRET: 'ledger-refresh-secret',
              JWT_REFRESH_EXPIRES_IN: '7d',
            }),
          ],
        }),
        DatabaseModule,
        AuthModule,
      ],
      controllers: [LedgerController],
      providers: [
        { provide: LedgerService, useValue: serviceMock },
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
      name: 'Ledger Tester',
      email: 'ledger@example.com',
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
    return jwtService.sign({ sub: userId, email: 'ledger@example.com' });
  }

  it('rejects unauthenticated requests with 401 on all ledger endpoints', async () => {
    await request(app.getHttpServer())
      .get(`/ledger/general-ledger?accountId=${accountId}`)
      .expect(401);
    await request(app.getHttpServer()).get('/ledger/trial-balance').expect(401);
    await request(app.getHttpServer())
      .get(`/ledger/accounts/${accountId}/activity`)
      .expect(401);
  });

  it('denies users without ledger.read (including System Administrator / reports.read / journals.read) with 403', async () => {
    const noLedgerToken = signTokenForPermissions([
      'users.create',
      'roles.read',
      'journals.read',
      'reports.read',
    ]);

    await request(app.getHttpServer())
      .get(`/ledger/general-ledger?accountId=${accountId}`)
      .set('Authorization', `Bearer ${noLedgerToken}`)
      .expect(403);
    await request(app.getHttpServer())
      .get('/ledger/trial-balance')
      .set('Authorization', `Bearer ${noLedgerToken}`)
      .expect(403);
    await request(app.getHttpServer())
      .get(`/ledger/accounts/${accountId}/activity`)
      .set('Authorization', `Bearer ${noLedgerToken}`)
      .expect(403);
  });

  it('allows users with ledger.read and enforces query/param validation with 400', async () => {
    const ledgerToken = signTokenForPermissions(['ledger.read']);

    await request(app.getHttpServer())
      .get(`/ledger/general-ledger?accountId=${accountId}`)
      .set('Authorization', `Bearer ${ledgerToken}`)
      .expect(200);
    await request(app.getHttpServer())
      .get('/ledger/trial-balance?includeZeroBalances=true')
      .set('Authorization', `Bearer ${ledgerToken}`)
      .expect(200);
    await request(app.getHttpServer())
      .get(`/ledger/accounts/${accountId}/activity`)
      .set('Authorization', `Bearer ${ledgerToken}`)
      .expect(200);

    await request(app.getHttpServer())
      .get('/ledger/general-ledger')
      .set('Authorization', `Bearer ${ledgerToken}`)
      .expect(400);
    await request(app.getHttpServer())
      .get('/ledger/accounts/not-a-uuid/activity')
      .set('Authorization', `Bearer ${ledgerToken}`)
      .expect(400);
  });
});
