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
import {
  CreateJobAccrualDto,
  ReverseJobAccrualDto,
} from './dto/job-costing.dto.js';
import { JobCostingService } from './job-costing.service.js';

@Controller('job-costing')
export class JobCostingController {
  constructor(private readonly jobCostingService: JobCostingService) {}

  @Get('profitability')
  @RequirePermissions('jobs.read')
  getAllJobProfitability() {
    return this.jobCostingService.getAllJobProfitability();
  }

  @Get('profitability/:jobId')
  @RequirePermissions('jobs.read')
  getJobProfitabilityDetail(@Param('jobId', new ParseUUIDPipe()) jobId: string) {
    return this.jobCostingService.getJobProfitabilityDetail(jobId);
  }

  @Get('accruals')
  @RequirePermissions('jobs.read')
  listAccruals(@Query('jobId') jobId?: string) {
    return this.jobCostingService.listAccruals(jobId);
  }

  @Post('accruals')
  @RequirePermissions('ap_bills.create')
  createAccrual(
    @Body() dto: CreateJobAccrualDto,
    @CurrentUser() user: AuthenticatedUser,
  ) {
    return this.jobCostingService.createAccrual(dto, user.id);
  }

  @Post('accruals/:id/post')
  @HttpCode(HttpStatus.OK)
  @RequirePermissions('ap_bills.post')
  postAccrual(
    @Param('id', new ParseUUIDPipe()) id: string,
    @CurrentUser() user: AuthenticatedUser,
  ) {
    return this.jobCostingService.postAccrual(id, user.id);
  }

  @Post('accruals/:id/reverse')
  @HttpCode(HttpStatus.OK)
  @RequirePermissions('ap_bills.reverse')
  reverseAccrual(
    @Param('id', new ParseUUIDPipe()) id: string,
    @Body() dto: ReverseJobAccrualDto,
    @CurrentUser() user: AuthenticatedUser,
  ) {
    return this.jobCostingService.reverseAccrual(id, dto, user.id);
  }
}
