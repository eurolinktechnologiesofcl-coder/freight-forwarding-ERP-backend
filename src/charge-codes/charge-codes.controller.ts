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
import { ChargeCodesService } from './charge-codes.service.js';
import { CreateChargeCodeDto } from './dto/create-charge-code.dto.js';
import { ListChargeCodesQueryDto } from './dto/list-charge-codes-query.dto.js';
import { UpdateChargeCodeDto } from './dto/update-charge-code.dto.js';

@Controller('charge-codes')
export class ChargeCodesController {
  constructor(private readonly chargeCodesService: ChargeCodesService) {}

  @Post()
  @RequirePermissions('master_data.create')
  createChargeCode(
    @Body() dto: CreateChargeCodeDto,
    @CurrentUser() user: AuthenticatedUser,
  ) {
    return this.chargeCodesService.createChargeCode(dto, user.id);
  }

  @Get()
  @RequirePermissions('master_data.read')
  listChargeCodes(@Query() query: ListChargeCodesQueryDto) {
    return this.chargeCodesService.listChargeCodes(query);
  }

  @Get(':id')
  @RequirePermissions('master_data.read')
  getChargeCodeById(@Param('id', ParseUUIDPipe) id: string) {
    return this.chargeCodesService.getChargeCodeById(id);
  }

  @Patch(':id')
  @RequirePermissions('master_data.update')
  updateChargeCode(
    @Param('id', ParseUUIDPipe) id: string,
    @Body() dto: UpdateChargeCodeDto,
    @CurrentUser() user: AuthenticatedUser,
  ) {
    return this.chargeCodesService.updateChargeCode(id, dto, user.id);
  }

  @Patch(':id/deactivate')
  @RequirePermissions('master_data.deactivate')
  deactivateChargeCode(
    @Param('id', ParseUUIDPipe) id: string,
    @CurrentUser() user: AuthenticatedUser,
  ) {
    return this.chargeCodesService.deactivateChargeCode(id, user.id);
  }
}
