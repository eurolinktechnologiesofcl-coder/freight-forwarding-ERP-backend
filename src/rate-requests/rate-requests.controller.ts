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
import { CreateRateRequestDto } from './dto/create-rate-request.dto.js';
import { ListRateRequestsQueryDto } from './dto/list-rate-requests-query.dto.js';
import { RateRequestActionReasonDto } from './dto/rate-request-action-reason.dto.js';
import { UpdateRateRequestDto } from './dto/update-rate-request.dto.js';
import { RateRequestsService } from './rate-requests.service.js';

@Controller('rate-requests')
export class RateRequestsController {
  constructor(private readonly rateRequestsService: RateRequestsService) {}

  @Post()
  @RequirePermissions('rate_requests.create')
  createRateRequest(
    @Body() dto: CreateRateRequestDto,
    @CurrentUser() user: AuthenticatedUser,
  ) {
    return this.rateRequestsService.createRateRequest(dto, user.id);
  }

  @Get()
  @RequirePermissions('rate_requests.read')
  listRateRequests(@Query() query: ListRateRequestsQueryDto) {
    return this.rateRequestsService.listRateRequests(query);
  }

  @Get(':id')
  @RequirePermissions('rate_requests.read')
  getRateRequestById(@Param('id', ParseUUIDPipe) id: string) {
    return this.rateRequestsService.getRateRequestById(id);
  }

  @Patch(':id')
  @RequirePermissions('rate_requests.update')
  updateRateRequest(
    @Param('id', ParseUUIDPipe) id: string,
    @Body() dto: UpdateRateRequestDto,
    @CurrentUser() user: AuthenticatedUser,
  ) {
    return this.rateRequestsService.updateRateRequest(id, dto, user.id);
  }

  @Post(':id/send')
  @RequirePermissions('rate_requests.send')
  sendRateRequest(
    @Param('id', ParseUUIDPipe) id: string,
    @CurrentUser() user: AuthenticatedUser,
  ) {
    return this.rateRequestsService.sendRateRequest(id, user.id);
  }

  @Post(':id/email-logs/:logId/retry')
  @RequirePermissions('rate_requests.send')
  retryEmailLog(
    @Param('id', ParseUUIDPipe) id: string,
    @Param('logId', ParseUUIDPipe) logId: string,
    @CurrentUser() user: AuthenticatedUser,
  ) {
    return this.rateRequestsService.retryEmailLog(id, logId, user.id);
  }

  @Post(':id/recipients/:recipientId/resend')
  @RequirePermissions('rate_requests.send')
  resendToRecipient(
    @Param('id', ParseUUIDPipe) id: string,
    @Param('recipientId', ParseUUIDPipe) recipientId: string,
    @CurrentUser() user: AuthenticatedUser,
  ) {
    return this.rateRequestsService.resendToRecipient(id, recipientId, user.id);
  }

  @Patch(':id/close')
  @RequirePermissions('rate_requests.update')
  closeRateRequest(
    @Param('id', ParseUUIDPipe) id: string,
    @Body() dto: RateRequestActionReasonDto,
    @CurrentUser() user: AuthenticatedUser,
  ) {
    return this.rateRequestsService.closeRateRequest(id, dto, user.id);
  }

  @Patch(':id/cancel')
  @RequirePermissions('rate_requests.cancel')
  cancelRateRequest(
    @Param('id', ParseUUIDPipe) id: string,
    @Body() dto: RateRequestActionReasonDto,
    @CurrentUser() user: AuthenticatedUser,
  ) {
    return this.rateRequestsService.cancelRateRequest(id, dto, user.id);
  }
}
