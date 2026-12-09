import { Module } from '@nestjs/common';
import { NotificationsModule } from '../notifications/notifications.module.js';
import { RateRequestsController } from './rate-requests.controller.js';
import { RateRequestsService } from './rate-requests.service.js';

@Module({
  imports: [NotificationsModule],
  controllers: [RateRequestsController],
  providers: [RateRequestsService],
  exports: [RateRequestsService],
})
export class RateRequestsModule {}
