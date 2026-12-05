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
import { AccountingPeriodsService } from './accounting-periods.service.js';
import { CreateAccountingPeriodDto } from './dto/create-accounting-period.dto.js';
import { GenerateMonthlyPeriodsDto } from './dto/generate-monthly-periods.dto.js';
import { ListAccountingPeriodsQueryDto } from './dto/list-accounting-periods-query.dto.js';
import { ReopenAccountingPeriodDto } from './dto/reopen-accounting-period.dto.js';
import { UpdateAccountingPeriodDto } from './dto/update-accounting-period.dto.js';

@Controller('accounting-periods')
export class AccountingPeriodsController {
  constructor(private readonly accountingPeriodsService: AccountingPeriodsService) {}

  @Post('generate-monthly')
  @RequirePermissions('periods.create')
  generateMonthlyPeriods(
    @Body() dto: GenerateMonthlyPeriodsDto,
    @CurrentUser() user: AuthenticatedUser,
  ) {
    return this.accountingPeriodsService.generateMonthlyPeriods(dto, user.id);
  }

  @Post()
  @RequirePermissions('periods.create')
  createPeriod(
    @Body() dto: CreateAccountingPeriodDto,
    @CurrentUser() user: AuthenticatedUser,
  ) {
    return this.accountingPeriodsService.createPeriod(dto, user.id);
  }

  @Get()
  @RequirePermissions('periods.read')
  listPeriods(@Query() query: ListAccountingPeriodsQueryDto) {
    return this.accountingPeriodsService.listPeriods(query);
  }

  @Get(':id')
  @RequirePermissions('periods.read')
  getPeriodById(@Param('id', ParseUUIDPipe) id: string) {
    return this.accountingPeriodsService.getPeriodById(id);
  }

  @Patch(':id')
  @RequirePermissions('periods.update')
  updatePeriod(
    @Param('id', ParseUUIDPipe) id: string,
    @Body() dto: UpdateAccountingPeriodDto,
    @CurrentUser() user: AuthenticatedUser,
  ) {
    return this.accountingPeriodsService.updatePeriod(id, dto, user.id);
  }

  @Patch(':id/close')
  @RequirePermissions('periods.close')
  closePeriod(
    @Param('id', ParseUUIDPipe) id: string,
    @CurrentUser() user: AuthenticatedUser,
  ) {
    return this.accountingPeriodsService.closePeriod(id, user.id);
  }

  @Patch(':id/reopen')
  @RequirePermissions('periods.reopen')
  reopenPeriod(
    @Param('id', ParseUUIDPipe) id: string,
    @Body() dto: ReopenAccountingPeriodDto,
    @CurrentUser() user: AuthenticatedUser,
  ) {
    return this.accountingPeriodsService.reopenPeriod(id, dto, user.id);
  }
}
