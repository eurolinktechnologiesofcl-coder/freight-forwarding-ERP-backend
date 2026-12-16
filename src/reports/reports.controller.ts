import { Controller, Get, Query } from '@nestjs/common';
import { RequirePermissions } from '../auth/decorators/require-permissions.decorator.js';
import {
  AnalyticsFilterDto,
  ApReportFilterDto,
  ArReportFilterDto,
  FinancialReportFilterDto,
} from './dto/reports.dto.js';
import { ReportsService } from './reports.service.js';

@Controller('reports')
export class ReportsController {
  constructor(private readonly reportsService: ReportsService) {}

  @Get('analytics')
  @RequirePermissions('reports.read')
  getAnalyticsSummary(@Query() filters: AnalyticsFilterDto) {
    return this.reportsService.getAnalyticsSummary(filters);
  }

  @Get('pnl')
  @RequirePermissions('reports.read')
  getProfitAndLoss(@Query() filters: FinancialReportFilterDto) {
    return this.reportsService.getProfitAndLoss(filters);
  }

  @Get('balance-sheet')
  @RequirePermissions('reports.read')
  getBalanceSheet(@Query() filters: FinancialReportFilterDto) {
    return this.reportsService.getBalanceSheet(filters);
  }

  @Get('cash-flow')
  @RequirePermissions('reports.read')
  getCashFlow(@Query() filters: FinancialReportFilterDto) {
    return this.reportsService.getCashFlow(filters);
  }

  @Get('ap-ageing')
  @RequirePermissions('reports.read')
  getApAgeing(@Query() filters: FinancialReportFilterDto) {
    return this.reportsService.getApAgeing(filters);
  }

  @Get('tax-ledger')
  @RequirePermissions('reports.read')
  getTaxLedger(@Query() filters: FinancialReportFilterDto) {
    return this.reportsService.getTaxLedger(filters);
  }

  @Get('ar')
  @RequirePermissions('reports.read')
  getArReport(@Query() filters: ArReportFilterDto) {
    return this.reportsService.getArReport(filters);
  }

  @Get('ap')
  @RequirePermissions('reports.read')
  getApReport(@Query() filters: ApReportFilterDto) {
    return this.reportsService.getApReport(filters);
  }
}
