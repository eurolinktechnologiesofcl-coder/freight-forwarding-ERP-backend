import {
  ConflictException,
  Injectable,
  NotFoundException,
} from '@nestjs/common';
import { PrismaService } from '../database/prisma.service.js';
import type {
  AddEmployeeDocumentDto,
  CreateEmployeeDto,
  UpdateEmployeeDto,
} from './dto/employees.dto.js';

const EMPLOYEE_INCLUDE = {
  branch: { select: { id: true, code: true, name: true } },
  department: { select: { id: true, code: true, name: true } },
  designation: { select: { id: true, code: true, name: true } },
  reportingManager: {
    select: { id: true, employeeCode: true, fullName: true },
  },
  documents: { orderBy: { createdAt: 'desc' as const } },
} as const;

@Injectable()
export class EmployeesService {
  constructor(private readonly prisma: PrismaService) {}

  private buildFullName(
    firstName: string,
    middleName: string | null | undefined,
    lastName: string,
  ): string {
    return [firstName, middleName, lastName]
      .map((s) => s?.trim())
      .filter(Boolean)
      .join(' ');
  }

  async listEmployees() {
    return this.prisma.employee.findMany({
      include: EMPLOYEE_INCLUDE,
      orderBy: [{ employeeCode: 'asc' }],
    });
  }

  async getEmployee(id: string) {
    const emp = await this.prisma.employee.findUnique({
      where: { id },
      include: EMPLOYEE_INCLUDE,
    });
    if (!emp) {
      throw new NotFoundException(`Employee ${id} not found`);
    }
    return emp;
  }

  async createEmployee(dto: CreateEmployeeDto, actorId: string) {
    if (dto.workEmail) {
      const existing = await this.prisma.employee.findUnique({
        where: { workEmail: dto.workEmail },
        select: { id: true },
      });
      if (existing) {
        throw new ConflictException(
          `Employee with work email ${dto.workEmail} already exists`,
        );
      }
    }

    return this.prisma.$transaction(async (tx) => {
      const count = await tx.employee.count();
      const employeeCode = `EMP-${String(count + 1).padStart(4, '0')}`;
      const fullName = this.buildFullName(
        dto.firstName,
        dto.middleName,
        dto.lastName,
      );

      const created = await tx.employee.create({
        data: {
          employeeCode,
          firstName: dto.firstName,
          middleName: dto.middleName ?? null,
          lastName: dto.lastName,
          fullName,
          dateOfBirth: dto.dateOfBirth ? new Date(dto.dateOfBirth) : null,
          gender: dto.gender ?? null,
          personalEmail: dto.personalEmail ?? null,
          workEmail: dto.workEmail ?? null,
          phoneNumber: dto.phoneNumber ?? null,
          address: dto.address ?? null,
          branchId: dto.branchId ?? null,
          departmentId: dto.departmentId ?? null,
          designationId: dto.designationId ?? null,
          joiningDate: dto.joiningDate ? new Date(dto.joiningDate) : null,
          employmentType: dto.employmentType ?? 'FULL_TIME',
          reportingManagerId: dto.reportingManagerId ?? null,
          isActive: dto.isActive ?? true,
          bankName: dto.bankName ?? null,
          accountHolderName: dto.accountHolderName ?? null,
          accountNumber: dto.accountNumber ?? null,
          iban: dto.iban ?? null,
          swiftBic: dto.swiftBic ?? null,
          bankBranch: dto.bankBranch ?? null,
          createdById: actorId,
        },
        include: EMPLOYEE_INCLUDE,
      });

      await tx.auditLog.create({
        data: {
          userId: actorId,
          module: 'EMPLOYEES',
          action: 'EMPLOYEE_CREATED',
          description: `Created employee ${created.fullName} (${created.employeeCode})`,
        },
      });

      return created;
    });
  }

  async updateEmployee(id: string, dto: UpdateEmployeeDto, actorId: string) {
    const existing = await this.prisma.employee.findUnique({ where: { id } });
    if (!existing) {
      throw new NotFoundException(`Employee ${id} not found`);
    }

    if (dto.workEmail && dto.workEmail !== existing.workEmail) {
      const conflict = await this.prisma.employee.findUnique({
        where: { workEmail: dto.workEmail },
        select: { id: true },
      });
      if (conflict) {
        throw new ConflictException(
          `Work email ${dto.workEmail} is already assigned to another employee`,
        );
      }
    }

    const firstName = dto.firstName ?? existing.firstName;
    const middleName =
      dto.middleName !== undefined ? dto.middleName : existing.middleName;
    const lastName = dto.lastName ?? existing.lastName;
    const fullName = this.buildFullName(firstName, middleName, lastName);

    return this.prisma.$transaction(async (tx) => {
      const updated = await tx.employee.update({
        where: { id },
        data: {
          ...(dto.firstName !== undefined ? { firstName: dto.firstName } : {}),
          ...(dto.middleName !== undefined
            ? { middleName: dto.middleName }
            : {}),
          ...(dto.lastName !== undefined ? { lastName: dto.lastName } : {}),
          fullName,
          ...(dto.dateOfBirth !== undefined
            ? {
                dateOfBirth: dto.dateOfBirth
                  ? new Date(dto.dateOfBirth)
                  : null,
              }
            : {}),
          ...(dto.gender !== undefined ? { gender: dto.gender } : {}),
          ...(dto.personalEmail !== undefined
            ? { personalEmail: dto.personalEmail }
            : {}),
          ...(dto.workEmail !== undefined ? { workEmail: dto.workEmail } : {}),
          ...(dto.phoneNumber !== undefined
            ? { phoneNumber: dto.phoneNumber }
            : {}),
          ...(dto.address !== undefined ? { address: dto.address } : {}),
          ...(dto.branchId !== undefined ? { branchId: dto.branchId } : {}),
          ...(dto.departmentId !== undefined
            ? { departmentId: dto.departmentId }
            : {}),
          ...(dto.designationId !== undefined
            ? { designationId: dto.designationId }
            : {}),
          ...(dto.joiningDate !== undefined
            ? {
                joiningDate: dto.joiningDate
                  ? new Date(dto.joiningDate)
                  : null,
              }
            : {}),
          ...(dto.employmentType !== undefined
            ? { employmentType: dto.employmentType }
            : {}),
          ...(dto.reportingManagerId !== undefined
            ? { reportingManagerId: dto.reportingManagerId }
            : {}),
          ...(dto.isActive !== undefined ? { isActive: dto.isActive } : {}),
          ...(dto.bankName !== undefined ? { bankName: dto.bankName } : {}),
          ...(dto.accountHolderName !== undefined
            ? { accountHolderName: dto.accountHolderName }
            : {}),
          ...(dto.accountNumber !== undefined
            ? { accountNumber: dto.accountNumber }
            : {}),
          ...(dto.iban !== undefined ? { iban: dto.iban } : {}),
          ...(dto.swiftBic !== undefined ? { swiftBic: dto.swiftBic } : {}),
          ...(dto.bankBranch !== undefined
            ? { bankBranch: dto.bankBranch }
            : {}),
        },
        include: EMPLOYEE_INCLUDE,
      });

      await tx.auditLog.create({
        data: {
          userId: actorId,
          module: 'EMPLOYEES',
          action: 'EMPLOYEE_UPDATED',
          description: `Updated employee ${updated.fullName} (${updated.employeeCode})`,
        },
      });

      return updated;
    });
  }

  async deactivateEmployee(id: string, actorId: string) {
    const existing = await this.prisma.employee.findUnique({ where: { id } });
    if (!existing) {
      throw new NotFoundException(`Employee ${id} not found`);
    }

    return this.prisma.$transaction(async (tx) => {
      const updated = await tx.employee.update({
        where: { id },
        data: { isActive: false },
        include: EMPLOYEE_INCLUDE,
      });

      await tx.auditLog.create({
        data: {
          userId: actorId,
          module: 'EMPLOYEES',
          action: 'EMPLOYEE_DEACTIVATED',
          description: `Deactivated employee ${existing.fullName} (${existing.employeeCode})`,
        },
      });

      return updated;
    });
  }

  async reactivateEmployee(id: string, actorId: string) {
    const existing = await this.prisma.employee.findUnique({ where: { id } });
    if (!existing) {
      throw new NotFoundException(`Employee ${id} not found`);
    }

    return this.prisma.$transaction(async (tx) => {
      const updated = await tx.employee.update({
        where: { id },
        data: { isActive: true },
        include: EMPLOYEE_INCLUDE,
      });

      await tx.auditLog.create({
        data: {
          userId: actorId,
          module: 'EMPLOYEES',
          action: 'EMPLOYEE_REACTIVATED',
          description: `Reactivated employee ${existing.fullName} (${existing.employeeCode})`,
        },
      });

      return updated;
    });
  }

  async addDocument(
    employeeId: string,
    dto: AddEmployeeDocumentDto,
    actorId: string,
  ) {
    const existing = await this.prisma.employee.findUnique({
      where: { id: employeeId },
      select: { id: true, employeeCode: true, fullName: true },
    });
    if (!existing) {
      throw new NotFoundException(`Employee ${employeeId} not found`);
    }

    return this.prisma.$transaction(async (tx) => {
      const doc = await tx.employeeDocument.create({
        data: {
          employeeId,
          documentType: dto.documentType,
          documentNumber: dto.documentNumber ?? null,
          issueDate: dto.issueDate ? new Date(dto.issueDate) : null,
          expiryDate: dto.expiryDate ? new Date(dto.expiryDate) : null,
          attachmentFileName: dto.attachmentFileName ?? null,
          notes: dto.notes ?? null,
        },
      });

      await tx.auditLog.create({
        data: {
          userId: actorId,
          module: 'EMPLOYEES',
          action: 'EMPLOYEE_DOCUMENT_ADDED',
          description: `Added ${dto.documentType} document to ${existing.employeeCode}`,
        },
      });

      return doc;
    });
  }

  async removeDocument(employeeId: string, documentId: string, actorId: string) {
    const doc = await this.prisma.employeeDocument.findFirst({
      where: { id: documentId, employeeId },
    });
    if (!doc) {
      throw new NotFoundException(
        `Document ${documentId} for employee ${employeeId} not found`,
      );
    }

    return this.prisma.$transaction(async (tx) => {
      await tx.employeeDocument.delete({ where: { id: documentId } });

      await tx.auditLog.create({
        data: {
          userId: actorId,
          module: 'EMPLOYEES',
          action: 'EMPLOYEE_DOCUMENT_REMOVED',
          description: `Removed ${doc.documentType} document (${documentId})`,
        },
      });

      return { deleted: true, id: documentId };
    });
  }
}
