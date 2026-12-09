import { Module } from '@nestjs/common';
import { DatabaseModule } from '../database/database.module.js';
import { AttendanceLeaveController } from './attendance-leave.controller.js';
import { AttendanceLeaveService } from './attendance-leave.service.js';

@Module({
  imports: [DatabaseModule],
  controllers: [AttendanceLeaveController],
  providers: [AttendanceLeaveService],
  exports: [AttendanceLeaveService],
})
export class AttendanceLeaveModule {}
