import {
  ConflictException,
  Injectable,
  NotFoundException,
  UnprocessableEntityException,
} from '@nestjs/common';
import { Prisma } from '@prisma/client';
import { PrismaService } from '../database/prisma.service.js';
import type { CreateCityDto } from './dto/create-city.dto.js';
import type { CreateCountryDto } from './dto/create-country.dto.js';
import type { CreateStateDto } from './dto/create-state.dto.js';
import type { ListCitiesQueryDto } from './dto/list-cities-query.dto.js';
import type { ListCountriesQueryDto } from './dto/list-countries-query.dto.js';
import type { ListStatesQueryDto } from './dto/list-states-query.dto.js';
import type { UpdateCityDto } from './dto/update-city.dto.js';
import type { UpdateCountryDto } from './dto/update-country.dto.js';
import type { UpdateStateDto } from './dto/update-state.dto.js';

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

const COUNTRY_SELECT = {
  id: true,
  code: true,
  name: true,
  isActive: true,
  createdAt: true,
  updatedAt: true,
} as const;

const STATE_SELECT = {
  id: true,
  countryId: true,
  code: true,
  name: true,
  isActive: true,
  createdAt: true,
  updatedAt: true,
  country: {
    select: { id: true, code: true, name: true, isActive: true },
  },
} as const;

const CITY_SELECT = {
  id: true,
  stateId: true,
  name: true,
  isActive: true,
  createdAt: true,
  updatedAt: true,
  state: {
    select: {
      id: true,
      countryId: true,
      code: true,
      name: true,
      isActive: true,
    },
  },
} as const;

@Injectable()
export class GeographyService {
  constructor(private readonly prisma: PrismaService) {}

  // =========================================================================
  // Countries
  // =========================================================================

  async createCountry(dto: CreateCountryDto, actorId: string) {
    try {
      return await this.prisma.$transaction(async (tx) => {
        const created = await tx.country.create({
          data: {
            code: dto.code,
            name: dto.name,
            isActive: true,
          },
          select: COUNTRY_SELECT,
        });

        await this.writeAuditLog(tx, actorId, 'COUNTRY_CREATED', {
          entityType: 'Country',
          entityId: created.id,
          after: { code: created.code, name: created.name, isActive: created.isActive },
        });

        return created;
      });
    } catch (error) {
      this.rethrowDatabaseError(error, 'Country code or name already exists');
    }
  }

  async listCountries(query: ListCountriesQueryDto): Promise<PaginatedResult<unknown>> {
    const page = query.page ?? 1;
    const limit = query.limit ?? 50;
    const skip = (page - 1) * limit;

    const where: Prisma.CountryWhereInput = {};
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
      this.prisma.country.findMany({
        where,
        select: COUNTRY_SELECT,
        orderBy: [{ name: 'asc' }, { id: 'asc' }],
        skip,
        take: limit,
      }),
      this.prisma.country.count({ where }),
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

  async getCountryById(id: string) {
    const country = await this.prisma.country.findUnique({
      where: { id },
      select: COUNTRY_SELECT,
    });
    if (!country) {
      throw new NotFoundException(`Country ${id} not found`);
    }
    return country;
  }

  async updateCountry(id: string, dto: UpdateCountryDto, actorId: string) {
    try {
      return await this.prisma.$transaction(async (tx) => {
        const existing = await tx.country.findUnique({
          where: { id },
          select: COUNTRY_SELECT,
        });
        if (!existing) {
          throw new NotFoundException(`Country ${id} not found`);
        }

        const data: Prisma.CountryUpdateInput = {};
        if (dto.code !== undefined) data.code = dto.code;
        if (dto.name !== undefined) data.name = dto.name;

        const updated = await tx.country.update({
          where: { id },
          data,
          select: COUNTRY_SELECT,
        });

        await this.writeAuditLog(tx, actorId, 'COUNTRY_UPDATED', {
          entityType: 'Country',
          entityId: updated.id,
          before: { code: existing.code, name: existing.name },
          after: { code: updated.code, name: updated.name },
        });

        return updated;
      });
    } catch (error) {
      this.rethrowDatabaseError(error, 'Country code or name already exists');
    }
  }

  async deactivateCountry(id: string, actorId: string) {
    return this.prisma.$transaction(async (tx) => {
      const locked = await tx.$queryRaw<LockedActiveRow[]>`
        SELECT id, is_active
        FROM countries
        WHERE id = ${id}::uuid
        FOR UPDATE
      `;
      if (locked.length === 0) {
        throw new NotFoundException(`Country ${id} not found`);
      }
      if (!locked[0].is_active) {
        throw new ConflictException(`Country ${id} is already inactive`);
      }

      const [
        activeStates,
        activePorts,
        activeBranches,
        activeCustomers,
        activeVendors,
        activeChecklistRules,
        activeVendorCoverages,
      ] = await Promise.all([
        tx.state.count({ where: { countryId: id, isActive: true } }),
        tx.port.count({ where: { countryId: id, isActive: true } }),
        tx.branch.count({ where: { countryId: id, isActive: true } }),
        tx.customer.count({ where: { countryId: id, isActive: true } }),
        tx.vendor.count({ where: { countryId: id, isActive: true } }),
        tx.documentChecklistRule.count({
          where: { destinationCountryId: id, isActive: true },
        }),
        tx.vendorCoverage.count({
          where: { countryId: id, isActive: true, vendor: { isActive: true } },
        }),
      ]);

      if (
        activeStates > 0 ||
        activePorts > 0 ||
        activeBranches > 0 ||
        activeCustomers > 0 ||
        activeVendors > 0 ||
        activeChecklistRules > 0 ||
        activeVendorCoverages > 0
      ) {
        throw new ConflictException(
          'Cannot deactivate country with active dependent states, ports, branches, customers, vendors, checklist rules, or vendor coverages',
        );
      }

      const deactivated = await tx.country.update({
        where: { id },
        data: { isActive: false },
        select: COUNTRY_SELECT,
      });

      await this.writeAuditLog(tx, actorId, 'COUNTRY_DEACTIVATED', {
        entityType: 'Country',
        entityId: deactivated.id,
        before: { isActive: true },
        after: { isActive: false },
      });

      return deactivated;
    });
  }

  // =========================================================================
  // States
  // =========================================================================

  async createState(dto: CreateStateDto, actorId: string) {
    try {
      return await this.prisma.$transaction(async (tx) => {
        await this.lockAndValidateActiveCountry(tx, dto.countryId);

        const created = await tx.state.create({
          data: {
            countryId: dto.countryId,
            code: dto.code ?? null,
            name: dto.name,
            isActive: true,
          },
          select: STATE_SELECT,
        });

        await this.writeAuditLog(tx, actorId, 'STATE_CREATED', {
          entityType: 'State',
          entityId: created.id,
          after: {
            countryId: created.countryId,
            code: created.code,
            name: created.name,
            isActive: created.isActive,
          },
        });

        return created;
      });
    } catch (error) {
      this.rethrowDatabaseError(error, 'State name already exists in this country');
    }
  }

  async listStates(query: ListStatesQueryDto): Promise<PaginatedResult<unknown>> {
    const page = query.page ?? 1;
    const limit = query.limit ?? 50;
    const skip = (page - 1) * limit;

    const where: Prisma.StateWhereInput = {};
    if (query.countryId !== undefined) {
      where.countryId = query.countryId;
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
      this.prisma.state.findMany({
        where,
        select: STATE_SELECT,
        orderBy: [{ name: 'asc' }, { id: 'asc' }],
        skip,
        take: limit,
      }),
      this.prisma.state.count({ where }),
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

  async getStateById(id: string) {
    const state = await this.prisma.state.findUnique({
      where: { id },
      select: STATE_SELECT,
    });
    if (!state) {
      throw new NotFoundException(`State ${id} not found`);
    }
    return state;
  }

  async updateState(id: string, dto: UpdateStateDto, actorId: string) {
    try {
      return await this.prisma.$transaction(async (tx) => {
        if (dto.countryId !== undefined) {
          await this.lockAndValidateActiveCountry(tx, dto.countryId);
        }

        const existing = await tx.state.findUnique({
          where: { id },
          select: STATE_SELECT,
        });
        if (!existing) {
          throw new NotFoundException(`State ${id} not found`);
        }

        const data: Prisma.StateUncheckedUpdateInput = {};
        if (dto.countryId !== undefined) data.countryId = dto.countryId;
        if (dto.code !== undefined) data.code = dto.code;
        if (dto.name !== undefined) data.name = dto.name;

        const updated = await tx.state.update({
          where: { id },
          data,
          select: STATE_SELECT,
        });

        await this.writeAuditLog(tx, actorId, 'STATE_UPDATED', {
          entityType: 'State',
          entityId: updated.id,
          before: {
            countryId: existing.countryId,
            code: existing.code,
            name: existing.name,
          },
          after: {
            countryId: updated.countryId,
            code: updated.code,
            name: updated.name,
          },
        });

        return updated;
      });
    } catch (error) {
      this.rethrowDatabaseError(error, 'State name already exists in this country');
    }
  }

  async deactivateState(id: string, actorId: string) {
    return this.prisma.$transaction(async (tx) => {
      const locked = await tx.$queryRaw<LockedActiveRow[]>`
        SELECT id, is_active
        FROM states
        WHERE id = ${id}::uuid
        FOR UPDATE
      `;
      if (locked.length === 0) {
        throw new NotFoundException(`State ${id} not found`);
      }
      if (!locked[0].is_active) {
        throw new ConflictException(`State ${id} is already inactive`);
      }

      const [
        activeCities,
        activeCustomers,
        activeVendors,
        activeVendorCoverages,
      ] = await Promise.all([
        tx.city.count({ where: { stateId: id, isActive: true } }),
        tx.customer.count({ where: { stateId: id, isActive: true } }),
        tx.vendor.count({ where: { stateId: id, isActive: true } }),
        tx.vendorCoverage.count({
          where: { stateId: id, isActive: true, vendor: { isActive: true } },
        }),
      ]);

      if (
        activeCities > 0 ||
        activeCustomers > 0 ||
        activeVendors > 0 ||
        activeVendorCoverages > 0
      ) {
        throw new ConflictException(
          'Cannot deactivate state with active dependent cities, customers, vendors, or vendor coverages',
        );
      }

      const deactivated = await tx.state.update({
        where: { id },
        data: { isActive: false },
        select: STATE_SELECT,
      });

      await this.writeAuditLog(tx, actorId, 'STATE_DEACTIVATED', {
        entityType: 'State',
        entityId: deactivated.id,
        before: { isActive: true },
        after: { isActive: false },
      });

      return deactivated;
    });
  }

  // =========================================================================
  // Cities
  // =========================================================================

  async createCity(dto: CreateCityDto, actorId: string) {
    try {
      return await this.prisma.$transaction(async (tx) => {
        await this.lockAndValidateActiveState(tx, dto.stateId);

        const created = await tx.city.create({
          data: {
            stateId: dto.stateId,
            name: dto.name,
            isActive: true,
          },
          select: CITY_SELECT,
        });

        await this.writeAuditLog(tx, actorId, 'CITY_CREATED', {
          entityType: 'City',
          entityId: created.id,
          after: {
            stateId: created.stateId,
            name: created.name,
            isActive: created.isActive,
          },
        });

        return created;
      });
    } catch (error) {
      this.rethrowDatabaseError(error, 'City name already exists in this state');
    }
  }

  async listCities(query: ListCitiesQueryDto): Promise<PaginatedResult<unknown>> {
    const page = query.page ?? 1;
    const limit = query.limit ?? 50;
    const skip = (page - 1) * limit;

    const where: Prisma.CityWhereInput = {};
    if (query.stateId !== undefined) {
      where.stateId = query.stateId;
    }
    if (query.isActive !== undefined) {
      where.isActive = query.isActive;
    }
    if (query.search) {
      where.name = { contains: query.search, mode: 'insensitive' };
    }

    const [data, total] = await Promise.all([
      this.prisma.city.findMany({
        where,
        select: CITY_SELECT,
        orderBy: [{ name: 'asc' }, { id: 'asc' }],
        skip,
        take: limit,
      }),
      this.prisma.city.count({ where }),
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

  async getCityById(id: string) {
    const city = await this.prisma.city.findUnique({
      where: { id },
      select: CITY_SELECT,
    });
    if (!city) {
      throw new NotFoundException(`City ${id} not found`);
    }
    return city;
  }

  async updateCity(id: string, dto: UpdateCityDto, actorId: string) {
    try {
      return await this.prisma.$transaction(async (tx) => {
        if (dto.stateId !== undefined) {
          await this.lockAndValidateActiveState(tx, dto.stateId);
        }

        const existing = await tx.city.findUnique({
          where: { id },
          select: CITY_SELECT,
        });
        if (!existing) {
          throw new NotFoundException(`City ${id} not found`);
        }

        const data: Prisma.CityUncheckedUpdateInput = {};
        if (dto.stateId !== undefined) data.stateId = dto.stateId;
        if (dto.name !== undefined) data.name = dto.name;

        const updated = await tx.city.update({
          where: { id },
          data,
          select: CITY_SELECT,
        });

        await this.writeAuditLog(tx, actorId, 'CITY_UPDATED', {
          entityType: 'City',
          entityId: updated.id,
          before: { stateId: existing.stateId, name: existing.name },
          after: { stateId: updated.stateId, name: updated.name },
        });

        return updated;
      });
    } catch (error) {
      this.rethrowDatabaseError(error, 'City name already exists in this state');
    }
  }

  async deactivateCity(id: string, actorId: string) {
    return this.prisma.$transaction(async (tx) => {
      const locked = await tx.$queryRaw<LockedActiveRow[]>`
        SELECT id, is_active
        FROM cities
        WHERE id = ${id}::uuid
        FOR UPDATE
      `;
      if (locked.length === 0) {
        throw new NotFoundException(`City ${id} not found`);
      }
      if (!locked[0].is_active) {
        throw new ConflictException(`City ${id} is already inactive`);
      }

      const [
        activeBranches,
        activePorts,
        activeCustomers,
        activeVendors,
        activeVendorCoverages,
      ] = await Promise.all([
        tx.branch.count({ where: { cityId: id, isActive: true } }),
        tx.port.count({ where: { cityId: id, isActive: true } }),
        tx.customer.count({ where: { cityId: id, isActive: true } }),
        tx.vendor.count({ where: { cityId: id, isActive: true } }),
        tx.vendorCoverage.count({
          where: { cityId: id, isActive: true, vendor: { isActive: true } },
        }),
      ]);

      if (
        activeBranches > 0 ||
        activePorts > 0 ||
        activeCustomers > 0 ||
        activeVendors > 0 ||
        activeVendorCoverages > 0
      ) {
        throw new ConflictException(
          'Cannot deactivate city with active dependent branches, ports, customers, vendors, or vendor coverages',
        );
      }

      const deactivated = await tx.city.update({
        where: { id },
        data: { isActive: false },
        select: CITY_SELECT,
      });

      await this.writeAuditLog(tx, actorId, 'CITY_DEACTIVATED', {
        entityType: 'City',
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

  private async lockAndValidateActiveCountry(
    tx: Prisma.TransactionClient,
    countryId: string,
  ): Promise<void> {
    const rows = await tx.$queryRaw<LockedActiveRow[]>`
      SELECT id, is_active
      FROM countries
      WHERE id = ${countryId}::uuid
      FOR SHARE
    `;
    if (rows.length === 0 || !rows[0].is_active) {
      throw new UnprocessableEntityException(
        `Country ${countryId} does not exist or is inactive`,
      );
    }
  }

  private async lockAndValidateActiveState(
    tx: Prisma.TransactionClient,
    stateId: string,
  ): Promise<void> {
    const rows = await tx.$queryRaw<LockedActiveRow[]>`
      SELECT id, is_active
      FROM states
      WHERE id = ${stateId}::uuid
      FOR SHARE
    `;
    if (rows.length === 0 || !rows[0].is_active) {
      throw new UnprocessableEntityException(
        `State ${stateId} does not exist or is inactive`,
      );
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
