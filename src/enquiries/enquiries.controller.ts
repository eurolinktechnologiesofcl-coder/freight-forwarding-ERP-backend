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
import { AssignEnquiryDto } from './dto/assign-enquiry.dto.js';
import { CancelEnquiryDto } from './dto/cancel-enquiry.dto.js';
import { CreateEnquiryDto } from './dto/create-enquiry.dto.js';
import { ListEnquiriesQueryDto } from './dto/list-enquiries-query.dto.js';
import { UpdateEnquiryDto } from './dto/update-enquiry.dto.js';
import { EnquiriesService } from './enquiries.service.js';

@Controller('enquiries')
export class EnquiriesController {
  constructor(private readonly enquiriesService: EnquiriesService) {}

  @Post()
  @RequirePermissions('enquiries.create')
  createEnquiry(
    @Body() dto: CreateEnquiryDto,
    @CurrentUser() user: AuthenticatedUser,
  ) {
    return this.enquiriesService.createEnquiry(dto, user.id);
  }

  @Get()
  @RequirePermissions('enquiries.read')
  listEnquiries(@Query() query: ListEnquiriesQueryDto) {
    return this.enquiriesService.listEnquiries(query);
  }

  @Get(':id')
  @RequirePermissions('enquiries.read')
  getEnquiryById(@Param('id', ParseUUIDPipe) id: string) {
    return this.enquiriesService.getEnquiryById(id);
  }

  @Patch(':id')
  @RequirePermissions('enquiries.update')
  updateEnquiry(
    @Param('id', ParseUUIDPipe) id: string,
    @Body() dto: UpdateEnquiryDto,
    @CurrentUser() user: AuthenticatedUser,
  ) {
    return this.enquiriesService.updateEnquiry(id, dto, user.id);
  }

  @Patch(':id/assign')
  @RequirePermissions('enquiries.assign')
  assignEnquiry(
    @Param('id', ParseUUIDPipe) id: string,
    @Body() dto: AssignEnquiryDto,
    @CurrentUser() user: AuthenticatedUser,
  ) {
    return this.enquiriesService.assignEnquiry(id, dto, user.id);
  }

  @Patch(':id/cancel')
  @RequirePermissions('enquiries.update')
  cancelEnquiry(
    @Param('id', ParseUUIDPipe) id: string,
    @Body() dto: CancelEnquiryDto,
    @CurrentUser() user: AuthenticatedUser,
  ) {
    return this.enquiriesService.cancelEnquiry(id, dto, user.id);
  }
}
