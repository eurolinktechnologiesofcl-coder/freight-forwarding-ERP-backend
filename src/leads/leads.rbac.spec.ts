import { ValidationPipe, type INestApplication } from '@nestjs/common';
import { ConfigModule } from '@nestjs/config';
import { APP_GUARD } from '@nestjs/core';
import { JwtService } from '@nestjs/jwt';
import { Test, type TestingModule } from '@nestjs/testing';
import { TransportMode } from '@prisma/client';
import request from 'supertest';
import { vi } from 'vitest';
import { AuthModule } from '../auth/auth.module.js';
import { JwtAuthGuard } from '../auth/guards/jwt-auth.guard.js';
import { PermissionsGuard } from '../auth/guards/permissions.guard.js';
import { DatabaseModule } from '../database/database.module.js';
import { PrismaService } from '../database/prisma.service.js';
import { LeadsController } from './leads.controller.js';
import { LeadsService } from './leads.service.js';

describe('Leads RBAC & Validation Integration', () => {
  const userId = '11111111-1111-4111-8111-111111111111';
  const leadId = '22222222-2222-4222-8222-222222222222';
  const countryId = '33333333-3333-4333-8333-333333333333';
  const logId = '44444444-4444-4444-8444-444444444444';

  let app: INestApplication;
  let jwtService: JwtService;
  let prismaMock: { user: { findUnique: ReturnType<typeof vi.fn> } };
  let serviceMock: Record<string, ReturnType<typeof vi.fn>>;

  beforeEach(async () => {
    prismaMock = { user: { findUnique: vi.fn() } };
    serviceMock = {
      createLead: vi.fn().mockResolvedValue({ id: leadId }),
      listLeads: vi.fn().mockResolvedValue({
        data: [],
        meta: { page: 1, limit: 50, total: 0, totalPages: 0 },
      }),
      getLeadById: vi.fn().mockResolvedValue({ id: leadId }),
      updateLead: vi.fn().mockResolvedValue({ id: leadId }),
      assignLead: vi.fn().mockResolvedValue({ id: leadId }),
      archiveLead: vi.fn().mockResolvedValue({ id: leadId, status: 'ARCHIVED' }),
      getMatchingAgents: vi.fn().mockResolvedValue([]),
      listEmailLogs: vi.fn().mockResolvedValue({ data: [], staleQueuedLogIds: [] }),
      retryEmailLog: vi.fn().mockResolvedValue({ id: logId }),
      convertToEnquiry: vi.fn().mockResolvedValue({ id: 'enq-1' }),
    };

    const moduleRef: TestingModule = await Test.createTestingModule({
      imports: [
        ConfigModule.forRoot({
          isGlobal: true,
          ignoreEnvFile: true,
          load: [
            () => ({
              JWT_ACCESS_SECRET: 'leads-rbac-secret',
              JWT_ACCESS_EXPIRES_IN: '15m',
              JWT_REFRESH_SECRET: 'leads-refresh-secret',
              JWT_REFRESH_EXPIRES_IN: '7d',
            }),
          ],
        }),
        DatabaseModule,
        AuthModule,
      ],
      controllers: [LeadsController],
      providers: [
        { provide: LeadsService, useValue: serviceMock },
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
      name: 'Lead Test User',
      email: 'lead@erp.local',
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
    return jwtService.sign({ sub: userId, email: 'lead@erp.local' });
  }

  it('rejects unauthenticated requests with 401 across all 10 endpoints', async () => {
    await request(app.getHttpServer())
      .post('/leads')
      .send({
        customerName: 'C1',
        origin: 'A',
        destination: 'B',
        mode: TransportMode.SEA,
        countryId,
      })
      .expect(401);
    await request(app.getHttpServer()).get('/leads').expect(401);
    await request(app.getHttpServer()).get(`/leads/${leadId}`).expect(401);
    await request(app.getHttpServer())
      .patch(`/leads/${leadId}`)
      .send({ origin: 'X' })
      .expect(401);
    await request(app.getHttpServer())
      .patch(`/leads/${leadId}/assign`)
      .send({ assignedToId: null })
      .expect(401);
    await request(app.getHttpServer())
      .patch(`/leads/${leadId}/archive`)
      .expect(401);
    await request(app.getHttpServer())
      .get(`/leads/${leadId}/matching-agents`)
      .expect(401);
    await request(app.getHttpServer())
      .get(`/leads/${leadId}/email-logs`)
      .expect(401);
    await request(app.getHttpServer())
      .post(`/leads/${leadId}/email-logs/${logId}/retry`)
      .expect(401);
    await request(app.getHttpServer())
      .post(`/leads/${leadId}/convert`)
      .send({ enquiryNo: 'ENQ-1' })
      .expect(401);
  });

  it('enforces leads.* permissions independently', async () => {
    const readToken = signTokenForPermissions(['leads.read']);
    await request(app.getHttpServer())
      .get('/leads')
      .set('Authorization', `Bearer ${readToken}`)
      .expect(200);
    await request(app.getHttpServer())
      .get(`/leads/${leadId}/matching-agents`)
      .set('Authorization', `Bearer ${readToken}`)
      .expect(200);
    await request(app.getHttpServer())
      .patch(`/leads/${leadId}/assign`)
      .set('Authorization', `Bearer ${readToken}`)
      .send({ assignedToId: null })
      .expect(403);
    await request(app.getHttpServer())
      .post(`/leads/${leadId}/convert`)
      .set('Authorization', `Bearer ${readToken}`)
      .send({ enquiryNo: 'ENQ-1' })
      .expect(403);

    const assignToken = signTokenForPermissions(['leads.assign']);
    await request(app.getHttpServer())
      .patch(`/leads/${leadId}/assign`)
      .set('Authorization', `Bearer ${assignToken}`)
      .send({ assignedToId: null })
      .expect(200);
    await request(app.getHttpServer())
      .patch(`/leads/${leadId}/archive`)
      .set('Authorization', `Bearer ${assignToken}`)
      .expect(403);

    const convertToken = signTokenForPermissions(['leads.convert']);
    await request(app.getHttpServer())
      .post(`/leads/${leadId}/convert`)
      .set('Authorization', `Bearer ${convertToken}`)
      .send({ enquiryNo: 'ENQ-1' })
      .expect(201);
  });

  it('rejects status on PATCH, missing enquiryNo on convert, and unknown fields with 400', async () => {
    const adminToken = signTokenForPermissions([
      'leads.update',
      'leads.convert',
    ]);

    await request(app.getHttpServer())
      .patch(`/leads/${leadId}`)
      .set('Authorization', `Bearer ${adminToken}`)
      .send({ status: 'CONVERTED' })
      .expect(400);

    await request(app.getHttpServer())
      .post(`/leads/${leadId}/convert`)
      .set('Authorization', `Bearer ${adminToken}`)
      .send({})
      .expect(400);

    expect(serviceMock.updateLead).not.toHaveBeenCalled();
    expect(serviceMock.convertToEnquiry).not.toHaveBeenCalled();
  });
});
