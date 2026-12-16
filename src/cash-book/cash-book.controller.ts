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
import { CashBookService } from './cash-book.service.js';
import {
  CreateBankReconciliationDto,
  CreateCashBookEntryDto,
  ListCashBookQueryDto,
} from './dto/cash-book.dto.js';

@Controller('cash-book')
export class CashBookController {
  constructor(private readonly cashBookService: CashBookService) {}

  @Get()
  @RequirePermissions('journals.read')
  listEntries(@Query() query: ListCashBookQueryDto) {
    return this.cashBookService.listEntries(query);
  }

  @Post()
  @HttpCode(HttpStatus.CREATED)
  @RequirePermissions('journals.create')
  createEntry(
    @Body() dto: CreateCashBookEntryDto,
    @CurrentUser() user: AuthenticatedUser,
  ) {
    return this.cashBookService.createEntry(dto, user.id);
  }

  @Post(':id/post')
  @RequirePermissions('journals.post')
  postEntry(
    @Param('id', ParseUUIDPipe) id: string,
    @CurrentUser() user: AuthenticatedUser,
  ) {
    return this.cashBookService.postEntry(id, user.id);
  }

  @Post(':id/confirm-pdc')
  @RequirePermissions('journals.post')
  confirmPdc(
    @Param('id', ParseUUIDPipe) id: string,
    @CurrentUser() user: AuthenticatedUser,
  ) {
    return this.cashBookService.confirmPdc(id, user.id);
  }

  @Post(':id/reverse')
  @RequirePermissions('journals.post')
  reverseEntry(
    @Param('id', ParseUUIDPipe) id: string,
    @CurrentUser() user: AuthenticatedUser,
  ) {
    return this.cashBookService.reverseEntry(id, user.id);
  }

  @Post(':id/cancel')
  @RequirePermissions('journals.create')
  cancelEntry(@Param('id', ParseUUIDPipe) id: string) {
    return this.cashBookService.cancelEntry(id);
  }

  @Get('reconciliations')
  @RequirePermissions('journals.read')
  listReconciliations() {
    return this.cashBookService.listReconciliations();
  }

  @Post('reconciliations')
  @HttpCode(HttpStatus.CREATED)
  @RequirePermissions('journals.create')
  createReconciliation(
    @Body() dto: CreateBankReconciliationDto,
    @CurrentUser() user: AuthenticatedUser,
  ) {
    return this.cashBookService.createReconciliation(dto, user.id);
  }

  @Patch('reconciliations/:id/lines/:lineId/toggle')
  @RequirePermissions('journals.create')
  toggleReconciliationLine(
    @Param('id', ParseUUIDPipe) id: string,
    @Param('lineId', ParseUUIDPipe) lineId: string,
  ) {
    return this.cashBookService.toggleReconciliationLine(id, lineId);
  }

  @Post('reconciliations/:id/complete')
  @RequirePermissions('journals.post')
  completeReconciliation(
    @Param('id', ParseUUIDPipe) id: string,
    @CurrentUser() user: AuthenticatedUser,
  ) {
    return this.cashBookService.completeReconciliation(id, user.id);
  }
}
