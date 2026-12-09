import { ForbiddenException } from '@nestjs/common';
import {
  AttendanceStatus,
  LeaveRequestStatus,
  Prisma,
} from '@prisma/client';
import { vi } from 'vitest';
import type { PrismaService } from '../database/prisma.service.js';
import { AttendanceLeaveService } from './attendance-leave.service.js';

describe('AttendanceLeaveService (HRP-03)', () => {
  const employeeId = '11111111-1111-4111-8111-111111111111';
  const leaveTypeId = '22222222-2222-4222-8222-222222222222';
  const requestId = '33333333-3333-4333-8333-333333333333';
  const submitterId = '44444444-4444-4444-8444-444444444444';
  const approverId = '55555555-5555-4555-8555-555555555555';

  it('records daily attendance via upsert and writes audit log', async () => {
    const txMock = {
      attendanceRecord: {
        upsert: vi.fn().mockResolvedValue({
          id: 'att-1',
          employeeId,
          status: AttendanceStatus.PRESENT,
          workingHours: new Prisma.Decimal('8.5'),
        }),
      },
      auditLog: { create: vi.fn().mockResolvedValue({}) },
    };

    const prismaMock = {
      employee: {
        findUnique: vi.fn().mockResolvedValue({
          id: employeeId,
          employeeCode: 'EMP-0001',
          fullName: 'Aarav Nair',
        }),
      },
      $transaction: vi.fn(async (cb: (tx: typeof txMock) => unknown) => cb(txMock)),
    };

    const service = new AttendanceLeaveService(
      prismaMock as unknown as PrismaService,
    );

    const rec = await service.recordAttendance(
      {
        employeeId,
        workDate: '2026-12-07',
        status: AttendanceStatus.PRESENT,
        checkInTime: '09:00',
        checkOutTime: '17:30',
        workingHours: '8.5',
      },
      submitterId,
    );

    expect(rec.status).toBe(AttendanceStatus.PRESENT);
    expect(txMock.attendanceRecord.upsert).toHaveBeenCalled();
  });

  it('calculates remaining leave balances from approved leave requests', async () => {
    const prismaMock = {
      employee: {
        findMany: vi.fn().mockResolvedValue([
          { id: employeeId, employeeCode: 'EMP-0001', fullName: 'Aarav Nair' },
        ]),
      },
      leaveType: {
        findMany: vi.fn().mockResolvedValue([
          {
            id: leaveTypeId,
            code: 'ANNUAL',
            name: 'Annual Leave',
            annualQuotaDays: 20,
          },
        ]),
      },
      leaveRequest: {
        findMany: vi.fn().mockResolvedValue([
          {
            employeeId,
            leaveTypeId,
            totalDays: new Prisma.Decimal('4'),
          },
        ]),
      },
    };

    const service = new AttendanceLeaveService(
      prismaMock as unknown as PrismaService,
    );

    const balances = await service.getLeaveBalances();
    expect(balances).toHaveLength(1);
    expect(balances[0].annualQuotaDays).toBe(20);
    expect(balances[0].usedDays).toBe(4);
    expect(balances[0].remainingDays).toBe(16);
  });

  it('enforces maker-checker on approveLeaveRequest and marks ON_LEAVE attendance', async () => {
    const txMock = {
      leaveRequest: {
        update: vi.fn().mockResolvedValue({
          id: requestId,
          status: LeaveRequestStatus.APPROVED,
        }),
      },
      attendanceRecord: {
        upsert: vi.fn().mockResolvedValue({}),
      },
      auditLog: { create: vi.fn().mockResolvedValue({}) },
    };

    const prismaMock = {
      leaveRequest: {
        findUnique: vi.fn().mockResolvedValue({
          id: requestId,
          requestNumber: 'LVR-00001',
          employeeId,
          fromDate: new Date('2026-12-10T00:00:00Z'),
          toDate: new Date('2026-12-11T00:00:00Z'),
          status: LeaveRequestStatus.PENDING_APPROVAL,
          submittedById: submitterId,
          employee: { employeeCode: 'EMP-0001' },
        }),
      },
      $transaction: vi.fn(async (cb: (tx: typeof txMock) => unknown) => cb(txMock)),
    };

    const service = new AttendanceLeaveService(
      prismaMock as unknown as PrismaService,
    );

    await expect(
      service.approveLeaveRequest(requestId, {}, submitterId),
    ).rejects.toThrow(ForbiddenException);

    const approved = await service.approveLeaveRequest(
      requestId,
      { comment: 'Approved' },
      approverId,
    );
    expect(approved.status).toBe(LeaveRequestStatus.APPROVED);
    expect(txMock.attendanceRecord.upsert).toHaveBeenCalledTimes(2);
  });
});
