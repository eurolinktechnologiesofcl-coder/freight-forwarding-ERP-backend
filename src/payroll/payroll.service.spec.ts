import {
  EmployeeLoanStatus,
  JournalEntryStatus,
  JournalSourceType,
  PayrollRunStatus,
  Prisma,
} from '@prisma/client';
import { vi } from 'vitest';
import type { PrismaService } from '../database/prisma.service.js';
import { PayrollService } from './payroll.service.js';

describe('PayrollService (HRP-04 to HRP-08)', () => {
  const employeeId = '11111111-1111-4111-8111-111111111111';
  const runId = '22222222-2222-4222-8222-222222222222';
  const creatorId = '33333333-3333-4333-8333-333333333333';
  const approverId = '44444444-4444-4444-8444-444444444444';

  it('computes and saves employee salary structure', async () => {
    const txMock = {
      salaryStructure: {
        updateMany: vi.fn().mockResolvedValue({ count: 0 }),
        create: vi.fn().mockImplementation(async ({ data }) => ({
          id: 'ss-1',
          ...data,
        })),
      },
      auditLog: { create: vi.fn().mockResolvedValue({}) },
    };

    const prismaMock = {
      employee: {
        findUnique: vi.fn().mockResolvedValue({
          id: employeeId,
          employeeCode: 'EMP-0001',
        }),
      },
      $transaction: vi.fn(async (cb: (tx: typeof txMock) => unknown) => cb(txMock)),
    };

    const service = new PayrollService(prismaMock as unknown as PrismaService);
    const created = await service.upsertSalaryStructure(
      {
        employeeId,
        effectiveFrom: '2026-12-01',
        basicSalary: '3000',
        housingAllowance: '1000',
        transportAllowance: '500',
        taxDeduction: '200',
      },
      creatorId,
    );

    expect(Number(created.totalEarnings)).toBe(4500);
    expect(Number(created.totalDeductions)).toBe(200);
    expect(Number(created.netSalary)).toBe(4300);
  });

  it('generates monthly payroll run with advance and loan deductions', async () => {
    const txMock = {
      payrollRun: {
        create: vi.fn().mockImplementation(async ({ data }) => ({
          id: runId,
          runNumber: data.runNumber,
          totalGross: data.totalGross,
          totalDeductions: data.totalDeductions,
          totalNet: data.totalNet,
        })),
      },
      auditLog: { create: vi.fn().mockResolvedValue({}) },
    };

    const prismaMock = {
      payrollRun: {
        findUnique: vi.fn().mockResolvedValue(null),
      },
      salaryStructure: {
        findMany: vi.fn().mockResolvedValue([
          {
            employeeId,
            basicSalary: new Prisma.Decimal('3000'),
            housingAllowance: new Prisma.Decimal('1000'),
            transportAllowance: new Prisma.Decimal('500'),
            otherAllowances: new Prisma.Decimal('0'),
            totalDeductions: new Prisma.Decimal('200'),
            employee: { id: employeeId, employeeCode: 'EMP-0001' },
          },
        ]),
      },
      salaryAdvance: {
        findMany: vi.fn().mockResolvedValue([
          { employeeId, amount: new Prisma.Decimal('300') },
        ]),
      },
      employeeLoan: {
        findMany: vi.fn().mockResolvedValue([
          {
            employeeId,
            monthlyInstallment: new Prisma.Decimal('250'),
            remainingBalance: new Prisma.Decimal('1000'),
          },
        ]),
      },
      $transaction: vi.fn(async (cb: (tx: typeof txMock) => unknown) => cb(txMock)),
    };

    const service = new PayrollService(prismaMock as unknown as PrismaService);
    const run = await service.generatePayrollRun(
      { month: 12, year: 2026 },
      creatorId,
    );

    expect(run.runNumber).toBe('PAY-202612');
    expect(prismaMock.salaryStructure.findMany).toHaveBeenCalledWith(
      expect.objectContaining({
        where: expect.objectContaining({
          isActive: true,
          effectiveFrom: { lte: new Date('2026-12-31T00:00:00.000Z') },
        }),
      }),
    );
    expect(Number(run.totalGross)).toBe(4500);
    expect(Number(run.totalDeductions)).toBe(750);
    expect(Number(run.totalNet)).toBe(3750);
  });

  it('allows creator to approve their own payroll run and posts PAYROLL journal to GL', async () => {
    const txMock = {
      payrollRun: {
        findUnique: vi.fn().mockResolvedValue({
          id: runId,
          runNumber: 'PAY-202612',
          month: 12,
          year: 2026,
          status: PayrollRunStatus.APPROVED,
          totalGross: new Prisma.Decimal('4500'),
          totalDeductions: new Prisma.Decimal('750'),
          totalNet: new Prisma.Decimal('3750'),
          items: [
            {
              employeeId,
              loanDeduction: new Prisma.Decimal('250'),
            },
          ],
        }),
        update: vi.fn().mockResolvedValue({
          id: runId,
          status: PayrollRunStatus.POSTED,
          journalEntryId: 'je-pay-1',
        }),
      },
      accountingConfig: {
        findFirst: vi.fn().mockResolvedValue({ baseCurrencyId: 'cur-usd' }),
      },
      $executeRaw: vi.fn().mockResolvedValue(1),
      $queryRaw: vi
        .fn()
        .mockResolvedValueOnce([
          {
            id: 'fy-1',
            status: 'OPEN',
            start_date: new Date('2026-01-01T00:00:00.000Z'),
            end_date: new Date('2026-12-31T00:00:00.000Z'),
          },
        ])
        .mockResolvedValueOnce([
          {
            id: 'per-1',
            fiscal_year_id: 'fy-1',
            status: 'OPEN',
            start_date: new Date('2026-12-01T00:00:00.000Z'),
            end_date: new Date('2026-12-31T00:00:00.000Z'),
          },
        ]),
      accountingPeriod: {
        findFirst: vi
          .fn()
          .mockResolvedValue({ id: 'per-1', fiscalYearId: 'fy-1' }),
      },
      journalEntry: {
        create: vi.fn().mockResolvedValue({ id: 'je-pay-1' }),
        update: vi.fn().mockResolvedValue({
          id: 'je-pay-1',
          status: JournalEntryStatus.POSTED,
        }),
      },
      salaryAdvance: { updateMany: vi.fn().mockResolvedValue({ count: 1 }) },
      employeeLoan: {
        findMany: vi.fn().mockResolvedValue([
          {
            id: 'loan-1',
            remainingBalance: new Prisma.Decimal('1000'),
            status: EmployeeLoanStatus.ACTIVE,
          },
        ]),
        update: vi.fn().mockResolvedValue({}),
      },
      auditLog: { create: vi.fn().mockResolvedValue({}) },
    };

    const prismaMock = {
      payrollRun: {
        findUnique: vi.fn().mockResolvedValue({
          id: runId,
          runNumber: 'PAY-202612',
          status: PayrollRunStatus.PENDING_APPROVAL,
          createdById: creatorId,
        }),
        update: vi.fn().mockResolvedValue({
          id: runId,
          status: PayrollRunStatus.APPROVED,
        }),
      },
      $transaction: vi.fn(async (cb: (tx: typeof txMock) => unknown) => cb(txMock)),
    };
    txMock.payrollRun.update.mockResolvedValueOnce({
      id: runId,
      status: PayrollRunStatus.APPROVED,
    });

    const service = new PayrollService(prismaMock as unknown as PrismaService);

    const selfApproved = await service.approvePayrollRun(
      runId,
      { comment: 'Self approved' },
      creatorId,
    );
    expect(selfApproved.status).toBe(PayrollRunStatus.APPROVED);

    const posted = await service.postPayrollToGl(
      runId,
      {
        expenseAccountId: 'acc-exp',
        payableAccountId: 'acc-pay',
        postingDate: '2026-12-07',
      },
      approverId,
    );

    expect(txMock.journalEntry.create).toHaveBeenCalledWith(
      expect.objectContaining({
        data: expect.objectContaining({
          sourceType: JournalSourceType.PAYROLL,
          status: JournalEntryStatus.DRAFT,
        }),
      }),
    );
    expect(txMock.employeeLoan.update).toHaveBeenCalledWith(
      expect.objectContaining({
        data: expect.objectContaining({
          remainingBalance: new Prisma.Decimal('750.00'),
        }),
      }),
    );
    expect(posted.status).toBe(PayrollRunStatus.POSTED);
  });

  it('creates custom salary components and computes configurable earnings/deductions totals in upsertSalaryStructure', async () => {
    const compEarnId = '77777777-7777-4777-8777-777777777777';
    const compDedId = '88888888-8888-4888-8888-888888888888';

    const txMock = {
      salaryComponent: {
        create: vi.fn().mockResolvedValue({
          id: compEarnId,
          code: 'FOOD',
          name: 'Food Allowance',
          type: 'EARNING',
          isActive: true,
        }),
        findMany: vi.fn().mockResolvedValue([
          { id: compEarnId, code: 'FOOD', type: 'EARNING', isActive: true },
          { id: compDedId, code: 'SOC', type: 'DEDUCTION', isActive: true },
        ]),
      },
      salaryStructure: {
        updateMany: vi.fn().mockResolvedValue({ count: 0 }),
        create: vi.fn().mockImplementation(async ({ data }) => ({
          id: 'ss-1',
          ...data,
        })),
      },
      auditLog: { create: vi.fn().mockResolvedValue({}) },
    };

    const prismaMock = {
      salaryComponent: {
        findUnique: vi.fn().mockResolvedValueOnce(null),
      },
      employee: {
        findUnique: vi.fn().mockResolvedValue({
          id: employeeId,
          employeeCode: 'EMP-0001',
        }),
      },
      $transaction: vi.fn(async (cb: (tx: typeof txMock) => unknown) => cb(txMock)),
    };

    const service = new PayrollService(prismaMock as unknown as PrismaService);

    const comp = await service.createSalaryComponent(
      { code: 'FOOD', name: 'Food Allowance', type: 'EARNING' },
      creatorId,
    );
    expect(comp.code).toBe('FOOD');

    const structure = await service.upsertSalaryStructure(
      {
        employeeId,
        effectiveFrom: '2026-12-11',
        currencyCode: 'KWD',
        basicSalary: '1000',
        components: [
          { componentId: compEarnId, amount: '150' },
          { componentId: compDedId, amount: '50' },
        ],
      },
      creatorId,
    );

    expect(structure.totalEarnings).toEqual(new Prisma.Decimal('1150.00'));
    expect(structure.totalDeductions).toEqual(new Prisma.Decimal('50.00'));
    expect(structure.netSalary).toEqual(new Prisma.Decimal('1100.00'));
  });
});
