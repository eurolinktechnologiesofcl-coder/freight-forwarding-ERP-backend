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
import { ApPaymentStatus } from '@prisma/client';
import { CurrentUser } from '../auth/decorators/current-user.decorator.js';
import { RequirePermissions } from '../auth/decorators/require-permissions.decorator.js';
import type { AuthenticatedUser } from '../auth/strategies/jwt.strategy.js';
import { ApPaymentsService } from './ap-payments.service.js';
import {
  CreateApPaymentBatchDto,
  CreateApPaymentDto,
  ReconcileVendorStatementDto,
} from './dto/ap-payment.dto.js';

@Controller('ap-payments')
export class ApPaymentsController {
  constructor(private readonly apPaymentsService: ApPaymentsService) {}

  @Get()
  @RequirePermissions('ap_payments.read')
  listPayments(
    @Query('vendorId') vendorId?: string,
    @Query('status') status?: ApPaymentStatus,
  ) {
    return this.apPaymentsService.listPayments(vendorId, status);
  }

  @Post()
  @RequirePermissions('ap_payments.create')
  createPayment(
    @Body() dto: CreateApPaymentDto,
    @CurrentUser() user: AuthenticatedUser,
  ) {
    return this.apPaymentsService.createPayment(dto, user.id);
  }

  @Get('batches')
  @RequirePermissions('ap_payments.read')
  listBatches() {
    return this.apPaymentsService.listBatches();
  }

  @Post('batches')
  @RequirePermissions('ap_payments.create')
  createBatch(
    @Body() dto: CreateApPaymentBatchDto,
    @CurrentUser() user: AuthenticatedUser,
  ) {
    return this.apPaymentsService.createBatch(dto, user.id);
  }

  @Post('batches/:batchId/execute')
  @HttpCode(HttpStatus.OK)
  @RequirePermissions('ap_payments.process')
  executeBatch(
    @Param('batchId', new ParseUUIDPipe()) batchId: string,
    @CurrentUser() user: AuthenticatedUser,
  ) {
    return this.apPaymentsService.executeBatch(batchId, user.id);
  }

  @Get('reconciliation/:vendorId')
  @RequirePermissions('ap_payments.read')
  getVendorStatement(@Param('vendorId', new ParseUUIDPipe()) vendorId: string) {
    return this.apPaymentsService.getVendorStatement(vendorId);
  }

  @Post('reconciliation/:vendorId')
  @HttpCode(HttpStatus.OK)
  @RequirePermissions('ap_payments.read')
  reconcileVendorStatement(
    @Param('vendorId', new ParseUUIDPipe()) vendorId: string,
    @Body() dto: ReconcileVendorStatementDto,
  ) {
    return this.apPaymentsService.reconcileVendorStatement(vendorId, dto);
  }

  @Get(':id')
  @RequirePermissions('ap_payments.read')
  getPaymentById(@Param('id', new ParseUUIDPipe()) id: string) {
    return this.apPaymentsService.getPaymentById(id);
  }

  @Post(':id/post')
  @HttpCode(HttpStatus.OK)
  @RequirePermissions('ap_payments.process')
  postPayment(
    @Param('id', new ParseUUIDPipe()) id: string,
    @CurrentUser() user: AuthenticatedUser,
  ) {
    return this.apPaymentsService.postPayment(id, user.id);
  }
}
