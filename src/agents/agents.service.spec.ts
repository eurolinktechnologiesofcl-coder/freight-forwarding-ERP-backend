import {
  ConflictException,
  UnprocessableEntityException,
} from '@nestjs/common';
import { vi } from 'vitest';
import { PrismaService } from '../database/prisma.service.js';
import { AgentsService } from './agents.service.js';

describe('AgentsService', () => {
  const actorId = '11111111-1111-4111-8111-111111111111';
  const agentId = '22222222-2222-4222-8222-222222222222';
  const emailId = '33333333-3333-4333-8333-333333333333';
  const countryId = '44444444-4444-4444-8444-444444444444';
  const stateId = '55555555-5555-4555-8555-555555555555';
  const cityId = '66666666-6666-4666-8666-666666666666';
  const coverageId = '77777777-7777-4777-8777-777777777777';

  let txMock: {
    $executeRaw: ReturnType<typeof vi.fn>;
    $queryRaw: ReturnType<typeof vi.fn>;
    agent: {
      findUnique: ReturnType<typeof vi.fn>;
      findUniqueOrThrow: ReturnType<typeof vi.fn>;
      create: ReturnType<typeof vi.fn>;
      update: ReturnType<typeof vi.fn>;
    };
    agentEmail: {
      findUniqueOrThrow: ReturnType<typeof vi.fn>;
      create: ReturnType<typeof vi.fn>;
      update: ReturnType<typeof vi.fn>;
      updateMany: ReturnType<typeof vi.fn>;
    };
    agentCoverage: {
      findFirst: ReturnType<typeof vi.fn>;
      findUniqueOrThrow: ReturnType<typeof vi.fn>;
      create: ReturnType<typeof vi.fn>;
      update: ReturnType<typeof vi.fn>;
    };
    vendorRateRequestRecipient: { count: ReturnType<typeof vi.fn> };
    auditLog: { create: ReturnType<typeof vi.fn> };
  };

  let prismaMock: {
    $transaction: ReturnType<typeof vi.fn>;
    agent: {
      findMany: ReturnType<typeof vi.fn>;
      count: ReturnType<typeof vi.fn>;
      findUnique: ReturnType<typeof vi.fn>;
    };
  };

  let service: AgentsService;

  beforeEach(() => {
    txMock = {
      $executeRaw: vi.fn().mockResolvedValue(1),
      $queryRaw: vi.fn().mockResolvedValue([]),
      agent: {
        findUnique: vi.fn().mockResolvedValue(null),
        findUniqueOrThrow: vi.fn(),
        create: vi.fn(),
        update: vi.fn(),
      },
      agentEmail: {
        findUniqueOrThrow: vi.fn(),
        create: vi.fn(),
        update: vi.fn(),
        updateMany: vi.fn(),
      },
      agentCoverage: {
        findFirst: vi.fn().mockResolvedValue(null),
        findUniqueOrThrow: vi.fn(),
        create: vi.fn(),
        update: vi.fn(),
      },
      vendorRateRequestRecipient: { count: vi.fn().mockResolvedValue(0) },
      auditLog: { create: vi.fn().mockResolvedValue({}) },
    };

    prismaMock = {
      $transaction: vi.fn(
        async (fn: (tx: typeof txMock) => Promise<unknown>) => fn(txMock),
      ),
      agent: {
        findMany: vi.fn().mockResolvedValue([]),
        count: vi.fn().mockResolvedValue(0),
        findUnique: vi.fn().mockResolvedValue(null),
      },
    };

    service = new AgentsService(prismaMock as unknown as PrismaService);
  });

  it('normalizes agent code, creates agent, and writes AGENTS AuditLog', async () => {
    txMock.agent.create.mockResolvedValue({
      id: agentId,
      code: 'AGT-001',
      name: 'Kuwait Partner',
      companyName: 'Partner Co',
      contactPerson: 'Sami',
      phone: '+965-9999',
      notes: null,
      isActive: true,
    });

    const created = await service.createAgent(
      {
        code: ' agt-001 ',
        name: ' Kuwait Partner ',
        companyName: 'Partner Co',
        contactPerson: 'Sami',
        phone: '+965-9999',
      },
      actorId,
    );

    expect(created.code).toBe('AGT-001');
    expect(txMock.auditLog.create).toHaveBeenCalledWith(
      expect.objectContaining({
        data: expect.objectContaining({
          module: 'AGENTS',
          action: 'AGENT_CREATED',
        }),
      }),
    );
  });

  it('normalizes email lowercase, enforces case-insensitive uniqueness, and clears other primaries', async () => {
    txMock.$queryRaw
      .mockResolvedValueOnce([{ id: agentId, is_active: true }])
      .mockResolvedValueOnce([
        {
          id: 'e-old',
          agent_id: agentId,
          email: 'old@agent.test',
          is_primary: true,
          is_active: true,
        },
      ]);
    txMock.agentEmail.create.mockResolvedValueOnce({
      id: emailId,
      agentId,
      email: 'new@agent.test',
      isPrimary: true,
      isActive: true,
    });

    const res = await service.addAgentEmail(
      agentId,
      { email: ' NEW@Agent.TEST ', isPrimary: true },
      actorId,
    );
    expect(res.email).toBe('new@agent.test');
    expect(txMock.agentEmail.updateMany).toHaveBeenCalledWith(
      expect.objectContaining({
        where: { agentId, id: { in: ['e-old'] } },
        data: { isPrimary: false },
      }),
    );

    // Duplicate case-insensitive rejected
    txMock.$queryRaw
      .mockResolvedValueOnce([{ id: agentId, is_active: true }])
      .mockResolvedValueOnce([
        {
          id: emailId,
          agent_id: agentId,
          email: 'new@agent.test',
          is_primary: true,
          is_active: true,
        },
      ]);
    await expect(
      service.addAgentEmail(agentId, { email: 'NEW@AGENT.TEST' }, actorId),
    ).rejects.toThrow(ConflictException);
  });

  it('validates coverage geography hierarchy and prevents duplicate active coverage', async () => {
    // State belongs to wrong country
    txMock.$queryRaw
      .mockResolvedValueOnce([{ id: countryId, is_active: true }])
      .mockResolvedValueOnce([
        {
          id: stateId,
          country_id: '99999999-9999-4999-8999-999999999999',
          is_active: true,
        },
      ]);
    await expect(
      service.addAgentCoverage(agentId, { countryId, stateId }, actorId),
    ).rejects.toThrow(UnprocessableEntityException);

    // Duplicate active coverage
    txMock.$queryRaw
      .mockResolvedValueOnce([{ id: countryId, is_active: true }])
      .mockResolvedValueOnce([
        { id: stateId, country_id: countryId, is_active: true },
      ])
      .mockResolvedValueOnce([
        {
          id: cityId,
          state_id: stateId,
          country_id: countryId,
          is_active: true,
        },
      ])
      .mockResolvedValueOnce([{ id: agentId, is_active: true }])
      .mockResolvedValueOnce([
        {
          id: coverageId,
          agent_id: agentId,
          country_id: countryId,
          state_id: stateId,
          city_id: cityId,
          is_active: true,
          updated_at: new Date(),
        },
      ]);

    await expect(
      service.addAgentCoverage(
        agentId,
        { countryId, stateId, cityId },
        actorId,
      ),
    ).rejects.toThrow(ConflictException);
  });

  it('blocks deactivation on open VendorRateRequest and supports activateAgent', async () => {
    txMock.$queryRaw.mockResolvedValueOnce([{ id: agentId, is_active: true }]);
    txMock.vendorRateRequestRecipient.count.mockResolvedValueOnce(1);

    await expect(service.deactivateAgent(agentId, actorId)).rejects.toThrow(
      ConflictException,
    );

    txMock.$queryRaw.mockResolvedValueOnce([{ id: agentId, is_active: false }]);
    txMock.agent.update.mockResolvedValueOnce({ id: agentId, isActive: true });
    const activated = await service.activateAgent(agentId, actorId);
    expect(activated.isActive).toBe(true);
    expect(txMock.auditLog.create).toHaveBeenCalledWith(
      expect.objectContaining({
        data: expect.objectContaining({
          module: 'AGENTS',
          action: 'AGENT_ACTIVATED',
        }),
      }),
    );
  });
});
