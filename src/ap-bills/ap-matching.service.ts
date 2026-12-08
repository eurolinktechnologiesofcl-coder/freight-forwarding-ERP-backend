import { Injectable, NotFoundException } from '@nestjs/common';
import { ApBillMatchStatus, Prisma } from '@prisma/client';
import { PrismaService } from '../database/prisma.service.js';
import type { OverrideApMatchDto, UpdateApToleranceDto } from './dto/ap-matching.dto.js';

const AP_TOLERANCE_SETTING_KEY = 'ap.matching.tolerance';

export interface ApToleranceConfig {
  percentTolerance: number;
  amountTolerance: number;
}

const DEFAULT_TOLERANCE: ApToleranceConfig = {
  percentTolerance: 2,
  amountTolerance: 10,
};

@Injectable()
export class ApMatchingService {
  constructor(private readonly prisma: PrismaService) {}

  async getToleranceConfig(): Promise<ApToleranceConfig> {
    const setting = await this.prisma.systemSetting.findUnique({
      where: { key: AP_TOLERANCE_SETTING_KEY },
    });
    if (!setting) {
      return DEFAULT_TOLERANCE;
    }
    const parsed =
      setting.valueJson && typeof setting.valueJson === 'object'
        ? (setting.valueJson as Partial<ApToleranceConfig>)
        : {};
    return {
      percentTolerance:
        typeof parsed.percentTolerance === 'number'
          ? parsed.percentTolerance
          : DEFAULT_TOLERANCE.percentTolerance,
      amountTolerance:
        typeof parsed.amountTolerance === 'number'
          ? parsed.amountTolerance
          : DEFAULT_TOLERANCE.amountTolerance,
    };
  }

  async updateToleranceConfig(
    dto: UpdateApToleranceDto,
    actorId: string,
  ): Promise<ApToleranceConfig> {
    const nextConfig: ApToleranceConfig = {
      percentTolerance: Number(dto.percentTolerance),
      amountTolerance: Number(dto.amountTolerance),
    };

    await this.prisma.$transaction(async (tx) => {
      await tx.systemSetting.upsert({
        where: { key: AP_TOLERANCE_SETTING_KEY },
        create: {
          key: AP_TOLERANCE_SETTING_KEY,
          valueJson: nextConfig as unknown as Prisma.InputJsonValue,
          description: 'AP three-way matching variance tolerance rules (% and flat amount)',
          updatedById: actorId,
        },
        update: {
          valueJson: nextConfig as unknown as Prisma.InputJsonValue,
          updatedById: actorId,
        },
      });

      await tx.auditLog.create({
        data: {
          userId: actorId,
          module: 'AP_BILLS',
          action: 'AP_TOLERANCE_UPDATED',
          description: `Updated AP matching tolerance: ${nextConfig.percentTolerance}% / ${nextConfig.amountTolerance}`,
        },
      });
    });

    return nextConfig;
  }

  async runThreeWayMatch(billId: string, actorId: string) {
    const bill = await this.prisma.apBill.findUnique({
      where: { id: billId },
      include: {
        job: {
          include: {
            carrierBookings: true,
            transports: true,
            additionalCosts: true,
            budgetLines: true,
            milestones: true,
            proofOfDeliveries: true,
          },
        },
        lines: true,
      },
    });
    if (!bill) {
      throw new NotFoundException(`AP bill ${billId} not found`);
    }

    const tolerance = await this.getToleranceConfig();
    const billAmount = Number(bill.totalAmount);

    if (!bill.job) {
      const notes = 'No Job linked to this vendor bill for three-way matching.';
      const updated = await this.persistMatchResult(
        billId,
        ApBillMatchStatus.MISMATCHED,
        notes,
        actorId,
      );
      return {
        billId: updated.id,
        matchStatus: updated.matchStatus,
        matchNotes: updated.matchNotes,
        expectedCost: 0,
        billAmount,
        varianceAmount: billAmount,
        variancePercent: 100,
        tolerance,
        legs: {
          bookingConfirmed: false,
          operationsConfirmed: false,
          invoiceWithinTolerance: false,
        },
      };
    }

    const carrierCost = bill.job.carrierBookings.reduce(
      (sum, cb) => sum + Number(cb.committedCost ?? 0),
      0,
    );
    const additionalCost = bill.job.additionalCosts.reduce(
      (sum, ac) => sum + Number(ac.amount ?? 0),
      0,
    );
    const budgetCost = bill.job.budgetLines.reduce(
      (sum, bl) => sum + Number(bl.budgetCost ?? 0),
      0,
    );

    const expectedCost =
      carrierCost + additionalCost > 0 ? carrierCost + additionalCost : budgetCost;

    const bookingConfirmed =
      bill.job.carrierBookings.length > 0 || bill.job.budgetLines.length > 0;
    const operationsConfirmed =
      bill.job.transports.length > 0 ||
      bill.job.milestones.length > 0 ||
      bill.job.proofOfDeliveries.length > 0;

    const varianceAmount = Math.abs(billAmount - expectedCost);
    const variancePercent =
      expectedCost > 0
        ? (varianceAmount / expectedCost) * 100
        : billAmount === 0
          ? 0
          : 100;

    const invoiceWithinTolerance =
      varianceAmount <= tolerance.amountTolerance ||
      variancePercent <= tolerance.percentTolerance;

    const allMatched =
      bookingConfirmed && operationsConfirmed && invoiceWithinTolerance;

    const matchStatus = allMatched
      ? ApBillMatchStatus.MATCHED
      : ApBillMatchStatus.MISMATCHED;

    const reasons: string[] = [];
    if (!bookingConfirmed) {
      reasons.push('Missing booking / cost commitment on Job');
    }
    if (!operationsConfirmed) {
      reasons.push('Missing operations confirmation (transport, milestone, or POD)');
    }
    if (!invoiceWithinTolerance) {
      reasons.push(
        `Variance ${varianceAmount.toFixed(2)} (${variancePercent.toFixed(2)}%) exceeds tolerance (${tolerance.amountTolerance} / ${tolerance.percentTolerance}%)`,
      );
    }

    const matchNotes = allMatched
      ? `Three-way match passed (Expected: ${expectedCost.toFixed(2)}, Billed: ${billAmount.toFixed(2)}, Variance: ${varianceAmount.toFixed(2)})`
      : reasons.join('; ');

    const updated = await this.persistMatchResult(
      billId,
      matchStatus,
      matchNotes,
      actorId,
    );

    return {
      billId: updated.id,
      matchStatus: updated.matchStatus,
      matchNotes: updated.matchNotes,
      expectedCost,
      billAmount,
      varianceAmount,
      variancePercent,
      tolerance,
      legs: {
        bookingConfirmed,
        operationsConfirmed,
        invoiceWithinTolerance,
      },
    };
  }

  async overrideMatch(billId: string, dto: OverrideApMatchDto, actorId: string) {
    const bill = await this.prisma.apBill.findUnique({
      where: { id: billId },
      select: { id: true },
    });
    if (!bill) {
      throw new NotFoundException(`AP bill ${billId} not found`);
    }

    const updated = await this.persistMatchResult(
      billId,
      ApBillMatchStatus.OVERRIDDEN,
      `Override: ${dto.reason}`,
      actorId,
    );

    return {
      billId: updated.id,
      matchStatus: updated.matchStatus,
      matchNotes: updated.matchNotes,
    };
  }

  private async persistMatchResult(
    billId: string,
    matchStatus: ApBillMatchStatus,
    matchNotes: string,
    actorId: string,
  ) {
    return this.prisma.$transaction(async (tx: Prisma.TransactionClient) => {
      const updated = await tx.apBill.update({
        where: { id: billId },
        data: { matchStatus, matchNotes },
        select: { id: true, billNumber: true, matchStatus: true, matchNotes: true },
      });

      await tx.auditLog.create({
        data: {
          userId: actorId,
          module: 'AP_BILLS',
          action: 'AP_BILL_MATCHED',
          description: `AP bill ${updated.billNumber ?? billId} match status -> ${matchStatus}: ${matchNotes}`,
        },
      });

      return updated;
    });
  }
}
