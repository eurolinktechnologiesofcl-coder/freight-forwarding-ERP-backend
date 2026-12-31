import {
  Body,
  Controller,
  Delete,
  Get,
  HttpCode,
  HttpStatus,
  Param,
  ParseUUIDPipe,
  Patch,
  Post,
  Query,
  Res,
} from '@nestjs/common';
import type { Response } from 'express';
import { CurrentUser } from '../auth/decorators/current-user.decorator.js';
import { RequirePermissions } from '../auth/decorators/require-permissions.decorator.js';
import type { AuthenticatedUser } from '../auth/strategies/jwt.strategy.js';
import { CreateDirectJobDto } from './dto/create-direct-job.dto.js';
import {
  CreateJobBudgetLineDto,
  UpdateJobBudgetLineDto,
} from './dto/job-budget-line.dto.js';
import { ListJobsQueryDto } from './dto/list-jobs-query.dto.js';
import { ReleaseCreditHoldDto } from './dto/release-credit-hold.dto.js';
import { SendAgentBookingDto } from './dto/send-agent-booking.dto.js';
import { JobsService } from './jobs.service.js';

@Controller('jobs')
export class JobsController {
  constructor(private readonly jobsService: JobsService) {}

  @Get()
  @RequirePermissions('jobs.read')
  listJobs(@Query() query: ListJobsQueryDto) {
    return this.jobsService.listJobs(query);
  }

  @Post('direct')
  @RequirePermissions('jobs.read')
  createDirectJob(
    @Body() dto: CreateDirectJobDto,
    @CurrentUser() user: AuthenticatedUser,
  ) {
    return this.jobsService.createDirectJob(dto, user.id);
  }

  @Get(':id/pdf')
  @RequirePermissions('jobs.read')
  async downloadJobPdf(
    @Param('id', ParseUUIDPipe) id: string,
    @Res() res: Response,
  ) {
    const { filename, buffer } = await this.jobsService.generateJobPdf(id);
    res.setHeader('Content-Type', 'application/pdf');
    res.setHeader(
      'Content-Disposition',
      `attachment; filename="${filename}"`,
    );
    res.send(buffer);
  }

  @Post(':id/send-agent-booking')
  @HttpCode(HttpStatus.OK)
  @RequirePermissions('jobs.read')
  sendAgentBookingEmail(
    @Param('id', ParseUUIDPipe) id: string,
    @Body() dto: SendAgentBookingDto,
    @CurrentUser() user: AuthenticatedUser,
  ) {
    return this.jobsService.sendAgentBookingEmail(id, dto, user.id);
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

  @Get(':id/budget-lines')
  @RequirePermissions('jobs.read')
  listBudgetLines(@Param('id', ParseUUIDPipe) id: string) {
    return this.jobsService.listBudgetLines(id);
  }

  @Post(':id/budget-lines')
  @RequirePermissions('jobs.read')
  addBudgetLine(
    @Param('id', ParseUUIDPipe) id: string,
    @Body() dto: CreateJobBudgetLineDto,
    @CurrentUser() user: AuthenticatedUser,
  ) {
    return this.jobsService.addBudgetLine(id, dto, user.id);
  }

  @Patch(':id/budget-lines/:lineId')
  @RequirePermissions('jobs.read')
  updateBudgetLine(
    @Param('id', ParseUUIDPipe) id: string,
    @Param('lineId', ParseUUIDPipe) lineId: string,
    @Body() dto: UpdateJobBudgetLineDto,
    @CurrentUser() user: AuthenticatedUser,
  ) {
    return this.jobsService.updateBudgetLine(id, lineId, dto, user.id);
  }

  @Post(':id/budget-lines/:lineId/approve')
  @HttpCode(HttpStatus.OK)
  @RequirePermissions('jobs.read')
  approveBudgetLine(
    @Param('id', ParseUUIDPipe) id: string,
    @Param('lineId', ParseUUIDPipe) lineId: string,
    @CurrentUser() user: AuthenticatedUser,
  ) {
    return this.jobsService.approveBudgetLine(id, lineId, user.id);
  }

  @Delete(':id/budget-lines/:lineId')
  @RequirePermissions('jobs.read')
  deleteBudgetLine(
    @Param('id', ParseUUIDPipe) id: string,
    @Param('lineId', ParseUUIDPipe) lineId: string,
    @CurrentUser() user: AuthenticatedUser,
  ) {
    return this.jobsService.deleteBudgetLine(id, lineId, user.id);
  }
}
