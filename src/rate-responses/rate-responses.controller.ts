import {
  Body,
  Controller,
  Get,
  Param,
  ParseUUIDPipe,
  Patch,
  Post,
} from '@nestjs/common';
import { CurrentUser } from '../auth/decorators/current-user.decorator.js';
import { RequirePermissions } from '../auth/decorators/require-permissions.decorator.js';
import type { AuthenticatedUser } from '../auth/strategies/jwt.strategy.js';
import { RecordRateResponseDto } from './dto/record-rate-response.dto.js';
import { SelectRateResponseLineDto } from './dto/select-rate-response-line.dto.js';
import { RateResponsesService } from './rate-responses.service.js';

@Controller('rate-requests')
export class RateResponsesController {
  constructor(private readonly rateResponsesService: RateResponsesService) {}

  @Post(':id/recipients/:recipientId/responses')
  @RequirePermissions('rate_requests.create')
  recordResponse(
    @Param('id', ParseUUIDPipe) id: string,
    @Param('recipientId', ParseUUIDPipe) recipientId: string,
    @Body() dto: RecordRateResponseDto,
    @CurrentUser() user: AuthenticatedUser,
  ) {
    return this.rateResponsesService.recordResponse(
      id,
      recipientId,
      dto,
      user.id,
    );
  }

  @Get(':id/responses')
  @RequirePermissions('rate_requests.read')
  listResponses(@Param('id', ParseUUIDPipe) id: string) {
    return this.rateResponsesService.listResponses(id);
  }

  @Get(':id/comparison')
  @RequirePermissions('rate_requests.read')
  compareRates(@Param('id', ParseUUIDPipe) id: string) {
    return this.rateResponsesService.compareRates(id);
  }

  @Patch(':id/items/:itemId/select-response-line')
  @RequirePermissions('rate_requests.update')
  selectResponseLine(
    @Param('id', ParseUUIDPipe) id: string,
    @Param('itemId', ParseUUIDPipe) itemId: string,
    @Body() dto: SelectRateResponseLineDto,
    @CurrentUser() user: AuthenticatedUser,
  ) {
    return this.rateResponsesService.selectResponseLine(
      id,
      itemId,
      dto,
      user.id,
    );
  }
}
