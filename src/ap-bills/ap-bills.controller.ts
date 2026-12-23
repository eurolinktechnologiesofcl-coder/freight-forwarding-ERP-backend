import {
  Body,
  Controller,
  Delete,
  Get,
  HttpCode,
  HttpStatus,
  Param,
  ParseUUIDPipe,
  Patch,
  Post,
  Put,
  Query,
} from '@nestjs/common';
import { CurrentUser } from '../auth/decorators/current-user.decorator.js';
import { RequirePermissions } from '../auth/decorators/require-permissions.decorator.js';
import type { AuthenticatedUser } from '../auth/strategies/jwt.strategy.js';
import { ApBillsService } from './ap-bills.service.js';
import { ApMatchingService } from './ap-matching.service.js';
import {
  CreateApBillLineDto,
  UpdateApBillLineDto,
} from './dto/ap-bill-line-input.dto.js';
import {
  OverrideApMatchDto,
  UpdateApToleranceDto,
} from './dto/ap-matching.dto.js';
import { ApBillFxRateQueryDto } from './dto/ap-bill-fx-rate-query.dto.js';
import { CreateApBillDto } from './dto/create-ap-bill.dto.js';
import { ListApBillsDto } from './dto/list-ap-bills.dto.js';
import { PostApBillDto } from './dto/post-ap-bill.dto.js';
import { UpdateApBillDto } from './dto/update-ap-bill.dto.js';
import { VoidApBillDto } from './dto/void-ap-bill.dto.js';

@Controller('ap-bills')
export class ApBillsController {
  constructor(
    private readonly apBillsService: ApBillsService,
    private readonly apMatchingService: ApMatchingService,
  ) {}

  @Get('matching/tolerance')
  @RequirePermissions('ap_bills.read')
  getMatchingTolerance() {
    return this.apMatchingService.getToleranceConfig();
  }

  @Put('matching/tolerance')
  @RequirePermissions('ap_bills.approve')
  updateMatchingTolerance(
    @Body() dto: UpdateApToleranceDto,
    @CurrentUser() user: AuthenticatedUser,
  ) {
    return this.apMatchingService.updateToleranceConfig(dto, user.id);
  }

  @Post()
  @RequirePermissions('ap_bills.create')
  createDraft(
    @Body() dto: CreateApBillDto,
    @CurrentUser() user: AuthenticatedUser,
  ) {
    return this.apBillsService.createDraft(dto, user.id);
  }

  @Get()
  @RequirePermissions('ap_bills.read')
  listBills(@Query() query: ListApBillsDto) {
    return this.apBillsService.listBills(query);
  }

  @Get('fx-rate')
  @RequirePermissions('ap_bills.read')
  previewFxRate(
    @Query() query: ApBillFxRateQueryDto,
    @CurrentUser() user: AuthenticatedUser,
  ) {
    return this.apBillsService.previewFxRate(query, user.id);
  }

  @Get('eligible-job-costs')
  @RequirePermissions('ap_bills.read')
  getEligibleJobCosts(
    @Query('jobId', new ParseUUIDPipe()) jobId: string,
    @Query('vendorId', new ParseUUIDPipe()) vendorId: string,
    @Query('currencyId', new ParseUUIDPipe({ optional: true })) currencyId?: string,
  ) {
    return this.apBillsService.getEligibleJobCosts({
      jobId,
      vendorId,
      currencyId,
    });
  }

  @Get(':id')
  @RequirePermissions('ap_bills.read')
  getBillById(@Param('id', new ParseUUIDPipe()) id: string) {
    return this.apBillsService.getBillById(id);
  }

  @Patch(':id')
  @RequirePermissions('ap_bills.update')
  updateDraft(
    @Param('id', new ParseUUIDPipe()) id: string,
    @Body() dto: UpdateApBillDto,
    @CurrentUser() user: AuthenticatedUser,
  ) {
    return this.apBillsService.updateDraft(id, dto, user.id);
  }

  @Post(':id/lines')
  @RequirePermissions('ap_bills.update')
  addLine(
    @Param('id', new ParseUUIDPipe()) id: string,
    @Body() dto: CreateApBillLineDto,
    @CurrentUser() user: AuthenticatedUser,
  ) {
    return this.apBillsService.addLine(id, dto, user.id);
  }

  @Patch(':id/lines/:lineId')
  @RequirePermissions('ap_bills.update')
  updateLine(
    @Param('id', new ParseUUIDPipe()) id: string,
    @Param('lineId', new ParseUUIDPipe()) lineId: string,
    @Body() dto: UpdateApBillLineDto,
    @CurrentUser() user: AuthenticatedUser,
  ) {
    return this.apBillsService.updateLine(id, lineId, dto, user.id);
  }

  @Delete(':id/lines/:lineId')
  @RequirePermissions('ap_bills.update')
  deleteLine(
    @Param('id', new ParseUUIDPipe()) id: string,
    @Param('lineId', new ParseUUIDPipe()) lineId: string,
    @CurrentUser() user: AuthenticatedUser,
  ) {
    return this.apBillsService.deleteLine(id, lineId, user.id);
  }

  @Post(':id/submit')
  @HttpCode(HttpStatus.OK)
  @RequirePermissions('ap_bills.submit')
  submitDraft(
    @Param('id', new ParseUUIDPipe()) id: string,
    @CurrentUser() user: AuthenticatedUser,
  ) {
    return this.apBillsService.submitDraft(id, user.id);
  }

  @Post(':id/void')
  @HttpCode(HttpStatus.OK)
  @RequirePermissions('ap_bills.cancel')
  voidDraft(
    @Param('id', new ParseUUIDPipe()) id: string,
    @Body() dto: VoidApBillDto,
    @CurrentUser() user: AuthenticatedUser,
  ) {
    return this.apBillsService.voidDraft(id, dto, user.id);
  }

  @Post(':id/post')
  @HttpCode(HttpStatus.OK)
  @RequirePermissions('ap_bills.post')
  postBill(
    @Param('id', new ParseUUIDPipe()) id: string,
    @Body() dto: PostApBillDto,
    @CurrentUser() user: AuthenticatedUser,
  ) {
    return this.apBillsService.postBill(id, dto, user.id);
  }

  @Post(':id/match')
  @HttpCode(HttpStatus.OK)
  @RequirePermissions('ap_bills.update')
  runThreeWayMatch(
    @Param('id', new ParseUUIDPipe()) id: string,
    @CurrentUser() user: AuthenticatedUser,
  ) {
    return this.apMatchingService.runThreeWayMatch(id, user.id);
  }

  @Post(':id/match-override')
  @HttpCode(HttpStatus.OK)
  @RequirePermissions('ap_bills.approve')
  overrideMatch(
    @Param('id', new ParseUUIDPipe()) id: string,
    @Body() dto: OverrideApMatchDto,
    @CurrentUser() user: AuthenticatedUser,
  ) {
    return this.apMatchingService.overrideMatch(id, dto, user.id);
  }
}
