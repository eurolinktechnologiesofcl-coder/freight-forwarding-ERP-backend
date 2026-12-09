import {
  Inject,
  Injectable,
  Logger,
  type OnModuleDestroy,
  type OnModuleInit,
} from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { randomUUID } from 'crypto';
import { EMAIL_PROVIDER, type EmailProvider } from './email-provider.interface.js';
import { NotificationsService } from './notifications.service.js';

@Injectable()
export class NotificationsOutboxWorker implements OnModuleInit, OnModuleDestroy {
  private readonly logger = new Logger(NotificationsOutboxWorker.name);
  private readonly workerId = `outbox-${process.pid}-${randomUUID().slice(0, 8)}`;
  private readonly pollIntervalMs: number;
  private readonly batchSize: number;

  private timer: ReturnType<typeof setInterval> | null = null;
  private unsubscribeQueued: (() => void) | null = null;
  private draining = false;
  private pendingDrain = false;
  private stopped = false;

  constructor(
    private readonly notificationsService: NotificationsService,
    private readonly configService: ConfigService,
    @Inject(EMAIL_PROVIDER) private readonly emailProvider: EmailProvider,
  ) {
    this.pollIntervalMs = this.parsePositiveInt(
      this.configService.get<string>('NOTIFICATION_POLL_INTERVAL_MS'),
      5000,
    );
    this.batchSize = this.parsePositiveInt(
      this.configService.get<string>('NOTIFICATION_OUTBOX_BATCH_SIZE'),
      20,
    );
  }

  onModuleInit(): void {
    const nodeEnv = this.configService.get<string>('NODE_ENV')?.trim().toLowerCase();
    if (nodeEnv === 'test') {
      return;
    }

    if (this.emailProvider.isSimulated) {
      this.logger.warn(
        'Notification outbox worker not started because DevEmailProvider is active (set SMTP_HOST to enable email delivery).',
      );
      return;
    }

    this.stopped = false;
    this.unsubscribeQueued = this.notificationsService.onNotificationQueued(() => {
      this.requestDrain();
    });

    this.timer = setInterval(() => {
      void this.drain();
    }, this.pollIntervalMs);
    this.timer.unref?.();

    // Drain any backlog that was queued before startup.
    this.requestDrain();
    this.logger.log(
      `Notification outbox worker started (workerId=${this.workerId}, pollIntervalMs=${this.pollIntervalMs})`,
    );
  }

  onModuleDestroy(): void {
    this.stopped = true;
    if (this.timer) {
      clearInterval(this.timer);
      this.timer = null;
    }
    if (this.unsubscribeQueued) {
      this.unsubscribeQueued();
      this.unsubscribeQueued = null;
    }
  }

  requestDrain(): void {
    if (this.stopped) {
      return;
    }
    if (this.draining) {
      this.pendingDrain = true;
      return;
    }
    setImmediate(() => {
      void this.drain();
    });
  }

  async drain(): Promise<void> {
    if (this.stopped) {
      return;
    }
    if (this.draining) {
      this.pendingDrain = true;
      return;
    }

    this.draining = true;
    try {
      do {
        this.pendingDrain = false;
        let hasMore = true;
        while (hasMore && !this.stopped) {
          const result = await this.notificationsService.processOutboxBatch(
            this.workerId,
            this.batchSize,
          );
          if (result.deliveryDisabled || result.claimed < this.batchSize) {
            hasMore = false;
          }
        }
      } while (this.pendingDrain && !this.stopped);
    } catch (error) {
      const msg = error instanceof Error ? error.message : String(error);
      this.logger.error(`Notification outbox drain failed: ${msg}`);
    } finally {
      this.draining = false;
    }
  }

  private parsePositiveInt(raw: string | undefined, fallback: number): number {
    const parsed = Number(raw);
    return Number.isInteger(parsed) && parsed > 0 ? parsed : fallback;
  }
}
