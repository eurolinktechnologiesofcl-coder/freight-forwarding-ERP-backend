import {
  ConflictException,
  Injectable,
  NotFoundException,
  UnprocessableEntityException,
} from '@nestjs/common';
import {
  BookingStatus,
  JobClosureStatus,
  JobOperationalStatus,
  JournalEntryStatus,
  Prisma,
} from '@prisma/client';
import { PrismaService } from '../database/prisma.service.js';
import type { CreateBranchDto } from './dto/create-branch.dto.js';
import type { CreateDepartmentDto } from './dto/create-department.dto.js';
import type { CreateDesignationDto } from './dto/create-designation.dto.js';
import type { ListBranchesQueryDto } from './dto/list-branches-query.dto.js';
import type { ListDepartmentsQueryDto } from './dto/list-departments-query.dto.js';
import type { ListDesignationsQueryDto } from './dto/list-designations-query.dto.js';
import type { UpdateBranchDto } from './dto/update-branch.dto.js';
import type { UpdateDepartmentDto } from './dto/update-department.dto.js';
import type { UpdateDesignationDto } from './dto/update-designation.dto.js';

export interface PaginationMeta {
  page: number;
  limit: number;
  total: number;
  totalPages: number;
}

export interface PaginatedResult<T> {
  data: T[];
  meta: PaginationMeta;
}

interface LockedActiveRow {
  id: string;
  is_active: boolean;
}

interface LockedStateRow extends LockedActiveRow {
  country_id: string;
}

interface LockedCityRow extends LockedActiveRow {
  state_id: string;
}

interface LockedBranchRow {
  id: string;
  country_id: string | null;
  city_id: string | null;
  is_active: boolean;
}

const BRANCH_SELECT = {
  id: true,
  code: true,
  name: true,
  countryId: true,
  cityId: true,
  address: true,
  phone: true,
  email: true,
  isActive: true,
  createdAt: true,
  updatedAt: true,
  country: {
    select: { id: true, code: true, name: true, isActive: true },
  },
  city: {
    select: { id: true, stateId: true, name: true, isActive: true },
  },
} as const;

const DEPARTMENT_SELECT = {
  id: true,
  code: true,
  name: true,
  isActive: true,
  createdAt: true,
  updatedAt: true,
} as const;

const DESIGNATION_SELECT = {
  id: true,
  code: true,
  name: true,
  isActive: true,
  createdAt: true,
  updatedAt: true,
} as const;

@Injectable()
export class OrgStructureService {
  constructor(private readonly prisma: PrismaService) {}

  // =========================================================================
  // Branches
  // =========================================================================

  async createBranch(dto: CreateBranchDto, actorId: string) {
    try {
      return await this.prisma.$transaction(async (tx) => {
        const countryId = dto.countryId ?? null;
        const cityId = dto.cityId ?? null;

        await this.lockAndValidateGeography(tx, countryId, cityId);

        const created = await tx.branch.create({
          data: {
            code: dto.code,
            name: dto.name,
            countryId,
            cityId,
            address: dto.address ?? null,
            phone: dto.phone ?? null,
            email: dto.email ?? null,
            isActive: true,
          },
          select: BRANCH_SELECT,
        });

        await this.writeAuditLog(tx, actorId, 'BRANCH_CREATED', {
          entityType: 'Branch',
          entityId: created.id,
          after: {
            code: created.code,
            name: created.name,
            countryId: created.countryId,
            cityId: created.cityId,
            isActive: created.isActive,
          },
        });

        return created;
      });
    } catch (error) {
      this.rethrowDatabaseError(error, 'Branch code already exists');
    }
  }

  async listBranches(query: ListBranchesQueryDto): Promise<PaginatedResult<unknown>> {
    const page = query.page ?? 1;
    const limit = query.limit ?? 50;
    const skip = (page - 1) * limit;

    const where: Prisma.BranchWhereInput = {};
    if (query.countryId !== undefined) {
      where.countryId = query.countryId;
    }
    if (query.cityId !== undefined) {
      where.cityId = query.cityId;
    }
    if (query.isActive !== undefined) {
      where.isActive = query.isActive;
    }
    if (query.search) {
      where.OR = [
        { code: { contains: query.search, mode: 'insensitive' } },
        { name: { contains: query.search, mode: 'insensitive' } },
      ];
    }

    const [data, total] = await Promise.all([
      this.prisma.branch.findMany({
        where,
        select: BRANCH_SELECT,
        orderBy: [{ name: 'asc' }, { id: 'asc' }],
        skip,
        take: limit,
      }),
      this.prisma.branch.count({ where }),
    ]);

    return {
      data,
      meta: {
        page,
        limit,
        total,
        totalPages: total === 0 ? 0 : Math.ceil(total / limit),
      },
    };
  }

  async getBranchById(id: string) {
    const branch = await this.prisma.branch.findUnique({
      where: { id },
      select: BRANCH_SELECT,
    });
    if (!branch) {
      throw new NotFoundException(`Branch ${id} not found`);
    }
    return branch;
  }

  async updateBranch(id: string, dto: UpdateBranchDto, actorId: string) {
    try {
      return await this.prisma.$transaction(async (tx) => {
        // Non-locking pre-read to determine target geography before acquiring locks in canonical order
        const preRead = await tx.branch.findUnique({
          where: { id },
          select: BRANCH_SELECT,
        });
        if (!preRead) {
          throw new NotFoundException(`Branch ${id} not found`);
        }

        const nextCountryId =
          dto.countryId !== undefined ? dto.countryId : preRead.countryId;
        const nextCityId =
          dto.cityId !== undefined ? dto.cityId : preRead.cityId;

        // 1-3. countries -> states -> cities (FOR SHARE)
        await this.lockAndValidateGeography(tx, nextCountryId, nextCityId);

        // 4. branches (FOR UPDATE)
        const lockedRows = await tx.$queryRaw<LockedBranchRow[]>`
          SELECT id, country_id, city_id, is_active
          FROM branches
          WHERE id = ${id}::uuid
          FOR UPDATE
        `;
        if (lockedRows.length === 0) {
          throw new NotFoundException(`Branch ${id} not found`);
        }
        const locked = lockedRows[0];

        if (
          (dto.countryId === undefined && locked.country_id !== preRead.countryId) ||
          (dto.cityId === undefined && locked.city_id !== preRead.cityId)
        ) {
          throw new ConflictException(
            `Branch ${id} geography changed concurrently; please retry`,
          );
        }

        const data: Prisma.BranchUncheckedUpdateInput = {};
        if (dto.code !== undefined) data.code = dto.code;
        if (dto.name !== undefined) data.name = dto.name;
        if (dto.countryId !== undefined) data.countryId = dto.countryId;
        if (dto.cityId !== undefined) data.cityId = dto.cityId;
        if (dto.address !== undefined) data.address = dto.address;
        if (dto.phone !== undefined) data.phone = dto.phone;
        if (dto.email !== undefined) data.email = dto.email;

        const updated = await tx.branch.update({
          where: { id },
          data,
          select: BRANCH_SELECT,
        });

        await this.writeAuditLog(tx, actorId, 'BRANCH_UPDATED', {
          entityType: 'Branch',
          entityId: updated.id,
          before: {
            code: preRead.code,
            name: preRead.name,
            countryId: preRead.countryId,
            cityId: preRead.cityId,
            address: preRead.address,
            phone: preRead.phone,
            email: preRead.email,
          },
          after: {
            code: updated.code,
            name: updated.name,
            countryId: updated.countryId,
            cityId: updated.cityId,
            address: updated.address,
            phone: updated.phone,
            email: updated.email,
          },
        });

        return updated;
      });
    } catch (error) {
      this.rethrowDatabaseError(error, 'Branch code already exists');
    }
  }

  async deactivateBranch(id: string, actorId: string) {
    return this.prisma.$transaction(async (tx) => {
      const locked = await tx.$queryRaw<LockedActiveRow[]>`
        SELECT id, is_active
        FROM branches
        WHERE id = ${id}::uuid
        FOR UPDATE
      `;
      if (locked.length === 0) {
        throw new NotFoundException(`Branch ${id} not found`);
      }
      if (!locked[0].is_active) {
        throw new ConflictException(`Branch ${id} is already inactive`);
      }

      const [inFlightJournals, activeJobs, activeBookings] = await Promise.all([
        tx.journalEntry.count({
          where: {
            branchId: id,
            status: {
              in: [
                JournalEntryStatus.DRAFT,
                JournalEntryStatus.PENDING_APPROVAL,
              ],
            },
          },
        }),
        tx.job.count({
          where: {
            branchId: id,
            operationalStatus: { not: JobOperationalStatus.CANCELLED },
            closureStatus: { not: JobClosureStatus.CLOSED },
          },
        }),
        tx.booking.count({
          where: {
            branchId: id,
            status: BookingStatus.CONFIRMED,
            OR: [
              { job: { is: null } },
              {
                job: {
                  is: {
                    operationalStatus: { not: JobOperationalStatus.CANCELLED },
                    closureStatus: { not: JobClosureStatus.CLOSED },
                  },
                },
              },
            ],
          },
        }),
      ]);

      if (inFlightJournals > 0 || activeJobs > 0 || activeBookings > 0) {
        throw new ConflictException(
          'Cannot deactivate branch with in-flight journal entries, open jobs, or active bookings',
        );
      }

      const deactivated = await tx.branch.update({
        where: { id },
        data: { isActive: false },
        select: BRANCH_SELECT,
      });

      await this.writeAuditLog(tx, actorId, 'BRANCH_DEACTIVATED', {
        entityType: 'Branch',
        entityId: deactivated.id,
        before: { isActive: true },
        after: { isActive: false },
      });

      return deactivated;
    });
  }

  // =========================================================================
  // Departments
  // =========================================================================

  async createDepartment(dto: CreateDepartmentDto, actorId: string) {
    try {
      return await this.prisma.$transaction(async (tx) => {
        const created = await tx.department.create({
          data: {
            code: dto.code,
            name: dto.name,
            isActive: true,
          },
          select: DEPARTMENT_SELECT,
        });

        await this.writeAuditLog(tx, actorId, 'DEPARTMENT_CREATED', {
          entityType: 'Department',
          entityId: created.id,
          after: {
            code: created.code,
            name: created.name,
            isActive: created.isActive,
          },
        });

        return created;
      });
    } catch (error) {
      this.rethrowDatabaseError(error, 'Department code or name already exists');
    }
  }

  async listDepartments(
    query: ListDepartmentsQueryDto,
  ): Promise<PaginatedResult<unknown>> {
    const page = query.page ?? 1;
    const limit = query.limit ?? 50;
    const skip = (page - 1) * limit;

    const where: Prisma.DepartmentWhereInput = {};
    if (query.isActive !== undefined) {
      where.isActive = query.isActive;
    }
    if (query.search) {
      where.OR = [
        { code: { contains: query.search, mode: 'insensitive' } },
        { name: { contains: query.search, mode: 'insensitive' } },
      ];
    }

    const [data, total] = await Promise.all([
      this.prisma.department.findMany({
        where,
        select: DEPARTMENT_SELECT,
        orderBy: [{ name: 'asc' }, { id: 'asc' }],
        skip,
        take: limit,
      }),
      this.prisma.department.count({ where }),
    ]);

    return {
      data,
      meta: {
        page,
        limit,
        total,
        totalPages: total === 0 ? 0 : Math.ceil(total / limit),
      },
    };
  }

  async getDepartmentById(id: string) {
    const department = await this.prisma.department.findUnique({
      where: { id },
      select: DEPARTMENT_SELECT,
    });
    if (!department) {
      throw new NotFoundException(`Department ${id} not found`);
    }
    return department;
  }

  async updateDepartment(id: string, dto: UpdateDepartmentDto, actorId: string) {
    try {
      return await this.prisma.$transaction(async (tx) => {
        const locked = await tx.$queryRaw<LockedActiveRow[]>`
          SELECT id, is_active
          FROM departments
          WHERE id = ${id}::uuid
          FOR UPDATE
        `;
        if (locked.length === 0) {
          throw new NotFoundException(`Department ${id} not found`);
        }

        const existing = await tx.department.findUniqueOrThrow({
          where: { id },
          select: DEPARTMENT_SELECT,
        });

        const data: Prisma.DepartmentUpdateInput = {};
        if (dto.code !== undefined) data.code = dto.code;
        if (dto.name !== undefined) data.name = dto.name;

        const updated = await tx.department.update({
          where: { id },
          data,
          select: DEPARTMENT_SELECT,
        });

        await this.writeAuditLog(tx, actorId, 'DEPARTMENT_UPDATED', {
          entityType: 'Department',
          entityId: updated.id,
          before: { code: existing.code, name: existing.name },
          after: { code: updated.code, name: updated.name },
        });

        return updated;
      });
    } catch (error) {
      this.rethrowDatabaseError(error, 'Department code or name already exists');
    }
  }

  async deactivateDepartment(id: string, actorId: string) {
    return this.prisma.$transaction(async (tx) => {
      const locked = await tx.$queryRaw<LockedActiveRow[]>`
        SELECT id, is_active
        FROM departments
        WHERE id = ${id}::uuid
        FOR UPDATE
      `;
      if (locked.length === 0) {
        throw new NotFoundException(`Department ${id} not found`);
      }
      if (!locked[0].is_active) {
        throw new ConflictException(`Department ${id} is already inactive`);
      }

      const deactivated = await tx.department.update({
        where: { id },
        data: { isActive: false },
        select: DEPARTMENT_SELECT,
      });

      await this.writeAuditLog(tx, actorId, 'DEPARTMENT_DEACTIVATED', {
        entityType: 'Department',
        entityId: deactivated.id,
        before: { isActive: true },
        after: { isActive: false },
      });

      return deactivated;
    });
  }

  // =========================================================================
  // Designations
  // =========================================================================

  async createDesignation(dto: CreateDesignationDto, actorId: string) {
    try {
      return await this.prisma.$transaction(async (tx) => {
        const created = await tx.designation.create({
          data: {
            code: dto.code,
            name: dto.name,
            isActive: true,
          },
          select: DESIGNATION_SELECT,
        });

        await this.writeAuditLog(tx, actorId, 'DESIGNATION_CREATED', {
          entityType: 'Designation',
          entityId: created.id,
          after: {
            code: created.code,
            name: created.name,
            isActive: created.isActive,
          },
        });

        return created;
      });
    } catch (error) {
      this.rethrowDatabaseError(error, 'Designation code or name already exists');
    }
  }

  async listDesignations(
    query: ListDesignationsQueryDto,
  ): Promise<PaginatedResult<unknown>> {
    const page = query.page ?? 1;
    const limit = query.limit ?? 50;
    const skip = (page - 1) * limit;

    const where: Prisma.DesignationWhereInput = {};
    if (query.isActive !== undefined) {
      where.isActive = query.isActive;
    }
    if (query.search) {
      where.OR = [
        { code: { contains: query.search, mode: 'insensitive' } },
        { name: { contains: query.search, mode: 'insensitive' } },
      ];
    }

    const [data, total] = await Promise.all([
      this.prisma.designation.findMany({
        where,
        select: DESIGNATION_SELECT,
        orderBy: [{ name: 'asc' }, { id: 'asc' }],
        skip,
        take: limit,
      }),
      this.prisma.designation.count({ where }),
    ]);

    return {
      data,
      meta: {
        page,
        limit,
        total,
        totalPages: total === 0 ? 0 : Math.ceil(total / limit),
      },
    };
  }

  async getDesignationById(id: string) {
    const designation = await this.prisma.designation.findUnique({
      where: { id },
      select: DESIGNATION_SELECT,
    });
    if (!designation) {
      throw new NotFoundException(`Designation ${id} not found`);
    }
    return designation;
  }

  async updateDesignation(
    id: string,
    dto: UpdateDesignationDto,
    actorId: string,
  ) {
    try {
      return await this.prisma.$transaction(async (tx) => {
        const locked = await tx.$queryRaw<LockedActiveRow[]>`
          SELECT id, is_active
          FROM designations
          WHERE id = ${id}::uuid
          FOR UPDATE
        `;
        if (locked.length === 0) {
          throw new NotFoundException(`Designation ${id} not found`);
        }

        const existing = await tx.designation.findUniqueOrThrow({
          where: { id },
          select: DESIGNATION_SELECT,
        });

        const data: Prisma.DesignationUpdateInput = {};
        if (dto.code !== undefined) data.code = dto.code;
        if (dto.name !== undefined) data.name = dto.name;

        const updated = await tx.designation.update({
          where: { id },
          data,
          select: DESIGNATION_SELECT,
        });

        await this.writeAuditLog(tx, actorId, 'DESIGNATION_UPDATED', {
          entityType: 'Designation',
          entityId: updated.id,
          before: { code: existing.code, name: existing.name },
          after: { code: updated.code, name: updated.name },
        });

        return updated;
      });
    } catch (error) {
      this.rethrowDatabaseError(error, 'Designation code or name already exists');
    }
  }

  async deactivateDesignation(id: string, actorId: string) {
    return this.prisma.$transaction(async (tx) => {
      const locked = await tx.$queryRaw<LockedActiveRow[]>`
        SELECT id, is_active
        FROM designations
        WHERE id = ${id}::uuid
        FOR UPDATE
      `;
      if (locked.length === 0) {
        throw new NotFoundException(`Designation ${id} not found`);
      }
      if (!locked[0].is_active) {
        throw new ConflictException(`Designation ${id} is already inactive`);
      }

      const deactivated = await tx.designation.update({
        where: { id },
        data: { isActive: false },
        select: DESIGNATION_SELECT,
      });

      await this.writeAuditLog(tx, actorId, 'DESIGNATION_DEACTIVATED', {
        entityType: 'Designation',
        entityId: deactivated.id,
        before: { isActive: true },
        after: { isActive: false },
      });

      return deactivated;
    });
  }

  // =========================================================================
  // Helpers
  // =========================================================================

  /**
   * Validates and locks referenced geography in canonical order:
   * countries (FOR SHARE) -> states (FOR SHARE) -> cities (FOR SHARE).
   */
  private async lockAndValidateGeography(
    tx: Prisma.TransactionClient,
    countryId: string | null,
    cityId: string | null,
  ): Promise<void> {
    if (!countryId && !cityId) {
      return;
    }

    if (cityId) {
      // 1. Non-locking pre-read to discover City's State and Country
      const cityPre = await tx.city.findUnique({
        where: { id: cityId },
        select: {
          id: true,
          stateId: true,
          state: { select: { countryId: true } },
        },
      });
      if (!cityPre) {
        throw new UnprocessableEntityException(
          `City ${cityId} does not exist or is inactive`,
        );
      }

      const derivedCountryId = cityPre.state.countryId;
      const derivedStateId = cityPre.stateId;

      if (countryId && derivedCountryId !== countryId) {
        throw new UnprocessableEntityException(
          `City ${cityId} does not belong to Country ${countryId}`,
        );
      }

      // 2. Lock Country -> State -> City in canonical order
      const countryRows = await tx.$queryRaw<LockedActiveRow[]>`
        SELECT id, is_active
        FROM countries
        WHERE id = ${derivedCountryId}::uuid
        FOR SHARE
      `;
      if (countryRows.length === 0 || !countryRows[0].is_active) {
        throw new UnprocessableEntityException(
          `Country ${derivedCountryId} does not exist or is inactive`,
        );
      }

      const stateRows = await tx.$queryRaw<LockedStateRow[]>`
        SELECT id, country_id, is_active
        FROM states
        WHERE id = ${derivedStateId}::uuid
        FOR SHARE
      `;
      if (
        stateRows.length === 0 ||
        !stateRows[0].is_active ||
        stateRows[0].country_id !== derivedCountryId
      ) {
        throw new UnprocessableEntityException(
          `State ${derivedStateId} does not exist or is inactive`,
        );
      }

      const cityRows = await tx.$queryRaw<LockedCityRow[]>`
        SELECT id, state_id, is_active
        FROM cities
        WHERE id = ${cityId}::uuid
        FOR SHARE
      `;
      if (
        cityRows.length === 0 ||
        !cityRows[0].is_active ||
        cityRows[0].state_id !== derivedStateId
      ) {
        throw new UnprocessableEntityException(
          `City ${cityId} does not exist or is inactive`,
        );
      }
      return;
    }

    if (countryId) {
      const countryRows = await tx.$queryRaw<LockedActiveRow[]>`
        SELECT id, is_active
        FROM countries
        WHERE id = ${countryId}::uuid
        FOR SHARE
      `;
      if (countryRows.length === 0 || !countryRows[0].is_active) {
        throw new UnprocessableEntityException(
          `Country ${countryId} does not exist or is inactive`,
        );
      }
    }
  }

  private async writeAuditLog(
    tx: Prisma.TransactionClient,
    actorId: string,
    action: string,
    payload: Record<string, unknown>,
  ): Promise<void> {
    await tx.auditLog.create({
      data: {
        userId: actorId,
        module: 'MASTER_DATA',
        action,
        description: JSON.stringify(payload),
      },
    });
  }

  private rethrowDatabaseError(error: unknown, duplicateMessage: string): never {
    if (error instanceof Prisma.PrismaClientKnownRequestError) {
      if (error.code === 'P2002') {
        throw new ConflictException(duplicateMessage);
      }
      if (error.code === 'P2003') {
        throw new UnprocessableEntityException('Invalid foreign key reference');
      }
    }
    throw error;
  }
}
