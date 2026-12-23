import {
  BadRequestException,
  ConflictException,
  Inject,
  Injectable,
  Logger,
  NotFoundException,
  Optional,
} from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import type {
  CustomerNotification,
  CustomerNotificationEventType,
  NotificationDeliveryAttempt,
  NotificationTemplate,
  Prisma,
} from '@prisma/client';
import { PrismaService } from '../database/prisma.service.js';
import {
  STORAGE_SERVICE,
  type StorageService,
} from '../storage/storage.interface.js';
import type { CreateNotificationTemplateDto } from './dto/create-notification-template.dto.js';
import type { EnqueueCustomerNotificationDto } from './dto/enqueue-customer-notification.dto.js';
import type { UpdateNotificationTemplateDto } from './dto/update-notification-template.dto.js';
import {
  EMAIL_PROVIDER,
  type EmailAttachment,
  type EmailProvider,
} from './email-provider.interface.js';
import { isValidEmailAddress, renderTemplateString } from './template-renderer.js';

interface ClaimedNotificationRow {
  id: string;
  job_id: string;
  customer_id: string;
  event_type: CustomerNotificationEventType;
  recipient_name: string | null;
  recipient_email: string | null;
  subject_snapshot: string;
  payload_snapshot: Prisma.JsonValue;
  proof_of_delivery_id: string | null;
  idempotency_key: string;
  retry_count: number;
  max_retries: number;
}

export interface EnqueueNotificationInput {
  jobId: string;
  eventType: CustomerNotificationEventType;
  idempotencyKey: string;
  jobMilestoneId?: string;
  proofOfDeliveryId?: string;
  notificationTemplateId?: string;
  variables?: Record<string, string | number | boolean | null | undefined>;
  actorId?: string | null;
}

export interface OutboxBatchResult {
  claimed: number;
  accepted: number;
  retried: number;
  failed: number;
  staleLost: number;
  deliveryDisabled?: boolean;
}

@Injectable()
export class NotificationsService {
  private readonly logger = new Logger(NotificationsService.name);
  private readonly defaultMaxRetries: number;
  private readonly retryBaseSeconds: number;
  private readonly leaseSeconds: number;
  private readonly queuedListeners = new Set<() => void>();

  constructor(
    private readonly prisma: PrismaService,
    private readonly configService: ConfigService,
    @Inject(EMAIL_PROVIDER) private readonly emailProvider: EmailProvider,
    @Optional() @Inject(STORAGE_SERVICE) private readonly storageService?: StorageService,
  ) {
    this.defaultMaxRetries = this.parsePositiveInt(
      this.configService.get<string>('NOTIFICATION_MAX_RETRIES'),
      5,
    );
    this.retryBaseSeconds = this.parsePositiveInt(
      this.configService.get<string>('NOTIFICATION_RETRY_BASE_SECONDS'),
      30,
    );
    this.leaseSeconds = this.parsePositiveInt(
      this.configService.get<string>('NOTIFICATION_LEASE_SECONDS'),
      300,
    );
  }

  async createTemplate(
    dto: CreateNotificationTemplateDto,
    actorId: string,
  ): Promise<NotificationTemplate> {
    try {
      return await this.prisma.$transaction(async (tx) => {
        const created = await tx.notificationTemplate.create({
          data: {
            code: dto.code,
            eventType: dto.eventType,
            channel: 'EMAIL',
            subjectTemplate: dto.subjectTemplate,
            bodyTemplate: dto.bodyTemplate,
            isActive: dto.isActive ?? true,
          },
        });

        await tx.auditLog.create({
          data: {
            userId: actorId,
            module: 'NOTIFICATIONS',
            action: 'NOTIFICATION_TEMPLATE_CREATED',
            description: `Created notification template ${created.code} (${created.eventType})`,
          },
        });

        return created;
      });
    } catch (error) {
      if (this.isPrismaUniqueError(error)) {
        throw new ConflictException(`Notification template code "${dto.code}" already exists`);
      }
      throw error;
    }
  }

  async listTemplates(filters?: {
    eventType?: string;
    isActive?: boolean;
  }): Promise<NotificationTemplate[]> {
    return this.prisma.notificationTemplate.findMany({
      where: {
        ...(filters?.eventType ? { eventType: filters.eventType.trim().toUpperCase() } : {}),
        ...(filters?.isActive !== undefined ? { isActive: filters.isActive } : {}),
      },
      orderBy: [{ eventType: 'asc' }, { code: 'asc' }],
    });
  }

  async updateTemplate(
    templateId: string,
    dto: UpdateNotificationTemplateDto,
    actorId: string,
  ): Promise<NotificationTemplate> {
    const existing = await this.prisma.notificationTemplate.findUnique({
      where: { id: templateId },
    });
    if (!existing) {
      throw new NotFoundException('Notification template not found');
    }

    return this.prisma.$transaction(async (tx) => {
      const updated = await tx.notificationTemplate.update({
        where: { id: templateId },
        data: {
          ...(dto.subjectTemplate !== undefined ? { subjectTemplate: dto.subjectTemplate } : {}),
          ...(dto.bodyTemplate !== undefined ? { bodyTemplate: dto.bodyTemplate } : {}),
          ...(dto.isActive !== undefined ? { isActive: dto.isActive } : {}),
        },
      });

      await tx.auditLog.create({
        data: {
          userId: actorId,
          module: 'NOTIFICATIONS',
          action: 'NOTIFICATION_TEMPLATE_UPDATED',
          description: `Updated notification template ${updated.code} (${updated.id})`,
        },
      });

      return updated;
    });
  }

  async enqueueFromDto(
    dto: EnqueueCustomerNotificationDto,
    actorId: string,
  ): Promise<CustomerNotification> {
    return this.enqueueForJobEvent({
      jobId: dto.jobId,
      eventType: dto.eventType,
      idempotencyKey: dto.idempotencyKey,
      jobMilestoneId: dto.jobMilestoneId,
      proofOfDeliveryId: dto.proofOfDeliveryId,
      notificationTemplateId: dto.notificationTemplateId,
      variables: dto.variables,
      actorId,
    });
  }

  /**
   * Non-throwing wrapper for triggering business transactions (e.g. milestones/POD):
   * logs unexpected enqueue failures so the triggering transaction never rolls back.
   */
  async tryEnqueueForJobEvent(
    input: EnqueueNotificationInput,
  ): Promise<CustomerNotification | null> {
    try {
      return await this.enqueueForJobEvent(input);
    } catch (error) {
      const msg = error instanceof Error ? error.message : String(error);
      this.logger.error(
        JSON.stringify({
          event: 'NOTIFICATION_ENQUEUE_FAILED_NON_BLOCKING',
          jobId: input.jobId,
          eventType: input.eventType,
          idempotencyKey: input.idempotencyKey,
          error: msg,
        }),
      );
      return null;
    }
  }

  async enqueueForJobEvent(
    input: EnqueueNotificationInput,
    txClient?: Prisma.TransactionClient,
  ): Promise<CustomerNotification> {
    const db = txClient ?? this.prisma;

    const existing = await db.customerNotification.findUnique({
      where: { idempotencyKey: input.idempotencyKey },
    });
    if (existing) {
      return existing;
    }

    const job = await db.job.findUnique({
      where: { id: input.jobId },
      select: {
        id: true,
        jobNo: true,
        customerId: true,
        customer: {
          select: {
            id: true,
            name: true,
            contactPerson: true,
            email: true,
          },
        },
      },
    });
    if (!job) {
      throw new NotFoundException('Job not found');
    }

    if (input.jobMilestoneId) {
      const milestone = await db.jobMilestone.findFirst({
        where: { id: input.jobMilestoneId, jobId: input.jobId },
        select: { id: true },
      });
      if (!milestone) {
        throw new BadRequestException('Referenced milestone does not belong to this job');
      }
    }

    if (input.proofOfDeliveryId) {
      const pod = await db.proofOfDelivery.findFirst({
        where: { id: input.proofOfDeliveryId, jobId: input.jobId },
        select: { id: true },
      });
      if (!pod) {
        throw new BadRequestException('Referenced POD does not belong to this job');
      }
    }

    let template: NotificationTemplate | null = null;
    if (input.notificationTemplateId) {
      template = await db.notificationTemplate.findUnique({
        where: { id: input.notificationTemplateId },
      });
      if (!template || !template.isActive) {
        throw new BadRequestException('Referenced notification template is invalid or inactive');
      }
    } else {
      template = await db.notificationTemplate.findFirst({
        where: {
          eventType: input.eventType,
          channel: 'EMAIL',
          isActive: true,
        },
        orderBy: { updatedAt: 'desc' },
      });
    }

    const variables: Record<string, string | number | boolean | null | undefined> = {
      jobNo: job.jobNo,
      customerName: job.customer.name,
      contactPerson: job.customer.contactPerson ?? job.customer.name,
      eventType: input.eventType,
      ...(input.variables ?? {}),
    };

    const subjectSnapshot = template
      ? renderTemplateString(template.subjectTemplate, variables).slice(0, 500)
      : this.buildFallbackSubject(input.eventType, variables).slice(0, 500);
    const renderedBody = template
      ? renderTemplateString(template.bodyTemplate, variables)
      : this.buildFallbackBody(input.eventType, variables);

    const rawEmail = job.customer.email?.trim() ?? null;
    const hasValidEmail = isValidEmailAddress(rawEmail);
    const skipReason = hasValidEmail
      ? null
      : rawEmail && rawEmail.length > 0
        ? 'CUSTOMER_EMAIL_INVALID'
        : 'CUSTOMER_EMAIL_MISSING';

    try {
      const created = await db.customerNotification.create({
        data: {
          jobId: job.id,
          customerId: job.customerId,
          eventType: input.eventType,
          notificationTemplateId: template?.id ?? null,
          jobMilestoneId: input.jobMilestoneId ?? null,
          proofOfDeliveryId: input.proofOfDeliveryId ?? null,
          recipientName: (job.customer.contactPerson ?? job.customer.name).slice(0, 150),
          recipientEmail: hasValidEmail ? rawEmail : null,
          skipReason,
          subjectSnapshot: subjectSnapshot || `Shipment Update (${job.jobNo})`,
          payloadSnapshot: {
            body: renderedBody,
            jobNo: job.jobNo,
            eventType: input.eventType,
            variables: (input.variables ?? {}) as Prisma.InputJsonObject,
          },
          idempotencyKey: input.idempotencyKey,
          deliveryStatus: hasValidEmail ? 'QUEUED' : 'SKIPPED_NO_RECIPIENT',
          maxRetries: this.defaultMaxRetries,
          createdById: input.actorId ?? null,
        },
      });

      if (input.actorId) {
        await db.auditLog.create({
          data: {
            userId: input.actorId,
            module: 'NOTIFICATIONS',
            action: hasValidEmail ? 'NOTIFICATION_QUEUED' : 'NOTIFICATION_SKIPPED_NO_RECIPIENT',
            description: `Notification ${created.id} (${input.eventType}) for job ${job.jobNo}: ${created.deliveryStatus}`,
          },
        });
      }

      if (!txClient && created.deliveryStatus === 'QUEUED') {
        this.notifyQueuedListeners();
      }

      return created;
    } catch (error) {
      if (this.isPrismaUniqueError(error)) {
        const duplicate = await db.customerNotification.findUnique({
          where: { idempotencyKey: input.idempotencyKey },
        });
        if (duplicate) {
          return duplicate;
        }
      }
      throw error;
    }
  }

  async processOutboxBatch(workerId: string, batchSize = 20): Promise<OutboxBatchResult> {
    if (this.emailProvider.isSimulated) {
      this.logger.warn(
        'Outbox worker delivery is disabled because a simulated development email provider is active.',
      );
      return {
        claimed: 0,
        accepted: 0,
        retried: 0,
        failed: 0,
        staleLost: 0,
        deliveryDisabled: true,
      };
    }

    const claimed = await this.claimOutboxBatch(workerId, batchSize);
    let accepted = 0;
    let retried = 0;
    let failed = 0;
    let staleLost = 0;

    for (const item of claimed) {
      const outcome = await this.deliverClaimedNotification(item, workerId);
      if (outcome === 'ACCEPTED_BY_SMTP') accepted += 1;
      else if (outcome === 'RETRIED') retried += 1;
      else if (outcome === 'FAILED') failed += 1;
      else staleLost += 1;
    }

    return {
      claimed: claimed.length,
      accepted,
      retried,
      failed,
      staleLost,
    };
  }

  async retryNotification(
    notificationId: string,
    actorId: string,
  ): Promise<CustomerNotification> {
    const updated = await this.prisma.$transaction(async (tx) => {
      const rows = await tx.$queryRaw<Array<{ id: string; delivery_status: string }>>`
        SELECT id, delivery_status
        FROM customer_notifications
        WHERE id = ${notificationId}::uuid
        FOR UPDATE
      `;
      const existing = rows[0];
      if (!existing) {
        throw new NotFoundException('Customer notification not found');
      }

      if (existing.delivery_status !== 'FAILED' && existing.delivery_status !== 'BOUNCED') {
        throw new ConflictException(
          `Only FAILED or BOUNCED notifications can be retried (current: ${existing.delivery_status})`,
        );
      }

      const retried = await tx.customerNotification.update({
        where: { id: notificationId },
        data: {
          deliveryStatus: 'QUEUED',
          nextRetryAt: new Date(),
          claimedAt: null,
          claimedBy: null,
          leaseExpiresAt: null,
        },
      });

      await tx.auditLog.create({
        data: {
          userId: actorId,
          module: 'NOTIFICATIONS',
          action: 'NOTIFICATION_RETRY_REQUESTED',
          description: `Re-queued notification ${notificationId} for delivery`,
        },
      });

      return retried;
    });

    this.notifyQueuedListeners();
    return updated;
  }

  async listJobNotifications(jobId: string): Promise<CustomerNotification[]> {
    const job = await this.prisma.job.findUnique({
      where: { id: jobId },
      select: { id: true },
    });
    if (!job) {
      throw new NotFoundException('Job not found');
    }

    return this.prisma.customerNotification.findMany({
      where: { jobId },
      orderBy: { createdAt: 'desc' },
    });
  }

  async getNotificationAttempts(notificationId: string): Promise<NotificationDeliveryAttempt[]> {
    const existing = await this.prisma.customerNotification.findUnique({
      where: { id: notificationId },
      select: { id: true },
    });
    if (!existing) {
      throw new NotFoundException('Customer notification not found');
    }

    return this.prisma.notificationDeliveryAttempt.findMany({
      where: { customerNotificationId: notificationId },
      orderBy: { attemptNo: 'asc' },
    });
  }

  private async claimOutboxBatch(
    workerId: string,
    batchSize: number,
  ): Promise<ClaimedNotificationRow[]> {
    return this.prisma.$transaction(async (tx) => {
      return tx.$queryRaw<ClaimedNotificationRow[]>`
        WITH candidate AS (
          SELECT id
          FROM customer_notifications
          WHERE delivery_status = 'QUEUED'
            AND (next_retry_at IS NULL OR next_retry_at <= NOW())
            AND (lease_expires_at IS NULL OR lease_expires_at <= NOW())
          ORDER BY created_at ASC
          LIMIT ${batchSize}
          FOR UPDATE SKIP LOCKED
        )
        UPDATE customer_notifications cn
        SET
          claimed_at = NOW(),
          claimed_by = ${workerId},
          lease_expires_at = NOW() + (${this.leaseSeconds} * INTERVAL '1 second'),
          updated_at = NOW()
        FROM candidate
        WHERE cn.id = candidate.id
        RETURNING
          cn.id,
          cn.job_id,
          cn.customer_id,
          cn.event_type,
          cn.recipient_name,
          cn.recipient_email,
          cn.subject_snapshot,
          cn.payload_snapshot,
          cn.proof_of_delivery_id,
          cn.idempotency_key,
          cn.retry_count,
          cn.max_retries
      `;
    });
  }

  private async deliverClaimedNotification(
    item: ClaimedNotificationRow,
    workerId: string,
  ): Promise<'ACCEPTED_BY_SMTP' | 'RETRIED' | 'FAILED' | 'STALE_CLAIM_LOST'> {
    const payloadObj =
      item.payload_snapshot && typeof item.payload_snapshot === 'object'
        ? (item.payload_snapshot as Record<string, unknown>)
        : {};
    const body = typeof payloadObj.body === 'string' ? payloadObj.body : item.subject_snapshot;
    const attachments = await this.resolveAttachmentsForNotification(item);

    let sendResult;
    try {
      sendResult = await this.emailProvider.sendEmail({
        to: item.recipient_email ?? '',
        recipientName: item.recipient_name,
        subject: item.subject_snapshot,
        body,
        idempotencyKey: item.idempotency_key,
        ...(attachments.length > 0 ? { attachments } : {}),
      });
    } catch (error) {
      sendResult = {
        status: 'FAILED' as const,
        errorMessage: error instanceof Error ? error.message : String(error),
      };
    }

    if (sendResult.status === 'DISABLED') {
      await this.prisma.customerNotification.updateMany({
        where: {
          id: item.id,
          claimedBy: workerId,
          deliveryStatus: 'QUEUED',
        },
        data: {
          claimedAt: null,
          claimedBy: null,
          leaseExpiresAt: null,
        },
      });
      return 'STALE_CLAIM_LOST';
    }

    return this.prisma.$transaction(async (tx) => {
      // Lock the parent notification row briefly to serialize append-only attemptNo
      // without mutating another worker's claim or state.
      await tx.$queryRaw`
        SELECT id FROM customer_notifications WHERE id = ${item.id}::uuid FOR UPDATE
      `;

      const latestAttempt = await tx.notificationDeliveryAttempt.aggregate({
        where: { customerNotificationId: item.id },
        _max: { attemptNo: true },
      });
      const attemptNo = (latestAttempt._max.attemptNo ?? 0) + 1;

      if (sendResult.status === 'ACCEPTED_BY_SMTP') {
        await tx.notificationDeliveryAttempt.create({
          data: {
            customerNotificationId: item.id,
            attemptNo,
            status: 'ACCEPTED_BY_SMTP',
            providerMessageId: sendResult.providerMessageId ?? null,
            smtpResponse: sendResult.smtpResponse ?? null,
          },
        });

        const updateRes = await tx.customerNotification.updateMany({
          where: {
            id: item.id,
            claimedBy: workerId,
            deliveryStatus: 'QUEUED',
          },
          data: {
            deliveryStatus: 'ACCEPTED_BY_SMTP',
            acceptedAt: new Date(),
            claimedAt: null,
            claimedBy: null,
            leaseExpiresAt: null,
            lastError: null,
          },
        });

        if (updateRes.count !== 1) {
          this.logger.warn(
            JSON.stringify({
              event: 'NOTIFICATION_STALE_WORKER_SKIPPED',
              notificationId: item.id,
              workerId,
              attemptNo,
              attemptedOutcome: 'ACCEPTED_BY_SMTP',
            }),
          );
          return 'STALE_CLAIM_LOST';
        }

        return 'ACCEPTED_BY_SMTP';
      }

      const nextRetryCount = item.retry_count + 1;
      const exhausted = nextRetryCount >= item.max_retries;
      const backoffSeconds = Math.min(3600, this.retryBaseSeconds * 2 ** (nextRetryCount - 1));
      const nextRetryAt = exhausted ? null : new Date(Date.now() + backoffSeconds * 1000);
      const errorMessage = sendResult.errorMessage ?? 'Email delivery failed';

      await tx.notificationDeliveryAttempt.create({
        data: {
          customerNotificationId: item.id,
          attemptNo,
          status: 'FAILED',
          errorMessage,
        },
      });

      const updateRes = await tx.customerNotification.updateMany({
        where: {
          id: item.id,
          claimedBy: workerId,
          deliveryStatus: 'QUEUED',
        },
        data: {
          retryCount: nextRetryCount,
          deliveryStatus: exhausted ? 'FAILED' : 'QUEUED',
          nextRetryAt,
          claimedAt: null,
          claimedBy: null,
          leaseExpiresAt: null,
          lastError: errorMessage,
        },
      });

      if (updateRes.count !== 1) {
        this.logger.warn(
          JSON.stringify({
            event: 'NOTIFICATION_STALE_WORKER_SKIPPED',
            notificationId: item.id,
            workerId,
            attemptNo,
            attemptedOutcome: exhausted ? 'FAILED' : 'RETRIED',
          }),
        );
        return 'STALE_CLAIM_LOST';
      }

      return exhausted ? 'FAILED' : 'RETRIED';
    });
  }

  onNotificationQueued(listener: () => void): () => void {
    this.queuedListeners.add(listener);
    return () => {
      this.queuedListeners.delete(listener);
    };
  }

  private notifyQueuedListeners(): void {
    for (const listener of this.queuedListeners) {
      try {
        listener();
      } catch (error) {
        const msg = error instanceof Error ? error.message : String(error);
        this.logger.error(`Queued notification listener failed: ${msg}`);
      }
    }
  }

  private buildFallbackSubject(
    eventType: CustomerNotificationEventType,
    variables: Record<string, string | number | boolean | null | undefined>,
  ): string {
    const jobNo = String(variables.jobNo ?? '');
    if (eventType === 'MILESTONE_UPDATED') {
      const milestoneName = String(variables.milestoneName ?? variables.milestoneCode ?? '').trim();
      const milestoneStatus = String(variables.milestoneStatus ?? '').trim();
      if (milestoneName && milestoneStatus) {
        return `Shipment Update (${jobNo}) - ${milestoneName} (${milestoneStatus})`;
      }
      if (milestoneName) {
        return `Shipment Update (${jobNo}) - ${milestoneName}`;
      }
    }
    if (eventType === 'POD_VERIFIED') {
      return `Proof of Delivery Verified (${jobNo})`;
    }
    return `Shipment Update (${jobNo}) - ${eventType}`;
  }

  private buildFallbackBody(
    eventType: CustomerNotificationEventType,
    variables: Record<string, string | number | boolean | null | undefined>,
  ): string {
    const contactPerson = String(variables.contactPerson ?? 'Customer');
    const jobNo = String(variables.jobNo ?? '');

    if (eventType === 'MILESTONE_UPDATED') {
      const milestoneName = String(variables.milestoneName ?? '').trim();
      const milestoneCode = String(variables.milestoneCode ?? '').trim();
      const milestoneLabel =
        milestoneName && milestoneCode
          ? `${milestoneName} (${milestoneCode})`
          : milestoneName || milestoneCode;
      const milestoneStatus = String(variables.milestoneStatus ?? '').trim();
      const sequenceNo = variables.sequenceNo;
      const location = String(variables.location ?? '').trim();
      const expectedAt = this.formatFallbackDate(variables.expectedAt);
      const actualAt = this.formatFallbackDate(variables.actualAt);
      const remarks = String(variables.remarks ?? '').trim();

      const details: string[] = [];
      if (milestoneLabel) details.push(`- Milestone: ${milestoneLabel}`);
      if (milestoneStatus) details.push(`- Status: ${milestoneStatus}`);
      if (sequenceNo !== undefined && sequenceNo !== null && String(sequenceNo).trim() !== '') {
        details.push(`- Sequence: ${sequenceNo}`);
      }
      if (location) details.push(`- Location / Port: ${location}`);
      if (expectedAt) details.push(`- Expected Date & Time: ${expectedAt}`);
      if (actualAt) details.push(`- Actual Date & Time: ${actualAt}`);
      if (remarks) details.push(`- Remarks: ${remarks}`);

      if (details.length > 0) {
        return [
          `Dear ${contactPerson},`,
          '',
          `Shipment ${jobNo} has a milestone update:`,
          '',
          ...details,
        ].join('\n');
      }
    }

    if (eventType === 'POD_VERIFIED') {
      const deliveredAt = this.formatFallbackDate(variables.deliveredAt);
      const originalFilename = String(variables.originalFilename ?? '').trim();
      const remarks = String(variables.remarks ?? '').trim();
      const details: string[] = [];
      if (deliveredAt) details.push(`- Delivery Date & Time: ${deliveredAt}`);
      if (originalFilename) details.push(`- Document: ${originalFilename}`);
      if (remarks) details.push(`- Remarks: ${remarks}`);

      return [
        `Dear ${contactPerson},`,
        '',
        `The Proof of Delivery (POD) for shipment ${jobNo} has been verified.`,
        ...(details.length > 0 ? ['', ...details] : []),
        '',
        'Please find the verified Proof of Delivery document attached.',
      ].join('\n');
    }

    return `Dear ${contactPerson}, shipment ${jobNo} has a new update: ${eventType}.`;
  }

  private async resolveAttachmentsForNotification(
    item: ClaimedNotificationRow,
  ): Promise<EmailAttachment[]> {
    if (
      item.event_type !== 'POD_VERIFIED' ||
      !item.proof_of_delivery_id ||
      !this.storageService
    ) {
      return [];
    }

    try {
      const pod = await this.prisma.proofOfDelivery.findUnique({
        where: { id: item.proof_of_delivery_id },
        select: {
          documentVersion: {
            select: {
              storageKey: true,
              originalFilename: true,
              mimeType: true,
            },
          },
        },
      });
      const version = pod?.documentVersion;
      if (!version?.storageKey) {
        return [];
      }

      const stream = await this.storageService.getObjectStream(version.storageKey);
      const chunks: Buffer[] = [];
      for await (const chunk of stream) {
        chunks.push(Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk));
      }
      return [
        {
          filename: version.originalFilename || 'proof-of-delivery',
          contentType: version.mimeType || 'application/octet-stream',
          content: Buffer.concat(chunks),
        },
      ];
    } catch (error) {
      const msg = error instanceof Error ? error.message : String(error);
      this.logger.warn(
        JSON.stringify({
          event: 'POD_ATTACHMENT_LOAD_FAILED',
          notificationId: item.id,
          proofOfDeliveryId: item.proof_of_delivery_id,
          error: msg,
        }),
      );
      return [];
    }
  }

  private formatFallbackDate(value: string | number | boolean | null | undefined): string {
    if (typeof value !== 'string' || !value.trim()) {
      return '';
    }
    const parsed = new Date(value);
    if (Number.isNaN(parsed.getTime())) {
      return value.trim();
    }
    return `${parsed.toISOString().replace('T', ' ').slice(0, 16)} UTC`;
  }

  private parsePositiveInt(raw: string | undefined, fallback: number): number {
    const parsed = Number(raw);
    return Number.isInteger(parsed) && parsed > 0 ? parsed : fallback;
  }

  private isPrismaUniqueError(error: unknown): boolean {
    return (
      typeof error === 'object' &&
      error !== null &&
      'code' in error &&
      (error as { code?: string }).code === 'P2002'
    );
  }
}
