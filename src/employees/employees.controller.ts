import {
  Body,
  Controller,
  Delete,
  Get,
  Param,
  ParseUUIDPipe,
  Patch,
  Post,
} from '@nestjs/common';
import { CurrentUser } from '../auth/decorators/current-user.decorator.js';
import { RequirePermissions } from '../auth/decorators/require-permissions.decorator.js';
import type { AuthenticatedUser } from '../auth/strategies/jwt.strategy.js';
import {
  AddEmployeeDocumentDto,
  CreateEmployeeDto,
  UpdateEmployeeDto,
} from './dto/employees.dto.js';
import { EmployeesService } from './employees.service.js';

@Controller('employees')
export class EmployeesController {
  constructor(private readonly employeesService: EmployeesService) {}

  @Get()
  @RequirePermissions('employees.read')
  listEmployees() {
    return this.employeesService.listEmployees();
  }

  @Get(':id')
  @RequirePermissions('employees.read')
  getEmployee(@Param('id', new ParseUUIDPipe()) id: string) {
    return this.employeesService.getEmployee(id);
  }

  @Post()
  @RequirePermissions('employees.create')
  createEmployee(
    @Body() dto: CreateEmployeeDto,
    @CurrentUser() user: AuthenticatedUser,
  ) {
    return this.employeesService.createEmployee(dto, user.id);
  }

  @Patch(':id')
  @RequirePermissions('employees.update')
  updateEmployee(
    @Param('id', new ParseUUIDPipe()) id: string,
    @Body() dto: UpdateEmployeeDto,
    @CurrentUser() user: AuthenticatedUser,
  ) {
    return this.employeesService.updateEmployee(id, dto, user.id);
  }

  @Patch(':id/deactivate')
  @RequirePermissions('employees.deactivate')
  deactivateEmployee(
    @Param('id', new ParseUUIDPipe()) id: string,
    @CurrentUser() user: AuthenticatedUser,
  ) {
    return this.employeesService.deactivateEmployee(id, user.id);
  }

  @Patch(':id/reactivate')
  @RequirePermissions('employees.deactivate')
  reactivateEmployee(
    @Param('id', new ParseUUIDPipe()) id: string,
    @CurrentUser() user: AuthenticatedUser,
  ) {
    return this.employeesService.reactivateEmployee(id, user.id);
  }

  @Post(':id/documents')
  @RequirePermissions('employees.update')
  addDocument(
    @Param('id', new ParseUUIDPipe()) id: string,
    @Body() dto: AddEmployeeDocumentDto,
    @CurrentUser() user: AuthenticatedUser,
  ) {
    return this.employeesService.addDocument(id, dto, user.id);
  }

  @Delete(':id/documents/:documentId')
  @RequirePermissions('employees.update')
  removeDocument(
    @Param('id', new ParseUUIDPipe()) id: string,
    @Param('documentId', new ParseUUIDPipe()) documentId: string,
    @CurrentUser() user: AuthenticatedUser,
  ) {
    return this.employeesService.removeDocument(id, documentId, user.id);
  }
}
