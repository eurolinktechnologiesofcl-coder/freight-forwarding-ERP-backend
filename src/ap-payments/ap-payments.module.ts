import { Module } from '@nestjs/common';
import { DatabaseModule } from '../database/database.module.js';
import { ApPaymentsController } from './ap-payments.controller.js';
import { ApPaymentsService } from './ap-payments.service.js';

@Module({
  imports: [DatabaseModule],
  controllers: [ApPaymentsController],
  providers: [ApPaymentsService],
  exports: [ApPaymentsService],
})
export class ApPaymentsModule {}
