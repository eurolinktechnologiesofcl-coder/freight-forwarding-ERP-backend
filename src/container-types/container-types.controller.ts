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
import { ContainerTypesService } from './container-types.service.js';
import { CreateContainerTypeDto } from './dto/create-container-type.dto.js';
import { ListContainerTypesQueryDto } from './dto/list-container-types-query.dto.js';
import { UpdateContainerTypeDto } from './dto/update-container-type.dto.js';

@Controller('container-types')
export class ContainerTypesController {
  constructor(private readonly containerTypesService: ContainerTypesService) {}

  @Post()
  @RequirePermissions('master_data.create')
  createContainerType(
    @Body() dto: CreateContainerTypeDto,
    @CurrentUser() user: AuthenticatedUser,
  ) {
    return this.containerTypesService.createContainerType(dto, user.id);
  }

  @Get()
  @RequirePermissions('master_data.read')
  listContainerTypes(@Query() query: ListContainerTypesQueryDto) {
    return this.containerTypesService.listContainerTypes(query);
  }

  @Get(':id')
  @RequirePermissions('master_data.read')
  getContainerTypeById(@Param('id', ParseUUIDPipe) id: string) {
    return this.containerTypesService.getContainerTypeById(id);
  }

  @Patch(':id')
  @RequirePermissions('master_data.update')
  updateContainerType(
    @Param('id', ParseUUIDPipe) id: string,
    @Body() dto: UpdateContainerTypeDto,
    @CurrentUser() user: AuthenticatedUser,
  ) {
    return this.containerTypesService.updateContainerType(id, dto, user.id);
  }

  @Patch(':id/deactivate')
  @RequirePermissions('master_data.deactivate')
  deactivateContainerType(
    @Param('id', ParseUUIDPipe) id: string,
    @CurrentUser() user: AuthenticatedUser,
  ) {
    return this.containerTypesService.deactivateContainerType(id, user.id);
  }
}
