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
import { CarrierBookingStatus } from '@prisma/client';
import { CurrentUser } from '../auth/decorators/current-user.decorator.js';
import { RequirePermissions } from '../auth/decorators/require-permissions.decorator.js';
import type { AuthenticatedUser } from '../auth/strategies/jwt.strategy.js';
import { CreateAdditionalCostDto } from './dto/create-additional-cost.dto.js';
import { CreateCarrierBookingDto } from './dto/create-carrier-booking.dto.js';
import { CreateJobTransportDto } from './dto/create-job-transport.dto.js';
import { UpdateCarrierBookingDto } from './dto/update-carrier-booking.dto.js';
import { JobOperationsService } from './job-operations.service.js';

@Controller()
export class JobOperationsController {
  constructor(private readonly jobOperationsService: JobOperationsService) {}

  @Get('job-operations')
  @RequirePermissions('jobs.read')
  listOverview(
    @Query('jobId') jobId?: string,
    @Query('status') status?: CarrierBookingStatus,
    @Query('search') search?: string,
  ) {
    return this.jobOperationsService.listOverview({ jobId, status, search });
  }

  @Post('jobs/:jobId/carrier-bookings')
  @HttpCode(HttpStatus.CREATED)
  @RequirePermissions('jobs.update')
  createCarrierBooking(
    @Param('jobId', ParseUUIDPipe) jobId: string,
    @Body() dto: CreateCarrierBookingDto,
    @CurrentUser() user: AuthenticatedUser,
  ) {
    return this.jobOperationsService.createCarrierBooking(jobId, dto, user.id);
  }

  @Patch('jobs/:jobId/carrier-bookings/:id')
  @RequirePermissions('jobs.update')
  updateCarrierBooking(
    @Param('jobId', ParseUUIDPipe) jobId: string,
    @Param('id', ParseUUIDPipe) id: string,
    @Body() dto: UpdateCarrierBookingDto,
    @CurrentUser() user: AuthenticatedUser,
  ) {
    return this.jobOperationsService.updateCarrierBooking(
      jobId,
      id,
      dto,
      user.id,
    );
  }

  @Post('jobs/:jobId/transports')
  @HttpCode(HttpStatus.CREATED)
  @RequirePermissions('transport.create')
  createTransport(
    @Param('jobId', ParseUUIDPipe) jobId: string,
    @Body() dto: CreateJobTransportDto,
    @CurrentUser() user: AuthenticatedUser,
  ) {
    return this.jobOperationsService.createTransport(jobId, dto, user.id);
  }

  @Post('jobs/:jobId/additional-costs')
  @HttpCode(HttpStatus.CREATED)
  @RequirePermissions('jobs.update')
  createAdditionalCost(
    @Param('jobId', ParseUUIDPipe) jobId: string,
    @Body() dto: CreateAdditionalCostDto,
    @CurrentUser() user: AuthenticatedUser,
  ) {
    return this.jobOperationsService.createAdditionalCost(jobId, dto, user.id);
  }
}
