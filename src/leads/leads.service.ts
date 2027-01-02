import {
  ConflictException,
  Inject,
  Injectable,
  NotFoundException,
  UnprocessableEntityException,
} from '@nestjs/common';
import {
  LeadStatus,
  NotificationDeliveryStatus,
  Prisma,
  TransportMode,
} from '@prisma/client';
import { PrismaService } from '../database/prisma.service.js';
import {
  EMAIL_PROVIDER,
  type EmailProvider,
} from '../notifications/email-provider.interface.js';
import {
  isValidEmailAddress,
  renderTemplateString,
} from '../notifications/template-renderer.js';
import type { AssignLeadDto } from './dto/assign-lead.dto.js';
import type { ConvertLeadDto } from './dto/convert-lead.dto.js';
import type { CreateLeadDto } from './dto/create-lead.dto.js';
import type { PackageDimensionItemDto } from './dto/package-dimension-item.dto.js';
import type { ListLeadsQueryDto } from './dto/list-leads-query.dto.js';
import type { UpdateLeadDto } from './dto/update-lead.dto.js';

export const LEAD_AGENT_NOTIFICATION_EVENT = 'LEAD_AGENT_NOTIFICATION';
export const LEAD_NO_AGENT_MATCH_EVENT = 'LEAD_NO_AGENT_MATCH_ALERT';
export const LEAD_FALLBACK_USER_SETTING_KEY = 'leads.fallback_alert_user_id';
const STALE_QUEUED_THRESHOLD_MS = 5 * 60 * 1000;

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

interface LockedLeadRow {
  id: string;
  customer_id: string | null;
  customer_name: string;
  contact_person: string | null;
  contact_email: string | null;
  contact_phone: string | null;
  origin: string;
  destination: string;
  origin_port_id: string | null;
  destination_port_id: string | null;
  mode: TransportMode;
  incoterm_id: string | null;
  cargo_description: string | null;
  commodity_description: string | null;
  weight: Prisma.Decimal | null;
  package_count: number | null;
  package_dimensions: Prisma.JsonValue | null;
  operations_details: Prisma.JsonValue | null;
  notes: string | null;
  country_id: string;
  state_id: string | null;
  city_id: string | null;
  status: LeadStatus;
  assigned_to_id: string | null;
  sales_person_id: string | null;
  sales_person_name: string | null;
  updated_at: Date;
}

export interface MatchedAgentResult {
  vendorId: string;
  agentId: string;
  code: string;
  name: string;
  companyName: string | null;
  emails: string[];
  matchedCoverages: Array<{
    id: string;
    allCountries: boolean;
    countryId: string | null;
    stateId: string | null;
    cityId: string | null;
  }>;
}

interface ClaimedLeadDispatch {
  logId: string;
  vendorId: string | null;
  internalUserId: string | null;
  recipientEmail: string;
  subject: string;
  body: string;
}

const LEAD_SELECT = {
  id: true,
  customerId: true,
  customerName: true,
  contactPerson: true,
  contactEmail: true,
  contactPhone: true,
  origin: true,
  destination: true,
  originPortId: true,
  destinationPortId: true,
  mode: true,
  incotermId: true,
  cargoDescription: true,
  commodityDescription: true,
  weight: true,
  packageCount: true,
  packageDimensions: true,
  operationsDetails: true,
  notes: true,
  countryId: true,
  stateId: true,
  cityId: true,
  status: true,
  assignedToId: true,
  createdById: true,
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
  originPort: {
    select: { id: true, code: true, name: true, countryId: true },
  },
  destinationPort: {
    select: { id: true, code: true, name: true, countryId: true },
  },
  incoterm: {
    select: { id: true, code: true, name: true },
  },
  assignedTo: {
    select: { id: true, name: true, email: true, isActive: true },
  },
  salesPersonId: true,
  salesPersonName: true,
  salesPerson: {
    select: { id: true, userCode: true, name: true, email: true },
  },
  customer: {
    select: { id: true, code: true, name: true, isActive: true },
  },
  enquiry: {
    select: {
      id: true,
      enquiryNo: true,
      status: true,
      _count: { select: { quotations: true } },
    },
  },
} satisfies Prisma.LeadSelect;

function computePackageCbm(item: {
  length?: number | null;
  width?: number | null;
  height?: number | null;
  unit?: string;
  cbm?: number | null;
}): number {
  const l = Number(item.length ?? 0);
  const w = Number(item.width ?? 0);
  const h = Number(item.height ?? 0);
  if (l > 0 && w > 0 && h > 0) {
    const vol = l * w * h;
    const unit = (item.unit ?? 'cm').trim().toLowerCase();
    const raw =
      unit === 'm'
        ? vol
        : unit === 'mm'
          ? vol / 1_000_000_000
          : unit === 'in'
            ? vol * 0.000016387064
            : vol / 1_000_000;
    return Number(raw.toFixed(6));
  }
  const existing = Number(item.cbm ?? 0);
  return existing > 0 ? Number(existing.toFixed(6)) : 0;
}

function normalizePackageDimensionsPayload(
  items: PackageDimensionItemDto[] | null | undefined,
) {
  if (!items || items.length === 0) {
    return {
      items,
      totalCbm: null as number | null,
      totalWeight: null as number | null,
    };
  }
  let totalCbm = 0;
  let totalWeight = 0;
  let hasAnyWeight = false;
  const normalized = items.map((item, idx) => {
    const cbm = computePackageCbm(item);
    totalCbm += cbm;
    if (item.weight !== null && item.weight !== undefined) {
      hasAnyWeight = true;
      totalWeight += Number(item.weight);
    }
    return {
      ...item,
      packageNo: item.packageNo ?? idx + 1,
      unit: (item.unit ?? 'cm').trim().toLowerCase(),
      cbm,
    };
  });
  return {
    items: normalized,
    totalCbm: Number(totalCbm.toFixed(6)),
    totalWeight: hasAnyWeight ? Number(totalWeight.toFixed(3)) : null,
  };
}

function resolveMatchingCountryIds(params: {
  originCountryId?: string | null;
  destinationCountryId?: string | null;
  fallbackCountryId: string;
}): string[] {
  const explicit = [params.originCountryId, params.destinationCountryId].filter(
    (id): id is string => Boolean(id),
  );
  if (explicit.length > 0) {
    return Array.from(new Set(explicit));
  }
  return [params.fallbackCountryId];
}

@Injectable()
export class LeadsService {
  constructor(
    private readonly prisma: PrismaService,
    @Inject(EMAIL_PROVIDER) private readonly emailProvider: EmailProvider,
  ) {}

  async createLead(dto: CreateLeadDto, actorId: string) {
    const countryId = dto.countryId;
    const customerId = dto.customerId || null;
    const stateId = dto.stateId ?? null;
    const cityId = dto.cityId ?? null;
    const assignedToId = dto.assignedToId ?? null;
    const salesPersonId = dto.salesPersonId || null;
    const salesPersonName = dto.salesPersonName?.trim() || null;
    const incotermId = dto.incotermId ?? null;
    const originPortId = dto.originPortId ?? null;
    const destinationPortId = dto.destinationPortId ?? null;

    // Stage 1: Lock geography & user FOR SHARE, create Lead, claim QUEUED LeadEmailLogs
    const stage1 = await this.prisma.$transaction(async (tx) => {
      await this.lockAndValidateGeography(tx, { countryId, stateId, cityId });
      if (dto.originCountryId) {
        await this.lockAndValidateGeography(tx, {
          countryId: dto.originCountryId,
          stateId: null,
          cityId: null,
        });
      }
      if (dto.destinationCountryId) {
        await this.lockAndValidateGeography(tx, {
          countryId: dto.destinationCountryId,
          stateId: null,
          cityId: null,
        });
      }
      const originPort = originPortId
        ? await this.lockAndValidateActivePort(tx, originPortId, 'Origin Port')
        : null;
      const destinationPort = destinationPortId
        ? await this.lockAndValidateActivePort(
            tx,
            destinationPortId,
            'Destination Port',
          )
        : null;
      if (incotermId) {
        await this.lockAndValidateActiveIncoterm(tx, incotermId);
      }
      if (assignedToId) {
        await this.lockAndValidateActiveUser(tx, assignedToId);
      }
      if (salesPersonId) {
        await this.lockAndValidateActiveUser(tx, salesPersonId);
      }
      if (customerId) {
        await this.lockAndValidateActiveCustomer(tx, customerId);
      }

      const originText =
        dto.origin?.trim() ||
        (originPort ? `${originPort.code} - ${originPort.name}` : '');
      const destinationText =
        dto.destination?.trim() ||
        (destinationPort
          ? `${destinationPort.code} - ${destinationPort.name}`
          : '');

      const effectiveOriginCountryId =
        dto.originCountryId ?? originPort?.countryId ?? null;
      const effectiveDestinationCountryId =
        dto.destinationCountryId ?? destinationPort?.countryId ?? null;

      const pkgNorm = normalizePackageDimensionsPayload(dto.packageDimensions);
      const effectiveWeight =
        pkgNorm.totalWeight !== null
          ? new Prisma.Decimal(pkgNorm.totalWeight)
          : dto.weight !== undefined && dto.weight !== null
            ? new Prisma.Decimal(dto.weight)
            : null;

      const baseOps =
        dto.operationsDetails && typeof dto.operationsDetails === 'object'
          ? { ...dto.operationsDetails }
          : {};
      if (effectiveOriginCountryId) {
        baseOps.originCountryId = effectiveOriginCountryId;
      }
      if (effectiveDestinationCountryId) {
        baseOps.destinationCountryId = effectiveDestinationCountryId;
      }
      if (pkgNorm.totalCbm !== null) {
        baseOps.totalCbm = pkgNorm.totalCbm;
      }
      const hasOpsKeys = Object.keys(baseOps).length > 0;

      const created = await tx.lead.create({
        data: {
          customerId,
          customerName: dto.customerName.trim(),
          contactPerson: dto.contactPerson ?? null,
          contactEmail: dto.contactEmail ?? null,
          contactPhone: dto.contactPhone ?? null,
          origin: originText,
          destination: destinationText,
          originPortId,
          destinationPortId,
          mode: dto.mode,
          incotermId,
          cargoDescription: dto.cargoDescription ?? null,
          commodityDescription: dto.commodityDescription ?? null,
          weight: effectiveWeight,
          packageCount: dto.packageCount ?? null,
          packageDimensions:
            pkgNorm.items === undefined
              ? undefined
              : pkgNorm.items === null
                ? Prisma.JsonNull
                : (pkgNorm.items as unknown as Prisma.InputJsonValue),
          operationsDetails:
            dto.operationsDetails === null && !hasOpsKeys
              ? Prisma.JsonNull
              : hasOpsKeys
                ? (baseOps as unknown as Prisma.InputJsonValue)
                : undefined,
          notes: dto.notes ?? null,
          countryId,
          stateId,
          cityId,
          status: LeadStatus.NEW,
          assignedToId,
          salesPersonId,
          salesPersonName,
          createdById: actorId,
        },
        select: LEAD_SELECT,
      });

      await this.writeAuditLog(tx, actorId, 'LEAD_CREATED', {
        entityType: 'Lead',
        entityId: created.id,
        after: {
          customerName: created.customerName,
          origin: created.origin,
          destination: created.destination,
          mode: created.mode,
          countryId: created.countryId,
          originCountryId: effectiveOriginCountryId,
          destinationCountryId: effectiveDestinationCountryId,
          stateId: created.stateId,
          cityId: created.cityId,
          status: created.status,
        },
      });

      const matchingCountryIds = resolveMatchingCountryIds({
        originCountryId: effectiveOriginCountryId,
        destinationCountryId: effectiveDestinationCountryId,
        fallbackCountryId: countryId,
      });
      const matchedAgents = await this.findMatchingAgentsInTx(tx, {
        countryIds: matchingCountryIds,
      });

      const selectedVendorSet =
        dto.selectedVendorIds !== undefined
          ? new Set(dto.selectedVendorIds)
          : null;
      const agentsToNotify = selectedVendorSet
        ? matchedAgents.filter((a) => selectedVendorSet.has(a.vendorId))
        : matchedAgents;

      const { claims, warnings, configurationError } =
        agentsToNotify.length > 0
          ? await this.claimMatchedAgentDispatchesInTx(
              tx,
              created,
              agentsToNotify,
            )
          : { claims: [], warnings: [], configurationError: null };

      if (matchedAgents.length === 0) {
        await tx.lead.update({
          where: { id: created.id },
          data: { status: LeadStatus.NO_AGENT_MATCH },
        });
        await this.writeAuditLog(tx, actorId, 'LEAD_NO_AGENT_MATCH', {
          entityType: 'Lead',
          entityId: created.id,
          before: { status: LeadStatus.NEW },
          after: { status: LeadStatus.NO_AGENT_MATCH },
        });

        const templateVariables = this.buildTemplateVariables(created);
        const fallbackUser = await this.resolveFallbackUser(tx);
        const template = await tx.notificationTemplate.findFirst({
          where: {
            eventType: LEAD_NO_AGENT_MATCH_EVENT,
            channel: 'EMAIL',
            isActive: true,
          },
          orderBy: { updatedAt: 'desc' },
        });

        if (!fallbackUser.user) {
          return {
            leadId: created.id,
            claims,
            configurationError: fallbackUser.error,
            warnings,
          };
        } else if (!template) {
          return {
            leadId: created.id,
            claims,
            configurationError: `Missing active NotificationTemplate for ${LEAD_NO_AGENT_MATCH_EVENT}`,
            warnings,
          };
        } else {
          const fallbackEmail = fallbackUser.user.email.trim().toLowerCase();
          const log = await tx.leadEmailLog.create({
            data: {
              leadId: created.id,
              internalUserId: fallbackUser.user.id,
              notificationTemplateId: template.id,
              recipientEmail: fallbackEmail,
              deliveryStatus: NotificationDeliveryStatus.QUEUED,
            },
          });
          claims.push({
            logId: log.id,
            vendorId: null,
            internalUserId: fallbackUser.user.id,
            recipientEmail: fallbackEmail,
            subject: renderTemplateString(
              template.subjectTemplate,
              templateVariables,
            ).slice(0, 500),
            body: renderTemplateString(
              template.bodyTemplate,
              templateVariables,
            ),
          });
        }
      }

      return {
        leadId: created.id,
        claims,
        configurationError,
        warnings,
      };
    });

    // Stage 2 & 3: Send outside transaction, then update LeadEmailLog + Lead.status in TX2
    const dispatchSummary = await this.executeAndRecordDispatches(
      stage1.leadId,
      stage1.claims,
      actorId,
    );

    const lead = await this.getLeadById(stage1.leadId);
    return {
      ...lead,
      notificationDispatch: {
        ...dispatchSummary,
        configurationError: stage1.configurationError,
        warnings: stage1.warnings,
      },
    };
  }

  private formatLeadResponse<
    T extends {
      enquiry?: {
        id: string;
        enquiryNo: string;
        status: unknown;
        _count?: { quotations: number };
      } | null;
    },
  >(lead: T) {
    const quotationCount = lead.enquiry?._count?.quotations ?? 0;
    const enquiry = lead.enquiry
      ? {
          id: lead.enquiry.id,
          enquiryNo: lead.enquiry.enquiryNo,
          status: lead.enquiry.status,
        }
      : lead.enquiry;
    return {
      ...lead,
      ...(enquiry !== undefined ? { enquiry } : {}),
      hasQuotation: quotationCount > 0,
    };
  }

  private async lockLinkedEnquiryForUpdateInTx(
    tx: Prisma.TransactionClient,
    leadId: string,
  ): Promise<string | null> {
    const rows = await tx.$queryRaw<Array<{ id: string }>>`
      SELECT id
      FROM sales_enquiries
      WHERE lead_id = ${leadId}::uuid
      FOR UPDATE
    `;
    return rows[0]?.id ?? null;
  }

  private async hasLinkedQuotationInTx(
    tx: Prisma.TransactionClient,
    leadId: string,
  ): Promise<boolean> {
    const count = await tx.quotation.count({
      where: {
        enquiry: {
          leadId,
        },
      },
    });
    return count > 0;
  }

  async listLeads(query: ListLeadsQueryDto): Promise<PaginatedResult<unknown>> {
    const page = query.page ?? 1;
    const limit = query.limit ?? 50;
    const skip = (page - 1) * limit;

    const where: Prisma.LeadWhereInput = {};
    if (query.customerId !== undefined) where.customerId = query.customerId;
    if (query.status !== undefined) where.status = query.status;
    if (query.mode !== undefined) where.mode = query.mode;
    if (query.countryId !== undefined) where.countryId = query.countryId;
    if (query.stateId !== undefined) where.stateId = query.stateId;
    if (query.cityId !== undefined) where.cityId = query.cityId;
    if (query.assignedToId !== undefined) {
      where.assignedToId = query.assignedToId;
    }
    if (query.search) {
      where.OR = [
        { customerName: { contains: query.search, mode: 'insensitive' } },
        { contactPerson: { contains: query.search, mode: 'insensitive' } },
        { contactEmail: { contains: query.search, mode: 'insensitive' } },
        { origin: { contains: query.search, mode: 'insensitive' } },
        { destination: { contains: query.search, mode: 'insensitive' } },
      ];
    }

    const [data, total] = await Promise.all([
      this.prisma.lead.findMany({
        where,
        select: LEAD_SELECT,
        orderBy: [{ createdAt: 'desc' }, { id: 'asc' }],
        skip,
        take: limit,
      }),
      this.prisma.lead.count({ where }),
    ]);

    return {
      data: data.map((lead) => this.formatLeadResponse(lead)),
      meta: {
        page,
        limit,
        total,
        totalPages: total === 0 ? 0 : Math.ceil(total / limit),
      },
    };
  }

  async getLeadById(id: string) {
    const lead = await this.prisma.lead.findUnique({
      where: { id },
      select: LEAD_SELECT,
    });
    if (!lead) {
      throw new NotFoundException(`Lead ${id} not found`);
    }
    return this.formatLeadResponse(lead);
  }

  async updateLead(id: string, dto: UpdateLeadDto, actorId: string) {
    const stage1 = await this.prisma.$transaction(async (tx) => {
      const preRead = await tx.lead.findUnique({
        where: { id },
        select: {
          id: true,
          countryId: true,
          stateId: true,
          cityId: true,
          assignedToId: true,
          status: true,
          updatedAt: true,
        },
      });
      if (!preRead) {
        throw new NotFoundException(`Lead ${id} not found`);
      }

      const nextCountryId = dto.countryId ?? preRead.countryId;
      const nextStateId =
        dto.stateId !== undefined ? dto.stateId : preRead.stateId;
      const nextCityId = dto.cityId !== undefined ? dto.cityId : preRead.cityId;
      const nextAssignedToId =
        dto.assignedToId !== undefined
          ? dto.assignedToId
          : preRead.assignedToId;

      await this.lockAndValidateGeography(tx, {
        countryId: nextCountryId,
        stateId: nextStateId,
        cityId: nextCityId,
      });
      if (nextAssignedToId) {
        await this.lockAndValidateActiveUser(tx, nextAssignedToId);
      }

      const locked = await this.lockLeadForUpdate(tx, id);
      if (
        locked.country_id !== preRead.countryId ||
        locked.state_id !== preRead.stateId ||
        locked.city_id !== preRead.cityId ||
        locked.assigned_to_id !== preRead.assignedToId ||
        locked.status !== preRead.status ||
        locked.updated_at.getTime() !== preRead.updatedAt.getTime()
      ) {
        throw new ConflictException(`Lead ${id} changed concurrently`);
      }

      if (locked.status === LeadStatus.ARCHIVED) {
        throw new ConflictException(
          `Cannot update lead ${id} in terminal status ${locked.status}`,
        );
      }

      await this.lockLinkedEnquiryForUpdateInTx(tx, id);
      if (await this.hasLinkedQuotationInTx(tx, id)) {
        throw new ConflictException(
          `Cannot update lead ${id} because a quotation already exists`,
        );
      }

      const nextOriginPortId =
        dto.originPortId !== undefined
          ? dto.originPortId
          : locked.origin_port_id;
      const nextDestinationPortId =
        dto.destinationPortId !== undefined
          ? dto.destinationPortId
          : locked.destination_port_id;

      const nextOriginPort =
        nextOriginPortId !== null
          ? await this.lockAndValidateActivePort(
              tx,
              nextOriginPortId,
              'Origin Port',
            )
          : null;
      const nextDestinationPort =
        nextDestinationPortId !== null
          ? await this.lockAndValidateActivePort(
              tx,
              nextDestinationPortId,
              'Destination Port',
            )
          : null;

      if (dto.originCountryId) {
        await this.lockAndValidateGeography(tx, {
          countryId: dto.originCountryId,
          stateId: null,
          cityId: null,
        });
      }
      if (dto.destinationCountryId) {
        await this.lockAndValidateGeography(tx, {
          countryId: dto.destinationCountryId,
          stateId: null,
          cityId: null,
        });
      }

      const existingOps =
        locked.operations_details &&
        typeof locked.operations_details === 'object' &&
        !Array.isArray(locked.operations_details)
          ? (locked.operations_details as Record<string, unknown>)
          : {};
      const nextOps =
        dto.operationsDetails !== undefined
          ? dto.operationsDetails === null
            ? {}
            : { ...dto.operationsDetails }
          : { ...existingOps };

      const effectiveOriginCountryId =
        dto.originCountryId !== undefined
          ? dto.originCountryId
          : nextOriginPort?.countryId ??
            (typeof nextOps.originCountryId === 'string'
              ? nextOps.originCountryId
              : null);
      const effectiveDestinationCountryId =
        dto.destinationCountryId !== undefined
          ? dto.destinationCountryId
          : nextDestinationPort?.countryId ??
            (typeof nextOps.destinationCountryId === 'string'
              ? nextOps.destinationCountryId
              : null);

      if (effectiveOriginCountryId) {
        nextOps.originCountryId = effectiveOriginCountryId;
      } else {
        delete nextOps.originCountryId;
      }
      if (effectiveDestinationCountryId) {
        nextOps.destinationCountryId = effectiveDestinationCountryId;
      } else {
        delete nextOps.destinationCountryId;
      }

      const pkgNorm =
        dto.packageDimensions !== undefined
          ? normalizePackageDimensionsPayload(dto.packageDimensions)
          : null;
      if (pkgNorm && pkgNorm.totalCbm !== null) {
        nextOps.totalCbm = pkgNorm.totalCbm;
      }

      const nextWeightValue =
        pkgNorm && pkgNorm.totalWeight !== null
          ? new Prisma.Decimal(pkgNorm.totalWeight)
          : dto.weight !== undefined
            ? dto.weight === null
              ? null
              : new Prisma.Decimal(dto.weight)
            : locked.weight;

      const nextCustomerId =
        dto.customerId !== undefined
          ? dto.customerId || null
          : locked.customer_id;

      if (
        dto.customerId !== undefined &&
        nextCustomerId !== locked.customer_id
      ) {
        const linkedEnquiry = await tx.salesEnquiry.findUnique({
          where: { leadId: id },
          select: { id: true },
        });
        if (linkedEnquiry) {
          throw new ConflictException(
            `Cannot reassign customer on lead ${id} because it already has a linked SalesEnquiry`,
          );
        }
        if (nextCustomerId) {
          await this.lockAndValidateActiveCustomer(tx, nextCustomerId);
        }
      }

      const nextValues = {
        customerId: nextCustomerId,
        customerName:
          dto.customerName !== undefined
            ? dto.customerName.trim()
            : locked.customer_name,
        contactPerson:
          dto.contactPerson !== undefined
            ? dto.contactPerson
            : locked.contact_person,
        contactEmail:
          dto.contactEmail !== undefined
            ? dto.contactEmail
            : locked.contact_email,
        contactPhone:
          dto.contactPhone !== undefined
            ? dto.contactPhone
            : locked.contact_phone,
        origin:
          dto.origin !== undefined
            ? dto.origin.trim()
            : nextOriginPort
              ? `${nextOriginPort.code} - ${nextOriginPort.name}`
              : locked.origin,
        destination:
          dto.destination !== undefined
            ? dto.destination.trim()
            : nextDestinationPort
              ? `${nextDestinationPort.code} - ${nextDestinationPort.name}`
              : locked.destination,
        originPortId: nextOriginPortId,
        destinationPortId: nextDestinationPortId,
        mode: dto.mode !== undefined ? dto.mode : locked.mode,
        incotermId:
          dto.incotermId !== undefined ? dto.incotermId : locked.incoterm_id,
        cargoDescription:
          dto.cargoDescription !== undefined
            ? dto.cargoDescription
            : locked.cargo_description,
        commodityDescription:
          dto.commodityDescription !== undefined
            ? dto.commodityDescription
            : locked.commodity_description,
        weight: nextWeightValue,
        packageCount:
          dto.packageCount !== undefined
            ? dto.packageCount
            : locked.package_count,
        packageDimensions:
          pkgNorm !== null
            ? pkgNorm.items === null
              ? Prisma.JsonNull
              : (pkgNorm.items as unknown as Prisma.InputJsonValue)
            : locked.package_dimensions === null
              ? Prisma.JsonNull
              : (locked.package_dimensions as Prisma.InputJsonValue),
        operationsDetails:
          Object.keys(nextOps).length === 0
            ? Prisma.JsonNull
            : (nextOps as unknown as Prisma.InputJsonValue),
        notes: dto.notes !== undefined ? dto.notes : locked.notes,
        countryId: nextCountryId,
        stateId: nextStateId,
        cityId: nextCityId,
        assignedToId: nextAssignedToId,
        salesPersonId:
          dto.salesPersonId !== undefined
            ? dto.salesPersonId || null
            : locked.sales_person_id,
        salesPersonName:
          dto.salesPersonName !== undefined
            ? dto.salesPersonName?.trim() || null
            : locked.sales_person_name,
      };

      if (dto.salesPersonId) {
        await this.lockAndValidateActiveUser(tx, dto.salesPersonId);
      }

      if (
        dto.incotermId !== undefined &&
        dto.incotermId !== null &&
        dto.incotermId !== locked.incoterm_id
      ) {
        await this.lockAndValidateActiveIncoterm(tx, dto.incotermId);
      }

      const currentValues = {
        customerId: locked.customer_id,
        customerName: locked.customer_name,
        contactPerson: locked.contact_person,
        contactEmail: locked.contact_email,
        contactPhone: locked.contact_phone,
        origin: locked.origin,
        destination: locked.destination,
        originPortId: locked.origin_port_id,
        destinationPortId: locked.destination_port_id,
        mode: locked.mode,
        incotermId: locked.incoterm_id,
        cargoDescription: locked.cargo_description,
        commodityDescription: locked.commodity_description,
        weight: locked.weight,
        packageCount: locked.package_count,
        packageDimensions: locked.package_dimensions,
        operationsDetails: locked.operations_details,
        notes: locked.notes,
        countryId: locked.country_id,
        stateId: locked.state_id,
        cityId: locked.city_id,
        assignedToId: locked.assigned_to_id,
        salesPersonId: locked.sales_person_id,
        salesPersonName: locked.sales_person_name,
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
        const unchanged = await tx.lead.findUniqueOrThrow({
          where: { id },
          select: LEAD_SELECT,
        });
        return {
          lead: unchanged,
          claims: [] as ClaimedLeadDispatch[],
          warnings: [] as string[],
          configurationError: null as string | null,
        };
      }

      const updated = await tx.lead.update({
        where: { id },
        data: nextValues,
        select: LEAD_SELECT,
      });

      const linkedEnquiry = await tx.salesEnquiry.findUnique({
        where: { leadId: id },
        select: { id: true },
      });
      if (linkedEnquiry) {
        await tx.salesEnquiry.update({
          where: { id: linkedEnquiry.id },
          data: {
            customerId: updated.customerId,
            originPortId: updated.originPortId,
            destinationPortId: updated.destinationPortId,
            mode: updated.mode,
            incotermId: updated.incotermId,
            cargoDescription: updated.cargoDescription,
            commodityDescription: updated.commodityDescription,
            weight: updated.weight,
            packageCount: updated.packageCount,
            packageDimensions:
              updated.packageDimensions === null
                ? Prisma.JsonNull
                : (updated.packageDimensions as Prisma.InputJsonValue),
            assignedToId: updated.assignedToId,
          },
        });
      }

      await this.writeAuditLog(tx, actorId, 'LEAD_UPDATED', {
        entityType: 'Lead',
        entityId: updated.id,
        before: beforeDiff,
        after: afterDiff,
      });

      const shouldNotifyMatchedAgents =
        afterDiff.countryId !== undefined ||
        afterDiff.originPortId !== undefined ||
        afterDiff.destinationPortId !== undefined ||
        dto.originCountryId !== undefined ||
        dto.destinationCountryId !== undefined ||
        afterDiff.stateId !== undefined ||
        afterDiff.cityId !== undefined ||
        locked.status === LeadStatus.NEW ||
        locked.status === LeadStatus.NO_AGENT_MATCH ||
        (dto.selectedVendorIds !== undefined &&
          dto.selectedVendorIds.length > 0);

      if (!shouldNotifyMatchedAgents) {
        return {
          lead: updated,
          claims: [] as ClaimedLeadDispatch[],
          warnings: [] as string[],
          configurationError: null as string | null,
        };
      }

      const updateMatchingCountryIds = resolveMatchingCountryIds({
        originCountryId: effectiveOriginCountryId,
        destinationCountryId: effectiveDestinationCountryId,
        fallbackCountryId: updated.countryId,
      });
      const matchedAgents = await this.findMatchingAgentsInTx(tx, {
        countryIds: updateMatchingCountryIds,
      });

      const selectedVendorSet =
        dto.selectedVendorIds !== undefined
          ? new Set(dto.selectedVendorIds)
          : null;
      const agentsToNotify = selectedVendorSet
        ? matchedAgents.filter((a) => selectedVendorSet.has(a.vendorId))
        : matchedAgents;

      if (agentsToNotify.length === 0) {
        return {
          lead: updated,
          claims: [] as ClaimedLeadDispatch[],
          warnings: [] as string[],
          configurationError: null as string | null,
        };
      }

      const existingLogs = await tx.leadEmailLog.findMany({
        where: { leadId: updated.id, vendorId: { not: null } },
        select: { vendorId: true, recipientEmail: true },
      });
      const alreadyNotified = new Set(
        existingLogs.map(
          (l) => `${l.vendorId}:${l.recipientEmail.trim().toLowerCase()}`,
        ),
      );

      const dispatchPlan = await this.claimMatchedAgentDispatchesInTx(
        tx,
        updated,
        agentsToNotify,
        alreadyNotified,
      );

      return {
        lead: updated,
        ...dispatchPlan,
      };
    });

    if (stage1.claims.length === 0) {
      return this.formatLeadResponse(stage1.lead);
    }

    const dispatchSummary = await this.executeAndRecordDispatches(
      stage1.lead.id,
      stage1.claims,
      actorId,
    );
    const refreshed = await this.getLeadById(stage1.lead.id);
    return {
      ...refreshed,
      notificationDispatch: {
        ...dispatchSummary,
        configurationError: stage1.configurationError,
        warnings: stage1.warnings,
      },
    };
  }

  async assignLead(id: string, dto: AssignLeadDto, actorId: string) {
    return this.prisma.$transaction(async (tx) => {
      if (dto.assignedToId !== null) {
        await this.lockAndValidateActiveUser(tx, dto.assignedToId);
      }

      const locked = await this.lockLeadForUpdate(tx, id);
      if (locked.status === LeadStatus.ARCHIVED) {
        throw new ConflictException(
          `Cannot assign lead ${id} in terminal status ${locked.status}`,
        );
      }
      await this.lockLinkedEnquiryForUpdateInTx(tx, id);
      if (await this.hasLinkedQuotationInTx(tx, id)) {
        throw new ConflictException(
          `Cannot assign lead ${id} because a quotation already exists`,
        );
      }

      if (locked.assigned_to_id === dto.assignedToId) {
        const unchanged = await tx.lead.findUniqueOrThrow({
          where: { id },
          select: LEAD_SELECT,
        });
        return this.formatLeadResponse(unchanged);
      }

      const updated = await tx.lead.update({
        where: { id },
        data: { assignedToId: dto.assignedToId },
        select: LEAD_SELECT,
      });

      const linkedEnquiry = await tx.salesEnquiry.findUnique({
        where: { leadId: id },
        select: { id: true },
      });
      if (linkedEnquiry) {
        await tx.salesEnquiry.update({
          where: { id: linkedEnquiry.id },
          data: { assignedToId: updated.assignedToId },
        });
      }

      await this.writeAuditLog(tx, actorId, 'LEAD_ASSIGNED', {
        entityType: 'Lead',
        entityId: updated.id,
        before: { assignedToId: locked.assigned_to_id },
        after: { assignedToId: updated.assignedToId },
      });

      return this.formatLeadResponse(updated);
    });
  }

  async archiveLead(id: string, actorId: string) {
    return this.prisma.$transaction(async (tx) => {
      const locked = await this.lockLeadForUpdate(tx, id);
      if (locked.status === LeadStatus.ARCHIVED) {
        throw new ConflictException(`Lead ${id} is already archived`);
      }
      await this.lockLinkedEnquiryForUpdateInTx(tx, id);
      if (await this.hasLinkedQuotationInTx(tx, id)) {
        throw new ConflictException(
          `Cannot archive lead ${id} because a quotation already exists`,
        );
      }

      const archived = await tx.lead.update({
        where: { id },
        data: { status: LeadStatus.ARCHIVED },
        select: LEAD_SELECT,
      });

      await this.writeAuditLog(tx, actorId, 'LEAD_ARCHIVED', {
        entityType: 'Lead',
        entityId: archived.id,
        before: { status: locked.status },
        after: { status: LeadStatus.ARCHIVED },
      });

      return this.formatLeadResponse(archived);
    });
  }

  async getMatchingAgents(leadId: string): Promise<MatchedAgentResult[]> {
    const lead = await this.prisma.lead.findUnique({
      where: { id: leadId },
      select: {
        id: true,
        countryId: true,
        originPort: { select: { countryId: true } },
        destinationPort: { select: { countryId: true } },
        operationsDetails: true,
      },
    });
    if (!lead) {
      throw new NotFoundException(`Lead ${leadId} not found`);
    }

    const ops =
      lead.operationsDetails &&
      typeof lead.operationsDetails === 'object' &&
      !Array.isArray(lead.operationsDetails)
        ? (lead.operationsDetails as Record<string, unknown>)
        : {};
    const originCountryId =
      lead.originPort?.countryId ??
      (typeof ops.originCountryId === 'string' ? ops.originCountryId : null);
    const destinationCountryId =
      lead.destinationPort?.countryId ??
      (typeof ops.destinationCountryId === 'string'
        ? ops.destinationCountryId
        : null);

    return this.findMatchingAgentsInTx(this.prisma, {
      countryIds: resolveMatchingCountryIds({
        originCountryId,
        destinationCountryId,
        fallbackCountryId: lead.countryId,
      }),
    });
  }

  async listEmailLogs(leadId: string) {
    const lead = await this.prisma.lead.findUnique({
      where: { id: leadId },
      select: { id: true },
    });
    if (!lead) {
      throw new NotFoundException(`Lead ${leadId} not found`);
    }

    const logs = await this.prisma.leadEmailLog.findMany({
      where: { leadId },
      orderBy: [{ createdAt: 'asc' }, { id: 'asc' }],
      include: {
        vendor: { select: { id: true, code: true, name: true, isActive: true } },
        internalUser: { select: { id: true, name: true, email: true } },
        notificationTemplate: { select: { id: true, code: true, eventType: true } },
      },
    });

    const staleCutoff = new Date(Date.now() - STALE_QUEUED_THRESHOLD_MS);
    const staleQueuedLogIds = logs
      .filter(
        (l) =>
          l.deliveryStatus === NotificationDeliveryStatus.QUEUED &&
          l.createdAt <= staleCutoff,
      )
      .map((l) => l.id);

    return {
      data: logs,
      staleQueuedLogIds,
    };
  }

  async retryEmailLog(leadId: string, logId: string, actorId: string) {
    // Stage 1: Lock Lead FOR UPDATE, validate FAILED status, insert new QUEUED log
    const claim = await this.prisma.$transaction(async (tx) => {
      const lead = await this.lockLeadForUpdate(tx, leadId);
      if (
        lead.status === LeadStatus.CONVERTED ||
        lead.status === LeadStatus.ARCHIVED
      ) {
        throw new ConflictException(
          `Cannot retry email log for lead ${leadId} in terminal status ${lead.status}`,
        );
      }

      const prevLog = await tx.leadEmailLog.findFirst({
        where: { id: logId, leadId },
      });
      if (!prevLog) {
        throw new NotFoundException(
          `LeadEmailLog ${logId} not found for lead ${leadId}`,
        );
      }
      if (prevLog.deliveryStatus === NotificationDeliveryStatus.QUEUED) {
        throw new ConflictException(
          `LeadEmailLog ${logId} is QUEUED and may have an in-flight or ambiguous SMTP dispatch; manual inspection required`,
        );
      }
      if (prevLog.deliveryStatus !== NotificationDeliveryStatus.FAILED) {
        throw new ConflictException(
          `Only FAILED LeadEmailLog records can be retried (current status: ${prevLog.deliveryStatus})`,
        );
      }

      const existingActiveClaim = await tx.leadEmailLog.findFirst({
        where: {
          id: { not: prevLog.id },
          leadId,
          vendorId: prevLog.vendorId,
          internalUserId: prevLog.internalUserId,
          recipientEmail: prevLog.recipientEmail,
          deliveryStatus: {
            in: [
              NotificationDeliveryStatus.QUEUED,
              NotificationDeliveryStatus.ACCEPTED_BY_SMTP,
            ],
          },
        },
        select: { id: true, deliveryStatus: true },
      });
      if (existingActiveClaim) {
        throw new ConflictException(
          `A ${existingActiveClaim.deliveryStatus} LeadEmailLog (${existingActiveClaim.id}) already exists for this recipient`,
        );
      }

      const eventType = prevLog.vendorId
        ? LEAD_AGENT_NOTIFICATION_EVENT
        : LEAD_NO_AGENT_MATCH_EVENT;
      const template = prevLog.notificationTemplateId
        ? await tx.notificationTemplate.findFirst({
            where: { id: prevLog.notificationTemplateId, isActive: true },
          })
        : await tx.notificationTemplate.findFirst({
            where: { eventType, channel: 'EMAIL', isActive: true },
            orderBy: { updatedAt: 'desc' },
          });

      if (!template) {
        throw new UnprocessableEntityException(
          `Active NotificationTemplate for ${eventType} is required to retry`,
        );
      }

      const newLog = await tx.leadEmailLog.create({
        data: {
          leadId,
          vendorId: prevLog.vendorId,
          internalUserId: prevLog.internalUserId,
          notificationTemplateId: template.id,
          recipientEmail: prevLog.recipientEmail,
          deliveryStatus: NotificationDeliveryStatus.QUEUED,
        },
      });

      await this.writeAuditLog(tx, actorId, 'LEAD_EMAIL_RETRY_QUEUED', {
        entityType: 'LeadEmailLog',
        entityId: newLog.id,
        leadId,
        retriedFromLogId: prevLog.id,
        recipientEmail: newLog.recipientEmail,
      });

      const vars = this.buildTemplateVariables(
        {
          id: lead.id,
          customerName: lead.customer_name,
          contactPerson: lead.contact_person,
          contactEmail: lead.contact_email,
          contactPhone: lead.contact_phone,
          origin: lead.origin,
          destination: lead.destination,
          mode: lead.mode,
          cargoDescription: lead.cargo_description,
          commodityDescription: lead.commodity_description,
          weight: lead.weight,
          packageCount: lead.package_count,
          packageDimensions: lead.package_dimensions,
          notes: lead.notes,
        },
        { includeContactDetails: !prevLog.vendorId },
      );

      const rawBody = renderTemplateString(template.bodyTemplate, vars);
      const opsBlock = prevLog.vendorId
        ? this.formatOperationsDetailsForEmail(lead.operations_details)
        : '';

      return {
        logId: newLog.id,
        vendorId: newLog.vendorId,
        internalUserId: newLog.internalUserId,
        recipientEmail: newLog.recipientEmail,
        subject: renderTemplateString(template.subjectTemplate, vars).slice(
          0,
          500,
        ),
        body: prevLog.vendorId
          ? this.insertOpsBlockBeforeClosing(
              this.stripEmptyContactParens(rawBody),
              opsBlock,
            )
          : rawBody,
      } satisfies ClaimedLeadDispatch;
    });

    await this.executeAndRecordDispatches(leadId, [claim], actorId);

    return this.prisma.leadEmailLog.findUniqueOrThrow({
      where: { id: claim.logId },
    });
  }

  async convertToEnquiry(id: string, dto: ConvertLeadDto, actorId: string) {
    const enquiryNo = dto.enquiryNo.trim().toUpperCase();

    try {
      return await this.prisma.$transaction(async (tx) => {
        if (dto.customerId) {
          await this.lockAndValidateActiveCustomer(tx, dto.customerId);
        }

        const portIds = Array.from(
          new Set(
            [dto.originPortId, dto.destinationPortId].filter(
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

        if (dto.incotermId) {
          const inco = await tx.$queryRaw<LockedActiveRow[]>`
            SELECT id, is_active FROM incoterms WHERE id = ${dto.incotermId}::uuid FOR SHARE
          `;
          if (inco.length === 0) {
            throw new NotFoundException(`Incoterm ${dto.incotermId} not found`);
          }
          if (!inco[0].is_active) {
            throw new UnprocessableEntityException(
              `Incoterm ${dto.incotermId} is inactive`,
            );
          }
        }

        if (dto.assignedToId) {
          await this.lockAndValidateActiveUser(tx, dto.assignedToId);
        }

        const lead = await this.lockLeadForUpdate(tx, id);
        if (
          lead.customer_id &&
          dto.customerId &&
          dto.customerId !== lead.customer_id
        ) {
          throw new ConflictException(
            `Lead ${id} is linked to customer ${lead.customer_id} and cannot be converted with customer ${dto.customerId}`,
          );
        }
        if (lead.status === LeadStatus.ARCHIVED) {
          throw new ConflictException(
            `Cannot convert archived lead ${id}`,
          );
        }

        const existingEnquiry = await tx.salesEnquiry.findUnique({
          where: { leadId: id },
        });
        if (existingEnquiry) {
          if (lead.status !== LeadStatus.CONVERTED) {
            await tx.lead.update({
              where: { id },
              data: { status: LeadStatus.CONVERTED },
            });
          }
          return existingEnquiry;
        }

        if (lead.status === LeadStatus.CONVERTED) {
          throw new ConflictException(`Lead ${id} is already converted`);
        }

        const duplicateNo = await tx.salesEnquiry.findUnique({
          where: { enquiryNo },
          select: { id: true },
        });
        if (duplicateNo) {
          throw new ConflictException(
            `SalesEnquiry with enquiryNo ${enquiryNo} already exists`,
          );
        }

        const enquiry = await tx.salesEnquiry.create({
          data: {
            enquiryNo,
            leadId: id,
            customerId: lead.customer_id ?? dto.customerId ?? null,
            originPortId: dto.originPortId ?? lead.origin_port_id ?? null,
            destinationPortId:
              dto.destinationPortId ?? lead.destination_port_id ?? null,
            mode: lead.mode,
            incotermId: dto.incotermId ?? lead.incoterm_id ?? null,
            cargoDescription: lead.cargo_description,
            commodityDescription: lead.commodity_description,
            weight: lead.weight,
            packageCount: lead.package_count,
            packageDimensions:
              lead.package_dimensions === null
                ? Prisma.JsonNull
                : (lead.package_dimensions as Prisma.InputJsonValue),
            assignedToId: dto.assignedToId ?? lead.assigned_to_id,
            createdById: actorId,
          },
        });

        await tx.lead.update({
          where: { id },
          data: { status: LeadStatus.CONVERTED },
        });

        await this.writeAuditLog(tx, actorId, 'LEAD_CONVERTED', {
          entityType: 'Lead',
          entityId: id,
          before: { status: lead.status },
          after: {
            status: LeadStatus.CONVERTED,
            salesEnquiryId: enquiry.id,
            enquiryNo: enquiry.enquiryNo,
          },
        });

        return enquiry;
      });
    } catch (error) {
      if (
        error instanceof Prisma.PrismaClientKnownRequestError &&
        error.code === 'P2002'
      ) {
        const existingEnquiry = await this.prisma.salesEnquiry.findUnique({
          where: { leadId: id },
        });
        if (existingEnquiry) {
          const currentLead = await this.prisma.lead.findUnique({
            where: { id },
            select: { status: true, customerId: true },
          });
          if (currentLead?.status === LeadStatus.ARCHIVED) {
            throw new ConflictException(`Cannot convert archived lead ${id}`);
          }
          if (
            currentLead?.customerId &&
            dto.customerId &&
            dto.customerId !== currentLead.customerId
          ) {
            throw new ConflictException(
              `Lead ${id} is linked to customer ${currentLead.customerId} and cannot be converted with customer ${dto.customerId}`,
            );
          }
          return existingEnquiry;
        }
        throw new ConflictException(
          `Lead ${id} or enquiryNo ${enquiryNo} conflicts with an existing SalesEnquiry`,
        );
      }
      throw error;
    }
  }

  private async claimMatchedAgentDispatchesInTx(
    tx: Prisma.TransactionClient,
    lead: {
      id: string;
      customerName: string;
      contactPerson: string | null;
      contactEmail: string | null;
      contactPhone: string | null;
      origin: string;
      destination: string;
      mode: TransportMode;
      incoterm?: { code: string; name: string } | null;
      cargoDescription: string | null;
      commodityDescription?: string | null;
      weight?: Prisma.Decimal | number | string | null;
      packageCount?: number | null;
      packageDimensions?: unknown;
      operationsDetails?: unknown;
      country?: { name: string } | null;
      state?: { name: string } | null;
      notes: string | null;
    },
    matchedAgents: MatchedAgentResult[],
    excludePairs?: Set<string>,
  ) {
    const templateVariables = this.buildTemplateVariables(lead, {
      includeContactDetails: false,
    });
    const opsBlock = this.formatOperationsDetailsForEmail(
      lead.operationsDetails,
    );
    const claims: ClaimedLeadDispatch[] = [];
    const warnings: string[] = [];
    let configurationError: string | null = null;

    const template = await tx.notificationTemplate.findFirst({
      where: {
        eventType: LEAD_AGENT_NOTIFICATION_EVENT,
        channel: 'EMAIL',
        isActive: true,
      },
      orderBy: { updatedAt: 'desc' },
    });

    if (!template) {
      configurationError = `Missing active NotificationTemplate for ${LEAD_AGENT_NOTIFICATION_EVENT}`;
      return { claims, warnings, configurationError };
    }

    for (const agent of matchedAgents) {
      if (agent.emails.length === 0) {
        warnings.push(
          `Matched vendor/agent ${agent.code} (${agent.vendorId}) has no active email address`,
        );
        continue;
      }
      for (const email of agent.emails) {
        if (!isValidEmailAddress(email)) {
          warnings.push(
            `Matched vendor/agent ${agent.code} has invalid email address`,
          );
          continue;
        }
        const pairKey = `${agent.vendorId}:${email.trim().toLowerCase()}`;
        if (excludePairs?.has(pairKey)) {
          continue;
        }
        const log = await tx.leadEmailLog.create({
          data: {
            leadId: lead.id,
            vendorId: agent.vendorId,
            notificationTemplateId: template.id,
            recipientEmail: email,
            deliveryStatus: NotificationDeliveryStatus.QUEUED,
          },
        });
        claims.push({
          logId: log.id,
          vendorId: agent.vendorId,
          internalUserId: null,
          recipientEmail: email,
          subject: renderTemplateString(
            template.subjectTemplate,
            templateVariables,
          ).slice(0, 500),
          body: this.insertOpsBlockBeforeClosing(
            this.stripEmptyContactParens(
              renderTemplateString(template.bodyTemplate, templateVariables),
            ),
            opsBlock,
          ),
        });
      }
    }

    return { claims, warnings, configurationError };
  }

  private async executeAndRecordDispatches(
    leadId: string,
    claims: ClaimedLeadDispatch[],
    actorId: string,
  ) {
    if (claims.length === 0) {
      return { attempted: 0, acceptedBySmtp: 0, failed: 0, disabled: 0 };
    }

    // Stage 2: Call EMAIL_PROVIDER outside any DB transaction / row lock
    const results: Array<{
      claim: ClaimedLeadDispatch;
      status: 'ACCEPTED_BY_SMTP' | 'FAILED' | 'DISABLED';
      errorMessage?: string;
    }> = [];

    for (const claim of claims) {
      try {
        const res = await this.emailProvider.sendEmail({
          to: claim.recipientEmail,
          subject: claim.subject,
          body: claim.body,
          idempotencyKey: `lead-email-${claim.logId}`,
        });
        results.push({
          claim,
          status: res.status,
          errorMessage: res.errorMessage,
        });
      } catch (err) {
        results.push({
          claim,
          status: 'FAILED',
          errorMessage: err instanceof Error ? err.message : String(err),
        });
      }
    }

    // Stage 3: Short TX2 to record outcomes & update Lead.status if applicable
    let acceptedBySmtp = 0;
    let failed = 0;
    let disabled = 0;

    await this.prisma.$transaction(async (tx) => {
      const lockedLead = await this.lockLeadForUpdate(tx, leadId);
      let anyAgentAccepted = false;

      for (const item of results) {
        if (item.status === 'ACCEPTED_BY_SMTP') {
          acceptedBySmtp += 1;
          if (item.claim.vendorId) {
            anyAgentAccepted = true;
          }
          await tx.leadEmailLog.update({
            where: { id: item.claim.logId },
            data: {
              deliveryStatus: NotificationDeliveryStatus.ACCEPTED_BY_SMTP,
              sentAt: new Date(),
              errorMessage: null,
            },
          });
        } else {
          if (item.status === 'DISABLED') {
            disabled += 1;
          } else {
            failed += 1;
          }
          await tx.leadEmailLog.update({
            where: { id: item.claim.logId },
            data: {
              deliveryStatus: NotificationDeliveryStatus.FAILED,
              sentAt: null,
              errorMessage:
                item.errorMessage ??
                (item.status === 'DISABLED'
                  ? 'Email delivery disabled in development provider'
                  : 'Email dispatch failed'),
            },
          });
        }
      }

      if (
        (lockedLead.status === LeadStatus.NEW ||
          lockedLead.status === LeadStatus.NO_AGENT_MATCH) &&
        anyAgentAccepted
      ) {
        await tx.lead.update({
          where: { id: leadId },
          data: { status: LeadStatus.NOTIFIED },
        });
        await this.writeAuditLog(tx, actorId, 'LEAD_NOTIFIED', {
          entityType: 'Lead',
          entityId: leadId,
          before: { status: lockedLead.status },
          after: { status: LeadStatus.NOTIFIED },
        });
      }
    });

    return {
      attempted: claims.length,
      acceptedBySmtp,
      failed,
      disabled,
    };
  }

  private async findMatchingAgentsInTx(
    db: Prisma.TransactionClient | PrismaService,
    location: { countryIds?: string[]; countryId?: string },
  ): Promise<MatchedAgentResult[]> {
    const countryIds = Array.from(
      new Set(
        location.countryIds && location.countryIds.length > 0
          ? location.countryIds
          : location.countryId
            ? [location.countryId]
            : [],
      ),
    );

    const coverageOr: Prisma.VendorCoverageWhereInput[] = [
      { allCountries: true },
      ...(countryIds.length > 0 ? [{ countryId: { in: countryIds } }] : []),
    ];

    const vendors = await db.vendor.findMany({
      where: {
        isActive: true,
        OR: [
          ...(countryIds.length > 0 ? [{ countryId: { in: countryIds } }] : []),
          {
            coverages: {
              some: {
                isActive: true,
                OR: coverageOr,
              },
            },
          },
        ],
      },
      orderBy: [{ name: 'asc' }, { code: 'asc' }, { id: 'asc' }],
      select: {
        id: true,
        code: true,
        name: true,
        companyName: true,
        email: true,
        emails: {
          where: { isActive: true },
          orderBy: [{ isPrimary: 'desc' }, { email: 'asc' }, { id: 'asc' }],
          select: { email: true },
        },
        coverages: {
          where: { isActive: true, OR: coverageOr },
          select: {
            id: true,
            allCountries: true,
            countryId: true,
            stateId: true,
            cityId: true,
          },
        },
      },
    });

    return vendors.map((vendor) => {
      const seenEmails = new Set<string>();
      const uniqueEmails: string[] = [];
      for (const row of vendor.emails) {
        const norm = row.email.trim().toLowerCase();
        if (norm && !seenEmails.has(norm)) {
          seenEmails.add(norm);
          uniqueEmails.push(norm);
        }
      }
      if (vendor.email) {
        const norm = vendor.email.trim().toLowerCase();
        if (norm && !seenEmails.has(norm)) {
          seenEmails.add(norm);
          uniqueEmails.push(norm);
        }
      }
      return {
        vendorId: vendor.id,
        agentId: vendor.id,
        code: vendor.code,
        name: vendor.name,
        companyName: vendor.companyName,
        emails: uniqueEmails,
        matchedCoverages: vendor.coverages,
      };
    });
  }

  private async resolveFallbackUser(tx: Prisma.TransactionClient): Promise<{
    user: { id: string; email: string } | null;
    error: string | null;
  }> {
    const setting = await tx.systemSetting.findUnique({
      where: { key: LEAD_FALLBACK_USER_SETTING_KEY },
      select: { valueJson: true },
    });
    if (!setting) {
      return {
        user: null,
        error: `Missing SystemSetting ${LEAD_FALLBACK_USER_SETTING_KEY} for internal fallback alert`,
      };
    }

    const raw = setting.valueJson;
    const candidateUserId =
      typeof raw === 'string'
        ? raw.trim()
        : raw &&
            typeof raw === 'object' &&
            !Array.isArray(raw) &&
            typeof (raw as Record<string, unknown>).userId === 'string'
          ? String((raw as Record<string, unknown>).userId).trim()
          : null;

    if (!candidateUserId) {
      return {
        user: null,
        error: `Invalid SystemSetting ${LEAD_FALLBACK_USER_SETTING_KEY} value`,
      };
    }

    const user = await tx.user.findUnique({
      where: { id: candidateUserId },
      select: { id: true, email: true, isActive: true },
    });
    if (!user || !user.isActive || !isValidEmailAddress(user.email)) {
      return {
        user: null,
        error: `Configured fallback alert user ${candidateUserId} is missing, inactive, or lacks a valid email`,
      };
    }

    return { user: { id: user.id, email: user.email }, error: null };
  }

  private formatPackageDimensions(raw: unknown): string {
    if (!Array.isArray(raw) || raw.length === 0) {
      return 'N/A';
    }
    const formatted = raw
      .map((item, idx) => {
        if (!item || typeof item !== 'object') return null;
        const pkg = item as Record<string, unknown>;
        const l = pkg.length ?? pkg.l ?? '';
        const w = pkg.width ?? pkg.w ?? '';
        const h = pkg.height ?? pkg.h ?? '';
        const unit = typeof pkg.unit === 'string' && pkg.unit ? pkg.unit : 'cm';
        return `Pkg #${idx + 1}: ${l} x ${w} x ${h} ${unit}`;
      })
      .filter((v): v is string => Boolean(v));
    return formatted.length > 0 ? formatted.join('; ') : 'N/A';
  }

  private stripEmptyContactParens(body: string): string {
    return body.replace(/\s*\(\s*\/\s*\)/g, '').replace(/\s*\(\s*\)/g, '');
  }

  private formatOperationsDetailsForEmail(raw: unknown): string {
    if (!raw || typeof raw !== 'object' || Array.isArray(raw)) {
      return '';
    }
    const obj = raw as Record<string, unknown>;
    const labels: Array<[string, string]> = [
      ['carrierName', 'Carrier'],
      ['carrierBookingReference', 'Booking / BL / AWB No'],
      ['currencyCode', 'Currency'],
      ['vesselFlightNo', 'Vessel / Airline / Flight No'],
      ['voyage', 'Voyage / Trip No'],
      ['etd', 'ETD'],
      ['eta', 'ETA'],
      ['bookingStatus', 'Booking Status'],
      ['tradeDirection', 'Trade Direction'],
      ['loadType', 'Load Type'],
      ['fileNumber', 'File Number'],
      ['mrnNo', 'MRN No'],
      ['freightTerm', 'Freight Term'],
      ['notifyParty', 'Notify Party'],
      ['billOfEntryNo', 'Bill of Entry No'],
      ['transporterName', 'Transporter Name'],
      ['vehicleNumber', 'Vehicle Number'],
      ['driverName', 'Driver Name'],
      ['driverContactNumber', 'Driver Phone'],
      ['containerNumber', 'Container Number'],
      ['containerTypeLabel', 'Container Type'],
      ['sealNumber', 'Seal Number'],
      ['pickupDateTime', 'Pickup Date/Time'],
      ['stuffingDateTime', 'Stuffing Date/Time'],
      ['transportCompletionDateTime', 'Delivered Date/Time'],
    ];
    const lines: string[] = [];
    for (const [key, label] of labels) {
      const val = obj[key];
      if (typeof val === 'string' && val.trim()) {
        lines.push(`${label}: ${val.trim()}`);
      }
    }
    const bl = obj.blAwbDetails;
    if (bl && typeof bl === 'object' && !Array.isArray(bl)) {
      const blObj = bl as Record<string, unknown>;
      const blLabels: Array<[string, string]> = [
        ['mawbNo', 'MAWB No'],
        ['dvCarriage', 'D.V. Carriage'],
        ['dvCustoms', 'D.V. Customs'],
        ['totalPackages', 'Total Packages (AWB)'],
        ['handlingInfo', 'Handling Info'],
        ['accountingInfo', 'Accounting Info'],
        ['shippingInfo', 'Shipping Info'],
        ['mblNo', 'MBL No'],
        ['blType', 'BL Type'],
        ['doType', 'DO Type'],
        ['boardStatus', 'Board Status'],
      ];
      for (const [key, label] of blLabels) {
        const val = blObj[key];
        if (typeof val === 'string' && val.trim()) {
          lines.push(`${label}: ${val.trim()}`);
        }
      }
    }
    if (lines.length === 0) return '';
    return `\n\n--- Operational & Transport Details ---\n${lines.join('\n')}`;
  }

  private insertOpsBlockBeforeClosing(body: string, opsBlock: string): string {
    if (!opsBlock) return body;
    const match = body.match(
      /(?:\r?\n)*(Please review and revert[^\r\n]*|Best regards,)/i,
    );
    if (!match || match.index === undefined) {
      return `${body}${opsBlock}`;
    }
    const before = body.slice(0, match.index).replace(/\s+$/, '');
    const after = body.slice(match.index).replace(/^\s+/, '');
    return `${before}${opsBlock}\n\n${after}`;
  }

  private buildTemplateVariables(
    lead: {
      id: string;
      customerName: string;
      contactPerson: string | null;
      contactEmail: string | null;
      contactPhone: string | null;
      origin: string;
      destination: string;
      mode: TransportMode;
      incoterm?: { code: string; name: string } | null;
      cargoDescription: string | null;
      commodityDescription?: string | null;
      weight?: Prisma.Decimal | number | string | null;
      packageCount?: number | null;
      packageDimensions?: unknown;
      operationsDetails?: unknown;
      country?: { name: string } | null;
      state?: { name: string } | null;
      notes: string | null;
    },
    options?: { includeContactDetails?: boolean },
  ): Record<string, string> {
    const includeContactDetails = options?.includeContactDetails ?? true;
    const territoryParts = [lead.country?.name, lead.state?.name].filter(
      (part): part is string => Boolean(part && part.trim()),
    );
    const weightText =
      lead.weight !== null && lead.weight !== undefined && String(lead.weight) !== ''
        ? `${String(lead.weight)} kg`
        : 'N/A';

    return {
      leadId: lead.id,
      customerName: lead.customerName,
      contactPerson: lead.contactPerson ?? '',
      contactEmail: includeContactDetails ? (lead.contactEmail ?? '') : '',
      contactPhone: includeContactDetails ? (lead.contactPhone ?? '') : '',
      origin: lead.origin,
      destination: lead.destination,
      matchingTerritory: territoryParts.length > 0 ? territoryParts.join(', ') : 'N/A',
      mode: lead.mode,
      incoterm: lead.incoterm
        ? `${lead.incoterm.code} - ${lead.incoterm.name}`
        : 'N/A',
      cargoDescription: lead.cargoDescription ?? 'N/A',
      commodityDescription: lead.commodityDescription ?? 'N/A',
      weight: weightText,
      packageCount:
        lead.packageCount !== null && lead.packageCount !== undefined
          ? String(lead.packageCount)
          : 'N/A',
      packageDimensions: this.formatPackageDimensions(lead.packageDimensions),
      notes: lead.notes ?? 'N/A',
    };
  }

  private async lockLeadForUpdate(
    tx: Prisma.TransactionClient,
    id: string,
  ): Promise<LockedLeadRow> {
    const rows = await tx.$queryRaw<LockedLeadRow[]>`
      SELECT
        id,
        customer_id,
        customer_name,
        contact_person,
        contact_email,
        contact_phone,
        origin,
        destination,
        origin_port_id,
        destination_port_id,
        mode,
        incoterm_id,
        cargo_description,
        commodity_description,
        weight,
        package_count,
        package_dimensions,
        operations_details,
        notes,
        country_id,
        state_id,
        city_id,
        status,
        assigned_to_id,
        sales_person_id,
        sales_person_name,
        updated_at
      FROM leads
      WHERE id = ${id}::uuid
      FOR UPDATE
    `;
    const locked = rows[0];
    if (!locked) {
      throw new NotFoundException(`Lead ${id} not found`);
    }
    return locked;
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

  private async lockAndValidateActivePort(
    tx: Prisma.TransactionClient,
    portId: string,
    label: string,
  ): Promise<{ id: string; code: string; name: string; countryId: string }> {
    const rows = await tx.$queryRaw<
      Array<{
        id: string;
        code: string;
        name: string;
        country_id: string;
        is_active: boolean;
      }>
    >`
      SELECT id, code, name, country_id, is_active FROM ports WHERE id = ${portId}::uuid FOR SHARE
    `;
    const row = rows[0];
    if (!row) {
      throw new NotFoundException(`${label} ${portId} not found`);
    }
    if (!row.is_active) {
      throw new UnprocessableEntityException(`${label} ${portId} is inactive`);
    }
    return {
      id: row.id,
      code: row.code,
      name: row.name,
      countryId: row.country_id,
    };
  }

  private async lockAndValidateActiveIncoterm(
    tx: Prisma.TransactionClient,
    incotermId: string,
  ) {
    const rows = await tx.$queryRaw<LockedActiveRow[]>`
      SELECT id, is_active FROM incoterms WHERE id = ${incotermId}::uuid FOR SHARE
    `;
    const row = rows[0];
    if (!row) {
      throw new NotFoundException(`Incoterm ${incotermId} not found`);
    }
    if (!row.is_active) {
      throw new UnprocessableEntityException(
        `Incoterm ${incotermId} is inactive`,
      );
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

  private async lockAndValidateActiveCustomer(
    tx: Prisma.TransactionClient,
    customerId: string,
  ) {
    const rows = await tx.$queryRaw<LockedActiveRow[]>`
      SELECT id, is_active FROM customers WHERE id = ${customerId}::uuid FOR SHARE
    `;
    const customer = rows[0];
    if (!customer) {
      throw new NotFoundException(`Customer ${customerId} not found`);
    }
    if (!customer.is_active) {
      throw new UnprocessableEntityException(
        `Customer ${customerId} is inactive`,
      );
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
        module: 'LEADS',
        action,
        description: JSON.stringify(details),
      },
    });
  }
}
