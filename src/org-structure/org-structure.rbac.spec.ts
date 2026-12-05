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
  BranchesController,
  DepartmentsController,
  DesignationsController,
} from './org-structure.controller.js';
import { OrgStructureService } from './org-structure.service.js';

describe('OrgStructure RBAC & Validation Integration', () => {
  const branchId = '11111111-1111-4111-8111-111111111111';
  const deptId = '22222222-2222-4222-8222-222222222222';
  const desigId = '33333333-3333-4333-8333-333333333333';
  const userId = '44444444-4444-4444-8444-444444444444';

  let app: INestApplication;
  let jwtService: JwtService;
  let prismaMock: { user: { findUnique: ReturnType<typeof vi.fn> } };
  let serviceMock: Record<string, ReturnType<typeof vi.fn>>;

  beforeEach(async () => {
    prismaMock = { user: { findUnique: vi.fn() } };
    const emptyPage = {
      data: [],
      meta: { page: 1, limit: 50, total: 0, totalPages: 0 },
    };
    serviceMock = {
      createBranch: vi.fn().mockResolvedValue({ id: branchId, code: 'BR-1', name: 'Branch 1' }),
      listBranches: vi.fn().mockResolvedValue(emptyPage),
      getBranchById: vi.fn().mockResolvedValue({ id: branchId, code: 'BR-1', name: 'Branch 1' }),
      updateBranch: vi.fn().mockResolvedValue({ id: branchId, code: 'BR-1', name: 'Branch 1' }),
      deactivateBranch: vi.fn().mockResolvedValue({ id: branchId, isActive: false }),
      createDepartment: vi.fn().mockResolvedValue({ id: deptId, code: 'OPS', name: 'Operations' }),
      listDepartments: vi.fn().mockResolvedValue(emptyPage),
      getDepartmentById: vi.fn().mockResolvedValue({ id: deptId, code: 'OPS', name: 'Operations' }),
      updateDepartment: vi.fn().mockResolvedValue({ id: deptId, code: 'OPS', name: 'Operations' }),
      deactivateDepartment: vi.fn().mockResolvedValue({ id: deptId, isActive: false }),
      createDesignation: vi.fn().mockResolvedValue({ id: desigId, code: 'MGR', name: 'Manager' }),
      listDesignations: vi.fn().mockResolvedValue(emptyPage),
      getDesignationById: vi.fn().mockResolvedValue({ id: desigId, code: 'MGR', name: 'Manager' }),
      updateDesignation: vi.fn().mockResolvedValue({ id: desigId, code: 'MGR', name: 'Manager' }),
      deactivateDesignation: vi.fn().mockResolvedValue({ id: desigId, isActive: false }),
    };

    const moduleRef: TestingModule = await Test.createTestingModule({
      imports: [
        ConfigModule.forRoot({
          isGlobal: true,
          ignoreEnvFile: true,
          load: [
            () => ({
              JWT_ACCESS_SECRET: 'org-rbac-secret',
              JWT_ACCESS_EXPIRES_IN: '15m',
              JWT_REFRESH_SECRET: 'org-refresh-secret',
              JWT_REFRESH_EXPIRES_IN: '7d',
            }),
          ],
        }),
        DatabaseModule,
        AuthModule,
      ],
      controllers: [
        BranchesController,
        DepartmentsController,
        DesignationsController,
      ],
      providers: [
        { provide: OrgStructureService, useValue: serviceMock },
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
      name: 'Org User',
      email: 'org@example.com',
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
    return jwtService.sign({ sub: userId, email: 'org@example.com', roles });
  }

  it('rejects unauthenticated requests with 401 on all 15 org-structure endpoints', async () => {
    const server = app.getHttpServer();

    await request(server).post('/branches').send({ code: 'BR', name: 'Branch' }).expect(401);
    await request(server).get('/branches').expect(401);
    await request(server).get(`/branches/${branchId}`).expect(401);
    await request(server).patch(`/branches/${branchId}`).send({ name: 'Branch' }).expect(401);
    await request(server).patch(`/branches/${branchId}/deactivate`).expect(401);

    await request(server).post('/departments').send({ code: 'OPS', name: 'Ops' }).expect(401);
    await request(server).get('/departments').expect(401);
    await request(server).get(`/departments/${deptId}`).expect(401);
    await request(server).patch(`/departments/${deptId}`).send({ name: 'Ops' }).expect(401);
    await request(server).patch(`/departments/${deptId}/deactivate`).expect(401);

    await request(server).post('/designations').send({ code: 'MGR', name: 'Mgr' }).expect(401);
    await request(server).get('/designations').expect(401);
    await request(server).get(`/designations/${desigId}`).expect(401);
    await request(server).patch(`/designations/${desigId}`).send({ name: 'Mgr' }).expect(401);
    await request(server).patch(`/designations/${desigId}/deactivate`).expect(401);
  });

  it('enforces independent read/write permissions and rejects wildcard bypasses with 403', async () => {
    const server = app.getHttpServer();

    const wildcardToken = signUserWithPermissions(['*', 'master_data.*']);
    await request(server)
      .get('/branches')
      .set('Authorization', `Bearer ${wildcardToken}`)
      .expect(403);

    const readOnlyToken = signUserWithPermissions(['master_data.read'], ['Operations Executive']);
    await request(server).get('/branches').set('Authorization', `Bearer ${readOnlyToken}`).expect(200);
    await request(server).get(`/branches/${branchId}`).set('Authorization', `Bearer ${readOnlyToken}`).expect(200);
    await request(server).get('/departments').set('Authorization', `Bearer ${readOnlyToken}`).expect(200);
    await request(server).get('/designations').set('Authorization', `Bearer ${readOnlyToken}`).expect(200);

    await request(server)
      .post('/branches')
      .set('Authorization', `Bearer ${readOnlyToken}`)
      .send({ code: 'BR', name: 'Branch' })
      .expect(403);
    await request(server)
      .patch(`/departments/${deptId}`)
      .set('Authorization', `Bearer ${readOnlyToken}`)
      .send({ name: 'Updated' })
      .expect(403);
    await request(server)
      .patch(`/designations/${desigId}/deactivate`)
      .set('Authorization', `Bearer ${readOnlyToken}`)
      .expect(403);
  });

  it('allows System Administrator operations and rejects invalid DTOs and UUIDs with 400', async () => {
    const server = app.getHttpServer();
    const token = signUserWithPermissions([
      'master_data.create',
      'master_data.read',
      'master_data.update',
      'master_data.deactivate',
    ]);

    await request(server)
      .post('/branches')
      .set('Authorization', `Bearer ${token}`)
      .send({ code: 'BR-1', name: 'Branch 1', email: 'br@example.com' })
      .expect(201);
    await request(server)
      .patch(`/branches/${branchId}`)
      .set('Authorization', `Bearer ${token}`)
      .send({ address: null })
      .expect(200);
    await request(server)
      .patch(`/branches/${branchId}/deactivate`)
      .set('Authorization', `Bearer ${token}`)
      .expect(200);

    await request(server)
      .post('/departments')
      .set('Authorization', `Bearer ${token}`)
      .send({ code: 'OPS', name: 'Operations' })
      .expect(201);
    await request(server)
      .patch(`/departments/${deptId}/deactivate`)
      .set('Authorization', `Bearer ${token}`)
      .expect(200);

    await request(server)
      .post('/designations')
      .set('Authorization', `Bearer ${token}`)
      .send({ code: 'MGR', name: 'Manager' })
      .expect(201);
    await request(server)
      .patch(`/designations/${desigId}/deactivate`)
      .set('Authorization', `Bearer ${token}`)
      .expect(200);

    // Invalid DTOs & UUIDs
    await request(server)
      .post('/branches')
      .set('Authorization', `Bearer ${token}`)
      .send({ code: 'BR-1', name: 'Bad Email', email: 'not-an-email' })
      .expect(400);
    await request(server)
      .post('/branches')
      .set('Authorization', `Bearer ${token}`)
      .send({ code: 'BR-1', name: 'Bad Country', countryId: 'not-a-uuid' })
      .expect(400);
    await request(server)
      .patch(`/branches/${branchId}`)
      .set('Authorization', `Bearer ${token}`)
      .send({ isActive: false })
      .expect(400);
    await request(server)
      .post('/departments')
      .set('Authorization', `Bearer ${token}`)
      .send({ code: 'A'.repeat(31), name: 'Too Long Code' })
      .expect(400);
    await request(server)
      .get('/designations/not-a-uuid')
      .set('Authorization', `Bearer ${token}`)
      .expect(400);
  });
});
