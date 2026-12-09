import { Module } from '@nestjs/common';
import { RateResponsesController } from './rate-responses.controller.js';
import { RateResponsesService } from './rate-responses.service.js';

@Module({
  controllers: [RateResponsesController],
  providers: [RateResponsesService],
  exports: [RateResponsesService],
})
export class RateResponsesModule {}
