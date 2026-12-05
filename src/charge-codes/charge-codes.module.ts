import { Module } from '@nestjs/common';
import { ChargeCodesController } from './charge-codes.controller.js';
import { ChargeCodesService } from './charge-codes.service.js';

@Module({
  controllers: [ChargeCodesController],
  providers: [ChargeCodesService],
  exports: [ChargeCodesService],
})
export class ChargeCodesModule {}
