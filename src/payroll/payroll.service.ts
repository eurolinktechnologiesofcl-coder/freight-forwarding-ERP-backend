import {
  BadRequestException,
  ConflictException,
  Injectable,
  NotFoundException,
  UnprocessableEntityException,
} from '@nestjs/common';
import {
  EmployeeLoanStatus,
  JournalEntryStatus,
  JournalSourceType,
  PayrollRunStatus,
  Prisma,
  SalaryAdvanceStatus,
  SalaryComponentType,
} from '@prisma/client';
import { PrismaService } from '../database/prisma.service.js';
import { lockAndValidateOpenPeriodByDate } from '../accounting-periods/period-lock.util.js';
import type {
  CreateEmployeeLoanDto,
  CreateSalaryAdvanceDto,
  CreateSalaryComponentDto,
  GeneratePayrollRunDto,
  PostPayrollGlDto,
  ReviewPayrollRunDto,
  UpsertSalaryStructureDto,
} from './dto/payroll.dto.js';

@Injectable()
export class PayrollService {
  constructor(private readonly prisma: PrismaService) {}

  async listSalaryComponents(includeInactive = false) {
    return this.prisma.salaryComponent.findMany({
      where: includeInactive ? undefined : { isActive: true },
      orderBy: [{ type: 'asc' }, { name: 'asc' }],
    });
  }

  async createSalaryComponent(dto: CreateSalaryComponentDto, actorId: string) {
    const existing = await this.prisma.salaryComponent.findUnique({
      where: { code: dto.code },
      select: { id: true },
    });
    if (existing) {
      throw new ConflictException(`Salary component code "${dto.code}" already exists`);
    }

    return this.prisma.$transaction(async (tx) => {
      const created = await tx.salaryComponent.create({
        data: {
          code: dto.code,
          name: dto.name,
          type: dto.type,
          isActive: true,
        },
      });
      await tx.auditLog.create({
        data: {
          userId: actorId,
          module: 'PAYROLL',
          action: 'SALARY_COMPONENT_CREATED',
          description: `Created salary component ${created.code} (${created.name}, ${created.type})`,
        },
      });
      return created;
    });
  }

  async deactivateSalaryComponent(id: string, actorId: string) {
    const existing = await this.prisma.salaryComponent.findUnique({ where: { id } });
    if (!existing) {
      throw new NotFoundException(`Salary component ${id} not found`);
    }
    return this.prisma.$transaction(async (tx) => {
      const updated = await tx.salaryComponent.update({
        where: { id },
        data: { isActive: false },
      });
      await tx.auditLog.create({
        data: {
          userId: actorId,
          module: 'PAYROLL',
          action: 'SALARY_COMPONENT_DEACTIVATED',
          description: `Deactivated salary component ${existing.code}`,
        },
      });
      return updated;
    });
  }

  async listSalaryStructures() {
    return this.prisma.salaryStructure.findMany({
      where: { isActive: true },
      include: {
        employee: {
          select: {
            id: true,
            employeeCode: true,
            fullName: true,
            branch: { select: { name: true } },
            department: { select: { name: true } },
          },
        },
        lines: {
          include: {
            component: {
              select: { id: true, code: true, name: true, type: true, isActive: true },
            },
          },
          orderBy: { component: { name: 'asc' } },
        },
      },
      orderBy: { createdAt: 'desc' },
    });
  }

  async upsertSalaryStructure(dto: UpsertSalaryStructureDto, actorId: string) {
    const employee = await this.prisma.employee.findUnique({
      where: { id: dto.employeeId },
      select: { id: true, employeeCode: true },
    });
    if (!employee) {
      throw new NotFoundException(`Employee ${dto.employeeId} not found`);
    }

    const basic = Number(dto.basicSalary);
    if (!Number.isFinite(basic) || basic < 0) {
      throw new BadRequestException('Basic salary must be a valid non-negative number');
    }

    const housing = Number(dto.housingAllowance ?? 0);
    const transport = Number(dto.transportAllowance ?? 0);
    const otherAll = Number(dto.otherAllowances ?? 0);
    const taxDed = Number(dto.taxDeduction ?? 0);
    const otherDed = Number(dto.otherDeductions ?? 0);
    for (const [label, val] of [
      ['housingAllowance', housing],
      ['transportAllowance', transport],
      ['otherAllowances', otherAll],
      ['taxDeduction', taxDed],
      ['otherDeductions', otherDed],
    ] as const) {
      if (!Number.isFinite(val) || val < 0) {
        throw new BadRequestException(`${label} must be a valid non-negative number`);
      }
    }

    const componentInputs = dto.components ?? [];
    const seenIds = new Set<string>();
    for (const item of componentInputs) {
      if (seenIds.has(item.componentId)) {
        throw new BadRequestException('Duplicate salary component in structure');
      }
      seenIds.add(item.componentId);
      const amt = Number(item.amount);
      if (!Number.isFinite(amt) || amt < 0) {
        throw new BadRequestException('Component amount must be a valid non-negative number');
      }
    }

    return this.prisma.$transaction(async (tx) => {
      let customEarnings = 0;
      let customDeductions = 0;

      if (componentInputs.length > 0) {
        const components = await tx.salaryComponent.findMany({
          where: { id: { in: Array.from(seenIds) } },
          select: { id: true, code: true, type: true, isActive: true },
        });
        const compMap = new Map(components.map((c) => [c.id, c]));
        for (const item of componentInputs) {
          const comp = compMap.get(item.componentId);
          if (!comp) {
            throw new NotFoundException(`Salary component ${item.componentId} not found`);
          }
          if (!comp.isActive) {
            throw new UnprocessableEntityException(`Salary component ${comp.code} is inactive`);
          }
          const amt = Number(item.amount);
          if (comp.type === SalaryComponentType.EARNING) {
            customEarnings += amt;
          } else {
            customDeductions += amt;
          }
        }
      }

      const totalEarnings = basic + housing + transport + otherAll + customEarnings;
      const totalDeductions = taxDed + otherDed + customDeductions;
      const netSalary = Math.max(0, totalEarnings - totalDeductions);

      await tx.salaryStructure.updateMany({
        where: { employeeId: dto.employeeId, isActive: true },
        data: { isActive: false },
      });

      const created = await tx.salaryStructure.create({
        data: {
          employeeId: dto.employeeId,
          effectiveFrom: new Date(dto.effectiveFrom),
          currencyCode: dto.currencyCode ?? 'USD',
          basicSalary: new Prisma.Decimal(basic.toFixed(2)),
          housingAllowance: new Prisma.Decimal(housing.toFixed(2)),
          transportAllowance: new Prisma.Decimal(transport.toFixed(2)),
          otherAllowances: new Prisma.Decimal((otherAll + customEarnings).toFixed(2)),
          taxDeduction: new Prisma.Decimal(taxDed.toFixed(2)),
          otherDeductions: new Prisma.Decimal((otherDed + customDeductions).toFixed(2)),
          totalEarnings: new Prisma.Decimal(totalEarnings.toFixed(2)),
          totalDeductions: new Prisma.Decimal(totalDeductions.toFixed(2)),
          netSalary: new Prisma.Decimal(netSalary.toFixed(2)),
          isActive: true,
          ...(componentInputs.length > 0
            ? {
                lines: {
                  create: componentInputs.map((item) => ({
                    componentId: item.componentId,
                    amount: new Prisma.Decimal(Number(item.amount).toFixed(2)),
                  })),
                },
              }
            : {}),
        },
        include: {
          employee: {
            select: { id: true, employeeCode: true, fullName: true },
          },
          lines: {
            include: {
              component: {
                select: { id: true, code: true, name: true, type: true, isActive: true },
              },
            },
          },
        },
      });

      await tx.auditLog.create({
        data: {
          userId: actorId,
          module: 'PAYROLL',
          action: 'SALARY_STRUCTURE_SAVED',
          description: `Configured salary structure for ${employee.employeeCode} (Net: ${netSalary.toFixed(2)})`,
        },
      });

      return created;
    });
  }

  async listAdvances() {
    return this.prisma.salaryAdvance.findMany({
      include: {
        employee: {
          select: { id: true, employeeCode: true, fullName: true },
        },
      },
      orderBy: { advanceDate: 'desc' },
    });
  }

  async createAdvance(dto: CreateSalaryAdvanceDto, actorId: string) {
    const employee = await this.prisma.employee.findUnique({
      where: { id: dto.employeeId },
      select: { id: true, employeeCode: true },
    });
    if (!employee) {
      throw new NotFoundException(`Employee ${dto.employeeId} not found`);
    }
    const amount = Number(dto.amount);
    if (!Number.isFinite(amount) || amount <= 0) {
      throw new BadRequestException('Advance amount must be greater than 0');
    }

    return this.prisma.$transaction(async (tx) => {
      const count = await tx.salaryAdvance.count();
      const advanceNo = `ADV-${String(count + 1).padStart(5, '0')}`;

      const created = await tx.salaryAdvance.create({
        data: {
          advanceNo,
          employeeId: dto.employeeId,
          advanceDate: new Date(dto.advanceDate),
          amount: new Prisma.Decimal(amount.toFixed(2)),
          deductMonth: dto.deductMonth,
          deductYear: dto.deductYear,
          reason: dto.reason,
          status: SalaryAdvanceStatus.OPEN,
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
          module: 'PAYROLL',
          action: 'SALARY_ADVANCE_CREATED',
          description: `Recorded salary advance ${created.advanceNo} for ${employee.employeeCode}`,
        },
      });

      return created;
    });
  }

  async listLoans() {
    return this.prisma.employeeLoan.findMany({
      include: {
        employee: {
          select: { id: true, employeeCode: true, fullName: true },
        },
      },
      orderBy: { loanDate: 'desc' },
    });
  }

  async createLoan(dto: CreateEmployeeLoanDto, actorId: string) {
    const employee = await this.prisma.employee.findUnique({
      where: { id: dto.employeeId },
      select: { id: true, employeeCode: true },
    });
    if (!employee) {
      throw new NotFoundException(`Employee ${dto.employeeId} not found`);
    }

    const principal = Number(dto.principalAmount);
    const installment = Number(dto.monthlyInstallment);
    if (!Number.isFinite(principal) || principal <= 0) {
      throw new BadRequestException('Principal amount must be greater than 0');
    }
    if (!Number.isFinite(installment) || installment <= 0) {
      throw new BadRequestException('Monthly installment must be greater than 0');
    }

    return this.prisma.$transaction(async (tx) => {
      const count = await tx.employeeLoan.count();
      const loanNo = `LON-${String(count + 1).padStart(5, '0')}`;

      const created = await tx.employeeLoan.create({
        data: {
          loanNo,
          employeeId: dto.employeeId,
          loanDate: new Date(dto.loanDate),
          principalAmount: new Prisma.Decimal(principal.toFixed(2)),
          monthlyInstallment: new Prisma.Decimal(installment.toFixed(2)),
          remainingBalance: new Prisma.Decimal(principal.toFixed(2)),
          reason: dto.reason,
          status: EmployeeLoanStatus.ACTIVE,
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
          module: 'PAYROLL',
          action: 'EMPLOYEE_LOAN_CREATED',
          description: `Recorded employee loan ${created.loanNo} for ${employee.employeeCode}`,
        },
      });

      return created;
    });
  }

  async listPayrollRuns() {
    return this.prisma.payrollRun.findMany({
      include: {
        createdBy: { select: { id: true, name: true } },
        approvedBy: { select: { id: true, name: true } },
        postedBy: { select: { id: true, name: true } },
        items: {
          include: {
            employee: {
              select: {
                id: true,
                employeeCode: true,
                fullName: true,
                branch: { select: { name: true } },
                department: { select: { name: true } },
                designation: { select: { name: true } },
                bankName: true,
                iban: true,
                accountNumber: true,
              },
            },
          },
          orderBy: { employee: { employeeCode: 'asc' } },
        },
      },
      orderBy: [{ year: 'desc' }, { month: 'desc' }],
    });
  }

  async generatePayrollRun(dto: GeneratePayrollRunDto, actorId: string) {
    const existing = await this.prisma.payrollRun.findUnique({
      where: { month_year: { month: dto.month, year: dto.year } },
      select: { id: true, runNumber: true },
    });
    if (existing) {
      throw new ConflictException(
        `Payroll run ${existing.runNumber} already exists for ${dto.month}/${dto.year}`,
      );
    }

    const periodEnd = new Date(Date.UTC(dto.year, dto.month, 0));
    const candidateStructures = await this.prisma.salaryStructure.findMany({
      where: {
        isActive: true,
        effectiveFrom: { lte: periodEnd },
        employee: { isActive: true },
      },
      include: { employee: { select: { id: true, employeeCode: true } } },
      orderBy: [{ effectiveFrom: 'desc' }, { createdAt: 'desc' }],
    });
    const seenEmployees = new Set<string>();
    const structures = candidateStructures.filter((s) => {
      if (seenEmployees.has(s.employeeId)) return false;
      seenEmployees.add(s.employeeId);
      return true;
    });
    if (structures.length === 0) {
      throw new UnprocessableEntityException(
        `No active employees with salary structures effective on or before ${periodEnd.toISOString().slice(0, 10)}`,
      );
    }

    const [openAdvances, activeLoans] = await Promise.all([
      this.prisma.salaryAdvance.findMany({
        where: {
          status: SalaryAdvanceStatus.OPEN,
          deductMonth: dto.month,
          deductYear: dto.year,
        },
      }),
      this.prisma.employeeLoan.findMany({
        where: { status: EmployeeLoanStatus.ACTIVE },
      }),
    ]);

    const itemsData = structures.map((s) => {
      const basic = Number(s.basicSalary);
      const allowances =
        Number(s.housingAllowance) +
        Number(s.transportAllowance) +
        Number(s.otherAllowances);
      const gross = basic + allowances;
      const standardDed = Number(s.totalDeductions);
      const advanceDed = openAdvances
        .filter((a) => a.employeeId === s.employeeId)
        .reduce((sum, a) => sum + Number(a.amount), 0);
      const loanDed = activeLoans
        .filter((l) => l.employeeId === s.employeeId)
        .reduce(
          (sum, l) =>
            sum + Math.min(Number(l.monthlyInstallment), Number(l.remainingBalance)),
          0,
        );
      const totalDed = standardDed + advanceDed + loanDed;
      const net = Math.max(0, gross - totalDed);

      return {
        employeeId: s.employeeId,
        basicSalary: new Prisma.Decimal(basic.toFixed(2)),
        allowancesTotal: new Prisma.Decimal(allowances.toFixed(2)),
        grossSalary: new Prisma.Decimal(gross.toFixed(2)),
        standardDeductions: new Prisma.Decimal(standardDed.toFixed(2)),
        advanceDeduction: new Prisma.Decimal(advanceDed.toFixed(2)),
        loanDeduction: new Prisma.Decimal(loanDed.toFixed(2)),
        totalDeductions: new Prisma.Decimal(totalDed.toFixed(2)),
        netSalary: new Prisma.Decimal(net.toFixed(2)),
      };
    });

    const totalGross = itemsData.reduce(
      (sum, i) => sum + Number(i.grossSalary),
      0,
    );
    const totalDeductions = itemsData.reduce(
      (sum, i) => sum + Number(i.totalDeductions),
      0,
    );
    const totalNet = itemsData.reduce((sum, i) => sum + Number(i.netSalary), 0);

    return this.prisma.$transaction(async (tx) => {
      const runNumber = `PAY-${dto.year}${String(dto.month).padStart(2, '0')}`;
      const created = await tx.payrollRun.create({
        data: {
          runNumber,
          month: dto.month,
          year: dto.year,
          status: PayrollRunStatus.DRAFT,
          totalGross: new Prisma.Decimal(totalGross.toFixed(2)),
          totalDeductions: new Prisma.Decimal(totalDeductions.toFixed(2)),
          totalNet: new Prisma.Decimal(totalNet.toFixed(2)),
          createdById: actorId,
          items: { create: itemsData },
        },
      });

      await tx.auditLog.create({
        data: {
          userId: actorId,
          module: 'PAYROLL',
          action: 'PAYROLL_RUN_GENERATED',
          description: `Generated payroll run ${created.runNumber} (${itemsData.length} employees, Net: ${totalNet.toFixed(2)})`,
        },
      });

      return created;
    });
  }

  async submitPayrollRun(id: string, actorId: string) {
    const run = await this.prisma.payrollRun.findUnique({ where: { id } });
    if (!run) {
      throw new NotFoundException(`Payroll run ${id} not found`);
    }
    if (run.status !== PayrollRunStatus.DRAFT) {
      throw new ConflictException(`Only DRAFT payroll runs can be submitted`);
    }

    return this.prisma.$transaction(async (tx) => {
      const updated = await tx.payrollRun.update({
        where: { id },
        data: { status: PayrollRunStatus.PENDING_APPROVAL },
      });
      await tx.auditLog.create({
        data: {
          userId: actorId,
          module: 'PAYROLL',
          action: 'PAYROLL_RUN_SUBMITTED',
          description: `Submitted payroll run ${run.runNumber} for approval`,
        },
      });
      return updated;
    });
  }

  async approvePayrollRun(
    id: string,
    dto: ReviewPayrollRunDto,
    actorId: string,
  ) {
    const run = await this.prisma.payrollRun.findUnique({ where: { id } });
    if (!run) {
      throw new NotFoundException(`Payroll run ${id} not found`);
    }
    if (run.status !== PayrollRunStatus.PENDING_APPROVAL) {
      throw new ConflictException(
        `Only PENDING_APPROVAL payroll runs can be approved`,
      );
    }

    return this.prisma.$transaction(async (tx) => {
      const updated = await tx.payrollRun.update({
        where: { id },
        data: {
          status: PayrollRunStatus.APPROVED,
          approvedById: actorId,
          approvedAt: new Date(),
          reviewComment: dto.comment ?? null,
        },
      });
      await tx.auditLog.create({
        data: {
          userId: actorId,
          module: 'PAYROLL',
          action: 'PAYROLL_RUN_APPROVED',
          description: `Approved payroll run ${run.runNumber}`,
        },
      });
      return updated;
    });
  }

  async rejectPayrollRun(
    id: string,
    dto: ReviewPayrollRunDto,
    actorId: string,
  ) {
    const run = await this.prisma.payrollRun.findUnique({ where: { id } });
    if (!run) {
      throw new NotFoundException(`Payroll run ${id} not found`);
    }
    if (run.status !== PayrollRunStatus.PENDING_APPROVAL) {
      throw new ConflictException(
        `Only PENDING_APPROVAL payroll runs can be rejected`,
      );
    }

    return this.prisma.$transaction(async (tx) => {
      const updated = await tx.payrollRun.update({
        where: { id },
        data: {
          status: PayrollRunStatus.REJECTED,
          approvedById: actorId,
          approvedAt: new Date(),
          reviewComment: dto.comment ?? null,
        },
      });
      await tx.auditLog.create({
        data: {
          userId: actorId,
          module: 'PAYROLL',
          action: 'PAYROLL_RUN_REJECTED',
          description: `Rejected payroll run ${run.runNumber}`,
        },
      });
      return updated;
    });
  }

  async postPayrollToGl(id: string, dto: PostPayrollGlDto, actorId: string) {
    return this.prisma.$transaction(async (tx) => {
      const run = await tx.payrollRun.findUnique({
        where: { id },
        include: { items: true },
      });
      if (!run) {
        throw new NotFoundException(`Payroll run ${id} not found`);
      }
      if (run.status !== PayrollRunStatus.APPROVED) {
        throw new ConflictException(
          `Only APPROVED payroll runs can be posted to GL`,
        );
      }

      await tx.$executeRaw`
        SELECT id
        FROM accounting_configs
        WHERE is_active = true
        ORDER BY id ASC
        FOR SHARE
      `;

      const config = await tx.accountingConfig.findFirst({
        where: { isActive: true },
        orderBy: { createdAt: 'asc' },
      });
      if (!config) {
        throw new UnprocessableEntityException(
          'No active accounting configuration found',
        );
      }

      const postDate = dto.postingDate ? new Date(dto.postingDate) : new Date();
      const period = await lockAndValidateOpenPeriodByDate(
        tx,
        postDate,
        'No open accounting period for payroll posting date',
      );

      const gross = Number(run.totalGross);
      const net = Number(run.totalNet);
      const deductions = Number(run.totalDeductions);
      const entryNumber = `JE-PAY-${run.year}${String(run.month).padStart(2, '0')}`;

      const lines: {
        lineNumber: number;
        accountId: string;
        description: string;
        debitAmount: Prisma.Decimal;
        creditAmount: Prisma.Decimal;
        debitBase: Prisma.Decimal;
        creditBase: Prisma.Decimal;
      }[] = [
        {
          lineNumber: 1,
          accountId: dto.expenseAccountId,
          description: `Payroll Expense — ${run.runNumber}`,
          debitAmount: new Prisma.Decimal(gross.toFixed(2)),
          creditAmount: new Prisma.Decimal(0),
          debitBase: new Prisma.Decimal(gross.toFixed(2)),
          creditBase: new Prisma.Decimal(0),
        },
        {
          lineNumber: 2,
          accountId: dto.payableAccountId,
          description: `Net Salaries Payable — ${run.runNumber}`,
          debitAmount: new Prisma.Decimal(0),
          creditAmount: new Prisma.Decimal(net.toFixed(2)),
          debitBase: new Prisma.Decimal(0),
          creditBase: new Prisma.Decimal(net.toFixed(2)),
        },
      ];

      if (deductions > 0) {
        lines.push({
          lineNumber: 3,
          accountId: dto.deductionAccountId ?? dto.payableAccountId,
          description: `Payroll Deductions / Recoveries — ${run.runNumber}`,
          debitAmount: new Prisma.Decimal(0),
          creditAmount: new Prisma.Decimal(deductions.toFixed(2)),
          debitBase: new Prisma.Decimal(0),
          creditBase: new Prisma.Decimal(deductions.toFixed(2)),
        });
      }

      const journal = await tx.journalEntry.create({
        data: {
          entryNumber,
          entryDate: postDate,
          postingDate: postDate,
          fiscalYearId: period.fiscalYearId,
          accountingPeriodId: period.id,
          sourceType: JournalSourceType.PAYROLL,
          sourceEntityId: run.id,
          sourceReference: run.runNumber,
          currencyId: config.baseCurrencyId,
          baseCurrencyId: config.baseCurrencyId,
          exchangeRate: new Prisma.Decimal(1),
          description: `Monthly Payroll Posting ${run.runNumber}`,
          status: JournalEntryStatus.DRAFT,
          totalDebitBase: new Prisma.Decimal(gross.toFixed(2)),
          totalCreditBase: new Prisma.Decimal(gross.toFixed(2)),
          createdById: actorId,
          lines: { create: lines },
        },
      });

      await tx.journalEntry.update({
        where: { id: journal.id },
        data: {
          status: JournalEntryStatus.POSTED,
          postedById: actorId,
          postedAt: postDate,
        },
      });

      // Settle open advances & update loan balances
      await tx.salaryAdvance.updateMany({
        where: {
          status: SalaryAdvanceStatus.OPEN,
          deductMonth: run.month,
          deductYear: run.year,
        },
        data: { status: SalaryAdvanceStatus.DEDUCTED },
      });

      for (const item of run.items) {
        const loanDed = Number(item.loanDeduction);
        if (loanDed <= 0) continue;
        const activeLoans = await tx.employeeLoan.findMany({
          where: {
            employeeId: item.employeeId,
            status: EmployeeLoanStatus.ACTIVE,
          },
          orderBy: { loanDate: 'asc' },
        });
        let remainingToApply = loanDed;
        for (const loan of activeLoans) {
          if (remainingToApply <= 0) break;
          const curBal = Number(loan.remainingBalance);
          const applied = Math.min(curBal, remainingToApply);
          const nextBal = Math.max(0, curBal - applied);
          remainingToApply -= applied;
          await tx.employeeLoan.update({
            where: { id: loan.id },
            data: {
              remainingBalance: new Prisma.Decimal(nextBal.toFixed(2)),
              ...(nextBal === 0 ? { status: EmployeeLoanStatus.COMPLETED } : {}),
            },
          });
        }
      }

      const posted = await tx.payrollRun.update({
        where: { id },
        data: {
          status: PayrollRunStatus.POSTED,
          journalEntryId: journal.id,
          postedById: actorId,
          postedAt: postDate,
        },
      });

      await tx.auditLog.create({
        data: {
          userId: actorId,
          module: 'PAYROLL',
          action: 'PAYROLL_POSTED_TO_GL',
          description: `Posted payroll run ${run.runNumber} to GL (${journal.entryNumber})`,
        },
      });

      return posted;
    });
  }

  async deleteDraftPayrollRun(id: string, actorId: string) {
    const run = await this.prisma.payrollRun.findUnique({
      where: { id },
      select: { id: true, runNumber: true, status: true, month: true, year: true },
    });
    if (!run) {
      throw new NotFoundException('Payroll run not found');
    }
    if (run.status !== PayrollRunStatus.DRAFT) {
      throw new BadRequestException(
        `Only DRAFT payroll runs can be deleted (current status: ${run.status})`,
      );
    }

    await this.prisma.$transaction(async (tx) => {
      await tx.payrollItem.deleteMany({
        where: { payrollRunId: id },
      });
      await tx.payrollRun.delete({
        where: { id },
      });
      await tx.auditLog.create({
        data: {
          userId: actorId,
          module: 'PAYROLL',
          action: 'PAYROLL_RUN_DELETED',
          description: `Deleted draft payroll run ${run.runNumber} (${run.month}/${run.year})`,
        },
      });
    });

    return { deleted: true, id: run.id, runNumber: run.runNumber };
  }
}
