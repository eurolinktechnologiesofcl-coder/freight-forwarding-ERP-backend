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
import { CreateExchangeRateDto } from './dto/create-exchange-rate.dto.js';
import { EffectiveExchangeRateQueryDto } from './dto/effective-exchange-rate-query.dto.js';
import { ListExchangeRatesQueryDto } from './dto/list-exchange-rates-query.dto.js';
import { UpdateExchangeRateDto } from './dto/update-exchange-rate.dto.js';
import { ExchangeRatesService } from './exchange-rates.service.js';

@Controller('exchange-rates')
export class ExchangeRatesController {
  constructor(private readonly exchangeRatesService: ExchangeRatesService) {}

  @Post()
  @RequirePermissions('exchange_rates.create')
  createExchangeRate(
    @Body() dto: CreateExchangeRateDto,
    @CurrentUser() user: AuthenticatedUser,
  ) {
    return this.exchangeRatesService.createExchangeRate(dto, user.id);
  }

  @Get()
  @RequirePermissions('exchange_rates.read')
  listExchangeRates(@Query() query: ListExchangeRatesQueryDto) {
    return this.exchangeRatesService.listExchangeRates(query);
  }

  @Get('effective')
  @RequirePermissions('exchange_rates.read')
  getEffectiveExchangeRate(@Query() query: EffectiveExchangeRateQueryDto) {
    return this.exchangeRatesService.getEffectiveExchangeRate(query);
  }

  @Get(':id')
  @RequirePermissions('exchange_rates.read')
  getExchangeRateById(@Param('id', ParseUUIDPipe) id: string) {
    return this.exchangeRatesService.getExchangeRateById(id);
  }

  @Patch(':id')
  @RequirePermissions('exchange_rates.update')
  updateExchangeRate(
    @Param('id', ParseUUIDPipe) id: string,
    @Body() dto: UpdateExchangeRateDto,
    @CurrentUser() user: AuthenticatedUser,
  ) {
    return this.exchangeRatesService.updateExchangeRate(id, dto, user.id);
  }
}
