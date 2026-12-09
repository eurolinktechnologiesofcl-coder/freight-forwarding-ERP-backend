import { Module } from '@nestjs/common';
import { JobClosureController } from './job-closure.controller.js';
import { JobClosureService } from './job-closure.service.js';
import { JobCostingController } from './job-costing.controller.js';
import { JobCostingService } from './job-costing.service.js';

@Module({
  controllers: [JobCostingController, JobClosureController],
  providers: [JobCostingService, JobClosureService],
  exports: [JobCostingService, JobClosureService],
})
export class JobCostingModule {}
