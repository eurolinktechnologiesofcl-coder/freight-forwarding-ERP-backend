import { ConflictException, Logger } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { vi } from 'vitest';
import type { PrismaService } from '../database/prisma.service.js';
import { DevEmailProvider } from './dev-email.provider.js';
import type { EmailProvider } from './email-provider.interface.js';
import { NotificationsService } from './notifications.service.js';
import { renderTemplateString } from './template-renderer.js';

describe('NotificationsService', () => {
  const jobId = '11111111-1111-4111-8111-111111111111';
  const customerId = '22222222-2222-4222-8222-222222222222';
  const notifId = '33333333-3333-4333-8333-333333333333';
  const actorId = '44444444-4444-4444-8444-444444444444';

  let service: NotificationsService;
  let emailProvider: { sendEmail: ReturnType<typeof vi.fn> };
  let txMock: {
    $queryRaw: ReturnType<typeof vi.fn>;
    notificationTemplate: { create: ReturnType<typeof vi.fn>; update: ReturnType<typeof vi.fn> };
    notificationDeliveryAttempt: {
      aggregate: ReturnType<typeof vi.fn>;
      create: ReturnType<typeof vi.fn>;
    };
    customerNotification: {
      update: ReturnType<typeof vi.fn>;
      updateMany: ReturnType<typeof vi.fn>;
    };
    auditLog: { create: ReturnType<typeof vi.fn> };
  };
  let prismaMock: {
    notificationTemplate: {
      findUnique: ReturnType<typeof vi.fn>;
      findFirst: ReturnType<typeof vi.fn>;
      findMany: ReturnType<typeof vi.fn>;
    };
    job: { findUnique: ReturnType<typeof vi.fn> };
    jobMilestone: { findFirst: ReturnType<typeof vi.fn> };
    proofOfDelivery: { findFirst: ReturnType<typeof vi.fn> };
    customerNotification: {
      findUnique: ReturnType<typeof vi.fn>;
      create: ReturnType<typeof vi.fn>;
      findMany: ReturnType<typeof vi.fn>;
    };
    notificationDeliveryAttempt: { findMany: ReturnType<typeof vi.fn> };
    auditLog: { create: ReturnType<typeof vi.fn> };
    $transaction: ReturnType<typeof vi.fn>;
  };

  beforeEach(() => {
    emailProvider = {
      sendEmail: vi.fn().mockResolvedValue({
        status: 'ACCEPTED_BY_SMTP',
        providerMessageId: '<msg-1@local>',
        smtpResponse: '250 OK',
      }),
    };

    txMock = {
      $queryRaw: vi.fn().mockResolvedValue([]),
      notificationTemplate: { create: vi.fn(), update: vi.fn() },
      notificationDeliveryAttempt: {
        aggregate: vi.fn().mockResolvedValue({ _max: { attemptNo: 0 } }),
        create: vi.fn().mockResolvedValue({}),
      },
      customerNotification: {
        update: vi.fn().mockResolvedValue({}),
        updateMany: vi.fn().mockResolvedValue({ count: 1 }),
      },
      auditLog: { create: vi.fn().mockResolvedValue({}) },
    };

    prismaMock = {
      notificationTemplate: {
        findUnique: vi.fn(),
        findFirst: vi.fn().mockResolvedValue({
          id: 'tpl-1',
          subjectTemplate: 'Update for {{jobNo}}',
          bodyTemplate: 'Hello {{contactPerson}}, status: {{milestone}}',
        }),
        findMany: vi.fn().mockResolvedValue([]),
      },
      job: {
        findUnique: vi.fn().mockResolvedValue({
          id: jobId,
          jobNo: 'JOB-202612-00001',
          customerId,
          customer: {
            id: customerId,
            name: 'Acme Trading',
            contactPerson: 'Ali',
            email: 'ali@acme.com',
          },
        }),
      },
      jobMilestone: { findFirst: vi.fn() },
      proofOfDelivery: { findFirst: vi.fn() },
      customerNotification: {
        findUnique: vi.fn().mockResolvedValue(null),
        create: vi.fn(),
        findMany: vi.fn().mockResolvedValue([]),
      },
      notificationDeliveryAttempt: { findMany: vi.fn().mockResolvedValue([]) },
      auditLog: { create: vi.fn().mockResolvedValue({}) },
      $transaction: vi.fn(async (cb: (tx: typeof txMock) => Promise<unknown>) => cb(txMock)),
    };

    const configService = {
      get: (key: string) => {
        if (key === 'NOTIFICATION_MAX_RETRIES') return '3';
        if (key === 'NOTIFICATION_RETRY_BASE_SECONDS') return '10';
        if (key === 'NOTIFICATION_LEASE_SECONDS') return '120';
        return undefined;
      },
    } as unknown as ConfigService;

    service = new NotificationsService(
      prismaMock as unknown as PrismaService,
      configService,
      emailProvider as unknown as EmailProvider,
    );
  });

  it('safely renders templates without prototype leakage', () => {
    const rendered = renderTemplateString('Job {{jobNo}} - {{missing}} - {{toString}}', {
      jobNo: 'JOB-1',
    });
    expect(rendered).toBe('Job JOB-1 -  - ');
  });

  it('queues notification with rendered template when customer email exists', async () => {
    prismaMock.customerNotification.create.mockResolvedValueOnce({
      id: notifId,
      deliveryStatus: 'QUEUED',
      recipientEmail: 'ali@acme.com',
    });

    const created = await service.enqueueForJobEvent({
      jobId,
      eventType: 'MILESTONE_UPDATED',
      idempotencyKey: 'job:1:ms:1',
      variables: { milestone: 'DEPARTED' },
      actorId,
    });

    expect(created.deliveryStatus).toBe('QUEUED');
    expect(prismaMock.customerNotification.create).toHaveBeenCalledWith(
      expect.objectContaining({
        data: expect.objectContaining({
          recipientEmail: 'ali@acme.com',
          skipReason: null,
          subjectSnapshot: 'Update for JOB-202612-00001',
          deliveryStatus: 'QUEUED',
        }),
      }),
    );
  });

  it('includes milestone details in fallback email when no DB template exists', async () => {
    prismaMock.notificationTemplate.findFirst.mockResolvedValueOnce(null);
    prismaMock.customerNotification.create.mockResolvedValueOnce({
      id: notifId,
      deliveryStatus: 'QUEUED',
      recipientEmail: 'ali@acme.com',
    });

    await service.enqueueForJobEvent({
      jobId,
      eventType: 'MILESTONE_UPDATED',
      idempotencyKey: 'job:1:ms:fallback-1',
      variables: {
        milestoneCode: 'GATE_IN',
        milestoneName: 'Gate-In',
        sequenceNo: 10,
        milestoneStatus: 'PENDING',
        location: 'indan port',
        expectedAt: '2026-12-10T08:36:00.000Z',
        actualAt: '2026-12-09T08:36:00.000Z',
        remarks: 'Container arrived at gate',
      },
      actorId,
    });

    expect(prismaMock.customerNotification.create).toHaveBeenCalledWith(
      expect.objectContaining({
        data: expect.objectContaining({
          subjectSnapshot: 'Shipment Update (JOB-202612-00001) - Gate-In (PENDING)',
          payloadSnapshot: expect.objectContaining({
            body: expect.stringContaining('- Milestone: Gate-In (GATE_IN)'),
          }),
        }),
      }),
    );
    const callArg = prismaMock.customerNotification.create.mock.calls[0][0];
    expect(callArg.data.payloadSnapshot.body).toContain('- Status: PENDING');
    expect(callArg.data.payloadSnapshot.body).toContain('- Location / Port: indan port');
    expect(callArg.data.payloadSnapshot.body).toContain('- Expected Date & Time: 2026-12-10 08:36 UTC');
    expect(callArg.data.payloadSnapshot.body).toContain('- Actual Date & Time: 2026-12-09 08:36 UTC');
    expect(callArg.data.payloadSnapshot.body).toContain('- Remarks: Container arrived at gate');
  });

  it('records SKIPPED_NO_RECIPIENT when customer has no email without failing', async () => {
    prismaMock.job.findUnique.mockResolvedValueOnce({
      id: jobId,
      jobNo: 'JOB-202612-00001',
      customerId,
      customer: { id: customerId, name: 'NoEmail Co', contactPerson: null, email: null },
    });
    prismaMock.customerNotification.create.mockResolvedValueOnce({
      id: notifId,
      deliveryStatus: 'SKIPPED_NO_RECIPIENT',
      recipientEmail: null,
      skipReason: 'CUSTOMER_EMAIL_MISSING',
    });

    const created = await service.enqueueForJobEvent({
      jobId,
      eventType: 'POD_UPLOADED',
      idempotencyKey: 'job:1:pod:1',
    });

    expect(created.deliveryStatus).toBe('SKIPPED_NO_RECIPIENT');
    expect(prismaMock.customerNotification.create).toHaveBeenCalledWith(
      expect.objectContaining({
        data: expect.objectContaining({
          recipientEmail: null,
          skipReason: 'CUSTOMER_EMAIL_MISSING',
          deliveryStatus: 'SKIPPED_NO_RECIPIENT',
        }),
      }),
    );
  });

  it('returns existing notification on duplicate idempotencyKey', async () => {
    const existing = { id: notifId, idempotencyKey: 'dup-key', deliveryStatus: 'QUEUED' };
    prismaMock.customerNotification.findUnique.mockResolvedValueOnce(existing);

    const result = await service.enqueueForJobEvent({
      jobId,
      eventType: 'POD_VERIFIED',
      idempotencyKey: 'dup-key',
    });

    expect(result).toBe(existing);
    expect(prismaMock.customerNotification.create).not.toHaveBeenCalled();
  });

  it('does not propagate errors from tryEnqueueForJobEvent so business transactions never roll back', async () => {
    const errorSpy = vi.spyOn(Logger.prototype, 'error').mockImplementation(() => undefined);
    prismaMock.job.findUnique.mockRejectedValueOnce(new Error('DB transient error'));

    const res = await service.tryEnqueueForJobEvent({
      jobId,
      eventType: 'MILESTONE_UPDATED',
      idempotencyKey: 'non-blocking-1',
    });

    expect(res).toBeNull();
    expect(errorSpy).toHaveBeenCalledWith(
      expect.stringContaining('NOTIFICATION_ENQUEUE_FAILED_NON_BLOCKING'),
    );
    errorSpy.mockRestore();
  });

  it('handles provider failure with retry backoff and marks FAILED when maxRetries exhausted', async () => {
    txMock.$queryRaw.mockResolvedValueOnce([
      {
        id: notifId,
        job_id: jobId,
        customer_id: customerId,
        event_type: 'MILESTONE_UPDATED',
        recipient_name: 'Ali',
        recipient_email: 'ali@acme.com',
        subject_snapshot: 'Update',
        payload_snapshot: { body: 'Body' },
        idempotency_key: 'k1',
        retry_count: 1,
        max_retries: 3,
      },
    ]);
    emailProvider.sendEmail.mockResolvedValueOnce({
      status: 'FAILED',
      errorMessage: 'SMTP 421 temporary failure',
    });

    const firstPass = await service.processOutboxBatch('worker-1', 10);
    expect(firstPass).toEqual({
      claimed: 1,
      accepted: 0,
      retried: 1,
      failed: 0,
      staleLost: 0,
    });
    expect(txMock.customerNotification.updateMany).toHaveBeenCalledWith(
      expect.objectContaining({
        where: { id: notifId, claimedBy: 'worker-1', deliveryStatus: 'QUEUED' },
        data: expect.objectContaining({
          deliveryStatus: 'QUEUED',
          retryCount: 2,
        }),
      }),
    );

    // Next attempt reaches maxRetries (3) -> FAILED
    txMock.$queryRaw.mockResolvedValueOnce([
      {
        id: notifId,
        job_id: jobId,
        customer_id: customerId,
        event_type: 'MILESTONE_UPDATED',
        recipient_name: 'Ali',
        recipient_email: 'ali@acme.com',
        subject_snapshot: 'Update',
        payload_snapshot: { body: 'Body' },
        idempotency_key: 'k1',
        retry_count: 2,
        max_retries: 3,
      },
    ]);
    emailProvider.sendEmail.mockRejectedValueOnce(new Error('Connection refused'));

    const secondPass = await service.processOutboxBatch('worker-1', 10);
    expect(secondPass).toEqual({
      claimed: 1,
      accepted: 0,
      retried: 0,
      failed: 1,
      staleLost: 0,
    });
    expect(txMock.customerNotification.updateMany).toHaveBeenCalledWith(
      expect.objectContaining({
        where: { id: notifId, claimedBy: 'worker-1', deliveryStatus: 'QUEUED' },
        data: expect.objectContaining({
          deliveryStatus: 'FAILED',
          retryCount: 3,
          nextRetryAt: null,
        }),
      }),
    );
  });

  it('rejects manual retry for ACCEPTED_BY_SMTP or SKIPPED_NO_RECIPIENT notifications', async () => {
    txMock.$queryRaw.mockResolvedValueOnce([
      { id: notifId, delivery_status: 'ACCEPTED_BY_SMTP' },
    ]);

    await expect(service.retryNotification(notifId, actorId)).rejects.toThrow(ConflictException);
  });

  it('prevents DevEmailProvider from recording fake SMTP acceptance and blocks production usage', async () => {
    const devConfig = { get: () => 'development' } as unknown as ConfigService;
    const devProvider = new DevEmailProvider(devConfig);
    expect(() => devProvider.onModuleInit()).not.toThrow();

    const devResult = await devProvider.sendEmail({
      to: 'ali@acme.com',
      subject: 'Test',
      body: 'Body',
      idempotencyKey: 'dev-1',
    });
    expect(devResult.status).toBe('DISABLED');

    const devNotificationsService = new NotificationsService(
      prismaMock as unknown as PrismaService,
      devConfig,
      devProvider,
    );
    const batch = await devNotificationsService.processOutboxBatch('dev-worker', 10);
    expect(batch.deliveryDisabled).toBe(true);
    expect(batch.claimed).toBe(0);
    expect(batch.accepted).toBe(0);

    const prodConfig = { get: () => 'production' } as unknown as ConfigService;
    const prodProvider = new DevEmailProvider(prodConfig);
    expect(() => prodProvider.onModuleInit()).toThrow(/cannot be used when NODE_ENV=production/);
  });
});
