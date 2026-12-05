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
import { CreateBranchDto } from './dto/create-branch.dto.js';
import { CreateDepartmentDto } from './dto/create-department.dto.js';
import { CreateDesignationDto } from './dto/create-designation.dto.js';
import { ListBranchesQueryDto } from './dto/list-branches-query.dto.js';
import { ListDepartmentsQueryDto } from './dto/list-departments-query.dto.js';
import { ListDesignationsQueryDto } from './dto/list-designations-query.dto.js';
import { UpdateBranchDto } from './dto/update-branch.dto.js';
import { UpdateDepartmentDto } from './dto/update-department.dto.js';
import { UpdateDesignationDto } from './dto/update-designation.dto.js';
import { OrgStructureService } from './org-structure.service.js';

@Controller('branches')
export class BranchesController {
  constructor(private readonly orgStructureService: OrgStructureService) {}

  @Post()
  @RequirePermissions('master_data.create')
  createBranch(
    @Body() dto: CreateBranchDto,
    @CurrentUser() user: AuthenticatedUser,
  ) {
    return this.orgStructureService.createBranch(dto, user.id);
  }

  @Get()
  @RequirePermissions('master_data.read')
  listBranches(@Query() query: ListBranchesQueryDto) {
    return this.orgStructureService.listBranches(query);
  }

  @Get(':id')
  @RequirePermissions('master_data.read')
  getBranchById(@Param('id', ParseUUIDPipe) id: string) {
    return this.orgStructureService.getBranchById(id);
  }

  @Patch(':id')
  @RequirePermissions('master_data.update')
  updateBranch(
    @Param('id', ParseUUIDPipe) id: string,
    @Body() dto: UpdateBranchDto,
    @CurrentUser() user: AuthenticatedUser,
  ) {
    return this.orgStructureService.updateBranch(id, dto, user.id);
  }

  @Patch(':id/deactivate')
  @RequirePermissions('master_data.deactivate')
  deactivateBranch(
    @Param('id', ParseUUIDPipe) id: string,
    @CurrentUser() user: AuthenticatedUser,
  ) {
    return this.orgStructureService.deactivateBranch(id, user.id);
  }
}

@Controller('departments')
export class DepartmentsController {
  constructor(private readonly orgStructureService: OrgStructureService) {}

  @Post()
  @RequirePermissions('master_data.create')
  createDepartment(
    @Body() dto: CreateDepartmentDto,
    @CurrentUser() user: AuthenticatedUser,
  ) {
    return this.orgStructureService.createDepartment(dto, user.id);
  }

  @Get()
  @RequirePermissions('master_data.read')
  listDepartments(@Query() query: ListDepartmentsQueryDto) {
    return this.orgStructureService.listDepartments(query);
  }

  @Get(':id')
  @RequirePermissions('master_data.read')
  getDepartmentById(@Param('id', ParseUUIDPipe) id: string) {
    return this.orgStructureService.getDepartmentById(id);
  }

  @Patch(':id')
  @RequirePermissions('master_data.update')
  updateDepartment(
    @Param('id', ParseUUIDPipe) id: string,
    @Body() dto: UpdateDepartmentDto,
    @CurrentUser() user: AuthenticatedUser,
  ) {
    return this.orgStructureService.updateDepartment(id, dto, user.id);
  }

  @Patch(':id/deactivate')
  @RequirePermissions('master_data.deactivate')
  deactivateDepartment(
    @Param('id', ParseUUIDPipe) id: string,
    @CurrentUser() user: AuthenticatedUser,
  ) {
    return this.orgStructureService.deactivateDepartment(id, user.id);
  }
}

@Controller('designations')
export class DesignationsController {
  constructor(private readonly orgStructureService: OrgStructureService) {}

  @Post()
  @RequirePermissions('master_data.create')
  createDesignation(
    @Body() dto: CreateDesignationDto,
    @CurrentUser() user: AuthenticatedUser,
  ) {
    return this.orgStructureService.createDesignation(dto, user.id);
  }

  @Get()
  @RequirePermissions('master_data.read')
  listDesignations(@Query() query: ListDesignationsQueryDto) {
    return this.orgStructureService.listDesignations(query);
  }

  @Get(':id')
  @RequirePermissions('master_data.read')
  getDesignationById(@Param('id', ParseUUIDPipe) id: string) {
    return this.orgStructureService.getDesignationById(id);
  }

  @Patch(':id')
  @RequirePermissions('master_data.update')
  updateDesignation(
    @Param('id', ParseUUIDPipe) id: string,
    @Body() dto: UpdateDesignationDto,
    @CurrentUser() user: AuthenticatedUser,
  ) {
    return this.orgStructureService.updateDesignation(id, dto, user.id);
  }

  @Patch(':id/deactivate')
  @RequirePermissions('master_data.deactivate')
  deactivateDesignation(
    @Param('id', ParseUUIDPipe) id: string,
    @CurrentUser() user: AuthenticatedUser,
  ) {
    return this.orgStructureService.deactivateDesignation(id, user.id);
  }
}
