import {
  Body,
  Controller,
  Get,
  HttpCode,
  HttpStatus,
  Param,
  ParseUUIDPipe,
  Post,
  Query,
} from '@nestjs/common';
import { CurrentUser } from '../auth/decorators/current-user.decorator.js';
import { RequirePermissions } from '../auth/decorators/require-permissions.decorator.js';
import type { AuthenticatedUser } from '../auth/strategies/jwt.strategy.js';
import { ApprovalsService } from './approvals.service.js';
import { ApproveApprovalDto } from './dto/approve-approval.dto.js';
import { ListApprovalRequestsDto } from './dto/list-approval-requests.dto.js';
import { RejectApprovalDto } from './dto/reject-approval.dto.js';
import { SkipApprovalDto } from './dto/skip-approval.dto.js';

@Controller('approvals')
export class ApprovalsController {
  constructor(private readonly approvalsService: ApprovalsService) {}

  @Get()
  @RequirePermissions('approvals.read')
  listRequests(@Query() query: ListApprovalRequestsDto) {
    return this.approvalsService.listRequests(query);
  }

  @Get(':id')
  @RequirePermissions('approvals.read')
  getRequestById(
    @Param('id', new ParseUUIDPipe()) id: string,
    @CurrentUser() user: AuthenticatedUser,
  ) {
    return this.approvalsService.getRequestById(id, user);
  }

  @Post(':id/approve')
  @HttpCode(HttpStatus.OK)
  @RequirePermissions('approvals.approve')
  approveRequest(
    @Param('id', new ParseUUIDPipe()) id: string,
    @Body() dto: ApproveApprovalDto,
    @CurrentUser() user: AuthenticatedUser,
  ) {
    return this.approvalsService.approveRequest(id, dto, user.id);
  }

  @Post(':id/reject')
  @HttpCode(HttpStatus.OK)
  @RequirePermissions('approvals.reject')
  rejectRequest(
    @Param('id', new ParseUUIDPipe()) id: string,
    @Body() dto: RejectApprovalDto,
    @CurrentUser() user: AuthenticatedUser,
  ) {
    return this.approvalsService.rejectRequest(id, dto, user.id);
  }

  @Post(':id/skip')
  @HttpCode(HttpStatus.OK)
  @RequirePermissions('approvals.approve')
  skipStep(
    @Param('id', new ParseUUIDPipe()) id: string,
    @Body() dto: SkipApprovalDto,
    @CurrentUser() user: AuthenticatedUser,
  ) {
    return this.approvalsService.skipStep(id, dto, user.id);
  }
}
