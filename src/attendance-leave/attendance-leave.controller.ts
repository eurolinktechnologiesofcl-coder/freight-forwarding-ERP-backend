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
import { LeaveRequestStatus } from '@prisma/client';
import { CurrentUser } from '../auth/decorators/current-user.decorator.js';
import { RequirePermissions } from '../auth/decorators/require-permissions.decorator.js';
import type { AuthenticatedUser } from '../auth/strategies/jwt.strategy.js';
import { AttendanceLeaveService } from './attendance-leave.service.js';
import {
  CreateLeaveRequestDto,
  CreateLeaveTypeDto,
  RecordAttendanceDto,
  ReviewLeaveRequestDto,
} from './dto/attendance-leave.dto.js';

@Controller('attendance-leave')
export class AttendanceLeaveController {
  constructor(private readonly service: AttendanceLeaveService) {}

  @Get('attendance')
  @RequirePermissions('employees.read')
  listAttendance(
    @Query('workDate') workDate?: string,
    @Query('month') month?: string,
    @Query('year') year?: string,
    @Query('employeeId') employeeId?: string,
    @Query('departmentId') departmentId?: string,
    @Query('branchId') branchId?: string,
  ) {
    return this.service.listAttendance({
      workDate,
      month,
      year,
      employeeId,
      departmentId,
      branchId,
    });
  }

  @Post('attendance')
  @RequirePermissions('employees.update')
  recordAttendance(
    @Body() dto: RecordAttendanceDto,
    @CurrentUser() user: AuthenticatedUser,
  ) {
    return this.service.recordAttendance(dto, user.id);
  }

  @Get('leave-types')
  @RequirePermissions('employees.read')
  listLeaveTypes() {
    return this.service.listLeaveTypes();
  }

  @Post('leave-types')
  @RequirePermissions('employees.update')
  createLeaveType(
    @Body() dto: CreateLeaveTypeDto,
    @CurrentUser() user: AuthenticatedUser,
  ) {
    return this.service.createLeaveType(dto, user.id);
  }

  @Get('leave-balances')
  @RequirePermissions('employees.read')
  getLeaveBalances(@Query('employeeId') employeeId?: string) {
    return this.service.getLeaveBalances(employeeId);
  }

  @Get('leave-requests')
  @RequirePermissions('employees.read')
  listLeaveRequests(@Query('status') status?: LeaveRequestStatus) {
    return this.service.listLeaveRequests(status);
  }

  @Post('leave-requests')
  @RequirePermissions('employees.update')
  createLeaveRequest(
    @Body() dto: CreateLeaveRequestDto,
    @CurrentUser() user: AuthenticatedUser,
  ) {
    return this.service.createLeaveRequest(dto, user.id);
  }

  @Post('leave-requests/:id/approve')
  @HttpCode(HttpStatus.OK)
  @RequirePermissions('employees.update')
  approveLeaveRequest(
    @Param('id', new ParseUUIDPipe()) id: string,
    @Body() dto: ReviewLeaveRequestDto,
    @CurrentUser() user: AuthenticatedUser,
  ) {
    return this.service.approveLeaveRequest(id, dto, user.id);
  }

  @Post('leave-requests/:id/reject')
  @HttpCode(HttpStatus.OK)
  @RequirePermissions('employees.update')
  rejectLeaveRequest(
    @Param('id', new ParseUUIDPipe()) id: string,
    @Body() dto: ReviewLeaveRequestDto,
    @CurrentUser() user: AuthenticatedUser,
  ) {
    return this.service.rejectLeaveRequest(id, dto, user.id);
  }
}
