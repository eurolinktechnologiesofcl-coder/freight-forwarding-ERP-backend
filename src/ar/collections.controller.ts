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
import { CollectionsService } from './collections.service.js';
import { CreateFollowUpDto, UpdateFollowUpDto } from './dto/ar.dto.js';

@Controller('collections')
export class CollectionsController {
  constructor(private readonly collectionsService: CollectionsService) {}

  @Get('follow-ups')
  @RequirePermissions('collections.read')
  listFollowUps(@Query('customerId') customerId?: string) {
    return this.collectionsService.listFollowUps(customerId);
  }

  @Post('follow-ups')
  @RequirePermissions('collections.update')
  createFollowUp(
    @Body() dto: CreateFollowUpDto,
    @CurrentUser() user: AuthenticatedUser,
  ) {
    return this.collectionsService.createFollowUp(dto, user.id);
  }

  @Patch('follow-ups/:id')
  @RequirePermissions('collections.update')
  updateFollowUp(
    @Param('id', new ParseUUIDPipe()) id: string,
    @Body() dto: UpdateFollowUpDto,
    @CurrentUser() user: AuthenticatedUser,
  ) {
    return this.collectionsService.updateFollowUp(id, dto, user.id);
  }
}
