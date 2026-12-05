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
import { CancelJobMilestoneDto } from './dto/cancel-job-milestone.dto.js';
import { CreateJobMilestoneDto } from './dto/create-job-milestone.dto.js';
import { CreateMilestoneTypeDto } from './dto/create-milestone-type.dto.js';
import { UpdateJobMilestoneDto } from './dto/update-job-milestone.dto.js';
import { UpdateMilestoneTypeDto } from './dto/update-milestone-type.dto.js';
import { MilestonesService } from './milestones.service.js';

@Controller('milestone-types')
export class MilestoneTypesController {
  constructor(private readonly milestonesService: MilestonesService) {}

  @Post()
  @RequirePermissions('milestone_types.manage')
  createMilestoneType(
    @Body() dto: CreateMilestoneTypeDto,
    @CurrentUser() user: AuthenticatedUser,
  ) {
    return this.milestonesService.createMilestoneType(dto, user.id);
  }

  @Get()
  @RequirePermissions('milestone_types.manage')
  listMilestoneTypes(
    @Query('mode') mode?: TransportMode,
    @Query('isActive', new ParseBoolPipe({ optional: true })) isActive?: boolean,
  ) {
    return this.milestonesService.listMilestoneTypes({ mode, isActive });
  }

  @Patch(':typeId')
  @RequirePermissions('milestone_types.manage')
  updateMilestoneType(
    @Param('typeId', ParseUUIDPipe) typeId: string,
    @Body() dto: UpdateMilestoneTypeDto,
    @CurrentUser() user: AuthenticatedUser,
  ) {
    return this.milestonesService.updateMilestoneType(typeId, dto, user.id);
  }
}

@Controller('jobs/:jobId/milestones')
export class JobMilestonesController {
  constructor(private readonly milestonesService: MilestonesService) {}

  @Get('available-types')
  @RequirePermissions('milestones.read')
  listAvailableTypes(@Param('jobId', ParseUUIDPipe) jobId: string) {
    return this.milestonesService.listAvailableTypesForJob(jobId);
  }

  @Post()
  @RequirePermissions('milestones.create')
  createJobMilestone(
    @Param('jobId', ParseUUIDPipe) jobId: string,
    @Body() dto: CreateJobMilestoneDto,
    @CurrentUser() user: AuthenticatedUser,
  ) {
    return this.milestonesService.createJobMilestone(jobId, dto, user.id);
  }

  @Get()
  @RequirePermissions('milestones.read')
  listJobMilestones(
    @Param('jobId', ParseUUIDPipe) jobId: string,
    @Query('includeCancelled', new ParseBoolPipe({ optional: true })) includeCancelled?: boolean,
  ) {
    return this.milestonesService.listJobMilestones(jobId, includeCancelled ?? false);
  }

  @Get(':milestoneId/history')
  @RequirePermissions('milestones.read')
  getHistory(
    @Param('jobId', ParseUUIDPipe) jobId: string,
    @Param('milestoneId', ParseUUIDPipe) milestoneId: string,
  ) {
    return this.milestonesService.getJobMilestoneHistory(jobId, milestoneId);
  }

  @Patch(':milestoneId')
  @RequirePermissions('milestones.update')
  updateJobMilestone(
    @Param('jobId', ParseUUIDPipe) jobId: string,
    @Param('milestoneId', ParseUUIDPipe) milestoneId: string,
    @Body() dto: UpdateJobMilestoneDto,
    @CurrentUser() user: AuthenticatedUser,
  ) {
    return this.milestonesService.updateJobMilestone(jobId, milestoneId, dto, user.id);
  }

  @Post(':milestoneId/cancel')
  @RequirePermissions('milestones.cancel')
  cancelJobMilestone(
    @Param('jobId', ParseUUIDPipe) jobId: string,
    @Param('milestoneId', ParseUUIDPipe) milestoneId: string,
    @Body() dto: CancelJobMilestoneDto,
    @CurrentUser() user: AuthenticatedUser,
  ) {
    return this.milestonesService.cancelJobMilestone(jobId, milestoneId, dto, user.id);
  }
}
