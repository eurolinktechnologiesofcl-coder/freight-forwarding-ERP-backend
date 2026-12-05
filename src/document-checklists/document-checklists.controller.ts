import {
  Body,
  Controller,
  Get,
  Param,
  ParseBoolPipe,
  ParseUUIDPipe,
  Patch,
  Post,
  Query,
} from '@nestjs/common';
import type { TransportMode } from '@prisma/client';
import { CurrentUser } from '../auth/decorators/current-user.decorator.js';
import { RequirePermissions } from '../auth/decorators/require-permissions.decorator.js';
import type { AuthenticatedUser } from '../auth/strategies/jwt.strategy.js';
import { DocumentChecklistsService } from './document-checklists.service.js';
import { CreateChecklistRuleDto } from './dto/create-checklist-rule.dto.js';
import { UpdateChecklistRuleDto } from './dto/update-checklist-rule.dto.js';
import { WaiverDecisionDto } from './dto/waiver-decision.dto.js';
import { WaiverRequestDto } from './dto/waiver-request.dto.js';

@Controller('document-checklist-rules')
export class DocumentChecklistRulesController {
  constructor(private readonly checklistsService: DocumentChecklistsService) {}

  @Post()
  @RequirePermissions('document_checklists.manage')
  createRule(
    @Body() dto: CreateChecklistRuleDto,
    @CurrentUser() user: AuthenticatedUser,
  ) {
    return this.checklistsService.createRule(dto, user.id);
  }

  @Get()
  @RequirePermissions('document_checklists.manage')
  listRules(
    @Query('documentType') documentType?: string,
    @Query('mode') mode?: TransportMode,
    @Query('isActive', new ParseBoolPipe({ optional: true })) isActive?: boolean,
  ) {
    return this.checklistsService.listRules({ documentType, mode, isActive });
  }

  @Patch(':ruleId')
  @RequirePermissions('document_checklists.manage')
  updateRule(
    @Param('ruleId', ParseUUIDPipe) ruleId: string,
    @Body() dto: UpdateChecklistRuleDto,
    @CurrentUser() user: AuthenticatedUser,
  ) {
    return this.checklistsService.updateRule(ruleId, dto, user.id);
  }
}

@Controller('jobs/:jobId/checklist')
export class JobDocumentChecklistsController {
  constructor(private readonly checklistsService: DocumentChecklistsService) {}

  @Post('generate')
  @RequirePermissions('document_checklists.manage')
  generateChecklist(
    @Param('jobId', ParseUUIDPipe) jobId: string,
    @CurrentUser() user: AuthenticatedUser,
  ) {
    return this.checklistsService.generateJobChecklist(jobId, user.id);
  }

  @Get()
  @RequirePermissions('documents.read')
  getChecklist(@Param('jobId', ParseUUIDPipe) jobId: string) {
    return this.checklistsService.getJobChecklist(jobId);
  }

  @Get(':itemId/waiver-logs')
  @RequirePermissions('documents.read')
  listWaiverLogs(
    @Param('jobId', ParseUUIDPipe) jobId: string,
    @Param('itemId', ParseUUIDPipe) itemId: string,
  ) {
    return this.checklistsService.listWaiverLogs(jobId, itemId);
  }

  @Post(':itemId/waive-request')
  @RequirePermissions('document_checklists.waive_request')
  requestWaiver(
    @Param('jobId', ParseUUIDPipe) jobId: string,
    @Param('itemId', ParseUUIDPipe) itemId: string,
    @Body() dto: WaiverRequestDto,
    @CurrentUser() user: AuthenticatedUser,
  ) {
    return this.checklistsService.requestWaiver(jobId, itemId, dto, user.id);
  }

  @Post(':itemId/waive-approve')
  @RequirePermissions('document_checklists.waive_approve')
  approveWaiver(
    @Param('jobId', ParseUUIDPipe) jobId: string,
    @Param('itemId', ParseUUIDPipe) itemId: string,
    @Body() dto: WaiverDecisionDto,
    @CurrentUser() user: AuthenticatedUser,
  ) {
    return this.checklistsService.approveWaiver(jobId, itemId, dto, user.id);
  }

  @Post(':itemId/waive-reject')
  @RequirePermissions('document_checklists.waive_reject')
  rejectWaiver(
    @Param('jobId', ParseUUIDPipe) jobId: string,
    @Param('itemId', ParseUUIDPipe) itemId: string,
    @Body() dto: WaiverDecisionDto,
    @CurrentUser() user: AuthenticatedUser,
  ) {
    return this.checklistsService.rejectWaiver(jobId, itemId, dto, user.id);
  }
}
