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
import { CurrenciesService } from './currencies.service.js';
import { CreateCurrencyDto } from './dto/create-currency.dto.js';
import { ListCurrenciesQueryDto } from './dto/list-currencies-query.dto.js';
import { UpdateCurrencyDto } from './dto/update-currency.dto.js';

@Controller('currencies')
export class CurrenciesController {
  constructor(private readonly currenciesService: CurrenciesService) {}

  @Post()
  @RequirePermissions('currencies.create')
  createCurrency(
    @Body() dto: CreateCurrencyDto,
    @CurrentUser() user: AuthenticatedUser,
  ) {
    return this.currenciesService.createCurrency(dto, user.id);
  }

  @Get()
  @RequirePermissions('currencies.read')
  listCurrencies(@Query() query: ListCurrenciesQueryDto) {
    return this.currenciesService.listCurrencies(query);
  }

  @Get(':id')
  @RequirePermissions('currencies.read')
  getCurrencyById(@Param('id', ParseUUIDPipe) id: string) {
    return this.currenciesService.getCurrencyById(id);
  }

  @Patch(':id')
  @RequirePermissions('currencies.update')
  updateCurrency(
    @Param('id', ParseUUIDPipe) id: string,
    @Body() dto: UpdateCurrencyDto,
    @CurrentUser() user: AuthenticatedUser,
  ) {
    return this.currenciesService.updateCurrency(id, dto, user.id);
  }

  @Patch(':id/set-base')
  @RequirePermissions('currencies.update')
  setBaseCurrency(
    @Param('id', ParseUUIDPipe) id: string,
    @CurrentUser() user: AuthenticatedUser,
  ) {
    return this.currenciesService.setBaseCurrency(id, user.id);
  }

  @Patch(':id/deactivate')
  @RequirePermissions('currencies.deactivate')
  deactivateCurrency(
    @Param('id', ParseUUIDPipe) id: string,
    @CurrentUser() user: AuthenticatedUser,
  ) {
    return this.currenciesService.deactivateCurrency(id, user.id);
  }
}
