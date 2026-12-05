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
import { CreateFiscalYearDto } from './dto/create-fiscal-year.dto.js';
import { ListFiscalYearsQueryDto } from './dto/list-fiscal-years-query.dto.js';
import { UpdateFiscalYearDto } from './dto/update-fiscal-year.dto.js';
import { FiscalYearsService } from './fiscal-years.service.js';

@Controller('fiscal-years')
export class FiscalYearsController {
  constructor(private readonly fiscalYearsService: FiscalYearsService) {}

  @Post()
  @RequirePermissions('fiscal_years.create')
  createFiscalYear(
    @Body() dto: CreateFiscalYearDto,
    @CurrentUser() user: AuthenticatedUser,
  ) {
    return this.fiscalYearsService.createFiscalYear(dto, user.id);
  }

  @Get()
  @RequirePermissions('fiscal_years.read')
  listFiscalYears(@Query() query: ListFiscalYearsQueryDto) {
    return this.fiscalYearsService.listFiscalYears(query);
  }

  @Get(':id')
  @RequirePermissions('fiscal_years.read')
  getFiscalYearById(@Param('id', ParseUUIDPipe) id: string) {
    return this.fiscalYearsService.getFiscalYearById(id);
  }

  @Patch(':id')
  @RequirePermissions('fiscal_years.update')
  updateFiscalYear(
    @Param('id', ParseUUIDPipe) id: string,
    @Body() dto: UpdateFiscalYearDto,
    @CurrentUser() user: AuthenticatedUser,
  ) {
    return this.fiscalYearsService.updateFiscalYear(id, dto, user.id);
  }
}
