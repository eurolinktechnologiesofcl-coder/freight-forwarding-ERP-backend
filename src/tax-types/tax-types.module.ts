import { Module } from '@nestjs/common';
import { TaxTypesController } from './tax-types.controller.js';
import { TaxTypesService } from './tax-types.service.js';

@Module({
  controllers: [TaxTypesController],
  providers: [TaxTypesService],
  exports: [TaxTypesService],
})
export class TaxTypesModule {}
