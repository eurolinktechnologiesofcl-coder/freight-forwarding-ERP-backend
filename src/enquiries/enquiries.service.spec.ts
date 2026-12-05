import {
  ConflictException,
  NotFoundException,
  UnprocessableEntityException,
} from '@nestjs/common';
import { EnquiryStatus, TransportMode } from '@prisma/client';
import { vi } from 'vitest';
import type { PrismaService } from '../database/prisma.service.js';
import { EnquiriesService } from './enquiries.service.js';

describe('EnquiriesService Unit', () => {
  const actorId = '11111111-1111-4111-8111-111111111111';
  const enquiryId = '22222222-2222-4222-8222-222222222222';
  const customerId = '33333333-3333-4333-8333-333333333333';
  const originPortId = '44444444-4444-4444-8444-444444444444';
  const destinationPortId = '55555555-5555-4555-8555-555555555555';
  const incotermId = '66666666-6666-4666-8666-666666666666';
  const assignedToId = '77777777-7777-4777-8777-777777777777';

  let txMock: {
    $queryRaw: ReturnType<typeof vi.fn>;
    salesEnquiry: {
      findUnique: ReturnType<typeof vi.fn>;
      findUniqueOrThrow: ReturnType<typeof vi.fn>;
      create: ReturnType<typeof vi.fn>;
      update: ReturnType<typeof vi.fn>;
    };
    vendorRateRequest: { count: ReturnType<typeof vi.fn> };
    costingVersion: { count: ReturnType<typeof vi.fn> };
    quotation: { count: ReturnType<typeof vi.fn> };
    auditLog: { create: ReturnType<typeof vi.fn> };
  };
  let prismaMock: {
    $transaction: ReturnType<typeof vi.fn>;
    salesEnquiry: {
      findMany: ReturnType<typeof vi.fn>;
      count: ReturnType<typeof vi.fn>;
      findUnique: ReturnType<typeof vi.fn>;
    };
  };
  let service: EnquiriesService;

  beforeEach(() => {
    txMock = {
      $queryRaw: vi.fn(),
      salesEnquiry: {
        findUnique: vi.fn().mockResolvedValue(null),
        findUniqueOrThrow: vi.fn().mockResolvedValue({ id: enquiryId }),
        create: vi.fn().mockResolvedValue({
          id: enquiryId,
          enquiryNo: 'ENQ-001',
          customerId,
          mode: TransportMode.SEA,
          status: EnquiryStatus.OPEN,
          originPortId,
          destinationPortId,
          incotermId,
          assignedToId,
        }),
        update: vi.fn().mockResolvedValue({
          id: enquiryId,
          enquiryNo: 'ENQ-001',
          status: EnquiryStatus.OPEN,
        }),
      },
      vendorRateRequest: { count: vi.fn().mockResolvedValue(0) },
      costingVersion: { count: vi.fn().mockResolvedValue(0) },
      quotation: { count: vi.fn().mockResolvedValue(0) },
      auditLog: { create: vi.fn().mockResolvedValue({ id: 'audit-1' }) },
    };

    prismaMock = {
      $transaction: vi.fn((cb: (tx: unknown) => unknown) => cb(txMock)),
      salesEnquiry: {
        findMany: vi.fn().mockResolvedValue([]),
        count: vi.fn().mockResolvedValue(0),
        findUnique: vi.fn().mockResolvedValue({ id: enquiryId }),
      },
    };

    service = new EnquiriesService(prismaMock as unknown as PrismaService);
  });

  it('creates standalone enquiry with normalized enquiryNo, locks master refs, and writes AuditLog', async () => {
    txMock.$queryRaw
      .mockResolvedValueOnce([{ id: customerId, is_active: true }])
      .mockResolvedValueOnce([{ id: originPortId, is_active: true }])
      .mockResolvedValueOnce([{ id: destinationPortId, is_active: true }])
      .mockResolvedValueOnce([{ id: incotermId, is_active: true }])
      .mockResolvedValueOnce([{ id: assignedToId, is_active: true }]);

    const res = await service.createEnquiry(
      {
        enquiryNo: '  enq-001 ',
        mode: TransportMode.SEA,
        customerId,
        originPortId,
        destinationPortId,
        incotermId,
        cargoDescription: '2x40HC',
        assignedToId,
      },
      actorId,
    );

    expect(res.enquiryNo).toBe('ENQ-001');
    expect(txMock.salesEnquiry.create).toHaveBeenCalledWith(
      expect.objectContaining({
        data: expect.objectContaining({
          enquiryNo: 'ENQ-001',
          customerId,
          createdById: actorId,
        }),
      }),
    );
    expect(txMock.auditLog.create).toHaveBeenCalledWith(
      expect.objectContaining({
        data: expect.objectContaining({
          module: 'ENQUIRIES',
          action: 'ENQUIRY_CREATED',
        }),
      }),
    );
  });

  it('rejects duplicate enquiryNo and inactive/missing master references', async () => {
    txMock.$queryRaw.mockResolvedValueOnce([{ id: customerId, is_active: false }]);
    await expect(
      service.createEnquiry(
        { enquiryNo: 'ENQ-1', mode: TransportMode.AIR, customerId },
        actorId,
      ),
    ).rejects.toThrow(UnprocessableEntityException);

    txMock.$queryRaw.mockResolvedValueOnce([]);
    await expect(
      service.createEnquiry(
        { enquiryNo: 'ENQ-1', mode: TransportMode.AIR, customerId },
        actorId,
      ),
    ).rejects.toThrow(NotFoundException);

    txMock.$queryRaw.mockResolvedValueOnce([{ id: customerId, is_active: true }]);
    txMock.salesEnquiry.findUnique.mockResolvedValueOnce({ id: 'existing' });
    await expect(
      service.createEnquiry(
        { enquiryNo: 'ENQ-DUP', mode: TransportMode.AIR, customerId },
        actorId,
      ),
    ).rejects.toThrow(ConflictException);
  });

  it('enforces OPEN-only update, rejects clearing customerId on standalone enquiry, and allows null clearing on optional fields', async () => {
    txMock.$queryRaw.mockResolvedValueOnce([
      {
        id: enquiryId,
        enquiry_no: 'ENQ-1',
        lead_id: null,
        customer_id: customerId,
        origin_port_id: originPortId,
        destination_port_id: destinationPortId,
        mode: TransportMode.SEA,
        incoterm_id: incotermId,
        cargo_description: 'Old',
        status: EnquiryStatus.QUOTED,
        assigned_to_id: null,
      },
    ]);

    await expect(
      service.updateEnquiry(enquiryId, { cargoDescription: 'New' }, actorId),
    ).rejects.toThrow(ConflictException);

    txMock.$queryRaw.mockResolvedValueOnce([
      {
        id: enquiryId,
        enquiry_no: 'ENQ-1',
        lead_id: null,
        customer_id: customerId,
        origin_port_id: originPortId,
        destination_port_id: destinationPortId,
        mode: TransportMode.SEA,
        incoterm_id: incotermId,
        cargo_description: 'Old',
        status: EnquiryStatus.OPEN,
        assigned_to_id: null,
      },
    ]);

    await expect(
      service.updateEnquiry(enquiryId, { customerId: null }, actorId),
    ).rejects.toThrow(UnprocessableEntityException);

    txMock.$queryRaw.mockResolvedValueOnce([
      {
        id: enquiryId,
        enquiry_no: 'ENQ-1',
        lead_id: null,
        customer_id: customerId,
        origin_port_id: originPortId,
        destination_port_id: destinationPortId,
        mode: TransportMode.SEA,
        incoterm_id: incotermId,
        cargo_description: 'Old',
        status: EnquiryStatus.OPEN,
        assigned_to_id: null,
      },
    ]);

    await service.updateEnquiry(
      enquiryId,
      { originPortId: null, cargoDescription: null },
      actorId,
    );
    expect(txMock.salesEnquiry.update).toHaveBeenCalledWith(
      expect.objectContaining({
        data: expect.objectContaining({
          originPort: { disconnect: true },
          cargoDescription: null,
        }),
      }),
    );
  });

  it('cancels OPEN enquiry without blockers and blocks active downstream records', async () => {
    txMock.$queryRaw.mockResolvedValueOnce([
      {
        id: enquiryId,
        enquiry_no: 'ENQ-1',
        lead_id: null,
        customer_id: customerId,
        origin_port_id: null,
        destination_port_id: null,
        mode: TransportMode.SEA,
        incoterm_id: null,
        cargo_description: null,
        status: EnquiryStatus.OPEN,
        assigned_to_id: null,
      },
    ]);
    txMock.vendorRateRequest.count.mockResolvedValueOnce(1);

    await expect(
      service.cancelEnquiry(enquiryId, { reason: 'No longer needed' }, actorId),
    ).rejects.toThrow(ConflictException);

    txMock.$queryRaw.mockResolvedValueOnce([
      {
        id: enquiryId,
        enquiry_no: 'ENQ-1',
        lead_id: null,
        customer_id: customerId,
        origin_port_id: null,
        destination_port_id: null,
        mode: TransportMode.SEA,
        incoterm_id: null,
        cargo_description: null,
        status: EnquiryStatus.OPEN,
        assigned_to_id: null,
      },
    ]);
    txMock.vendorRateRequest.count.mockResolvedValueOnce(0);
    txMock.costingVersion.count.mockResolvedValueOnce(0);
    txMock.quotation.count.mockResolvedValueOnce(0);

    await service.cancelEnquiry(enquiryId, { reason: 'Client withdrew' }, actorId);
    expect(txMock.auditLog.create).toHaveBeenCalledWith(
      expect.objectContaining({
        data: expect.objectContaining({
          action: 'ENQUIRY_CANCELLED',
          description: expect.stringContaining('Client withdrew'),
        }),
      }),
    );
  });

  it('lists enquiries with deterministic ordering and throws 404 when detail missing', async () => {
    const page = await service.listEnquiries({ page: 2, limit: 10 });
    expect(page.meta).toEqual({ page: 2, limit: 10, total: 0, totalPages: 0 });
    expect(prismaMock.salesEnquiry.findMany).toHaveBeenCalledWith(
      expect.objectContaining({
        orderBy: [{ createdAt: 'desc' }, { id: 'asc' }],
        skip: 10,
        take: 10,
      }),
    );

    prismaMock.salesEnquiry.findUnique.mockResolvedValueOnce(null);
    await expect(service.getEnquiryById(enquiryId)).rejects.toThrow(
      NotFoundException,
    );
  });
});
