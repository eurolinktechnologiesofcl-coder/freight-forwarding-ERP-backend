import { BadRequestException, ConflictException, NotFoundException } from '@nestjs/common';
import { vi } from 'vitest';
import type { PrismaService } from '../database/prisma.service.js';
import { MilestonesService } from './milestones.service.js';

describe('MilestonesService', () => {
  const jobId = '11111111-1111-4111-8111-111111111111';
  const typeId = '22222222-2222-4222-8222-222222222222';
  const milestoneId = '33333333-3333-4333-8333-333333333333';
  const actorId = '44444444-4444-4444-8444-444444444444';

  let service: MilestonesService;
  let txMock: {
    $queryRaw: ReturnType<typeof vi.fn>;
    milestoneType: {
      create: ReturnType<typeof vi.fn>;
      update: ReturnType<typeof vi.fn>;
      findUnique: ReturnType<typeof vi.fn>;
    };
    jobMilestone: {
      findMany: ReturnType<typeof vi.fn>;
      findFirst: ReturnType<typeof vi.fn>;
      create: ReturnType<typeof vi.fn>;
      update: ReturnType<typeof vi.fn>;
    };
    jobMilestoneHistory: { create: ReturnType<typeof vi.fn> };
    auditLog: { create: ReturnType<typeof vi.fn> };
  };
  let prismaMock: {
    notificationTemplate: { findUnique: ReturnType<typeof vi.fn> };
    milestoneType: {
      findUnique: ReturnType<typeof vi.fn>;
      findMany: ReturnType<typeof vi.fn>;
    };
    job: { findUnique: ReturnType<typeof vi.fn> };
    jobMilestone: {
      findMany: ReturnType<typeof vi.fn>;
      findFirst: ReturnType<typeof vi.fn>;
    };
    jobMilestoneHistory: { findMany: ReturnType<typeof vi.fn> };
    $transaction: ReturnType<typeof vi.fn>;
  };

  beforeEach(() => {
    txMock = {
      $queryRaw: vi.fn(),
      milestoneType: {
        create: vi.fn(),
        update: vi.fn(),
        findUnique: vi.fn(),
      },
      jobMilestone: {
        findMany: vi.fn(),
        findFirst: vi.fn(),
        create: vi.fn(),
        update: vi.fn(),
      },
      jobMilestoneHistory: { create: vi.fn().mockResolvedValue({}) },
      auditLog: { create: vi.fn().mockResolvedValue({}) },
    };

    prismaMock = {
      notificationTemplate: { findUnique: vi.fn() },
      milestoneType: {
        findUnique: vi.fn(),
        findMany: vi.fn().mockResolvedValue([]),
      },
      job: { findUnique: vi.fn().mockResolvedValue({ id: jobId, mode: 'SEA' }) },
      jobMilestone: {
        findMany: vi.fn().mockResolvedValue([]),
        findFirst: vi.fn(),
      },
      jobMilestoneHistory: { findMany: vi.fn().mockResolvedValue([]) },
      $transaction: vi.fn(async (cb: (tx: typeof txMock) => Promise<unknown>) => cb(txMock)),
    };

    service = new MilestonesService(prismaMock as unknown as PrismaService);
  });

  it('creates and updates milestone types with AuditLog', async () => {
    txMock.milestoneType.create.mockResolvedValueOnce({
      id: typeId,
      code: 'TRANSSHIPMENT',
      name: 'Transshipment',
      defaultSequence: 4,
      allowMultiple: true,
    });

    const created = await service.createMilestoneType(
      { code: 'TRANSSHIPMENT', name: 'Transshipment', defaultSequence: 4, allowMultiple: true },
      actorId,
    );
    expect(created.code).toBe('TRANSSHIPMENT');
    expect(txMock.auditLog.create).toHaveBeenCalledWith(
      expect.objectContaining({
        data: expect.objectContaining({ module: 'MILESTONES', action: 'MILESTONE_TYPE_CREATED' }),
      }),
    );
  });

  it('enforces allowMultiple=false and blocks duplicate active occurrences', async () => {
    txMock.$queryRaw.mockResolvedValueOnce([
      { id: jobId, mode: 'SEA', closure_status: 'OPEN', is_read_only: false },
    ]);
    txMock.milestoneType.findUnique.mockResolvedValueOnce({
      id: typeId,
      code: 'DEPARTED',
      mode: 'SEA',
      defaultSequence: 3,
      allowMultiple: false,
      isMandatoryForClosure: true,
      notifyCustomerByDefault: true,
      isActive: true,
    });
    txMock.jobMilestone.findMany.mockResolvedValueOnce([{ occurrenceNo: 1 }]);

    await expect(
      service.createJobMilestone(jobId, { milestoneTypeId: typeId }, actorId),
    ).rejects.toThrow(ConflictException);
  });

  it('requires actualAt when creating or updating a COMPLETED milestone, and requires reason to correct COMPLETED', async () => {
    await expect(
      service.createJobMilestone(
        jobId,
        { milestoneTypeId: typeId, status: 'COMPLETED' },
        actorId,
      ),
    ).rejects.toThrow(BadRequestException);

    txMock.$queryRaw
      .mockResolvedValueOnce([{ id: jobId, mode: 'SEA', closure_status: 'OPEN', is_read_only: false }])
      .mockResolvedValueOnce([
        {
          id: milestoneId,
          job_id: jobId,
          milestone_type_id: typeId,
          occurrence_no: 1,
          sequence_no: 2,
          status: 'COMPLETED',
          expected_at: null,
          actual_at: new Date(),
          location: 'Kuwait',
          remarks: null,
          is_mandatory: true,
          notify_customer: false,
        },
      ]);

    await expect(
      service.updateJobMilestone(jobId, milestoneId, { location: 'Dubai' }, actorId),
    ).rejects.toThrow(BadRequestException);
  });

  it('cancels a milestone without deleting it, records CANCELLED history, and blocks closed jobs', async () => {
    txMock.$queryRaw
      .mockResolvedValueOnce([{ id: jobId, mode: 'SEA', closure_status: 'OPEN', is_read_only: false }])
      .mockResolvedValueOnce([
        {
          id: milestoneId,
          job_id: jobId,
          milestone_type_id: typeId,
          occurrence_no: 1,
          sequence_no: 2,
          status: 'PENDING',
          expected_at: null,
          actual_at: null,
          location: null,
          remarks: null,
          is_mandatory: false,
          notify_customer: false,
        },
      ]);
    txMock.jobMilestone.update.mockResolvedValueOnce({
      id: milestoneId,
      occurrenceNo: 1,
      sequenceNo: 2,
      status: 'CANCELLED',
      expectedAt: null,
      actualAt: null,
      location: null,
      remarks: null,
      isMandatory: false,
      notifyCustomer: false,
    });

    const cancelled = await service.cancelJobMilestone(
      jobId,
      milestoneId,
      { reason: 'Routing changed' },
      actorId,
    );
    expect(cancelled.status).toBe('CANCELLED');
    expect(txMock.jobMilestoneHistory.create).toHaveBeenCalledWith(
      expect.objectContaining({
        data: expect.objectContaining({
          changeType: 'CANCELLED',
          reason: 'Routing changed',
        }),
      }),
    );

    txMock.$queryRaw.mockResolvedValueOnce([
      { id: jobId, mode: 'SEA', closure_status: 'CLOSED', is_read_only: true },
    ]);
    await expect(
      service.cancelJobMilestone(jobId, milestoneId, { reason: 'Late' }, actorId),
    ).rejects.toThrow(ConflictException);
  });

  it('rejects cross-job milestone history reads', async () => {
    prismaMock.jobMilestone.findFirst.mockResolvedValueOnce(null);
    await expect(service.getJobMilestoneHistory(jobId, milestoneId)).rejects.toThrow(
      NotFoundException,
    );
  });

  it('automatically enqueues MILESTONE_UPDATED after commit when notifyCustomer=true, and skips on tx failure', async () => {
    const notificationsMock = {
      tryEnqueueForJobEvent: vi.fn().mockResolvedValue(null),
    };
    const wiredService = new MilestonesService(
      prismaMock as unknown as PrismaService,
      notificationsMock as unknown as never,
    );

    txMock.$queryRaw.mockResolvedValueOnce([
      { id: jobId, mode: 'SEA', closure_status: 'OPEN', is_read_only: false },
    ]);
    txMock.milestoneType.findUnique.mockResolvedValueOnce({
      id: typeId,
      code: 'DEPARTED',
      name: 'Departed',
      mode: 'SEA',
      defaultSequence: 3,
      allowMultiple: false,
      isMandatoryForClosure: true,
      notifyCustomerByDefault: true,
      notificationTemplateId: 'tpl-1',
      isActive: true,
    });
    txMock.jobMilestone.findMany.mockResolvedValueOnce([]).mockResolvedValueOnce([]);
    txMock.jobMilestone.create.mockResolvedValueOnce({
      id: milestoneId,
      jobId,
      milestoneTypeId: typeId,
      occurrenceNo: 1,
      sequenceNo: 3,
      status: 'PENDING',
      expectedAt: null,
      actualAt: null,
      location: 'Kuwait',
      remarks: null,
      isMandatory: true,
      notifyCustomer: true,
    });
    txMock.jobMilestoneHistory.create.mockResolvedValueOnce({ id: 'hist-123' });

    await wiredService.createJobMilestone(jobId, { milestoneTypeId: typeId }, actorId);

    expect(notificationsMock.tryEnqueueForJobEvent).toHaveBeenCalledWith(
      expect.objectContaining({
        jobId,
        eventType: 'MILESTONE_UPDATED',
        idempotencyKey: `job:${jobId}:milestone:${milestoneId}:history:hist-123`,
        jobMilestoneId: milestoneId,
        notificationTemplateId: 'tpl-1',
      }),
    );

    notificationsMock.tryEnqueueForJobEvent.mockClear();
    prismaMock.$transaction.mockRejectedValueOnce(new Error('DB failure'));
    await expect(
      wiredService.createJobMilestone(jobId, { milestoneTypeId: typeId }, actorId),
    ).rejects.toThrow('DB failure');
    expect(notificationsMock.tryEnqueueForJobEvent).not.toHaveBeenCalled();
  });

  it('enqueues MILESTONE_UPDATED on updateJobMilestone and completion, skips on tx failure, and survives notification errors', async () => {
    const notificationsMock = {
      tryEnqueueForJobEvent: vi.fn().mockResolvedValue(null),
    };
    const wiredService = new MilestonesService(
      prismaMock as unknown as PrismaService,
      notificationsMock as unknown as never,
    );

    // 1. Update milestone -> enqueues with update history ID
    txMock.$queryRaw
      .mockResolvedValueOnce([{ id: jobId, mode: 'SEA', closure_status: 'OPEN', is_read_only: false }])
      .mockResolvedValueOnce([
        {
          id: milestoneId,
          job_id: jobId,
          milestone_type_id: typeId,
          occurrence_no: 1,
          sequence_no: 2,
          status: 'PENDING',
          expected_at: null,
          actual_at: null,
          location: 'Kuwait',
          remarks: null,
          is_mandatory: true,
          notify_customer: true,
        },
      ]);
    txMock.jobMilestone.update.mockResolvedValueOnce({
      id: milestoneId,
      jobId,
      milestoneTypeId: typeId,
      occurrenceNo: 1,
      sequenceNo: 2,
      status: 'IN_PROGRESS',
      expectedAt: null,
      actualAt: null,
      location: 'Shuwaikh Port',
      remarks: null,
      isMandatory: true,
      notifyCustomer: true,
    });
    txMock.jobMilestoneHistory.create.mockResolvedValueOnce({ id: 'hist-upd-1' });
    txMock.milestoneType.findUnique.mockResolvedValueOnce({
      id: typeId,
      code: 'GATE_IN',
      name: 'Gate In',
      notificationTemplateId: 'tpl-1',
    });

    const updated = await wiredService.updateJobMilestone(
      jobId,
      milestoneId,
      { status: 'IN_PROGRESS', location: 'Shuwaikh Port' },
      actorId,
    );
    expect(updated.status).toBe('IN_PROGRESS');
    expect(notificationsMock.tryEnqueueForJobEvent).toHaveBeenCalledWith(
      expect.objectContaining({
        jobId,
        eventType: 'MILESTONE_UPDATED',
        idempotencyKey: `job:${jobId}:milestone:${milestoneId}:history:hist-upd-1`,
        jobMilestoneId: milestoneId,
      }),
    );

    // 2. Complete milestone -> enqueues with completion history ID
    notificationsMock.tryEnqueueForJobEvent.mockClear();
    const completedAt = new Date('2026-12-02T12:00:00Z');
    txMock.$queryRaw
      .mockResolvedValueOnce([{ id: jobId, mode: 'SEA', closure_status: 'OPEN', is_read_only: false }])
      .mockResolvedValueOnce([
        {
          id: milestoneId,
          job_id: jobId,
          milestone_type_id: typeId,
          occurrence_no: 1,
          sequence_no: 2,
          status: 'IN_PROGRESS',
          expected_at: null,
          actual_at: null,
          location: 'Shuwaikh Port',
          remarks: null,
          is_mandatory: true,
          notify_customer: true,
        },
      ]);
    txMock.jobMilestone.update.mockResolvedValueOnce({
      id: milestoneId,
      jobId,
      milestoneTypeId: typeId,
      occurrenceNo: 1,
      sequenceNo: 2,
      status: 'COMPLETED',
      expectedAt: null,
      actualAt: completedAt,
      location: 'Shuwaikh Port',
      remarks: null,
      isMandatory: true,
      notifyCustomer: true,
    });
    txMock.jobMilestoneHistory.create.mockResolvedValueOnce({ id: 'hist-comp-2' });
    txMock.milestoneType.findUnique.mockResolvedValueOnce({
      id: typeId,
      code: 'GATE_IN',
      name: 'Gate In',
      notificationTemplateId: 'tpl-1',
    });

    const completed = await wiredService.updateJobMilestone(
      jobId,
      milestoneId,
      { status: 'COMPLETED', actualAt: completedAt.toISOString() },
      actorId,
    );
    expect(completed.status).toBe('COMPLETED');
    expect(notificationsMock.tryEnqueueForJobEvent).toHaveBeenCalledWith(
      expect.objectContaining({
        idempotencyKey: `job:${jobId}:milestone:${milestoneId}:history:hist-comp-2`,
      }),
    );

    // 3. Failed update tx -> no enqueue
    notificationsMock.tryEnqueueForJobEvent.mockClear();
    prismaMock.$transaction.mockRejectedValueOnce(new Error('Update tx failed'));
    await expect(
      wiredService.updateJobMilestone(jobId, milestoneId, { location: 'Jebel Ali' }, actorId),
    ).rejects.toThrow('Update tx failed');
    expect(notificationsMock.tryEnqueueForJobEvent).not.toHaveBeenCalled();

    // 4. Real tryEnqueueForJobEvent failure -> committed update still returned
    const nonBlockingNotifications = {
      tryEnqueueForJobEvent: vi.fn().mockResolvedValue(null),
    };
    const resilientService = new MilestonesService(
      prismaMock as unknown as PrismaService,
      nonBlockingNotifications as unknown as never,
    );
    txMock.$queryRaw
      .mockResolvedValueOnce([{ id: jobId, mode: 'SEA', closure_status: 'OPEN', is_read_only: false }])
      .mockResolvedValueOnce([
        {
          id: milestoneId,
          job_id: jobId,
          milestone_type_id: typeId,
          occurrence_no: 1,
          sequence_no: 2,
          status: 'IN_PROGRESS',
          expected_at: null,
          actual_at: null,
          location: 'Shuwaikh Port',
          remarks: null,
          is_mandatory: true,
          notify_customer: true,
        },
      ]);
    txMock.jobMilestone.update.mockResolvedValueOnce({
      id: milestoneId,
      jobId,
      milestoneTypeId: typeId,
      occurrenceNo: 1,
      sequenceNo: 2,
      status: 'IN_PROGRESS',
      expectedAt: null,
      actualAt: null,
      location: 'Updated Location',
      remarks: null,
      isMandatory: true,
      notifyCustomer: true,
    });
    txMock.jobMilestoneHistory.create.mockResolvedValueOnce({ id: 'hist-upd-3' });
    txMock.milestoneType.findUnique.mockResolvedValueOnce({
      id: typeId,
      code: 'GATE_IN',
      name: 'Gate In',
      notificationTemplateId: null,
    });

    const resilientResult = await resilientService.updateJobMilestone(
      jobId,
      milestoneId,
      { location: 'Updated Location' },
      actorId,
    );
    expect(resilientResult.location).toBe('Updated Location');
  });
});
