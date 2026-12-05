import {
  ConflictException,
  Injectable,
  NotFoundException,
  UnprocessableEntityException,
} from '@nestjs/common';
import { Prisma, RateRequestStatus } from '@prisma/client';
import { PrismaService } from '../database/prisma.service.js';
import type { CreateAgentCoverageDto } from './dto/create-agent-coverage.dto.js';
import type { CreateAgentEmailDto } from './dto/create-agent-email.dto.js';
import type { CreateAgentDto } from './dto/create-agent.dto.js';
import type { ListAgentsQueryDto } from './dto/list-agents-query.dto.js';
import type { UpdateAgentCoverageDto } from './dto/update-agent-coverage.dto.js';
import type { UpdateAgentEmailDto } from './dto/update-agent-email.dto.js';
import type { UpdateAgentDto } from './dto/update-agent.dto.js';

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

interface LockedStateRow {
  id: string;
  country_id: string;
  is_active: boolean;
}

interface LockedCityRow {
  id: string;
  state_id: string;
  country_id: string;
  is_active: boolean;
}

interface LockedAgentRow {
  id: string;
  code: string;
  name: string;
  company_name: string | null;
  contact_person: string | null;
  phone: string | null;
  notes: string | null;
  is_active: boolean;
  updated_at: Date;
}

interface LockedAgentEmailRow {
  id: string;
  agent_id: string;
  email: string;
  is_primary: boolean;
  is_active: boolean;
}

interface LockedAgentCoverageRow {
  id: string;
  agent_id: string;
  country_id: string;
  state_id: string | null;
  city_id: string | null;
  is_active: boolean;
  updated_at: Date;
}

const AGENT_SUMMARY_SELECT = {
  id: true,
  code: true,
  name: true,
  companyName: true,
  contactPerson: true,
  phone: true,
  notes: true,
  isActive: true,
  createdById: true,
  createdAt: true,
  updatedAt: true,
} satisfies Prisma.AgentSelect;

const AGENT_DETAIL_SELECT = {
  ...AGENT_SUMMARY_SELECT,
  emails: {
    where: { isActive: true },
    orderBy: [{ isPrimary: 'desc' }, { email: 'asc' }, { id: 'asc' }],
    select: {
      id: true,
      email: true,
      isPrimary: true,
      isActive: true,
      createdAt: true,
      updatedAt: true,
    },
  },
  coverages: {
    where: { isActive: true },
    orderBy: [{ countryId: 'asc' }, { stateId: 'asc' }, { cityId: 'asc' }, { id: 'asc' }],
    select: {
      id: true,
      countryId: true,
      stateId: true,
      cityId: true,
      isActive: true,
      createdAt: true,
      updatedAt: true,
      country: {
        select: { id: true, code: true, name: true, isActive: true },
      },
      state: {
        select: { id: true, countryId: true, code: true, name: true, isActive: true },
      },
      city: {
        select: { id: true, stateId: true, name: true, isActive: true },
      },
    },
  },
} satisfies Prisma.AgentSelect;

@Injectable()
export class AgentsService {
  constructor(private readonly prisma: PrismaService) {}

  async createAgent(dto: CreateAgentDto, actorId: string) {
    const code = dto.code.trim().toUpperCase();
    const name = dto.name.trim();
    const companyName = dto.companyName ?? null;
    const contactPerson = dto.contactPerson ?? null;
    const phone = dto.phone ?? null;
    const notes = dto.notes ?? null;

    try {
      return await this.prisma.$transaction(async (tx) => {
        const existing = await tx.agent.findUnique({
          where: { code },
          select: { id: true },
        });
        if (existing) {
          throw new ConflictException(`Agent with code ${code} already exists`);
        }

        const created = await tx.agent.create({
          data: {
            code,
            name,
            companyName,
            contactPerson,
            phone,
            notes,
            isActive: true,
            createdById: actorId,
          },
          select: AGENT_DETAIL_SELECT,
        });

        await this.writeAuditLog(tx, actorId, 'AGENT_CREATED', {
          entityType: 'Agent',
          entityId: created.id,
          after: {
            code: created.code,
            name: created.name,
            companyName: created.companyName,
            contactPerson: created.contactPerson,
            phone: created.phone,
            notes: created.notes,
            isActive: created.isActive,
          },
        });

        return created;
      });
    } catch (error) {
      this.rethrowDatabaseError(error, `Agent with code ${code} already exists`);
    }
  }

  async listAgents(
    query: ListAgentsQueryDto,
  ): Promise<PaginatedResult<unknown>> {
    const page = query.page ?? 1;
    const limit = query.limit ?? 50;
    const skip = (page - 1) * limit;

    const where: Prisma.AgentWhereInput = {};
    if (query.isActive !== undefined) {
      where.isActive = query.isActive;
    }
    if (query.countryId || query.stateId || query.cityId) {
      where.coverages = {
        some: {
          isActive: true,
          ...(query.countryId ? { countryId: query.countryId } : {}),
          ...(query.stateId ? { stateId: query.stateId } : {}),
          ...(query.cityId ? { cityId: query.cityId } : {}),
        },
      };
    }
    if (query.email) {
      where.emails = {
        some: {
          isActive: true,
          email: { contains: query.email, mode: 'insensitive' },
        },
      };
    }
    if (query.search) {
      where.OR = [
        { code: { contains: query.search, mode: 'insensitive' } },
        { name: { contains: query.search, mode: 'insensitive' } },
        { companyName: { contains: query.search, mode: 'insensitive' } },
        { contactPerson: { contains: query.search, mode: 'insensitive' } },
        {
          emails: {
            some: {
              isActive: true,
              email: { contains: query.search, mode: 'insensitive' },
            },
          },
        },
      ];
    }

    const [data, total] = await Promise.all([
      this.prisma.agent.findMany({
        where,
        select: AGENT_DETAIL_SELECT,
        orderBy: [{ name: 'asc' }, { code: 'asc' }, { id: 'asc' }],
        skip,
        take: limit,
      }),
      this.prisma.agent.count({ where }),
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

  async getAgentById(id: string) {
    const agent = await this.prisma.agent.findUnique({
      where: { id },
      select: AGENT_DETAIL_SELECT,
    });
    if (!agent) {
      throw new NotFoundException(`Agent ${id} not found`);
    }
    return agent;
  }

  async updateAgent(id: string, dto: UpdateAgentDto, actorId: string) {
    try {
      return await this.prisma.$transaction(async (tx) => {
        const locked = await this.lockAgentForUpdate(tx, id);
        if (!locked.is_active) {
          throw new ConflictException(`Cannot update inactive agent ${id}`);
        }

        const nextCode =
          dto.code !== undefined ? dto.code.trim().toUpperCase() : locked.code;
        if (nextCode !== locked.code) {
          const duplicate = await tx.agent.findUnique({
            where: { code: nextCode },
            select: { id: true },
          });
          if (duplicate && duplicate.id !== id) {
            throw new ConflictException(
              `Agent with code ${nextCode} already exists`,
            );
          }
        }

        const nextValues = {
          code: nextCode,
          name: dto.name !== undefined ? dto.name.trim() : locked.name,
          companyName:
            dto.companyName !== undefined
              ? dto.companyName
              : locked.company_name,
          contactPerson:
            dto.contactPerson !== undefined
              ? dto.contactPerson
              : locked.contact_person,
          phone: dto.phone !== undefined ? dto.phone : locked.phone,
          notes: dto.notes !== undefined ? dto.notes : locked.notes,
        };

        const currentValues = {
          code: locked.code,
          name: locked.name,
          companyName: locked.company_name,
          contactPerson: locked.contact_person,
          phone: locked.phone,
          notes: locked.notes,
        };

        const beforeDiff: Record<string, unknown> = {};
        const afterDiff: Record<string, unknown> = {};
        for (const key of Object.keys(nextValues) as Array<
          keyof typeof nextValues
        >) {
          if (nextValues[key] !== currentValues[key]) {
            beforeDiff[key] = currentValues[key];
            afterDiff[key] = nextValues[key];
          }
        }

        if (Object.keys(afterDiff).length === 0) {
          return tx.agent.findUniqueOrThrow({
            where: { id },
            select: AGENT_DETAIL_SELECT,
          });
        }

        const updated = await tx.agent.update({
          where: { id },
          data: nextValues,
          select: AGENT_DETAIL_SELECT,
        });

        await this.writeAuditLog(tx, actorId, 'AGENT_UPDATED', {
          entityType: 'Agent',
          entityId: updated.id,
          before: beforeDiff,
          after: afterDiff,
        });

        return updated;
      });
    } catch (error) {
      this.rethrowDatabaseError(error, 'Agent update conflicts with existing data');
    }
  }

  async deactivateAgent(id: string, actorId: string) {
    return this.prisma.$transaction(async (tx) => {
      const locked = await this.lockAgentForUpdate(tx, id);
      if (!locked.is_active) {
        throw new ConflictException(`Agent ${id} is already inactive`);
      }

      const openRateRequests = await tx.vendorRateRequestRecipient.count({
        where: {
          agentId: id,
          rateRequest: {
            status: { in: [RateRequestStatus.DRAFT, RateRequestStatus.SENT] },
          },
        },
      });
      if (openRateRequests > 0) {
        throw new ConflictException(
          'Cannot deactivate agent referenced by open DRAFT or SENT vendor rate requests',
        );
      }

      const deactivated = await tx.agent.update({
        where: { id },
        data: { isActive: false },
        select: AGENT_DETAIL_SELECT,
      });

      await this.writeAuditLog(tx, actorId, 'AGENT_DEACTIVATED', {
        entityType: 'Agent',
        entityId: deactivated.id,
        before: { isActive: true },
        after: { isActive: false },
      });

      return deactivated;
    });
  }

  async activateAgent(id: string, actorId: string) {
    return this.prisma.$transaction(async (tx) => {
      const locked = await this.lockAgentForUpdate(tx, id);
      if (locked.is_active) {
        throw new ConflictException(`Agent ${id} is already active`);
      }

      const activated = await tx.agent.update({
        where: { id },
        data: { isActive: true },
        select: AGENT_DETAIL_SELECT,
      });

      await this.writeAuditLog(tx, actorId, 'AGENT_ACTIVATED', {
        entityType: 'Agent',
        entityId: activated.id,
        before: { isActive: false },
        after: { isActive: true },
      });

      return activated;
    });
  }

  async addAgentEmail(
    agentId: string,
    dto: CreateAgentEmailDto,
    actorId: string,
  ) {
    const normalizedEmail = dto.email.trim().toLowerCase();
    const wantPrimary = dto.isPrimary === true;

    return this.prisma.$transaction(async (tx) => {
      // Canonical lock order: Agent -> AgentEmail rows sorted by UUID
      const agent = await this.lockAgentForUpdate(tx, agentId);
      if (!agent.is_active) {
        throw new UnprocessableEntityException(`Agent ${agentId} is inactive`);
      }

      const emailRows = await this.lockAgentEmailsForUpdate(tx, agentId);
      const matches = emailRows.filter(
        (r) => r.email.toLowerCase() === normalizedEmail,
      );
      if (matches.length > 1) {
        throw new ConflictException(
          `Legacy case-insensitive duplicate emails exist for ${normalizedEmail}`,
        );
      }

      const existing = matches[0];
      if (existing && existing.is_active) {
        throw new ConflictException(
          `Email ${normalizedEmail} is already active for agent ${agentId}`,
        );
      }

      if (wantPrimary) {
        await this.clearOtherPrimaryEmails(tx, agentId, emailRows, existing?.id);
      }

      if (existing) {
        const reactivated = await tx.agentEmail.update({
          where: { id: existing.id },
          data: {
            email: normalizedEmail,
            isActive: true,
            isPrimary: wantPrimary,
          },
        });

        await this.writeAuditLog(tx, actorId, 'AGENT_EMAIL_REACTIVATED', {
          entityType: 'AgentEmail',
          entityId: reactivated.id,
          agentId,
          before: {
            email: existing.email,
            isActive: existing.is_active,
            isPrimary: existing.is_primary,
          },
          after: {
            email: reactivated.email,
            isActive: reactivated.isActive,
            isPrimary: reactivated.isPrimary,
          },
        });

        return reactivated;
      }

      const created = await tx.agentEmail.create({
        data: {
          agentId,
          email: normalizedEmail,
          isPrimary: wantPrimary,
          isActive: true,
        },
      });

      await this.writeAuditLog(tx, actorId, 'AGENT_EMAIL_ADDED', {
        entityType: 'AgentEmail',
        entityId: created.id,
        agentId,
        after: {
          email: created.email,
          isPrimary: created.isPrimary,
          isActive: created.isActive,
        },
      });

      return created;
    });
  }

  async updateAgentEmail(
    agentId: string,
    emailId: string,
    dto: UpdateAgentEmailDto,
    actorId: string,
  ) {
    return this.prisma.$transaction(async (tx) => {
      const agent = await this.lockAgentForUpdate(tx, agentId);
      if (!agent.is_active) {
        throw new UnprocessableEntityException(`Agent ${agentId} is inactive`);
      }

      const emailRows = await this.lockAgentEmailsForUpdate(tx, agentId);
      const target = emailRows.find((r) => r.id === emailId);
      if (!target) {
        throw new NotFoundException(
          `Agent email ${emailId} not found for agent ${agentId}`,
        );
      }
      if (!target.is_active) {
        throw new ConflictException(
          `Cannot update inactive agent email ${emailId}`,
        );
      }

      const nextEmail =
        dto.email !== undefined ? dto.email.trim().toLowerCase() : target.email;
      const nextPrimary =
        dto.isPrimary !== undefined ? dto.isPrimary : target.is_primary;

      const conflicts = emailRows.filter(
        (r) => r.id !== emailId && r.email.toLowerCase() === nextEmail,
      );
      if (conflicts.length > 0) {
        throw new ConflictException(
          `Email ${nextEmail} already exists for agent ${agentId}`,
        );
      }

      const beforeDiff: Record<string, unknown> = {};
      const afterDiff: Record<string, unknown> = {};
      if (nextEmail !== target.email) {
        beforeDiff.email = target.email;
        afterDiff.email = nextEmail;
      }
      if (nextPrimary !== target.is_primary) {
        beforeDiff.isPrimary = target.is_primary;
        afterDiff.isPrimary = nextPrimary;
      }

      if (Object.keys(afterDiff).length === 0) {
        return tx.agentEmail.findUniqueOrThrow({ where: { id: emailId } });
      }

      if (nextPrimary) {
        await this.clearOtherPrimaryEmails(tx, agentId, emailRows, emailId);
      }

      const updated = await tx.agentEmail.update({
        where: { id: emailId },
        data: { email: nextEmail, isPrimary: nextPrimary },
      });

      await this.writeAuditLog(tx, actorId, 'AGENT_EMAIL_UPDATED', {
        entityType: 'AgentEmail',
        entityId: updated.id,
        agentId,
        before: beforeDiff,
        after: afterDiff,
      });

      return updated;
    });
  }

  async deactivateAgentEmail(
    agentId: string,
    emailId: string,
    actorId: string,
  ) {
    return this.prisma.$transaction(async (tx) => {
      await this.lockAgentForUpdate(tx, agentId);
      const emailRows = await this.lockAgentEmailsForUpdate(tx, agentId);
      const target = emailRows.find((r) => r.id === emailId);
      if (!target) {
        throw new NotFoundException(
          `Agent email ${emailId} not found for agent ${agentId}`,
        );
      }
      if (!target.is_active) {
        throw new ConflictException(
          `Agent email ${emailId} is already inactive`,
        );
      }

      const deactivated = await tx.agentEmail.update({
        where: { id: emailId },
        data: { isActive: false, isPrimary: false },
      });

      await this.writeAuditLog(tx, actorId, 'AGENT_EMAIL_DEACTIVATED', {
        entityType: 'AgentEmail',
        entityId: deactivated.id,
        agentId,
        before: { isActive: true, isPrimary: target.is_primary },
        after: { isActive: false, isPrimary: false },
      });

      return deactivated;
    });
  }

  async addAgentCoverage(
    agentId: string,
    dto: CreateAgentCoverageDto,
    actorId: string,
  ) {
    const countryId = dto.countryId;
    const stateId = dto.stateId ?? null;
    const cityId = dto.cityId ?? null;

    return this.prisma.$transaction(async (tx) => {
      // Canonical lock order: Country -> State -> City -> Agent -> advisory lock -> coverage rows
      await this.lockAndValidateGeography(tx, { countryId, stateId, cityId });
      await this.lockAgentForShare(tx, agentId, { requireActive: true });

      await tx.$executeRaw`
        SELECT pg_advisory_xact_lock(hashtext(${`agent_coverage:${agentId}`}))
      `;
      const coverages = await this.lockAgentCoveragesForUpdate(tx, agentId);

      const matching = coverages.filter(
        (c) =>
          c.country_id === countryId &&
          c.state_id === stateId &&
          c.city_id === cityId,
      );
      if (matching.some((c) => c.is_active)) {
        throw new ConflictException(
          'Active coverage already exists for this agent and geographic scope',
        );
      }

      const inactiveMatch = matching.find((c) => !c.is_active);
      if (inactiveMatch) {
        const reactivated = await tx.agentCoverage.update({
          where: { id: inactiveMatch.id },
          data: { isActive: true },
          include: {
            country: { select: { id: true, code: true, name: true, isActive: true } },
            state: { select: { id: true, countryId: true, code: true, name: true, isActive: true } },
            city: { select: { id: true, stateId: true, name: true, isActive: true } },
          },
        });

        await this.writeAuditLog(tx, actorId, 'AGENT_COVERAGE_REACTIVATED', {
          entityType: 'AgentCoverage',
          entityId: reactivated.id,
          agentId,
          before: { isActive: false },
          after: {
            countryId,
            stateId,
            cityId,
            isActive: true,
          },
        });

        return reactivated;
      }

      const created = await tx.agentCoverage.create({
        data: {
          agentId,
          countryId,
          stateId,
          cityId,
          isActive: true,
        },
        include: {
          country: { select: { id: true, code: true, name: true, isActive: true } },
          state: { select: { id: true, countryId: true, code: true, name: true, isActive: true } },
          city: { select: { id: true, stateId: true, name: true, isActive: true } },
        },
      });

      await this.writeAuditLog(tx, actorId, 'AGENT_COVERAGE_ADDED', {
        entityType: 'AgentCoverage',
        entityId: created.id,
        agentId,
        after: {
          countryId,
          stateId,
          cityId,
          isActive: true,
        },
      });

      return created;
    });
  }

  async updateAgentCoverage(
    agentId: string,
    coverageId: string,
    dto: UpdateAgentCoverageDto,
    actorId: string,
  ) {
    return this.prisma.$transaction(async (tx) => {
      const preRead = await tx.agentCoverage.findFirst({
        where: { id: coverageId, agentId },
        select: {
          id: true,
          countryId: true,
          stateId: true,
          cityId: true,
          isActive: true,
          updatedAt: true,
        },
      });
      if (!preRead) {
        throw new NotFoundException(
          `Agent coverage ${coverageId} not found for agent ${agentId}`,
        );
      }

      const nextCountryId = dto.countryId ?? preRead.countryId;
      const nextStateId =
        dto.stateId !== undefined ? dto.stateId : preRead.stateId;
      const nextCityId = dto.cityId !== undefined ? dto.cityId : preRead.cityId;

      await this.lockAndValidateGeography(tx, {
        countryId: nextCountryId,
        stateId: nextStateId,
        cityId: nextCityId,
      });
      await this.lockAgentForShare(tx, agentId, { requireActive: true });

      await tx.$executeRaw`
        SELECT pg_advisory_xact_lock(hashtext(${`agent_coverage:${agentId}`}))
      `;
      const coverages = await this.lockAgentCoveragesForUpdate(tx, agentId);
      const target = coverages.find((c) => c.id === coverageId);
      if (!target) {
        throw new NotFoundException(
          `Agent coverage ${coverageId} not found for agent ${agentId}`,
        );
      }

      if (
        target.country_id !== preRead.countryId ||
        target.state_id !== preRead.stateId ||
        target.city_id !== preRead.cityId ||
        target.is_active !== preRead.isActive ||
        target.updated_at.getTime() !== preRead.updatedAt.getTime()
      ) {
        throw new ConflictException(
          `Agent coverage ${coverageId} changed concurrently during update`,
        );
      }

      if (!target.is_active) {
        throw new ConflictException(
          `Cannot update inactive agent coverage ${coverageId}`,
        );
      }

      const beforeDiff: Record<string, unknown> = {};
      const afterDiff: Record<string, unknown> = {};
      if (nextCountryId !== target.country_id) {
        beforeDiff.countryId = target.country_id;
        afterDiff.countryId = nextCountryId;
      }
      if (nextStateId !== target.state_id) {
        beforeDiff.stateId = target.state_id;
        afterDiff.stateId = nextStateId;
      }
      if (nextCityId !== target.city_id) {
        beforeDiff.cityId = target.city_id;
        afterDiff.cityId = nextCityId;
      }

      if (Object.keys(afterDiff).length === 0) {
        return tx.agentCoverage.findUniqueOrThrow({
          where: { id: coverageId },
          include: {
            country: { select: { id: true, code: true, name: true, isActive: true } },
            state: { select: { id: true, countryId: true, code: true, name: true, isActive: true } },
            city: { select: { id: true, stateId: true, name: true, isActive: true } },
          },
        });
      }

      const duplicateActive = coverages.some(
        (c) =>
          c.id !== coverageId &&
          c.is_active &&
          c.country_id === nextCountryId &&
          c.state_id === nextStateId &&
          c.city_id === nextCityId,
      );
      if (duplicateActive) {
        throw new ConflictException(
          'Active coverage already exists for this agent and geographic scope',
        );
      }

      const updated = await tx.agentCoverage.update({
        where: { id: coverageId },
        data: {
          countryId: nextCountryId,
          stateId: nextStateId,
          cityId: nextCityId,
        },
        include: {
          country: { select: { id: true, code: true, name: true, isActive: true } },
          state: { select: { id: true, countryId: true, code: true, name: true, isActive: true } },
          city: { select: { id: true, stateId: true, name: true, isActive: true } },
        },
      });

      await this.writeAuditLog(tx, actorId, 'AGENT_COVERAGE_UPDATED', {
        entityType: 'AgentCoverage',
        entityId: updated.id,
        agentId,
        before: beforeDiff,
        after: afterDiff,
      });

      return updated;
    });
  }

  async deactivateAgentCoverage(
    agentId: string,
    coverageId: string,
    actorId: string,
  ) {
    return this.prisma.$transaction(async (tx) => {
      await this.lockAgentForShare(tx, agentId, { requireActive: false });
      await tx.$executeRaw`
        SELECT pg_advisory_xact_lock(hashtext(${`agent_coverage:${agentId}`}))
      `;
      const coverages = await this.lockAgentCoveragesForUpdate(tx, agentId);
      const target = coverages.find((c) => c.id === coverageId);
      if (!target) {
        throw new NotFoundException(
          `Agent coverage ${coverageId} not found for agent ${agentId}`,
        );
      }
      if (!target.is_active) {
        throw new ConflictException(
          `Agent coverage ${coverageId} is already inactive`,
        );
      }

      const deactivated = await tx.agentCoverage.update({
        where: { id: coverageId },
        data: { isActive: false },
      });

      await this.writeAuditLog(tx, actorId, 'AGENT_COVERAGE_DEACTIVATED', {
        entityType: 'AgentCoverage',
        entityId: deactivated.id,
        agentId,
        before: { isActive: true },
        after: { isActive: false },
      });

      return deactivated;
    });
  }

  private async lockAgentForUpdate(
    tx: Prisma.TransactionClient,
    id: string,
  ): Promise<LockedAgentRow> {
    const rows = await tx.$queryRaw<LockedAgentRow[]>`
      SELECT
        id,
        code,
        name,
        company_name,
        contact_person,
        phone,
        notes,
        is_active,
        updated_at
      FROM agents
      WHERE id = ${id}::uuid
      FOR UPDATE
    `;
    const locked = rows[0];
    if (!locked) {
      throw new NotFoundException(`Agent ${id} not found`);
    }
    return locked;
  }

  private async lockAgentForShare(
    tx: Prisma.TransactionClient,
    id: string,
    opts: { requireActive: boolean },
  ) {
    const rows = await tx.$queryRaw<LockedActiveRow[]>`
      SELECT id, is_active FROM agents WHERE id = ${id}::uuid FOR SHARE
    `;
    const locked = rows[0];
    if (!locked) {
      throw new NotFoundException(`Agent ${id} not found`);
    }
    if (opts.requireActive && !locked.is_active) {
      throw new UnprocessableEntityException(`Agent ${id} is inactive`);
    }
  }

  private async lockAgentEmailsForUpdate(
    tx: Prisma.TransactionClient,
    agentId: string,
  ): Promise<LockedAgentEmailRow[]> {
    return tx.$queryRaw<LockedAgentEmailRow[]>`
      SELECT id, agent_id, email, is_primary, is_active
      FROM agent_emails
      WHERE agent_id = ${agentId}::uuid
      ORDER BY id ASC
      FOR UPDATE
    `;
  }

  private async lockAgentCoveragesForUpdate(
    tx: Prisma.TransactionClient,
    agentId: string,
  ): Promise<LockedAgentCoverageRow[]> {
    return tx.$queryRaw<LockedAgentCoverageRow[]>`
      SELECT id, agent_id, country_id, state_id, city_id, is_active, updated_at
      FROM agent_coverages
      WHERE agent_id = ${agentId}::uuid
      ORDER BY id ASC
      FOR UPDATE
    `;
  }

  private async clearOtherPrimaryEmails(
    tx: Prisma.TransactionClient,
    agentId: string,
    emailRows: LockedAgentEmailRow[],
    excludeId?: string,
  ) {
    const otherPrimaries = emailRows
      .filter((r) => r.is_primary && r.id !== excludeId)
      .map((r) => r.id);
    if (otherPrimaries.length > 0) {
      await tx.agentEmail.updateMany({
        where: { agentId, id: { in: otherPrimaries } },
        data: { isPrimary: false },
      });
    }
  }

  private async lockAndValidateGeography(
    tx: Prisma.TransactionClient,
    refs: { countryId: string; stateId: string | null; cityId: string | null },
  ) {
    // Canonical order: Country -> State -> City (all FOR SHARE)
    const countryRows = await tx.$queryRaw<LockedActiveRow[]>`
      SELECT id, is_active FROM countries WHERE id = ${refs.countryId}::uuid FOR SHARE
    `;
    const country = countryRows[0];
    if (!country) {
      throw new NotFoundException(`Country ${refs.countryId} not found`);
    }
    if (!country.is_active) {
      throw new UnprocessableEntityException(
        `Country ${refs.countryId} is inactive`,
      );
    }

    if (refs.stateId) {
      const stateRows = await tx.$queryRaw<LockedStateRow[]>`
        SELECT id, country_id, is_active FROM states WHERE id = ${refs.stateId}::uuid FOR SHARE
      `;
      const state = stateRows[0];
      if (!state) {
        throw new NotFoundException(`State ${refs.stateId} not found`);
      }
      if (!state.is_active) {
        throw new UnprocessableEntityException(
          `State ${refs.stateId} is inactive`,
        );
      }
      if (state.country_id !== refs.countryId) {
        throw new UnprocessableEntityException(
          `State ${refs.stateId} does not belong to country ${refs.countryId}`,
        );
      }
    }

    if (refs.cityId) {
      const cityRows = await tx.$queryRaw<LockedCityRow[]>`
        SELECT c.id, c.state_id, s.country_id, c.is_active
        FROM cities c
        JOIN states s ON s.id = c.state_id
        WHERE c.id = ${refs.cityId}::uuid
        FOR SHARE OF c
      `;
      const city = cityRows[0];
      if (!city) {
        throw new NotFoundException(`City ${refs.cityId} not found`);
      }
      if (!city.is_active) {
        throw new UnprocessableEntityException(
          `City ${refs.cityId} is inactive`,
        );
      }
      if (refs.stateId && city.state_id !== refs.stateId) {
        throw new UnprocessableEntityException(
          `City ${refs.cityId} does not belong to state ${refs.stateId}`,
        );
      }
      if (city.country_id !== refs.countryId) {
        throw new UnprocessableEntityException(
          `City ${refs.cityId} does not belong to country ${refs.countryId}`,
        );
      }
    }
  }

  private async writeAuditLog(
    tx: Prisma.TransactionClient,
    userId: string,
    action: string,
    details: Record<string, unknown>,
  ) {
    await tx.auditLog.create({
      data: {
        userId,
        module: 'AGENTS',
        action,
        description: JSON.stringify(details),
      },
    });
  }

  private rethrowDatabaseError(error: unknown, conflictMessage: string): never {
    if (
      error instanceof Prisma.PrismaClientKnownRequestError &&
      error.code === 'P2002'
    ) {
      throw new ConflictException(conflictMessage);
    }
    throw error;
  }
}
