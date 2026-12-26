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
  Query,
} from '@nestjs/common';
import { CurrentUser } from '../auth/decorators/current-user.decorator.js';
import { RequirePermissions } from '../auth/decorators/require-permissions.decorator.js';
import type { AuthenticatedUser } from '../auth/strategies/jwt.strategy.js';
import {
  CreateEmployeeLoanDto,
  CreateSalaryAdvanceDto,
  CreateSalaryComponentDto,
  GeneratePayrollRunDto,
  PostPayrollGlDto,
  ReviewPayrollRunDto,
  UpsertSalaryStructureDto,
} from './dto/payroll.dto.js';
import { PayrollService } from './payroll.service.js';

@Controller('payroll')
export class PayrollController {
  constructor(private readonly payrollService: PayrollService) {}

  @Get('components')
  @RequirePermissions('payroll.read')
  listSalaryComponents(@Query('includeInactive') includeInactive?: string) {
    return this.payrollService.listSalaryComponents(includeInactive === 'true');
  }

  @Post('components')
  @RequirePermissions('payroll.create')
  createSalaryComponent(
    @Body() dto: CreateSalaryComponentDto,
    @CurrentUser() user: AuthenticatedUser,
  ) {
    return this.payrollService.createSalaryComponent(dto, user.id);
  }

  @Patch('components/:id/deactivate')
  @RequirePermissions('payroll.create')
  deactivateSalaryComponent(
    @Param('id', new ParseUUIDPipe()) id: string,
    @CurrentUser() user: AuthenticatedUser,
  ) {
    return this.payrollService.deactivateSalaryComponent(id, user.id);
  }

  @Get('salary-structures')
  @RequirePermissions('payroll.read')
  listSalaryStructures() {
    return this.payrollService.listSalaryStructures();
  }

  @Post('salary-structures')
  @RequirePermissions('payroll.create')
  upsertSalaryStructure(
    @Body() dto: UpsertSalaryStructureDto,
    @CurrentUser() user: AuthenticatedUser,
  ) {
    return this.payrollService.upsertSalaryStructure(dto, user.id);
  }

  @Get('advances')
  @RequirePermissions('payroll.read')
  listAdvances() {
    return this.payrollService.listAdvances();
  }

  @Post('advances')
  @RequirePermissions('payroll.create')
  createAdvance(
    @Body() dto: CreateSalaryAdvanceDto,
    @CurrentUser() user: AuthenticatedUser,
  ) {
    return this.payrollService.createAdvance(dto, user.id);
  }

  @Get('loans')
  @RequirePermissions('payroll.read')
  listLoans() {
    return this.payrollService.listLoans();
  }

  @Post('loans')
  @RequirePermissions('payroll.create')
  createLoan(
    @Body() dto: CreateEmployeeLoanDto,
    @CurrentUser() user: AuthenticatedUser,
  ) {
    return this.payrollService.createLoan(dto, user.id);
  }

  @Get('runs')
  @RequirePermissions('payroll.read')
  listPayrollRuns() {
    return this.payrollService.listPayrollRuns();
  }

  @Post('runs')
  @RequirePermissions('payroll.process')
  generatePayrollRun(
    @Body() dto: GeneratePayrollRunDto,
    @CurrentUser() user: AuthenticatedUser,
  ) {
    return this.payrollService.generatePayrollRun(dto, user.id);
  }

  @Post('runs/:id/submit')
  @HttpCode(HttpStatus.OK)
  @RequirePermissions('payroll.process')
  submitPayrollRun(
    @Param('id', new ParseUUIDPipe()) id: string,
    @CurrentUser() user: AuthenticatedUser,
  ) {
    return this.payrollService.submitPayrollRun(id, user.id);
  }

  @Delete('runs/:id')
  @HttpCode(HttpStatus.OK)
  @RequirePermissions('payroll.process')
  deleteDraftPayrollRun(
    @Param('id', new ParseUUIDPipe()) id: string,
    @CurrentUser() user: AuthenticatedUser,
  ) {
    return this.payrollService.deleteDraftPayrollRun(id, user.id);
  }

  @Post('runs/:id/approve')
  @HttpCode(HttpStatus.OK)
  @RequirePermissions('payroll.approve')
  approvePayrollRun(
    @Param('id', new ParseUUIDPipe()) id: string,
    @Body() dto: ReviewPayrollRunDto,
    @CurrentUser() user: AuthenticatedUser,
  ) {
    return this.payrollService.approvePayrollRun(id, dto, user.id);
  }

  @Post('runs/:id/reject')
  @HttpCode(HttpStatus.OK)
  @RequirePermissions('payroll.reject')
  rejectPayrollRun(
    @Param('id', new ParseUUIDPipe()) id: string,
    @Body() dto: ReviewPayrollRunDto,
    @CurrentUser() user: AuthenticatedUser,
  ) {
    return this.payrollService.rejectPayrollRun(id, dto, user.id);
  }

  @Post('runs/:id/post')
  @HttpCode(HttpStatus.OK)
  @RequirePermissions('payroll.process')
  postPayrollToGl(
    @Param('id', new ParseUUIDPipe()) id: string,
    @Body() dto: PostPayrollGlDto,
    @CurrentUser() user: AuthenticatedUser,
  ) {
    return this.payrollService.postPayrollToGl(id, dto, user.id);
  }
}
