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
  CitiesController,
  CountriesController,
  StatesController,
} from './geography.controller.js';
import { GeographyService } from './geography.service.js';

describe('Geography RBAC & Validation Integration', () => {
  const countryId = '11111111-1111-4111-8111-111111111111';
  const stateId = '22222222-2222-4222-8222-222222222222';
  const cityId = '33333333-3333-4333-8333-333333333333';
  const userId = '44444444-4444-4444-8444-444444444444';

  let app: INestApplication;
  let jwtService: JwtService;
  let prismaMock: { user: { findUnique: ReturnType<typeof vi.fn> } };
  let serviceMock: Record<string, ReturnType<typeof vi.fn>>;

  beforeEach(async () => {
    prismaMock = {
      user: { findUnique: vi.fn() },
    };
    const emptyPage = {
      data: [],
      meta: { page: 1, limit: 50, total: 0, totalPages: 0 },
    };
    serviceMock = {
      createCountry: vi.fn().mockResolvedValue({ id: countryId, code: 'KW', name: 'Kuwait' }),
      listCountries: vi.fn().mockResolvedValue(emptyPage),
      getCountryById: vi.fn().mockResolvedValue({ id: countryId, code: 'KW', name: 'Kuwait' }),
      updateCountry: vi.fn().mockResolvedValue({ id: countryId, code: 'KW', name: 'Kuwait' }),
      deactivateCountry: vi.fn().mockResolvedValue({ id: countryId, isActive: false }),
      createState: vi.fn().mockResolvedValue({ id: stateId, countryId, name: 'Farwaniya' }),
      listStates: vi.fn().mockResolvedValue(emptyPage),
      getStateById: vi.fn().mockResolvedValue({ id: stateId, countryId, name: 'Farwaniya' }),
      updateState: vi.fn().mockResolvedValue({ id: stateId, countryId, name: 'Farwaniya' }),
      deactivateState: vi.fn().mockResolvedValue({ id: stateId, isActive: false }),
      createCity: vi.fn().mockResolvedValue({ id: cityId, stateId, name: 'Kuwait City' }),
      listCities: vi.fn().mockResolvedValue(emptyPage),
      getCityById: vi.fn().mockResolvedValue({ id: cityId, stateId, name: 'Kuwait City' }),
      updateCity: vi.fn().mockResolvedValue({ id: cityId, stateId, name: 'Kuwait City' }),
      deactivateCity: vi.fn().mockResolvedValue({ id: cityId, isActive: false }),
    };

    const moduleRef: TestingModule = await Test.createTestingModule({
      imports: [
        ConfigModule.forRoot({
          isGlobal: true,
          ignoreEnvFile: true,
          load: [
            () => ({
              JWT_ACCESS_SECRET: 'geo-rbac-secret',
              JWT_ACCESS_EXPIRES_IN: '15m',
              JWT_REFRESH_SECRET: 'geo-refresh-secret',
              JWT_REFRESH_EXPIRES_IN: '7d',
            }),
          ],
        }),
        DatabaseModule,
        AuthModule,
      ],
      controllers: [CountriesController, StatesController, CitiesController],
      providers: [
        { provide: GeographyService, useValue: serviceMock },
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

  function signUserWithPermissions(
    permissions: string[],
    roles = ['System Administrator'],
  ): string {
    prismaMock.user.findUnique.mockResolvedValue({
      id: userId,
      name: 'Geo User',
      email: 'geo@example.com',
      isActive: true,
      userRoles: [
        {
          role: {
            name: roles[0],
            rolePermissions: permissions.map((name) => ({ permission: { name } })),
          },
        },
      ],
    });
    return jwtService.sign({ sub: userId, email: 'geo@example.com', roles });
  }

  it('rejects unauthenticated requests with 401 on all 15 geography endpoints', async () => {
    const server = app.getHttpServer();

    await request(server).post('/countries').send({ code: 'KW', name: 'Kuwait' }).expect(401);
    await request(server).get('/countries').expect(401);
    await request(server).get(`/countries/${countryId}`).expect(401);
    await request(server).patch(`/countries/${countryId}`).send({ name: 'Kuwait' }).expect(401);
    await request(server).patch(`/countries/${countryId}/deactivate`).expect(401);

    await request(server).post('/states').send({ countryId, name: 'Farwaniya' }).expect(401);
    await request(server).get('/states').expect(401);
    await request(server).get(`/states/${stateId}`).expect(401);
    await request(server).patch(`/states/${stateId}`).send({ name: 'Farwaniya' }).expect(401);
    await request(server).patch(`/states/${stateId}/deactivate`).expect(401);

    await request(server).post('/cities').send({ stateId, name: 'Kuwait City' }).expect(401);
    await request(server).get('/cities').expect(401);
    await request(server).get(`/cities/${cityId}`).expect(401);
    await request(server).patch(`/cities/${cityId}`).send({ name: 'Kuwait City' }).expect(401);
    await request(server).patch(`/cities/${cityId}/deactivate`).expect(401);
  });

  it('enforces independent read/write permissions and rejects wildcard bypasses with 403', async () => {
    const server = app.getHttpServer();

    const wildcardToken = signUserWithPermissions(['*', 'master_data.*']);
    await request(server)
      .get('/countries')
      .set('Authorization', `Bearer ${wildcardToken}`)
      .expect(403);

    const readOnlyToken = signUserWithPermissions(['master_data.read'], ['Operations Executive']);
    await request(server).get('/countries').set('Authorization', `Bearer ${readOnlyToken}`).expect(200);
    await request(server).get('/states').set('Authorization', `Bearer ${readOnlyToken}`).expect(200);
    await request(server).get('/cities').set('Authorization', `Bearer ${readOnlyToken}`).expect(200);

    await request(server)
      .post('/countries')
      .set('Authorization', `Bearer ${readOnlyToken}`)
      .send({ code: 'KW', name: 'Kuwait' })
      .expect(403);
    await request(server)
      .patch(`/states/${stateId}`)
      .set('Authorization', `Bearer ${readOnlyToken}`)
      .send({ name: 'Updated' })
      .expect(403);
    await request(server)
      .patch(`/cities/${cityId}/deactivate`)
      .set('Authorization', `Bearer ${readOnlyToken}`)
      .expect(403);
  });

  it('allows authorized calls and rejects invalid DTOs and UUIDs with 400', async () => {
    const server = app.getHttpServer();
    const token = signUserWithPermissions([
      'master_data.create',
      'master_data.read',
      'master_data.update',
      'master_data.deactivate',
    ]);

    await request(server)
      .post('/countries')
      .set('Authorization', `Bearer ${token}`)
      .send({ code: 'KW', name: 'Kuwait' })
      .expect(201);
    await request(server)
      .get(`/countries/${countryId}`)
      .set('Authorization', `Bearer ${token}`)
      .expect(200);
    await request(server)
      .patch(`/countries/${countryId}`)
      .set('Authorization', `Bearer ${token}`)
      .send({ name: 'State of Kuwait' })
      .expect(200);
    await request(server)
      .patch(`/countries/${countryId}/deactivate`)
      .set('Authorization', `Bearer ${token}`)
      .expect(200);

    await request(server)
      .post('/states')
      .set('Authorization', `Bearer ${token}`)
      .send({ countryId, name: 'Farwaniya' })
      .expect(201);
    await request(server)
      .post('/cities')
      .set('Authorization', `Bearer ${token}`)
      .send({ stateId, name: 'Kuwait City' })
      .expect(201);

    // Invalid DTOs & UUIDs
    await request(server)
      .post('/countries')
      .set('Authorization', `Bearer ${token}`)
      .send({ code: 'TOO_LONG_CODE_123', name: 'Kuwait' })
      .expect(400);
    await request(server)
      .post('/states')
      .set('Authorization', `Bearer ${token}`)
      .send({ countryId: 'not-a-uuid', name: 'Farwaniya' })
      .expect(400);
    await request(server)
      .post('/cities')
      .set('Authorization', `Bearer ${token}`)
      .send({ stateId, name: '' })
      .expect(400);
    await request(server)
      .get('/cities/not-a-uuid')
      .set('Authorization', `Bearer ${token}`)
      .expect(400);
    await request(server)
      .patch(`/countries/${countryId}`)
      .set('Authorization', `Bearer ${token}`)
      .send({ isActive: false })
      .expect(400);
  });
});
