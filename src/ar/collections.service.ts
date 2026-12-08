import { Inject, Injectable, Logger, NotFoundException, Optional } from '@nestjs/common';
import { Prisma } from '@prisma/client';
import { PrismaService } from '../database/prisma.service.js';
import {
  EMAIL_PROVIDER,
  type EmailProvider,
} from '../notifications/email-provider.interface.js';
import type { CreateFollowUpDto, UpdateFollowUpDto } from './dto/ar.dto.js';

@Injectable()
export class CollectionsService {
  private readonly logger = new Logger(CollectionsService.name);

  constructor(
    private readonly prisma: PrismaService,
    @Optional() @Inject(EMAIL_PROVIDER) private readonly emailProvider?: EmailProvider,
  ) {}

  async listFollowUps(customerId?: string) {
    return this.prisma.collectionFollowUp.findMany({
      where: customerId ? { customerId } : undefined,
      include: {
        customer: { select: { id: true, name: true, email: true, phone: true } },
        invoice: { select: { id: true, invoiceNumber: true, dueDate: true, totalAmount: true } },
      },
      orderBy: [{ followUpDate: 'desc' }, { createdAt: 'desc' }],
    });
  }

  async createFollowUp(dto: CreateFollowUpDto, actorId: string) {
    const customer = await this.prisma.customer.findUnique({
      where: { id: dto.customerId },
      select: { id: true, name: true, email: true },
    });
    if (!customer) {
      throw new NotFoundException(`Customer ${dto.customerId} not found`);
    }

    const created = await this.prisma.collectionFollowUp.create({
      data: {
        customerId: dto.customerId,
        invoiceId: dto.invoiceId ?? null,
        followUpDate: new Date(dto.followUpDate),
        nextFollowUpDate: dto.nextFollowUpDate ? new Date(dto.nextFollowUpDate) : null,
        dunningLevel: dto.dunningLevel ?? 1,
        channel: dto.channel,
        status: dto.status ?? 'OPEN',
        promisedAmount: dto.promisedAmount
          ? new Prisma.Decimal(dto.promisedAmount)
          : null,
        promisedDate: dto.promisedDate ? new Date(dto.promisedDate) : null,
        notes: dto.notes,
        createdById: actorId,
      },
      include: {
        customer: { select: { id: true, name: true } },
        invoice: { select: { id: true, invoiceNumber: true } },
      },
    });

    let dispatchStatus: string | undefined;
    const shouldDispatchEmail =
      (created.channel === 'EMAIL' || created.channel === 'DUNNING_LETTER') &&
      Boolean(customer.email) &&
      Boolean(this.emailProvider);

    if (shouldDispatchEmail && customer.email && this.emailProvider) {
      try {
        const invoiceRef = created.invoice?.invoiceNumber
          ? ` for Invoice ${created.invoice.invoiceNumber}`
          : '';
        const result = await this.emailProvider.sendEmail({
          to: customer.email,
          recipientName: customer.name,
          subject: `Payment Reminder (Dunning Level ${created.dunningLevel})${invoiceRef}`,
          body: [
            `Dear ${customer.name},`,
            '',
            `This is a Level ${created.dunningLevel} payment reminder${invoiceRef}.`,
            '',
            `Notes: ${created.notes}`,
            created.nextFollowUpDate
              ? `Next follow-up scheduled: ${created.nextFollowUpDate.toISOString().slice(0, 10)}`
              : '',
          ]
            .filter(Boolean)
            .join('\n'),
          idempotencyKey: `dunning:${created.id}:L${created.dunningLevel}`,
        });
        dispatchStatus = result.status;
      } catch (err) {
        this.logger.warn(
          `Failed to dispatch dunning email for follow-up ${created.id}: ${
            err instanceof Error ? err.message : 'Unknown error'
          }`,
        );
        dispatchStatus = 'FAILED';
      }
    }

    await this.prisma.auditLog.create({
      data: {
        userId: actorId,
        module: 'COLLECTIONS',
        action: 'DUNNING_FOLLOWUP_CREATED',
        description: `Logged dunning level ${created.dunningLevel} (${created.channel}) for ${customer.name}${
          dispatchStatus ? ` [email=${dispatchStatus}]` : ''
        }`,
      },
    });

    return created;
  }

  async updateFollowUp(id: string, dto: UpdateFollowUpDto, actorId: string) {
    const existing = await this.prisma.collectionFollowUp.findUnique({ where: { id } });
    if (!existing) {
      throw new NotFoundException(`Collection follow-up ${id} not found`);
    }

    const updated = await this.prisma.collectionFollowUp.update({
      where: { id },
      data: {
        ...(dto.status ? { status: dto.status } : {}),
        ...(dto.dunningLevel !== undefined ? { dunningLevel: dto.dunningLevel } : {}),
        ...(dto.nextFollowUpDate ? { nextFollowUpDate: new Date(dto.nextFollowUpDate) } : {}),
        ...(dto.promisedAmount !== undefined
          ? { promisedAmount: dto.promisedAmount ? new Prisma.Decimal(dto.promisedAmount) : null }
          : {}),
        ...(dto.promisedDate !== undefined
          ? { promisedDate: dto.promisedDate ? new Date(dto.promisedDate) : null }
          : {}),
        ...(dto.notes ? { notes: dto.notes } : {}),
      },
    });

    await this.prisma.auditLog.create({
      data: {
        userId: actorId,
        module: 'COLLECTIONS',
        action: 'DUNNING_FOLLOWUP_UPDATED',
        description: `Updated follow-up ${id} -> ${updated.status} (Level ${updated.dunningLevel})`,
      },
    });

    return updated;
  }
}
