import {
  BadRequestException,
  ConflictException,
  Injectable,
  NotFoundException,
  Optional,
  UnprocessableEntityException,
} from '@nestjs/common';
import {
  ApprovalEntityType,
  CostingVersionStatus,
  EnquiryStatus,
  Prisma,
} from '@prisma/client';
import { ApprovalsService } from '../approvals/approvals.service.js';
import { PrismaService } from '../database/prisma.service.js';
import type { CostingLineInputDto } from './dto/costing-line-input.dto.js';
import type { CreateCostingVersionDto } from './dto/create-costing-version.dto.js';
import type { CreateCostingDto } from './dto/create-costing.dto.js';
import type { ListCostingsQueryDto } from './dto/list-costings-query.dto.js';
import type { UpdateCostingVersionDto } from './dto/update-costing-version.dto.js';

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

interface LockedCostingRow {
  id: string;
  costing_no: string;
  enquiry_id: string;
  current_version_id: string | null;
}

interface LockedCostingVersionRow {
  id: string;
  costing_id: string;
  version_no: number;
  currency_id: string;
  exchange_rate_snapshot: Prisma.Decimal | string;
  margin_percent: Prisma.Decimal | string;
  valid_until: Date;
  status: CostingVersionStatus;
  is_locked: boolean;
}

interface ResolvedCostingLineData {
  lineNo: number;
  chargeCodeId: string;
  vendorId: string | null;
  vendorRateResponseLineId: string | null;
  buyingRate: Prisma.Decimal;
  margin: Prisma.Decimal;
  sellingRate: Prisma.Decimal;
  currencyId: string;
  exchangeRateSnapshot: Prisma.Decimal;
}

const COSTING_LIST_SELECT = {
  id: true,
  costingNo: true,
  enquiryId: true,
  currentVersionId: true,
  createdById: true,
  createdAt: true,
  updatedAt: true,
  enquiry: {
    select: {
      id: true,
      enquiryNo: true,
      mode: true,
      status: true,
      customer: { select: { id: true, code: true, name: true } },
    },
  },
  currentVersion: {
    select: {
      id: true,
      versionNo: true,
      currencyId: true,
      exchangeRateSnapshot: true,
      totalBuying: true,
      marginAmount: true,
      marginPercent: true,
      totalSelling: true,
      validUntil: true,
      status: true,
      isLocked: true,
      currency: { select: { id: true, code: true, decimalPlaces: true } },
    },
  },
  _count: {
    select: { versions: true },
  },
} satisfies Prisma.CostingSelect;

const COSTING_DETAIL_SELECT = {
  id: true,
  costingNo: true,
  enquiryId: true,
  currentVersionId: true,
  createdById: true,
  createdAt: true,
  updatedAt: true,
  enquiry: {
    select: {
      id: true,
      enquiryNo: true,
      mode: true,
      status: true,
      customer: { select: { id: true, code: true, name: true } },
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
    },
  },
  versions: {
    orderBy: [{ versionNo: 'desc' }, { id: 'asc' }],
    select: {
      id: true,
      costingId: true,
      versionNo: true,
      currencyId: true,
      exchangeRateSnapshot: true,
      totalBuying: true,
      marginAmount: true,
      marginPercent: true,
      totalSelling: true,
      validUntil: true,
      status: true,
      isLocked: true,
      createdById: true,
      approvedById: true,
      approvedAt: true,
      createdAt: true,
      currency: {
        select: { id: true, code: true, symbol: true, decimalPlaces: true },
      },
      lines: {
        orderBy: [{ lineNo: 'asc' }, { id: 'asc' }],
        select: {
          id: true,
          lineNo: true,
          chargeCodeId: true,
          vendorId: true,
          vendorRateResponseLineId: true,
          buyingRate: true,
          margin: true,
          sellingRate: true,
          currencyId: true,
          exchangeRateSnapshot: true,
          chargeCode: { select: { id: true, code: true, name: true } },
          vendor: { select: { id: true, code: true, name: true } },
          currency: { select: { id: true, code: true, decimalPlaces: true } },
          vendorRateResponseLine: {
            select: {
              id: true,
              rateResponseId: true,
              rateRequestItemId: true,
              isSelected: true,
            },
          },
        },
      },
    },
  },
} satisfies Prisma.CostingSelect;

@Injectable()
export class CostingsService {
  constructor(
    private readonly prisma: PrismaService,
    @Optional() private readonly approvalsService?: ApprovalsService,
  ) {}

  async createCosting(dto: CreateCostingDto, actorId: string) {
    const costingNo = dto.costingNo.trim().toUpperCase();
    const lines = dto.lines ?? [];
    this.validateLinesPayload(lines);

    const validUntil = this.parseUtcDate(dto.validUntil, 'validUntil');
    const preRespMeta = await this.preReadResponseLineMeta(lines);

    try {
      return await this.prisma.$transaction(async (tx) => {
        const { currencyMap } = await this.lockMasterRefsForCosting(tx, {
          enquiryId: dto.enquiryId,
          requireOpenEnquiry: true,
          currencyIds: [dto.currencyId, ...lines.map((l) => l.currencyId)],
          chargeCodeIds: lines.map((l) => l.chargeCodeId),
          vendorIds: [
            ...lines.map((l) => l.vendorId),
            ...preRespMeta.vendorIds,
          ],
          rateRequestIds: preRespMeta.rateRequestIds,
          responseLineIds: lines.map((l) => l.vendorRateResponseLineId),
        });

        const duplicateNo = await tx.costing.findUnique({
          where: { costingNo },
          select: { id: true },
        });
        if (duplicateNo) {
          throw new ConflictException(
            `Costing with costingNo ${costingNo} already exists`,
          );
        }

        const headerCurrency = currencyMap.get(dto.currencyId)!;
        const headerFx = await this.resolveExchangeRateSnapshot(
          tx,
          headerCurrency,
          dto.exchangeRateSnapshot,
        );

        const resolvedLines = await this.resolveAndValidateLines(
          tx,
          dto.enquiryId,
          lines,
          currencyMap,
        );

        const totals = this.computeVersionTotals(
          resolvedLines,
          headerCurrency,
          headerFx,
        );
        const marginPercent = this.validateMarginPercent(
          dto.marginPercent,
          totals.marginAmount,
        );

        const costing = await tx.costing.create({
          data: {
            costingNo,
            enquiryId: dto.enquiryId,
            createdById: actorId,
          },
        });

        const version = await tx.costingVersion.create({
          data: {
            costingId: costing.id,
            versionNo: 1,
            currencyId: dto.currencyId,
            exchangeRateSnapshot: headerFx,
            totalBuying: totals.totalBuying,
            marginAmount: totals.marginAmount,
            marginPercent,
            totalSelling: totals.totalSelling,
            validUntil,
            status: CostingVersionStatus.DRAFT,
            isLocked: false,
            createdById: actorId,
            ...(resolvedLines.length > 0
              ? {
                  lines: {
                    create: resolvedLines.map((l) => ({
                      lineNo: l.lineNo,
                      chargeCodeId: l.chargeCodeId,
                      vendorId: l.vendorId,
                      vendorRateResponseLineId: l.vendorRateResponseLineId,
                      buyingRate: l.buyingRate,
                      margin: l.margin,
                      sellingRate: l.sellingRate,
                      currencyId: l.currencyId,
                      exchangeRateSnapshot: l.exchangeRateSnapshot,
                    })),
                  },
                }
              : {}),
          },
        });

        await tx.costing.update({
          where: { id: costing.id },
          data: { currentVersionId: version.id },
        });

        await this.writeAuditLog(tx, actorId, 'COSTING_CREATED', {
          entityType: 'Costing',
          entityId: costing.id,
          after: {
            costingNo: costing.costingNo,
            enquiryId: costing.enquiryId,
            currentVersionId: version.id,
            versionNo: version.versionNo,
            totalBuying: totals.totalBuying.toString(),
            totalSelling: totals.totalSelling.toString(),
            lineCount: resolvedLines.length,
          },
        });

        return tx.costing.findUniqueOrThrow({
          where: { id: costing.id },
          select: COSTING_DETAIL_SELECT,
        });
      });
    } catch (error) {
      if (
        error instanceof Prisma.PrismaClientKnownRequestError &&
        error.code === 'P2002'
      ) {
        throw new ConflictException(
          `Costing with costingNo ${costingNo} already exists`,
        );
      }
      throw error;
    }
  }

  async listCostings(
    query: ListCostingsQueryDto,
  ): Promise<
    PaginatedResult<
      Prisma.CostingGetPayload<{ select: typeof COSTING_LIST_SELECT }>
    >
  > {
    const page = query.page ?? 1;
    const limit = query.limit ?? 50;
    const skip = (page - 1) * limit;

    const where: Prisma.CostingWhereInput = {
      ...(query.enquiryId ? { enquiryId: query.enquiryId } : {}),
      ...(query.status
        ? { currentVersion: { status: query.status } }
        : {}),
      ...(query.search
        ? {
            OR: [
              { costingNo: { contains: query.search, mode: 'insensitive' } },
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
      this.prisma.costing.findMany({
        where,
        select: COSTING_LIST_SELECT,
        orderBy: [{ createdAt: 'desc' }, { id: 'asc' }],
        skip,
        take: limit,
      }),
      this.prisma.costing.count({ where }),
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

  async getCostingById(id: string) {
    const costing = await this.prisma.costing.findUnique({
      where: { id },
      select: COSTING_DETAIL_SELECT,
    });
    if (!costing) {
      throw new NotFoundException(`Costing ${id} not found`);
    }
    return costing;
  }

  async createVersion(
    costingId: string,
    dto: CreateCostingVersionDto,
    actorId: string,
  ) {
    const lines = dto.lines ?? [];
    this.validateLinesPayload(lines);
    const validUntil = this.parseUtcDate(dto.validUntil, 'validUntil');

    const preCosting = await this.prisma.costing.findUnique({
      where: { id: costingId },
      select: { id: true, enquiryId: true },
    });
    if (!preCosting) {
      throw new NotFoundException(`Costing ${costingId} not found`);
    }
    const preRespMeta = await this.preReadResponseLineMeta(lines);

    return this.prisma.$transaction(async (tx) => {
      const { currencyMap } = await this.lockMasterRefsForCosting(tx, {
        enquiryId: preCosting.enquiryId,
        requireOpenEnquiry: false,
        currencyIds: [dto.currencyId, ...lines.map((l) => l.currencyId)],
        chargeCodeIds: lines.map((l) => l.chargeCodeId),
        vendorIds: [
          ...lines.map((l) => l.vendorId),
          ...preRespMeta.vendorIds,
        ],
        rateRequestIds: preRespMeta.rateRequestIds,
        responseLineIds: lines.map((l) => l.vendorRateResponseLineId),
      });

      const lockedCosting = await this.lockCostingForUpdate(tx, costingId);

      const headerCurrency = currencyMap.get(dto.currencyId)!;
      const headerFx = await this.resolveExchangeRateSnapshot(
        tx,
        headerCurrency,
        dto.exchangeRateSnapshot,
      );

      const resolvedLines = await this.resolveAndValidateLines(
        tx,
        lockedCosting.enquiry_id,
        lines,
        currencyMap,
      );

      const totals = this.computeVersionTotals(
        resolvedLines,
        headerCurrency,
        headerFx,
      );
      const marginPercent = this.validateMarginPercent(
        dto.marginPercent,
        totals.marginAmount,
      );

      const latest = await tx.costingVersion.findFirst({
        where: { costingId },
        orderBy: { versionNo: 'desc' },
        select: { versionNo: true },
      });
      const nextVersionNo = (latest?.versionNo ?? 0) + 1;

      const version = await tx.costingVersion.create({
        data: {
          costingId,
          versionNo: nextVersionNo,
          currencyId: dto.currencyId,
          exchangeRateSnapshot: headerFx,
          totalBuying: totals.totalBuying,
          marginAmount: totals.marginAmount,
          marginPercent,
          totalSelling: totals.totalSelling,
          validUntil,
          status: CostingVersionStatus.DRAFT,
          isLocked: false,
          createdById: actorId,
          ...(resolvedLines.length > 0
            ? {
                lines: {
                  create: resolvedLines.map((l) => ({
                    lineNo: l.lineNo,
                    chargeCodeId: l.chargeCodeId,
                    vendorId: l.vendorId,
                    vendorRateResponseLineId: l.vendorRateResponseLineId,
                    buyingRate: l.buyingRate,
                    margin: l.margin,
                    sellingRate: l.sellingRate,
                    currencyId: l.currencyId,
                    exchangeRateSnapshot: l.exchangeRateSnapshot,
                  })),
                },
              }
            : {}),
        },
      });

      await tx.costing.update({
        where: { id: costingId },
        data: { currentVersionId: version.id },
      });

      await this.writeAuditLog(tx, actorId, 'COSTING_VERSION_CREATED', {
        entityType: 'CostingVersion',
        entityId: version.id,
        after: {
          costingId,
          versionNo: version.versionNo,
          totalBuying: totals.totalBuying.toString(),
          totalSelling: totals.totalSelling.toString(),
          lineCount: resolvedLines.length,
        },
      });

      return tx.costing.findUniqueOrThrow({
        where: { id: costingId },
        select: COSTING_DETAIL_SELECT,
      });
    });
  }

  async updateDraftVersion(
    costingId: string,
    versionId: string,
    dto: UpdateCostingVersionDto,
    actorId: string,
  ) {
    if (dto.lines !== undefined) {
      this.validateLinesPayload(dto.lines);
    }

    const preVersion = await this.prisma.costingVersion.findFirst({
      where: { id: versionId, costingId },
      select: {
        id: true,
        currencyId: true,
        costing: { select: { enquiryId: true } },
      },
    });
    if (!preVersion) {
      throw new NotFoundException(
        `CostingVersion ${versionId} not found for Costing ${costingId}`,
      );
    }

    const effectiveCurrencyId = dto.currencyId ?? preVersion.currencyId;
    const preRespMeta = await this.preReadResponseLineMeta(dto.lines ?? []);

    return this.prisma.$transaction(async (tx) => {
      const { currencyMap } = await this.lockMasterRefsForCosting(tx, {
        enquiryId: preVersion.costing.enquiryId,
        requireOpenEnquiry: false,
        currencyIds: [
          effectiveCurrencyId,
          ...(dto.lines ?? []).map((l) => l.currencyId),
        ],
        chargeCodeIds: (dto.lines ?? []).map((l) => l.chargeCodeId),
        vendorIds: [
          ...(dto.lines ?? []).map((l) => l.vendorId),
          ...preRespMeta.vendorIds,
        ],
        rateRequestIds: preRespMeta.rateRequestIds,
        responseLineIds: (dto.lines ?? []).map(
          (l) => l.vendorRateResponseLineId,
        ),
      });

      const lockedCosting = await this.lockCostingForUpdate(tx, costingId);
      const lockedVersion = await this.lockCostingVersionForUpdate(
        tx,
        costingId,
        versionId,
      );

      if (
        lockedVersion.status !== CostingVersionStatus.DRAFT ||
        lockedVersion.is_locked
      ) {
        throw new ConflictException(
          `CostingVersion ${versionId} cannot be updated (status: ${lockedVersion.status}, isLocked: ${lockedVersion.is_locked})`,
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

      let resolvedLines: ResolvedCostingLineData[];
      if (dto.lines !== undefined) {
        resolvedLines = await this.resolveAndValidateLines(
          tx,
          lockedCosting.enquiry_id,
          dto.lines,
          currencyMap,
        );

        await tx.costingLine.deleteMany({
          where: { costingVersionId: versionId },
        });
        if (resolvedLines.length > 0) {
          await tx.costingLine.createMany({
            data: resolvedLines.map((l) => ({
              costingVersionId: versionId,
              lineNo: l.lineNo,
              chargeCodeId: l.chargeCodeId,
              vendorId: l.vendorId,
              vendorRateResponseLineId: l.vendorRateResponseLineId,
              buyingRate: l.buyingRate,
              margin: l.margin,
              sellingRate: l.sellingRate,
              currencyId: l.currencyId,
              exchangeRateSnapshot: l.exchangeRateSnapshot,
            })),
          });
        }
      } else {
        const existingLines = await tx.costingLine.findMany({
          where: { costingVersionId: versionId },
          orderBy: { lineNo: 'asc' },
        });
        resolvedLines = existingLines.map((l) => ({
          lineNo: l.lineNo,
          chargeCodeId: l.chargeCodeId,
          vendorId: l.vendorId,
          vendorRateResponseLineId: l.vendorRateResponseLineId,
          buyingRate: l.buyingRate,
          margin: l.margin,
          sellingRate: l.sellingRate,
          currencyId: l.currencyId,
          exchangeRateSnapshot: l.exchangeRateSnapshot,
        }));
      }

      const totals = this.computeVersionTotals(
        resolvedLines,
        headerCurrency,
        headerFx,
      );

      const effectiveMarginPercentInput =
        dto.marginPercent !== undefined
          ? dto.marginPercent
          : !totals.marginAmount.eq(0) &&
              new Prisma.Decimal(lockedVersion.margin_percent).eq(0)
            ? undefined
            : new Prisma.Decimal(lockedVersion.margin_percent).toNumber();

      const nextMarginPercent = this.validateMarginPercent(
        effectiveMarginPercentInput,
        totals.marginAmount,
      );

      await tx.costingVersion.update({
        where: { id: versionId },
        data: {
          currencyId: nextCurrencyId,
          exchangeRateSnapshot: headerFx,
          totalBuying: totals.totalBuying,
          marginAmount: totals.marginAmount,
          marginPercent: nextMarginPercent,
          totalSelling: totals.totalSelling,
          validUntil: nextValidUntil,
        },
      });

      await this.writeAuditLog(tx, actorId, 'COSTING_VERSION_UPDATED', {
        entityType: 'CostingVersion',
        entityId: versionId,
        before: {
          currencyId: lockedVersion.currency_id,
          validUntil: lockedVersion.valid_until.toISOString().slice(0, 10),
        },
        after: {
          currencyId: nextCurrencyId,
          validUntil: nextValidUntil.toISOString().slice(0, 10),
          totalBuying: totals.totalBuying.toString(),
          totalSelling: totals.totalSelling.toString(),
          lineCount: resolvedLines.length,
        },
      });

      return tx.costing.findUniqueOrThrow({
        where: { id: costingId },
        select: COSTING_DETAIL_SELECT,
      });
    });
  }

  async submitVersionForApproval(
    costingId: string,
    versionId: string,
    actorId: string,
  ) {
    if (!this.approvalsService) {
      throw new UnprocessableEntityException(
        'ApprovalsService is not available for Costing submission',
      );
    }

    const version = await this.prisma.costingVersion.findFirst({
      where: { id: versionId, costingId },
      select: { id: true },
    });
    if (!version) {
      throw new NotFoundException(
        `CostingVersion ${versionId} not found for Costing ${costingId}`,
      );
    }

    const approvalRequest = await this.approvalsService.submitTargetApproval(
      ApprovalEntityType.COSTING_VERSION,
      versionId,
      actorId,
    );

    const updatedVersion = await this.prisma.costingVersion.findUniqueOrThrow({
      where: { id: versionId },
      select: {
        id: true,
        costingId: true,
        versionNo: true,
        status: true,
        isLocked: true,
      },
    });

    return {
      approvalRequest,
      costingVersion: updatedVersion,
    };
  }

  private validateLinesPayload(lines: CostingLineInputDto[]) {
    const seenLineNos = new Set<number>();
    for (const line of lines) {
      if (seenLineNos.has(line.lineNo)) {
        throw new BadRequestException(
          `Duplicate lineNo ${line.lineNo} in costing lines`,
        );
      }
      seenLineNos.add(line.lineNo);
    }
  }

  private parseUtcDate(value: string, fieldName: string): Date {
    const dateStr = value.slice(0, 10);
    const date = new Date(`${dateStr}T00:00:00.000Z`);
    if (Number.isNaN(date.getTime()) || date.toISOString().slice(0, 10) !== dateStr) {
      throw new BadRequestException(`${fieldName} is not a valid calendar date`);
    }
    return date;
  }

  private validateMarginPercent(
    value: number | undefined,
    marginAmount: Prisma.Decimal,
  ): Prisma.Decimal {
    if (marginAmount.eq(0)) {
      if (value === undefined) {
        return new Prisma.Decimal(0);
      }
      const dec = new Prisma.Decimal(value);
      if (!dec.eq(0)) {
        throw new UnprocessableEntityException(
          'marginPercent must be 0 when marginAmount is 0',
        );
      }
      return new Prisma.Decimal(0);
    }

    if (value === undefined) {
      throw new UnprocessableEntityException(
        'marginPercent is required when marginAmount is non-zero',
      );
    }

    const dec = new Prisma.Decimal(value);
    if (dec.abs().gt(999.9999)) {
      throw new BadRequestException(
        'marginPercent exceeds Decimal(7,4) precision bounds',
      );
    }
    if (marginAmount.gt(0) && dec.lt(0)) {
      throw new UnprocessableEntityException(
        'marginPercent cannot be negative when marginAmount is positive',
      );
    }
    if (marginAmount.lt(0) && dec.gt(0)) {
      throw new UnprocessableEntityException(
        'marginPercent cannot be positive when marginAmount is negative',
      );
    }
    return dec;
  }

  private async preReadResponseLineMeta(lines: CostingLineInputDto[]): Promise<{
    rateRequestIds: string[];
    vendorIds: string[];
  }> {
    const responseLineIds = Array.from(
      new Set(
        lines
          .map((l) => l.vendorRateResponseLineId)
          .filter((v): v is string => Boolean(v)),
      ),
    );
    if (responseLineIds.length === 0) {
      return { rateRequestIds: [], vendorIds: [] };
    }
    const rows = await this.prisma.vendorRateResponseLine.findMany({
      where: { id: { in: responseLineIds } },
      select: {
        rateResponse: {
          select: {
            recipient: {
              select: { rateRequestId: true, vendorId: true },
            },
          },
        },
      },
    });
    const rateRequestIds = Array.from(
      new Set(rows.map((r) => r.rateResponse.recipient.rateRequestId)),
    );
    const vendorIds = Array.from(
      new Set(
        rows
          .map((r) => r.rateResponse.recipient.vendorId)
          .filter((v): v is string => Boolean(v)),
      ),
    );
    return { rateRequestIds, vendorIds };
  }

  private async resolveAndValidateLines(
    tx: Prisma.TransactionClient,
    enquiryId: string,
    lines: CostingLineInputDto[],
    currencyMap: Map<string, LockedCurrencyRow>,
  ): Promise<ResolvedCostingLineData[]> {
    const resolved: ResolvedCostingLineData[] = [];

    for (const line of lines) {
      const lineCurrency = currencyMap.get(line.currencyId)!;
      const maxScale = Math.min(lineCurrency.decimal_places, 4);

      const buyingRate = new Prisma.Decimal(line.buyingRate);
      const sellingRate = new Prisma.Decimal(line.sellingRate);
      const margin =
        line.margin !== undefined
          ? new Prisma.Decimal(line.margin)
          : sellingRate.minus(buyingRate);

      if (buyingRate.decimalPlaces() > maxScale) {
        throw new UnprocessableEntityException(
          `buyingRate ${line.buyingRate} exceeds ${maxScale} decimal places for currency ${lineCurrency.code}`,
        );
      }
      if (sellingRate.decimalPlaces() > maxScale) {
        throw new UnprocessableEntityException(
          `sellingRate ${line.sellingRate} exceeds ${maxScale} decimal places for currency ${lineCurrency.code}`,
        );
      }
      if (margin.decimalPlaces() > maxScale) {
        throw new UnprocessableEntityException(
          `margin ${margin.toString()} exceeds ${maxScale} decimal places for currency ${lineCurrency.code}`,
        );
      }
      if (!buyingRate.plus(margin).eq(sellingRate)) {
        throw new UnprocessableEntityException(
          `Line ${line.lineNo} margin (${margin.toString()}) is inconsistent with buyingRate (${buyingRate.toString()}) and sellingRate (${sellingRate.toString()})`,
        );
      }

      let resolvedVendorId: string | null = line.vendorId ?? null;
      let resolvedLineFx: Prisma.Decimal;

      if (line.vendorRateResponseLineId) {
        const respLine = await tx.vendorRateResponseLine.findUnique({
          where: { id: line.vendorRateResponseLineId },
          include: {
            rateResponse: {
              select: {
                id: true,
                recipientId: true,
                revisionNo: true,
                currencyId: true,
                exchangeRateSnapshot: true,
                recipient: {
                  select: {
                    vendorId: true,
                    agentId: true,
                    rateRequest: { select: { enquiryId: true } },
                  },
                },
              },
            },
          },
        });

        if (!respLine) {
          throw new NotFoundException(
            `VendorRateResponseLine ${line.vendorRateResponseLineId} not found`,
          );
        }
        if (
          respLine.rateResponse.recipient.rateRequest.enquiryId !== enquiryId
        ) {
          throw new UnprocessableEntityException(
            `VendorRateResponseLine ${line.vendorRateResponseLineId} does not belong to SalesEnquiry ${enquiryId}`,
          );
        }
        if (!respLine.isSelected) {
          throw new UnprocessableEntityException(
            `VendorRateResponseLine ${line.vendorRateResponseLineId} is not selected`,
          );
        }

        const latestRevision = await tx.vendorRateResponse.findFirst({
          where: { recipientId: respLine.rateResponse.recipientId },
          orderBy: { revisionNo: 'desc' },
          select: { id: true, revisionNo: true },
        });
        if (
          !latestRevision ||
          latestRevision.id !== respLine.rateResponse.id
        ) {
          throw new UnprocessableEntityException(
            `VendorRateResponseLine ${line.vendorRateResponseLineId} belongs to superseded revision ${respLine.rateResponse.revisionNo}`,
          );
        }

        if (respLine.chargeCodeId !== line.chargeCodeId) {
          throw new UnprocessableEntityException(
            `CostingLine chargeCodeId ${line.chargeCodeId} does not match VendorRateResponseLine chargeCodeId ${respLine.chargeCodeId}`,
          );
        }
        if (respLine.currencyId !== line.currencyId) {
          throw new UnprocessableEntityException(
            `CostingLine currencyId ${line.currencyId} does not match VendorRateResponseLine currencyId ${respLine.currencyId}`,
          );
        }
        if (!buyingRate.eq(new Prisma.Decimal(respLine.amount))) {
          throw new UnprocessableEntityException(
            `CostingLine buyingRate (${buyingRate.toString()}) must equal VendorRateResponseLine amount (${respLine.amount.toString()})`,
          );
        }

        const responseFx = new Prisma.Decimal(
          respLine.rateResponse.exchangeRateSnapshot,
        );
        if (line.exchangeRateSnapshot !== undefined) {
          const suppliedFx = new Prisma.Decimal(line.exchangeRateSnapshot);
          if (!suppliedFx.eq(responseFx)) {
            throw new UnprocessableEntityException(
              `CostingLine exchangeRateSnapshot (${suppliedFx.toString()}) must equal VendorRateResponse exchangeRateSnapshot (${responseFx.toString()})`,
            );
          }
        }
        resolvedLineFx = responseFx;

        const recVendorId = respLine.rateResponse.recipient.vendorId;
        const recAgentId = respLine.rateResponse.recipient.agentId;

        if (recVendorId) {
          if (line.vendorId && line.vendorId !== recVendorId) {
            throw new UnprocessableEntityException(
              `CostingLine vendorId ${line.vendorId} does not match response Vendor ${recVendorId}`,
            );
          }
          // Lock & validate vendor if not already in initial lock set
          const vRows = await tx.$queryRaw<LockedActiveRow[]>`
            SELECT id, is_active FROM vendors WHERE id = ${recVendorId}::uuid FOR SHARE
          `;
          if (vRows.length === 0) {
            throw new NotFoundException(`Vendor ${recVendorId} not found`);
          }
          if (!vRows[0].is_active) {
            throw new UnprocessableEntityException(
              `Vendor ${recVendorId} is inactive`,
            );
          }
          resolvedVendorId = recVendorId;
        } else if (recAgentId) {
          if (line.vendorId) {
            throw new UnprocessableEntityException(
              `Cannot assign vendorId to an Agent rate response line ${line.vendorRateResponseLineId}`,
            );
          }
          resolvedVendorId = null;
        }
      } else {
        resolvedLineFx = await this.resolveExchangeRateSnapshot(
          tx,
          lineCurrency,
          line.exchangeRateSnapshot,
        );
      }

      resolved.push({
        lineNo: line.lineNo,
        chargeCodeId: line.chargeCodeId,
        vendorId: resolvedVendorId,
        vendorRateResponseLineId: line.vendorRateResponseLineId ?? null,
        buyingRate,
        margin,
        sellingRate,
        currencyId: line.currencyId,
        exchangeRateSnapshot: resolvedLineFx,
      });
    }

    return resolved;
  }

  private computeVersionTotals(
    lines: ResolvedCostingLineData[],
    headerCurrency: LockedCurrencyRow,
    headerFx: Prisma.Decimal,
  ): {
    totalBuying: Prisma.Decimal;
    marginAmount: Prisma.Decimal;
    totalSelling: Prisma.Decimal;
  } {
    const scale = Math.min(headerCurrency.decimal_places, 4);
    let totalBuying = new Prisma.Decimal(0);
    let totalSelling = new Prisma.Decimal(0);

    for (const line of lines) {
      if (line.currencyId === headerCurrency.id) {
        totalBuying = totalBuying.plus(line.buyingRate);
        totalSelling = totalSelling.plus(line.sellingRate);
      } else {
        const lineBuyingInHeader = line.buyingRate
          .mul(line.exchangeRateSnapshot)
          .div(headerFx)
          .toDecimalPlaces(scale);
        const lineSellingInHeader = line.sellingRate
          .mul(line.exchangeRateSnapshot)
          .div(headerFx)
          .toDecimalPlaces(scale);
        totalBuying = totalBuying.plus(lineBuyingInHeader);
        totalSelling = totalSelling.plus(lineSellingInHeader);
      }
    }

    totalBuying = totalBuying.toDecimalPlaces(scale);
    totalSelling = totalSelling.toDecimalPlaces(scale);
    const marginAmount = totalSelling.minus(totalBuying).toDecimalPlaces(scale);

    return { totalBuying, marginAmount, totalSelling };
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
          'Base-currency costing must have exchangeRateSnapshot = 1',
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

  private async lockMasterRefsForCosting(
    tx: Prisma.TransactionClient,
    refs: {
      enquiryId: string;
      requireOpenEnquiry: boolean;
      currencyIds: string[];
      chargeCodeIds: string[];
      vendorIds: Array<string | null | undefined>;
      rateRequestIds?: string[];
      responseLineIds: Array<string | null | undefined>;
    },
  ): Promise<{ currencyMap: Map<string, LockedCurrencyRow> }> {
    // Canonical lock order:
    // SalesEnquiry -> Currencies -> ChargeCodes -> Vendors -> VendorRateRequests -> VendorRateResponseLines (all FOR SHARE)
    const enqRows = await tx.$queryRaw<LockedEnquiryRow[]>`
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
        `SalesEnquiry ${refs.enquiryId} is ${enq.status} and cannot accept a new Costing`,
      );
    }
    if (!refs.requireOpenEnquiry && enq.status === EnquiryStatus.CANCELLED) {
      throw new ConflictException(
        `SalesEnquiry ${refs.enquiryId} is CANCELLED`,
      );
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

    const sortedVendors = Array.from(
      new Set(refs.vendorIds.filter((v): v is string => Boolean(v))),
    ).sort();
    for (const vId of sortedVendors) {
      const rows = await tx.$queryRaw<LockedActiveRow[]>`
        SELECT id, is_active FROM vendors WHERE id = ${vId}::uuid FOR SHARE
      `;
      if (rows.length === 0) {
        throw new NotFoundException(`Vendor ${vId} not found`);
      }
      if (!rows[0].is_active) {
        throw new UnprocessableEntityException(`Vendor ${vId} is inactive`);
      }
    }

    const sortedRateRequests = Array.from(
      new Set(refs.rateRequestIds ?? []),
    ).sort();
    for (const rrId of sortedRateRequests) {
      await tx.$queryRaw<Array<{ id: string }>>`
        SELECT id FROM vendor_rate_requests WHERE id = ${rrId}::uuid FOR SHARE
      `;
    }

    const sortedResponseLines = Array.from(
      new Set(refs.responseLineIds.filter((v): v is string => Boolean(v))),
    ).sort();
    for (const rlId of sortedResponseLines) {
      const rows = await tx.$queryRaw<Array<{ id: string }>>`
        SELECT id FROM vendor_rate_response_lines WHERE id = ${rlId}::uuid FOR SHARE
      `;
      if (rows.length === 0) {
        throw new NotFoundException(
          `VendorRateResponseLine ${rlId} not found`,
        );
      }
    }

    return { currencyMap };
  }

  private async lockCostingForUpdate(
    tx: Prisma.TransactionClient,
    id: string,
  ): Promise<LockedCostingRow> {
    const rows = await tx.$queryRaw<LockedCostingRow[]>`
      SELECT id, costing_no, enquiry_id, current_version_id
      FROM costings
      WHERE id = ${id}::uuid
      FOR UPDATE
    `;
    const locked = rows[0];
    if (!locked) {
      throw new NotFoundException(`Costing ${id} not found`);
    }
    return locked;
  }

  private async lockCostingVersionForUpdate(
    tx: Prisma.TransactionClient,
    costingId: string,
    versionId: string,
  ): Promise<LockedCostingVersionRow> {
    const rows = await tx.$queryRaw<LockedCostingVersionRow[]>`
      SELECT
        id,
        costing_id,
        version_no,
        currency_id,
        exchange_rate_snapshot,
        margin_percent,
        valid_until,
        status,
        is_locked
      FROM costing_versions
      WHERE id = ${versionId}::uuid
        AND costing_id = ${costingId}::uuid
      FOR UPDATE
    `;
    const locked = rows[0];
    if (!locked) {
      throw new NotFoundException(
        `CostingVersion ${versionId} not found for Costing ${costingId}`,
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
        module: 'COSTINGS',
        action,
        description: JSON.stringify(details),
      },
    });
  }
}
