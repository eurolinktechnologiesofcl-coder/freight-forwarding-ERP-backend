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
import { AgentsService } from './agents.service.js';
import { CreateAgentCoverageDto } from './dto/create-agent-coverage.dto.js';
import { CreateAgentEmailDto } from './dto/create-agent-email.dto.js';
import { CreateAgentDto } from './dto/create-agent.dto.js';
import { ListAgentsQueryDto } from './dto/list-agents-query.dto.js';
import { UpdateAgentCoverageDto } from './dto/update-agent-coverage.dto.js';
import { UpdateAgentEmailDto } from './dto/update-agent-email.dto.js';
import { UpdateAgentDto } from './dto/update-agent.dto.js';

@Controller('agents')
export class AgentsController {
  constructor(private readonly agentsService: AgentsService) {}

  @Post()
  @RequirePermissions('agents.create')
  createAgent(
    @Body() dto: CreateAgentDto,
    @CurrentUser() user: AuthenticatedUser,
  ) {
    return this.agentsService.createAgent(dto, user.id);
  }

  @Get()
  @RequirePermissions('agents.read')
  listAgents(@Query() query: ListAgentsQueryDto) {
    return this.agentsService.listAgents(query);
  }

  @Get(':id')
  @RequirePermissions('agents.read')
  getAgentById(@Param('id', ParseUUIDPipe) id: string) {
    return this.agentsService.getAgentById(id);
  }

  @Patch(':id')
  @RequirePermissions('agents.update')
  updateAgent(
    @Param('id', ParseUUIDPipe) id: string,
    @Body() dto: UpdateAgentDto,
    @CurrentUser() user: AuthenticatedUser,
  ) {
    return this.agentsService.updateAgent(id, dto, user.id);
  }

  @Patch(':id/deactivate')
  @RequirePermissions('agents.deactivate')
  deactivateAgent(
    @Param('id', ParseUUIDPipe) id: string,
    @CurrentUser() user: AuthenticatedUser,
  ) {
    return this.agentsService.deactivateAgent(id, user.id);
  }

  @Patch(':id/activate')
  @RequirePermissions('agents.deactivate')
  activateAgent(
    @Param('id', ParseUUIDPipe) id: string,
    @CurrentUser() user: AuthenticatedUser,
  ) {
    return this.agentsService.activateAgent(id, user.id);
  }

  @Post(':id/emails')
  @RequirePermissions('agents.update')
  addAgentEmail(
    @Param('id', ParseUUIDPipe) id: string,
    @Body() dto: CreateAgentEmailDto,
    @CurrentUser() user: AuthenticatedUser,
  ) {
    return this.agentsService.addAgentEmail(id, dto, user.id);
  }

  @Patch(':id/emails/:emailId')
  @RequirePermissions('agents.update')
  updateAgentEmail(
    @Param('id', ParseUUIDPipe) id: string,
    @Param('emailId', ParseUUIDPipe) emailId: string,
    @Body() dto: UpdateAgentEmailDto,
    @CurrentUser() user: AuthenticatedUser,
  ) {
    return this.agentsService.updateAgentEmail(id, emailId, dto, user.id);
  }

  @Patch(':id/emails/:emailId/deactivate')
  @RequirePermissions('agents.update')
  deactivateAgentEmail(
    @Param('id', ParseUUIDPipe) id: string,
    @Param('emailId', ParseUUIDPipe) emailId: string,
    @CurrentUser() user: AuthenticatedUser,
  ) {
    return this.agentsService.deactivateAgentEmail(id, emailId, user.id);
  }

  @Post(':id/coverages')
  @RequirePermissions('agent_coverage.create')
  addAgentCoverage(
    @Param('id', ParseUUIDPipe) id: string,
    @Body() dto: CreateAgentCoverageDto,
    @CurrentUser() user: AuthenticatedUser,
  ) {
    return this.agentsService.addAgentCoverage(id, dto, user.id);
  }

  @Patch(':id/coverages/:coverageId')
  @RequirePermissions('agent_coverage.update')
  updateAgentCoverage(
    @Param('id', ParseUUIDPipe) id: string,
    @Param('coverageId', ParseUUIDPipe) coverageId: string,
    @Body() dto: UpdateAgentCoverageDto,
    @CurrentUser() user: AuthenticatedUser,
  ) {
    return this.agentsService.updateAgentCoverage(
      id,
      coverageId,
      dto,
      user.id,
    );
  }

  @Patch(':id/coverages/:coverageId/deactivate')
  @RequirePermissions('agent_coverage.update')
  deactivateAgentCoverage(
    @Param('id', ParseUUIDPipe) id: string,
    @Param('coverageId', ParseUUIDPipe) coverageId: string,
    @CurrentUser() user: AuthenticatedUser,
  ) {
    return this.agentsService.deactivateAgentCoverage(id, coverageId, user.id);
  }
}
