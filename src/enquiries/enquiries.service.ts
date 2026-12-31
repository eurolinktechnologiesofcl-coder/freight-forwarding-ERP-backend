import {
  ConflictException,
  Injectable,
  NotFoundException,
  UnprocessableEntityException,
} from '@nestjs/common';
import {
  CostingVersionStatus,
  EnquiryStatus,
  LeadStatus,
  Prisma,
  QuotationStatus,
  RateRequestStatus,
  TransportMode,
} from '@prisma/client';
import { PrismaService } from '../database/prisma.service.js';
import type { AssignEnquiryDto } from './dto/assign-enquiry.dto.js';
import type { CancelEnquiryDto } from './dto/cancel-enquiry.dto.js';
import type { CreateEnquiryDto } from './dto/create-enquiry.dto.js';
import type { ListEnquiriesQueryDto } from './dto/list-enquiries-query.dto.js';
import type { UpdateEnquiryDto } from './dto/update-enquiry.dto.js';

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

interface LockedEnquiryRow {
  id: string;
  enquiry_no: string;
  lead_id: string | null;
  customer_id: string | null;
  origin_port_id: string | null;
  destination_port_id: string | null;
  mode: TransportMode;
  incoterm_id: string | null;
  cargo_description: string | null;
  commodity_description: string | null;
  weight: Prisma.Decimal | null;
  package_count: number | null;
  package_dimensions: Prisma.JsonValue | null;
  status: EnquiryStatus;
  assigned_to_id: string | null;
}

const ENQUIRY_LIST_SELECT = {
  id: true,
  enquiryNo: true,
  leadId: true,
  customerId: true,
  originPortId: true,
  destinationPortId: true,
  mode: true,
  incotermId: true,
  cargoDescription: true,
  commodityDescription: true,
  weight: true,
  packageCount: true,
  packageDimensions: true,
  status: true,
  assignedToId: true,
  createdById: true,
  createdAt: true,
  updatedAt: true,
  customer: {
    select: {
      id: true,
      code: true,
      name: true,
      contactPerson: true,
      email: true,
      phone: true,
      isActive: true,
    },
  },
  lead: {
    select: {
      id: true,
      customerName: true,
      salesPersonId: true,
      salesPersonName: true,
      salesPerson: {
        select: { id: true, userCode: true, name: true, email: true },
      },
      contactPerson: true,
      contactEmail: true,
      contactPhone: true,
      origin: true,
      destination: true,
      mode: true,
      cargoDescription: true,
      commodityDescription: true,
      weight: true,
      packageCount: true,
      packageDimensions: true,
      operationsDetails: true,
      notes: true,
      status: true,
      incoterm: { select: { id: true, code: true, name: true } },
      country: { select: { id: true, code: true, name: true } },
      state: { select: { id: true, name: true } },
      city: { select: { id: true, name: true } },
    },
  },
  originPort: {
    select: { id: true, code: true, name: true, portType: true },
  },
  destinationPort: {
    select: { id: true, code: true, name: true, portType: true },
  },
  incoterm: {
    select: { id: true, code: true, name: true },
  },
  assignedTo: {
    select: { id: true, name: true, email: true, isActive: true },
  },
} satisfies Prisma.SalesEnquirySelect;

const ENQUIRY_DETAIL_SELECT = {
  ...ENQUIRY_LIST_SELECT,
  lead: {
    select: {
      id: true,
      customerName: true,
      salesPersonId: true,
      salesPersonName: true,
      salesPerson: {
        select: { id: true, userCode: true, name: true, email: true },
      },
      contactPerson: true,
      contactEmail: true,
      contactPhone: true,
      origin: true,
      destination: true,
      mode: true,
      cargoDescription: true,
      commodityDescription: true,
      weight: true,
      packageCount: true,
      packageDimensions: true,
      operationsDetails: true,
      notes: true,
      status: true,
      incoterm: { select: { id: true, code: true, name: true } },
      country: { select: { id: true, code: true, name: true } },
      state: { select: { id: true, name: true } },
      city: { select: { id: true, name: true } },
    },
  },
  createdBy: {
    select: { id: true, name: true, email: true },
  },
  rateRequests: {
    orderBy: [{ createdAt: 'desc' }, { id: 'asc' }],
    select: {
      id: true,
      requestNo: true,
      mode: true,
      status: true,
      dueBy: true,
      createdAt: true,
    },
  },
  costings: {
    orderBy: [{ createdAt: 'desc' }, { id: 'asc' }],
    select: {
      id: true,
      costingNo: true,
      currentVersionId: true,
      createdAt: true,
      currentVersion: {
        select: {
          id: true,
          versionNo: true,
          status: true,
          totalBuying: true,
          totalSelling: true,
          validUntil: true,
        },
      },
    },
  },
} satisfies Prisma.SalesEnquirySelect;

@Injectable()
export class EnquiriesService {
  constructor(private readonly prisma: PrismaService) {}

  async createEnquiry(dto: CreateEnquiryDto, actorId: string) {
    const enquiryNo = dto.enquiryNo.trim().toUpperCase();
    const customerId = dto.customerId ?? null;
    const leadId = dto.leadId ?? null;

    if (!customerId && !leadId) {
      throw new UnprocessableEntityException(
        'Either customerId or leadId must be provided',
      );
    }

    try {
      return await this.prisma.$transaction(async (tx) => {
        await this.lockAndValidateMasterRefs(tx, {
          customerId,
          originPortId: dto.originPortId ?? null,
          destinationPortId: dto.destinationPortId ?? null,
          incotermId: dto.incotermId ?? null,
          assignedToId: dto.assignedToId ?? null,
        });

        let leadRow: {
          id: string;
          status: LeadStatus;
          mode: TransportMode;
          incoterm_id: string | null;
          cargo_description: string | null;
          commodity_description: string | null;
          weight: Prisma.Decimal | null;
          package_count: number | null;
          package_dimensions: Prisma.JsonValue | null;
        } | null = null;

        if (leadId) {
          const leads = await tx.$queryRaw<
            Array<{
              id: string;
              status: LeadStatus;
              mode: TransportMode;
              incoterm_id: string | null;
              cargo_description: string | null;
              commodity_description: string | null;
              weight: Prisma.Decimal | null;
              package_count: number | null;
              package_dimensions: Prisma.JsonValue | null;
            }>
          >`
            SELECT
              id,
              status,
              mode,
              incoterm_id,
              cargo_description,
              commodity_description,
              weight,
              package_count,
              package_dimensions
            FROM leads
            WHERE id = ${leadId}::uuid
            FOR UPDATE
          `;
          leadRow = leads[0] ?? null;
          if (!leadRow) {
            throw new NotFoundException(`Lead ${leadId} not found`);
          }
          if (leadRow.status === LeadStatus.ARCHIVED) {
            throw new ConflictException(
              `Cannot create enquiry from archived lead ${leadId}`,
            );
          }
          const existingForLead = await tx.salesEnquiry.findUnique({
            where: { leadId },
            select: { id: true, enquiryNo: true },
          });
          if (existingForLead) {
            throw new ConflictException(
              `Lead ${leadId} is already linked to SalesEnquiry ${existingForLead.enquiryNo}`,
            );
          }
        }

        const resolvedMode = dto.mode ?? leadRow?.mode;
        if (!resolvedMode) {
          throw new UnprocessableEntityException('mode must be provided');
        }
        const resolvedCargo =
          dto.cargoDescription !== undefined
            ? dto.cargoDescription
            : (leadRow?.cargo_description ?? null);
        const resolvedCommodity =
          dto.commodityDescription !== undefined
            ? dto.commodityDescription
            : (leadRow?.commodity_description ?? null);
        const resolvedIncotermId =
          dto.incotermId !== undefined
            ? dto.incotermId
            : (leadRow?.incoterm_id ?? null);
        const resolvedWeight =
          dto.weight !== undefined
            ? dto.weight === null
              ? null
              : new Prisma.Decimal(dto.weight)
            : (leadRow?.weight ?? null);
        const resolvedPackageCount =
          dto.packageCount !== undefined
            ? dto.packageCount
            : (leadRow?.package_count ?? null);
        const resolvedPackageDimensions =
          dto.packageDimensions !== undefined
            ? dto.packageDimensions === null
              ? Prisma.JsonNull
              : (dto.packageDimensions as unknown as Prisma.InputJsonValue)
            : leadRow?.package_dimensions === null ||
                leadRow?.package_dimensions === undefined
              ? Prisma.JsonNull
              : (leadRow.package_dimensions as Prisma.InputJsonValue);

        const duplicateNo = await tx.salesEnquiry.findUnique({
          where: { enquiryNo },
          select: { id: true },
        });
        if (duplicateNo) {
          throw new ConflictException(
            `SalesEnquiry with enquiryNo ${enquiryNo} already exists`,
          );
        }

        const created = await tx.salesEnquiry.create({
          data: {
            enquiryNo,
            leadId,
            customerId,
            originPortId: dto.originPortId ?? null,
            destinationPortId: dto.destinationPortId ?? null,
            mode: resolvedMode,
            incotermId: resolvedIncotermId,
            cargoDescription: resolvedCargo,
            commodityDescription: resolvedCommodity,
            weight: resolvedWeight,
            packageCount: resolvedPackageCount,
            packageDimensions: resolvedPackageDimensions,
            assignedToId: dto.assignedToId ?? null,
            createdById: actorId,
          },
          select: ENQUIRY_DETAIL_SELECT,
        });

        if (leadRow && leadRow.status !== LeadStatus.CONVERTED) {
          await tx.lead.update({
            where: { id: leadRow.id },
            data: { status: LeadStatus.CONVERTED },
          });
          await tx.auditLog.create({
            data: {
              userId: actorId,
              module: 'LEADS',
              action: 'LEAD_CONVERTED',
              description: JSON.stringify({
                entityType: 'Lead',
                entityId: leadRow.id,
                before: { status: leadRow.status },
                after: { status: LeadStatus.CONVERTED, enquiryId: created.id },
              }),
            },
          });
        }

        await this.writeAuditLog(tx, actorId, 'ENQUIRY_CREATED', {
          entityType: 'SalesEnquiry',
          entityId: created.id,
          after: {
            enquiryNo: created.enquiryNo,
            leadId: created.leadId,
            customerId: created.customerId,
            mode: created.mode,
            status: created.status,
            originPortId: created.originPortId,
            destinationPortId: created.destinationPortId,
            incotermId: created.incotermId,
            assignedToId: created.assignedToId,
          },
        });

        return created;
      });
    } catch (error) {
      if (
        error instanceof Prisma.PrismaClientKnownRequestError &&
        error.code === 'P2002'
      ) {
        throw new ConflictException(
          `SalesEnquiry with enquiryNo ${enquiryNo} already exists`,
        );
      }
      throw error;
    }
  }

  async listEnquiries(
    query: ListEnquiriesQueryDto,
  ): Promise<PaginatedResult<Prisma.SalesEnquiryGetPayload<{ select: typeof ENQUIRY_LIST_SELECT }>>> {
    const page = query.page ?? 1;
    const limit = query.limit ?? 50;
    const skip = (page - 1) * limit;

    const where: Prisma.SalesEnquiryWhereInput = {
      ...(query.status ? { status: query.status } : {}),
      ...(query.mode ? { mode: query.mode } : {}),
      ...(query.customerId ? { customerId: query.customerId } : {}),
      ...(query.assignedToId ? { assignedToId: query.assignedToId } : {}),
      ...(query.search
        ? {
            OR: [
              { enquiryNo: { contains: query.search, mode: 'insensitive' } },
              {
                cargoDescription: {
                  contains: query.search,
                  mode: 'insensitive',
                },
              },
              {
                customer: {
                  name: { contains: query.search, mode: 'insensitive' },
                },
              },
              {
                lead: {
                  customerName: {
                    contains: query.search,
                    mode: 'insensitive',
                  },
                },
              },
            ],
          }
        : {}),
    };

    const [data, total] = await Promise.all([
      this.prisma.salesEnquiry.findMany({
        where,
        select: ENQUIRY_LIST_SELECT,
        orderBy: [{ createdAt: 'desc' }, { id: 'asc' }],
        skip,
        take: limit,
      }),
      this.prisma.salesEnquiry.count({ where }),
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

  async getEnquiryById(id: string) {
    const enquiry = await this.prisma.salesEnquiry.findUnique({
      where: { id },
      select: ENQUIRY_DETAIL_SELECT,
    });
    if (!enquiry) {
      throw new NotFoundException(`SalesEnquiry ${id} not found`);
    }
    return enquiry;
  }

  async updateEnquiry(id: string, dto: UpdateEnquiryDto, actorId: string) {
    return this.prisma.$transaction(async (tx) => {
      await this.lockAndValidateMasterRefs(tx, {
        customerId: dto.customerId ?? null,
        originPortId: dto.originPortId ?? null,
        destinationPortId: dto.destinationPortId ?? null,
        incotermId: dto.incotermId ?? null,
        assignedToId: null,
      });

      const locked = await this.lockEnquiryForUpdate(tx, id);
      if (locked.status !== EnquiryStatus.OPEN) {
        throw new ConflictException(
          `SalesEnquiry ${id} cannot be updated while status is ${locked.status}`,
        );
      }

      if (dto.customerId === null && !locked.lead_id) {
        throw new UnprocessableEntityException(
          'Standalone SalesEnquiry cannot clear customerId',
        );
      }

      const updateData: Prisma.SalesEnquiryUpdateInput = {};
      const beforeDiff: Record<string, unknown> = {};
      const afterDiff: Record<string, unknown> = {};

      if (dto.mode !== undefined && dto.mode !== locked.mode) {
        updateData.mode = dto.mode;
        beforeDiff.mode = locked.mode;
        afterDiff.mode = dto.mode;
      }

      if (dto.customerId !== undefined && dto.customerId !== locked.customer_id) {
        updateData.customer =
          dto.customerId === null
            ? { disconnect: true }
            : { connect: { id: dto.customerId } };
        beforeDiff.customerId = locked.customer_id;
        afterDiff.customerId = dto.customerId;
      }

      if (
        dto.originPortId !== undefined &&
        dto.originPortId !== locked.origin_port_id
      ) {
        updateData.originPort =
          dto.originPortId === null
            ? { disconnect: true }
            : { connect: { id: dto.originPortId } };
        beforeDiff.originPortId = locked.origin_port_id;
        afterDiff.originPortId = dto.originPortId;
      }

      if (
        dto.destinationPortId !== undefined &&
        dto.destinationPortId !== locked.destination_port_id
      ) {
        updateData.destinationPort =
          dto.destinationPortId === null
            ? { disconnect: true }
            : { connect: { id: dto.destinationPortId } };
        beforeDiff.destinationPortId = locked.destination_port_id;
        afterDiff.destinationPortId = dto.destinationPortId;
      }

      if (dto.incotermId !== undefined && dto.incotermId !== locked.incoterm_id) {
        updateData.incoterm =
          dto.incotermId === null
            ? { disconnect: true }
            : { connect: { id: dto.incotermId } };
        beforeDiff.incotermId = locked.incoterm_id;
        afterDiff.incotermId = dto.incotermId;
      }

      if (
        dto.cargoDescription !== undefined &&
        dto.cargoDescription !== locked.cargo_description
      ) {
        updateData.cargoDescription = dto.cargoDescription;
        beforeDiff.cargoDescription = locked.cargo_description;
        afterDiff.cargoDescription = dto.cargoDescription;
      }

      if (
        dto.commodityDescription !== undefined &&
        dto.commodityDescription !== locked.commodity_description
      ) {
        updateData.commodityDescription = dto.commodityDescription;
        beforeDiff.commodityDescription = locked.commodity_description;
        afterDiff.commodityDescription = dto.commodityDescription;
      }

      if (dto.weight !== undefined) {
        const nextWeight =
          dto.weight === null ? null : new Prisma.Decimal(dto.weight);
        updateData.weight = nextWeight;
        beforeDiff.weight = locked.weight;
        afterDiff.weight = nextWeight;
      }

      if (
        dto.packageCount !== undefined &&
        dto.packageCount !== locked.package_count
      ) {
        updateData.packageCount = dto.packageCount;
        beforeDiff.packageCount = locked.package_count;
        afterDiff.packageCount = dto.packageCount;
      }

      if (dto.packageDimensions !== undefined) {
        updateData.packageDimensions =
          dto.packageDimensions === null
            ? Prisma.JsonNull
            : (dto.packageDimensions as unknown as Prisma.InputJsonValue);
        beforeDiff.packageDimensions = locked.package_dimensions;
        afterDiff.packageDimensions = dto.packageDimensions;
      }

      if (Object.keys(updateData).length === 0) {
        return tx.salesEnquiry.findUniqueOrThrow({
          where: { id },
          select: ENQUIRY_DETAIL_SELECT,
        });
      }

      const updated = await tx.salesEnquiry.update({
        where: { id },
        data: updateData,
        select: ENQUIRY_DETAIL_SELECT,
      });

      await this.writeAuditLog(tx, actorId, 'ENQUIRY_UPDATED', {
        entityType: 'SalesEnquiry',
        entityId: id,
        before: beforeDiff,
        after: afterDiff,
      });

      return updated;
    });
  }

  async assignEnquiry(id: string, dto: AssignEnquiryDto, actorId: string) {
    return this.prisma.$transaction(async (tx) => {
      if (dto.assignedToId) {
        await this.lockAndValidateActiveUser(tx, dto.assignedToId);
      }

      const locked = await this.lockEnquiryForUpdate(tx, id);
      if (locked.status === EnquiryStatus.CANCELLED) {
        throw new ConflictException(
          `Cancelled SalesEnquiry ${id} cannot be assigned`,
        );
      }

      const updated = await tx.salesEnquiry.update({
        where: { id },
        data: { assignedToId: dto.assignedToId },
        select: ENQUIRY_DETAIL_SELECT,
      });

      await this.writeAuditLog(tx, actorId, 'ENQUIRY_ASSIGNED', {
        entityType: 'SalesEnquiry',
        entityId: id,
        before: { assignedToId: locked.assigned_to_id },
        after: { assignedToId: dto.assignedToId },
      });

      return updated;
    });
  }

  async cancelEnquiry(id: string, dto: CancelEnquiryDto, actorId: string) {
    return this.prisma.$transaction(async (tx) => {
      const locked = await this.lockEnquiryForUpdate(tx, id);
      if (locked.status !== EnquiryStatus.OPEN) {
        throw new ConflictException(
          `Only OPEN SalesEnquiry records can be cancelled (current status: ${locked.status})`,
        );
      }

      const [activeRateRequests, activeCostingVersions, activeQuotations] =
        await Promise.all([
          tx.vendorRateRequest.count({
            where: {
              enquiryId: id,
              status: { in: [RateRequestStatus.DRAFT, RateRequestStatus.SENT] },
            },
          }),
          tx.costingVersion.count({
            where: {
              costing: { enquiryId: id },
              status: {
                in: [
                  CostingVersionStatus.DRAFT,
                  CostingVersionStatus.PENDING_APPROVAL,
                  CostingVersionStatus.APPROVED,
                ],
              },
            },
          }),
          tx.quotation.count({
            where: {
              enquiryId: id,
              status: {
                in: [
                  QuotationStatus.DRAFT,
                  QuotationStatus.PENDING_APPROVAL,
                  QuotationStatus.APPROVED,
                  QuotationStatus.SENT,
                  QuotationStatus.WON,
                ],
              },
            },
          }),
        ]);

      const blockers: string[] = [];
      if (activeRateRequests > 0) {
        blockers.push(`${activeRateRequests} active vendor rate request(s)`);
      }
      if (activeCostingVersions > 0) {
        blockers.push(`${activeCostingVersions} active costing version(s)`);
      }
      if (activeQuotations > 0) {
        blockers.push(`${activeQuotations} active quotation(s)`);
      }
      if (blockers.length > 0) {
        throw new ConflictException(
          `Cannot cancel SalesEnquiry ${id} with ${blockers.join(', ')}`,
        );
      }

      const updated = await tx.salesEnquiry.update({
        where: { id },
        data: { status: EnquiryStatus.CANCELLED },
        select: ENQUIRY_DETAIL_SELECT,
      });

      await this.writeAuditLog(tx, actorId, 'ENQUIRY_CANCELLED', {
        entityType: 'SalesEnquiry',
        entityId: id,
        before: { status: locked.status },
        after: {
          status: EnquiryStatus.CANCELLED,
          reason: dto.reason ?? null,
        },
      });

      return updated;
    });
  }

  private async lockAndValidateMasterRefs(
    tx: Prisma.TransactionClient,
    refs: {
      customerId: string | null;
      originPortId: string | null;
      destinationPortId: string | null;
      incotermId: string | null;
      assignedToId: string | null;
    },
  ) {
    // Canonical lock order matching LeadsService.convertToEnquiry:
    // Customer (FOR SHARE) -> Ports sorted by UUID (FOR SHARE) -> Incoterm (FOR SHARE) -> User (FOR SHARE)
    if (refs.customerId) {
      const cust = await tx.$queryRaw<LockedActiveRow[]>`
        SELECT id, is_active FROM customers WHERE id = ${refs.customerId}::uuid FOR SHARE
      `;
      if (cust.length === 0) {
        throw new NotFoundException(`Customer ${refs.customerId} not found`);
      }
      if (!cust[0].is_active) {
        throw new UnprocessableEntityException(
          `Customer ${refs.customerId} is inactive`,
        );
      }
    }

    const portIds = Array.from(
      new Set(
        [refs.originPortId, refs.destinationPortId].filter(
          (v): v is string => Boolean(v),
        ),
      ),
    ).sort();
    for (const portId of portIds) {
      const port = await tx.$queryRaw<LockedActiveRow[]>`
        SELECT id, is_active FROM ports WHERE id = ${portId}::uuid FOR SHARE
      `;
      if (port.length === 0) {
        throw new NotFoundException(`Port ${portId} not found`);
      }
      if (!port[0].is_active) {
        throw new UnprocessableEntityException(`Port ${portId} is inactive`);
      }
    }

    if (refs.incotermId) {
      const inco = await tx.$queryRaw<LockedActiveRow[]>`
        SELECT id, is_active FROM incoterms WHERE id = ${refs.incotermId}::uuid FOR SHARE
      `;
      if (inco.length === 0) {
        throw new NotFoundException(`Incoterm ${refs.incotermId} not found`);
      }
      if (!inco[0].is_active) {
        throw new UnprocessableEntityException(
          `Incoterm ${refs.incotermId} is inactive`,
        );
      }
    }

    if (refs.assignedToId) {
      await this.lockAndValidateActiveUser(tx, refs.assignedToId);
    }
  }

  private async lockAndValidateActiveUser(
    tx: Prisma.TransactionClient,
    userId: string,
  ) {
    const rows = await tx.$queryRaw<LockedActiveRow[]>`
      SELECT id, is_active FROM users WHERE id = ${userId}::uuid FOR SHARE
    `;
    const user = rows[0];
    if (!user) {
      throw new NotFoundException(`User ${userId} not found`);
    }
    if (!user.is_active) {
      throw new UnprocessableEntityException(`User ${userId} is inactive`);
    }
  }

  private async lockEnquiryForUpdate(
    tx: Prisma.TransactionClient,
    id: string,
  ): Promise<LockedEnquiryRow> {
    const rows = await tx.$queryRaw<LockedEnquiryRow[]>`
      SELECT
        id,
        enquiry_no,
        lead_id,
        customer_id,
        origin_port_id,
        destination_port_id,
        mode,
        incoterm_id,
        cargo_description,
        commodity_description,
        weight,
        package_count,
        package_dimensions,
        status,
        assigned_to_id
      FROM sales_enquiries
      WHERE id = ${id}::uuid
      FOR UPDATE
    `;
    const locked = rows[0];
    if (!locked) {
      throw new NotFoundException(`SalesEnquiry ${id} not found`);
    }
    return locked;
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
        module: 'ENQUIRIES',
        action,
        description: JSON.stringify(details),
      },
    });
  }
}
