import {
  Body,
  Controller,
  Get,
  Param,
  ParseUUIDPipe,
  Patch,
  Post,
  Put,
  Query,
} from '@nestjs/common';
import { CurrentUser } from '../auth/decorators/current-user.decorator.js';
import { RequirePermissions } from '../auth/decorators/require-permissions.decorator.js';
import type { AuthenticatedUser } from '../auth/strategies/jwt.strategy.js';
import { CreateVendorDto } from './dto/create-vendor.dto.js';
import { ListVendorsQueryDto } from './dto/list-vendors-query.dto.js';
import { SetDefaultVendorCurrencyDto } from './dto/set-default-vendor-currency.dto.js';
import { UpdateVendorDto } from './dto/update-vendor.dto.js';
import { UpsertVendorCurrencyDto } from './dto/upsert-vendor-currency.dto.js';
import { VendorsService } from './vendors.service.js';

@Controller('vendors')
export class VendorsController {
  constructor(private readonly vendorsService: VendorsService) {}

  @Post()
  @RequirePermissions('vendors.create')
  createVendor(
    @Body() dto: CreateVendorDto,
    @CurrentUser() user: AuthenticatedUser,
  ) {
    return this.vendorsService.createVendor(dto, user.id);
  }

  @Get()
  @RequirePermissions('vendors.read')
  listVendors(@Query() query: ListVendorsQueryDto) {
    return this.vendorsService.listVendors(query);
  }

  @Get(':id')
  @RequirePermissions('vendors.read')
  getVendorById(@Param('id', ParseUUIDPipe) id: string) {
    return this.vendorsService.getVendorById(id);
  }

  @Patch(':id')
  @RequirePermissions('vendors.update')
  updateVendor(
    @Param('id', ParseUUIDPipe) id: string,
    @Body() dto: UpdateVendorDto,
    @CurrentUser() user: AuthenticatedUser,
  ) {
    return this.vendorsService.updateVendor(id, dto, user.id);
  }

  @Patch(':id/deactivate')
  @RequirePermissions('vendors.deactivate')
  deactivateVendor(
    @Param('id', ParseUUIDPipe) id: string,
    @CurrentUser() user: AuthenticatedUser,
  ) {
    return this.vendorsService.deactivateVendor(id, user.id);
  }

  @Patch(':id/reactivate')
  @RequirePermissions('vendors.update')
  reactivateVendor(
    @Param('id', ParseUUIDPipe) id: string,
    @CurrentUser() user: AuthenticatedUser,
  ) {
    return this.vendorsService.reactivateVendor(id, user.id);
  }

  @Put(':id/currencies')
  @RequirePermissions('vendors.update')
  upsertVendorCurrency(
    @Param('id', ParseUUIDPipe) id: string,
    @Body() dto: UpsertVendorCurrencyDto,
    @CurrentUser() user: AuthenticatedUser,
  ) {
    return this.vendorsService.upsertVendorCurrency(id, dto, user.id);
  }

  @Patch(':id/currencies/:currencyId/deactivate')
  @RequirePermissions('vendors.update')
  deactivateVendorCurrency(
    @Param('id', ParseUUIDPipe) id: string,
    @Param('currencyId', ParseUUIDPipe) currencyId: string,
    @CurrentUser() user: AuthenticatedUser,
  ) {
    return this.vendorsService.deactivateVendorCurrency(
      id,
      currencyId,
      user.id,
    );
  }

  @Patch(':id/default-currency')
  @RequirePermissions('vendors.update')
  setDefaultCurrency(
    @Param('id', ParseUUIDPipe) id: string,
    @Body() dto: SetDefaultVendorCurrencyDto,
    @CurrentUser() user: AuthenticatedUser,
  ) {
    return this.vendorsService.setDefaultCurrency(id, dto, user.id);
  }
}
