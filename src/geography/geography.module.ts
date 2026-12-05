import { Module } from '@nestjs/common';
import {
  CitiesController,
  CountriesController,
  StatesController,
} from './geography.controller.js';
import { GeographyService } from './geography.service.js';

@Module({
  controllers: [CountriesController, StatesController, CitiesController],
  providers: [GeographyService],
  exports: [GeographyService],
})
export class GeographyModule {}
