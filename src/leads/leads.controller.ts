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
import { AssignLeadDto } from './dto/assign-lead.dto.js';
import { ConvertLeadDto } from './dto/convert-lead.dto.js';
import { CreateLeadDto } from './dto/create-lead.dto.js';
import { ListLeadsQueryDto } from './dto/list-leads-query.dto.js';
import { UpdateLeadDto } from './dto/update-lead.dto.js';
import { LeadsService } from './leads.service.js';

@Controller('leads')
export class LeadsController {
  constructor(private readonly leadsService: LeadsService) {}

  @Post()
  @RequirePermissions('leads.create')
  createLead(
    @Body() dto: CreateLeadDto,
    @CurrentUser() user: AuthenticatedUser,
  ) {
    return this.leadsService.createLead(dto, user.id);
  }

  @Get()
  @RequirePermissions('leads.read')
  listLeads(@Query() query: ListLeadsQueryDto) {
    return this.leadsService.listLeads(query);
  }

  @Get(':id')
  @RequirePermissions('leads.read')
  getLeadById(@Param('id', ParseUUIDPipe) id: string) {
    return this.leadsService.getLeadById(id);
  }

  @Patch(':id')
  @RequirePermissions('leads.update')
  updateLead(
    @Param('id', ParseUUIDPipe) id: string,
    @Body() dto: UpdateLeadDto,
    @CurrentUser() user: AuthenticatedUser,
  ) {
    return this.leadsService.updateLead(id, dto, user.id);
  }

  @Patch(':id/assign')
  @RequirePermissions('leads.assign')
  assignLead(
    @Param('id', ParseUUIDPipe) id: string,
    @Body() dto: AssignLeadDto,
    @CurrentUser() user: AuthenticatedUser,
  ) {
    return this.leadsService.assignLead(id, dto, user.id);
  }

  @Patch(':id/archive')
  @RequirePermissions('leads.archive')
  archiveLead(
    @Param('id', ParseUUIDPipe) id: string,
    @CurrentUser() user: AuthenticatedUser,
  ) {
    return this.leadsService.archiveLead(id, user.id);
  }

  @Get(':id/matching-agents')
  @RequirePermissions('leads.read')
  getMatchingAgents(@Param('id', ParseUUIDPipe) id: string) {
    return this.leadsService.getMatchingAgents(id);
  }

  @Get(':id/email-logs')
  @RequirePermissions('leads.read')
  listEmailLogs(@Param('id', ParseUUIDPipe) id: string) {
    return this.leadsService.listEmailLogs(id);
  }

  @Post(':id/email-logs/:logId/retry')
  @RequirePermissions('leads.update')
  retryEmailLog(
    @Param('id', ParseUUIDPipe) id: string,
    @Param('logId', ParseUUIDPipe) logId: string,
    @CurrentUser() user: AuthenticatedUser,
  ) {
    return this.leadsService.retryEmailLog(id, logId, user.id);
  }

  @Post(':id/convert')
  @RequirePermissions('leads.convert')
  convertToEnquiry(
    @Param('id', ParseUUIDPipe) id: string,
    @Body() dto: ConvertLeadDto,
    @CurrentUser() user: AuthenticatedUser,
  ) {
    return this.leadsService.convertToEnquiry(id, dto, user.id);
  }
}
