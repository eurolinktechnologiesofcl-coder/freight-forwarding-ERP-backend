import { Module } from '@nestjs/common';
import { IncotermsController } from './incoterms.controller.js';
import { IncotermsService } from './incoterms.service.js';

@Module({
  controllers: [IncotermsController],
  providers: [IncotermsService],
  exports: [IncotermsService],
})
export class IncotermsModule {}
