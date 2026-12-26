import {
  Body,
  Controller,
  Delete,
  Get,
  Param,
  ParseUUIDPipe,
  Patch,
  Post,
  Put,
} from '@nestjs/common';
import { CurrentUser } from '../auth/decorators/current-user.decorator.js';
import { RequirePermissions } from '../auth/decorators/require-permissions.decorator.js';
import type { AuthenticatedUser } from '../auth/strategies/jwt.strategy.js';
import {
  AssignRolePermissionsDto,
  CreateRoleDto,
  UpdateRoleDto,
} from './dto/roles.dto.js';
import { UsersService } from './users.service.js';

@Controller('roles')
export class RolesController {
  constructor(private readonly usersService: UsersService) {}

  @Get()
  @RequirePermissions('roles.read')
  listRoles() {
    return this.usersService.listRoles();
  }

  @Get(':id')
  @RequirePermissions('roles.read')
  getRole(@Param('id', new ParseUUIDPipe()) id: string) {
    return this.usersService.getRole(id);
  }

  @Post()
  @RequirePermissions('roles.assign')
  createRole(
    @Body() dto: CreateRoleDto,
    @CurrentUser() user: AuthenticatedUser,
  ) {
    return this.usersService.createRole(dto, user.id);
  }

  @Patch(':id')
  @RequirePermissions('roles.assign')
  updateRole(
    @Param('id', new ParseUUIDPipe()) id: string,
    @Body() dto: UpdateRoleDto,
    @CurrentUser() user: AuthenticatedUser,
  ) {
    return this.usersService.updateRole(id, dto, user.id);
  }

  @Put(':id/permissions')
  @RequirePermissions('roles.assign')
  assignRolePermissions(
    @Param('id', new ParseUUIDPipe()) id: string,
    @Body() dto: AssignRolePermissionsDto,
    @CurrentUser() user: AuthenticatedUser,
  ) {
    return this.usersService.assignRolePermissions(id, dto, user.id);
  }

  @Delete(':id')
  @RequirePermissions('roles.assign')
  deleteRole(
    @Param('id', new ParseUUIDPipe()) id: string,
    @CurrentUser() user: AuthenticatedUser,
  ) {
    return this.usersService.deleteRole(id, user.id);
  }
}
