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
import { CreateVendorRateCardDto } from './dto/create-vendor-rate-card.dto.js';
import { ListVendorRateCardsQueryDto } from './dto/list-vendor-rate-cards-query.dto.js';
import { UpdateVendorRateCardDto } from './dto/update-vendor-rate-card.dto.js';
import { VendorRateCardsService } from './vendor-rate-cards.service.js';

@Controller('vendor-rate-cards')
export class VendorRateCardsController {
  constructor(
    private readonly vendorRateCardsService: VendorRateCardsService,
  ) {}

  @Post()
  @RequirePermissions('vendors.create')
  createRateCard(
    @Body() dto: CreateVendorRateCardDto,
    @CurrentUser() user: AuthenticatedUser,
  ) {
    return this.vendorRateCardsService.createRateCard(dto, user.id);
  }

  @Get()
  @RequirePermissions('vendors.read')
  listRateCards(@Query() query: ListVendorRateCardsQueryDto) {
    return this.vendorRateCardsService.listRateCards(query);
  }

  @Get(':id')
  @RequirePermissions('vendors.read')
  getRateCardById(@Param('id', ParseUUIDPipe) id: string) {
    return this.vendorRateCardsService.getRateCardById(id);
  }

  @Patch(':id')
  @RequirePermissions('vendors.update')
  updateRateCard(
    @Param('id', ParseUUIDPipe) id: string,
    @Body() dto: UpdateVendorRateCardDto,
    @CurrentUser() user: AuthenticatedUser,
  ) {
    return this.vendorRateCardsService.updateRateCard(id, dto, user.id);
  }

  @Patch(':id/deactivate')
  @RequirePermissions('vendors.deactivate')
  deactivateRateCard(
    @Param('id', ParseUUIDPipe) id: string,
    @CurrentUser() user: AuthenticatedUser,
  ) {
    return this.vendorRateCardsService.deactivateRateCard(id, user.id);
  }
}
