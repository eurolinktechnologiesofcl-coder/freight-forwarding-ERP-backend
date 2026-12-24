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
  Res,
} from '@nestjs/common';
import type { Response } from 'express';
import { ArReceiptStatus } from '@prisma/client';
import { CurrentUser } from '../auth/decorators/current-user.decorator.js';
import { RequirePermissions } from '../auth/decorators/require-permissions.decorator.js';
import type { AuthenticatedUser } from '../auth/strategies/jwt.strategy.js';
import { ArReceiptsService } from './ar-receipts.service.js';
import { CreateArReceiptDto } from './dto/ar.dto.js';

@Controller('ar-receipts')
export class ArReceiptsController {
  constructor(private readonly arReceiptsService: ArReceiptsService) {}

  @Get()
  @RequirePermissions('ar_receipts.read')
  listReceipts(
    @Query('customerId') customerId?: string,
    @Query('status') status?: ArReceiptStatus,
  ) {
    return this.arReceiptsService.listReceipts(customerId, status);
  }

  @Post()
  @RequirePermissions('ar_receipts.create')
  createReceipt(
    @Body() dto: CreateArReceiptDto,
    @CurrentUser() user: AuthenticatedUser,
  ) {
    return this.arReceiptsService.createReceipt(dto, user.id);
  }

  @Post(':id/post')
  @HttpCode(HttpStatus.OK)
  @RequirePermissions('ar_receipts.allocate')
  postReceipt(
    @Param('id', new ParseUUIDPipe()) id: string,
    @CurrentUser() user: AuthenticatedUser,
  ) {
    return this.arReceiptsService.postReceipt(id, user.id);
  }

  @Get(':id/pdf')
  @RequirePermissions('ar_receipts.read')
  async downloadPdf(
    @Param('id', new ParseUUIDPipe()) id: string,
    @Res() res: Response,
  ) {
    const { filename, buffer } =
      await this.arReceiptsService.generateReceiptPdf(id);
    res.setHeader('Content-Type', 'application/pdf');
    res.setHeader(
      'Content-Disposition',
      `attachment; filename="${filename}"`,
    );
    res.send(buffer);
  }

  @Post(':id/send')
  @HttpCode(HttpStatus.OK)
  @RequirePermissions('ar_receipts.allocate')
  sendReceipt(
    @Param('id', new ParseUUIDPipe()) id: string,
    @CurrentUser() user: AuthenticatedUser,
  ) {
    return this.arReceiptsService.sendReceipt(id, user.id);
  }
}
