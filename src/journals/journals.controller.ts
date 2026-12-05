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
import { CreateJournalDto } from './dto/create-journal.dto.js';
import { ListJournalsDto } from './dto/list-journals.dto.js';
import { PostJournalDto } from './dto/post-journal.dto.js';
import { ReverseJournalDto } from './dto/reverse-journal.dto.js';
import { UpdateJournalDto } from './dto/update-journal.dto.js';
import { VoidJournalDto } from './dto/void-journal.dto.js';
import { JournalsService } from './journals.service.js';

@Controller('journals')
export class JournalsController {
  constructor(private readonly journalsService: JournalsService) {}

  @Post()
  @RequirePermissions('journals.create')
  createDraft(
    @Body() dto: CreateJournalDto,
    @CurrentUser() user: AuthenticatedUser,
  ) {
    return this.journalsService.createDraft(dto, user.id);
  }

  @Get()
  @RequirePermissions('journals.read')
  listJournals(@Query() query: ListJournalsDto) {
    return this.journalsService.listJournals(query);
  }

  @Get(':id')
  @RequirePermissions('journals.read')
  getJournalById(@Param('id', new ParseUUIDPipe()) id: string) {
    return this.journalsService.getJournalById(id);
  }

  @Patch(':id')
  @RequirePermissions('journals.update')
  updateDraft(
    @Param('id', new ParseUUIDPipe()) id: string,
    @Body() dto: UpdateJournalDto,
    @CurrentUser() user: AuthenticatedUser,
  ) {
    return this.journalsService.updateDraft(id, dto, user.id);
  }

  @Post(':id/submit')
  @HttpCode(HttpStatus.OK)
  @RequirePermissions('journals.submit')
  submitDraft(
    @Param('id', new ParseUUIDPipe()) id: string,
    @CurrentUser() user: AuthenticatedUser,
  ) {
    return this.journalsService.submitDraft(id, user.id);
  }

  @Post(':id/post')
  @HttpCode(HttpStatus.OK)
  @RequirePermissions('journals.post')
  postJournal(
    @Param('id', new ParseUUIDPipe()) id: string,
    @Body() dto: PostJournalDto,
    @CurrentUser() user: AuthenticatedUser,
  ) {
    return this.journalsService.postJournal(id, dto, user.id);
  }

  @Post(':id/void')
  @HttpCode(HttpStatus.OK)
  @RequirePermissions('journals.void')
  voidJournal(
    @Param('id', new ParseUUIDPipe()) id: string,
    @Body() dto: VoidJournalDto,
    @CurrentUser() user: AuthenticatedUser,
  ) {
    return this.journalsService.voidJournal(id, dto, user.id);
  }

  @Post(':id/reverse')
  @RequirePermissions('journals.reverse')
  reverseJournal(
    @Param('id', new ParseUUIDPipe()) id: string,
    @Body() dto: ReverseJournalDto,
    @CurrentUser() user: AuthenticatedUser,
  ) {
    return this.journalsService.createReversalDraft(id, dto, user.id);
  }
}
