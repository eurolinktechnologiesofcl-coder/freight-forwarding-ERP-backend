import { ForbiddenException } from '@nestjs/common';
import { ArInvoiceStatus } from '@prisma/client';
import { vi } from 'vitest';
import type { PrismaService } from '../database/prisma.service.js';
import { ArInvoicesService } from './ar-invoices.service.js';

describe('ArInvoicesService', () => {
  const invoiceId = '11111111-1111-4111-8111-111111111111';
  const creatorId = '22222222-2222-4222-8222-222222222222';
  const approverId = '33333333-3333-4333-8333-333333333333';

  let service: ArInvoicesService;
  let txMock: {
    arInvoice: {
      findUnique: ReturnType<typeof vi.fn>;
      update: ReturnType<typeof vi.fn>;
    };
    auditLog: { create: ReturnType<typeof vi.fn> };
  };

  beforeEach(() => {
    txMock = {
      arInvoice: {
        findUnique: vi.fn(),
        update: vi.fn().mockImplementation(async ({ data }) => ({
          id: invoiceId,
          status: data.status,
        })),
      },
      auditLog: { create: vi.fn().mockResolvedValue({}) },
    };

    const prismaMock = {
      $transaction: vi.fn(async (cb: (tx: typeof txMock) => unknown) => cb(txMock)),
    };

    service = new ArInvoicesService(prismaMock as unknown as PrismaService);
  });

  it('enforces maker-checker on approveInvoice and allows different approver', async () => {
    txMock.arInvoice.findUnique.mockResolvedValueOnce({
      id: invoiceId,
      invoiceNumber: 'INV-202612-000001',
      status: ArInvoiceStatus.PENDING_APPROVAL,
      createdById: creatorId,
      submittedById: creatorId,
    });

    await expect(service.approveInvoice(invoiceId, creatorId)).rejects.toThrow(
      ForbiddenException,
    );

    txMock.arInvoice.findUnique.mockResolvedValueOnce({
      id: invoiceId,
      invoiceNumber: 'INV-202612-000001',
      status: ArInvoiceStatus.PENDING_APPROVAL,
      createdById: creatorId,
      submittedById: creatorId,
    });

    const approved = await service.approveInvoice(invoiceId, approverId);
    expect(approved.status).toBe(ArInvoiceStatus.APPROVED);
  });
});
