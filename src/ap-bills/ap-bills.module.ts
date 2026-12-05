import { Module } from '@nestjs/common';
import { ApprovalsModule } from '../approvals/approvals.module.js';
import { DatabaseModule } from '../database/database.module.js';
import { JournalsModule } from '../journals/journals.module.js';
import { ApBillsController } from './ap-bills.controller.js';
import { ApBillsService } from './ap-bills.service.js';

@Module({
  imports: [DatabaseModule, ApprovalsModule, JournalsModule],
  controllers: [ApBillsController],
  providers: [ApBillsService],
  exports: [ApBillsService],
})
export class ApBillsModule {}
