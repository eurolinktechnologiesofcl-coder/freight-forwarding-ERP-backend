import { Module } from '@nestjs/common';
import { VendorRateCardsController } from './vendor-rate-cards.controller.js';
import { VendorRateCardsService } from './vendor-rate-cards.service.js';
import { VendorsController } from './vendors.controller.js';
import { VendorsService } from './vendors.service.js';

@Module({
  controllers: [VendorsController, VendorRateCardsController],
  providers: [VendorsService, VendorRateCardsService],
  exports: [VendorsService, VendorRateCardsService],
})
export class VendorsModule {}
