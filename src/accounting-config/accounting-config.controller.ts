import { Body, Controller, Get, Patch, Post } from '@nestjs/common';
import { CurrentUser } from '../auth/decorators/current-user.decorator.js';
import { RequirePermissions } from '../auth/decorators/require-permissions.decorator.js';
import type { AuthenticatedUser } from '../auth/strategies/jwt.strategy.js';
import { AccountingConfigService } from './accounting-config.service.js';
import { CreateAccountingConfigDto } from './dto/create-accounting-config.dto.js';
import { UpdateAccountingConfigDto } from './dto/update-accounting-config.dto.js';

@Controller('accounting-config')
export class AccountingConfigController {
  constructor(private readonly accountingConfigService: AccountingConfigService) {}

  @Get()
  @RequirePermissions('accounting_config.read')
  getActiveConfig() {
    return this.accountingConfigService.getActiveConfig();
  }

  @Post()
  @RequirePermissions('accounting_config.update')
  createConfig(
    @Body() dto: CreateAccountingConfigDto,
    @CurrentUser() user: AuthenticatedUser,
  ) {
    return this.accountingConfigService.createConfig(dto, user.id);
  }

  @Patch()
  @RequirePermissions('accounting_config.update')
  updateConfig(
    @Body() dto: UpdateAccountingConfigDto,
    @CurrentUser() user: AuthenticatedUser,
  ) {
    return this.accountingConfigService.updateConfig(dto, user.id);
  }
}
