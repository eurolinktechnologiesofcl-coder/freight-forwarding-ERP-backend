import type { INestApplication } from '@nestjs/common';
import { ConfigModule } from '@nestjs/config';
import { JwtService } from '@nestjs/jwt';
import { Test, TestingModule } from '@nestjs/testing';
import request from 'supertest';
import { vi } from 'vitest';
import { DatabaseModule } from '../database/database.module.js';
import { PrismaService } from '../database/prisma.service.js';
import { AuthModule } from './auth.module.js';

describe('AuthController (GET /auth/me)', () => {
  let app: INestApplication;
  let jwtService: JwtService;
  let prismaService: {
    user: {
      findUnique: ReturnType<typeof vi.fn>;
    };
  };

  beforeEach(async () => {
    prismaService = {
      user: {
        findUnique: vi.fn(),
      },
    };

    const moduleRef: TestingModule = await Test.createTestingModule({
      imports: [
        ConfigModule.forRoot({
          isGlobal: true,
          ignoreEnvFile: true,
          load: [
            () => ({
              JWT_ACCESS_SECRET: 'unit-test-jwt-secret',
              JWT_ACCESS_EXPIRES_IN: '15m',
              JWT_REFRESH_SECRET: 'unit-test-refresh-secret',
              JWT_REFRESH_EXPIRES_IN: '7d',
            }),
          ],
        }),
        DatabaseModule,
        AuthModule,
      ],
    })
      .overrideProvider(PrismaService)
      .useValue(prismaService)
      .compile();

    app = moduleRef.createNestApplication();
    await app.init();
    jwtService = moduleRef.get(JwtService);
  });

  afterEach(async () => {
    await app?.close();
  });

  it('returns 401 when no token is provided', async () => {
    await request(app.getHttpServer()).get('/auth/me').expect(401);
  });

  it('returns 401 when token is invalid', async () => {
    await request(app.getHttpServer())
      .get('/auth/me')
      .set('Authorization', 'Bearer invalid.jwt.token')
      .expect(401);
  });

  it('returns 401 when token is expired', async () => {
    const expiredToken = await jwtService.signAsync(
      {
        sub: 'user-uuid-1',
        email: 'alice@example.com',
        roles: ['Operations Executive'],
      },
      { expiresIn: -10 },
    );

    await request(app.getHttpServer())
      .get('/auth/me')
      .set('Authorization', `Bearer ${expiredToken}`)
      .expect(401);
  });

  it('returns 401 when user is inactive', async () => {
    prismaService.user.findUnique.mockResolvedValue({
      id: 'user-uuid-2',
      name: 'Inactive User',
      email: 'inactive@example.com',
      isActive: false,
      userRoles: [],
    });

    const token = await jwtService.signAsync({
      sub: 'user-uuid-2',
      email: 'inactive@example.com',
      roles: [],
    });

    await request(app.getHttpServer())
      .get('/auth/me')
      .set('Authorization', `Bearer ${token}`)
      .expect(401);
  });

  it('returns 200 and safe user profile for a valid token', async () => {
    prismaService.user.findUnique.mockResolvedValue({
      id: 'user-uuid-1',
      name: 'Alice Forwarder',
      email: 'alice@example.com',
      isActive: true,
      userRoles: [{ role: { name: 'System Administrator' } }],
    });

    const token = await jwtService.signAsync({
      sub: 'user-uuid-1',
      email: 'alice@example.com',
      roles: ['System Administrator'],
    });

    const response = await request(app.getHttpServer())
      .get('/auth/me')
      .set('Authorization', `Bearer ${token}`)
      .expect(200);

    expect(response.body).toEqual({
      id: 'user-uuid-1',
      name: 'Alice Forwarder',
      email: 'alice@example.com',
      roles: ['System Administrator'],
      permissions: [],
    });
    expect(response.body.passwordHash).toBeUndefined();
  });
});
