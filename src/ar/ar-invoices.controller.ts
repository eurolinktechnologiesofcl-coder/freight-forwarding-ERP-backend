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
import { ArInvoiceStatus } from '@prisma/client';
import { CurrentUser } from '../auth/decorators/current-user.decorator.js';
import { RequirePermissions } from '../auth/decorators/require-permissions.decorator.js';
import type { AuthenticatedUser } from '../auth/strategies/jwt.strategy.js';
import { ArInvoicesService } from './ar-invoices.service.js';
import {
  CreateArInvoiceDto,
  CreateArNoteDto,
  RejectArInvoiceDto,
} from './dto/ar.dto.js';

@Controller('ar-invoices')
export class ArInvoicesController {
  constructor(private readonly arInvoicesService: ArInvoicesService) {}

  @Get()
  @RequirePermissions('ar_invoices.read')
  listInvoices(
    @Query('customerId') customerId?: string,
    @Query('status') status?: ArInvoiceStatus,
  ) {
    return this.arInvoicesService.listInvoices(customerId, status);
  }

  @Get('job-charges/:jobId')
  @RequirePermissions('ar_invoices.read')
  getJobBillableCharges(@Param('jobId', new ParseUUIDPipe()) jobId: string) {
    return this.arInvoicesService.getJobBillableCharges(jobId);
  }

  @Get('ageing')
  @RequirePermissions('ar_invoices.read')
  getReceivableAgeing() {
    return this.arInvoicesService.getReceivableAgeing();
  }

  @Get('notes')
  @RequirePermissions('ar_invoices.read')
  listNotes(@Query('customerId') customerId?: string) {
    return this.arInvoicesService.listNotes(customerId);
  }

  @Post('notes')
  @RequirePermissions('ar_invoices.create')
  createNote(
    @Body() dto: CreateArNoteDto,
    @CurrentUser() user: AuthenticatedUser,
  ) {
    return this.arInvoicesService.createNote(dto, user.id);
  }

  @Post('notes/:noteId/post')
  @HttpCode(HttpStatus.OK)
  @RequirePermissions('ar_invoices.approve')
  postNote(
    @Param('noteId', new ParseUUIDPipe()) noteId: string,
    @CurrentUser() user: AuthenticatedUser,
  ) {
    return this.arInvoicesService.postNote(noteId, user.id);
  }

  @Get(':id')
  @RequirePermissions('ar_invoices.read')
  getInvoiceById(@Param('id', new ParseUUIDPipe()) id: string) {
    return this.arInvoicesService.getInvoiceById(id);
  }

  @Post()
  @RequirePermissions('ar_invoices.create')
  createDraft(
    @Body() dto: CreateArInvoiceDto,
    @CurrentUser() user: AuthenticatedUser,
  ) {
    return this.arInvoicesService.createDraft(dto, user.id, user.roles);
  }

  @Post(':id/submit')
  @HttpCode(HttpStatus.OK)
  @RequirePermissions('ar_invoices.update')
  submitInvoice(
    @Param('id', new ParseUUIDPipe()) id: string,
    @CurrentUser() user: AuthenticatedUser,
  ) {
    return this.arInvoicesService.submitInvoice(id, user.id);
  }

  @Post(':id/approve')
  @HttpCode(HttpStatus.OK)
  @RequirePermissions('ar_invoices.approve')
  approveInvoice(
    @Param('id', new ParseUUIDPipe()) id: string,
    @CurrentUser() user: AuthenticatedUser,
  ) {
    return this.arInvoicesService.approveInvoice(id, user.id);
  }

  @Post(':id/reject')
  @HttpCode(HttpStatus.OK)
  @RequirePermissions('ar_invoices.reject')
  rejectInvoice(
    @Param('id', new ParseUUIDPipe()) id: string,
    @Body() dto: RejectArInvoiceDto,
    @CurrentUser() user: AuthenticatedUser,
  ) {
    return this.arInvoicesService.rejectInvoice(id, dto, user.id);
  }

  @Post(':id/post')
  @HttpCode(HttpStatus.OK)
  @RequirePermissions('ar_invoices.approve')
  postInvoice(
    @Param('id', new ParseUUIDPipe()) id: string,
    @CurrentUser() user: AuthenticatedUser,
  ) {
    return this.arInvoicesService.postInvoice(id, user.id);
  }

  @Post(':id/send')
  @HttpCode(HttpStatus.OK)
  @RequirePermissions('ar_invoices.send')
  sendInvoice(
    @Param('id', new ParseUUIDPipe()) id: string,
    @CurrentUser() user: AuthenticatedUser,
  ) {
    return this.arInvoicesService.sendInvoice(id, user.id);
  }
}
