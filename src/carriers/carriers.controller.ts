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
import { CarriersService } from './carriers.service.js';
import { CreateCarrierDto } from './dto/create-carrier.dto.js';
import { ListCarriersQueryDto } from './dto/list-carriers-query.dto.js';
import { UpdateCarrierDto } from './dto/update-carrier.dto.js';

@Controller('carriers')
export class CarriersController {
  constructor(private readonly carriersService: CarriersService) {}

  @Post()
  @RequirePermissions('carriers.create')
  createCarrier(
    @Body() dto: CreateCarrierDto,
    @CurrentUser() user: AuthenticatedUser,
  ) {
    return this.carriersService.createCarrier(dto, user.id);
  }

  @Get()
  @RequirePermissions('carriers.read')
  listCarriers(@Query() query: ListCarriersQueryDto) {
    return this.carriersService.listCarriers(query);
  }

  @Get(':id')
  @RequirePermissions('carriers.read')
  getCarrierById(@Param('id', ParseUUIDPipe) id: string) {
    return this.carriersService.getCarrierById(id);
  }

  @Patch(':id')
  @RequirePermissions('carriers.update')
  updateCarrier(
    @Param('id', ParseUUIDPipe) id: string,
    @Body() dto: UpdateCarrierDto,
    @CurrentUser() user: AuthenticatedUser,
  ) {
    return this.carriersService.updateCarrier(id, dto, user.id);
  }

  @Patch(':id/deactivate')
  @RequirePermissions('carriers.deactivate')
  deactivateCarrier(
    @Param('id', ParseUUIDPipe) id: string,
    @CurrentUser() user: AuthenticatedUser,
  ) {
    return this.carriersService.deactivateCarrier(id, user.id);
  }
}
