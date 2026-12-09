import {
  BadRequestException,
  ConflictException,
  Inject,
  Injectable,
  NotFoundException,
  UnprocessableEntityException,
} from '@nestjs/common';
import {
  EnquiryStatus,
  NotificationChannel,
  NotificationDeliveryStatus,
  Prisma,
  RateRequestStatus,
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
import type { CreateRateRequestDto } from './dto/create-rate-request.dto.js';
import type { ListRateRequestsQueryDto } from './dto/list-rate-requests-query.dto.js';
import type { RateRequestActionReasonDto } from './dto/rate-request-action-reason.dto.js';
import type { RateRequestItemInputDto } from './dto/rate-request-item-input.dto.js';
import type { RateRequestRecipientInputDto } from './dto/rate-request-recipient-input.dto.js';
import type { UpdateRateRequestDto } from './dto/update-rate-request.dto.js';

export const RATE_REQUEST_SEND_EVENT = 'RATE_REQUEST_SEND';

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

interface LockedVendorRow {
  id: string;
  is_active: boolean;
  email: string | null;
}

interface LockedAgentEmailRow {
  id: string;
  email: string;
  is_active: boolean;
}

interface LockedEnquiryStatusRow {
  id: string;
  status: EnquiryStatus;
  enquiry_no: string;
}

interface LockedRateRequestRow {
  id: string;
  request_no: string;
  enquiry_id: string;
  origin_port_id: string | null;
  destination_port_id: string | null;
  mode: TransportMode;
  due_by: Date | null;
  notes: string | null;
  status: RateRequestStatus;
}

interface ClaimedRateRequestDispatch {
  logId: string;
  recipientId: string;
  recipientEmail: string;
  subject: string;
  body: string;
}

const RATE_REQUEST_LIST_SELECT = {
  id: true,
  requestNo: true,
  enquiryId: true,
  originPortId: true,
  destinationPortId: true,
  mode: true,
  dueBy: true,
  notes: true,
  status: true,
  createdById: true,
  createdAt: true,
  updatedAt: true,
  enquiry: {
    select: {
      id: true,
      enquiryNo: true,
      mode: true,
      status: true,
      customer: {
        select: { id: true, code: true, name: true },
      },
    },
  },
  originPort: {
    select: { id: true, code: true, name: true, portType: true },
  },
  destinationPort: {
    select: { id: true, code: true, name: true, portType: true },
  },
  _count: {
    select: {
      items: true,
      recipients: true,
      emailLogs: true,
    },
  },
} satisfies Prisma.VendorRateRequestSelect;

const RATE_REQUEST_DETAIL_SELECT = {
  id: true,
  requestNo: true,
  enquiryId: true,
  originPortId: true,
  destinationPortId: true,
  mode: true,
  dueBy: true,
  notes: true,
  status: true,
  createdById: true,
  createdAt: true,
  updatedAt: true,
  enquiry: {
    select: {
      id: true,
      enquiryNo: true,
      mode: true,
      status: true,
      customer: {
        select: { id: true, code: true, name: true },
      },
    },
  },
  originPort: {
    select: { id: true, code: true, name: true, portType: true },
  },
  destinationPort: {
    select: { id: true, code: true, name: true, portType: true },
  },
  createdBy: {
    select: { id: true, name: true, email: true },
  },
  items: {
    orderBy: [{ lineNo: 'asc' }, { id: 'asc' }],
    select: {
      id: true,
      lineNo: true,
      chargeCodeId: true,
      description: true,
      quantity: true,
      containerTypeId: true,
      chargeCode: {
        select: { id: true, code: true, name: true, category: true },
      },
      containerType: {
        select: { id: true, code: true, name: true, lengthFeet: true },
      },
    },
  },
  recipients: {
    orderBy: [{ createdAt: 'asc' }, { id: 'asc' }],
    select: {
      id: true,
      vendorId: true,
      agentId: true,
      recipientEmail: true,
      sentAt: true,
      createdAt: true,
      vendor: {
        select: { id: true, code: true, name: true, isActive: true },
      },
      agent: {
        select: { id: true, code: true, name: true, isActive: true },
      },
      responses: {
        orderBy: [{ receivedAt: 'desc' }, { id: 'asc' }],
        select: {
          id: true,
          recipientId: true,
          revisionNo: true,
          totalQuotedAmount: true,
          validUntil: true,
          receivedAt: true,
          currency: { select: { id: true, code: true, symbol: true } },
          lines: {
            orderBy: [{ id: 'asc' }],
            select: {
              id: true,
              rateRequestItemId: true,
              chargeCodeId: true,
              amount: true,
              isSelected: true,
            },
          },
        },
      },
    },
  },
  emailLogs: {
    orderBy: [{ createdAt: 'asc' }, { id: 'asc' }],
    select: {
      id: true,
      rateRequestId: true,
      recipientId: true,
      vendorId: true,
      agentId: true,
      notificationTemplateId: true,
      recipientEmail: true,
      deliveryStatus: true,
      errorMessage: true,
      sentAt: true,
      createdAt: true,
      notificationTemplate: {
        select: { id: true, code: true, eventType: true },
      },
    },
  },
} satisfies Prisma.VendorRateRequestSelect;

@Injectable()
export class RateRequestsService {
  constructor(
    private readonly prisma: PrismaService,
    @Inject(EMAIL_PROVIDER) private readonly emailProvider: EmailProvider,
  ) {}

  async createRateRequest(dto: CreateRateRequestDto, actorId: string) {
    const requestNo = dto.requestNo.trim().toUpperCase();
    const items = dto.items ?? [];
    const recipients = dto.recipients ?? [];

    this.validateItemsPayload(items);
    const normalizedRecipients = this.validateRecipientsPayload(recipients);

    try {
      return await this.prisma.$transaction(async (tx) => {
        const { lockedVendors } = await this.lockAndValidateMasterRefs(tx, {
          enquiryId: dto.enquiryId,
          requireOpenEnquiry: true,
          portIds: [dto.originPortId, dto.destinationPortId],
          chargeCodeIds: items.map((i) => i.chargeCodeId),
          containerTypeIds: items.map((i) => i.containerTypeId),
          vendorIds: normalizedRecipients.map((r) => r.vendorId),
          agentIds: normalizedRecipients.map((r) => r.agentId),
        });

        this.validateVendorRecipientEmails(lockedVendors, normalizedRecipients);
        await this.validateAgentRecipientEmails(tx, normalizedRecipients);

        const duplicateNo = await tx.vendorRateRequest.findUnique({
          where: { requestNo },
          select: { id: true },
        });
        if (duplicateNo) {
          throw new ConflictException(
            `VendorRateRequest with requestNo ${requestNo} already exists`,
          );
        }

        const created = await tx.vendorRateRequest.create({
          data: {
            requestNo,
            enquiryId: dto.enquiryId,
            originPortId: dto.originPortId ?? null,
            destinationPortId: dto.destinationPortId ?? null,
            mode: dto.mode,
            dueBy: dto.dueBy ? new Date(dto.dueBy) : null,
            notes: dto.notes ?? null,
            status: RateRequestStatus.DRAFT,
            createdById: actorId,
            ...(items.length > 0
              ? {
                  items: {
                    create: items.map((item) => ({
                      lineNo: item.lineNo,
                      chargeCodeId: item.chargeCodeId,
                      description: item.description ?? null,
                      quantity: item.quantity ?? 1,
                      containerTypeId: item.containerTypeId ?? null,
                    })),
                  },
                }
              : {}),
            ...(normalizedRecipients.length > 0
              ? {
                  recipients: {
                    create: normalizedRecipients.map((r) => ({
                      vendorId: r.vendorId,
                      agentId: r.agentId,
                      recipientEmail: r.recipientEmail,
                    })),
                  },
                }
              : {}),
          },
          select: RATE_REQUEST_DETAIL_SELECT,
        });

        await this.writeAuditLog(tx, actorId, 'RATE_REQUEST_CREATED', {
          entityType: 'VendorRateRequest',
          entityId: created.id,
          after: {
            requestNo: created.requestNo,
            enquiryId: created.enquiryId,
            mode: created.mode,
            status: created.status,
            itemCount: created.items.length,
            recipientCount: created.recipients.length,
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
          `VendorRateRequest with requestNo ${requestNo} already exists`,
        );
      }
      throw error;
    }
  }

  async listRateRequests(
    query: ListRateRequestsQueryDto,
  ): Promise<
    PaginatedResult<
      Prisma.VendorRateRequestGetPayload<{
        select: typeof RATE_REQUEST_LIST_SELECT;
      }>
    >
  > {
    const page = query.page ?? 1;
    const limit = query.limit ?? 50;
    const skip = (page - 1) * limit;

    const where: Prisma.VendorRateRequestWhereInput = {
      ...(query.enquiryId ? { enquiryId: query.enquiryId } : {}),
      ...(query.status ? { status: query.status } : {}),
      ...(query.mode ? { mode: query.mode } : {}),
      ...(query.search
        ? {
            OR: [
              { requestNo: { contains: query.search, mode: 'insensitive' } },
              { notes: { contains: query.search, mode: 'insensitive' } },
              {
                enquiry: {
                  enquiryNo: { contains: query.search, mode: 'insensitive' },
                },
              },
            ],
          }
        : {}),
    };

    const [data, total] = await Promise.all([
      this.prisma.vendorRateRequest.findMany({
        where,
        select: RATE_REQUEST_LIST_SELECT,
        orderBy: [{ createdAt: 'desc' }, { id: 'asc' }],
        skip,
        take: limit,
      }),
      this.prisma.vendorRateRequest.count({ where }),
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

  async getRateRequestById(id: string) {
    const request = await this.prisma.vendorRateRequest.findUnique({
      where: { id },
      select: RATE_REQUEST_DETAIL_SELECT,
    });
    if (!request) {
      throw new NotFoundException(`VendorRateRequest ${id} not found`);
    }
    return request;
  }

  async updateRateRequest(
    id: string,
    dto: UpdateRateRequestDto,
    actorId: string,
  ) {
    if (dto.items !== undefined) {
      this.validateItemsPayload(dto.items);
    }
    const normalizedRecipients =
      dto.recipients !== undefined
        ? this.validateRecipientsPayload(dto.recipients)
        : undefined;

    const existingHeader = await this.prisma.vendorRateRequest.findUnique({
      where: { id },
      select: { id: true, enquiryId: true },
    });
    if (!existingHeader) {
      throw new NotFoundException(`VendorRateRequest ${id} not found`);
    }

    return this.prisma.$transaction(async (tx) => {
      const { lockedVendors } = await this.lockAndValidateMasterRefs(tx, {
        enquiryId: existingHeader.enquiryId,
        requireOpenEnquiry: false,
        portIds: [dto.originPortId, dto.destinationPortId],
        chargeCodeIds: (dto.items ?? []).map((i) => i.chargeCodeId),
        containerTypeIds: (dto.items ?? []).map((i) => i.containerTypeId),
        vendorIds: (normalizedRecipients ?? []).map((r) => r.vendorId),
        agentIds: (normalizedRecipients ?? []).map((r) => r.agentId),
      });

      if (normalizedRecipients) {
        this.validateVendorRecipientEmails(lockedVendors, normalizedRecipients);
        await this.validateAgentRecipientEmails(tx, normalizedRecipients);
      }

      const locked = await this.lockRateRequestForUpdate(tx, id);
      if (locked.status !== RateRequestStatus.DRAFT) {
        throw new ConflictException(
          `VendorRateRequest ${id} can only be updated while DRAFT (current status: ${locked.status})`,
        );
      }

      const updateData: Prisma.VendorRateRequestUpdateInput = {};
      const beforeDiff: Record<string, unknown> = {};
      const afterDiff: Record<string, unknown> = {};

      if (dto.mode !== undefined && dto.mode !== locked.mode) {
        updateData.mode = dto.mode;
        beforeDiff.mode = locked.mode;
        afterDiff.mode = dto.mode;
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

      if (dto.dueBy !== undefined) {
        const nextDueBy = dto.dueBy === null ? null : new Date(dto.dueBy);
        const prevIso = locked.due_by ? locked.due_by.toISOString() : null;
        const nextIso = nextDueBy ? nextDueBy.toISOString() : null;
        if (prevIso !== nextIso) {
          updateData.dueBy = nextDueBy;
          beforeDiff.dueBy = prevIso;
          afterDiff.dueBy = nextIso;
        }
      }

      if (dto.notes !== undefined && dto.notes !== locked.notes) {
        updateData.notes = dto.notes;
        beforeDiff.notes = locked.notes;
        afterDiff.notes = dto.notes;
      }

      if (dto.items !== undefined) {
        await tx.vendorRateRequestItem.deleteMany({
          where: { rateRequestId: id },
        });
        if (dto.items.length > 0) {
          await tx.vendorRateRequestItem.createMany({
            data: dto.items.map((item) => ({
              rateRequestId: id,
              lineNo: item.lineNo,
              chargeCodeId: item.chargeCodeId,
              description: item.description ?? null,
              quantity: item.quantity ?? 1,
              containerTypeId: item.containerTypeId ?? null,
            })),
          });
        }
        afterDiff.itemCount = dto.items.length;
      }

      if (normalizedRecipients !== undefined) {
        const existingLogCount = await tx.vendorRateRequestEmailLog.count({
          where: { rateRequestId: id },
        });
        if (existingLogCount > 0) {
          throw new ConflictException(
            `Cannot replace recipients when historical email logs exist for VendorRateRequest ${id}`,
          );
        }
        await tx.vendorRateRequestRecipient.deleteMany({
          where: { rateRequestId: id },
        });
        if (normalizedRecipients.length > 0) {
          await tx.vendorRateRequestRecipient.createMany({
            data: normalizedRecipients.map((r) => ({
              rateRequestId: id,
              vendorId: r.vendorId,
              agentId: r.agentId,
              recipientEmail: r.recipientEmail,
            })),
          });
        }
        afterDiff.recipientCount = normalizedRecipients.length;
      }

      if (Object.keys(updateData).length > 0) {
        await tx.vendorRateRequest.update({
          where: { id },
          data: updateData,
        });
      }

      if (
        Object.keys(beforeDiff).length > 0 ||
        Object.keys(afterDiff).length > 0
      ) {
        await this.writeAuditLog(tx, actorId, 'RATE_REQUEST_UPDATED', {
          entityType: 'VendorRateRequest',
          entityId: id,
          before: beforeDiff,
          after: afterDiff,
        });
      }

      return tx.vendorRateRequest.findUniqueOrThrow({
        where: { id },
        select: RATE_REQUEST_DETAIL_SELECT,
      });
    });
  }

  async sendRateRequest(id: string, actorId: string) {
    const preRead = await this.prisma.vendorRateRequest.findUnique({
      where: { id },
      select: {
        id: true,
        enquiryId: true,
        originPortId: true,
        destinationPortId: true,
        items: {
          select: { chargeCodeId: true, containerTypeId: true },
        },
        recipients: {
          select: { vendorId: true, agentId: true },
        },
      },
    });
    if (!preRead) {
      throw new NotFoundException(`VendorRateRequest ${id} not found`);
    }

    const claims = await this.prisma.$transaction(async (tx) => {
      await this.lockAndValidateMasterRefs(tx, {
        enquiryId: preRead.enquiryId,
        requireOpenEnquiry: true,
        portIds: [preRead.originPortId, preRead.destinationPortId],
        chargeCodeIds: preRead.items.map((i) => i.chargeCodeId),
        containerTypeIds: preRead.items.map((i) => i.containerTypeId),
        vendorIds: preRead.recipients.map((r) => r.vendorId),
        agentIds: preRead.recipients.map((r) => r.agentId),
      });

      const locked = await this.lockRateRequestForUpdate(tx, id);
      if (locked.status !== RateRequestStatus.DRAFT) {
        throw new ConflictException(
          `Only DRAFT VendorRateRequest records can be sent (current status: ${locked.status})`,
        );
      }

      const full = await tx.vendorRateRequest.findUniqueOrThrow({
        where: { id },
        include: {
          enquiry: {
            select: {
              enquiryNo: true,
              cargoDescription: true,
              lead: { select: { origin: true, destination: true } },
            },
          },
          originPort: { select: { code: true, name: true } },
          destinationPort: { select: { code: true, name: true } },
          items: {
            orderBy: [{ lineNo: 'asc' }, { id: 'asc' }],
            include: {
              chargeCode: { select: { code: true, name: true } },
              containerType: { select: { code: true, name: true } },
            },
          },
          recipients: {
            orderBy: [{ createdAt: 'asc' }, { id: 'asc' }],
            include: {
              vendor: { select: { id: true, name: true, isActive: true } },
              agent: { select: { id: true, name: true, isActive: true } },
            },
          },
        },
      });

      if (full.items.length === 0) {
        throw new UnprocessableEntityException(
          `VendorRateRequest ${id} must have at least one item before sending`,
        );
      }
      if (full.recipients.length === 0) {
        throw new UnprocessableEntityException(
          `VendorRateRequest ${id} must have at least one recipient before sending`,
        );
      }

      // Re-verify all recipients inside the lock (in case items/recipients changed before lock)
      const { lockedVendors } = await this.lockAndValidateMasterRefs(tx, {
        enquiryId: full.enquiryId,
        requireOpenEnquiry: true,
        portIds: [full.originPortId, full.destinationPortId],
        chargeCodeIds: full.items.map((i) => i.chargeCodeId),
        containerTypeIds: full.items.map((i) => i.containerTypeId),
        vendorIds: full.recipients.map((r) => r.vendorId),
        agentIds: full.recipients.map((r) => r.agentId),
      });

      for (const r of full.recipients) {
        if (!isValidEmailAddress(r.recipientEmail)) {
          throw new UnprocessableEntityException(
            `Invalid recipient email address ${r.recipientEmail}`,
          );
        }
        if ((r.vendorId && r.agentId) || (!r.vendorId && !r.agentId)) {
          throw new UnprocessableEntityException(
            `Recipient ${r.id} must reference exactly one of vendorId or agentId`,
          );
        }
      }

      const normalizedSendRecipients = full.recipients.map((r) => ({
        vendorId: r.vendorId,
        agentId: r.agentId,
        recipientEmail: r.recipientEmail.trim().toLowerCase(),
      }));
      this.validateVendorRecipientEmails(
        lockedVendors,
        normalizedSendRecipients,
      );
      await this.validateAgentRecipientEmails(tx, normalizedSendRecipients);

      const template = await tx.notificationTemplate.findFirst({
        where: {
          eventType: RATE_REQUEST_SEND_EVENT,
          channel: NotificationChannel.EMAIL,
          isActive: true,
        },
        orderBy: { updatedAt: 'desc' },
      });
      if (!template) {
        throw new UnprocessableEntityException(
          `Missing active NotificationTemplate for ${RATE_REQUEST_SEND_EVENT}`,
        );
      }

      const claimedDispatches: ClaimedRateRequestDispatch[] = [];
      for (const recipient of full.recipients) {
        const normalizedEmail = recipient.recipientEmail.trim().toLowerCase();
        const recipientName =
          recipient.vendor?.name ?? recipient.agent?.name ?? normalizedEmail;
        const vars = this.buildRateRequestEmailVars(
          full,
          recipientName,
          normalizedEmail,
        );

        const log = await tx.vendorRateRequestEmailLog.create({
          data: {
            rateRequestId: full.id,
            recipientId: recipient.id,
            vendorId: recipient.vendorId,
            agentId: recipient.agentId,
            notificationTemplateId: template.id,
            recipientEmail: normalizedEmail,
            deliveryStatus: NotificationDeliveryStatus.QUEUED,
          },
        });

        claimedDispatches.push({
          logId: log.id,
          recipientId: recipient.id,
          recipientEmail: normalizedEmail,
          subject: renderTemplateString(template.subjectTemplate, vars).slice(
            0,
            500,
          ),
          body: renderTemplateString(template.bodyTemplate, vars),
        });
      }

      await tx.vendorRateRequest.update({
        where: { id: full.id },
        data: { status: RateRequestStatus.SENT },
      });

      await this.writeAuditLog(tx, actorId, 'RATE_REQUEST_SENT', {
        entityType: 'VendorRateRequest',
        entityId: full.id,
        before: { status: locked.status },
        after: {
          status: RateRequestStatus.SENT,
          queuedLogIds: claimedDispatches.map((c) => c.logId),
        },
      });

      return claimedDispatches;
    });

    await this.executeAndRecordDispatches(id, claims);
    return this.getRateRequestById(id);
  }

  async retryEmailLog(rateRequestId: string, logId: string, actorId: string) {
    const preLog = await this.prisma.vendorRateRequestEmailLog.findFirst({
      where: { id: logId, rateRequestId },
      select: {
        id: true,
        vendorId: true,
        agentId: true,
        recipientEmail: true,
      },
    });
    if (!preLog) {
      throw new NotFoundException(
        `VendorRateRequestEmailLog ${logId} not found for rate request ${rateRequestId}`,
      );
    }

    const claim = await this.prisma.$transaction(async (tx) => {
      await this.lockAndValidateMasterRefs(tx, {
        enquiryId: null,
        requireOpenEnquiry: false,
        portIds: [],
        chargeCodeIds: [],
        containerTypeIds: [],
        vendorIds: [preLog.vendorId],
        agentIds: [preLog.agentId],
      });

      const locked = await this.lockRateRequestForUpdate(tx, rateRequestId);
      if (locked.status !== RateRequestStatus.SENT) {
        throw new ConflictException(
          `Can only retry email logs for SENT VendorRateRequest records (current status: ${locked.status})`,
        );
      }

      const prevLog = await tx.vendorRateRequestEmailLog.findFirst({
        where: { id: logId, rateRequestId },
        include: {
          recipient: {
            include: {
              vendor: { select: { name: true } },
              agent: { select: { name: true } },
            },
          },
        },
      });
      if (!prevLog) {
        throw new NotFoundException(
          `VendorRateRequestEmailLog ${logId} not found for rate request ${rateRequestId}`,
        );
      }

      if (prevLog.deliveryStatus === NotificationDeliveryStatus.QUEUED) {
        throw new ConflictException(
          `VendorRateRequestEmailLog ${logId} is QUEUED and cannot be retried`,
        );
      }
      if (prevLog.deliveryStatus !== NotificationDeliveryStatus.FAILED) {
        throw new ConflictException(
          `Only FAILED VendorRateRequestEmailLog records can be retried (current status: ${prevLog.deliveryStatus})`,
        );
      }

      const existingActiveClaim =
        await tx.vendorRateRequestEmailLog.findFirst({
          where: {
            id: { not: prevLog.id },
            rateRequestId,
            recipientId: prevLog.recipientId,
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
          `A ${existingActiveClaim.deliveryStatus} VendorRateRequestEmailLog (${existingActiveClaim.id}) already exists for this recipient`,
        );
      }

      if (prevLog.agentId) {
        await this.validateAgentRecipientEmails(tx, [
          {
            vendorId: null,
            agentId: prevLog.agentId,
            recipientEmail: prevLog.recipientEmail.trim().toLowerCase(),
          },
        ]);
      }

      const template = await tx.notificationTemplate.findFirst({
        where: {
          eventType: RATE_REQUEST_SEND_EVENT,
          channel: NotificationChannel.EMAIL,
          isActive: true,
        },
        orderBy: { updatedAt: 'desc' },
      });
      if (!template) {
        throw new UnprocessableEntityException(
          `Missing active NotificationTemplate for ${RATE_REQUEST_SEND_EVENT}`,
        );
      }

      const full = await tx.vendorRateRequest.findUniqueOrThrow({
        where: { id: rateRequestId },
        include: {
          enquiry: {
            select: {
              enquiryNo: true,
              cargoDescription: true,
              lead: { select: { origin: true, destination: true } },
            },
          },
          originPort: { select: { code: true, name: true } },
          destinationPort: { select: { code: true, name: true } },
          items: {
            orderBy: [{ lineNo: 'asc' }, { id: 'asc' }],
            include: {
              chargeCode: { select: { code: true, name: true } },
              containerType: { select: { code: true, name: true } },
            },
          },
        },
      });

      const recipientName =
        prevLog.recipient.vendor?.name ??
        prevLog.recipient.agent?.name ??
        prevLog.recipientEmail;

      const vars = this.buildRateRequestEmailVars(
        full,
        recipientName,
        prevLog.recipientEmail,
      );

      const newLog = await tx.vendorRateRequestEmailLog.create({
        data: {
          rateRequestId,
          recipientId: prevLog.recipientId,
          vendorId: prevLog.vendorId,
          agentId: prevLog.agentId,
          notificationTemplateId: template.id,
          recipientEmail: prevLog.recipientEmail,
          deliveryStatus: NotificationDeliveryStatus.QUEUED,
        },
      });

      await this.writeAuditLog(tx, actorId, 'RATE_REQUEST_EMAIL_RETRY_QUEUED', {
        entityType: 'VendorRateRequestEmailLog',
        entityId: newLog.id,
        after: {
          rateRequestId,
          previousLogId: prevLog.id,
          recipientId: prevLog.recipientId,
          recipientEmail: prevLog.recipientEmail,
        },
      });

      return {
        logId: newLog.id,
        recipientId: prevLog.recipientId,
        recipientEmail: newLog.recipientEmail,
        subject: renderTemplateString(template.subjectTemplate, vars).slice(
          0,
          500,
        ),
        body: renderTemplateString(template.bodyTemplate, vars),
      } satisfies ClaimedRateRequestDispatch;
    });

    await this.executeAndRecordDispatches(rateRequestId, [claim]);

    return this.prisma.vendorRateRequestEmailLog.findUniqueOrThrow({
      where: { id: claim.logId },
    });
  }

  async resendToRecipient(
    rateRequestId: string,
    recipientId: string,
    actorId: string,
  ) {
    const preRecipient = await this.prisma.vendorRateRequestRecipient.findFirst({
      where: { id: recipientId, rateRequestId },
      select: {
        id: true,
        vendorId: true,
        agentId: true,
        recipientEmail: true,
      },
    });
    if (!preRecipient) {
      throw new NotFoundException(
        `Recipient ${recipientId} not found for rate request ${rateRequestId}`,
      );
    }

    const claim = await this.prisma.$transaction(async (tx) => {
      await this.lockAndValidateMasterRefs(tx, {
        enquiryId: null,
        requireOpenEnquiry: false,
        portIds: [],
        chargeCodeIds: [],
        containerTypeIds: [],
        vendorIds: [preRecipient.vendorId],
        agentIds: [preRecipient.agentId],
      });

      const locked = await this.lockRateRequestForUpdate(tx, rateRequestId);
      if (locked.status !== RateRequestStatus.SENT) {
        throw new ConflictException(
          `Can only resend emails for SENT VendorRateRequest records (current status: ${locked.status})`,
        );
      }

      const recipient = await tx.vendorRateRequestRecipient.findFirst({
        where: { id: recipientId, rateRequestId },
        include: {
          vendor: { select: { name: true } },
          agent: { select: { name: true } },
        },
      });
      if (!recipient) {
        throw new NotFoundException(
          `Recipient ${recipientId} not found for rate request ${rateRequestId}`,
        );
      }

      const normalizedEmail = recipient.recipientEmail.trim().toLowerCase();
      if (!isValidEmailAddress(normalizedEmail)) {
        throw new UnprocessableEntityException(
          `Invalid recipient email address ${recipient.recipientEmail}`,
        );
      }

      if (recipient.agentId) {
        await this.validateAgentRecipientEmails(tx, [
          {
            vendorId: null,
            agentId: recipient.agentId,
            recipientEmail: normalizedEmail,
          },
        ]);
      }

      const template = await tx.notificationTemplate.findFirst({
        where: {
          eventType: RATE_REQUEST_SEND_EVENT,
          channel: NotificationChannel.EMAIL,
          isActive: true,
        },
        orderBy: { updatedAt: 'desc' },
      });
      if (!template) {
        throw new UnprocessableEntityException(
          `Missing active NotificationTemplate for ${RATE_REQUEST_SEND_EVENT}`,
        );
      }

      const full = await tx.vendorRateRequest.findUniqueOrThrow({
        where: { id: rateRequestId },
        include: {
          enquiry: {
            select: {
              enquiryNo: true,
              cargoDescription: true,
              lead: { select: { origin: true, destination: true } },
            },
          },
          originPort: { select: { code: true, name: true } },
          destinationPort: { select: { code: true, name: true } },
          items: {
            orderBy: [{ lineNo: 'asc' }, { id: 'asc' }],
            include: {
              chargeCode: { select: { code: true, name: true } },
              containerType: { select: { code: true, name: true } },
            },
          },
        },
      });

      const recipientName =
        recipient.vendor?.name ?? recipient.agent?.name ?? normalizedEmail;
      const vars = this.buildRateRequestEmailVars(
        full,
        recipientName,
        normalizedEmail,
      );

      const newLog = await tx.vendorRateRequestEmailLog.create({
        data: {
          rateRequestId,
          recipientId: recipient.id,
          vendorId: recipient.vendorId,
          agentId: recipient.agentId,
          notificationTemplateId: template.id,
          recipientEmail: normalizedEmail,
          deliveryStatus: NotificationDeliveryStatus.QUEUED,
        },
      });

      await this.writeAuditLog(tx, actorId, 'RATE_REQUEST_EMAIL_RESENT', {
        entityType: 'VendorRateRequestEmailLog',
        entityId: newLog.id,
        after: {
          rateRequestId,
          recipientId: recipient.id,
          recipientEmail: normalizedEmail,
        },
      });

      return {
        logId: newLog.id,
        recipientId: recipient.id,
        recipientEmail: normalizedEmail,
        subject: renderTemplateString(template.subjectTemplate, vars).slice(
          0,
          500,
        ),
        body: renderTemplateString(template.bodyTemplate, vars),
      } satisfies ClaimedRateRequestDispatch;
    });

    await this.executeAndRecordDispatches(rateRequestId, [claim]);
    return this.getRateRequestById(rateRequestId);
  }

  private buildRateRequestEmailVars(
    full: {
      requestNo: string;
      mode: TransportMode;
      dueBy: Date | null;
      notes: string | null;
      enquiry: {
        enquiryNo: string;
        cargoDescription?: string | null;
        lead?: { origin: string; destination: string } | null;
      };
      originPort: { code: string; name: string } | null;
      destinationPort: { code: string; name: string } | null;
      items: Array<{
        lineNo: number;
        description: string | null;
        quantity: Prisma.Decimal;
        chargeCode: { code: string; name: string };
        containerType: { code: string; name: string } | null;
      }>;
    },
    recipientName: string,
    recipientEmail: string,
  ) {
    const itemsSummary = full.items
      .map((item) => {
        const containerLabel = item.containerType
          ? ` (${item.containerType.code})`
          : '';
        const desc = item.description ? ` - ${item.description}` : '';
        return `${item.lineNo}. ${item.chargeCode.code} ${item.chargeCode.name}${containerLabel} x ${item.quantity.toString()}${desc}`;
      })
      .join('\n');

    return {
      requestNo: full.requestNo,
      enquiryNo: full.enquiry.enquiryNo,
      mode: full.mode,
      dueBy: full.dueBy ? full.dueBy.toISOString().slice(0, 10) : '',
      origin: full.enquiry.lead?.origin ?? full.originPort?.name ?? '',
      destination:
        full.enquiry.lead?.destination ?? full.destinationPort?.name ?? '',
      originPortCode: full.originPort?.code ?? '',
      originPortName: full.originPort?.name ?? '',
      destinationPortCode: full.destinationPort?.code ?? '',
      destinationPortName: full.destinationPort?.name ?? '',
      cargoDescription: full.enquiry.cargoDescription ?? '',
      notes: full.notes ?? '',
      recipientEmail,
      recipientName,
      itemCount: full.items.length,
      itemsSummary,
      apexContactEmail: process.env.SMTP_FROM ?? 'Apex Global Freight ERP',
    };
  }

  async closeRateRequest(
    id: string,
    dto: RateRequestActionReasonDto,
    actorId: string,
  ) {
    return this.prisma.$transaction(async (tx) => {
      const locked = await this.lockRateRequestForUpdate(tx, id);
      if (locked.status !== RateRequestStatus.SENT) {
        throw new ConflictException(
          `Only SENT VendorRateRequest records can be closed (current status: ${locked.status})`,
        );
      }

      const updated = await tx.vendorRateRequest.update({
        where: { id },
        data: { status: RateRequestStatus.CLOSED },
        select: RATE_REQUEST_DETAIL_SELECT,
      });

      await this.writeAuditLog(tx, actorId, 'RATE_REQUEST_CLOSED', {
        entityType: 'VendorRateRequest',
        entityId: id,
        before: { status: locked.status },
        after: {
          status: RateRequestStatus.CLOSED,
          reason: dto.reason ?? null,
        },
      });

      return updated;
    });
  }

  async cancelRateRequest(
    id: string,
    dto: RateRequestActionReasonDto,
    actorId: string,
  ) {
    return this.prisma.$transaction(async (tx) => {
      const locked = await this.lockRateRequestForUpdate(tx, id);
      if (
        locked.status !== RateRequestStatus.DRAFT &&
        locked.status !== RateRequestStatus.SENT
      ) {
        throw new ConflictException(
          `Only DRAFT or SENT VendorRateRequest records can be cancelled (current status: ${locked.status})`,
        );
      }

      const responseCount = await tx.vendorRateResponse.count({
        where: {
          recipient: { rateRequestId: id },
        },
      });
      if (responseCount > 0) {
        throw new ConflictException(
          `Cannot cancel VendorRateRequest ${id} because ${responseCount} vendor rate response(s) exist`,
        );
      }

      const updated = await tx.vendorRateRequest.update({
        where: { id },
        data: { status: RateRequestStatus.CANCELLED },
        select: RATE_REQUEST_DETAIL_SELECT,
      });

      await this.writeAuditLog(tx, actorId, 'RATE_REQUEST_CANCELLED', {
        entityType: 'VendorRateRequest',
        entityId: id,
        before: { status: locked.status },
        after: {
          status: RateRequestStatus.CANCELLED,
          reason: dto.reason ?? null,
        },
      });

      return updated;
    });
  }

  private async executeAndRecordDispatches(
    rateRequestId: string,
    claims: ClaimedRateRequestDispatch[],
  ) {
    for (const claim of claims) {
      let deliveryStatus: NotificationDeliveryStatus;
      let errorMessage: string | null = null;
      let sentAt: Date | null = null;

      try {
        const result = await this.emailProvider.sendEmail({
          to: claim.recipientEmail,
          subject: claim.subject,
          body: claim.body,
          idempotencyKey: `rate-request-${rateRequestId}-log-${claim.logId}`,
        });

        if (result.status === 'ACCEPTED_BY_SMTP') {
          deliveryStatus = NotificationDeliveryStatus.ACCEPTED_BY_SMTP;
          sentAt = new Date();
        } else {
          deliveryStatus = NotificationDeliveryStatus.FAILED;
          errorMessage =
            result.errorMessage ??
            (result.status === 'DISABLED'
              ? 'Email delivery is disabled in provider configuration'
              : 'Email provider rejected message');
        }
      } catch (err) {
        deliveryStatus = NotificationDeliveryStatus.FAILED;
        errorMessage =
          err instanceof Error ? err.message : 'Unknown email provider error';
      }

      await this.prisma.$transaction(async (tx) => {
        await tx.vendorRateRequestEmailLog.update({
          where: { id: claim.logId },
          data: {
            deliveryStatus,
            errorMessage,
            sentAt,
          },
        });

        if (
          deliveryStatus === NotificationDeliveryStatus.ACCEPTED_BY_SMTP &&
          sentAt
        ) {
          await tx.vendorRateRequestRecipient.update({
            where: { id: claim.recipientId },
            data: { sentAt },
          });
        }
      });
    }
  }

  private validateItemsPayload(items: RateRequestItemInputDto[]) {
    const seenLineNos = new Set<number>();
    for (const item of items) {
      if (seenLineNos.has(item.lineNo)) {
        throw new BadRequestException(
          `Duplicate lineNo ${item.lineNo} in VendorRateRequest items`,
        );
      }
      seenLineNos.add(item.lineNo);
    }
  }

  private validateRecipientsPayload(
    recipients: RateRequestRecipientInputDto[],
  ): Array<{
    vendorId: string | null;
    agentId: string | null;
    recipientEmail: string;
  }> {
    const seen = new Set<string>();
    const normalized: Array<{
      vendorId: string | null;
      agentId: string | null;
      recipientEmail: string;
    }> = [];

    for (const r of recipients) {
      const hasVendor = Boolean(r.vendorId);
      const hasAgent = Boolean(r.agentId);
      if (hasVendor === hasAgent) {
        throw new BadRequestException(
          'Each recipient must specify exactly one of vendorId or agentId',
        );
      }

      const email = r.recipientEmail.trim().toLowerCase();
      if (!isValidEmailAddress(email)) {
        throw new BadRequestException(`Invalid recipient email: ${email}`);
      }

      const key = r.vendorId
        ? `VENDOR:${r.vendorId}:${email}`
        : `AGENT:${r.agentId}:${email}`;
      if (seen.has(key)) {
        throw new ConflictException(
          `Duplicate recipient ${email} for the same party in VendorRateRequest`,
        );
      }
      seen.add(key);

      normalized.push({
        vendorId: r.vendorId ?? null,
        agentId: r.agentId ?? null,
        recipientEmail: email,
      });
    }

    return normalized;
  }

  private async lockAndValidateMasterRefs(
    tx: Prisma.TransactionClient,
    refs: {
      enquiryId: string | null;
      requireOpenEnquiry: boolean;
      portIds: Array<string | null | undefined>;
      chargeCodeIds: Array<string | null | undefined>;
      containerTypeIds: Array<string | null | undefined>;
      vendorIds: Array<string | null | undefined>;
      agentIds: Array<string | null | undefined>;
    },
  ) {
    // Canonical lock order:
    // SalesEnquiry -> Ports -> ChargeCodes -> ContainerTypes -> Vendors -> Agents (all FOR SHARE)
    if (refs.enquiryId) {
      const enqRows = await tx.$queryRaw<LockedEnquiryStatusRow[]>`
        SELECT id, status, enquiry_no
        FROM sales_enquiries
        WHERE id = ${refs.enquiryId}::uuid
        FOR SHARE
      `;
      const enq = enqRows[0];
      if (!enq) {
        throw new NotFoundException(`SalesEnquiry ${refs.enquiryId} not found`);
      }
      if (refs.requireOpenEnquiry && enq.status !== EnquiryStatus.OPEN) {
        throw new ConflictException(
          `SalesEnquiry ${refs.enquiryId} is ${enq.status} and cannot accept rate requests`,
        );
      }
      if (!refs.requireOpenEnquiry && enq.status === EnquiryStatus.CANCELLED) {
        throw new ConflictException(
          `SalesEnquiry ${refs.enquiryId} is CANCELLED`,
        );
      }
    }

    const sortedPorts = Array.from(
      new Set(refs.portIds.filter((v): v is string => Boolean(v))),
    ).sort();
    for (const portId of sortedPorts) {
      const rows = await tx.$queryRaw<LockedActiveRow[]>`
        SELECT id, is_active FROM ports WHERE id = ${portId}::uuid FOR SHARE
      `;
      if (rows.length === 0) {
        throw new NotFoundException(`Port ${portId} not found`);
      }
      if (!rows[0].is_active) {
        throw new UnprocessableEntityException(`Port ${portId} is inactive`);
      }
    }

    const sortedChargeCodes = Array.from(
      new Set(refs.chargeCodeIds.filter((v): v is string => Boolean(v))),
    ).sort();
    for (const ccId of sortedChargeCodes) {
      const rows = await tx.$queryRaw<LockedActiveRow[]>`
        SELECT id, is_active FROM charge_codes WHERE id = ${ccId}::uuid FOR SHARE
      `;
      if (rows.length === 0) {
        throw new NotFoundException(`ChargeCode ${ccId} not found`);
      }
      if (!rows[0].is_active) {
        throw new UnprocessableEntityException(
          `ChargeCode ${ccId} is inactive`,
        );
      }
    }

    const sortedContainers = Array.from(
      new Set(refs.containerTypeIds.filter((v): v is string => Boolean(v))),
    ).sort();
    for (const ctId of sortedContainers) {
      const rows = await tx.$queryRaw<LockedActiveRow[]>`
        SELECT id, is_active FROM container_types WHERE id = ${ctId}::uuid FOR SHARE
      `;
      if (rows.length === 0) {
        throw new NotFoundException(`ContainerType ${ctId} not found`);
      }
      if (!rows[0].is_active) {
        throw new UnprocessableEntityException(
          `ContainerType ${ctId} is inactive`,
        );
      }
    }

    const lockedVendors = new Map<string, LockedVendorRow>();
    const sortedVendors = Array.from(
      new Set(refs.vendorIds.filter((v): v is string => Boolean(v))),
    ).sort();
    for (const vendorId of sortedVendors) {
      const rows = await tx.$queryRaw<LockedVendorRow[]>`
        SELECT id, is_active, email FROM vendors WHERE id = ${vendorId}::uuid FOR SHARE
      `;
      if (rows.length === 0) {
        throw new NotFoundException(`Vendor ${vendorId} not found`);
      }
      if (!rows[0].is_active) {
        throw new UnprocessableEntityException(`Vendor ${vendorId} is inactive`);
      }
      lockedVendors.set(vendorId, rows[0]);
    }

    const sortedAgents = Array.from(
      new Set(refs.agentIds.filter((v): v is string => Boolean(v))),
    ).sort();
    for (const agentId of sortedAgents) {
      const rows = await tx.$queryRaw<LockedActiveRow[]>`
        SELECT id, is_active FROM agents WHERE id = ${agentId}::uuid FOR SHARE
      `;
      if (rows.length === 0) {
        throw new NotFoundException(`Agent ${agentId} not found`);
      }
      if (!rows[0].is_active) {
        throw new UnprocessableEntityException(`Agent ${agentId} is inactive`);
      }
    }

    return { lockedVendors };
  }

  private validateVendorRecipientEmails(
    lockedVendors: Map<string, LockedVendorRow>,
    recipients: Array<{
      vendorId: string | null;
      agentId: string | null;
      recipientEmail: string;
    }>,
  ) {
    for (const r of recipients) {
      if (!r.vendorId) continue;
      const vendor = lockedVendors.get(r.vendorId);
      const normalizedVendorEmail = vendor?.email?.trim().toLowerCase() ?? '';
      if (!normalizedVendorEmail || !isValidEmailAddress(normalizedVendorEmail)) {
        throw new UnprocessableEntityException(
          `Vendor ${r.vendorId} does not have a valid registered email address`,
        );
      }
      const normalizedRecipientEmail = r.recipientEmail.trim().toLowerCase();
      if (normalizedVendorEmail !== normalizedRecipientEmail) {
        throw new UnprocessableEntityException(
          `Recipient email ${normalizedRecipientEmail} does not match registered email for Vendor ${r.vendorId}`,
        );
      }
    }
  }

  private async validateAgentRecipientEmails(
    tx: Prisma.TransactionClient,
    recipients: Array<{
      vendorId: string | null;
      agentId: string | null;
      recipientEmail: string;
    }>,
  ) {
    for (const r of recipients) {
      if (!r.agentId) continue;
      const normalizedEmail = r.recipientEmail.trim().toLowerCase();
      const rows = await tx.$queryRaw<LockedAgentEmailRow[]>`
        SELECT id, email, is_active
        FROM agent_emails
        WHERE agent_id = ${r.agentId}::uuid
          AND LOWER(BTRIM(email)) = ${normalizedEmail}
        ORDER BY is_active DESC, id ASC
        FOR SHARE
      `;
      if (!rows.some((row) => row.is_active)) {
        throw new UnprocessableEntityException(
          `Agent ${r.agentId} does not have an active email matching ${normalizedEmail}`,
        );
      }
    }
  }

  private async lockRateRequestForUpdate(
    tx: Prisma.TransactionClient,
    id: string,
  ): Promise<LockedRateRequestRow> {
    const rows = await tx.$queryRaw<LockedRateRequestRow[]>`
      SELECT
        id,
        request_no,
        enquiry_id,
        origin_port_id,
        destination_port_id,
        mode,
        due_by,
        notes,
        status
      FROM vendor_rate_requests
      WHERE id = ${id}::uuid
      FOR UPDATE
    `;
    const locked = rows[0];
    if (!locked) {
      throw new NotFoundException(`VendorRateRequest ${id} not found`);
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
        module: 'RATE_REQUESTS',
        action,
        description: JSON.stringify(details),
      },
    });
  }
}
