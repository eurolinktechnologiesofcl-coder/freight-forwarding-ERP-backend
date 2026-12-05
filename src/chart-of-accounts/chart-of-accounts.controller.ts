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
import { ChartOfAccountsService } from './chart-of-accounts.service.js';
import { CreateChartOfAccountDto } from './dto/create-chart-of-account.dto.js';
import { ListChartOfAccountsQueryDto } from './dto/list-chart-of-accounts-query.dto.js';
import { UpdateChartOfAccountDto } from './dto/update-chart-of-account.dto.js';

@Controller('chart-of-accounts')
export class ChartOfAccountsController {
  constructor(private readonly chartOfAccountsService: ChartOfAccountsService) {}

  @Post()
  @RequirePermissions('chart_of_accounts.create')
  createAccount(
    @Body() dto: CreateChartOfAccountDto,
    @CurrentUser() user: AuthenticatedUser,
  ) {
    return this.chartOfAccountsService.createAccount(dto, user.id);
  }

  @Get()
  @RequirePermissions('chart_of_accounts.read')
  listAccounts(@Query() query: ListChartOfAccountsQueryDto) {
    return this.chartOfAccountsService.listAccounts(query);
  }

  @Get(':id')
  @RequirePermissions('chart_of_accounts.read')
  getAccountById(@Param('id', ParseUUIDPipe) id: string) {
    return this.chartOfAccountsService.getAccountById(id);
  }

  @Patch(':id')
  @RequirePermissions('chart_of_accounts.update')
  updateAccount(
    @Param('id', ParseUUIDPipe) id: string,
    @Body() dto: UpdateChartOfAccountDto,
    @CurrentUser() user: AuthenticatedUser,
  ) {
    return this.chartOfAccountsService.updateAccount(id, dto, user.id);
  }

  @Patch(':id/deactivate')
  @RequirePermissions('chart_of_accounts.deactivate')
  deactivateAccount(
    @Param('id', ParseUUIDPipe) id: string,
    @CurrentUser() user: AuthenticatedUser,
  ) {
    return this.chartOfAccountsService.deactivateAccount(id, user.id);
  }
}
