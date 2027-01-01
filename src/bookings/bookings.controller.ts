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
import { CurrentUser } from '../auth/decorators/current-user.decorator.js';
import { RequirePermissions } from '../auth/decorators/require-permissions.decorator.js';
import type { AuthenticatedUser } from '../auth/strategies/jwt.strategy.js';
import { BookingsService } from './bookings.service.js';
import { CancelBookingDto } from './dto/cancel-booking.dto.js';
import { CreateBookingFromQuotationDto } from './dto/create-booking-from-quotation.dto.js';
import { ListBookingsQueryDto } from './dto/list-bookings-query.dto.js';

@Controller('bookings')
export class BookingsController {
  constructor(private readonly bookingsService: BookingsService) {}

  @Post('from-quotation/:quotationId')
  @HttpCode(HttpStatus.CREATED)
  @RequirePermissions('bookings.create')
  createFromQuotation(
    @Param('quotationId', ParseUUIDPipe) quotationId: string,
    @Body() dto: CreateBookingFromQuotationDto,
    @CurrentUser() user: AuthenticatedUser,
  ) {
    return this.bookingsService.createFromQuotation(quotationId, dto, user.id);
  }

  @Get()
  @RequirePermissions('bookings.read')
  listBookings(@Query() query: ListBookingsQueryDto) {
    return this.bookingsService.listBookings(query);
  }

  @Get(':id/pdf')
  @RequirePermissions('bookings.read')
  async downloadBookingPdf(
    @Param('id', ParseUUIDPipe) id: string,
    @Res() res: Response,
  ) {
    const { filename, buffer } = await this.bookingsService.generateBookingPdf(id);
    res.setHeader('Content-Type', 'application/pdf');
    res.setHeader(
      'Content-Disposition',
      `attachment; filename="${filename}"`,
    );
    res.send(buffer);
  }

  @Get(':id')
  @RequirePermissions('bookings.read')
  getBookingById(@Param('id', ParseUUIDPipe) id: string) {
    return this.bookingsService.getBookingById(id);
  }

  @Post(':id/confirm')
  @HttpCode(HttpStatus.OK)
  @RequirePermissions('bookings.confirm')
  confirmBooking(
    @Param('id', ParseUUIDPipe) id: string,
    @CurrentUser() user: AuthenticatedUser,
  ) {
    return this.bookingsService.confirmBooking(id, user.id);
  }

  @Post(':id/cancel')
  @HttpCode(HttpStatus.OK)
  @RequirePermissions('bookings.cancel')
  cancelBooking(
    @Param('id', ParseUUIDPipe) id: string,
    @Body() dto: CancelBookingDto,
    @CurrentUser() user: AuthenticatedUser,
  ) {
    return this.bookingsService.cancelBooking(id, dto, user.id);
  }
}
