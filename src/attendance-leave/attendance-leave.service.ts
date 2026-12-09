import {
  BadRequestException,
  ConflictException,
  ForbiddenException,
  Injectable,
  NotFoundException,
} from '@nestjs/common';
import {
  AttendanceStatus,
  LeaveRequestStatus,
  Prisma,
} from '@prisma/client';
import { PrismaService } from '../database/prisma.service.js';
import type {
  CreateLeaveRequestDto,
  CreateLeaveTypeDto,
  RecordAttendanceDto,
  ReviewLeaveRequestDto,
} from './dto/attendance-leave.dto.js';

@Injectable()
export class AttendanceLeaveService {
  constructor(private readonly prisma: PrismaService) {}

  async listAttendance(filters: {
    workDate?: string;
    month?: string;
    year?: string;
    employeeId?: string;
    departmentId?: string;
    branchId?: string;
  }) {
    const records = await this.prisma.attendanceRecord.findMany({
      where: {
        ...(filters.employeeId ? { employeeId: filters.employeeId } : {}),
        ...(filters.workDate ? { workDate: new Date(filters.workDate) } : {}),
        ...(filters.departmentId || filters.branchId
          ? {
              employee: {
                ...(filters.departmentId
                  ? { departmentId: filters.departmentId }
                  : {}),
                ...(filters.branchId ? { branchId: filters.branchId } : {}),
              },
            }
          : {}),
      },
      include: {
        employee: {
          select: {
            id: true,
            employeeCode: true,
            fullName: true,
            branch: { select: { id: true, name: true } },
            department: { select: { id: true, name: true } },
          },
        },
      },
      orderBy: [{ workDate: 'desc' }, { createdAt: 'desc' }],
    });

    return records.filter((r) => {
      const iso = r.workDate.toISOString().slice(0, 10);
      if (filters.year && !iso.startsWith(filters.year)) return false;
      if (filters.month && iso.slice(5, 7) !== filters.month.padStart(2, '0')) {
        return false;
      }
      return true;
    });
  }

  async recordAttendance(dto: RecordAttendanceDto, actorId: string) {
    const employee = await this.prisma.employee.findUnique({
      where: { id: dto.employeeId },
      select: { id: true, employeeCode: true, fullName: true },
    });
    if (!employee) {
      throw new NotFoundException(`Employee ${dto.employeeId} not found`);
    }

    const workDate = new Date(dto.workDate);

    return this.prisma.$transaction(async (tx) => {
      const saved = await tx.attendanceRecord.upsert({
        where: {
          employeeId_workDate: {
            employeeId: dto.employeeId,
            workDate,
          },
        },
        create: {
          employeeId: dto.employeeId,
          workDate,
          status: dto.status,
          checkInTime: dto.checkInTime ?? null,
          checkOutTime: dto.checkOutTime ?? null,
          workingHours: dto.workingHours
            ? new Prisma.Decimal(dto.workingHours)
            : null,
          remarks: dto.remarks ?? null,
        },
        update: {
          status: dto.status,
          checkInTime: dto.checkInTime ?? null,
          checkOutTime: dto.checkOutTime ?? null,
          workingHours: dto.workingHours
            ? new Prisma.Decimal(dto.workingHours)
            : null,
          remarks: dto.remarks ?? null,
        },
        include: {
          employee: {
            select: { id: true, employeeCode: true, fullName: true },
          },
        },
      });

      await tx.auditLog.create({
        data: {
          userId: actorId,
          module: 'ATTENDANCE_LEAVE',
          action: 'ATTENDANCE_RECORDED',
          description: `Recorded ${dto.status} attendance for ${employee.employeeCode} on ${dto.workDate}`,
        },
      });

      return saved;
    });
  }

  async listLeaveTypes() {
    return this.prisma.leaveType.findMany({
      orderBy: { name: 'asc' },
    });
  }

  async createLeaveType(dto: CreateLeaveTypeDto, actorId: string) {
    const existing = await this.prisma.leaveType.findFirst({
      where: {
        OR: [{ code: dto.code }, { name: dto.name }],
      },
      select: { id: true },
    });
    if (existing) {
      throw new ConflictException(
        `Leave type with code "${dto.code}" or name "${dto.name}" already exists`,
      );
    }

    return this.prisma.$transaction(async (tx) => {
      const created = await tx.leaveType.create({
        data: {
          code: dto.code,
          name: dto.name,
          annualQuotaDays: dto.annualQuotaDays,
          isPaid: dto.isPaid ?? true,
        },
      });

      await tx.auditLog.create({
        data: {
          userId: actorId,
          module: 'ATTENDANCE_LEAVE',
          action: 'LEAVE_TYPE_CREATED',
          description: `Created leave type ${created.code} (${created.name}, ${created.annualQuotaDays} days)`,
        },
      });

      return created;
    });
  }

  async getLeaveBalances(employeeId?: string) {
    const [employees, leaveTypes, approvedRequests] = await Promise.all([
      this.prisma.employee.findMany({
        where: {
          isActive: true,
          ...(employeeId ? { id: employeeId } : {}),
        },
        select: { id: true, employeeCode: true, fullName: true },
        orderBy: { employeeCode: 'asc' },
      }),
      this.prisma.leaveType.findMany({
        where: { isActive: true },
        orderBy: { name: 'asc' },
      }),
      this.prisma.leaveRequest.findMany({
        where: {
          status: LeaveRequestStatus.APPROVED,
          ...(employeeId ? { employeeId } : {}),
        },
        select: { employeeId: true, leaveTypeId: true, totalDays: true },
      }),
    ]);

    const usedMap = new Map<string, number>();
    for (const req of approvedRequests) {
      const key = `${req.employeeId}::${req.leaveTypeId}`;
      usedMap.set(key, (usedMap.get(key) ?? 0) + Number(req.totalDays));
    }

    const balances: {
      employeeId: string;
      employeeCode: string;
      employeeName: string;
      leaveTypeId: string;
      leaveTypeCode: string;
      leaveTypeName: string;
      annualQuotaDays: number;
      usedDays: number;
      remainingDays: number;
    }[] = [];

    for (const emp of employees) {
      for (const lt of leaveTypes) {
        const usedDays = usedMap.get(`${emp.id}::${lt.id}`) ?? 0;
        balances.push({
          employeeId: emp.id,
          employeeCode: emp.employeeCode,
          employeeName: emp.fullName,
          leaveTypeId: lt.id,
          leaveTypeCode: lt.code,
          leaveTypeName: lt.name,
          annualQuotaDays: lt.annualQuotaDays,
          usedDays,
          remainingDays: Math.max(0, lt.annualQuotaDays - usedDays),
        });
      }
    }

    return balances;
  }

  async listLeaveRequests(status?: LeaveRequestStatus) {
    return this.prisma.leaveRequest.findMany({
      where: status ? { status } : undefined,
      include: {
        employee: {
          select: { id: true, employeeCode: true, fullName: true },
        },
        leaveType: {
          select: { id: true, code: true, name: true, isPaid: true },
        },
        submittedBy: { select: { id: true, name: true, email: true } },
        reviewedBy: { select: { id: true, name: true, email: true } },
      },
      orderBy: { createdAt: 'desc' },
    });
  }

  async createLeaveRequest(dto: CreateLeaveRequestDto, actorId: string) {
    const from = new Date(dto.fromDate);
    const to = new Date(dto.toDate);
    if (to < from) {
      throw new BadRequestException('toDate must be on or after fromDate');
    }

    const [employee, leaveType] = await Promise.all([
      this.prisma.employee.findUnique({
        where: { id: dto.employeeId },
        select: { id: true, employeeCode: true, fullName: true },
      }),
      this.prisma.leaveType.findUnique({
        where: { id: dto.leaveTypeId },
        select: { id: true, code: true, name: true },
      }),
    ]);
    if (!employee) {
      throw new NotFoundException(`Employee ${dto.employeeId} not found`);
    }
    if (!leaveType) {
      throw new NotFoundException(`Leave type ${dto.leaveTypeId} not found`);
    }

    const totalDays =
      Math.floor((to.getTime() - from.getTime()) / (1000 * 60 * 60 * 24)) + 1;

    return this.prisma.$transaction(async (tx) => {
      const count = await tx.leaveRequest.count();
      const requestNumber = `LVR-${String(count + 1).padStart(5, '0')}`;

      const created = await tx.leaveRequest.create({
        data: {
          requestNumber,
          employeeId: dto.employeeId,
          leaveTypeId: dto.leaveTypeId,
          fromDate: from,
          toDate: to,
          totalDays: new Prisma.Decimal(totalDays),
          reason: dto.reason,
          status: LeaveRequestStatus.PENDING_APPROVAL,
          submittedById: actorId,
        },
        include: {
          employee: {
            select: { id: true, employeeCode: true, fullName: true },
          },
          leaveType: {
            select: { id: true, code: true, name: true, isPaid: true },
          },
        },
      });

      await tx.auditLog.create({
        data: {
          userId: actorId,
          module: 'ATTENDANCE_LEAVE',
          action: 'LEAVE_REQUEST_SUBMITTED',
          description: `Submitted leave request ${created.requestNumber} for ${employee.employeeCode} (${totalDays} day(s))`,
        },
      });

      return created;
    });
  }

  async approveLeaveRequest(
    id: string,
    dto: ReviewLeaveRequestDto,
    actorId: string,
  ) {
    const existing = await this.prisma.leaveRequest.findUnique({
      where: { id },
      include: { employee: { select: { employeeCode: true } } },
    });
    if (!existing) {
      throw new NotFoundException(`Leave request ${id} not found`);
    }
    if (existing.status !== LeaveRequestStatus.PENDING_APPROVAL) {
      throw new ConflictException(
        `Only PENDING_APPROVAL leave requests can be approved`,
      );
    }
    if (existing.submittedById === actorId) {
      throw new ForbiddenException(
        'Maker-checker violation: submitter cannot approve their own leave request',
      );
    }

    return this.prisma.$transaction(async (tx) => {
      const updated = await tx.leaveRequest.update({
        where: { id },
        data: {
          status: LeaveRequestStatus.APPROVED,
          reviewedById: actorId,
          reviewedAt: new Date(),
          reviewComment: dto.comment ?? null,
        },
      });

      // Mark attendance ON_LEAVE for each day in [fromDate, toDate]
      const cursor = new Date(existing.fromDate);
      while (cursor <= existing.toDate) {
        const workDate = new Date(cursor);
        await tx.attendanceRecord.upsert({
          where: {
            employeeId_workDate: {
              employeeId: existing.employeeId,
              workDate,
            },
          },
          create: {
            employeeId: existing.employeeId,
            workDate,
            status: AttendanceStatus.ON_LEAVE,
            remarks: `Approved leave ${existing.requestNumber}`,
          },
          update: {
            status: AttendanceStatus.ON_LEAVE,
            remarks: `Approved leave ${existing.requestNumber}`,
          },
        });
        cursor.setUTCDate(cursor.getUTCDate() + 1);
      }

      await tx.auditLog.create({
        data: {
          userId: actorId,
          module: 'ATTENDANCE_LEAVE',
          action: 'LEAVE_REQUEST_APPROVED',
          description: `Approved leave request ${existing.requestNumber} for ${existing.employee.employeeCode}`,
        },
      });

      return updated;
    });
  }

  async rejectLeaveRequest(
    id: string,
    dto: ReviewLeaveRequestDto,
    actorId: string,
  ) {
    const existing = await this.prisma.leaveRequest.findUnique({
      where: { id },
      include: { employee: { select: { employeeCode: true } } },
    });
    if (!existing) {
      throw new NotFoundException(`Leave request ${id} not found`);
    }
    if (existing.status !== LeaveRequestStatus.PENDING_APPROVAL) {
      throw new ConflictException(
        `Only PENDING_APPROVAL leave requests can be rejected`,
      );
    }
    if (existing.submittedById === actorId) {
      throw new ForbiddenException(
        'Maker-checker violation: submitter cannot reject their own leave request',
      );
    }

    return this.prisma.$transaction(async (tx) => {
      const updated = await tx.leaveRequest.update({
        where: { id },
        data: {
          status: LeaveRequestStatus.REJECTED,
          reviewedById: actorId,
          reviewedAt: new Date(),
          reviewComment: dto.comment ?? null,
        },
      });

      await tx.auditLog.create({
        data: {
          userId: actorId,
          module: 'ATTENDANCE_LEAVE',
          action: 'LEAVE_REQUEST_REJECTED',
          description: `Rejected leave request ${existing.requestNumber} for ${existing.employee.employeeCode}`,
        },
      });

      return updated;
    });
  }
}
