import { Injectable } from '@nestjs/common';
import { PrismaService } from '../database/prisma.service.js';

export interface ListAuditLogsParams {
  page?: number;
  limit?: number;
  module?: string;
  action?: string;
  search?: string;
  fromDate?: string;
  toDate?: string;
}

@Injectable()
export class AuditLogsService {
  constructor(private readonly prisma: PrismaService) {}

  async listAuditLogs(params: ListAuditLogsParams) {
    const page = Math.max(1, Number(params.page) || 1);
    const limit = Math.min(200, Math.max(1, Number(params.limit) || 100));
    const skip = (page - 1) * limit;

    const where: Record<string, unknown> = {};
    if (params.module && params.module !== 'ALL') {
      where.module = { equals: params.module, mode: 'insensitive' };
    }
    if (params.action && params.action !== 'ALL') {
      where.action = { contains: params.action, mode: 'insensitive' };
    }
    if (params.fromDate || params.toDate) {
      const createdAt: Record<string, Date> = {};
      if (params.fromDate) {
        createdAt.gte = new Date(`${params.fromDate}T00:00:00.000Z`);
      }
      if (params.toDate) {
        createdAt.lte = new Date(`${params.toDate}T23:59:59.999Z`);
      }
      where.createdAt = createdAt;
    }
    if (params.search?.trim()) {
      const q = params.search.trim();
      where.OR = [
        { action: { contains: q, mode: 'insensitive' } },
        { module: { contains: q, mode: 'insensitive' } },
        { description: { contains: q, mode: 'insensitive' } },
        { user: { name: { contains: q, mode: 'insensitive' } } },
        { user: { email: { contains: q, mode: 'insensitive' } } },
      ];
    }

    const [rows, total] = await Promise.all([
      this.prisma.auditLog.findMany({
        where,
        orderBy: [{ createdAt: 'desc' }, { id: 'desc' }],
        skip,
        take: limit,
        include: {
          user: {
            select: { id: true, name: true, email: true },
          },
        },
      }),
      this.prisma.auditLog.count({ where }),
    ]);

    return {
      data: rows.map((row) => this.formatAuditLogRow(row)),
      meta: {
        page,
        limit,
        total,
        totalPages: total === 0 ? 0 : Math.ceil(total / limit),
      },
    };
  }

  private formatAuditLogRow(row: {
    id: string;
    userId: string | null;
    action: string;
    module: string;
    description: string | null;
    createdAt: Date;
    user?: { id: string; name: string; email: string } | null;
  }) {
    let parsed: Record<string, unknown> | null = null;
    if (row.description) {
      try {
        const obj = JSON.parse(row.description);
        if (obj && typeof obj === 'object' && !Array.isArray(obj)) {
          parsed = obj as Record<string, unknown>;
        }
      } catch {
        // plain text description
      }
    }

    const after =
      parsed?.after && typeof parsed.after === 'object'
        ? (parsed.after as Record<string, unknown>)
        : null;

    const note =
      (typeof parsed?.reason === 'string' && parsed.reason.trim()) ||
      (typeof parsed?.comment === 'string' && parsed.comment.trim()) ||
      (typeof after?.reason === 'string' && after.reason.trim()) ||
      (typeof after?.comment === 'string' && after.comment.trim()) ||
      (typeof after?.statusReason === 'string' && after.statusReason.trim()) ||
      '';

    const recordReference =
      (typeof parsed?.bookingNo === 'string' && parsed.bookingNo) ||
      (typeof parsed?.quotationNo === 'string' && parsed.quotationNo) ||
      (typeof parsed?.jobNo === 'string' && parsed.jobNo) ||
      (typeof parsed?.invoiceNumber === 'string' && parsed.invoiceNumber) ||
      (typeof parsed?.billNumber === 'string' && parsed.billNumber) ||
      (typeof parsed?.receiptNumber === 'string' && parsed.receiptNumber) ||
      (typeof parsed?.code === 'string' && parsed.code) ||
      (typeof parsed?.entityId === 'string' && parsed.entityId) ||
      row.module;

    const formattedDescription = note
      ? `${row.action} — Note: ${note}`
      : row.description || row.action;

    const formatSnapshot = (val: unknown): string | undefined => {
      if (val === undefined || val === null) return undefined;
      if (typeof val === 'string') return val.trim() || undefined;
      if (typeof val === 'object' && !Array.isArray(val)) {
        const entries = Object.entries(val as Record<string, unknown>).filter(
          ([, v]) => v !== undefined && v !== null && v !== '',
        );
        if (entries.length === 0) return undefined;
        return entries
          .map(([k, v]) =>
            `${k}: ${typeof v === 'object' ? JSON.stringify(v) : String(v)}`,
          )
          .join(' | ');
      }
      return JSON.stringify(val);
    };

    const oldValue = formatSnapshot(parsed?.before);
    const newValue =
      formatSnapshot(parsed?.after) ??
      (note ? `note: ${note}` : undefined) ??
      (parsed ? formatSnapshot(parsed) : undefined);

    return {
      id: row.id,
      timestamp: row.createdAt.toISOString(),
      user: row.user?.name || row.user?.email || 'System',
      module: row.module,
      action: row.action,
      description: formattedDescription,
      note: note || null,
      recordReference,
      oldValue,
      newValue,
      rawDescription: row.description,
    };
  }
}
