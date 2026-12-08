import { Module } from '@nestjs/common';
import { DatabaseModule } from '../database/database.module.js';
import { NotificationsModule } from '../notifications/notifications.module.js';
import { ArInvoicesController } from './ar-invoices.controller.js';
import { ArInvoicesService } from './ar-invoices.service.js';
import { ArReceiptsController } from './ar-receipts.controller.js';
import { ArReceiptsService } from './ar-receipts.service.js';
import { CollectionsController } from './collections.controller.js';
import { CollectionsService } from './collections.service.js';

@Module({
  imports: [DatabaseModule, NotificationsModule],
  controllers: [ArInvoicesController, ArReceiptsController, CollectionsController],
  providers: [ArInvoicesService, ArReceiptsService, CollectionsService],
  exports: [ArInvoicesService, ArReceiptsService, CollectionsService],
})
export class ArModule {}
