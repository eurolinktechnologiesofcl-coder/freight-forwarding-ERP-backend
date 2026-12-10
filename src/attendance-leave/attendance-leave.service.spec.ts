import {
  BadRequestException,
  ConflictException,
  ForbiddenException,
} from '@nestjs/common';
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

  beforeEach(() => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date('2026-12-07T08:00:00.000Z'));
  });

  afterEach(() => {
    vi.useRealTimers();
  });

  it('records daily attendance via upsert and writes audit log', async () => {
    const txMock = {
      leaveRequest: { findFirst: vi.fn().mockResolvedValue(null) },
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

  it('rejects past and future dates in recordAttendance', async () => {
    const prismaMock = {
      employee: {
        findUnique: vi.fn().mockResolvedValue({
          id: employeeId,
          employeeCode: 'EMP-0001',
          fullName: 'Aarav Nair',
        }),
      },
    };
    const service = new AttendanceLeaveService(
      prismaMock as unknown as PrismaService,
    );

    await expect(
      service.recordAttendance(
        {
          employeeId,
          workDate: '2026-12-06',
          status: AttendanceStatus.PRESENT,
        },
        submitterId,
      ),
    ).rejects.toThrow(BadRequestException);

    await expect(
      service.recordAttendance(
        {
          employeeId,
          workDate: '2026-12-08',
          status: AttendanceStatus.PRESENT,
        },
        submitterId,
      ),
    ).rejects.toThrow(BadRequestException);
  });

  it('blocks PRESENT attendance when a full-day or half-day leave exists, but allows HALF_DAY attendance with half-day leave', async () => {
    const txMock = {
      leaveRequest: { findFirst: vi.fn() },
      attendanceRecord: {
        upsert: vi.fn().mockResolvedValue({
          id: 'att-1',
          employeeId,
          status: AttendanceStatus.HALF_DAY,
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

    txMock.leaveRequest.findFirst.mockResolvedValueOnce({
      requestNumber: 'LVR-00001',
      status: LeaveRequestStatus.PENDING_APPROVAL,
      totalDays: new Prisma.Decimal('1'),
    });
    await expect(
      service.recordAttendance(
        { employeeId, workDate: '2026-12-07', status: AttendanceStatus.PRESENT },
        submitterId,
      ),
    ).rejects.toThrow(ConflictException);

    txMock.leaveRequest.findFirst.mockResolvedValueOnce({
      requestNumber: 'LVR-00002',
      status: LeaveRequestStatus.APPROVED,
      totalDays: new Prisma.Decimal('0.5'),
    });
    await expect(
      service.recordAttendance(
        { employeeId, workDate: '2026-12-07', status: AttendanceStatus.PRESENT },
        submitterId,
      ),
    ).rejects.toThrow(ConflictException);

    txMock.leaveRequest.findFirst.mockResolvedValueOnce({
      requestNumber: 'LVR-00002',
      status: LeaveRequestStatus.APPROVED,
      totalDays: new Prisma.Decimal('0.5'),
    });
    const halfDay = await service.recordAttendance(
      { employeeId, workDate: '2026-12-07', status: AttendanceStatus.HALF_DAY },
      submitterId,
    );
    expect(halfDay.status).toBe(AttendanceStatus.HALF_DAY);
  });

  it('validates past dates, multi-day half-day, overlapping leaves, and attendance conflicts in createLeaveRequest', async () => {
    const txMock = {
      leaveRequest: {
        findFirst: vi.fn().mockResolvedValue(null),
        count: vi.fn().mockResolvedValue(0),
        create: vi.fn().mockResolvedValue({
          id: requestId,
          requestNumber: 'LVR-00001',
          totalDays: new Prisma.Decimal('0.5'),
          status: LeaveRequestStatus.PENDING_APPROVAL,
        }),
      },
      attendanceRecord: {
        findFirst: vi.fn().mockResolvedValue(null),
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
      leaveType: {
        findUnique: vi.fn().mockResolvedValue({
          id: leaveTypeId,
          code: 'ANNUAL',
          name: 'Annual Leave',
        }),
      },
      $transaction: vi.fn(async (cb: (tx: typeof txMock) => unknown) => cb(txMock)),
    };
    const service = new AttendanceLeaveService(
      prismaMock as unknown as PrismaService,
    );

    // Past date rejected
    await expect(
      service.createLeaveRequest(
        {
          employeeId,
          leaveTypeId,
          fromDate: '2026-12-06',
          toDate: '2026-12-06',
          reason: 'Past',
        },
        submitterId,
      ),
    ).rejects.toThrow(BadRequestException);

    // Half-day spanning multiple dates rejected
    await expect(
      service.createLeaveRequest(
        {
          employeeId,
          leaveTypeId,
          fromDate: '2026-12-07',
          toDate: '2026-12-08',
          isHalfDay: true,
          reason: 'Multi half-day',
        },
        submitterId,
      ),
    ).rejects.toThrow(BadRequestException);

    // Overlapping leave request rejected
    txMock.leaveRequest.findFirst.mockResolvedValueOnce({
      requestNumber: 'LVR-00001',
      status: LeaveRequestStatus.PENDING_APPROVAL,
    });
    await expect(
      service.createLeaveRequest(
        {
          employeeId,
          leaveTypeId,
          fromDate: '2026-12-07',
          toDate: '2026-12-07',
          reason: 'Overlap',
        },
        submitterId,
      ),
    ).rejects.toThrow(ConflictException);

    // PRESENT attendance blocks leave request
    txMock.leaveRequest.findFirst.mockResolvedValueOnce(null);
    txMock.attendanceRecord.findFirst.mockResolvedValueOnce({
      workDate: new Date('2026-12-07T00:00:00.000Z'),
      status: AttendanceStatus.PRESENT,
    });
    await expect(
      service.createLeaveRequest(
        {
          employeeId,
          leaveTypeId,
          fromDate: '2026-12-07',
          toDate: '2026-12-07',
          reason: 'Full day present conflict',
        },
        submitterId,
      ),
    ).rejects.toThrow(ConflictException);

    // HALF_DAY attendance blocks full-day leave, allows half-day leave (0.5)
    txMock.leaveRequest.findFirst.mockResolvedValueOnce(null);
    txMock.attendanceRecord.findFirst.mockResolvedValueOnce({
      workDate: new Date('2026-12-07T00:00:00.000Z'),
      status: AttendanceStatus.HALF_DAY,
    });
    await expect(
      service.createLeaveRequest(
        {
          employeeId,
          leaveTypeId,
          fromDate: '2026-12-07',
          toDate: '2026-12-07',
          reason: 'Full day leave on half day',
        },
        submitterId,
      ),
    ).rejects.toThrow(ConflictException);

    txMock.leaveRequest.findFirst.mockResolvedValueOnce(null);
    txMock.attendanceRecord.findFirst.mockResolvedValueOnce({
      workDate: new Date('2026-12-07T00:00:00.000Z'),
      status: AttendanceStatus.HALF_DAY,
    });
    const halfDayLeave = await service.createLeaveRequest(
      {
        employeeId,
        leaveTypeId,
        fromDate: '2026-12-07',
        toDate: '2026-12-07',
        isHalfDay: true,
        reason: 'Half day leave',
      },
      submitterId,
    );
    expect(Number(halfDayLeave.totalDays)).toBe(0.5);
  });

  it('marks HALF_DAY instead of ON_LEAVE when approving a 0.5-day leave request', async () => {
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
          requestNumber: 'LVR-00003',
          employeeId,
          fromDate: new Date('2026-12-07T00:00:00Z'),
          toDate: new Date('2026-12-07T00:00:00Z'),
          totalDays: new Prisma.Decimal('0.5'),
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

    await service.approveLeaveRequest(requestId, {}, approverId);
    expect(txMock.attendanceRecord.upsert).toHaveBeenCalledWith(
      expect.objectContaining({
        create: expect.objectContaining({ status: AttendanceStatus.HALF_DAY }),
        update: expect.objectContaining({ status: AttendanceStatus.HALF_DAY }),
      }),
    );
  });
});
