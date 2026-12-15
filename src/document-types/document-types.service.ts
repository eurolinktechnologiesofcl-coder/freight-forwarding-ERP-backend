import {
  ConflictException,
  Injectable,
  NotFoundException,
} from '@nestjs/common';
import { Prisma } from '@prisma/client';
import { PrismaService } from '../database/prisma.service.js';
import type { CreateDocumentTypeDto } from './dto/create-document-type.dto.js';
import type { ListDocumentTypesQueryDto } from './dto/list-document-types-query.dto.js';
import type { UpdateDocumentTypeDto } from './dto/update-document-type.dto.js';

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

const DOCUMENT_TYPE_SELECT = {
  id: true,
  code: true,
  name: true,
  isActive: true,
  createdAt: true,
  updatedAt: true,
} as const;

@Injectable()
export class DocumentTypesService {
  constructor(private readonly prisma: PrismaService) {}

  async createDocumentType(dto: CreateDocumentTypeDto, actorId: string) {
    const code = dto.code.trim().toUpperCase().replace(/\s+/g, '_');
    const name = dto.name.trim();

    try {
      return await this.prisma.$transaction(async (tx) => {
        const existing = await tx.documentType.findUnique({
          where: { code },
          select: { id: true },
        });
        if (existing) {
          throw new ConflictException(
            `Document type with code ${code} already exists`,
          );
        }

        const created = await tx.documentType.create({
          data: {
            code,
            name,
            isActive: true,
          },
          select: DOCUMENT_TYPE_SELECT,
        });

        await this.writeAuditLog(tx, actorId, 'DOCUMENT_TYPE_CREATED', {
          entityType: 'DocumentType',
          entityId: created.id,
          after: {
            code: created.code,
            name: created.name,
            isActive: created.isActive,
          },
        });

        return created;
      });
    } catch (error) {
      this.rethrowDatabaseError(
        error,
        `Document type with code ${code} already exists`,
      );
    }
  }

  async listDocumentTypes(
    query: ListDocumentTypesQueryDto,
  ): Promise<PaginatedResult<Record<string, unknown>>> {
    const page = query.page ?? 1;
    const limit = query.limit ?? 50;
    const skip = (page - 1) * limit;

    const where: Prisma.DocumentTypeWhereInput = {};
    if (query.isActive !== undefined) where.isActive = query.isActive;
    if (query.search) {
      where.OR = [
        { code: { contains: query.search, mode: 'insensitive' } },
        { name: { contains: query.search, mode: 'insensitive' } },
      ];
    }

    const [data, total] = await Promise.all([
      this.prisma.documentType.findMany({
        where,
        select: DOCUMENT_TYPE_SELECT,
        orderBy: [{ name: 'asc' }, { code: 'asc' }],
        skip,
        take: limit,
      }),
      this.prisma.documentType.count({ where }),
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

  async getDocumentTypeById(id: string) {
    const docType = await this.prisma.documentType.findUnique({
      where: { id },
      select: DOCUMENT_TYPE_SELECT,
    });
    if (!docType) {
      throw new NotFoundException(`Document type ${id} not found`);
    }
    return docType;
  }

  async updateDocumentType(
    id: string,
    dto: UpdateDocumentTypeDto,
    actorId: string,
  ) {
    const nextCode =
      dto.code !== undefined
        ? dto.code.trim().toUpperCase().replace(/\s+/g, '_')
        : undefined;
    const nextName = dto.name !== undefined ? dto.name.trim() : undefined;

    try {
      return await this.prisma.$transaction(async (tx) => {
        const existing = await tx.documentType.findUnique({
          where: { id },
          select: DOCUMENT_TYPE_SELECT,
        });
        if (!existing) {
          throw new NotFoundException(`Document type ${id} not found`);
        }

        if (nextCode && nextCode !== existing.code) {
          const duplicate = await tx.documentType.findUnique({
            where: { code: nextCode },
            select: { id: true },
          });
          if (duplicate) {
            throw new ConflictException(
              `Document type with code ${nextCode} already exists`,
            );
          }
        }

        const updated = await tx.documentType.update({
          where: { id },
          data: {
            ...(nextCode !== undefined ? { code: nextCode } : {}),
            ...(nextName !== undefined ? { name: nextName } : {}),
          },
          select: DOCUMENT_TYPE_SELECT,
        });

        await this.writeAuditLog(tx, actorId, 'DOCUMENT_TYPE_UPDATED', {
          entityType: 'DocumentType',
          entityId: updated.id,
          before: { code: existing.code, name: existing.name },
          after: { code: updated.code, name: updated.name },
        });

        return updated;
      });
    } catch (error) {
      this.rethrowDatabaseError(
        error,
        `Document type with code ${nextCode ?? ''} already exists`,
      );
    }
  }

  async deactivateDocumentType(id: string, actorId: string) {
    return this.prisma.$transaction(async (tx) => {
      const existing = await tx.documentType.findUnique({
        where: { id },
        select: DOCUMENT_TYPE_SELECT,
      });
      if (!existing) {
        throw new NotFoundException(`Document type ${id} not found`);
      }
      if (!existing.isActive) {
        throw new ConflictException(`Document type ${id} is already inactive`);
      }

      const deactivated = await tx.documentType.update({
        where: { id },
        data: { isActive: false },
        select: DOCUMENT_TYPE_SELECT,
      });

      await this.writeAuditLog(tx, actorId, 'DOCUMENT_TYPE_DEACTIVATED', {
        entityType: 'DocumentType',
        entityId: deactivated.id,
        before: { isActive: true },
        after: { isActive: false },
      });

      return deactivated;
    });
  }

  async reactivateDocumentType(id: string, actorId: string) {
    return this.prisma.$transaction(async (tx) => {
      const existing = await tx.documentType.findUnique({
        where: { id },
        select: DOCUMENT_TYPE_SELECT,
      });
      if (!existing) {
        throw new NotFoundException(`Document type ${id} not found`);
      }
      if (existing.isActive) {
        throw new ConflictException(`Document type ${id} is already active`);
      }

      const reactivated = await tx.documentType.update({
        where: { id },
        data: { isActive: true },
        select: DOCUMENT_TYPE_SELECT,
      });

      await this.writeAuditLog(tx, actorId, 'DOCUMENT_TYPE_REACTIVATED', {
        entityType: 'DocumentType',
        entityId: reactivated.id,
        before: { isActive: false },
        after: { isActive: true },
      });

      return reactivated;
    });
  }

  private async writeAuditLog(
    tx: Prisma.TransactionClient,
    actorId: string,
    action: string,
    payload: Record<string, unknown>,
  ): Promise<void> {
    await tx.auditLog.create({
      data: {
        userId: actorId,
        module: 'MASTER_DATA',
        action,
        description: JSON.stringify(payload),
      },
    });
  }

  private rethrowDatabaseError(error: unknown, duplicateMessage: string): never {
    if (
      error instanceof Prisma.PrismaClientKnownRequestError &&
      error.code === 'P2002'
    ) {
      throw new ConflictException(duplicateMessage);
    }
    throw error;
  }
}
