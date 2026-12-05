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
import { CreateTaxTypeDto } from './dto/create-tax-type.dto.js';
import { ListTaxTypesQueryDto } from './dto/list-tax-types-query.dto.js';
import { UpdateTaxTypeDto } from './dto/update-tax-type.dto.js';
import { TaxTypesService } from './tax-types.service.js';

@Controller('tax-types')
export class TaxTypesController {
  constructor(private readonly taxTypesService: TaxTypesService) {}

  @Post()
  @RequirePermissions('taxes.create')
  createTaxType(
    @Body() dto: CreateTaxTypeDto,
    @CurrentUser() user: AuthenticatedUser,
  ) {
    return this.taxTypesService.createTaxType(dto, user.id);
  }

  @Get()
  @RequirePermissions('taxes.read')
  listTaxTypes(@Query() query: ListTaxTypesQueryDto) {
    return this.taxTypesService.listTaxTypes(query);
  }

  @Get(':id')
  @RequirePermissions('taxes.read')
  getTaxTypeById(@Param('id', ParseUUIDPipe) id: string) {
    return this.taxTypesService.getTaxTypeById(id);
  }

  @Patch(':id')
  @RequirePermissions('taxes.update')
  updateTaxType(
    @Param('id', ParseUUIDPipe) id: string,
    @Body() dto: UpdateTaxTypeDto,
    @CurrentUser() user: AuthenticatedUser,
  ) {
    return this.taxTypesService.updateTaxType(id, dto, user.id);
  }

  @Patch(':id/deactivate')
  @RequirePermissions('taxes.deactivate')
  deactivateTaxType(
    @Param('id', ParseUUIDPipe) id: string,
    @CurrentUser() user: AuthenticatedUser,
  ) {
    return this.taxTypesService.deactivateTaxType(id, user.id);
  }
}
