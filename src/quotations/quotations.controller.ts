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
  Res,
} from '@nestjs/common';
import type { Response } from 'express';
import { CurrentUser } from '../auth/decorators/current-user.decorator.js';
import { RequirePermissions } from '../auth/decorators/require-permissions.decorator.js';
import type { AuthenticatedUser } from '../auth/strategies/jwt.strategy.js';
import { CreateQuotationFollowUpDto } from './dto/create-quotation-follow-up.dto.js';
import { CreateQuotationVersionDto } from './dto/create-quotation-version.dto.js';
import { CreateQuotationDto } from './dto/create-quotation.dto.js';
import { ListQuotationFollowUpsQueryDto } from './dto/list-quotation-follow-ups-query.dto.js';
import { ListQuotationsQueryDto } from './dto/list-quotations-query.dto.js';
import { MarkQuotationWonDto } from './dto/mark-quotation-won.dto.js';
import { QuotationStatusReasonDto } from './dto/quotation-status-reason.dto.js';
import { UpdateQuotationFollowUpDto } from './dto/update-quotation-follow-up.dto.js';
import { UpdateQuotationVersionDto } from './dto/update-quotation-version.dto.js';
import { QuotationsService } from './quotations.service.js';

@Controller('quotations')
export class QuotationsController {
  constructor(private readonly quotationsService: QuotationsService) {}

  @Post()
  @RequirePermissions('quotations.create')
  createQuotation(
    @Body() dto: CreateQuotationDto,
    @CurrentUser() user: AuthenticatedUser,
  ) {
    return this.quotationsService.createQuotation(dto, user.id);
  }

  @Get()
  @RequirePermissions('quotations.read')
  listQuotations(@Query() query: ListQuotationsQueryDto) {
    return this.quotationsService.listQuotations(query);
  }

  @Get('follow-ups/due')
  @RequirePermissions('quotations.read')
  listDueFollowUps(@Query() query: ListQuotationFollowUpsQueryDto) {
    return this.quotationsService.listDueFollowUps(query);
  }

  @Get(':id')
  @RequirePermissions('quotations.read')
  getQuotationById(@Param('id', ParseUUIDPipe) id: string) {
    return this.quotationsService.getQuotationById(id);
  }

  @Get(':id/pdf')
  @RequirePermissions('quotations.read')
  async downloadQuotationPdf(
    @Param('id', ParseUUIDPipe) id: string,
    @Res() res: Response,
  ) {
    const { filename, buffer } =
      await this.quotationsService.generateCustomerPdf(id);
    res.setHeader('Content-Type', 'application/pdf');
    res.setHeader(
      'Content-Disposition',
      `attachment; filename="${filename}"`,
    );
    res.send(buffer);
  }

  @Post(':id/versions')
  @RequirePermissions('quotations.create')
  createVersion(
    @Param('id', ParseUUIDPipe) id: string,
    @Body() dto: CreateQuotationVersionDto,
    @CurrentUser() user: AuthenticatedUser,
  ) {
    return this.quotationsService.createVersion(id, dto, user.id);
  }

  @Patch(':id/versions/:versionId')
  @RequirePermissions('quotations.update')
  updateDraftVersion(
    @Param('id', ParseUUIDPipe) id: string,
    @Param('versionId', ParseUUIDPipe) versionId: string,
    @Body() dto: UpdateQuotationVersionDto,
    @CurrentUser() user: AuthenticatedUser,
  ) {
    return this.quotationsService.updateDraftVersion(
      id,
      versionId,
      dto,
      user.id,
    );
  }

  @Post(':id/versions/:versionId/submit')
  @HttpCode(HttpStatus.OK)
  @RequirePermissions('quotations.update')
  submitVersionForApproval(
    @Param('id', ParseUUIDPipe) id: string,
    @Param('versionId', ParseUUIDPipe) versionId: string,
    @CurrentUser() user: AuthenticatedUser,
  ) {
    return this.quotationsService.submitVersionForApproval(
      id,
      versionId,
      user.id,
    );
  }

  @Post(':id/send')
  @HttpCode(HttpStatus.OK)
  @RequirePermissions('quotations.send')
  sendQuotation(
    @Param('id', ParseUUIDPipe) id: string,
    @CurrentUser() user: AuthenticatedUser,
  ) {
    return this.quotationsService.sendQuotation(id, user.id);
  }

  @Post(':id/won')
  @HttpCode(HttpStatus.OK)
  @RequirePermissions('quotations.update')
  markWon(
    @Param('id', ParseUUIDPipe) id: string,
    @Body() dto: MarkQuotationWonDto,
    @CurrentUser() user: AuthenticatedUser,
  ) {
    return this.quotationsService.markWon(id, dto, user.id);
  }

  @Post(':id/lost')
  @HttpCode(HttpStatus.OK)
  @RequirePermissions('quotations.update')
  markLost(
    @Param('id', ParseUUIDPipe) id: string,
    @Body() dto: QuotationStatusReasonDto,
    @CurrentUser() user: AuthenticatedUser,
  ) {
    return this.quotationsService.markLost(id, dto, user.id);
  }

  @Post(':id/expire')
  @HttpCode(HttpStatus.OK)
  @RequirePermissions('quotations.update')
  markExpired(
    @Param('id', ParseUUIDPipe) id: string,
    @Body() dto: QuotationStatusReasonDto,
    @CurrentUser() user: AuthenticatedUser,
  ) {
    return this.quotationsService.markExpired(id, dto, user.id);
  }

  @Post(':id/follow-ups')
  @RequirePermissions('quotations.update')
  createFollowUp(
    @Param('id', ParseUUIDPipe) id: string,
    @Body() dto: CreateQuotationFollowUpDto,
    @CurrentUser() user: AuthenticatedUser,
  ) {
    return this.quotationsService.createFollowUp(id, dto, user.id);
  }

  @Get(':id/follow-ups')
  @RequirePermissions('quotations.read')
  listFollowUps(
    @Param('id', ParseUUIDPipe) id: string,
    @Query() query: ListQuotationFollowUpsQueryDto,
  ) {
    return this.quotationsService.listFollowUps(id, query);
  }

  @Patch(':id/follow-ups/:followUpId')
  @RequirePermissions('quotations.update')
  updateFollowUp(
    @Param('id', ParseUUIDPipe) id: string,
    @Param('followUpId', ParseUUIDPipe) followUpId: string,
    @Body() dto: UpdateQuotationFollowUpDto,
    @CurrentUser() user: AuthenticatedUser,
  ) {
    return this.quotationsService.updateFollowUp(
      id,
      followUpId,
      dto,
      user.id,
    );
  }
}
