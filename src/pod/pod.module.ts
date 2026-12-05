import { Module } from '@nestjs/common';
import { ConfigModule, ConfigService } from '@nestjs/config';
import { MulterModule } from '@nestjs/platform-express';
import { resolveMaxDocumentFileSizeBytes } from '../documents/document-validation.js';
import { NotificationsModule } from '../notifications/notifications.module.js';
import { StorageModule } from '../storage/storage.module.js';
import { PodController } from './pod.controller.js';
import { PodService } from './pod.service.js';

@Module({
  imports: [
    StorageModule,
    NotificationsModule,
    MulterModule.registerAsync({
      imports: [ConfigModule],
      inject: [ConfigService],
      useFactory: (configService: ConfigService) => ({
        limits: {
          fileSize: resolveMaxDocumentFileSizeBytes(configService),
          files: 1,
        },
      }),
    }),
  ],
  controllers: [PodController],
  providers: [PodService],
  exports: [PodService],
})
export class PodModule {}
