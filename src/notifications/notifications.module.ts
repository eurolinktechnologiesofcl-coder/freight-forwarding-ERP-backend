import { Module } from '@nestjs/common';
import { ConfigModule, ConfigService } from '@nestjs/config';
import { StorageModule } from '../storage/storage.module.js';
import { DevEmailProvider } from './dev-email.provider.js';
import { EMAIL_PROVIDER } from './email-provider.interface.js';
import { SmtpEmailProvider } from './smtp-email.provider.js';
import {
  NotificationsController,
  NotificationTemplatesController,
} from './notifications.controller.js';
import { NotificationsOutboxWorker } from './notifications-outbox.worker.js';
import { NotificationsService } from './notifications.service.js';

@Module({
  imports: [ConfigModule, StorageModule],
  controllers: [NotificationTemplatesController, NotificationsController],
  providers: [
    {
      provide: EMAIL_PROVIDER,
      inject: [ConfigService],
      useFactory: (configService: ConfigService) => {
        const smtpHost = configService.get<string>('SMTP_HOST')?.trim();
        if (smtpHost) {
          return new SmtpEmailProvider(configService);
        }
        const nodeEnv = configService
          .get<string>('NODE_ENV')
          ?.trim()
          .toLowerCase();
        if (nodeEnv === 'production') {
          throw new Error(
            'No production email provider is configured. DevEmailProvider is forbidden in production.',
          );
        }
        return new DevEmailProvider(configService);
      },
    },
    NotificationsService,
    NotificationsOutboxWorker,
  ],
  exports: [NotificationsService, EMAIL_PROVIDER],
})
export class NotificationsModule {}
