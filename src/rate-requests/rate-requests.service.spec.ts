import {
  BadRequestException,
  ConflictException,
  NotFoundException,
  UnprocessableEntityException,
} from '@nestjs/common';
import {
  EnquiryStatus,
  NotificationDeliveryStatus,
  RateRequestStatus,
  TransportMode,
} from '@prisma/client';
import { vi } from 'vitest';
import type { PrismaService } from '../database/prisma.service.js';
import type { EmailProvider } from '../notifications/email-provider.interface.js';
import {
  RATE_REQUEST_SEND_EVENT,
  RateRequestsService,
} from './rate-requests.service.js';

describe('RateRequestsService Unit', () => {
  const actorId = '11111111-1111-4111-8111-111111111111';
  const rrId = '22222222-2222-4222-8222-222222222222';
  const enquiryId = '33333333-3333-4333-8333-333333333333';
  const chargeCodeId = '44444444-4444-4444-8444-444444444444';
  const vendorId = '55555555-5555-4555-8555-555555555555';
  const agentId = '66666666-6666-4666-8666-666666666666';
  const templateId = '77777777-7777-4777-8777-777777777777';

  let txMock: {
    $queryRaw: ReturnType<typeof vi.fn>;
    agentEmail: { findFirst: ReturnType<typeof vi.fn> };
    vendorRateRequest: {
      findUnique: ReturnType<typeof vi.fn>;
      findUniqueOrThrow: ReturnType<typeof vi.fn>;
      create: ReturnType<typeof vi.fn>;
      update: ReturnType<typeof vi.fn>;
    };
    vendorRateRequestEmailLog: {
      count: ReturnType<typeof vi.fn>;
      create: ReturnType<typeof vi.fn>;
      update: ReturnType<typeof vi.fn>;
      findFirst: ReturnType<typeof vi.fn>;
    };
    vendorRateRequestRecipient: { update: ReturnType<typeof vi.fn> };
    vendorRateResponse: { count: ReturnType<typeof vi.fn> };
    notificationTemplate: { findFirst: ReturnType<typeof vi.fn> };
    auditLog: { create: ReturnType<typeof vi.fn> };
  };
  let prismaMock: {
    $transaction: ReturnType<typeof vi.fn>;
    vendorRateRequest: {
      findMany: ReturnType<typeof vi.fn>;
      count: ReturnType<typeof vi.fn>;
      findUnique: ReturnType<typeof vi.fn>;
    };
    vendorRateRequestEmailLog: {
      findFirst: ReturnType<typeof vi.fn>;
      findUniqueOrThrow: ReturnType<typeof vi.fn>;
    };
  };
  let emailProviderMock: { sendEmail: ReturnType<typeof vi.fn> };
  let service: RateRequestsService;

  beforeEach(() => {
    txMock = {
      $queryRaw: vi.fn(),
      agentEmail: { findFirst: vi.fn().mockResolvedValue({ id: 'ae-1' }) },
      vendorRateRequest: {
        findUnique: vi.fn().mockResolvedValue(null),
        findUniqueOrThrow: vi.fn().mockResolvedValue({ id: rrId }),
        create: vi.fn().mockResolvedValue({
          id: rrId,
          requestNo: 'RR-001',
          enquiryId,
          mode: TransportMode.SEA,
          status: RateRequestStatus.DRAFT,
          items: [{ id: 'item-1' }],
          recipients: [{ id: 'rec-1' }],
        }),
        update: vi.fn().mockResolvedValue({ id: rrId }),
      },
      vendorRateRequestEmailLog: {
        count: vi.fn().mockResolvedValue(0),
        create: vi.fn().mockResolvedValue({ id: 'log-1' }),
        update: vi.fn().mockResolvedValue({ id: 'log-1' }),
        findFirst: vi.fn().mockResolvedValue(null),
      },
      vendorRateRequestRecipient: {
        update: vi.fn().mockResolvedValue({ id: 'rec-1' }),
      },
      vendorRateResponse: { count: vi.fn().mockResolvedValue(0) },
      notificationTemplate: {
        findFirst: vi.fn().mockResolvedValue({
          id: templateId,
          eventType: RATE_REQUEST_SEND_EVENT,
          subjectTemplate: 'RFQ {{requestNo}}',
          bodyTemplate: 'Items:\n{{itemsSummary}}',
        }),
      },
      auditLog: { create: vi.fn().mockResolvedValue({ id: 'audit-1' }) },
    };

    prismaMock = {
      $transaction: vi.fn((cb: (tx: unknown) => unknown) => cb(txMock)),
      vendorRateRequest: {
        findMany: vi.fn().mockResolvedValue([]),
        count: vi.fn().mockResolvedValue(0),
        findUnique: vi.fn().mockResolvedValue({ id: rrId }),
      },
      vendorRateRequestEmailLog: {
        findFirst: vi.fn().mockResolvedValue(null),
        findUniqueOrThrow: vi.fn().mockResolvedValue({ id: 'log-1' }),
      },
    };

    emailProviderMock = {
      sendEmail: vi.fn().mockResolvedValue({
        status: 'ACCEPTED_BY_SMTP',
        providerMessageId: 'smtp-1',
      }),
    };

    service = new RateRequestsService(
      prismaMock as unknown as PrismaService,
      emailProviderMock as unknown as EmailProvider,
    );
  });

  it('validates recipient XOR, duplicate recipients, and duplicate lineNo', async () => {
    await expect(
      service.createRateRequest(
        {
          requestNo: 'RR-1',
          enquiryId,
          mode: TransportMode.SEA,
          recipients: [{ recipientEmail: 'a@b.com' }],
        },
        actorId,
      ),
    ).rejects.toThrow(BadRequestException);

    await expect(
      service.createRateRequest(
        {
          requestNo: 'RR-1',
          enquiryId,
          mode: TransportMode.SEA,
          recipients: [{ vendorId, agentId, recipientEmail: 'a@b.com' }],
        },
        actorId,
      ),
    ).rejects.toThrow(BadRequestException);

    await expect(
      service.createRateRequest(
        {
          requestNo: 'RR-1',
          enquiryId,
          mode: TransportMode.SEA,
          recipients: [
            { vendorId, recipientEmail: 'Vendor@Example.com' },
            { vendorId, recipientEmail: 'vendor@example.com' },
          ],
        },
        actorId,
      ),
    ).rejects.toThrow(ConflictException);

    await expect(
      service.createRateRequest(
        {
          requestNo: 'RR-1',
          enquiryId,
          mode: TransportMode.SEA,
          items: [
            { lineNo: 1, chargeCodeId },
            { lineNo: 1, chargeCodeId },
          ],
        },
        actorId,
      ),
    ).rejects.toThrow(BadRequestException);
  });

  it('creates draft rate request and writes AuditLog', async () => {
    txMock.$queryRaw
      .mockResolvedValueOnce([
        { id: enquiryId, status: EnquiryStatus.OPEN, enquiry_no: 'ENQ-1' },
      ])
      .mockResolvedValueOnce([{ id: chargeCodeId, is_active: true }])
      .mockResolvedValueOnce([
        { id: vendorId, is_active: true, email: '  RFQ@Vendor.COM ' },
      ]);

    const created = await service.createRateRequest(
      {
        requestNo: ' rr-001 ',
        enquiryId,
        mode: TransportMode.SEA,
        items: [{ lineNo: 1, chargeCodeId }],
        recipients: [{ vendorId, recipientEmail: 'RFQ@Vendor.com' }],
      },
      actorId,
    );

    expect(created.requestNo).toBe('RR-001');
    expect(txMock.auditLog.create).toHaveBeenCalledWith(
      expect.objectContaining({
        data: expect.objectContaining({
          module: 'RATE_REQUESTS',
          action: 'RATE_REQUEST_CREATED',
        }),
      }),
    );
  });

  it('rejects send when items or recipients or template are missing', async () => {
    prismaMock.vendorRateRequest.findUnique.mockResolvedValue({
      id: rrId,
      enquiryId,
      originPortId: null,
      destinationPortId: null,
      items: [],
      recipients: [],
    });

    txMock.$queryRaw
      .mockResolvedValueOnce([
        { id: enquiryId, status: EnquiryStatus.OPEN, enquiry_no: 'ENQ-1' },
      ])
      .mockResolvedValueOnce([
        {
          id: rrId,
          request_no: 'RR-1',
          enquiry_id: enquiryId,
          origin_port_id: null,
          destination_port_id: null,
          mode: TransportMode.SEA,
          due_by: null,
          notes: null,
          status: RateRequestStatus.DRAFT,
        },
      ]);
    txMock.vendorRateRequest.findUniqueOrThrow.mockResolvedValueOnce({
      id: rrId,
      requestNo: 'RR-1',
      enquiryId,
      mode: TransportMode.SEA,
      dueBy: null,
      notes: null,
      enquiry: { enquiryNo: 'ENQ-1' },
      originPort: null,
      destinationPort: null,
      items: [],
      recipients: [],
    });

    await expect(service.sendRateRequest(rrId, actorId)).rejects.toThrow(
      UnprocessableEntityException,
    );
    expect(emailProviderMock.sendEmail).not.toHaveBeenCalled();
  });

  it('rejects close on non-SENT and cancel when responses exist', async () => {
    txMock.$queryRaw.mockResolvedValueOnce([
      { id: rrId, status: RateRequestStatus.DRAFT },
    ]);
    await expect(service.closeRateRequest(rrId, {}, actorId)).rejects.toThrow(
      ConflictException,
    );

    txMock.$queryRaw.mockResolvedValueOnce([
      { id: rrId, status: RateRequestStatus.SENT },
    ]);
    txMock.vendorRateResponse.count.mockResolvedValueOnce(1);
    await expect(service.cancelRateRequest(rrId, {}, actorId)).rejects.toThrow(
      ConflictException,
    );

    prismaMock.vendorRateRequest.findUnique.mockResolvedValueOnce(null);
    await expect(service.getRateRequestById(rrId)).rejects.toThrow(
      NotFoundException,
    );
  });

  it('records FAILED when emailProvider returns DISABLED during send', async () => {
    prismaMock.vendorRateRequest.findUnique.mockResolvedValue({
      id: rrId,
      enquiryId,
      originPortId: null,
      destinationPortId: null,
      items: [{ chargeCodeId, containerTypeId: null }],
      recipients: [{ vendorId, agentId: null }],
    });

    txMock.$queryRaw
      .mockResolvedValueOnce([
        { id: enquiryId, status: EnquiryStatus.OPEN, enquiry_no: 'ENQ-1' },
      ])
      .mockResolvedValueOnce([{ id: chargeCodeId, is_active: true }])
      .mockResolvedValueOnce([
        { id: vendorId, is_active: true, email: 'rfq@vendor.com' },
      ])
      .mockResolvedValueOnce([
        {
          id: rrId,
          request_no: 'RR-1',
          enquiry_id: enquiryId,
          origin_port_id: null,
          destination_port_id: null,
          mode: TransportMode.SEA,
          due_by: null,
          notes: null,
          status: RateRequestStatus.DRAFT,
        },
      ])
      .mockResolvedValueOnce([
        { id: enquiryId, status: EnquiryStatus.OPEN, enquiry_no: 'ENQ-1' },
      ])
      .mockResolvedValueOnce([{ id: chargeCodeId, is_active: true }])
      .mockResolvedValueOnce([
        { id: vendorId, is_active: true, email: 'rfq@vendor.com' },
      ]);

    txMock.vendorRateRequest.findUniqueOrThrow.mockResolvedValueOnce({
      id: rrId,
      requestNo: 'RR-1',
      enquiryId,
      originPortId: null,
      destinationPortId: null,
      mode: TransportMode.SEA,
      dueBy: null,
      notes: null,
      enquiry: { enquiryNo: 'ENQ-1' },
      originPort: null,
      destinationPort: null,
      items: [
        {
          lineNo: 1,
          chargeCodeId,
          containerTypeId: null,
          description: 'Ocean Freight',
          quantity: { toString: () => '2' },
          chargeCode: { code: 'OFR', name: 'Ocean Freight' },
          containerType: null,
        },
      ],
      recipients: [
        {
          id: 'rec-1',
          vendorId,
          agentId: null,
          recipientEmail: 'rfq@vendor.com',
          vendor: { id: vendorId, name: 'Vendor 1', isActive: true },
          agent: null,
        },
      ],
    });

    emailProviderMock.sendEmail.mockResolvedValueOnce({
      status: 'DISABLED',
      errorMessage: 'SMTP disabled',
    });

    await service.sendRateRequest(rrId, actorId);
    expect(txMock.vendorRateRequestEmailLog.update).toHaveBeenCalledWith(
      expect.objectContaining({
        data: expect.objectContaining({
          deliveryStatus: NotificationDeliveryStatus.FAILED,
          errorMessage: 'SMTP disabled',
        }),
      }),
    );
    expect(txMock.vendorRateRequestRecipient.update).not.toHaveBeenCalled();
  });

  it('rejects missing, invalid, and mismatched Vendor.email and enforces AgentEmail FOR SHARE check', async () => {
    // 1. Missing Vendor.email
    txMock.$queryRaw
      .mockResolvedValueOnce([
        { id: enquiryId, status: EnquiryStatus.OPEN, enquiry_no: 'ENQ-1' },
      ])
      .mockResolvedValueOnce([{ id: vendorId, is_active: true, email: null }]);
    await expect(
      service.createRateRequest(
        {
          requestNo: 'RR-VNULL',
          enquiryId,
          mode: TransportMode.SEA,
          recipients: [{ vendorId, recipientEmail: 'rfq@vendor.com' }],
        },
        actorId,
      ),
    ).rejects.toThrow(UnprocessableEntityException);

    // 2. Invalid Vendor.email
    txMock.$queryRaw
      .mockResolvedValueOnce([
        { id: enquiryId, status: EnquiryStatus.OPEN, enquiry_no: 'ENQ-1' },
      ])
      .mockResolvedValueOnce([
        { id: vendorId, is_active: true, email: 'not-an-email' },
      ]);
    await expect(
      service.createRateRequest(
        {
          requestNo: 'RR-VINV',
          enquiryId,
          mode: TransportMode.SEA,
          recipients: [{ vendorId, recipientEmail: 'rfq@vendor.com' }],
        },
        actorId,
      ),
    ).rejects.toThrow(UnprocessableEntityException);

    // 3. Mismatched Vendor.email
    txMock.$queryRaw
      .mockResolvedValueOnce([
        { id: enquiryId, status: EnquiryStatus.OPEN, enquiry_no: 'ENQ-1' },
      ])
      .mockResolvedValueOnce([
        { id: vendorId, is_active: true, email: 'other@vendor.com' },
      ]);
    await expect(
      service.createRateRequest(
        {
          requestNo: 'RR-VMIS',
          enquiryId,
          mode: TransportMode.SEA,
          recipients: [{ vendorId, recipientEmail: 'rfq@vendor.com' }],
        },
        actorId,
      ),
    ).rejects.toThrow(UnprocessableEntityException);

    // 4. Mismatched AgentEmail (no active row returned by FOR SHARE query)
    txMock.$queryRaw
      .mockResolvedValueOnce([
        { id: enquiryId, status: EnquiryStatus.OPEN, enquiry_no: 'ENQ-1' },
      ])
      .mockResolvedValueOnce([{ id: agentId, is_active: true }])
      .mockResolvedValueOnce([]);
    await expect(
      service.createRateRequest(
        {
          requestNo: 'RR-AMIS',
          enquiryId,
          mode: TransportMode.SEA,
          recipients: [{ agentId, recipientEmail: 'wrong@agent.com' }],
        },
        actorId,
      ),
    ).rejects.toThrow(UnprocessableEntityException);
  });
});
