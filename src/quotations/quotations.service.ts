import {
  BadRequestException,
  ConflictException,
  Inject,
  Injectable,
  NotFoundException,
  Optional,
  UnprocessableEntityException,
} from '@nestjs/common';
import {
  ApprovalEntityType,
  ApprovalRequestStatus,
  CostingVersionStatus,
  EnquiryStatus,
  LeadStatus,
  NotificationChannel,
  Prisma,
  QuotationStatus,
  QuotationVersionStatus,
  TaxScope,
} from '@prisma/client';
import { ApprovalsService } from '../approvals/approvals.service.js';
import { PrismaService } from '../database/prisma.service.js';
import {
  EMAIL_PROVIDER,
  type EmailProvider,
} from '../notifications/email-provider.interface.js';
import {
  isValidEmailAddress,
  renderTemplateString,
} from '../notifications/template-renderer.js';
import {
  buildCustomerQuotationPdf,
  type CustomerQuotationPdfInput,
} from './quotation-pdf.util.js';
import {
  formatQuotationFreightMode,
  getDefaultQuotationTerms,
} from './quotation-format.util.js';
import type { CreateQuotationFollowUpDto } from './dto/create-quotation-follow-up.dto.js';
import type { CreateQuotationVersionDto } from './dto/create-quotation-version.dto.js';
import type { CreateQuotationDto } from './dto/create-quotation.dto.js';
import type { ListQuotationFollowUpsQueryDto } from './dto/list-quotation-follow-ups-query.dto.js';
import type { ListQuotationsQueryDto } from './dto/list-quotations-query.dto.js';
import type { MarkQuotationWonDto } from './dto/mark-quotation-won.dto.js';
import type { QuotationLineInputDto } from './dto/quotation-line-input.dto.js';
import type { QuotationStatusReasonDto } from './dto/quotation-status-reason.dto.js';
import type { UpdateQuotationFollowUpDto } from './dto/update-quotation-follow-up.dto.js';
import type { UpdateQuotationVersionDto } from './dto/update-quotation-version.dto.js';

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

interface LockedEnquiryRow {
  id: string;
  status: EnquiryStatus;
  enquiry_no: string;
  customer_id: string | null;
  lead_id?: string | null;
}

interface LockedCurrencyRow {
  id: string;
  code: string;
  decimal_places: number;
  is_base: boolean;
  is_active: boolean;
}

interface LockedActiveRow {
  id: string;
  is_active: boolean;
}

interface LockedTaxTypeRow {
  id: string;
  code: string;
  percentage: Prisma.Decimal | string;
  scope: TaxScope;
  is_active: boolean;
}

interface LockedDocumentTemplateRow {
  id: string;
  code: string;
  document_type: string;
  is_active: boolean;
}

interface LockedCostingVersionRow {
  id: string;
  costing_id: string;
  status: CostingVersionStatus;
  is_locked: boolean;
  enquiry_id: string;
}

interface LockedQuotationRow {
  id: string;
  quotation_no: string;
  enquiry_id: string;
  customer_id: string | null;
  current_version_id: string | null;
  approved_version_id: string | null;
  status: QuotationStatus;
}

interface LockedQuotationVersionRow {
  id: string;
  quotation_id: string;
  version_no: number;
  costing_version_id: string | null;
  document_template_id: string | null;
  currency_id: string;
  exchange_rate_snapshot: Prisma.Decimal | string;
  valid_until: Date;
  status: QuotationVersionStatus;
  is_locked: boolean;
}

interface ResolvedQuotationLineData {
  lineNo: number;
  chargeCodeId: string;
  description: string | null;
  basis: string | null;
  quantity: Prisma.Decimal;
  unitPrice: Prisma.Decimal;
  taxTypeId: string | null;
  taxPercentageSnapshot: Prisma.Decimal | null;
  taxAmount: Prisma.Decimal;
  lineTotal: Prisma.Decimal;
}

const QUOTATION_LIST_SELECT = {
  id: true,
  quotationNo: true,
  customerId: true,
  enquiryId: true,
  currentVersionId: true,
  approvedVersionId: true,
  status: true,
  statusReason: true,
  chargeableWeight: true,
  courierCharges: true,
  salesPersonId: true,
  salesPersonName: true,
  salesPerson: {
    select: { id: true, userCode: true, name: true, email: true },
  },
  createdById: true,
  createdAt: true,
  updatedAt: true,
  customer: {
    select: { id: true, code: true, name: true },
  },
  enquiry: {
    select: {
      id: true,
      enquiryNo: true,
      mode: true,
      status: true,
      cargoDescription: true,
      commodityDescription: true,
      weight: true,
      packageCount: true,
      packageDimensions: true,
      incoterm: { select: { id: true, code: true, name: true } },
      originPort: { select: { id: true, code: true, name: true } },
      destinationPort: { select: { id: true, code: true, name: true } },
      lead: {
        select: {
          id: true,
          customerName: true,
          origin: true,
          destination: true,
          salesPersonId: true,
          salesPersonName: true,
          operationsDetails: true,
        },
      },
    },
  },
  currentVersion: {
    select: {
      id: true,
      versionNo: true,
      costingVersionId: true,
      documentTemplateId: true,
      currencyId: true,
      exchangeRateSnapshot: true,
      subtotal: true,
      taxTotal: true,
      totalAmount: true,
      validUntil: true,
      termsAndConditions: true,
      status: true,
      isLocked: true,
      currency: { select: { id: true, code: true, decimalPlaces: true } },
      bookings: {
        where: { status: { not: 'CANCELLED' } },
        orderBy: [{ createdAt: 'desc' }],
        take: 1,
        select: {
          id: true,
          bookingNo: true,
          job: { select: { id: true, jobNo: true } },
        },
      },
      approvalRequests: {
        orderBy: [{ createdAt: 'desc' }],
        take: 1,
        select: {
          id: true,
          status: true,
          updatedAt: true,
          actions: {
            where: { action: 'REJECTED' },
            orderBy: [{ createdAt: 'desc' }],
            take: 1,
            select: {
              id: true,
              action: true,
              comment: true,
              createdAt: true,
              actor: { select: { id: true, name: true, email: true } },
            },
          },
        },
      },
    },
  },
  approvedVersion: {
    select: {
      id: true,
      bookings: {
        where: { status: { not: 'CANCELLED' } },
        orderBy: [{ createdAt: 'desc' }],
        take: 1,
        select: {
          id: true,
          bookingNo: true,
          job: { select: { id: true, jobNo: true } },
        },
      },
    },
  },
  _count: {
    select: { versions: true },
  },
} satisfies Prisma.QuotationSelect;

const QUOTATION_DETAIL_SELECT = {
  id: true,
  quotationNo: true,
  customerId: true,
  enquiryId: true,
  currentVersionId: true,
  approvedVersionId: true,
  status: true,
  statusReason: true,
  chargeableWeight: true,
  courierCharges: true,
  salesPersonId: true,
  salesPersonName: true,
  salesPerson: {
    select: { id: true, userCode: true, name: true, email: true },
  },
  createdById: true,
  createdAt: true,
  updatedAt: true,
  customer: {
    select: { id: true, code: true, name: true },
  },
  enquiry: {
    select: {
      id: true,
      enquiryNo: true,
      mode: true,
      status: true,
      cargoDescription: true,
      commodityDescription: true,
      weight: true,
      packageCount: true,
      packageDimensions: true,
      incoterm: { select: { id: true, code: true, name: true } },
      originPort: { select: { id: true, code: true, name: true } },
      destinationPort: { select: { id: true, code: true, name: true } },
      lead: {
        select: {
          id: true,
          customerName: true,
          origin: true,
          destination: true,
          salesPersonId: true,
          salesPersonName: true,
          operationsDetails: true,
        },
      },
    },
  },
  createdBy: {
    select: { id: true, name: true, email: true },
  },
  currentVersion: {
    select: {
      id: true,
      versionNo: true,
      status: true,
      isLocked: true,
      validUntil: true,
      bookings: {
        where: { status: { not: 'CANCELLED' } },
        orderBy: [{ createdAt: 'desc' }],
        take: 1,
        select: {
          id: true,
          bookingNo: true,
          job: { select: { id: true, jobNo: true } },
        },
      },
    },
  },
  approvedVersion: {
    select: {
      id: true,
      bookings: {
        where: { status: { not: 'CANCELLED' } },
        orderBy: [{ createdAt: 'desc' }],
        take: 1,
        select: {
          id: true,
          bookingNo: true,
          job: { select: { id: true, jobNo: true } },
        },
      },
    },
  },
  versions: {
    orderBy: [{ versionNo: 'desc' }, { id: 'asc' }],
    select: {
      id: true,
      quotationId: true,
      versionNo: true,
      costingVersionId: true,
      documentTemplateId: true,
      currencyId: true,
      exchangeRateSnapshot: true,
      subtotal: true,
      taxTotal: true,
      totalAmount: true,
      validUntil: true,
      termsAndConditions: true,
      status: true,
      isLocked: true,
      createdById: true,
      approvedById: true,
      approvedAt: true,
      sentAt: true,
      createdAt: true,
      currency: {
        select: { id: true, code: true, symbol: true, decimalPlaces: true },
      },
      documentTemplate: {
        select: { id: true, code: true, name: true, documentType: true },
      },
      costingVersion: {
        select: {
          id: true,
          costingId: true,
          versionNo: true,
          status: true,
          isLocked: true,
        },
      },
      approvalRequests: {
        orderBy: [{ createdAt: 'desc' }],
        take: 1,
        select: {
          id: true,
          status: true,
          updatedAt: true,
          actions: {
            where: { action: 'REJECTED' },
            orderBy: [{ createdAt: 'desc' }],
            take: 1,
            select: {
              id: true,
              action: true,
              comment: true,
              createdAt: true,
              actor: { select: { id: true, name: true, email: true } },
            },
          },
        },
      },
      lines: {
        orderBy: [{ lineNo: 'asc' }, { id: 'asc' }],
        select: {
          id: true,
          lineNo: true,
          chargeCodeId: true,
          description: true,
          basis: true,
          quantity: true,
          unitPrice: true,
          taxTypeId: true,
          taxPercentageSnapshot: true,
          taxAmount: true,
          lineTotal: true,
          chargeCode: { select: { id: true, code: true, name: true } },
          taxType: {
            select: {
              id: true,
              code: true,
              name: true,
              percentage: true,
              scope: true,
            },
          },
        },
      },
    },
  },
} satisfies Prisma.QuotationSelect;

export const QUOTATION_SEND_CUSTOMER_EVENT = 'QUOTATION_SEND_CUSTOMER';

@Injectable()
export class QuotationsService {
  constructor(
    private readonly prisma: PrismaService,
    @Optional() private readonly approvalsService?: ApprovalsService,
    @Optional() @Inject(EMAIL_PROVIDER) private readonly emailProvider?: EmailProvider,
  ) {}

  async createQuotation(dto: CreateQuotationDto, actorId: string) {
    const quotationNo = dto.quotationNo.trim().toUpperCase();
    const lines = dto.lines ?? [];
    this.validateLinesPayload(lines);

    const validUntil = this.parseUtcDate(dto.validUntil, 'validUntil');
    const preMeta = await this.preReadRefs({
      enquiryId: dto.enquiryId,
      customerId: dto.customerId,
      costingVersionId: dto.costingVersionId,
    });

    try {
      return await this.prisma.$transaction(async (tx) => {
        const { enq, currencyMap, taxTypeMap } =
          await this.lockMasterRefsForQuotation(tx, {
            enquiryId: dto.enquiryId,
            leadId: preMeta.enquiryLeadId,
            requireOpenEnquiry: true,
            customerIds: [dto.customerId, preMeta.enquiryCustomerId],
            currencyIds: [dto.currencyId],
            chargeCodeIds: lines.map((l) => l.chargeCodeId),
            taxTypeIds: lines.map((l) => l.taxTypeId),
            documentTemplateId: dto.documentTemplateId ?? null,
            costingVersionId: dto.costingVersionId ?? null,
            costingId: preMeta.costingId,
          });

        const resolvedCustomerId = await this.resolveAndValidateCustomer(
          tx,
          enq,
          dto.customerId,
        );

        const duplicateNo = await tx.quotation.findUnique({
          where: { quotationNo },
          select: { id: true },
        });
        if (duplicateNo) {
          throw new ConflictException(
            `Quotation with quotationNo ${quotationNo} already exists`,
          );
        }

        const headerCurrency = currencyMap.get(dto.currencyId)!;
        const headerFx = await this.resolveExchangeRateSnapshot(
          tx,
          headerCurrency,
          dto.exchangeRateSnapshot,
        );

        const resolvedLines = this.resolveAndCalculateLines(
          lines,
          headerCurrency,
          taxTypeMap,
        );
        const totals = this.computeVersionTotals(resolvedLines, headerCurrency);
        const courierChargesDecimal =
          dto.courierCharges !== undefined && dto.courierCharges !== null
            ? new Prisma.Decimal(dto.courierCharges)
            : null;
        const versionSubtotal =
          resolvedLines.length > 0
            ? totals.subtotal
            : (courierChargesDecimal ?? totals.subtotal);
        const versionTotalAmount =
          resolvedLines.length > 0
            ? totals.totalAmount
            : (courierChargesDecimal ?? totals.totalAmount);

        const salesPersonId = dto.salesPersonId || null;
        const salesPersonName = dto.salesPersonName?.trim() || null;
        if (salesPersonId) {
          const sp = await tx.user.findFirst({
            where: { id: salesPersonId, isActive: true },
            select: { id: true },
          });
          if (!sp) {
            throw new UnprocessableEntityException(
              `Active salesperson user ${salesPersonId} not found`,
            );
          }
        }

        const quotation = await tx.quotation.create({
          data: {
            quotationNo,
            enquiryId: dto.enquiryId,
            customerId: resolvedCustomerId,
            salesPersonId,
            salesPersonName,
            chargeableWeight:
              dto.chargeableWeight !== undefined && dto.chargeableWeight !== null
                ? new Prisma.Decimal(dto.chargeableWeight)
                : null,
            courierCharges: courierChargesDecimal,
            status: QuotationStatus.DRAFT,
            createdById: actorId,
          },
        });

        const resolvedTerms = await this.resolveTermsForEnquiry(
          tx,
          dto.enquiryId,
          dto.termsAndConditions,
        );

        const version = await tx.quotationVersion.create({
          data: {
            quotationId: quotation.id,
            versionNo: 1,
            costingVersionId: dto.costingVersionId ?? null,
            documentTemplateId: dto.documentTemplateId ?? null,
            currencyId: dto.currencyId,
            exchangeRateSnapshot: headerFx,
            subtotal: versionSubtotal,
            taxTotal: totals.taxTotal,
            totalAmount: versionTotalAmount,
            validUntil,
            termsAndConditions: resolvedTerms,
            status: QuotationVersionStatus.DRAFT,
            isLocked: false,
            createdById: actorId,
            ...(resolvedLines.length > 0
              ? {
                  lines: {
                    create: resolvedLines.map((l) => ({
                      lineNo: l.lineNo,
                      chargeCodeId: l.chargeCodeId,
                      description: l.description,
                      basis: l.basis,
                      quantity: l.quantity,
                      unitPrice: l.unitPrice,
                      taxTypeId: l.taxTypeId,
                      taxPercentageSnapshot: l.taxPercentageSnapshot,
                      taxAmount: l.taxAmount,
                      lineTotal: l.lineTotal,
                    })),
                  },
                }
              : {}),
          },
        });

        await tx.quotation.update({
          where: { id: quotation.id },
          data: { currentVersionId: version.id },
        });

        await this.writeAuditLog(tx, actorId, 'QUOTATION_CREATED', {
          entityType: 'Quotation',
          entityId: quotation.id,
          after: {
            quotationNo: quotation.quotationNo,
            enquiryId: quotation.enquiryId,
            customerId: resolvedCustomerId,
            currentVersionId: version.id,
            versionNo: version.versionNo,
            subtotal: totals.subtotal.toString(),
            taxTotal: totals.taxTotal.toString(),
            totalAmount: totals.totalAmount.toString(),
            lineCount: resolvedLines.length,
          },
        });

        return tx.quotation.findUniqueOrThrow({
          where: { id: quotation.id },
          select: QUOTATION_DETAIL_SELECT,
        });
      });
    } catch (error) {
      if (
        error instanceof Prisma.PrismaClientKnownRequestError &&
        error.code === 'P2002'
      ) {
        throw new ConflictException(
          `Quotation with quotationNo ${quotationNo} already exists`,
        );
      }
      throw error;
    }
  }

  async listQuotations(
    query: ListQuotationsQueryDto,
  ): Promise<
    PaginatedResult<
      Prisma.QuotationGetPayload<{ select: typeof QUOTATION_LIST_SELECT }>
    >
  > {
    const page = query.page ?? 1;
    const limit = query.limit ?? 50;
    const skip = (page - 1) * limit;

    const where: Prisma.QuotationWhereInput = {
      ...(query.enquiryId ? { enquiryId: query.enquiryId } : {}),
      ...(query.customerId ? { customerId: query.customerId } : {}),
      ...(query.status ? { status: query.status } : {}),
      ...(query.search
        ? {
            OR: [
              { quotationNo: { contains: query.search, mode: 'insensitive' } },
              {
                enquiry: {
                  enquiryNo: { contains: query.search, mode: 'insensitive' },
                },
              },
              {
                customer: {
                  name: { contains: query.search, mode: 'insensitive' },
                },
              },
            ],
          }
        : {}),
    };

    const [data, total] = await Promise.all([
      this.prisma.quotation.findMany({
        where,
        select: QUOTATION_LIST_SELECT,
        orderBy: [{ createdAt: 'desc' }, { id: 'asc' }],
        skip,
        take: limit,
      }),
      this.prisma.quotation.count({ where }),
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

  async getQuotationById(id: string) {
    const quotation = await this.prisma.quotation.findUnique({
      where: { id },
      select: QUOTATION_DETAIL_SELECT,
    });
    if (!quotation) {
      throw new NotFoundException(`Quotation ${id} not found`);
    }
    return quotation;
  }

  async createVersion(
    quotationId: string,
    dto: CreateQuotationVersionDto,
    actorId: string,
  ) {
    const lines = dto.lines ?? [];
    this.validateLinesPayload(lines);
    const validUntil = this.parseUtcDate(dto.validUntil, 'validUntil');

    const preQuotation = await this.prisma.quotation.findUnique({
      where: { id: quotationId },
      select: { id: true, enquiryId: true, customerId: true },
    });
    if (!preQuotation) {
      throw new NotFoundException(`Quotation ${quotationId} not found`);
    }
    const preMeta = await this.preReadRefs({
      enquiryId: preQuotation.enquiryId,
      customerId: preQuotation.customerId,
      costingVersionId: dto.costingVersionId,
    });

    return this.prisma.$transaction(async (tx) => {
      const { currencyMap, taxTypeMap } = await this.lockMasterRefsForQuotation(
        tx,
        {
          enquiryId: preQuotation.enquiryId,
          leadId: preMeta.enquiryLeadId,
          requireOpenEnquiry: false,
          customerIds: [preQuotation.customerId, preMeta.enquiryCustomerId],
          currencyIds: [dto.currencyId],
          chargeCodeIds: lines.map((l) => l.chargeCodeId),
          taxTypeIds: lines.map((l) => l.taxTypeId),
          documentTemplateId: dto.documentTemplateId ?? null,
          costingVersionId: dto.costingVersionId ?? null,
          costingId: preMeta.costingId,
        },
      );

      const lockedQuotation = await this.lockQuotationForUpdate(
        tx,
        quotationId,
      );
      if (
        lockedQuotation.status === QuotationStatus.WON ||
        lockedQuotation.status === QuotationStatus.LOST ||
        lockedQuotation.status === QuotationStatus.EXPIRED
      ) {
        throw new ConflictException(
          `Cannot create version for Quotation ${quotationId} with terminal status ${lockedQuotation.status}`,
        );
      }

      const headerCurrency = currencyMap.get(dto.currencyId)!;
      const headerFx = await this.resolveExchangeRateSnapshot(
        tx,
        headerCurrency,
        dto.exchangeRateSnapshot,
      );

      const resolvedLines = this.resolveAndCalculateLines(
        lines,
        headerCurrency,
        taxTypeMap,
      );
      const totals = this.computeVersionTotals(resolvedLines, headerCurrency);

      if (
        dto.chargeableWeight !== undefined ||
        dto.courierCharges !== undefined
      ) {
        await tx.quotation.update({
          where: { id: quotationId },
          data: {
            ...(dto.chargeableWeight !== undefined
              ? {
                  chargeableWeight:
                    dto.chargeableWeight === null
                      ? null
                      : new Prisma.Decimal(dto.chargeableWeight),
                }
              : {}),
            ...(dto.courierCharges !== undefined
              ? {
                  courierCharges:
                    dto.courierCharges === null
                      ? null
                      : new Prisma.Decimal(dto.courierCharges),
                }
              : {}),
          },
        });
      }

      const currentQuotation = await tx.quotation.findUnique({
        where: { id: quotationId },
        select: { courierCharges: true },
      });
      const effectiveCourierCharges =
        dto.courierCharges !== undefined
          ? dto.courierCharges === null
            ? null
            : new Prisma.Decimal(dto.courierCharges)
          : (currentQuotation?.courierCharges ?? null);
      const versionSubtotal =
        resolvedLines.length > 0
          ? totals.subtotal
          : (effectiveCourierCharges ?? totals.subtotal);
      const versionTotalAmount =
        resolvedLines.length > 0
          ? totals.totalAmount
          : (effectiveCourierCharges ?? totals.totalAmount);

      const latest = await tx.quotationVersion.findFirst({
        where: { quotationId },
        orderBy: { versionNo: 'desc' },
        select: { versionNo: true },
      });
      const nextVersionNo = (latest?.versionNo ?? 0) + 1;

      const resolvedTerms = await this.resolveTermsForEnquiry(
        tx,
        preQuotation.enquiryId,
        dto.termsAndConditions,
      );

      const version = await tx.quotationVersion.create({
        data: {
          quotationId,
          versionNo: nextVersionNo,
          costingVersionId: dto.costingVersionId ?? null,
          documentTemplateId: dto.documentTemplateId ?? null,
          currencyId: dto.currencyId,
          exchangeRateSnapshot: headerFx,
          subtotal: versionSubtotal,
          taxTotal: totals.taxTotal,
          totalAmount: versionTotalAmount,
          validUntil,
          termsAndConditions: resolvedTerms,
          status: QuotationVersionStatus.DRAFT,
          isLocked: false,
          createdById: actorId,
          ...(resolvedLines.length > 0
            ? {
                lines: {
                  create: resolvedLines.map((l) => ({
                    lineNo: l.lineNo,
                    chargeCodeId: l.chargeCodeId,
                    description: l.description,
                    basis: l.basis,
                    quantity: l.quantity,
                    unitPrice: l.unitPrice,
                    taxTypeId: l.taxTypeId,
                    taxPercentageSnapshot: l.taxPercentageSnapshot,
                    taxAmount: l.taxAmount,
                    lineTotal: l.lineTotal,
                  })),
                },
              }
            : {}),
        },
      });

      await tx.quotation.update({
        where: { id: quotationId },
        data: { currentVersionId: version.id },
      });

      await this.writeAuditLog(tx, actorId, 'QUOTATION_VERSION_CREATED', {
        entityType: 'QuotationVersion',
        entityId: version.id,
        after: {
          quotationId,
          versionNo: version.versionNo,
          subtotal: totals.subtotal.toString(),
          taxTotal: totals.taxTotal.toString(),
          totalAmount: totals.totalAmount.toString(),
          lineCount: resolvedLines.length,
        },
      });

      return tx.quotation.findUniqueOrThrow({
        where: { id: quotationId },
        select: QUOTATION_DETAIL_SELECT,
      });
    });
  }

  async updateDraftVersion(
    quotationId: string,
    versionId: string,
    dto: UpdateQuotationVersionDto,
    actorId: string,
  ) {
    if (dto.lines !== undefined) {
      this.validateLinesPayload(dto.lines);
    }

    const preVersion = await this.prisma.quotationVersion.findFirst({
      where: { id: versionId, quotationId },
      select: {
        id: true,
        currencyId: true,
        costingVersionId: true,
        documentTemplateId: true,
        quotation: { select: { enquiryId: true, customerId: true } },
      },
    });
    if (!preVersion) {
      throw new NotFoundException(
        `QuotationVersion ${versionId} not found for Quotation ${quotationId}`,
      );
    }

    const effectiveCurrencyId = dto.currencyId ?? preVersion.currencyId;
    const effectiveCostingVersionId =
      dto.costingVersionId !== undefined
        ? dto.costingVersionId
        : preVersion.costingVersionId;
    const effectiveTemplateId =
      dto.documentTemplateId !== undefined
        ? dto.documentTemplateId
        : preVersion.documentTemplateId;

    const preMeta = await this.preReadRefs({
      enquiryId: preVersion.quotation.enquiryId,
      customerId: preVersion.quotation.customerId,
      costingVersionId: effectiveCostingVersionId,
    });

    return this.prisma.$transaction(async (tx) => {
      const { currencyMap, taxTypeMap } = await this.lockMasterRefsForQuotation(
        tx,
        {
          enquiryId: preVersion.quotation.enquiryId,
          leadId: preMeta.enquiryLeadId,
          requireOpenEnquiry: false,
          customerIds: [
            preVersion.quotation.customerId,
            preMeta.enquiryCustomerId,
          ],
          currencyIds: [effectiveCurrencyId],
          chargeCodeIds: (dto.lines ?? []).map((l) => l.chargeCodeId),
          taxTypeIds: (dto.lines ?? []).map((l) => l.taxTypeId),
          documentTemplateId: effectiveTemplateId ?? null,
          costingVersionId: effectiveCostingVersionId ?? null,
          costingId: preMeta.costingId,
        },
      );

      await this.lockQuotationForUpdate(tx, quotationId);
      const lockedVersion = await this.lockQuotationVersionForUpdate(
        tx,
        quotationId,
        versionId,
      );

      if (
        lockedVersion.status !== QuotationVersionStatus.DRAFT ||
        lockedVersion.is_locked
      ) {
        throw new ConflictException(
          `QuotationVersion ${versionId} cannot be updated (status: ${lockedVersion.status}, isLocked: ${lockedVersion.is_locked})`,
        );
      }

      const nextCurrencyId = dto.currencyId ?? lockedVersion.currency_id;
      const headerCurrency = currencyMap.get(nextCurrencyId)!;
      const headerFx =
        dto.currencyId !== undefined || dto.exchangeRateSnapshot !== undefined
          ? await this.resolveExchangeRateSnapshot(
              tx,
              headerCurrency,
              dto.exchangeRateSnapshot,
            )
          : new Prisma.Decimal(lockedVersion.exchange_rate_snapshot);

      const nextValidUntil = dto.validUntil
        ? this.parseUtcDate(dto.validUntil, 'validUntil')
        : lockedVersion.valid_until;
      const nextCostingVersionId =
        dto.costingVersionId !== undefined
          ? dto.costingVersionId
          : lockedVersion.costing_version_id;
      const nextDocumentTemplateId =
        dto.documentTemplateId !== undefined
          ? dto.documentTemplateId
          : lockedVersion.document_template_id;

      let resolvedLines: ResolvedQuotationLineData[];
      if (dto.lines !== undefined) {
        resolvedLines = this.resolveAndCalculateLines(
          dto.lines,
          headerCurrency,
          taxTypeMap,
        );

        await tx.quotationLine.deleteMany({
          where: { quotationVersionId: versionId },
        });
        if (resolvedLines.length > 0) {
          await tx.quotationLine.createMany({
            data: resolvedLines.map((l) => ({
              quotationVersionId: versionId,
              lineNo: l.lineNo,
              chargeCodeId: l.chargeCodeId,
              description: l.description,
              basis: l.basis,
              quantity: l.quantity,
              unitPrice: l.unitPrice,
              taxTypeId: l.taxTypeId,
              taxPercentageSnapshot: l.taxPercentageSnapshot,
              taxAmount: l.taxAmount,
              lineTotal: l.lineTotal,
            })),
          });
        }
      } else {
        const existingLines = await tx.quotationLine.findMany({
          where: { quotationVersionId: versionId },
          orderBy: { lineNo: 'asc' },
        });
        // Preserve each line's snapshotted taxPercentageSnapshot (TAX-05)
        const scale = Math.min(headerCurrency.decimal_places, 4);
        resolvedLines = existingLines.map((l) => {
          const quantity = new Prisma.Decimal(l.quantity);
          const unitPrice = new Prisma.Decimal(l.unitPrice);
          const lineBase = quantity
            .mul(unitPrice)
            .toDecimalPlaces(scale, Prisma.Decimal.ROUND_HALF_UP);
          const pct =
            l.taxPercentageSnapshot !== null
              ? new Prisma.Decimal(l.taxPercentageSnapshot)
              : null;
          const taxAmount =
            pct !== null
              ? lineBase
                  .mul(pct)
                  .div(100)
                  .toDecimalPlaces(scale, Prisma.Decimal.ROUND_HALF_UP)
              : new Prisma.Decimal(0);
          const lineTotal = lineBase
            .plus(taxAmount)
            .toDecimalPlaces(scale, Prisma.Decimal.ROUND_HALF_UP);
          return {
            lineNo: l.lineNo,
            chargeCodeId: l.chargeCodeId,
            description: l.description,
            basis: l.basis ?? null,
            quantity,
            unitPrice,
            taxTypeId: l.taxTypeId,
            taxPercentageSnapshot: pct,
            taxAmount,
            lineTotal,
          };
        });

        if (dto.currencyId !== undefined) {
          for (let i = 0; i < existingLines.length; i += 1) {
            await tx.quotationLine.update({
              where: { id: existingLines[i].id },
              data: {
                taxAmount: resolvedLines[i].taxAmount,
                lineTotal: resolvedLines[i].lineTotal,
              },
            });
          }
        }
      }

      const totals = this.computeVersionTotals(resolvedLines, headerCurrency);

      if (
        dto.chargeableWeight !== undefined ||
        dto.courierCharges !== undefined
      ) {
        await tx.quotation.update({
          where: { id: quotationId },
          data: {
            ...(dto.chargeableWeight !== undefined
              ? {
                  chargeableWeight:
                    dto.chargeableWeight === null
                      ? null
                      : new Prisma.Decimal(dto.chargeableWeight),
                }
              : {}),
            ...(dto.courierCharges !== undefined
              ? {
                  courierCharges:
                    dto.courierCharges === null
                      ? null
                      : new Prisma.Decimal(dto.courierCharges),
                }
              : {}),
          },
        });
      }

      const currentQuotation = await tx.quotation.findUnique({
        where: { id: quotationId },
        select: { courierCharges: true },
      });
      const effectiveCourierCharges =
        dto.courierCharges !== undefined
          ? dto.courierCharges === null
            ? null
            : new Prisma.Decimal(dto.courierCharges)
          : (currentQuotation?.courierCharges ?? null);
      const versionSubtotal =
        resolvedLines.length > 0
          ? totals.subtotal
          : (effectiveCourierCharges ?? totals.subtotal);
      const versionTotalAmount =
        resolvedLines.length > 0
          ? totals.totalAmount
          : (effectiveCourierCharges ?? totals.totalAmount);

      await tx.quotationVersion.update({
        where: { id: versionId },
        data: {
          costingVersionId: nextCostingVersionId,
          documentTemplateId: nextDocumentTemplateId,
          currencyId: nextCurrencyId,
          exchangeRateSnapshot: headerFx,
          subtotal: versionSubtotal,
          taxTotal: totals.taxTotal,
          totalAmount: versionTotalAmount,
          validUntil: nextValidUntil,
          ...(dto.termsAndConditions !== undefined
            ? { termsAndConditions: dto.termsAndConditions }
            : {}),
        },
      });

      await this.writeAuditLog(tx, actorId, 'QUOTATION_VERSION_UPDATED', {
        entityType: 'QuotationVersion',
        entityId: versionId,
        before: {
          currencyId: lockedVersion.currency_id,
          validUntil: lockedVersion.valid_until.toISOString().slice(0, 10),
        },
        after: {
          currencyId: nextCurrencyId,
          validUntil: nextValidUntil.toISOString().slice(0, 10),
          subtotal: totals.subtotal.toString(),
          taxTotal: totals.taxTotal.toString(),
          totalAmount: totals.totalAmount.toString(),
          lineCount: resolvedLines.length,
        },
      });

      return tx.quotation.findUniqueOrThrow({
        where: { id: quotationId },
        select: QUOTATION_DETAIL_SELECT,
      });
    });
  }

  async submitVersionForApproval(
    quotationId: string,
    versionId: string,
    actorId: string,
  ) {
    if (!this.approvalsService) {
      throw new UnprocessableEntityException(
        'ApprovalsService is not available for Quotation submission',
      );
    }

    const version = await this.prisma.quotationVersion.findFirst({
      where: { id: versionId, quotationId },
      select: { id: true },
    });
    if (!version) {
      throw new NotFoundException(
        `QuotationVersion ${versionId} not found for Quotation ${quotationId}`,
      );
    }

    const approvalRequest = await this.approvalsService.submitTargetApproval(
      ApprovalEntityType.QUOTATION_VERSION,
      versionId,
      actorId,
    );

    const updatedVersion = await this.prisma.quotationVersion.findUniqueOrThrow({
      where: { id: versionId },
      select: {
        id: true,
        quotationId: true,
        versionNo: true,
        status: true,
        isLocked: true,
      },
    });

    return {
      approvalRequest,
      quotationVersion: updatedVersion,
    };
  }

  async generateCustomerPdf(quotationId: string): Promise<{
    filename: string;
    buffer: Buffer;
  }> {
    const { pdfInput } = await this.loadCustomerPdfData(
      this.prisma,
      quotationId,
    );
    const buffer = buildCustomerQuotationPdf(pdfInput);
    return {
      filename: `${pdfInput.quotationNo}-v${pdfInput.versionNo}.pdf`,
      buffer,
    };
  }

  async sendQuotation(quotationId: string, actorId: string) {
    const txResult = await this.prisma.$transaction(async (tx) => {
      const locked = await this.lockQuotationForUpdate(tx, quotationId);

      if (locked.status === QuotationStatus.SENT) {
        throw new ConflictException(`Quotation ${quotationId} is already SENT`);
      }
      if (locked.status !== QuotationStatus.APPROVED) {
        throw new ConflictException(
          `Cannot send Quotation ${quotationId} with status ${locked.status} (must be APPROVED)`,
        );
      }
      if (!locked.approved_version_id) {
        throw new UnprocessableEntityException(
          `Quotation ${quotationId} has no approvedVersionId`,
        );
      }

      const approvedVersion = await this.lockQuotationVersionForUpdate(
        tx,
        quotationId,
        locked.approved_version_id,
      );
      if (
        approvedVersion.status !== QuotationVersionStatus.APPROVED ||
        !approvedVersion.is_locked
      ) {
        throw new ConflictException(
          `Approved QuotationVersion ${approvedVersion.id} must be APPROVED and locked before sending`,
        );
      }

      const now = new Date();
      await tx.quotationVersion.update({
        where: { id: approvedVersion.id },
        data: { sentAt: now },
      });

      await tx.quotation.update({
        where: { id: quotationId },
        data: { status: QuotationStatus.SENT },
      });

      await this.writeAuditLog(tx, actorId, 'QUOTATION_SENT', {
        entityType: 'Quotation',
        entityId: quotationId,
        before: { status: locked.status },
        after: {
          status: QuotationStatus.SENT,
          approvedVersionId: approvedVersion.id,
          sentAt: now.toISOString(),
        },
      });

      const template = await tx.notificationTemplate.findFirst({
        where: {
          eventType: QUOTATION_SEND_CUSTOMER_EVENT,
          channel: NotificationChannel.EMAIL,
          isActive: true,
        },
        orderBy: { updatedAt: 'desc' },
      });

      const { pdfInput, recipientEmail, recipientName } =
        await this.loadCustomerPdfData(tx, quotationId, approvedVersion.id);

      const quotation = await tx.quotation.findUniqueOrThrow({
        where: { id: quotationId },
        select: QUOTATION_DETAIL_SELECT,
      });

      return {
        quotation,
        pdfInput,
        recipientEmail,
        recipientName,
        template,
      };
    });

    const emailDelivery: {
      attempted: boolean;
      status: string;
      recipientEmail: string | null;
      errorMessage?: string;
    } = {
      attempted: false,
      status: 'SKIPPED',
      recipientEmail: txResult.recipientEmail,
    };

    if (
      this.emailProvider &&
      txResult.recipientEmail &&
      isValidEmailAddress(txResult.recipientEmail)
    ) {
      emailDelivery.attempted = true;
      try {
        const pdfBuffer = buildCustomerQuotationPdf(txResult.pdfInput);
        const filename = `${txResult.pdfInput.quotationNo}-v${txResult.pdfInput.versionNo}.pdf`;
        const vars = {
          quotationNo: txResult.pdfInput.quotationNo,
          versionNo: txResult.pdfInput.versionNo,
          customerName: txResult.recipientName || txResult.pdfInput.customerName,
          enquiryNo: txResult.pdfInput.enquiryNo,
          originPort: txResult.pdfInput.originPort,
          destinationPort: txResult.pdfInput.destinationPort,
          mode: txResult.pdfInput.mode,
          currencyCode: txResult.pdfInput.currencyCode,
          grandTotal: txResult.pdfInput.grandTotal,
          validUntil: txResult.pdfInput.validUntil,
        };
        const subject = txResult.template
          ? renderTemplateString(txResult.template.subjectTemplate, vars).slice(0, 500)
          : `Freight Quotation ${vars.quotationNo} (v${vars.versionNo}) - ${vars.customerName}`;
        const body = txResult.template
          ? renderTemplateString(txResult.template.bodyTemplate, vars)
          : `Dear ${vars.customerName},\n\nPlease find attached our freight quotation ${vars.quotationNo} (v${vars.versionNo}) for ${vars.originPort} to ${vars.destinationPort} (${vars.mode}).\n\nTotal Amount: ${vars.currencyCode} ${vars.grandTotal}\nValid Until: ${vars.validUntil}\n\nPlease let us know if you would like to confirm and proceed.\n\nRegards,\nApex Global Freight Services`;

        const res = await this.emailProvider.sendEmail({
          to: txResult.recipientEmail,
          recipientName: txResult.recipientName,
          subject,
          body,
          idempotencyKey: `quotation-send-${txResult.quotation.id}-v${txResult.pdfInput.versionNo}`,
          attachments: [
            {
              filename,
              contentType: 'application/pdf',
              content: pdfBuffer,
            },
          ],
        });
        emailDelivery.status = res.status;
        emailDelivery.errorMessage = res.errorMessage;

        await this.prisma.auditLog.create({
          data: {
            userId: actorId,
            module: 'QUOTATIONS',
            action:
              res.status === 'ACCEPTED_BY_SMTP'
                ? 'QUOTATION_EMAIL_SENT'
                : 'QUOTATION_EMAIL_FAILED',
            description: JSON.stringify({
              entityType: 'Quotation',
              entityId: txResult.quotation.id,
              recipientEmail: txResult.recipientEmail,
              status: res.status,
              errorMessage: res.errorMessage ?? null,
            }),
          },
        });
      } catch (err) {
        const msg = err instanceof Error ? err.message : String(err);
        emailDelivery.status = 'FAILED';
        emailDelivery.errorMessage = msg;
      }
    }

    return {
      ...txResult.quotation,
      emailDelivery,
    };
  }

  private async loadCustomerPdfData(
    db: Prisma.TransactionClient | PrismaService,
    quotationId: string,
    explicitVersionId?: string,
  ): Promise<{
    pdfInput: CustomerQuotationPdfInput;
    recipientEmail: string | null;
    recipientName: string | null;
  }> {
    const q = await db.quotation.findUnique({
      where: { id: quotationId },
      select: {
        id: true,
        quotationNo: true,
        status: true,
        approvedVersionId: true,
        currentVersionId: true,
        chargeableWeight: true,
        courierCharges: true,
        createdAt: true,
        createdBy: { select: { name: true } },
        customer: {
          select: {
            code: true,
            name: true,
            contactPerson: true,
            email: true,
            phone: true,
            billingAddress: true,
          },
        },
        enquiry: {
          select: {
            enquiryNo: true,
            mode: true,
            cargoDescription: true,
            commodityDescription: true,
            weight: true,
            packageCount: true,
            assignedTo: { select: { name: true } },
            originPort: { select: { code: true, name: true } },
            destinationPort: { select: { code: true, name: true } },
            incoterm: { select: { code: true, name: true } },
            lead: {
              select: {
                customerName: true,
                contactPerson: true,
                contactEmail: true,
                contactPhone: true,
                origin: true,
                destination: true,
                cargoDescription: true,
                commodityDescription: true,
                weight: true,
                packageCount: true,
                operationsDetails: true,
              },
            },
          },
        },
      },
    });
    if (!q) {
      throw new NotFoundException(`Quotation ${quotationId} not found`);
    }
    const targetVersionId =
      explicitVersionId ?? q.approvedVersionId ?? q.currentVersionId;
    if (!targetVersionId) {
      throw new UnprocessableEntityException(
        `Quotation ${q.quotationNo} has no version to render`,
      );
    }

    const ver = await db.quotationVersion.findUnique({
      where: { id: targetVersionId },
      select: {
        versionNo: true,
        validUntil: true,
        termsAndConditions: true,
        subtotal: true,
        taxTotal: true,
        totalAmount: true,
        createdAt: true,
        currency: { select: { code: true, decimalPlaces: true } },
        lines: {
          orderBy: [{ lineNo: 'asc' }, { id: 'asc' }],
          select: {
            lineNo: true,
            description: true,
            basis: true,
            quantity: true,
            unitPrice: true,
            taxPercentageSnapshot: true,
            taxAmount: true,
            lineTotal: true,
            chargeCode: { select: { code: true, name: true } },
          },
        },
      },
    });
    if (!ver) {
      throw new NotFoundException(`QuotationVersion ${targetVersionId} not found`);
    }

    const dp = ver.currency?.decimalPlaces ?? 2;
    const customerName =
      q.customer?.name ?? q.enquiry.lead?.customerName ?? 'Customer';
    const contactPerson =
      q.customer?.contactPerson ?? q.enquiry.lead?.contactPerson ?? '';
    const recipientEmail =
      (q.customer?.email ?? q.enquiry.lead?.contactEmail)?.trim() || null;
    const customerPhone =
      q.customer?.phone ?? q.enquiry.lead?.contactPhone ?? '';

    const leadOps = q.enquiry.lead?.operationsDetails as
      | { loadType?: string }
      | null
      | undefined;

    const pdfInput: CustomerQuotationPdfInput = {
      quotationNo: q.quotationNo,
      versionNo: ver.versionNo,
      status: q.status,
      quotationDate: ver.createdAt.toISOString().slice(0, 10),
      validUntil: ver.validUntil.toISOString().slice(0, 10),
      currencyCode: ver.currency?.code ?? 'USD',
      customerName,
      customerAccountNo: q.customer?.code ?? '-',
      customerAddress: q.customer?.billingAddress ?? '',
      contactPerson,
      customerEmail: recipientEmail ?? '',
      customerPhone,
      enquiryNo: q.enquiry.enquiryNo,
      executive: q.enquiry.assignedTo?.name ?? q.createdBy?.name ?? '-',
      preparedBy: q.createdBy?.name ?? '-',
      mode: formatQuotationFreightMode(q.enquiry.mode, leadOps?.loadType ?? null),
      originPort: q.enquiry.originPort
        ? `${q.enquiry.originPort.code} - ${q.enquiry.originPort.name}`
        : (q.enquiry.lead?.origin ?? '-'),
      destinationPort: q.enquiry.destinationPort
        ? `${q.enquiry.destinationPort.code} - ${q.enquiry.destinationPort.name}`
        : (q.enquiry.lead?.destination ?? '-'),
      incoterm: q.enquiry.incoterm
        ? `${q.enquiry.incoterm.code} - ${q.enquiry.incoterm.name}`
        : '-',
      cargoDescription:
        q.enquiry.cargoDescription ?? q.enquiry.lead?.cargoDescription ?? '',
      commodityDescription:
        q.enquiry.commodityDescription ??
        q.enquiry.lead?.commodityDescription ??
        '',
      chargeableWeight:
        q.chargeableWeight !== null && q.chargeableWeight !== undefined
          ? `${String(q.chargeableWeight)} KG`
          : '-',
      weight:
        (q.enquiry.weight ?? q.enquiry.lead?.weight) !== null &&
        (q.enquiry.weight ?? q.enquiry.lead?.weight) !== undefined
          ? `${String(q.enquiry.weight ?? q.enquiry.lead?.weight)} KG`
          : '-',
      packageCount:
        (q.enquiry.packageCount ?? q.enquiry.lead?.packageCount) !== null &&
        (q.enquiry.packageCount ?? q.enquiry.lead?.packageCount) !== undefined
          ? String(q.enquiry.packageCount ?? q.enquiry.lead?.packageCount)
          : '-',
      courierCharges:
        q.courierCharges !== null && q.courierCharges !== undefined
          ? Number(q.courierCharges).toFixed(dp)
          : null,
      subtotal: Number(ver.subtotal).toFixed(dp),
      taxTotal: Number(ver.taxTotal).toFixed(dp),
      grandTotal: Number(ver.totalAmount).toFixed(dp),
      termsAndConditions:
        ver.termsAndConditions ??
        getDefaultQuotationTerms(q.enquiry.mode, leadOps?.loadType ?? null),
      lines: ver.lines.map((l) => ({
        lineNo: l.lineNo,
        chargeCode: l.chargeCode?.code ?? '',
        description: l.description ?? l.chargeCode?.name ?? '',
        basis: l.basis ?? null,
        quantity: Number(l.quantity).toFixed(2),
        unitPrice: Number(l.unitPrice).toFixed(dp),
        taxPercent:
          l.taxPercentageSnapshot !== null
            ? Number(l.taxPercentageSnapshot).toFixed(2)
            : '0.00',
        taxAmount: Number(l.taxAmount).toFixed(dp),
        lineTotal: Number(l.lineTotal).toFixed(dp),
      })),
    };

    return {
      pdfInput,
      recipientEmail,
      recipientName: contactPerson || customerName,
    };
  }

  async markWon(
    quotationId: string,
    dto: MarkQuotationWonDto,
    actorId: string,
  ) {
    const trimmedReason = dto.reason?.trim() ? dto.reason.trim() : null;

    return this.prisma.$transaction(async (tx) => {
      const locked = await this.lockQuotationForUpdate(tx, quotationId);

      if (locked.status !== QuotationStatus.SENT) {
        throw new ConflictException(
          `Cannot mark Quotation ${quotationId} as WON from status ${locked.status} (must be SENT)`,
        );
      }
      if (!locked.approved_version_id) {
        throw new UnprocessableEntityException(
          `Quotation ${quotationId} has no approvedVersionId`,
        );
      }

      const approvedVerRows = await tx.$queryRaw<
        Array<{
          id: string;
          status: QuotationVersionStatus;
          is_locked: boolean;
        }>
      >`
        SELECT id, status, is_locked
        FROM quotation_versions
        WHERE id = ${locked.approved_version_id}::uuid
          AND quotation_id = ${quotationId}::uuid
        FOR SHARE
      `;
      if (
        approvedVerRows.length === 0 ||
        approvedVerRows[0].status !== QuotationVersionStatus.APPROVED ||
        !approvedVerRows[0].is_locked
      ) {
        throw new ConflictException(
          `Quotation ${quotationId} approvedVersionId must reference a locked APPROVED version`,
        );
      }

      const resolvedCustomerId = await this.ensureCustomerForWonQuotation(
        tx,
        locked,
        actorId,
      );

      await tx.quotation.update({
        where: { id: quotationId },
        data: {
          status: QuotationStatus.WON,
          customerId: resolvedCustomerId,
          ...(trimmedReason !== null ? { statusReason: trimmedReason } : {}),
        },
      });

      await this.writeAuditLog(tx, actorId, 'QUOTATION_WON', {
        entityType: 'Quotation',
        entityId: quotationId,
        before: {
          status: locked.status,
          customerId: locked.customer_id,
          statusReason: null,
        },
        after: {
          status: QuotationStatus.WON,
          customerId: resolvedCustomerId,
          approvedVersionId: locked.approved_version_id,
          statusReason: trimmedReason,
        },
      });

      return tx.quotation.findUniqueOrThrow({
        where: { id: quotationId },
        select: QUOTATION_DETAIL_SELECT,
      });
    });
  }

  private async ensureCustomerForWonQuotation(
    tx: Prisma.TransactionClient,
    locked: LockedQuotationRow,
    actorId: string,
  ): Promise<string> {
    const enquiryRows = await tx.$queryRaw<
      Array<{
        id: string;
        customer_id: string | null;
        lead_id: string | null;
      }>
    >`
      SELECT id, customer_id, lead_id
      FROM sales_enquiries
      WHERE id = ${locked.enquiry_id}::uuid
      FOR UPDATE
    `;
    const enquiry = enquiryRows[0];
    if (!enquiry) {
      throw new NotFoundException(`SalesEnquiry ${locked.enquiry_id} not found`);
    }

    let resolvedCustomerId = locked.customer_id ?? enquiry.customer_id ?? null;

    if (!resolvedCustomerId) {
      if (!enquiry.lead_id) {
        throw new UnprocessableEntityException(
          `Quotation ${locked.id} has no customerId and SalesEnquiry ${enquiry.id} has no linked Lead`,
        );
      }

      const leadRows = await tx.$queryRaw<
        Array<{
          id: string;
          customer_name: string;
          contact_person: string | null;
          contact_email: string | null;
          contact_phone: string | null;
          country_id: string;
          state_id: string | null;
          city_id: string | null;
        }>
      >`
        SELECT
          id,
          customer_name,
          contact_person,
          contact_email,
          contact_phone,
          country_id,
          state_id,
          city_id
        FROM leads
        WHERE id = ${enquiry.lead_id}::uuid
        FOR SHARE
      `;
      const lead = leadRows[0];
      if (!lead) {
        throw new NotFoundException(`Lead ${enquiry.lead_id} not found`);
      }

      await tx.$executeRaw`
        SELECT pg_advisory_xact_lock(hashtext('customer_auto_create'))
      `;

      const trimmedEmail = lead.contact_email?.trim() || null;
      const trimmedName = lead.customer_name.trim();

      let matchedCustomer: { id: string; is_active: boolean } | undefined;
      if (trimmedEmail) {
        const byEmail = await tx.$queryRaw<
          Array<{ id: string; is_active: boolean }>
        >`
          SELECT id, is_active
          FROM customers
          WHERE email IS NOT NULL
            AND LOWER(TRIM(email)) = LOWER(${trimmedEmail})
          ORDER BY is_active DESC, created_at ASC
          LIMIT 1
        `;
        matchedCustomer = byEmail[0];
      }

      if (!matchedCustomer) {
        const byName = await tx.$queryRaw<
          Array<{ id: string; is_active: boolean }>
        >`
          SELECT id, is_active
          FROM customers
          WHERE LOWER(TRIM(name)) = LOWER(${trimmedName})
            AND (
              email IS NULL
              OR TRIM(email) = ''
              OR ${trimmedEmail ?? ''} = ''
            )
          ORDER BY is_active DESC, created_at ASC
          LIMIT 1
        `;
        matchedCustomer = byName[0];
      }

      if (matchedCustomer) {
        if (!matchedCustomer.is_active) {
          throw new UnprocessableEntityException(
            `Matched Customer ${matchedCustomer.id} is inactive`,
          );
        }
        resolvedCustomerId = matchedCustomer.id;
      } else {
        const code = await this.allocateNextCustomerCode(tx);
        const createdCustomer = await tx.customer.create({
          data: {
            code,
            name: trimmedName,
            contactPerson: lead.contact_person,
            email: trimmedEmail,
            phone: lead.contact_phone,
            countryId: lead.country_id,
            stateId: lead.state_id,
            cityId: lead.city_id,
            isActive: true,
            createdById: actorId,
          },
          select: { id: true, code: true, name: true },
        });
        resolvedCustomerId = createdCustomer.id;

        await tx.auditLog.create({
          data: {
            userId: actorId,
            module: 'CUSTOMERS',
            action: 'CUSTOMER_AUTO_CREATED_FROM_QUOTATION',
            description: JSON.stringify({
              entityType: 'Customer',
              entityId: createdCustomer.id,
              code: createdCustomer.code,
              name: createdCustomer.name,
              quotationId: locked.id,
              enquiryId: enquiry.id,
              leadId: lead.id,
            }),
          },
        });
      }
    }

    if (enquiry.customer_id !== resolvedCustomerId) {
      await tx.salesEnquiry.update({
        where: { id: enquiry.id },
        data: { customerId: resolvedCustomerId },
      });
      await tx.auditLog.create({
        data: {
          userId: actorId,
          module: 'ENQUIRIES',
          action: 'ENQUIRY_CUSTOMER_LINKED',
          description: JSON.stringify({
            entityType: 'SalesEnquiry',
            entityId: enquiry.id,
            before: { customerId: enquiry.customer_id },
            after: { customerId: resolvedCustomerId },
            quotationId: locked.id,
          }),
        },
      });
    }

    return resolvedCustomerId;
  }

  private async allocateNextCustomerCode(
    tx: Prisma.TransactionClient,
  ): Promise<string> {
    const year = new Date().getUTCFullYear();
    const prefix = `CUS-${year}-`;
    const rows = await tx.$queryRaw<Array<{ code: string }>>`
      SELECT code
      FROM customers
      WHERE code LIKE ${`${prefix}%`}
      ORDER BY code DESC
      LIMIT 1
    `;
    let nextSeq = 1;
    if (rows[0]?.code) {
      const match = rows[0].code.match(/(\d+)$/);
      if (match) {
        nextSeq = Number.parseInt(match[1], 10) + 1;
      }
    }
    while (true) {
      const candidate = `${prefix}${String(nextSeq).padStart(4, '0')}`;
      const exists = await tx.customer.findUnique({
        where: { code: candidate },
        select: { id: true },
      });
      if (!exists) {
        return candidate;
      }
      nextSeq += 1;
    }
  }

  async markLost(
    quotationId: string,
    dto: QuotationStatusReasonDto,
    actorId: string,
  ) {
    return this.transitionToTerminalWithReason(
      quotationId,
      QuotationStatus.LOST,
      dto.reason,
      'QUOTATION_LOST',
      actorId,
    );
  }

  async markExpired(
    quotationId: string,
    dto: QuotationStatusReasonDto,
    actorId: string,
  ) {
    return this.transitionToTerminalWithReason(
      quotationId,
      QuotationStatus.EXPIRED,
      dto.reason,
      'QUOTATION_EXPIRED',
      actorId,
    );
  }

  private async transitionToTerminalWithReason(
    quotationId: string,
    targetStatus: typeof QuotationStatus.LOST | typeof QuotationStatus.EXPIRED,
    rawReason: string,
    auditAction: string,
    actorId: string,
  ) {
    const reason = rawReason.trim();
    if (!reason) {
      throw new BadRequestException('reason must be a non-empty string');
    }

    return this.prisma.$transaction(async (tx) => {
      const locked = await this.lockQuotationForUpdate(tx, quotationId);

      if (
        locked.status === QuotationStatus.WON ||
        locked.status === QuotationStatus.LOST ||
        locked.status === QuotationStatus.EXPIRED
      ) {
        throw new ConflictException(
          `Cannot transition Quotation ${quotationId} to ${targetStatus} from terminal status ${locked.status}`,
        );
      }

      const versionRows = await tx.$queryRaw<
        Array<{ id: string; status: QuotationVersionStatus }>
      >`
        SELECT id, status
        FROM quotation_versions
        WHERE quotation_id = ${quotationId}::uuid
        ORDER BY id ASC
        FOR UPDATE
      `;
      const versionIds = versionRows.map((v) => v.id);
      if (versionIds.length > 0) {
        const pendingRequests = await tx.$queryRaw<Array<{ id: string }>>`
          SELECT id
          FROM approval_requests
          WHERE entity_type = ${ApprovalEntityType.QUOTATION_VERSION}::"ApprovalEntityType"
            AND status = ${ApprovalRequestStatus.PENDING}::"ApprovalRequestStatus"
            AND quotation_version_id = ANY(${versionIds}::uuid[])
          ORDER BY id ASC
          FOR SHARE
        `;
        if (pendingRequests.length > 0) {
          throw new ConflictException(
            `Cannot transition Quotation ${quotationId} to ${targetStatus} while approval request ${pendingRequests[0].id} is PENDING`,
          );
        }
      }

      if (
        versionRows.some(
          (v) => v.status === QuotationVersionStatus.PENDING_APPROVAL,
        )
      ) {
        throw new ConflictException(
          `Cannot transition Quotation ${quotationId} to ${targetStatus} while a quotation version is PENDING_APPROVAL`,
        );
      }

      await tx.quotation.update({
        where: { id: quotationId },
        data: {
          status: targetStatus,
          statusReason: reason,
        },
      });

      await this.writeAuditLog(tx, actorId, auditAction, {
        entityType: 'Quotation',
        entityId: quotationId,
        before: { status: locked.status },
        after: {
          status: targetStatus,
          statusReason: reason,
          approvedVersionId: locked.approved_version_id,
        },
      });

      return tx.quotation.findUniqueOrThrow({
        where: { id: quotationId },
        select: QUOTATION_DETAIL_SELECT,
      });
    });
  }

  async createFollowUp(
    quotationId: string,
    dto: CreateQuotationFollowUpDto,
    actorId: string,
  ) {
    const remindAt = this.parseIsoTimestamp(dto.remindAt, 'remindAt');
    const notes = dto.notes?.trim() ? dto.notes.trim() : null;

    return this.prisma.$transaction(async (tx) => {
      if (dto.assignedToId) {
        await this.lockAndValidateActiveUser(tx, dto.assignedToId);
      }

      const locked = await this.lockQuotationForUpdate(tx, quotationId);
      if (
        locked.status === QuotationStatus.WON ||
        locked.status === QuotationStatus.LOST ||
        locked.status === QuotationStatus.EXPIRED
      ) {
        throw new ConflictException(
          `Cannot create follow-up for Quotation ${quotationId} in terminal status ${locked.status}`,
        );
      }

      const created = await tx.quotationFollowUp.create({
        data: {
          quotationId,
          remindAt,
          assignedToId: dto.assignedToId ?? null,
          isCompleted: false,
          notes,
        },
        include: {
          assignedTo: { select: { id: true, name: true, email: true } },
        },
      });

      await this.writeAuditLog(tx, actorId, 'QUOTATION_FOLLOW_UP_CREATED', {
        entityType: 'QuotationFollowUp',
        entityId: created.id,
        after: {
          quotationId,
          remindAt: created.remindAt.toISOString(),
          assignedToId: created.assignedToId,
          isCompleted: created.isCompleted,
        },
      });

      return created;
    });
  }

  async listFollowUps(
    quotationId: string,
    query: ListQuotationFollowUpsQueryDto,
  ) {
    const quotation = await this.prisma.quotation.findUnique({
      where: { id: quotationId },
      select: { id: true },
    });
    if (!quotation) {
      throw new NotFoundException(`Quotation ${quotationId} not found`);
    }

    const page = query.page ?? 1;
    const limit = query.limit ?? 50;
    const skip = (page - 1) * limit;

    const where: Prisma.QuotationFollowUpWhereInput = {
      quotationId,
      ...(query.isCompleted !== undefined
        ? { isCompleted: query.isCompleted }
        : {}),
      ...(query.assignedToId ? { assignedToId: query.assignedToId } : {}),
    };

    const [data, total] = await Promise.all([
      this.prisma.quotationFollowUp.findMany({
        where,
        include: {
          assignedTo: { select: { id: true, name: true, email: true } },
        },
        orderBy: [{ remindAt: 'asc' }, { id: 'asc' }],
        skip,
        take: limit,
      }),
      this.prisma.quotationFollowUp.count({ where }),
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

  async updateFollowUp(
    quotationId: string,
    followUpId: string,
    dto: UpdateQuotationFollowUpDto,
    actorId: string,
  ) {
    const nextRemindAt =
      dto.remindAt !== undefined
        ? this.parseIsoTimestamp(dto.remindAt, 'remindAt')
        : undefined;

    return this.prisma.$transaction(async (tx) => {
      if (dto.assignedToId) {
        await this.lockAndValidateActiveUser(tx, dto.assignedToId);
      }

      await this.lockQuotationForUpdate(tx, quotationId);

      const rows = await tx.$queryRaw<
        Array<{
          id: string;
          quotation_id: string;
          remind_at: Date;
          assigned_to_id: string | null;
          is_completed: boolean;
          notes: string | null;
        }>
      >`
        SELECT id, quotation_id, remind_at, assigned_to_id, is_completed, notes
        FROM quotation_follow_ups
        WHERE id = ${followUpId}::uuid
          AND quotation_id = ${quotationId}::uuid
        FOR UPDATE
      `;
      const existing = rows[0];
      if (!existing) {
        throw new NotFoundException(
          `QuotationFollowUp ${followUpId} not found for Quotation ${quotationId}`,
        );
      }
      if (existing.is_completed) {
        throw new ConflictException(
          `QuotationFollowUp ${followUpId} is already completed and cannot be modified`,
        );
      }

      const nextNotes =
        dto.notes !== undefined
          ? dto.notes?.trim()
            ? dto.notes.trim()
            : null
          : existing.notes;
      const nextAssignedToId =
        dto.assignedToId !== undefined
          ? dto.assignedToId
          : existing.assigned_to_id;
      const nextIsCompleted = dto.isCompleted ?? existing.is_completed;

      const updated = await tx.quotationFollowUp.update({
        where: { id: followUpId },
        data: {
          remindAt: nextRemindAt ?? existing.remind_at,
          assignedToId: nextAssignedToId,
          isCompleted: nextIsCompleted,
          notes: nextNotes,
        },
        include: {
          assignedTo: { select: { id: true, name: true, email: true } },
        },
      });

      const auditAction =
        !existing.is_completed && updated.isCompleted
          ? 'QUOTATION_FOLLOW_UP_COMPLETED'
          : 'QUOTATION_FOLLOW_UP_UPDATED';

      await this.writeAuditLog(tx, actorId, auditAction, {
        entityType: 'QuotationFollowUp',
        entityId: followUpId,
        before: {
          quotationId,
          remindAt: existing.remind_at.toISOString(),
          assignedToId: existing.assigned_to_id,
          isCompleted: existing.is_completed,
        },
        after: {
          quotationId,
          remindAt: updated.remindAt.toISOString(),
          assignedToId: updated.assignedToId,
          isCompleted: updated.isCompleted,
        },
      });

      return updated;
    });
  }

  async listDueFollowUps(query: ListQuotationFollowUpsQueryDto) {
    const page = query.page ?? 1;
    const limit = query.limit ?? 50;
    const skip = (page - 1) * limit;
    const now = new Date();

    const where: Prisma.QuotationFollowUpWhereInput = {
      isCompleted: false,
      remindAt: { lte: now },
      ...(query.assignedToId ? { assignedToId: query.assignedToId } : {}),
      ...(query.quotationId ? { quotationId: query.quotationId } : {}),
    };

    const [data, total] = await Promise.all([
      this.prisma.quotationFollowUp.findMany({
        where,
        include: {
          quotation: {
            select: { id: true, quotationNo: true, status: true },
          },
          assignedTo: { select: { id: true, name: true, email: true } },
        },
        orderBy: [{ remindAt: 'asc' }, { id: 'asc' }],
        skip,
        take: limit,
      }),
      this.prisma.quotationFollowUp.count({ where }),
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

  private parseIsoTimestamp(value: string, fieldName: string): Date {
    const date = new Date(value);
    if (Number.isNaN(date.getTime())) {
      throw new BadRequestException(`${fieldName} is not a valid timestamp`);
    }
    return date;
  }

  private async lockAndValidateActiveUser(
    tx: Prisma.TransactionClient,
    userId: string,
  ) {
    const rows = await tx.$queryRaw<Array<{ id: string; is_active: boolean }>>`
      SELECT id, is_active FROM users WHERE id = ${userId}::uuid FOR SHARE
    `;
    if (rows.length === 0) {
      throw new NotFoundException(`User ${userId} not found`);
    }
    if (!rows[0].is_active) {
      throw new UnprocessableEntityException(`User ${userId} is inactive`);
    }
  }

  private validateLinesPayload(lines: QuotationLineInputDto[]) {
    const seenLineNos = new Set<number>();
    for (const line of lines) {
      if (seenLineNos.has(line.lineNo)) {
        throw new BadRequestException(
          `Duplicate lineNo ${line.lineNo} in quotation lines`,
        );
      }
      seenLineNos.add(line.lineNo);
    }
  }

  private parseUtcDate(value: string, fieldName: string): Date {
    const dateStr = value.slice(0, 10);
    const date = new Date(`${dateStr}T00:00:00.000Z`);
    if (
      Number.isNaN(date.getTime()) ||
      date.toISOString().slice(0, 10) !== dateStr
    ) {
      throw new BadRequestException(`${fieldName} is not a valid calendar date`);
    }
    return date;
  }

  private async preReadRefs(params: {
    enquiryId: string;
    customerId?: string | null;
    costingVersionId?: string | null;
  }): Promise<{
    enquiryCustomerId: string | null;
    enquiryLeadId: string | null;
    costingId: string | null;
  }> {
    const [enq, cv] = await Promise.all([
      this.prisma.salesEnquiry.findUnique({
        where: { id: params.enquiryId },
        select: { customerId: true, leadId: true },
      }),
      params.costingVersionId
        ? this.prisma.costingVersion.findUnique({
            where: { id: params.costingVersionId },
            select: { costingId: true },
          })
        : Promise.resolve(null),
    ]);
    return {
      enquiryCustomerId: enq?.customerId ?? null,
      enquiryLeadId: enq?.leadId ?? null,
      costingId: cv?.costingId ?? null,
    };
  }

  private async resolveTermsForEnquiry(
    tx: Prisma.TransactionClient,
    enquiryId: string,
    providedTerms: string | null | undefined,
  ): Promise<string | null> {
    if (providedTerms !== undefined) {
      return providedTerms;
    }
    const enqLead =
      typeof tx.salesEnquiry?.findUnique === 'function'
        ? await tx.salesEnquiry.findUnique({
            where: { id: enquiryId },
            select: {
              mode: true,
              lead: { select: { operationsDetails: true } },
            },
          })
        : null;
    const enqLeadOps = enqLead?.lead?.operationsDetails as
      | { loadType?: string }
      | null
      | undefined;
    return getDefaultQuotationTerms(
      enqLead?.mode ?? null,
      enqLeadOps?.loadType ?? null,
    );
  }

  private resolveAndCalculateLines(
    lines: QuotationLineInputDto[],
    headerCurrency: LockedCurrencyRow,
    taxTypeMap: Map<string, LockedTaxTypeRow>,
  ): ResolvedQuotationLineData[] {
    const scale = Math.min(headerCurrency.decimal_places, 4);
    const resolved: ResolvedQuotationLineData[] = [];

    for (const line of lines) {
      const quantity = new Prisma.Decimal(line.quantity);
      const unitPrice = new Prisma.Decimal(line.unitPrice);
      if (unitPrice.decimalPlaces() > scale) {
        throw new UnprocessableEntityException(
          `unitPrice ${line.unitPrice} exceeds ${scale} decimal places for currency ${headerCurrency.code}`,
        );
      }

      const lineBaseAmount = quantity
        .mul(unitPrice)
        .toDecimalPlaces(scale, Prisma.Decimal.ROUND_HALF_UP);

      let taxPercentageSnapshot: Prisma.Decimal | null = null;
      let taxAmount = new Prisma.Decimal(0);

      if (line.taxTypeId) {
        const taxType = taxTypeMap.get(line.taxTypeId)!;
        taxPercentageSnapshot = new Prisma.Decimal(taxType.percentage);
        taxAmount = lineBaseAmount
          .mul(taxPercentageSnapshot)
          .div(100)
          .toDecimalPlaces(scale, Prisma.Decimal.ROUND_HALF_UP);
      }

      const lineTotal = lineBaseAmount
        .plus(taxAmount)
        .toDecimalPlaces(scale, Prisma.Decimal.ROUND_HALF_UP);

      resolved.push({
        lineNo: line.lineNo,
        chargeCodeId: line.chargeCodeId,
        description: line.description?.trim() ? line.description.trim() : null,
        basis: line.basis?.trim() || null,
        quantity,
        unitPrice,
        taxTypeId: line.taxTypeId ?? null,
        taxPercentageSnapshot,
        taxAmount,
        lineTotal,
      });
    }

    return resolved;
  }

  private computeVersionTotals(
    lines: ResolvedQuotationLineData[],
    headerCurrency: LockedCurrencyRow,
  ): {
    subtotal: Prisma.Decimal;
    taxTotal: Prisma.Decimal;
    totalAmount: Prisma.Decimal;
  } {
    const scale = Math.min(headerCurrency.decimal_places, 4);
    let subtotal = new Prisma.Decimal(0);
    let taxTotal = new Prisma.Decimal(0);

    for (const line of lines) {
      const lineBase = line.quantity
        .mul(line.unitPrice)
        .toDecimalPlaces(scale, Prisma.Decimal.ROUND_HALF_UP);
      subtotal = subtotal.plus(lineBase);
      taxTotal = taxTotal.plus(line.taxAmount);
    }

    subtotal = subtotal.toDecimalPlaces(scale, Prisma.Decimal.ROUND_HALF_UP);
    taxTotal = taxTotal.toDecimalPlaces(scale, Prisma.Decimal.ROUND_HALF_UP);
    const totalAmount = subtotal
      .plus(taxTotal)
      .toDecimalPlaces(scale, Prisma.Decimal.ROUND_HALF_UP);

    return { subtotal, taxTotal, totalAmount };
  }

  private async resolveExchangeRateSnapshot(
    tx: Prisma.TransactionClient,
    currency: LockedCurrencyRow,
    explicitRate: number | undefined,
  ): Promise<Prisma.Decimal> {
    const activeConfig = await tx.accountingConfig.findFirst({
      where: { isActive: true },
      select: { baseCurrencyId: true },
    });
    const baseCurrency = activeConfig
      ? { id: activeConfig.baseCurrencyId }
      : await tx.currency.findFirst({
          where: { isBase: true, isActive: true },
          select: { id: true },
        });

    const isBase =
      currency.is_base ||
      (baseCurrency ? baseCurrency.id === currency.id : false);

    if (isBase) {
      if (explicitRate !== undefined && explicitRate !== 1) {
        throw new UnprocessableEntityException(
          'Base-currency quotation must have exchangeRateSnapshot = 1',
        );
      }
      return new Prisma.Decimal(1);
    }

    if (explicitRate !== undefined) {
      const dec = new Prisma.Decimal(explicitRate);
      if (dec.lte(0)) {
        throw new UnprocessableEntityException(
          'exchangeRateSnapshot must be positive',
        );
      }
      return dec;
    }

    if (baseCurrency) {
      const now = new Date();
      const effectiveRate = await tx.exchangeRate.findFirst({
        where: {
          fromCurrencyId: currency.id,
          toCurrencyId: baseCurrency.id,
          effectiveFrom: { lte: now },
          OR: [{ effectiveTo: null }, { effectiveTo: { gt: now } }],
        },
        orderBy: [{ effectiveFrom: 'desc' }, { id: 'asc' }],
        select: { rate: true },
      });
      if (effectiveRate) {
        return new Prisma.Decimal(effectiveRate.rate);
      }
    }

    throw new UnprocessableEntityException(
      `exchangeRateSnapshot is required when no effective ExchangeRate exists for currency ${currency.code}`,
    );
  }

  private async resolveAndValidateCustomer(
    tx: Prisma.TransactionClient,
    enq: LockedEnquiryRow,
    dtoCustomerId: string | null | undefined,
  ): Promise<string | null> {
    if (dtoCustomerId && enq.customer_id && dtoCustomerId !== enq.customer_id) {
      throw new UnprocessableEntityException(
        `Quotation customerId ${dtoCustomerId} does not match SalesEnquiry customerId ${enq.customer_id}`,
      );
    }
    const effective =
      dtoCustomerId !== undefined ? dtoCustomerId : enq.customer_id;
    if (!effective) {
      return null;
    }
    const rows = await tx.$queryRaw<LockedActiveRow[]>`
      SELECT id, is_active FROM customers WHERE id = ${effective}::uuid FOR SHARE
    `;
    if (rows.length === 0) {
      throw new NotFoundException(`Customer ${effective} not found`);
    }
    if (!rows[0].is_active) {
      throw new UnprocessableEntityException(`Customer ${effective} is inactive`);
    }
    return effective;
  }

  private async lockMasterRefsForQuotation(
    tx: Prisma.TransactionClient,
    refs: {
      enquiryId: string;
      leadId?: string | null;
      requireOpenEnquiry: boolean;
      customerIds: Array<string | null | undefined>;
      currencyIds: string[];
      chargeCodeIds: string[];
      taxTypeIds: Array<string | null | undefined>;
      documentTemplateId: string | null;
      costingVersionId: string | null;
      costingId: string | null;
    },
  ): Promise<{
    enq: LockedEnquiryRow;
    currencyMap: Map<string, LockedCurrencyRow>;
    taxTypeMap: Map<string, LockedTaxTypeRow>;
  }> {
    // Canonical lock order:
    // Lead (when linked) -> SalesEnquiry -> Customers -> Currencies -> ChargeCodes -> TaxTypes -> DocumentTemplate -> Costings -> CostingVersions (all FOR SHARE)
    if (refs.leadId) {
      const leadRows = await tx.$queryRaw<
        Array<{ id: string; status: LeadStatus }>
      >`
        SELECT id, status
        FROM leads
        WHERE id = ${refs.leadId}::uuid
        FOR SHARE
      `;
      const linkedLead = leadRows[0];
      if (!linkedLead) {
        throw new NotFoundException(`Lead ${refs.leadId} not found`);
      }
      if (
        refs.requireOpenEnquiry &&
        linkedLead.status === LeadStatus.ARCHIVED
      ) {
        throw new ConflictException(
          `Cannot create quotation because linked lead ${refs.leadId} is ARCHIVED`,
        );
      }
    }

    const enqRows = await tx.$queryRaw<LockedEnquiryRow[]>`
      SELECT id, status, enquiry_no, customer_id, lead_id
      FROM sales_enquiries
      WHERE id = ${refs.enquiryId}::uuid
      FOR SHARE
    `;
    const enq = enqRows[0];
    if (!enq) {
      throw new NotFoundException(`SalesEnquiry ${refs.enquiryId} not found`);
    }
    if (enq.lead_id && enq.lead_id !== refs.leadId) {
      throw new ConflictException(
        `SalesEnquiry ${refs.enquiryId} lead reference changed concurrently`,
      );
    }
    if (refs.requireOpenEnquiry && enq.status !== EnquiryStatus.OPEN) {
      throw new ConflictException(
        `SalesEnquiry ${refs.enquiryId} is ${enq.status} and cannot accept a new Quotation`,
      );
    }
    if (!refs.requireOpenEnquiry && enq.status === EnquiryStatus.CANCELLED) {
      throw new ConflictException(
        `SalesEnquiry ${refs.enquiryId} is CANCELLED`,
      );
    }

    const sortedCustomers = Array.from(
      new Set(refs.customerIds.filter((v): v is string => Boolean(v))),
    ).sort();
    for (const custId of sortedCustomers) {
      const rows = await tx.$queryRaw<LockedActiveRow[]>`
        SELECT id, is_active FROM customers WHERE id = ${custId}::uuid FOR SHARE
      `;
      if (rows.length === 0) {
        throw new NotFoundException(`Customer ${custId} not found`);
      }
      if (!rows[0].is_active) {
        throw new UnprocessableEntityException(`Customer ${custId} is inactive`);
      }
    }

    const currencyMap = new Map<string, LockedCurrencyRow>();
    const sortedCurrencies = Array.from(new Set(refs.currencyIds)).sort();
    for (const cId of sortedCurrencies) {
      const rows = await tx.$queryRaw<LockedCurrencyRow[]>`
        SELECT id, code, decimal_places, is_base, is_active
        FROM currencies
        WHERE id = ${cId}::uuid
        FOR SHARE
      `;
      if (rows.length === 0) {
        throw new NotFoundException(`Currency ${cId} not found`);
      }
      if (!rows[0].is_active) {
        throw new UnprocessableEntityException(`Currency ${cId} is inactive`);
      }
      currencyMap.set(cId, rows[0]);
    }

    const sortedChargeCodes = Array.from(new Set(refs.chargeCodeIds)).sort();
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

    const taxTypeMap = new Map<string, LockedTaxTypeRow>();
    const sortedTaxTypes = Array.from(
      new Set(refs.taxTypeIds.filter((v): v is string => Boolean(v))),
    ).sort();
    for (const ttId of sortedTaxTypes) {
      const rows = await tx.$queryRaw<LockedTaxTypeRow[]>`
        SELECT id, code, percentage, scope, is_active
        FROM tax_types
        WHERE id = ${ttId}::uuid
        FOR SHARE
      `;
      if (rows.length === 0) {
        throw new NotFoundException(`TaxType ${ttId} not found`);
      }
      if (!rows[0].is_active) {
        throw new UnprocessableEntityException(`TaxType ${ttId} is inactive`);
      }
      if (rows[0].scope !== TaxScope.PER_CHARGE_CODE) {
        throw new UnprocessableEntityException(
          `TaxType ${rows[0].code} has scope ${rows[0].scope} which is not supported on Quotation lines`,
        );
      }
      taxTypeMap.set(ttId, rows[0]);
    }

    if (refs.documentTemplateId) {
      const tplRows = await tx.$queryRaw<LockedDocumentTemplateRow[]>`
        SELECT id, code, document_type, is_active
        FROM document_templates
        WHERE id = ${refs.documentTemplateId}::uuid
        FOR SHARE
      `;
      if (tplRows.length === 0) {
        throw new NotFoundException(
          `DocumentTemplate ${refs.documentTemplateId} not found`,
        );
      }
      if (!tplRows[0].is_active) {
        throw new UnprocessableEntityException(
          `DocumentTemplate ${refs.documentTemplateId} is inactive`,
        );
      }
      const normalizedDocType = tplRows[0].document_type.trim().toUpperCase();
      if (
        normalizedDocType !== 'QUOTATION' &&
        !normalizedDocType.startsWith('QUOTATION_')
      ) {
        throw new UnprocessableEntityException(
          `DocumentTemplate ${tplRows[0].code} has unsupported documentType ${tplRows[0].document_type} for Quotation`,
        );
      }
    }

    if (refs.costingVersionId) {
      if (refs.costingId) {
        await tx.$queryRaw<Array<{ id: string }>>`
          SELECT id FROM costings WHERE id = ${refs.costingId}::uuid FOR SHARE
        `;
      }
      const cvRows = await tx.$queryRaw<LockedCostingVersionRow[]>`
        SELECT cv.id, cv.costing_id, cv.status, cv.is_locked, c.enquiry_id
        FROM costing_versions cv
        JOIN costings c ON c.id = cv.costing_id
        WHERE cv.id = ${refs.costingVersionId}::uuid
        FOR SHARE OF cv, c
      `;
      if (cvRows.length === 0) {
        throw new NotFoundException(
          `CostingVersion ${refs.costingVersionId} not found`,
        );
      }
      const cv = cvRows[0];
      if (cv.enquiry_id !== refs.enquiryId) {
        throw new UnprocessableEntityException(
          `CostingVersion ${refs.costingVersionId} does not belong to SalesEnquiry ${refs.enquiryId}`,
        );
      }
      if (cv.status !== CostingVersionStatus.APPROVED || !cv.is_locked) {
        throw new UnprocessableEntityException(
          `CostingVersion ${refs.costingVersionId} is ${cv.status} (isLocked=${cv.is_locked}) and cannot be linked; only locked APPROVED CostingVersions are eligible (SAL-05 Costing approval is not yet implemented)`,
        );
      }
    }

    return { enq, currencyMap, taxTypeMap };
  }

  private async lockQuotationForUpdate(
    tx: Prisma.TransactionClient,
    id: string,
  ): Promise<LockedQuotationRow> {
    const rows = await tx.$queryRaw<LockedQuotationRow[]>`
      SELECT
        id,
        quotation_no,
        enquiry_id,
        customer_id,
        current_version_id,
        approved_version_id,
        status
      FROM quotations
      WHERE id = ${id}::uuid
      FOR UPDATE
    `;
    const locked = rows[0];
    if (!locked) {
      throw new NotFoundException(`Quotation ${id} not found`);
    }
    return locked;
  }

  private async lockQuotationVersionForUpdate(
    tx: Prisma.TransactionClient,
    quotationId: string,
    versionId: string,
  ): Promise<LockedQuotationVersionRow> {
    const rows = await tx.$queryRaw<LockedQuotationVersionRow[]>`
      SELECT
        id,
        quotation_id,
        version_no,
        costing_version_id,
        document_template_id,
        currency_id,
        exchange_rate_snapshot,
        valid_until,
        status,
        is_locked
      FROM quotation_versions
      WHERE id = ${versionId}::uuid
        AND quotation_id = ${quotationId}::uuid
      FOR UPDATE
    `;
    const locked = rows[0];
    if (!locked) {
      throw new NotFoundException(
        `QuotationVersion ${versionId} not found for Quotation ${quotationId}`,
      );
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
        module: 'QUOTATIONS',
        action,
        description: JSON.stringify(details),
      },
    });
  }
}
