import {
  ConflictException,
  Injectable,
  NotFoundException,
} from '@nestjs/common';
import type { Prisma } from '@prisma/client';
import { PrismaService } from '../database/prisma.service.js';
import type { CreateDocumentTemplateDto } from './dto/create-document-template.dto.js';
import type { ListDocumentTemplatesQueryDto } from './dto/list-document-templates-query.dto.js';
import type { UpdateDocumentTemplateDto } from './dto/update-document-template.dto.js';

function escapeHtml(value: string): string {
  return value
    .replaceAll('&', '&amp;')
    .replaceAll('<', '&lt;')
    .replaceAll('>', '&gt;')
    .replaceAll('"', '&quot;')
    .replaceAll("'", '&#39;');
}

@Injectable()
export class DocumentTemplatesService {
  constructor(private readonly prisma: PrismaService) {}

  async list(query: ListDocumentTemplatesQueryDto) {
    const page = query.page ?? 1;
    const limit = query.limit ?? 50;
    const where: Prisma.DocumentTemplateWhereInput = {
      ...(query.documentType ? { documentType: query.documentType } : {}),
      ...(query.isActive !== undefined ? { isActive: query.isActive } : {}),
      ...(query.search
        ? {
            OR: [
              { code: { contains: query.search, mode: 'insensitive' } },
              { name: { contains: query.search, mode: 'insensitive' } },
              { documentType: { contains: query.search, mode: 'insensitive' } },
            ],
          }
        : {}),
    };

    const [data, total] = await Promise.all([
      this.prisma.documentTemplate.findMany({
        where,
        orderBy: [{ code: 'asc' }],
        skip: (page - 1) * limit,
        take: limit,
      }),
      this.prisma.documentTemplate.count({ where }),
    ]);

    return {
      data,
      meta: {
        page,
        limit,
        total,
        totalPages: Math.max(1, Math.ceil(total / limit)),
      },
    };
  }

  async getById(id: string) {
    const template = await this.prisma.documentTemplate.findUnique({
      where: { id },
    });
    if (!template) {
      throw new NotFoundException(`DocumentTemplate ${id} not found`);
    }
    return template;
  }

  async create(dto: CreateDocumentTemplateDto, actorId: string) {
    const existing = await this.prisma.documentTemplate.findUnique({
      where: { code: dto.code },
      select: { id: true },
    });
    if (existing) {
      throw new ConflictException(
        `DocumentTemplate with code "${dto.code}" already exists`,
      );
    }

    return this.prisma.$transaction(async (tx) => {
      const created = await tx.documentTemplate.create({
        data: {
          code: dto.code,
          name: dto.name,
          documentType: dto.documentType,
          templateContent: dto.templateContent,
          isActive: dto.isActive ?? true,
        },
      });

      await tx.auditLog.create({
        data: {
          userId: actorId,
          module: 'document_templates',
          action: 'DOCUMENT_TEMPLATE_CREATED',
          description: JSON.stringify({
            templateId: created.id,
            code: created.code,
            name: created.name,
            documentType: created.documentType,
          }),
        },
      });

      return created;
    });
  }

  async update(id: string, dto: UpdateDocumentTemplateDto, actorId: string) {
    return this.prisma.$transaction(async (tx) => {
      const existing = await tx.documentTemplate.findUnique({
        where: { id },
      });
      if (!existing) {
        throw new NotFoundException(`DocumentTemplate ${id} not found`);
      }

      const updated = await tx.documentTemplate.update({
        where: { id },
        data: {
          ...(dto.name !== undefined ? { name: dto.name } : {}),
          ...(dto.documentType !== undefined
            ? { documentType: dto.documentType }
            : {}),
          ...(dto.templateContent !== undefined
            ? { templateContent: dto.templateContent }
            : {}),
          ...(dto.isActive !== undefined ? { isActive: dto.isActive } : {}),
        },
      });

      await tx.auditLog.create({
        data: {
          userId: actorId,
          module: 'document_templates',
          action: 'DOCUMENT_TEMPLATE_UPDATED',
          description: JSON.stringify({
            templateId: updated.id,
            code: updated.code,
          }),
        },
      });

      return updated;
    });
  }

  async deactivate(id: string, actorId: string) {
    return this.setActive(id, false, 'DOCUMENT_TEMPLATE_DEACTIVATED', actorId);
  }

  async reactivate(id: string, actorId: string) {
    return this.setActive(id, true, 'DOCUMENT_TEMPLATE_REACTIVATED', actorId);
  }

  async renderForJob(templateId: string, jobId: string, actorId: string) {
    const template = await this.prisma.documentTemplate.findUnique({
      where: { id: templateId },
    });
    if (!template) {
      throw new NotFoundException(`DocumentTemplate ${templateId} not found`);
    }
    if (!template.isActive) {
      throw new ConflictException(
        `DocumentTemplate "${template.code}" is inactive`,
      );
    }

    const job = await this.prisma.job.findUnique({
      where: { id: jobId },
      include: {
        customer: {
          select: { code: true, name: true, email: true, phone: true },
        },
        branch: { select: { code: true, name: true } },
        originPort: {
          select: {
            code: true,
            name: true,
            country: { select: { name: true } },
          },
        },
        destinationPort: {
          select: {
            code: true,
            name: true,
            country: { select: { name: true } },
          },
        },
        currency: { select: { code: true } },
        booking: {
          select: {
            bookingNo: true,
            incoterm: { select: { code: true, name: true } },
            quotationVersion: {
              select: {
                quotation: {
                  select: {
                    quotationNo: true,
                    enquiry: { select: { cargoDescription: true } },
                  },
                },
              },
            },
          },
        },
        carrierBookings: {
          orderBy: { createdAt: 'desc' },
          take: 1,
          select: {
            carrierBookingRef: true,
            vesselFlightNo: true,
            etd: true,
            eta: true,
            carrier: { select: { name: true } },
          },
        },
        transports: {
          orderBy: { createdAt: 'desc' },
          take: 1,
          select: {
            transporterName: true,
            vehicleNo: true,
            driverName: true,
            containerNo: true,
            sealNo: true,
          },
        },
      },
    });
    if (!job) {
      throw new NotFoundException(`Job ${jobId} not found`);
    }

    const latestCarrier = job.carrierBookings[0];
    const latestTransport = job.transports[0];

    const values: Record<string, string> = {
      jobNo: job.jobNo,
      mode: job.mode,
      customerName: job.customer.name,
      customerCode: job.customer.code,
      customerEmail: job.customer.email ?? '',
      customerPhone: job.customer.phone ?? '',
      branchName: job.branch?.name ?? '',
      originPort: job.originPort
        ? `${job.originPort.code} — ${job.originPort.name}`
        : '',
      destinationPort: job.destinationPort
        ? `${job.destinationPort.code} — ${job.destinationPort.name}`
        : '',
      originCountry: job.originPort?.country?.name ?? '',
      destinationCountry: job.destinationPort?.country?.name ?? '',
      incoterm: job.booking?.incoterm?.code ?? '',
      cargoSummary:
        job.booking?.quotationVersion?.quotation?.enquiry?.cargoDescription ?? '',
      bookingNo: job.booking?.bookingNo ?? '',
      quotationNo: job.booking?.quotationVersion?.quotation?.quotationNo ?? '',
      carrierName: latestCarrier?.carrier?.name ?? '',
      carrierBookingRef: latestCarrier?.carrierBookingRef ?? '',
      vesselFlightNo: latestCarrier?.vesselFlightNo ?? '',
      etd: latestCarrier?.etd ? latestCarrier.etd.toISOString().slice(0, 10) : '',
      eta: latestCarrier?.eta ? latestCarrier.eta.toISOString().slice(0, 10) : '',
      transporterName: latestTransport?.transporterName ?? '',
      vehicleNo: latestTransport?.vehicleNo ?? '',
      driverName: latestTransport?.driverName ?? '',
      containerNo: latestTransport?.containerNo ?? '',
      sealNo: latestTransport?.sealNo ?? '',
      currencyCode: job.currency.code,
      budgetRevenueTotal:
        job.budgetRevenueTotal !== null
          ? String(job.budgetRevenueTotal)
          : '0.00',
      generatedDate: new Date().toISOString().slice(0, 10),
    };

    const placeholdersUsed: string[] = [];
    const renderedContent = template.templateContent.replace(
      /\{\{\s*([a-zA-Z0-9_]+)\s*\}\}/g,
      (match, key: string) => {
        if (Object.prototype.hasOwnProperty.call(values, key)) {
          placeholdersUsed.push(key);
          return escapeHtml(values[key]);
        }
        return match;
      },
    );

    await this.prisma.auditLog.create({
      data: {
        userId: actorId,
        module: 'document_templates',
        action: 'DOCUMENT_TEMPLATE_RENDERED',
        description: JSON.stringify({
          templateId: template.id,
          code: template.code,
          jobId: job.id,
          jobNo: job.jobNo,
        }),
      },
    });

    return {
      templateId: template.id,
      templateCode: template.code,
      templateName: template.name,
      documentType: template.documentType,
      jobId: job.id,
      jobNo: job.jobNo,
      renderedContent,
      placeholdersUsed: Array.from(new Set(placeholdersUsed)),
    };
  }

  private async setActive(
    id: string,
    isActive: boolean,
    action: string,
    actorId: string,
  ) {
    return this.prisma.$transaction(async (tx) => {
      const existing = await tx.documentTemplate.findUnique({
        where: { id },
        select: { id: true, code: true },
      });
      if (!existing) {
        throw new NotFoundException(`DocumentTemplate ${id} not found`);
      }

      const updated = await tx.documentTemplate.update({
        where: { id },
        data: { isActive },
      });

      await tx.auditLog.create({
        data: {
          userId: actorId,
          module: 'document_templates',
          action,
          description: JSON.stringify({
            templateId: updated.id,
            code: updated.code,
            isActive,
          }),
        },
      });

      return updated;
    });
  }
}
