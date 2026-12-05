import { Body, Controller, Get, Patch } from '@nestjs/common';
import { CurrentUser } from '../auth/decorators/current-user.decorator.js';
import { RequirePermissions } from '../auth/decorators/require-permissions.decorator.js';
import type { AuthenticatedUser } from '../auth/strategies/jwt.strategy.js';
import { UpdateJournalWorkflowPolicyDto } from './dto/update-journal-workflow-policy.dto.js';
import { SystemSettingsService } from './system-settings.service.js';

@Controller('system-settings')
export class SystemSettingsController {
  constructor(private readonly systemSettingsService: SystemSettingsService) {}

  @Get('journal-workflow-policy')
  @RequirePermissions('settings.read')
  getJournalWorkflowPolicy() {
    return this.systemSettingsService.getJournalWorkflowPolicy();
  }

  @Patch('journal-workflow-policy')
  @RequirePermissions('settings.update')
  updateJournalWorkflowPolicy(
    @Body() dto: UpdateJournalWorkflowPolicyDto,
    @CurrentUser() user: AuthenticatedUser,
  ) {
    return this.systemSettingsService.updateJournalWorkflowPolicy(dto, user.id);
  }
}
