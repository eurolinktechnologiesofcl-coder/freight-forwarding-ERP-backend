import {
  BadRequestException,
  ConflictException,
  Injectable,
  NotFoundException,
  UnprocessableEntityException,
} from '@nestjs/common';
import { Prisma, RateRequestStatus } from '@prisma/client';
import { PrismaService } from '../database/prisma.service.js';
import type { RecordRateResponseDto } from './dto/record-rate-response.dto.js';
import type { SelectRateResponseLineDto } from './dto/select-rate-response-line.dto.js';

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

interface LockedRateRequestRow {
  id: string;
  request_no: string;
  status: RateRequestStatus;
  due_by: Date | null;
}

interface LockedRecipientRow {
  id: string;
  rate_request_id: string;
  vendor_id: string | null;
  agent_id: string | null;
  recipient_email: string;
}

interface LockedRequestItemRow {
  id: string;
  rate_request_id: string;
  line_no: number;
  charge_code_id: string;
}

const RESPONSE_INCLUDE = {
  currency: {
    select: { id: true, code: true, symbol: true, decimalPlaces: true },
  },
  recordedBy: {
    select: { id: true, name: true, email: true },
  },
  recipient: {
    select: {
      id: true,
      vendorId: true,
      agentId: true,
      recipientEmail: true,
      vendor: { select: { id: true, code: true, name: true } },
      agent: { select: { id: true, code: true, name: true } },
    },
  },
  lines: {
    orderBy: [{ rateRequestItem: { lineNo: 'asc' } }, { id: 'asc' }],
    select: {
      id: true,
      rateResponseId: true,
      rateRequestItemId: true,
      chargeCodeId: true,
      amount: true,
      currencyId: true,
      isSelected: true,
      notes: true,
      chargeCode: { select: { id: true, code: true, name: true } },
      currency: { select: { id: true, code: true, decimalPlaces: true } },
      rateRequestItem: {
        select: { id: true, lineNo: true, quantity: true, description: true },
      },
    },
  },
} satisfies Prisma.VendorRateResponseInclude;

@Injectable()
export class RateResponsesService {
  constructor(private readonly prisma: PrismaService) {}

  async recordResponse(
    rateRequestId: string,
    recipientId: string,
    dto: RecordRateResponseDto,
    actorId: string,
  ) {
    // Validate unique rateRequestItemId per response revision & header/line currency consistency
    const seenItems = new Set<string>();
    for (const line of dto.lines) {
      if (seenItems.has(line.rateRequestItemId)) {
        throw new BadRequestException(
          `Duplicate rateRequestItemId ${line.rateRequestItemId} in response lines`,
        );
      }
      seenItems.add(line.rateRequestItemId);

      if (line.currencyId !== dto.currencyId) {
        throw new UnprocessableEntityException(
          `Response line currencyId ${line.currencyId} must match header currencyId ${dto.currencyId}`,
        );
      }
    }

    const receivedAt = dto.receivedAt ? new Date(dto.receivedAt) : new Date();
    const validUntil = dto.validUntil
      ? new Date(`${dto.validUntil.slice(0, 10)}T00:00:00.000Z`)
      : null;

    // Preliminary read for party IDs so Vendor/Agent FOR SHARE locks can be acquired
    // before VendorRateRequest FOR UPDATE (matching RateRequestsService canonical lock order).
    const preRecipient = await this.prisma.vendorRateRequestRecipient.findFirst({
      where: { id: recipientId, rateRequestId },
      select: { id: true, vendorId: true, agentId: true },
    });
    if (!preRecipient) {
      throw new NotFoundException(
        `VendorRateRequestRecipient ${recipientId} not found for VendorRateRequest ${rateRequestId}`,
      );
    }

    return this.prisma.$transaction(async (tx) => {
      // Canonical lock order compatible with RateRequestsService:
      // Currencies -> ChargeCodes -> Vendor/Agent -> VendorRateRequest (FOR UPDATE) -> Recipient -> Items
      const currencyMap = await this.lockAndValidateActiveCurrencies(tx, [
        dto.currencyId,
        ...dto.lines.map((l) => l.currencyId),
      ]);
      const headerCurrency = currencyMap.get(dto.currencyId)!;

      await this.lockAndValidateActiveChargeCodes(
        tx,
        dto.lines.map((l) => l.chargeCodeId),
      );

      if (preRecipient.vendorId) {
        await this.lockAndValidateActiveParty(
          tx,
          'vendors',
          preRecipient.vendorId,
          'Vendor',
        );
      }
      if (preRecipient.agentId) {
        await this.lockAndValidateActiveParty(
          tx,
          'agents',
          preRecipient.agentId,
          'Agent',
        );
      }

      const lockedRequest = await this.lockRateRequestForUpdate(
        tx,
        rateRequestId,
      );
      if (lockedRequest.status !== RateRequestStatus.SENT) {
        throw new ConflictException(
          `Cannot record response for VendorRateRequest ${rateRequestId} with status ${lockedRequest.status} (must be SENT)`,
        );
      }

      const recipient = await this.lockRecipientForShare(
        tx,
        rateRequestId,
        recipientId,
      );

      // Revalidate party if preliminary read differed prior to acquiring locks
      if (recipient.vendor_id && recipient.vendor_id !== preRecipient.vendorId) {
        await this.lockAndValidateActiveParty(
          tx,
          'vendors',
          recipient.vendor_id,
          'Vendor',
        );
      }
      if (recipient.agent_id && recipient.agent_id !== preRecipient.agentId) {
        await this.lockAndValidateActiveParty(
          tx,
          'agents',
          recipient.agent_id,
          'Agent',
        );
      }

      const itemRows = await tx.$queryRaw<LockedRequestItemRow[]>`
        SELECT id, rate_request_id, line_no, charge_code_id
        FROM vendor_rate_request_items
        WHERE rate_request_id = ${rateRequestId}::uuid
        ORDER BY line_no ASC, id ASC
        FOR SHARE
      `;
      const itemById = new Map(itemRows.map((row) => [row.id, row]));

      const maxScale = Math.min(headerCurrency.decimal_places, 4);
      let totalQuotedAmount = new Prisma.Decimal(0);

      for (const line of dto.lines) {
        const reqItem = itemById.get(line.rateRequestItemId);
        if (!reqItem) {
          throw new UnprocessableEntityException(
            `VendorRateRequestItem ${line.rateRequestItemId} does not belong to VendorRateRequest ${rateRequestId}`,
          );
        }
        if (reqItem.charge_code_id !== line.chargeCodeId) {
          throw new UnprocessableEntityException(
            `Response line chargeCodeId ${line.chargeCodeId} does not match item ${line.rateRequestItemId} chargeCodeId ${reqItem.charge_code_id}`,
          );
        }

        const amountDecimal = new Prisma.Decimal(line.amount);
        if (amountDecimal.decimalPlaces() > maxScale) {
          throw new UnprocessableEntityException(
            `Amount ${line.amount} exceeds allowed ${maxScale} decimal places for currency ${headerCurrency.code}`,
          );
        }
        totalQuotedAmount = totalQuotedAmount.plus(amountDecimal);
      }

      const exchangeRateSnapshot = await this.resolveExchangeRateSnapshot(
        tx,
        headerCurrency,
        dto.exchangeRateSnapshot,
        receivedAt,
      );

      const latest = await tx.vendorRateResponse.findFirst({
        where: { recipientId },
        orderBy: { revisionNo: 'desc' },
        select: { revisionNo: true },
      });
      const nextRevisionNo = (latest?.revisionNo ?? 0) + 1;

      const staleSelectedLines = await tx.vendorRateResponseLine.findMany({
        where: {
          isSelected: true,
          rateResponse: { recipientId },
        },
        orderBy: [{ id: 'asc' }],
        select: {
          id: true,
          rateRequestItemId: true,
          rateResponse: { select: { id: true, revisionNo: true } },
        },
      });

      if (staleSelectedLines.length > 0) {
        await tx.vendorRateResponseLine.updateMany({
          where: { id: { in: staleSelectedLines.map((s) => s.id) } },
          data: { isSelected: false },
        });

        for (const stale of staleSelectedLines) {
          await this.writeAuditLog(
            tx,
            actorId,
            'RATE_RESPONSE_LINE_DESELECTED',
            {
              entityType: 'VendorRateRequestItem',
              entityId: stale.rateRequestItemId,
              before: {
                rateRequestId,
                recipientId,
                selectedRateResponseLineId: stale.id,
                rateResponseId: stale.rateResponse.id,
                revisionNo: stale.rateResponse.revisionNo,
              },
              after: {
                rateRequestId,
                recipientId,
                selectedRateResponseLineId: null,
                supersededByRevisionNo: nextRevisionNo,
              },
            },
          );
        }
      }

      const created = await tx.vendorRateResponse.create({
        data: {
          recipientId,
          revisionNo: nextRevisionNo,
          currencyId: dto.currencyId,
          exchangeRateSnapshot,
          totalQuotedAmount,
          validUntil,
          receivedAt,
          recordedById: actorId,
          lines: {
            create: dto.lines.map((line) => ({
              rateRequestItemId: line.rateRequestItemId,
              chargeCodeId: line.chargeCodeId,
              amount: new Prisma.Decimal(line.amount),
              currencyId: line.currencyId,
              isSelected: false,
              notes: line.notes ?? null,
            })),
          },
        },
        include: RESPONSE_INCLUDE,
      });

      await this.writeAuditLog(tx, actorId, 'RATE_RESPONSE_RECORDED', {
        entityType: 'VendorRateResponse',
        entityId: created.id,
        after: {
          rateRequestId,
          recipientId,
          revisionNo: created.revisionNo,
          currencyId: created.currencyId,
          totalQuotedAmount: created.totalQuotedAmount.toString(),
          lineCount: created.lines.length,
        },
      });

      return created;
    });
  }

  async listResponses(rateRequestId: string) {
    const request = await this.prisma.vendorRateRequest.findUnique({
      where: { id: rateRequestId },
      select: {
        id: true,
        requestNo: true,
        enquiryId: true,
        mode: true,
        status: true,
        dueBy: true,
        recipients: {
          orderBy: [{ createdAt: 'asc' }, { id: 'asc' }],
          select: {
            id: true,
            vendorId: true,
            agentId: true,
            recipientEmail: true,
            sentAt: true,
            vendor: { select: { id: true, code: true, name: true } },
            agent: { select: { id: true, code: true, name: true } },
            responses: {
              orderBy: [{ revisionNo: 'desc' }, { id: 'asc' }],
              include: {
                currency: {
                  select: { id: true, code: true, symbol: true, decimalPlaces: true },
                },
                recordedBy: {
                  select: { id: true, name: true, email: true },
                },
                lines: {
                  orderBy: [{ rateRequestItem: { lineNo: 'asc' } }, { id: 'asc' }],
                  select: {
                    id: true,
                    rateRequestItemId: true,
                    chargeCodeId: true,
                    amount: true,
                    currencyId: true,
                    isSelected: true,
                    notes: true,
                    chargeCode: { select: { id: true, code: true, name: true } },
                    currency: { select: { id: true, code: true, decimalPlaces: true } },
                    rateRequestItem: {
                      select: { id: true, lineNo: true, quantity: true, description: true },
                    },
                  },
                },
              },
            },
          },
        },
      },
    });

    if (!request) {
      throw new NotFoundException(`VendorRateRequest ${rateRequestId} not found`);
    }

    return request;
  }

  async compareRates(rateRequestId: string) {
    const request = await this.prisma.vendorRateRequest.findUnique({
      where: { id: rateRequestId },
      select: {
        id: true,
        requestNo: true,
        enquiryId: true,
        mode: true,
        status: true,
        dueBy: true,
        items: {
          orderBy: [{ lineNo: 'asc' }, { id: 'asc' }],
          select: {
            id: true,
            lineNo: true,
            chargeCodeId: true,
            description: true,
            quantity: true,
            containerTypeId: true,
            chargeCode: { select: { id: true, code: true, name: true } },
            containerType: { select: { id: true, code: true, name: true } },
          },
        },
        recipients: {
          orderBy: [{ createdAt: 'asc' }, { id: 'asc' }],
          select: {
            id: true,
            vendorId: true,
            agentId: true,
            recipientEmail: true,
            vendor: { select: { id: true, code: true, name: true } },
            agent: { select: { id: true, code: true, name: true } },
            responses: {
              orderBy: [{ revisionNo: 'desc' }, { id: 'asc' }],
              take: 1,
              include: {
                currency: { select: { id: true, code: true, decimalPlaces: true } },
                lines: {
                  select: {
                    id: true,
                    rateRequestItemId: true,
                    chargeCodeId: true,
                    amount: true,
                    currencyId: true,
                    isSelected: true,
                    notes: true,
                    currency: { select: { id: true, code: true, decimalPlaces: true } },
                  },
                },
              },
            },
          },
        },
      },
    });

    if (!request) {
      throw new NotFoundException(`VendorRateRequest ${rateRequestId} not found`);
    }

    const todayUtcStr = new Date().toISOString().slice(0, 10);
    const totalItemCount = request.items.length;

    const recipientSummaries = request.recipients.map((rec) => {
      const latest = rec.responses[0] ?? null;
      const isPartial = latest
        ? latest.lines.length < totalItemCount
        : false;
      const isExpired = latest?.validUntil
        ? latest.validUntil.toISOString().slice(0, 10) < todayUtcStr
        : false;
      const isLate =
        latest && request.dueBy
          ? latest.receivedAt.getTime() > request.dueBy.getTime()
          : false;

      return {
        recipientId: rec.id,
        partyType: rec.vendorId ? ('VENDOR' as const) : ('AGENT' as const),
        vendor: rec.vendor,
        agent: rec.agent,
        recipientEmail: rec.recipientEmail,
        latestResponse: latest
          ? {
              id: latest.id,
              revisionNo: latest.revisionNo,
              currency: latest.currency,
              totalQuotedAmount: latest.totalQuotedAmount,
              validUntil: latest.validUntil,
              receivedAt: latest.receivedAt,
              isPartial,
              isExpired,
              isLate,
            }
          : null,
      };
    });

    const items = request.items.map((item) => {
      const quotes: Array<{
        recipientId: string;
        partyType: 'VENDOR' | 'AGENT';
        vendor: { id: string; code: string; name: string } | null;
        agent: { id: string; code: string; name: string } | null;
        recipientEmail: string;
        rateResponseId: string;
        revisionNo: number;
        rateResponseLineId: string;
        amount: Prisma.Decimal;
        currencyId: string;
        currencyCode: string;
        isSelected: boolean;
        isPartial: boolean;
        isExpired: boolean;
        isLate: boolean;
        notes: string | null;
      }> = [];

      for (const rec of request.recipients) {
        const latest = rec.responses[0];
        if (!latest) continue;
        const line = latest.lines.find((l) => l.rateRequestItemId === item.id);
        if (!line) continue;

        const isPartial = latest.lines.length < totalItemCount;
        const isExpired = latest.validUntil
          ? latest.validUntil.toISOString().slice(0, 10) < todayUtcStr
          : false;
        const isLate = request.dueBy
          ? latest.receivedAt.getTime() > request.dueBy.getTime()
          : false;

        quotes.push({
          recipientId: rec.id,
          partyType: rec.vendorId ? 'VENDOR' : 'AGENT',
          vendor: rec.vendor,
          agent: rec.agent,
          recipientEmail: rec.recipientEmail,
          rateResponseId: latest.id,
          revisionNo: latest.revisionNo,
          rateResponseLineId: line.id,
          amount: line.amount,
          currencyId: line.currencyId,
          currencyCode: line.currency.code,
          isSelected: line.isSelected,
          isPartial,
          isExpired,
          isLate,
          notes: line.notes,
        });
      }

      const distinctCurrencies = Array.from(
        new Set(quotes.map((q) => q.currencyCode)),
      ).sort();
      const selectedQuote = quotes.find((q) => q.isSelected) ?? null;

      return {
        rateRequestItemId: item.id,
        lineNo: item.lineNo,
        chargeCode: item.chargeCode,
        description: item.description,
        quantity: item.quantity,
        containerType: item.containerType,
        hasResponse: quotes.length > 0,
        selectedRateResponseLineId: selectedQuote?.rateResponseLineId ?? null,
        distinctCurrencies,
        hasIncomparableCurrencies: distinctCurrencies.length > 1,
        quotes,
      };
    });

    return {
      rateRequestId: request.id,
      requestNo: request.requestNo,
      enquiryId: request.enquiryId,
      mode: request.mode,
      status: request.status,
      dueBy: request.dueBy,
      recipients: recipientSummaries,
      items,
    };
  }

  async selectResponseLine(
    rateRequestId: string,
    itemId: string,
    dto: SelectRateResponseLineDto,
    actorId: string,
  ) {
    return this.prisma.$transaction(async (tx) => {
      const lockedRequest = await this.lockRateRequestForUpdate(
        tx,
        rateRequestId,
      );
      if (
        lockedRequest.status !== RateRequestStatus.SENT &&
        lockedRequest.status !== RateRequestStatus.CLOSED
      ) {
        throw new ConflictException(
          `Cannot select response lines when VendorRateRequest ${rateRequestId} is ${lockedRequest.status}`,
        );
      }

      const itemRows = await tx.$queryRaw<LockedRequestItemRow[]>`
        SELECT id, rate_request_id, line_no, charge_code_id
        FROM vendor_rate_request_items
        WHERE id = ${itemId}::uuid
          AND rate_request_id = ${rateRequestId}::uuid
        FOR SHARE
      `;
      if (itemRows.length === 0) {
        throw new NotFoundException(
          `VendorRateRequestItem ${itemId} not found for VendorRateRequest ${rateRequestId}`,
        );
      }

      const previouslySelected = await tx.vendorRateResponseLine.findFirst({
        where: { rateRequestItemId: itemId, isSelected: true },
        select: { id: true },
      });

      if (dto.rateResponseLineId === null) {
        await tx.vendorRateResponseLine.updateMany({
          where: { rateRequestItemId: itemId, isSelected: true },
          data: { isSelected: false },
        });

        await this.writeAuditLog(tx, actorId, 'RATE_RESPONSE_LINE_DESELECTED', {
          entityType: 'VendorRateRequestItem',
          entityId: itemId,
          before: {
            rateRequestId,
            selectedRateResponseLineId: previouslySelected?.id ?? null,
          },
          after: {
            rateRequestId,
            selectedRateResponseLineId: null,
          },
        });

        return {
          rateRequestId,
          rateRequestItemId: itemId,
          selectedRateResponseLineId: null,
        };
      }

      const targetLine = await tx.vendorRateResponseLine.findUnique({
        where: { id: dto.rateResponseLineId },
        include: {
          rateResponse: {
            select: {
              id: true,
              recipientId: true,
              revisionNo: true,
              recipient: { select: { rateRequestId: true } },
            },
          },
        },
      });
      if (
        !targetLine ||
        targetLine.rateResponse.recipient.rateRequestId !== rateRequestId ||
        targetLine.rateRequestItemId !== itemId
      ) {
        throw new UnprocessableEntityException(
          `VendorRateResponseLine ${dto.rateResponseLineId} does not belong to item ${itemId} on VendorRateRequest ${rateRequestId}`,
        );
      }

      const latestForRecipient = await tx.vendorRateResponse.findFirst({
        where: { recipientId: targetLine.rateResponse.recipientId },
        orderBy: { revisionNo: 'desc' },
        select: { id: true, revisionNo: true },
      });
      if (
        !latestForRecipient ||
        latestForRecipient.id !== targetLine.rateResponse.id
      ) {
        throw new ConflictException(
          `Cannot select line from superseded revision ${targetLine.rateResponse.revisionNo}; select from latest revision ${latestForRecipient?.revisionNo ?? ''}`,
        );
      }

      await tx.vendorRateResponseLine.updateMany({
        where: { rateRequestItemId: itemId, isSelected: true },
        data: { isSelected: false },
      });

      const selected = await tx.vendorRateResponseLine.update({
        where: { id: dto.rateResponseLineId },
        data: { isSelected: true },
      });

      await this.writeAuditLog(tx, actorId, 'RATE_RESPONSE_LINE_SELECTED', {
        entityType: 'VendorRateRequestItem',
        entityId: itemId,
        before: {
          rateRequestId,
          selectedRateResponseLineId: previouslySelected?.id ?? null,
        },
        after: {
          rateRequestId,
          selectedRateResponseLineId: selected.id,
          rateResponseId: targetLine.rateResponse.id,
          revisionNo: targetLine.rateResponse.revisionNo,
        },
      });

      return {
        rateRequestId,
        rateRequestItemId: itemId,
        selectedRateResponseLineId: selected.id,
      };
    });
  }

  private async resolveExchangeRateSnapshot(
    tx: Prisma.TransactionClient,
    headerCurrency: LockedCurrencyRow,
    explicitRate: number | undefined,
    asOf: Date,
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
      headerCurrency.is_base ||
      (baseCurrency ? baseCurrency.id === headerCurrency.id : false);

    if (isBase) {
      if (explicitRate !== undefined && explicitRate !== 1) {
        throw new UnprocessableEntityException(
          'Base-currency response must have exchangeRateSnapshot = 1',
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
      const effectiveRate = await tx.exchangeRate.findFirst({
        where: {
          fromCurrencyId: headerCurrency.id,
          toCurrencyId: baseCurrency.id,
          effectiveFrom: { lte: asOf },
          OR: [{ effectiveTo: null }, { effectiveTo: { gt: asOf } }],
        },
        orderBy: [{ effectiveFrom: 'desc' }, { id: 'asc' }],
        select: { rate: true },
      });
      if (effectiveRate) {
        return new Prisma.Decimal(effectiveRate.rate);
      }
    }

    throw new UnprocessableEntityException(
      `exchangeRateSnapshot is required when no effective ExchangeRate exists for currency ${headerCurrency.code}`,
    );
  }

  private async lockAndValidateActiveCurrencies(
    tx: Prisma.TransactionClient,
    currencyIds: string[],
  ): Promise<Map<string, LockedCurrencyRow>> {
    const sorted = Array.from(new Set(currencyIds)).sort();
    const byId = new Map<string, LockedCurrencyRow>();
    for (const id of sorted) {
      const rows = await tx.$queryRaw<LockedCurrencyRow[]>`
        SELECT id, code, decimal_places, is_base, is_active
        FROM currencies
        WHERE id = ${id}::uuid
        FOR SHARE
      `;
      if (rows.length === 0) {
        throw new NotFoundException(`Currency ${id} not found`);
      }
      if (!rows[0].is_active) {
        throw new UnprocessableEntityException(`Currency ${id} is inactive`);
      }
      byId.set(id, rows[0]);
    }
    return byId;
  }

  private async lockAndValidateActiveChargeCodes(
    tx: Prisma.TransactionClient,
    chargeCodeIds: string[],
  ) {
    const sorted = Array.from(new Set(chargeCodeIds)).sort();
    for (const id of sorted) {
      const rows = await tx.$queryRaw<LockedActiveRow[]>`
        SELECT id, is_active
        FROM charge_codes
        WHERE id = ${id}::uuid
        FOR SHARE
      `;
      if (rows.length === 0) {
        throw new NotFoundException(`ChargeCode ${id} not found`);
      }
      if (!rows[0].is_active) {
        throw new UnprocessableEntityException(`ChargeCode ${id} is inactive`);
      }
    }
  }

  private async lockRateRequestForUpdate(
    tx: Prisma.TransactionClient,
    id: string,
  ): Promise<LockedRateRequestRow> {
    const rows = await tx.$queryRaw<LockedRateRequestRow[]>`
      SELECT id, request_no, status, due_by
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

  private async lockRecipientForShare(
    tx: Prisma.TransactionClient,
    rateRequestId: string,
    recipientId: string,
  ): Promise<LockedRecipientRow> {
    const rows = await tx.$queryRaw<LockedRecipientRow[]>`
      SELECT id, rate_request_id, vendor_id, agent_id, recipient_email
      FROM vendor_rate_request_recipients
      WHERE id = ${recipientId}::uuid
        AND rate_request_id = ${rateRequestId}::uuid
      FOR SHARE
    `;
    const locked = rows[0];
    if (!locked) {
      throw new NotFoundException(
        `VendorRateRequestRecipient ${recipientId} not found for VendorRateRequest ${rateRequestId}`,
      );
    }
    return locked;
  }

  private async lockAndValidateActiveParty(
    tx: Prisma.TransactionClient,
    tableName: 'vendors' | 'agents',
    id: string,
    label: string,
  ) {
    const rows =
      tableName === 'vendors'
        ? await tx.$queryRaw<LockedActiveRow[]>`
            SELECT id, is_active FROM vendors WHERE id = ${id}::uuid FOR SHARE
          `
        : await tx.$queryRaw<LockedActiveRow[]>`
            SELECT id, is_active FROM agents WHERE id = ${id}::uuid FOR SHARE
          `;
    if (rows.length === 0) {
      throw new NotFoundException(`${label} ${id} not found`);
    }
    if (!rows[0].is_active) {
      throw new UnprocessableEntityException(`${label} ${id} is inactive`);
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
        module: 'RATE_RESPONSES',
        action,
        description: JSON.stringify(details),
      },
    });
  }
}
