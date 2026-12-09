import { Module } from '@nestjs/common';
import { JobOperationsController } from './job-operations.controller.js';
import { JobOperationsService } from './job-operations.service.js';

@Module({
  controllers: [JobOperationsController],
  providers: [JobOperationsService],
  exports: [JobOperationsService],
})
export class JobOperationsModule {}
