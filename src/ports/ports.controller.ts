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
import { CreatePortDto } from './dto/create-port.dto.js';
import { ListPortsQueryDto } from './dto/list-ports-query.dto.js';
import { UpdatePortDto } from './dto/update-port.dto.js';
import { PortsService } from './ports.service.js';

@Controller('ports')
export class PortsController {
  constructor(private readonly portsService: PortsService) {}

  @Post()
  @RequirePermissions('master_data.create')
  createPort(
    @Body() dto: CreatePortDto,
    @CurrentUser() user: AuthenticatedUser,
  ) {
    return this.portsService.createPort(dto, user.id);
  }

  @Get()
  @RequirePermissions('master_data.read')
  listPorts(@Query() query: ListPortsQueryDto) {
    return this.portsService.listPorts(query);
  }

  @Get(':id')
  @RequirePermissions('master_data.read')
  getPortById(@Param('id', ParseUUIDPipe) id: string) {
    return this.portsService.getPortById(id);
  }

  @Patch(':id')
  @RequirePermissions('master_data.update')
  updatePort(
    @Param('id', ParseUUIDPipe) id: string,
    @Body() dto: UpdatePortDto,
    @CurrentUser() user: AuthenticatedUser,
  ) {
    return this.portsService.updatePort(id, dto, user.id);
  }

  @Patch(':id/deactivate')
  @RequirePermissions('master_data.deactivate')
  deactivatePort(
    @Param('id', ParseUUIDPipe) id: string,
    @CurrentUser() user: AuthenticatedUser,
  ) {
    return this.portsService.deactivatePort(id, user.id);
  }

  @Patch(':id/reactivate')
  @RequirePermissions('master_data.update')
  reactivatePort(
    @Param('id', ParseUUIDPipe) id: string,
    @CurrentUser() user: AuthenticatedUser,
  ) {
    return this.portsService.reactivatePort(id, user.id);
  }
}
