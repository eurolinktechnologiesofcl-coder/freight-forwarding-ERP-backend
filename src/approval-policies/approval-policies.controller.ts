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
import { ApprovalPoliciesService } from './approval-policies.service.js';
import { CreateApprovalPolicyDto } from './dto/create-approval-policy.dto.js';
import { ListApprovalPoliciesQueryDto } from './dto/list-approval-policies-query.dto.js';
import { UpdateApprovalPolicyDto } from './dto/update-approval-policy.dto.js';

@Controller('approval-policies')
export class ApprovalPoliciesController {
  constructor(
    private readonly approvalPoliciesService: ApprovalPoliciesService,
  ) {}

  @Post()
  @RequirePermissions('approval_rules.create')
  createPolicy(
    @Body() dto: CreateApprovalPolicyDto,
    @CurrentUser() user: AuthenticatedUser,
  ) {
    return this.approvalPoliciesService.createPolicy(dto, user.id);
  }

  @Get('roles')
  @RequirePermissions('approval_rules.read')
  listRoles() {
    return this.approvalPoliciesService.listRoles();
  }

  @Get()
  @RequirePermissions('approval_rules.read')
  listPolicies(@Query() query: ListApprovalPoliciesQueryDto) {
    return this.approvalPoliciesService.listPolicies(query);
  }

  @Get(':id')
  @RequirePermissions('approval_rules.read')
  getPolicyById(@Param('id', ParseUUIDPipe) id: string) {
    return this.approvalPoliciesService.getPolicyById(id);
  }

  @Patch(':id')
  @RequirePermissions('approval_rules.update')
  updatePolicy(
    @Param('id', ParseUUIDPipe) id: string,
    @Body() dto: UpdateApprovalPolicyDto,
    @CurrentUser() user: AuthenticatedUser,
  ) {
    return this.approvalPoliciesService.updatePolicy(id, dto, user.id);
  }

  @Post(':id/deactivate')
  @HttpCode(HttpStatus.OK)
  @RequirePermissions('approval_rules.deactivate')
  deactivatePolicy(
    @Param('id', ParseUUIDPipe) id: string,
    @CurrentUser() user: AuthenticatedUser,
  ) {
    return this.approvalPoliciesService.deactivatePolicy(id, user.id);
  }
}
