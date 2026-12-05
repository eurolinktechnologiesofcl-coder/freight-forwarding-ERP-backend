import {
  BadRequestException,
  ConflictException,
  ForbiddenException,
  Injectable,
  NotFoundException,
} from '@nestjs/common';
import type { DocumentChecklistRule, Prisma, TransportMode } from '@prisma/client';
import { PrismaService } from '../database/prisma.service.js';
import type { CreateChecklistRuleDto } from './dto/create-checklist-rule.dto.js';
import type { UpdateChecklistRuleDto } from './dto/update-checklist-rule.dto.js';
import type { WaiverDecisionDto } from './dto/waiver-decision.dto.js';
import type { WaiverRequestDto } from './dto/waiver-request.dto.js';

interface LockedJobRow {
  id: string;
  mode: TransportMode;
  destination_port_id: string | null;
  closure_status: string;
  is_read_only: boolean;
}

interface LockedChecklistItemRow {
  id: string;
  job_id: string;
  document_type: string;
  is_mandatory: boolean;
  allow_waiver: boolean;
  status: string;
  satisfied_document_id: string | null;
  waiver_status: string;
  waiver_requested_by_id: string | null;
}

export interface ResolvedChecklistRequirement {
  documentType: string;
  checklistRuleId: string;
  isMandatory: boolean;
  allowWaiver: boolean;
  matchedRuleCodes: string[];
}

export interface LiveChecklistItemEvaluation {
  id: string;
  jobId: string;
  checklistRuleId: string | null;
  documentType: string;
  isMandatory: boolean;
  allowWaiver: boolean;
  storedStatus: string;
  satisfiedDocumentId: string | null;
  waiverStatus: string;
  waiverReason: string | null;
  waiverDecisionReason: string | null;
  waiverRequestedById: string | null;
  waiverRequestedAt: Date | null;
  waiverApprovedById: string | null;
  waiverApprovedAt: Date | null;
  isLiveSatisfied: boolean;
  liveSatisfactionSource: 'DOCUMENT' | 'WAIVER' | 'NONE';
  liveVerifiedDocumentId: string | null;
  liveVerifiedVersionId: string | null;
}

export interface JobChecklistReadinessReport {
  jobId: string;
  isReadyForClosure: boolean;
  missingMandatoryDocumentTypes: string[];
  items: LiveChecklistItemEvaluation[];
}

@Injectable()
export class DocumentChecklistsService {
  constructor(private readonly prisma: PrismaService) {}

  async createRule(dto: CreateChecklistRuleDto, actorId: string): Promise<DocumentChecklistRule> {
    try {
      return await this.prisma.$transaction(async (tx) => {
        // Canonical lock order: Country (FOR SHARE) -> Port (FOR SHARE) -> DocumentChecklistRule
        if (dto.destinationCountryId) {
          const countryRows = await tx.$queryRaw<Array<{ id: string; is_active: boolean }>>`
            SELECT id, is_active
            FROM countries
            WHERE id = ${dto.destinationCountryId}::uuid
            FOR SHARE
          `;
          const country = countryRows[0];
          if (!country) {
            throw new BadRequestException('Referenced destination country does not exist');
          }
          if (!country.is_active) {
            throw new ConflictException('Referenced destination country is inactive');
          }
        }

        if (dto.destinationPortId) {
          const portRows = await tx.$queryRaw<
            Array<{ id: string; country_id: string; is_active: boolean }>
          >`
            SELECT id, country_id, is_active
            FROM ports
            WHERE id = ${dto.destinationPortId}::uuid
            FOR SHARE
          `;
          const port = portRows[0];
          if (!port) {
            throw new BadRequestException('Referenced destination port does not exist');
          }
          if (!port.is_active) {
            throw new ConflictException('Referenced destination port is inactive');
          }
          if (dto.destinationCountryId && port.country_id !== dto.destinationCountryId) {
            throw new BadRequestException(
              'Destination port does not belong to the specified destination country',
            );
          }
        }

        const created = await tx.documentChecklistRule.create({
          data: {
            code: dto.code,
            name: dto.name,
            documentType: dto.documentType,
            mode: dto.mode ?? null,
            destinationCountryId: dto.destinationCountryId ?? null,
            destinationPortId: dto.destinationPortId ?? null,
            isMandatory: dto.isMandatory ?? true,
            allowWaiver: dto.allowWaiver ?? false,
            isActive: dto.isActive ?? true,
            createdById: actorId,
          },
        });

        await tx.auditLog.create({
          data: {
            userId: actorId,
            module: 'DOCUMENT_CHECKLISTS',
            action: 'CHECKLIST_RULE_CREATED',
            description: `Created document checklist rule ${created.code} (${created.documentType})`,
          },
        });

        return created;
      });
    } catch (error) {
      if (this.isPrismaUniqueError(error)) {
        throw new ConflictException(
          'A checklist rule with this code or active scope already exists',
        );
      }
      throw error;
    }
  }

  async listRules(filters?: {
    documentType?: string;
    mode?: TransportMode;
    isActive?: boolean;
  }): Promise<DocumentChecklistRule[]> {
    return this.prisma.documentChecklistRule.findMany({
      where: {
        ...(filters?.documentType ? { documentType: filters.documentType.trim().toUpperCase() } : {}),
        ...(filters?.mode ? { mode: filters.mode } : {}),
        ...(filters?.isActive !== undefined ? { isActive: filters.isActive } : {}),
      },
      orderBy: [{ documentType: 'asc' }, { code: 'asc' }],
    });
  }

  async updateRule(
    ruleId: string,
    dto: UpdateChecklistRuleDto,
    actorId: string,
  ): Promise<DocumentChecklistRule> {
    const existing = await this.prisma.documentChecklistRule.findUnique({
      where: { id: ruleId },
    });
    if (!existing) {
      throw new NotFoundException('Document checklist rule not found');
    }

    const targetIsActive = dto.isActive ?? existing.isActive;

    try {
      return await this.prisma.$transaction(async (tx) => {
        // Canonical lock order: Country (FOR SHARE) -> Port (FOR SHARE) -> DocumentChecklistRule (FOR UPDATE)
        if (targetIsActive) {
          if (existing.destinationCountryId) {
            const countryRows = await tx.$queryRaw<Array<{ id: string; is_active: boolean }>>`
              SELECT id, is_active
              FROM countries
              WHERE id = ${existing.destinationCountryId}::uuid
              FOR SHARE
            `;
            const country = countryRows[0];
            if (!country) {
              throw new BadRequestException('Referenced destination country does not exist');
            }
            if (!country.is_active) {
              throw new ConflictException('Referenced destination country is inactive');
            }
          }

          if (existing.destinationPortId) {
            const portRows = await tx.$queryRaw<
              Array<{ id: string; country_id: string; is_active: boolean }>
            >`
              SELECT id, country_id, is_active
              FROM ports
              WHERE id = ${existing.destinationPortId}::uuid
              FOR SHARE
            `;
            const port = portRows[0];
            if (!port) {
              throw new BadRequestException('Referenced destination port does not exist');
            }
            if (!port.is_active) {
              throw new ConflictException('Referenced destination port is inactive');
            }
            if (
              existing.destinationCountryId &&
              port.country_id !== existing.destinationCountryId
            ) {
              throw new BadRequestException(
                'Destination port does not belong to the specified destination country',
              );
            }
          }
        }

        const lockedRuleRows = await tx.$queryRaw<
          Array<{
            id: string;
            destination_country_id: string | null;
            destination_port_id: string | null;
            is_active: boolean;
          }>
        >`
          SELECT id, destination_country_id, destination_port_id, is_active
          FROM document_checklist_rules
          WHERE id = ${ruleId}::uuid
          FOR UPDATE
        `;
        const lockedRule = lockedRuleRows[0];
        if (!lockedRule) {
          throw new NotFoundException('Document checklist rule not found');
        }
        if (
          lockedRule.destination_country_id !== existing.destinationCountryId ||
          lockedRule.destination_port_id !== existing.destinationPortId ||
          lockedRule.is_active !== existing.isActive
        ) {
          throw new ConflictException(
            'Checklist rule state changed concurrently; please retry',
          );
        }

        const updated = await tx.documentChecklistRule.update({
          where: { id: ruleId },
          data: {
            ...(dto.name !== undefined ? { name: dto.name } : {}),
            ...(dto.isMandatory !== undefined ? { isMandatory: dto.isMandatory } : {}),
            ...(dto.allowWaiver !== undefined ? { allowWaiver: dto.allowWaiver } : {}),
            ...(dto.isActive !== undefined ? { isActive: dto.isActive } : {}),
          },
        });

        await tx.auditLog.create({
          data: {
            userId: actorId,
            module: 'DOCUMENT_CHECKLISTS',
            action: 'CHECKLIST_RULE_UPDATED',
            description: `Updated document checklist rule ${updated.code} (${updated.id})`,
          },
        });

        return updated;
      });
    } catch (error) {
      if (this.isPrismaUniqueError(error)) {
        throw new ConflictException('Activating this rule conflicts with an existing active rule scope');
      }
      throw error;
    }
  }

  async resolveApplicableRulesForJob(jobId: string): Promise<ResolvedChecklistRequirement[]> {
    const job = await this.prisma.job.findUnique({
      where: { id: jobId },
      select: {
        id: true,
        mode: true,
        destinationPortId: true,
        destinationPort: {
          select: { id: true, countryId: true },
        },
      },
    });
    if (!job) {
      throw new NotFoundException('Job not found');
    }

    const jobCountryId = job.destinationPort?.countryId ?? null;
    const activeRules = await this.prisma.documentChecklistRule.findMany({
      where: {
        isActive: true,
        AND: [
          { OR: [{ mode: null }, { mode: job.mode }] },
          jobCountryId
            ? { OR: [{ destinationCountryId: null }, { destinationCountryId: jobCountryId }] }
            : { destinationCountryId: null },
          job.destinationPortId
            ? { OR: [{ destinationPortId: null }, { destinationPortId: job.destinationPortId }] }
            : { destinationPortId: null },
        ],
      },
      orderBy: { code: 'asc' },
    });

    return this.combineRulesMandatoryWins(activeRules);
  }

  async generateJobChecklist(jobId: string, actorId: string): Promise<JobChecklistReadinessReport> {
    await this.prisma.$transaction(async (tx) => {
      const lockedJob = await this.lockWritableJob(tx, jobId);

      let jobCountryId: string | null = null;
      if (lockedJob.destination_port_id) {
        const port = await tx.port.findUnique({
          where: { id: lockedJob.destination_port_id },
          select: { countryId: true },
        });
        jobCountryId = port?.countryId ?? null;
      }

      const activeRules = await tx.documentChecklistRule.findMany({
        where: {
          isActive: true,
          AND: [
            { OR: [{ mode: null }, { mode: lockedJob.mode }] },
            jobCountryId
              ? { OR: [{ destinationCountryId: null }, { destinationCountryId: jobCountryId }] }
              : { destinationCountryId: null },
            lockedJob.destination_port_id
              ? {
                  OR: [
                    { destinationPortId: null },
                    { destinationPortId: lockedJob.destination_port_id },
                  ],
                }
              : { destinationPortId: null },
          ],
        },
        orderBy: { code: 'asc' },
      });

      const resolved = this.combineRulesMandatoryWins(activeRules);
      const liveVerifiedDocs = await this.findLiveVerifiedDocumentsByType(tx, jobId);

      for (const req of resolved) {
        const verifiedDoc = liveVerifiedDocs.get(req.documentType) ?? null;
        const existingItem = await tx.jobDocumentChecklist.findUnique({
          where: {
            jobId_documentType: {
              jobId,
              documentType: req.documentType,
            },
          },
        });

        if (!existingItem) {
          await tx.jobDocumentChecklist.create({
            data: {
              jobId,
              checklistRuleId: req.checklistRuleId,
              documentType: req.documentType,
              isMandatory: req.isMandatory,
              allowWaiver: req.allowWaiver,
              status: verifiedDoc ? 'SATISFIED' : 'PENDING',
              satisfiedDocumentId: verifiedDoc ? verifiedDoc.documentId : null,
            },
          });
        } else {
          const nextMandatory = existingItem.isMandatory || req.isMandatory;
          if (existingItem.status === 'WAIVED') {
            if (nextMandatory !== existingItem.isMandatory) {
              await tx.jobDocumentChecklist.update({
                where: { id: existingItem.id },
                data: { isMandatory: nextMandatory },
              });
            }
          } else {
            await tx.jobDocumentChecklist.update({
              where: { id: existingItem.id },
              data: {
                checklistRuleId: req.checklistRuleId,
                isMandatory: nextMandatory,
                allowWaiver: req.allowWaiver,
                status: verifiedDoc ? 'SATISFIED' : 'PENDING',
                satisfiedDocumentId: verifiedDoc ? verifiedDoc.documentId : null,
              },
            });
          }
        }
      }

      await tx.auditLog.create({
        data: {
          userId: actorId,
          module: 'DOCUMENT_CHECKLISTS',
          action: 'JOB_CHECKLIST_GENERATED',
          description: `Generated/synced ${resolved.length} checklist items for job ${jobId}`,
        },
      });
    });

    return this.getJobChecklist(jobId);
  }

  async getJobChecklist(jobId: string): Promise<JobChecklistReadinessReport> {
    const job = await this.prisma.job.findUnique({
      where: { id: jobId },
      select: { id: true },
    });
    if (!job) {
      throw new NotFoundException('Job not found');
    }

    const [items, docs] = await Promise.all([
      this.prisma.jobDocumentChecklist.findMany({
        where: { jobId },
        orderBy: [{ isMandatory: 'desc' }, { documentType: 'asc' }],
      }),
      this.prisma.document.findMany({
        where: { jobId, isArchived: false },
        include: { currentVersion: true },
        orderBy: { updatedAt: 'desc' },
      }),
    ]);

    const verifiedDocByType = new Map<string, { documentId: string; versionId: string }>();
    for (const doc of docs) {
      if (
        doc.currentVersion &&
        doc.currentVersion.status === 'VERIFIED' &&
        !verifiedDocByType.has(doc.documentType)
      ) {
        verifiedDocByType.set(doc.documentType, {
          documentId: doc.id,
          versionId: doc.currentVersion.id,
        });
      }
    }

    const missingMandatoryDocumentTypes: string[] = [];
    const evaluatedItems: LiveChecklistItemEvaluation[] = items.map((item) => {
      const liveDoc = verifiedDocByType.get(item.documentType) ?? null;
      const isValidWaiver =
        item.status === 'WAIVED' &&
        item.allowWaiver &&
        item.waiverStatus === 'APPROVED' &&
        Boolean(item.waiverApprovedById) &&
        Boolean(item.waiverApprovedAt) &&
        Boolean(item.waiverRequestedById) &&
        item.waiverRequestedById !== item.waiverApprovedById;

      let liveSatisfactionSource: 'DOCUMENT' | 'WAIVER' | 'NONE' = 'NONE';
      if (liveDoc) {
        liveSatisfactionSource = 'DOCUMENT';
      } else if (isValidWaiver) {
        liveSatisfactionSource = 'WAIVER';
      }

      const isLiveSatisfied = liveSatisfactionSource !== 'NONE';
      if (item.isMandatory && !isLiveSatisfied) {
        missingMandatoryDocumentTypes.push(item.documentType);
      }

      return {
        id: item.id,
        jobId: item.jobId,
        checklistRuleId: item.checklistRuleId,
        documentType: item.documentType,
        isMandatory: item.isMandatory,
        allowWaiver: item.allowWaiver,
        storedStatus: item.status,
        satisfiedDocumentId: item.satisfiedDocumentId,
        waiverStatus: item.waiverStatus,
        waiverReason: item.waiverReason,
        waiverDecisionReason: item.waiverDecisionReason,
        waiverRequestedById: item.waiverRequestedById,
        waiverRequestedAt: item.waiverRequestedAt,
        waiverApprovedById: item.waiverApprovedById,
        waiverApprovedAt: item.waiverApprovedAt,
        isLiveSatisfied,
        liveSatisfactionSource,
        liveVerifiedDocumentId: liveDoc?.documentId ?? null,
        liveVerifiedVersionId: liveDoc?.versionId ?? null,
      };
    });

    return {
      jobId,
      isReadyForClosure: missingMandatoryDocumentTypes.length === 0,
      missingMandatoryDocumentTypes,
      items: evaluatedItems,
    };
  }

  async requestWaiver(
    jobId: string,
    checklistItemId: string,
    dto: WaiverRequestDto,
    actorId: string,
  ) {
    const trimmedReason = dto.reason?.trim();
    if (!trimmedReason) {
      throw new BadRequestException('A non-empty waiver reason is required');
    }

    return this.prisma.$transaction(async (tx) => {
      await this.lockWritableJob(tx, jobId);
      const item = await this.lockChecklistItem(tx, jobId, checklistItemId);

      if (!item.allow_waiver) {
        throw new ConflictException('Waivers are not permitted for this checklist item');
      }
      if (item.status === 'WAIVED') {
        throw new ConflictException('Checklist item is already waived');
      }
      if (item.waiver_status === 'PENDING') {
        throw new ConflictException('A waiver request is already pending for this checklist item');
      }

      const now = new Date();
      const updated = await tx.jobDocumentChecklist.update({
        where: { id: checklistItemId },
        data: {
          waiverStatus: 'PENDING',
          waiverReason: trimmedReason,
          waiverDecisionReason: null,
          waiverRequestedById: actorId,
          waiverRequestedAt: now,
          waiverApprovedById: null,
          waiverApprovedAt: null,
        },
      });

      await tx.jobDocumentWaiverLog.create({
        data: {
          checklistItemId,
          action: 'REQUESTED',
          actedById: actorId,
          reason: trimmedReason,
        },
      });

      await tx.auditLog.create({
        data: {
          userId: actorId,
          module: 'DOCUMENT_CHECKLISTS',
          action: 'CHECKLIST_WAIVER_REQUESTED',
          description: `Requested waiver for checklist item ${checklistItemId} (${item.document_type}) on job ${jobId}`,
        },
      });

      return updated;
    });
  }

  async approveWaiver(
    jobId: string,
    checklistItemId: string,
    dto: WaiverDecisionDto,
    actorId: string,
  ) {
    const trimmedReason = dto.decisionReason?.trim();
    if (!trimmedReason) {
      throw new BadRequestException('A non-empty decision reason is required');
    }

    return this.prisma.$transaction(async (tx) => {
      await this.lockWritableJob(tx, jobId);
      const item = await this.lockChecklistItem(tx, jobId, checklistItemId);

      if (!item.allow_waiver) {
        throw new ConflictException('Waivers are not permitted for this checklist item');
      }
      if (item.waiver_status !== 'PENDING') {
        throw new ConflictException(
          `Only PENDING waiver requests can be approved (current: ${item.waiver_status})`,
        );
      }
      if (item.waiver_requested_by_id === actorId) {
        throw new ForbiddenException('Waiver requester cannot approve their own waiver request');
      }

      const now = new Date();
      const updated = await tx.jobDocumentChecklist.update({
        where: { id: checklistItemId },
        data: {
          status: 'WAIVED',
          waiverStatus: 'APPROVED',
          waiverDecisionReason: trimmedReason,
          waiverApprovedById: actorId,
          waiverApprovedAt: now,
        },
      });

      await tx.jobDocumentWaiverLog.create({
        data: {
          checklistItemId,
          action: 'APPROVED',
          actedById: actorId,
          reason: trimmedReason,
        },
      });

      await tx.auditLog.create({
        data: {
          userId: actorId,
          module: 'DOCUMENT_CHECKLISTS',
          action: 'CHECKLIST_WAIVER_APPROVED',
          description: `Approved waiver for checklist item ${checklistItemId} (${item.document_type}) on job ${jobId}`,
        },
      });

      return updated;
    });
  }

  async rejectWaiver(
    jobId: string,
    checklistItemId: string,
    dto: WaiverDecisionDto,
    actorId: string,
  ) {
    const trimmedReason = dto.decisionReason?.trim();
    if (!trimmedReason) {
      throw new BadRequestException('A non-empty decision reason is required');
    }

    return this.prisma.$transaction(async (tx) => {
      await this.lockWritableJob(tx, jobId);
      const item = await this.lockChecklistItem(tx, jobId, checklistItemId);

      if (item.waiver_status !== 'PENDING') {
        throw new ConflictException(
          `Only PENDING waiver requests can be rejected (current: ${item.waiver_status})`,
        );
      }
      if (item.waiver_requested_by_id === actorId) {
        throw new ForbiddenException('Waiver requester cannot reject their own waiver request');
      }

      const now = new Date();
      const updated = await tx.jobDocumentChecklist.update({
        where: { id: checklistItemId },
        data: {
          waiverStatus: 'REJECTED',
          waiverDecisionReason: trimmedReason,
          waiverApprovedById: actorId,
          waiverApprovedAt: now,
        },
      });

      await tx.jobDocumentWaiverLog.create({
        data: {
          checklistItemId,
          action: 'REJECTED',
          actedById: actorId,
          reason: trimmedReason,
        },
      });

      await tx.auditLog.create({
        data: {
          userId: actorId,
          module: 'DOCUMENT_CHECKLISTS',
          action: 'CHECKLIST_WAIVER_REJECTED',
          description: `Rejected waiver for checklist item ${checklistItemId} (${item.document_type}) on job ${jobId}`,
        },
      });

      return updated;
    });
  }

  async listWaiverLogs(jobId: string, checklistItemId: string) {
    const item = await this.prisma.jobDocumentChecklist.findFirst({
      where: { id: checklistItemId, jobId },
      select: { id: true },
    });
    if (!item) {
      throw new NotFoundException('Checklist item not found for this job');
    }

    return this.prisma.jobDocumentWaiverLog.findMany({
      where: { checklistItemId },
      orderBy: { actedAt: 'asc' },
    });
  }

  private combineRulesMandatoryWins(rules: DocumentChecklistRule[]): ResolvedChecklistRequirement[] {
    const grouped = new Map<string, DocumentChecklistRule[]>();
    for (const rule of rules) {
      const list = grouped.get(rule.documentType) ?? [];
      list.push(rule);
      grouped.set(rule.documentType, list);
    }

    const result: ResolvedChecklistRequirement[] = [];
    for (const [documentType, matchingRules] of grouped.entries()) {
      const mandatoryRules = matchingRules.filter((r) => r.isMandatory);
      const isMandatory = mandatoryRules.length > 0;
      const waiverBasis = isMandatory ? mandatoryRules : matchingRules;
      const allowWaiver = waiverBasis.every((r) => r.allowWaiver);

      const sortedBySpecificity = [...waiverBasis].sort(
        (a, b) => this.ruleSpecificityScore(b) - this.ruleSpecificityScore(a),
      );
      const primaryRule = sortedBySpecificity[0];

      result.push({
        documentType,
        checklistRuleId: primaryRule.id,
        isMandatory,
        allowWaiver,
        matchedRuleCodes: matchingRules.map((r) => r.code),
      });
    }

    return result.sort((a, b) => a.documentType.localeCompare(b.documentType));
  }

  private ruleSpecificityScore(rule: DocumentChecklistRule): number {
    let score = 0;
    if (rule.mode) score += 1;
    if (rule.destinationCountryId) score += 2;
    if (rule.destinationPortId) score += 4;
    return score;
  }

  private async findLiveVerifiedDocumentsByType(
    tx: Prisma.TransactionClient,
    jobId: string,
  ): Promise<Map<string, { documentId: string; versionId: string }>> {
    const docs = await tx.document.findMany({
      where: { jobId, isArchived: false },
      include: { currentVersion: true },
      orderBy: { updatedAt: 'desc' },
    });

    const map = new Map<string, { documentId: string; versionId: string }>();
    for (const doc of docs) {
      if (
        doc.currentVersion &&
        doc.currentVersion.status === 'VERIFIED' &&
        !map.has(doc.documentType)
      ) {
        map.set(doc.documentType, {
          documentId: doc.id,
          versionId: doc.currentVersion.id,
        });
      }
    }
    return map;
  }

  private async lockWritableJob(tx: Prisma.TransactionClient, jobId: string): Promise<LockedJobRow> {
    const rows = await tx.$queryRaw<LockedJobRow[]>`
      SELECT id, mode, destination_port_id, closure_status, is_read_only
      FROM jobs
      WHERE id = ${jobId}::uuid
      FOR UPDATE
    `;
    const job = rows[0];
    if (!job) {
      throw new NotFoundException('Job not found');
    }
    if (job.is_read_only || job.closure_status === 'CLOSED') {
      throw new ConflictException('Closed or read-only jobs cannot be modified');
    }
    return job;
  }

  private async lockChecklistItem(
    tx: Prisma.TransactionClient,
    jobId: string,
    checklistItemId: string,
  ): Promise<LockedChecklistItemRow> {
    const rows = await tx.$queryRaw<LockedChecklistItemRow[]>`
      SELECT
        id,
        job_id,
        document_type,
        is_mandatory,
        allow_waiver,
        status,
        satisfied_document_id,
        waiver_status,
        waiver_requested_by_id
      FROM job_document_checklists
      WHERE id = ${checklistItemId}::uuid AND job_id = ${jobId}::uuid
      FOR UPDATE
    `;
    const item = rows[0];
    if (!item) {
      throw new NotFoundException('Checklist item not found for this job');
    }
    return item;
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
