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
import {
  CreateOpeningBalanceDto,
  ListOpeningBalancesQueryDto,
  UpdateOpeningBalanceDto,
} from './dto/opening-balances.dto.js';
import { OpeningBalancesService } from './opening-balances.service.js';

@Controller('opening-balances')
export class OpeningBalancesController {
  constructor(
    private readonly openingBalancesService: OpeningBalancesService,
  ) {}

  @Get()
  @RequirePermissions('journals.read')
  listOpeningBalances(@Query() query: ListOpeningBalancesQueryDto) {
    return this.openingBalancesService.listOpeningBalances(query);
  }

  @Post()
  @HttpCode(HttpStatus.CREATED)
  @RequirePermissions('journals.create')
  createOpeningBalance(
    @Body() dto: CreateOpeningBalanceDto,
    @CurrentUser() user: AuthenticatedUser,
  ) {
    return this.openingBalancesService.createOpeningBalance(dto, user.id);
  }

  @Patch(':id')
  @RequirePermissions('journals.create')
  updateOpeningBalance(
    @Param('id', ParseUUIDPipe) id: string,
    @Body() dto: UpdateOpeningBalanceDto,
  ) {
    return this.openingBalancesService.updateOpeningBalance(id, dto);
  }

  @Post(':id/post')
  @RequirePermissions('journals.post')
  postOpeningBalance(
    @Param('id', ParseUUIDPipe) id: string,
    @CurrentUser() user: AuthenticatedUser,
  ) {
    return this.openingBalancesService.postOpeningBalance(id, user.id);
  }

  @Post(':id/reverse')
  @RequirePermissions('journals.post')
  reverseOpeningBalance(
    @Param('id', ParseUUIDPipe) id: string,
    @CurrentUser() user: AuthenticatedUser,
  ) {
    return this.openingBalancesService.reverseOpeningBalance(id, user.id);
  }
}
