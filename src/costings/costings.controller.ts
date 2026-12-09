import {
  Body,
  Controller,
  Get,
  HttpCode,
  HttpStatus,
  Param,
  ParseUUIDPipe,
  Patch,
  Post,
  Query,
} from '@nestjs/common';
import { CurrentUser } from '../auth/decorators/current-user.decorator.js';
import { RequirePermissions } from '../auth/decorators/require-permissions.decorator.js';
import type { AuthenticatedUser } from '../auth/strategies/jwt.strategy.js';
import { CostingsService } from './costings.service.js';
import { CreateCostingVersionDto } from './dto/create-costing-version.dto.js';
import { CreateCostingDto } from './dto/create-costing.dto.js';
import { ListCostingsQueryDto } from './dto/list-costings-query.dto.js';
import { UpdateCostingVersionDto } from './dto/update-costing-version.dto.js';

@Controller('costings')
export class CostingsController {
  constructor(private readonly costingsService: CostingsService) {}

  @Post()
  @RequirePermissions('costings.create')
  createCosting(
    @Body() dto: CreateCostingDto,
    @CurrentUser() user: AuthenticatedUser,
  ) {
    return this.costingsService.createCosting(dto, user.id);
  }

  @Get()
  @RequirePermissions('costings.read')
  listCostings(@Query() query: ListCostingsQueryDto) {
    return this.costingsService.listCostings(query);
  }

  @Get(':id')
  @RequirePermissions('costings.read')
  getCostingById(@Param('id', ParseUUIDPipe) id: string) {
    return this.costingsService.getCostingById(id);
  }

  @Post(':id/versions')
  @RequirePermissions('costings.create')
  createVersion(
    @Param('id', ParseUUIDPipe) id: string,
    @Body() dto: CreateCostingVersionDto,
    @CurrentUser() user: AuthenticatedUser,
  ) {
    return this.costingsService.createVersion(id, dto, user.id);
  }

  @Patch(':id/versions/:versionId')
  @RequirePermissions('costings.update')
  updateDraftVersion(
    @Param('id', ParseUUIDPipe) id: string,
    @Param('versionId', ParseUUIDPipe) versionId: string,
    @Body() dto: UpdateCostingVersionDto,
    @CurrentUser() user: AuthenticatedUser,
  ) {
    return this.costingsService.updateDraftVersion(id, versionId, dto, user.id);
  }

  @Post(':id/versions/:versionId/submit')
  @HttpCode(HttpStatus.OK)
  @RequirePermissions('costings.update')
  submitVersionForApproval(
    @Param('id', ParseUUIDPipe) id: string,
    @Param('versionId', ParseUUIDPipe) versionId: string,
    @CurrentUser() user: AuthenticatedUser,
  ) {
    return this.costingsService.submitVersionForApproval(
      id,
      versionId,
      user.id,
    );
  }
}
