import {
  BadRequestException,
  ConflictException,
  ForbiddenException,
  NotFoundException,
} from '@nestjs/common';
import { vi } from 'vitest';
import type { PrismaService } from '../database/prisma.service.js';
import { DocumentChecklistsService } from './document-checklists.service.js';

describe('DocumentChecklistsService', () => {
  const jobId = '11111111-1111-4111-8111-111111111111';
  const countryId = '22222222-2222-4222-8222-222222222222';
  const otherCountryId = '33333333-3333-4333-8333-333333333333';
  const portId = '44444444-4444-4444-8444-444444444444';
  const itemId = '55555555-5555-4555-8555-555555555555';
  const docId = '66666666-6666-4666-8666-666666666666';
  const verId = '77777777-7777-4777-8777-777777777777';
  const requesterId = '88888888-8888-4888-8888-888888888888';
  const approverId = '99999999-9999-4999-8999-999999999999';

  let service: DocumentChecklistsService;
  let txMock: {
    $queryRaw: ReturnType<typeof vi.fn>;
    documentChecklistRule: {
      create: ReturnType<typeof vi.fn>;
      update: ReturnType<typeof vi.fn>;
      findMany: ReturnType<typeof vi.fn>;
    };
    jobDocumentChecklist: {
      findUnique: ReturnType<typeof vi.fn>;
      create: ReturnType<typeof vi.fn>;
      update: ReturnType<typeof vi.fn>;
    };
    jobDocumentWaiverLog: { create: ReturnType<typeof vi.fn> };
    port: { findUnique: ReturnType<typeof vi.fn> };
    document: { findMany: ReturnType<typeof vi.fn> };
    auditLog: { create: ReturnType<typeof vi.fn> };
  };
  let prismaMock: {
    country: { findUnique: ReturnType<typeof vi.fn> };
    port: { findUnique: ReturnType<typeof vi.fn> };
    documentChecklistRule: {
      findUnique: ReturnType<typeof vi.fn>;
      findMany: ReturnType<typeof vi.fn>;
    };
    job: { findUnique: ReturnType<typeof vi.fn> };
    jobDocumentChecklist: {
      findMany: ReturnType<typeof vi.fn>;
      findFirst: ReturnType<typeof vi.fn>;
    };
    jobDocumentWaiverLog: { findMany: ReturnType<typeof vi.fn> };
    document: { findMany: ReturnType<typeof vi.fn> };
    $transaction: ReturnType<typeof vi.fn>;
  };

  beforeEach(() => {
    txMock = {
      $queryRaw: vi.fn(),
      documentChecklistRule: {
        create: vi.fn(),
        update: vi.fn(),
        findMany: vi.fn(),
      },
      jobDocumentChecklist: {
        findUnique: vi.fn(),
        create: vi.fn(),
        update: vi.fn(),
      },
      jobDocumentWaiverLog: { create: vi.fn().mockResolvedValue({}) },
      port: { findUnique: vi.fn() },
      document: { findMany: vi.fn().mockResolvedValue([]) },
      auditLog: { create: vi.fn().mockResolvedValue({}) },
    };

    prismaMock = {
      country: { findUnique: vi.fn().mockResolvedValue({ id: countryId }) },
      port: { findUnique: vi.fn().mockResolvedValue({ id: portId, countryId }) },
      documentChecklistRule: {
        findUnique: vi.fn(),
        findMany: vi.fn().mockResolvedValue([]),
      },
      job: {
        findUnique: vi.fn().mockResolvedValue({
          id: jobId,
          mode: 'SEA',
          destinationPortId: portId,
          destinationPort: { id: portId, countryId },
        }),
      },
      jobDocumentChecklist: {
        findMany: vi.fn().mockResolvedValue([]),
        findFirst: vi.fn(),
      },
      jobDocumentWaiverLog: { findMany: vi.fn().mockResolvedValue([]) },
      document: { findMany: vi.fn().mockResolvedValue([]) },
      $transaction: vi.fn(async (cb: (tx: typeof txMock) => Promise<unknown>) => cb(txMock)),
    };

    service = new DocumentChecklistsService(prismaMock as unknown as PrismaService);
  });

  it('rejects rule creation when destination port belongs to a different country', async () => {
    txMock.$queryRaw
      .mockResolvedValueOnce([{ id: countryId, is_active: true }])
      .mockResolvedValueOnce([{ id: portId, country_id: otherCountryId, is_active: true }]);

    await expect(
      service.createRule(
        {
          code: 'RULE-1',
          name: 'Invalid Port Country',
          documentType: 'BILL_OF_LADING',
          destinationCountryId: countryId,
          destinationPortId: portId,
        },
        requesterId,
      ),
    ).rejects.toThrow(BadRequestException);
  });

  it('rejects rule creation when destination port is missing or inactive', async () => {
    txMock.$queryRaw.mockResolvedValueOnce([]);
    await expect(
      service.createRule(
        {
          code: 'RULE-MISSING-PORT',
          name: 'Missing Port',
          documentType: 'BILL_OF_LADING',
          destinationPortId: portId,
        },
        requesterId,
      ),
    ).rejects.toThrow(BadRequestException);

    txMock.$queryRaw.mockResolvedValueOnce([
      { id: portId, country_id: countryId, is_active: false },
    ]);
    await expect(
      service.createRule(
        {
          code: 'RULE-INACTIVE-PORT',
          name: 'Inactive Port',
          documentType: 'BILL_OF_LADING',
          destinationPortId: portId,
        },
        requesterId,
      ),
    ).rejects.toThrow(ConflictException);
  });

  it('rejects activating a checklist rule when its destination port is inactive', async () => {
    prismaMock.documentChecklistRule.findUnique.mockResolvedValueOnce({
      id: 'rule-1',
      code: 'RULE-1',
      destinationCountryId: null,
      destinationPortId: portId,
      isActive: false,
    });
    txMock.$queryRaw.mockResolvedValueOnce([
      { id: portId, country_id: countryId, is_active: false },
    ]);

    await expect(
      service.updateRule('rule-1', { isActive: true }, requesterId),
    ).rejects.toThrow(ConflictException);
  });

  it('validates and locks Country and Port when updating an active rule without isActive or with isActive: true', async () => {
    prismaMock.documentChecklistRule.findUnique.mockResolvedValue({
      id: 'rule-active',
      code: 'RULE-ACTIVE',
      destinationCountryId: countryId,
      destinationPortId: portId,
      isActive: true,
    });
    txMock.$queryRaw
      .mockResolvedValueOnce([{ id: countryId, is_active: true }])
      .mockResolvedValueOnce([{ id: portId, country_id: countryId, is_active: true }])
      .mockResolvedValueOnce([
        {
          id: 'rule-active',
          destination_country_id: countryId,
          destination_port_id: portId,
          is_active: true,
        },
      ]);
    txMock.documentChecklistRule.update.mockResolvedValueOnce({
      id: 'rule-active',
      code: 'RULE-ACTIVE',
      name: 'Renamed Active Rule',
      isActive: true,
    });

    const updatedWithoutFlag = await service.updateRule(
      'rule-active',
      { name: 'Renamed Active Rule' },
      requesterId,
    );
    expect(updatedWithoutFlag.name).toBe('Renamed Active Rule');
    expect(txMock.$queryRaw).toHaveBeenCalledTimes(3);

    txMock.$queryRaw.mockReset();
    txMock.$queryRaw
      .mockResolvedValueOnce([{ id: countryId, is_active: true }])
      .mockResolvedValueOnce([{ id: portId, country_id: countryId, is_active: true }])
      .mockResolvedValueOnce([
        {
          id: 'rule-active',
          destination_country_id: countryId,
          destination_port_id: portId,
          is_active: true,
        },
      ]);
    txMock.documentChecklistRule.update.mockResolvedValueOnce({
      id: 'rule-active',
      code: 'RULE-ACTIVE',
      name: 'Explicit Active',
      isActive: true,
    });

    const updatedWithFlag = await service.updateRule(
      'rule-active',
      { name: 'Explicit Active', isActive: true },
      requesterId,
    );
    expect(updatedWithFlag.isActive).toBe(true);
    expect(txMock.$queryRaw).toHaveBeenCalledTimes(3);
  });

  it('does not require active geography when updating an inactive rule without reactivation', async () => {
    prismaMock.documentChecklistRule.findUnique.mockResolvedValueOnce({
      id: 'rule-inactive',
      code: 'RULE-INACTIVE',
      destinationCountryId: countryId,
      destinationPortId: portId,
      isActive: false,
    });
    txMock.$queryRaw.mockResolvedValueOnce([
      {
        id: 'rule-inactive',
        destination_country_id: countryId,
        destination_port_id: portId,
        is_active: false,
      },
    ]);
    txMock.documentChecklistRule.update.mockResolvedValueOnce({
      id: 'rule-inactive',
      code: 'RULE-INACTIVE',
      name: 'Renamed Inactive',
      isActive: false,
    });

    const result = await service.updateRule(
      'rule-inactive',
      { name: 'Renamed Inactive' },
      requesterId,
    );
    expect(result.isActive).toBe(false);
    expect(txMock.$queryRaw).toHaveBeenCalledTimes(1);
  });

  it('rejects inactive Country, Port-Country mismatch, and concurrent active-status change on updateRule', async () => {
    prismaMock.documentChecklistRule.findUnique.mockResolvedValue({
      id: 'rule-1',
      code: 'RULE-1',
      destinationCountryId: countryId,
      destinationPortId: portId,
      isActive: true,
    });

    // Inactive country
    txMock.$queryRaw.mockResolvedValueOnce([{ id: countryId, is_active: false }]);
    await expect(
      service.updateRule('rule-1', { name: 'Fail Country' }, requesterId),
    ).rejects.toThrow(ConflictException);

    // Port-country mismatch
    txMock.$queryRaw
      .mockResolvedValueOnce([{ id: countryId, is_active: true }])
      .mockResolvedValueOnce([
        { id: portId, country_id: otherCountryId, is_active: true },
      ]);
    await expect(
      service.updateRule('rule-1', { name: 'Fail Mismatch' }, requesterId),
    ).rejects.toThrow(BadRequestException);

    // Concurrent is_active drift detected after FOR UPDATE
    txMock.$queryRaw
      .mockResolvedValueOnce([{ id: countryId, is_active: true }])
      .mockResolvedValueOnce([{ id: portId, country_id: countryId, is_active: true }])
      .mockResolvedValueOnce([
        {
          id: 'rule-1',
          destination_country_id: countryId,
          destination_port_id: portId,
          is_active: false,
        },
      ]);
    await expect(
      service.updateRule('rule-1', { name: 'Stale Active Status' }, requesterId),
    ).rejects.toThrow(ConflictException);
  });

  it('resolves overlapping rules with mandatory-wins and conservative waiver evaluation', async () => {
    prismaMock.documentChecklistRule.findMany.mockResolvedValueOnce([
      {
        id: 'rule-global',
        code: 'GLOBAL_BOL',
        documentType: 'BILL_OF_LADING',
        mode: null,
        destinationCountryId: null,
        destinationPortId: null,
        isMandatory: true,
        allowWaiver: false,
        isActive: true,
      },
      {
        id: 'rule-port-opt',
        code: 'PORT_BOL_OPT',
        documentType: 'BILL_OF_LADING',
        mode: 'SEA',
        destinationCountryId: countryId,
        destinationPortId: portId,
        isMandatory: false,
        allowWaiver: true,
        isActive: true,
      },
      {
        id: 'rule-coo',
        code: 'COO_SEA',
        documentType: 'CERTIFICATE_OF_ORIGIN',
        mode: 'SEA',
        destinationCountryId: countryId,
        destinationPortId: null,
        isMandatory: true,
        allowWaiver: true,
        isActive: true,
      },
    ]);

    const resolved = await service.resolveApplicableRulesForJob(jobId);
    expect(resolved).toHaveLength(2);

    const bol = resolved.find((r) => r.documentType === 'BILL_OF_LADING')!;
    expect(bol.isMandatory).toBe(true);
    expect(bol.allowWaiver).toBe(false);
    expect(bol.checklistRuleId).toBe('rule-global');

    const coo = resolved.find((r) => r.documentType === 'CERTIFICATE_OF_ORIGIN')!;
    expect(coo.isMandatory).toBe(true);
    expect(coo.allowWaiver).toBe(true);
  });

  it('evaluates live checklist readiness from actual current verified document versions, not stale status', async () => {
    prismaMock.jobDocumentChecklist.findMany.mockResolvedValueOnce([
      {
        id: itemId,
        jobId,
        checklistRuleId: 'rule-1',
        documentType: 'BILL_OF_LADING',
        isMandatory: true,
        allowWaiver: false,
        status: 'SATISFIED', // stale stored status!
        satisfiedDocumentId: docId,
        waiverStatus: 'NONE',
        waiverReason: null,
        waiverDecisionReason: null,
        waiverRequestedById: null,
        waiverRequestedAt: null,
        waiverApprovedById: null,
        waiverApprovedAt: null,
      },
    ]);

    // Current version is REJECTED -> live readiness must be FALSE
    prismaMock.document.findMany.mockResolvedValueOnce([
      {
        id: docId,
        jobId,
        documentType: 'BILL_OF_LADING',
        isArchived: false,
        currentVersion: { id: verId, status: 'REJECTED' },
      },
    ]);

    const reportUnsatisfied = await service.getJobChecklist(jobId);
    expect(reportUnsatisfied.isReadyForClosure).toBe(false);
    expect(reportUnsatisfied.missingMandatoryDocumentTypes).toEqual(['BILL_OF_LADING']);
    expect(reportUnsatisfied.items[0].isLiveSatisfied).toBe(false);

    // Now current version is VERIFIED -> live readiness is TRUE
    prismaMock.jobDocumentChecklist.findMany.mockResolvedValueOnce([
      {
        id: itemId,
        jobId,
        checklistRuleId: 'rule-1',
        documentType: 'BILL_OF_LADING',
        isMandatory: true,
        allowWaiver: false,
        status: 'SATISFIED',
        satisfiedDocumentId: docId,
        waiverStatus: 'NONE',
        waiverReason: null,
        waiverDecisionReason: null,
        waiverRequestedById: null,
        waiverRequestedAt: null,
        waiverApprovedById: null,
        waiverApprovedAt: null,
      },
    ]);
    prismaMock.document.findMany.mockResolvedValueOnce([
      {
        id: docId,
        jobId,
        documentType: 'BILL_OF_LADING',
        isArchived: false,
        currentVersion: { id: verId, status: 'VERIFIED' },
      },
    ]);

    const reportSatisfied = await service.getJobChecklist(jobId);
    expect(reportSatisfied.isReadyForClosure).toBe(true);
    expect(reportSatisfied.items[0].liveSatisfactionSource).toBe('DOCUMENT');
  });

  it('prevents self-approval and self-rejection of waiver requests, and blocks closed jobs', async () => {
    txMock.$queryRaw
      .mockResolvedValueOnce([{ id: jobId, mode: 'SEA', destination_port_id: portId, closure_status: 'OPEN', is_read_only: false }])
      .mockResolvedValueOnce([
        {
          id: itemId,
          job_id: jobId,
          document_type: 'COO',
          is_mandatory: true,
          allow_waiver: true,
          status: 'PENDING',
          satisfied_document_id: null,
          waiver_status: 'PENDING',
          waiver_requested_by_id: requesterId,
        },
      ]);

    await expect(
      service.approveWaiver(jobId, itemId, { decisionReason: 'Self approve' }, requesterId),
    ).rejects.toThrow(ForbiddenException);

    txMock.$queryRaw
      .mockResolvedValueOnce([{ id: jobId, mode: 'SEA', destination_port_id: portId, closure_status: 'OPEN', is_read_only: false }])
      .mockResolvedValueOnce([
        {
          id: itemId,
          job_id: jobId,
          document_type: 'COO',
          is_mandatory: true,
          allow_waiver: true,
          status: 'PENDING',
          satisfied_document_id: null,
          waiver_status: 'PENDING',
          waiver_requested_by_id: requesterId,
        },
      ]);

    await expect(
      service.rejectWaiver(jobId, itemId, { decisionReason: 'Self reject' }, requesterId),
    ).rejects.toThrow(ForbiddenException);

    // Closed job check
    txMock.$queryRaw.mockResolvedValueOnce([
      { id: jobId, mode: 'SEA', destination_port_id: portId, closure_status: 'CLOSED', is_read_only: true },
    ]);
    await expect(
      service.requestWaiver(jobId, itemId, { reason: 'Urgent' }, requesterId),
    ).rejects.toThrow(ConflictException);
  });

  it('approves waiver by a different user and records waiver log + audit log', async () => {
    txMock.$queryRaw
      .mockResolvedValueOnce([{ id: jobId, mode: 'SEA', destination_port_id: portId, closure_status: 'OPEN', is_read_only: false }])
      .mockResolvedValueOnce([
        {
          id: itemId,
          job_id: jobId,
          document_type: 'COO',
          is_mandatory: true,
          allow_waiver: true,
          status: 'PENDING',
          satisfied_document_id: null,
          waiver_status: 'PENDING',
          waiver_requested_by_id: requesterId,
        },
      ]);
    txMock.jobDocumentChecklist.update.mockResolvedValueOnce({
      id: itemId,
      status: 'WAIVED',
      waiverStatus: 'APPROVED',
    });

    const approved = await service.approveWaiver(
      jobId,
      itemId,
      { decisionReason: 'Confirmed by management' },
      approverId,
    );

    expect(approved.status).toBe('WAIVED');
    expect(txMock.jobDocumentWaiverLog.create).toHaveBeenCalledWith(
      expect.objectContaining({
        data: expect.objectContaining({
          checklistItemId: itemId,
          action: 'APPROVED',
          actedById: approverId,
        }),
      }),
    );
    expect(txMock.auditLog.create).toHaveBeenCalledWith(
      expect.objectContaining({
        data: expect.objectContaining({
          module: 'DOCUMENT_CHECKLISTS',
          action: 'CHECKLIST_WAIVER_APPROVED',
        }),
      }),
    );
  });

  it('rejects cross-job waiver log reads', async () => {
    prismaMock.jobDocumentChecklist.findFirst.mockResolvedValueOnce(null);
    await expect(service.listWaiverLogs(jobId, itemId)).rejects.toThrow(NotFoundException);
  });

  it('rejects waiver request and approval when allowWaiver is false without creating logs', async () => {
    txMock.$queryRaw
      .mockResolvedValueOnce([{ id: jobId, mode: 'SEA', destination_port_id: portId, closure_status: 'OPEN', is_read_only: false }])
      .mockResolvedValueOnce([
        {
          id: itemId,
          job_id: jobId,
          document_type: 'BILL_OF_LADING',
          is_mandatory: true,
          allow_waiver: false,
          status: 'PENDING',
          satisfied_document_id: null,
          waiver_status: 'NONE',
          waiver_requested_by_id: null,
        },
      ]);

    await expect(
      service.requestWaiver(jobId, itemId, { reason: 'Need waiver' }, requesterId),
    ).rejects.toThrow(ConflictException);

    txMock.$queryRaw
      .mockResolvedValueOnce([{ id: jobId, mode: 'SEA', destination_port_id: portId, closure_status: 'OPEN', is_read_only: false }])
      .mockResolvedValueOnce([
        {
          id: itemId,
          job_id: jobId,
          document_type: 'BILL_OF_LADING',
          is_mandatory: true,
          allow_waiver: false,
          status: 'PENDING',
          satisfied_document_id: null,
          waiver_status: 'PENDING',
          waiver_requested_by_id: requesterId,
        },
      ]);

    await expect(
      service.approveWaiver(jobId, itemId, { decisionReason: 'Force approve' }, approverId),
    ).rejects.toThrow(ConflictException);

    expect(txMock.jobDocumentWaiverLog.create).not.toHaveBeenCalled();
    expect(txMock.auditLog.create).not.toHaveBeenCalled();
  });
});
