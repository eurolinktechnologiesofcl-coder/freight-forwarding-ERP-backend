import type { ConfigService } from '@nestjs/config';
import { vi } from 'vitest';
import type { EmailProvider } from './email-provider.interface.js';
import { NotificationsOutboxWorker } from './notifications-outbox.worker.js';
import type { NotificationsService } from './notifications.service.js';

describe('NotificationsOutboxWorker', () => {
  let notificationsService: {
    processOutboxBatch: ReturnType<typeof vi.fn>;
    onNotificationQueued: ReturnType<typeof vi.fn>;
  };
  let unsubscribeMock: ReturnType<typeof vi.fn>;
  let configValues: Record<string, string | undefined>;
  let configService: ConfigService;
  let emailProvider: EmailProvider;
  let worker: NotificationsOutboxWorker;

  beforeEach(() => {
    unsubscribeMock = vi.fn();
    notificationsService = {
      processOutboxBatch: vi.fn().mockResolvedValue({
        claimed: 0,
        accepted: 0,
        retried: 0,
        failed: 0,
        staleLost: 0,
      }),
      onNotificationQueued: vi.fn().mockReturnValue(unsubscribeMock),
    };
    configValues = {
      NODE_ENV: 'development',
      NOTIFICATION_POLL_INTERVAL_MS: '60000',
      NOTIFICATION_OUTBOX_BATCH_SIZE: '10',
    };
    configService = {
      get: (key: string) => configValues[key],
    } as unknown as ConfigService;
    emailProvider = {
      isSimulated: false,
      sendEmail: vi.fn(),
    };
    worker = new NotificationsOutboxWorker(
      notificationsService as unknown as NotificationsService,
      configService,
      emailProvider,
    );
  });

  afterEach(() => {
    worker.onModuleDestroy();
  });

  it('skips starting polling when email provider is simulated', () => {
    emailProvider = { isSimulated: true, sendEmail: vi.fn() };
    worker = new NotificationsOutboxWorker(
      notificationsService as unknown as NotificationsService,
      configService,
      emailProvider,
    );

    worker.onModuleInit();

    expect(notificationsService.onNotificationQueued).not.toHaveBeenCalled();
    expect(notificationsService.processOutboxBatch).not.toHaveBeenCalled();
  });

  it('registers queued listener and drains backlog on startup', async () => {
    let listener: (() => void) | undefined;
    notificationsService.onNotificationQueued.mockImplementation((cb: () => void) => {
      listener = cb;
      return unsubscribeMock;
    });

    worker.onModuleInit();
    await new Promise((resolve) => setImmediate(resolve));

    expect(notificationsService.onNotificationQueued).toHaveBeenCalledTimes(1);
    expect(notificationsService.processOutboxBatch).toHaveBeenCalledTimes(1);

    // Triggering the queued listener schedules another drain
    listener?.();
    await new Promise((resolve) => setImmediate(resolve));
    expect(notificationsService.processOutboxBatch).toHaveBeenCalledTimes(2);

    worker.onModuleDestroy();
    expect(unsubscribeMock).toHaveBeenCalledTimes(1);
  });

  it('drains multiple batches until claimed is less than batchSize', async () => {
    notificationsService.processOutboxBatch
      .mockResolvedValueOnce({ claimed: 10, accepted: 10, retried: 0, failed: 0, staleLost: 0 })
      .mockResolvedValueOnce({ claimed: 3, accepted: 3, retried: 0, failed: 0, staleLost: 0 });

    await worker.drain();

    expect(notificationsService.processOutboxBatch).toHaveBeenCalledTimes(2);
  });

  it('runs a follow-up pass when requestDrain is called while already draining', async () => {
    let resolveFirst!: (val: unknown) => void;
    notificationsService.processOutboxBatch
      .mockImplementationOnce(
        () =>
          new Promise((resolve) => {
            resolveFirst = resolve;
          }),
      )
      .mockResolvedValueOnce({ claimed: 1, accepted: 1, retried: 0, failed: 0, staleLost: 0 });

    const drainPromise = worker.drain();
    worker.requestDrain();

    resolveFirst({ claimed: 0, accepted: 0, retried: 0, failed: 0, staleLost: 0 });
    await drainPromise;

    expect(notificationsService.processOutboxBatch).toHaveBeenCalledTimes(2);
  });
});
