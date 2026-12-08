import { Controller, Get } from '@nestjs/common';
import { RequirePermissions } from '../auth/decorators/require-permissions.decorator.js';
import { UsersService } from './users.service.js';

@Controller('permissions')
export class PermissionsController {
  constructor(private readonly usersService: UsersService) {}

  @Get()
  @RequirePermissions('permissions.read')
  listPermissions() {
    return this.usersService.listPermissions();
  }
}
