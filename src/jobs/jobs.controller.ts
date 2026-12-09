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
import { ListJobsQueryDto } from './dto/list-jobs-query.dto.js';
import { ReleaseCreditHoldDto } from './dto/release-credit-hold.dto.js';
import { JobsService } from './jobs.service.js';

@Controller('jobs')
export class JobsController {
  constructor(private readonly jobsService: JobsService) {}

  @Get()
  @RequirePermissions('jobs.read')
  listJobs(@Query() query: ListJobsQueryDto) {
    return this.jobsService.listJobs(query);
  }

  @Get(':id')
  @RequirePermissions('jobs.read')
  getJobById(@Param('id', ParseUUIDPipe) id: string) {
    return this.jobsService.getJobById(id);
  }

  @Post(':id/credit-check')
  @HttpCode(HttpStatus.OK)
  @RequirePermissions('customer_credit.check')
  runCreditCheck(
    @Param('id', ParseUUIDPipe) id: string,
    @CurrentUser() user: AuthenticatedUser,
  ) {
    return this.jobsService.runCreditCheck(id, user.id);
  }

  @Post(':id/credit-hold/release')
  @HttpCode(HttpStatus.OK)
  @RequirePermissions('customer_credit.release')
  releaseCreditHold(
    @Param('id', ParseUUIDPipe) id: string,
    @Body() dto: ReleaseCreditHoldDto,
    @CurrentUser() user: AuthenticatedUser,
  ) {
    return this.jobsService.releaseCreditHold(id, dto, user.id);
  }
}
