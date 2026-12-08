import {
  Body,
  Controller,
  Get,
  HttpCode,
  HttpStatus,
  Param,
  ParseUUIDPipe,
  Post,
} from '@nestjs/common';
import { CurrentUser } from '../auth/decorators/current-user.decorator.js';
import { RequirePermissions } from '../auth/decorators/require-permissions.decorator.js';
import type { AuthenticatedUser } from '../auth/strategies/jwt.strategy.js';
import { ReopenJobDto } from './dto/job-costing.dto.js';
import { JobClosureService } from './job-closure.service.js';

@Controller('job-closure')
export class JobClosureController {
  constructor(private readonly jobClosureService: JobClosureService) {}

  @Get(':jobId/checklist')
  @RequirePermissions('jobs.read')
  getClosureChecklist(@Param('jobId', new ParseUUIDPipe()) jobId: string) {
    return this.jobClosureService.getClosureChecklist(jobId);
  }

  @Post(':jobId/close')
  @HttpCode(HttpStatus.OK)
  @RequirePermissions('jobs.close')
  closeJob(
    @Param('jobId', new ParseUUIDPipe()) jobId: string,
    @CurrentUser() user: AuthenticatedUser,
  ) {
    return this.jobClosureService.closeJob(jobId, user.id);
  }

  @Post(':jobId/reopen')
  @HttpCode(HttpStatus.OK)
  @RequirePermissions('jobs.reopen')
  reopenJob(
    @Param('jobId', new ParseUUIDPipe()) jobId: string,
    @Body() dto: ReopenJobDto,
    @CurrentUser() user: AuthenticatedUser,
  ) {
    return this.jobClosureService.reopenJob(jobId, dto, user.id);
  }
}
