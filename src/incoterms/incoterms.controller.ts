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
import { CreateIncotermDto } from './dto/create-incoterm.dto.js';
import { ListIncotermsQueryDto } from './dto/list-incoterms-query.dto.js';
import { UpdateIncotermDto } from './dto/update-incoterm.dto.js';
import { IncotermsService } from './incoterms.service.js';

@Controller('incoterms')
export class IncotermsController {
  constructor(private readonly incotermsService: IncotermsService) {}

  @Post()
  @RequirePermissions('master_data.create')
  createIncoterm(
    @Body() dto: CreateIncotermDto,
    @CurrentUser() user: AuthenticatedUser,
  ) {
    return this.incotermsService.createIncoterm(dto, user.id);
  }

  @Get()
  @RequirePermissions('master_data.read')
  listIncoterms(@Query() query: ListIncotermsQueryDto) {
    return this.incotermsService.listIncoterms(query);
  }

  @Get(':id')
  @RequirePermissions('master_data.read')
  getIncotermById(@Param('id', ParseUUIDPipe) id: string) {
    return this.incotermsService.getIncotermById(id);
  }

  @Patch(':id')
  @RequirePermissions('master_data.update')
  updateIncoterm(
    @Param('id', ParseUUIDPipe) id: string,
    @Body() dto: UpdateIncotermDto,
    @CurrentUser() user: AuthenticatedUser,
  ) {
    return this.incotermsService.updateIncoterm(id, dto, user.id);
  }

  @Patch(':id/deactivate')
  @RequirePermissions('master_data.deactivate')
  deactivateIncoterm(
    @Param('id', ParseUUIDPipe) id: string,
    @CurrentUser() user: AuthenticatedUser,
  ) {
    return this.incotermsService.deactivateIncoterm(id, user.id);
  }
}
