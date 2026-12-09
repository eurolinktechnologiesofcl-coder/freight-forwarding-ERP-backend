import { Module } from '@nestjs/common';
import { ApprovalsModule } from '../approvals/approvals.module.js';
import { DatabaseModule } from '../database/database.module.js';
import { JournalsModule } from '../journals/journals.module.js';
import { ApBillsController } from './ap-bills.controller.js';
import { ApBillsService } from './ap-bills.service.js';
import { ApMatchingService } from './ap-matching.service.js';

@Module({
  imports: [DatabaseModule, ApprovalsModule, JournalsModule],
  controllers: [ApBillsController],
  providers: [ApBillsService, ApMatchingService],
  exports: [ApBillsService, ApMatchingService],
})
export class ApBillsModule {}
