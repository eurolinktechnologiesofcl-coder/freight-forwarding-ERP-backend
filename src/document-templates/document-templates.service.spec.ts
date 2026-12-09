import { ConflictException, NotFoundException } from '@nestjs/common';
import { describe, expect, it, vi } from 'vitest';
import { DocumentTemplatesService } from './document-templates.service.js';

function createPrismaMock() {
  const tx = {
    documentTemplate: {
      findUnique: vi.fn(),
      create: vi.fn(),
      update: vi.fn(),
    },
    auditLog: {
      create: vi.fn(),
    },
  };

  return {
    documentTemplate: {
      findMany: vi.fn(),
      count: vi.fn(),
      findUnique: vi.fn(),
    },
    job: {
      findUnique: vi.fn(),
    },
    auditLog: {
      create: vi.fn(),
    },
    $transaction: vi.fn((cb: (client: typeof tx) => unknown) => cb(tx)),
    tx,
  };
}

describe('DocumentTemplatesService', () => {
  it('creates a document template and writes an audit log', async () => {
    const prisma = createPrismaMock();
    prisma.documentTemplate.findUnique.mockResolvedValue(null);
    prisma.tx.documentTemplate.create.mockResolvedValue({
      id: 'tpl-1',
      code: 'BL_STANDARD',
      name: 'Standard Bill of Lading',
      documentType: 'BILL_OF_LADING',
      templateContent: '<h1>{{jobNo}}</h1>',
      isActive: true,
    });

    const service = new DocumentTemplatesService(prisma as never);
    const created = await service.create(
      {
        code: 'BL_STANDARD',
        name: 'Standard Bill of Lading',
        documentType: 'BILL_OF_LADING',
        templateContent: '<h1>{{jobNo}}</h1>',
      },
      'user-1',
    );

    expect(created.code).toBe('BL_STANDARD');
    expect(prisma.tx.auditLog.create).toHaveBeenCalledTimes(1);
  });

  it('rejects duplicate template code', async () => {
    const prisma = createPrismaMock();
    prisma.documentTemplate.findUnique.mockResolvedValue({ id: 'tpl-1' });

    const service = new DocumentTemplatesService(prisma as never);
    await expect(
      service.create(
        {
          code: 'BL_STANDARD',
          name: 'Dup',
          documentType: 'BILL_OF_LADING',
          templateContent: '<p>Test</p>',
        },
        'user-1',
      ),
    ).rejects.toThrow(ConflictException);
  });

  it('renders template placeholders from Job data with HTML escaping', async () => {
    const prisma = createPrismaMock();
    prisma.documentTemplate.findUnique.mockResolvedValue({
      id: 'tpl-1',
      code: 'BL_STD',
      name: 'BL Template',
      documentType: 'BILL_OF_LADING',
      templateContent:
        '<p>Job: {{jobNo}} | Customer: {{customerName}} | Container: {{containerNo}} | Unknown: {{unknownField}}</p>',
      isActive: true,
    });
    prisma.job.findUnique.mockResolvedValue({
      id: 'job-1',
      jobNo: 'JOB-202612-00002',
      mode: 'SEA',
      budgetRevenueTotal: '34500.0000',
      customer: {
        code: 'CUS-2026-0002',
        name: 'A & B <Logistics>',
        email: 'a@b.com',
        phone: '123',
      },
      branch: { code: 'BR1', name: 'Kuwait' },
      originPort: {
        code: 'IND',
        name: 'Indian port',
        country: { name: 'India' },
      },
      destinationPort: {
        code: 'KWT',
        name: 'Kuwait port',
        country: { name: 'Kuwait' },
      },
      currency: { code: 'INR' },
      booking: {
        bookingNo: 'BKG-000002',
        incoterm: { code: 'FOB', name: 'Free On Board' },
        quotationVersion: {
          quotation: {
            quotationNo: 'QTN-2026-0003',
            enquiry: { cargoDescription: 'Electronics' },
          },
        },
      },
      carrierBookings: [
        {
          carrierBookingRef: 'CAR211',
          vesselFlightNo: 'MSC-101',
          etd: null,
          eta: null,
          carrier: { name: 'CAR211' },
        },
      ],
      transports: [
        {
          transporterName: 'Express',
          vehicleNo: 'V-1',
          driverName: 'Ali',
          containerNo: 'CONT-99',
          sealNo: 'SEAL-1',
        },
      ],
    });

    const service = new DocumentTemplatesService(prisma as never);
    const rendered = await service.renderForJob('tpl-1', 'job-1', 'user-1');

    expect(rendered.renderedContent).toContain('Job: JOB-202612-00002');
    expect(rendered.renderedContent).toContain(
      'Customer: A &amp; B &lt;Logistics&gt;',
    );
    expect(rendered.renderedContent).toContain('Container: CONT-99');
    expect(rendered.renderedContent).toContain('Unknown: {{unknownField}}');
    expect(rendered.placeholdersUsed).toEqual([
      'jobNo',
      'customerName',
      'containerNo',
    ]);
    expect(prisma.auditLog.create).toHaveBeenCalledTimes(1);
  });

  it('throws NotFoundException when template is missing on render', async () => {
    const prisma = createPrismaMock();
    prisma.documentTemplate.findUnique.mockResolvedValue(null);

    const service = new DocumentTemplatesService(prisma as never);
    await expect(
      service.renderForJob('missing-tpl', 'job-1', 'user-1'),
    ).rejects.toThrow(NotFoundException);
  });
});
