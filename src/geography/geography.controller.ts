import {
  Body,
  Controller,
  Get,
  Param,
  ParseUUIDPipe,
  Patch,
  Post,
  Query,
} from '@nestjs/common';
import { CurrentUser } from '../auth/decorators/current-user.decorator.js';
import { RequirePermissions } from '../auth/decorators/require-permissions.decorator.js';
import type { AuthenticatedUser } from '../auth/strategies/jwt.strategy.js';
import { CreateCityDto } from './dto/create-city.dto.js';
import { CreateCountryDto } from './dto/create-country.dto.js';
import { CreateStateDto } from './dto/create-state.dto.js';
import { ListCitiesQueryDto } from './dto/list-cities-query.dto.js';
import { ListCountriesQueryDto } from './dto/list-countries-query.dto.js';
import { ListStatesQueryDto } from './dto/list-states-query.dto.js';
import { UpdateCityDto } from './dto/update-city.dto.js';
import { UpdateCountryDto } from './dto/update-country.dto.js';
import { UpdateStateDto } from './dto/update-state.dto.js';
import { GeographyService } from './geography.service.js';

@Controller('countries')
export class CountriesController {
  constructor(private readonly geographyService: GeographyService) {}

  @Post()
  @RequirePermissions('master_data.create')
  createCountry(
    @Body() dto: CreateCountryDto,
    @CurrentUser() user: AuthenticatedUser,
  ) {
    return this.geographyService.createCountry(dto, user.id);
  }

  @Get()
  @RequirePermissions('master_data.read')
  listCountries(@Query() query: ListCountriesQueryDto) {
    return this.geographyService.listCountries(query);
  }

  @Get(':id')
  @RequirePermissions('master_data.read')
  getCountryById(@Param('id', ParseUUIDPipe) id: string) {
    return this.geographyService.getCountryById(id);
  }

  @Patch(':id')
  @RequirePermissions('master_data.update')
  updateCountry(
    @Param('id', ParseUUIDPipe) id: string,
    @Body() dto: UpdateCountryDto,
    @CurrentUser() user: AuthenticatedUser,
  ) {
    return this.geographyService.updateCountry(id, dto, user.id);
  }

  @Patch(':id/deactivate')
  @RequirePermissions('master_data.deactivate')
  deactivateCountry(
    @Param('id', ParseUUIDPipe) id: string,
    @CurrentUser() user: AuthenticatedUser,
  ) {
    return this.geographyService.deactivateCountry(id, user.id);
  }
}

@Controller('states')
export class StatesController {
  constructor(private readonly geographyService: GeographyService) {}

  @Post()
  @RequirePermissions('master_data.create')
  createState(
    @Body() dto: CreateStateDto,
    @CurrentUser() user: AuthenticatedUser,
  ) {
    return this.geographyService.createState(dto, user.id);
  }

  @Get()
  @RequirePermissions('master_data.read')
  listStates(@Query() query: ListStatesQueryDto) {
    return this.geographyService.listStates(query);
  }

  @Get(':id')
  @RequirePermissions('master_data.read')
  getStateById(@Param('id', ParseUUIDPipe) id: string) {
    return this.geographyService.getStateById(id);
  }

  @Patch(':id')
  @RequirePermissions('master_data.update')
  updateState(
    @Param('id', ParseUUIDPipe) id: string,
    @Body() dto: UpdateStateDto,
    @CurrentUser() user: AuthenticatedUser,
  ) {
    return this.geographyService.updateState(id, dto, user.id);
  }

  @Patch(':id/deactivate')
  @RequirePermissions('master_data.deactivate')
  deactivateState(
    @Param('id', ParseUUIDPipe) id: string,
    @CurrentUser() user: AuthenticatedUser,
  ) {
    return this.geographyService.deactivateState(id, user.id);
  }
}

@Controller('cities')
export class CitiesController {
  constructor(private readonly geographyService: GeographyService) {}

  @Post()
  @RequirePermissions('master_data.create')
  createCity(
    @Body() dto: CreateCityDto,
    @CurrentUser() user: AuthenticatedUser,
  ) {
    return this.geographyService.createCity(dto, user.id);
  }

  @Get()
  @RequirePermissions('master_data.read')
  listCities(@Query() query: ListCitiesQueryDto) {
    return this.geographyService.listCities(query);
  }

  @Get(':id')
  @RequirePermissions('master_data.read')
  getCityById(@Param('id', ParseUUIDPipe) id: string) {
    return this.geographyService.getCityById(id);
  }

  @Patch(':id')
  @RequirePermissions('master_data.update')
  updateCity(
    @Param('id', ParseUUIDPipe) id: string,
    @Body() dto: UpdateCityDto,
    @CurrentUser() user: AuthenticatedUser,
  ) {
    return this.geographyService.updateCity(id, dto, user.id);
  }

  @Patch(':id/deactivate')
  @RequirePermissions('master_data.deactivate')
  deactivateCity(
    @Param('id', ParseUUIDPipe) id: string,
    @CurrentUser() user: AuthenticatedUser,
  ) {
    return this.geographyService.deactivateCity(id, user.id);
  }
}
