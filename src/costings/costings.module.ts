import { Module } from '@nestjs/common';
import { ApprovalsModule } from '../approvals/approvals.module.js';
import { CostingsController } from './costings.controller.js';
import { CostingsService } from './costings.service.js';

@Module({
  imports: [ApprovalsModule],
  controllers: [CostingsController],
  providers: [CostingsService],
  exports: [CostingsService],
})
export class CostingsModule {}
