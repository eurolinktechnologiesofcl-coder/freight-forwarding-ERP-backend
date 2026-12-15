import { ConflictException, NotFoundException } from '@nestjs/common';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { DocumentTypesService } from './document-types.service.js';

describe('DocumentTypesService', () => {
  let service: DocumentTypesService;
  let prismaMock: {
    $transaction: ReturnType<typeof vi.fn>;
    documentType: {
      findMany: ReturnType<typeof vi.fn>;
      count: ReturnType<typeof vi.fn>;
      findUnique: ReturnType<typeof vi.fn>;
      create: ReturnType<typeof vi.fn>;
      update: ReturnType<typeof vi.fn>;
    };
    auditLog: {
      create: ReturnType<typeof vi.fn>;
    };
  };

  beforeEach(() => {
    prismaMock = {
      documentType: {
        findMany: vi.fn(),
        count: vi.fn(),
        findUnique: vi.fn(),
        create: vi.fn(),
        update: vi.fn(),
      },
      auditLog: {
        create: vi.fn(),
      },
      $transaction: vi.fn(),
    };
    prismaMock.$transaction.mockImplementation(
      (cb: (tx: typeof prismaMock) => unknown) => cb(prismaMock),
    );
    service = new DocumentTypesService(prismaMock as never);
  });

  it('creates a document type with normalized code and writes audit log', async () => {
    prismaMock.documentType.findUnique.mockResolvedValue(null);
    prismaMock.documentType.create.mockResolvedValue({
      id: 'dt-1',
      code: 'BILL_OF_LADING',
      name: 'Bill of Lading',
      isActive: true,
    });

    const created = await service.createDocumentType(
      { code: 'bill of lading', name: ' Bill of Lading ' },
      'user-1',
    );

    expect(created.code).toBe('BILL_OF_LADING');
    expect(prismaMock.documentType.create).toHaveBeenCalledWith(
      expect.objectContaining({
        data: { code: 'BILL_OF_LADING', name: 'Bill of Lading', isActive: true },
      }),
    );
    expect(prismaMock.auditLog.create).toHaveBeenCalledTimes(1);
  });

  it('throws ConflictException on duplicate code', async () => {
    prismaMock.documentType.findUnique.mockResolvedValue({ id: 'dt-1' });

    await expect(
      service.createDocumentType(
        { code: 'BILL_OF_LADING', name: 'Bill of Lading' },
        'user-1',
      ),
    ).rejects.toBeInstanceOf(ConflictException);
  });

  it('lists document types with pagination', async () => {
    prismaMock.documentType.findMany.mockResolvedValue([
      { id: 'dt-1', code: 'BILL_OF_LADING', name: 'Bill of Lading', isActive: true },
    ]);
    prismaMock.documentType.count.mockResolvedValue(1);

    const res = await service.listDocumentTypes({ page: 1, limit: 50, isActive: true });

    expect(res.data).toHaveLength(1);
    expect(res.meta.total).toBe(1);
  });

  it('throws NotFoundException when deactivating unknown document type', async () => {
    prismaMock.documentType.findUnique.mockResolvedValue(null);

    await expect(
      service.deactivateDocumentType('missing-id', 'user-1'),
    ).rejects.toBeInstanceOf(NotFoundException);
  });
});
