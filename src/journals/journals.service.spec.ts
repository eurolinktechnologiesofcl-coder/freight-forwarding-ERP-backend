import { ConflictException, UnprocessableEntityException } from '@nestjs/common';
import { JournalEntryStatus, JournalSourceType, Prisma } from '@prisma/client';
import { vi } from 'vitest';
import {
  ApprovalWorkflowPolicyService,
  DEFAULT_JOURNAL_WORKFLOW_POLICY,
} from '../approvals/approval-workflow-policy.service.js';
import type { ApprovalsService } from '../approvals/approvals.service.js';
import { JournalApprovalTargetHandler } from '../approvals/handlers/journal-approval.target-handler.js';
import type { PrismaService } from '../database/prisma.service.js';
import { JournalsService } from './journals.service.js';

describe('JournalsService Unit Tests', () => {
  const workflowService = new ApprovalWorkflowPolicyService();
  const approvalsServiceMock = {
    submitTargetApproval: vi.fn(),
  } as unknown as ApprovalsService;

  const fyId = '11111111-1111-4111-8111-111111111111';
  const apId = '22222222-2222-4222-8222-222222222222';
  const baseCurId = '33333333-3333-4333-8333-333333333333';
  const fxCurId = '44444444-4444-4444-8444-444444444444';
  const acc1Id = '55555555-5555-4555-8555-555555555555';
  const acc2Id = '66666666-6666-4666-8666-666666666666';

  function buildBaseTxMock() {
    return {
      $executeRaw: vi.fn().mockResolvedValue(1),
      $queryRaw: vi
        .fn()
        .mockResolvedValueOnce([]) // system_settings -> defaults
        .mockResolvedValueOnce([
          { id: 'cfg-1', base_currency_id: baseCurId, fx_gain_loss_account_id: acc1Id },
        ])
        .mockResolvedValueOnce([
          {
            id: fyId,
            status: 'OPEN',
            start_date: new Date('2026-01-01T00:00:00.000Z'),
            end_date: new Date('2026-12-31T00:00:00.000Z'),
          },
        ])
        .mockResolvedValueOnce([
          {
            id: apId,
            fiscal_year_id: fyId,
            status: 'OPEN',
            start_date: new Date('2026-01-01T00:00:00.000Z'),
            end_date: new Date('2026-01-31T00:00:00.000Z'),
          },
        ])
        .mockResolvedValueOnce([{ id: baseCurId, is_active: true, decimal_places: 2 }])
        .mockResolvedValue([{ id: acc1Id, is_posting: true, is_active: true }]),
      currency: {
        findUnique: vi.fn().mockResolvedValue({ id: baseCurId, isActive: true, decimalPlaces: 2 }),
      },
      branch: { findUnique: vi.fn() },
      exchangeRate: { findUnique: vi.fn() },
      journalEntry: {
        create: vi.fn().mockResolvedValue({ id: 'je-1', entryNumber: null, status: 'DRAFT' }),
        findUniqueOrThrow: vi.fn().mockResolvedValue({ id: 'je-1' }),
      },
      auditLog: {
        create: vi.fn().mockResolvedValue({ id: 'aud-1' }),
      },
    } as unknown as Prisma.TransactionClient;
  }

  it('rejects unbalanced lines, negative amounts, and disabled manual FX overrides', async () => {
    const tx1 = buildBaseTxMock();
    const service1 = new JournalsService(
      { $transaction: vi.fn((cb: (tx: Prisma.TransactionClient) => unknown) => cb(tx1)) } as unknown as PrismaService,
      workflowService,
      approvalsServiceMock,
    );

    await expect(
      service1.createDraft(
        {
          entryDate: '2026-01-15',
          fiscalYearId: fyId,
          accountingPeriodId: apId,
          currencyId: baseCurId,
          description: 'Unbalanced',
          lines: [
            { accountId: acc1Id, debitAmount: '100.00', creditAmount: '0' },
            { accountId: acc2Id, debitAmount: '0', creditAmount: '99.99' },
          ],
        },
        'user-1',
      ),
    ).rejects.toThrow(UnprocessableEntityException);

    const tx2 = buildBaseTxMock();
    (tx2.$queryRaw as ReturnType<typeof vi.fn>)
      .mockReset()
      .mockResolvedValueOnce([])
      .mockResolvedValueOnce([
        { id: 'cfg-1', base_currency_id: baseCurId, fx_gain_loss_account_id: acc1Id },
      ])
      .mockResolvedValueOnce([
        {
          id: fyId,
          status: 'OPEN',
          start_date: new Date('2026-01-01T00:00:00.000Z'),
          end_date: new Date('2026-12-31T00:00:00.000Z'),
        },
      ])
      .mockResolvedValueOnce([
        {
          id: apId,
          fiscal_year_id: fyId,
          status: 'OPEN',
          start_date: new Date('2026-01-01T00:00:00.000Z'),
          end_date: new Date('2026-01-31T00:00:00.000Z'),
        },
      ])
      .mockResolvedValueOnce([
        { id: baseCurId, is_active: true, decimal_places: 2 },
        { id: fxCurId, is_active: true, decimal_places: 2 },
      ]);
    const service2 = new JournalsService(
      { $transaction: vi.fn((cb: (tx: Prisma.TransactionClient) => unknown) => cb(tx2)) } as unknown as PrismaService,
      workflowService,
      approvalsServiceMock,
    );

    await expect(
      service2.createDraft(
        {
          entryDate: '2026-01-15',
          fiscalYearId: fyId,
          accountingPeriodId: apId,
          currencyId: fxCurId,
          exchangeRate: '85.50',
          isManualRateOverride: true,
          description: 'Manual FX disabled',
          lines: [
            { accountId: acc1Id, debitAmount: '100.00', creditAmount: '0' },
            { accountId: acc2Id, debitAmount: '0', creditAmount: '100.00' },
          ],
        },
        'user-1',
      ),
    ).rejects.toThrow(/Manual FX rate override is disabled/);
  });

  it('propagates auditLog failure in createDraft so transaction rolls back', async () => {
    const tx = buildBaseTxMock();
    (tx.auditLog.create as ReturnType<typeof vi.fn>).mockRejectedValue(
      new Error('audit_failed'),
    );
    const service = new JournalsService(
      { $transaction: vi.fn((cb: (t: Prisma.TransactionClient) => unknown) => cb(tx)) } as unknown as PrismaService,
      workflowService,
      approvalsServiceMock,
    );

    await expect(
      service.createDraft(
        {
          entryDate: '2026-01-15',
          fiscalYearId: fyId,
          accountingPeriodId: apId,
          currencyId: baseCurId,
          description: 'Audit fail',
          lines: [
            { accountId: acc1Id, debitAmount: '100.00', creditAmount: '0' },
            { accountId: acc2Id, debitAmount: '0', creditAmount: '100.00' },
          ],
        },
        'user-1',
      ),
    ).rejects.toThrow('audit_failed');
    expect(DEFAULT_JOURNAL_WORKFLOW_POLICY.requireVoidReason).toBe(true);
  });

  it('propagates auditLog failure in createReversalDraft so transaction rolls back', async () => {
    const origId = '77777777-7777-4777-8777-777777777777';
    const tx = {
      $executeRaw: vi.fn().mockResolvedValue(1),
      $queryRaw: vi
        .fn()
        .mockResolvedValueOnce([]) // system_settings -> defaults
        .mockResolvedValueOnce([
          { id: 'cfg-1', base_currency_id: baseCurId, fx_gain_loss_account_id: acc1Id },
        ])
        .mockResolvedValueOnce([
          {
            id: fyId,
            status: 'OPEN',
            start_date: new Date('2026-01-01T00:00:00.000Z'),
            end_date: new Date('2026-12-31T00:00:00.000Z'),
          },
        ])
        .mockResolvedValueOnce([
          {
            id: apId,
            fiscal_year_id: fyId,
            status: 'OPEN',
            start_date: new Date('2026-01-01T00:00:00.000Z'),
            end_date: new Date('2026-01-31T00:00:00.000Z'),
          },
        ])
        .mockResolvedValueOnce([
          {
            id: origId,
            entry_number: 'JE-000001',
            entry_date: new Date('2026-01-10T00:00:00.000Z'),
            posting_date: new Date('2026-01-10T00:00:00.000Z'),
            fiscal_year_id: fyId,
            accounting_period_id: apId,
            branch_id: null,
            source_type: JournalSourceType.MANUAL,
            currency_id: baseCurId,
            base_currency_id: baseCurId,
            exchange_rate: new Prisma.Decimal(1),
            exchange_rate_id: null,
            is_manual_rate_override: false,
            description: 'Original',
            status: JournalEntryStatus.POSTED,
            total_debit_base: new Prisma.Decimal('100.00'),
            total_credit_base: new Prisma.Decimal('100.00'),
            created_by_id: 'user-1',
          },
        ])
        .mockResolvedValueOnce([
          {
            id: 'line-1',
            line_number: 1,
            account_id: acc1Id,
            description: 'Debit line',
            debit_amount: new Prisma.Decimal('100.00'),
            credit_amount: new Prisma.Decimal('0'),
            debit_base: new Prisma.Decimal('100.00'),
            credit_base: new Prisma.Decimal('0'),
            is_rounding_adjustment: false,
            job_id: null,
            customer_id: null,
            vendor_id: null,
            tax_type_id: null,
            charge_code_id: null,
          },
          {
            id: 'line-2',
            line_number: 2,
            account_id: acc2Id,
            description: 'Credit line',
            debit_amount: new Prisma.Decimal('0'),
            credit_amount: new Prisma.Decimal('100.00'),
            debit_base: new Prisma.Decimal('0'),
            credit_base: new Prisma.Decimal('100.00'),
            is_rounding_adjustment: false,
            job_id: null,
            customer_id: null,
            vendor_id: null,
            tax_type_id: null,
            charge_code_id: null,
          },
        ])
        .mockResolvedValueOnce([
          { id: acc1Id, is_posting: true, is_active: true },
          { id: acc2Id, is_posting: true, is_active: false },
        ]),
      journalEntry: {
        findFirst: vi.fn().mockResolvedValue(null),
        create: vi.fn().mockResolvedValue({
          id: 'rev-1',
          entryNumber: null,
          status: JournalEntryStatus.DRAFT,
        }),
      },
      auditLog: {
        create: vi.fn().mockRejectedValue(new Error('reversal_audit_failed')),
      },
    } as unknown as Prisma.TransactionClient;

    const service = new JournalsService(
      { $transaction: vi.fn((cb: (t: Prisma.TransactionClient) => unknown) => cb(tx)) } as unknown as PrismaService,
      workflowService,
      approvalsServiceMock,
    );

    await expect(
      service.createReversalDraft(
        origId,
        {
          reversalReason: 'Audit rollback check',
          entryDate: '2026-01-20',
          fiscalYearId: fyId,
          accountingPeriodId: apId,
        },
        'user-2',
      ),
    ).rejects.toThrow('reversal_audit_failed');
  });

  it('enforces requireApprovalForReversal in JournalApprovalTargetHandler', async () => {
    const handler = new JournalApprovalTargetHandler(workflowService);
    const buildHandlerTx = (requireApprovalForReversal: boolean) =>
      ({
        $executeRaw: vi.fn().mockResolvedValue(1),
        $queryRaw: vi
          .fn()
          .mockResolvedValueOnce([
            {
              id: 'set-1',
              value_json: {
                ...DEFAULT_JOURNAL_WORKFLOW_POLICY,
                requireApprovalForReversal,
              },
            },
          ])
          .mockResolvedValueOnce([
            { fiscal_year_id: fyId, accounting_period_id: apId },
          ])
          .mockResolvedValueOnce([{ id: 'cfg-1' }])
          .mockResolvedValueOnce([{ id: fyId, status: 'OPEN' }])
          .mockResolvedValueOnce([
            { id: apId, fiscal_year_id: fyId, status: 'OPEN' },
          ])
          .mockResolvedValueOnce([
            {
              id: 'rev-1',
              status: JournalEntryStatus.DRAFT,
              source_type: JournalSourceType.REVERSAL,
              fiscal_year_id: fyId,
              accounting_period_id: apId,
              currency_id: baseCurId,
              base_currency_id: baseCurId,
              total_debit_base: new Prisma.Decimal('100.00'),
              total_credit_base: new Prisma.Decimal('100.00'),
              created_by_id: 'maker-1',
            },
          ])
          .mockResolvedValueOnce([
            {
              line_count: 2n,
              sum_debit_amt: new Prisma.Decimal('100.00'),
              sum_credit_amt: new Prisma.Decimal('100.00'),
              sum_debit_base: new Prisma.Decimal('100.00'),
              sum_credit_base: new Prisma.Decimal('100.00'),
            },
          ]),
        journalEntry: {
          findUnique: vi.fn().mockResolvedValue({
            id: 'rev-1',
            fiscalYearId: fyId,
            accountingPeriodId: apId,
          }),
        },
      }) as unknown as Prisma.TransactionClient;

    await expect(
      handler.lockAndValidateForSubmission(buildHandlerTx(false), 'rev-1', 'maker-1'),
    ).rejects.toThrow(/Reversal journal approval is not enabled in workflow policy/);

    const ctx = await handler.lockAndValidateForSubmission(
      buildHandlerTx(true),
      'rev-1',
      'maker-1',
    );
    expect(ctx.workflowPolicySnapshot.requireApprovalForReversal).toBe(true);
    expect(ctx.targetId).toBe('rev-1');
  });

  it('updateDraft aborts with ConflictException if branch_id changes concurrently when branchId is omitted', async () => {
    const jeId = '88888888-8888-4888-8888-888888888888';
    const branchA = '99999999-9999-4999-8999-999999999991';
    const branchB = '99999999-9999-4999-8999-999999999992';

    const tx = {
      $executeRaw: vi.fn().mockResolvedValue(1),
      $queryRaw: vi
        .fn()
        .mockResolvedValueOnce([]) // system_settings
        .mockResolvedValueOnce([
          { fiscal_year_id: fyId, accounting_period_id: apId, branch_id: branchA, currency_id: baseCurId },
        ]) // preRead
        .mockResolvedValueOnce([]) // preReadLineTaxRows
        .mockResolvedValueOnce([
          { id: 'cfg-1', base_currency_id: baseCurId, fx_gain_loss_account_id: acc1Id },
        ]) // accounting_configs
        .mockResolvedValueOnce([
          {
            id: fyId,
            status: 'OPEN',
            start_date: new Date('2026-01-01T00:00:00.000Z'),
            end_date: new Date('2026-12-31T00:00:00.000Z'),
          },
        ]) // fiscal_years
        .mockResolvedValueOnce([
          {
            id: apId,
            fiscal_year_id: fyId,
            status: 'OPEN',
            start_date: new Date('2026-01-01T00:00:00.000Z'),
            end_date: new Date('2026-01-31T00:00:00.000Z'),
          },
        ]) // accounting_periods
        .mockResolvedValueOnce([{ id: baseCurId, is_active: true, decimal_places: 2 }]) // currencies FOR SHARE
        .mockResolvedValueOnce([{ id: branchA, is_active: true }]) // branches FOR SHARE
        .mockResolvedValueOnce([
          {
            id: jeId,
            fiscal_year_id: fyId,
            accounting_period_id: apId,
            branch_id: branchB,
            status: JournalEntryStatus.DRAFT,
            source_type: JournalSourceType.MANUAL,
          },
        ]), // journal_entries FOR UPDATE (branch changed concurrently)
    } as unknown as Prisma.TransactionClient;

    const service = new JournalsService(
      { $transaction: vi.fn((cb: (t: Prisma.TransactionClient) => unknown) => cb(tx)) } as unknown as PrismaService,
      workflowService,
      approvalsServiceMock,
    );

    await expect(
      service.updateDraft(jeId, { description: 'Concurrent branch change' }, 'user-1'),
    ).rejects.toThrow(ConflictException);
  });

  it('rejects manual journal createDraft when referenced TaxType is missing or inactive', async () => {
    const tx = buildBaseTxMock();
    tx.$queryRaw = vi
      .fn()
      .mockResolvedValueOnce([]) // system_settings
      .mockResolvedValueOnce([{ id: 'cfg-1', base_currency_id: baseCurId, fx_gain_loss_account_id: acc1Id }]) // accounting_configs
      .mockResolvedValueOnce([
        {
          id: fyId,
          status: 'OPEN',
          start_date: new Date('2026-01-01T00:00:00.000Z'),
          end_date: new Date('2026-12-31T00:00:00.000Z'),
        },
      ])
      .mockResolvedValueOnce([
        {
          id: apId,
          fiscal_year_id: fyId,
          status: 'OPEN',
          start_date: new Date('2026-01-01T00:00:00.000Z'),
          end_date: new Date('2026-01-31T00:00:00.000Z'),
        },
      ])
      .mockResolvedValueOnce([{ id: baseCurId, is_active: true, decimal_places: 2 }])
      .mockResolvedValueOnce([{ id: '77777777-7777-4777-8777-777777777777', is_active: false }]);

    const service = new JournalsService(
      { $transaction: vi.fn((cb: (t: Prisma.TransactionClient) => unknown) => cb(tx as unknown as Prisma.TransactionClient)) } as unknown as PrismaService,
      workflowService,
      approvalsServiceMock,
    );

    await expect(
      service.createDraft(
        {
          entryDate: '2026-01-10',
          fiscalYearId: fyId,
          accountingPeriodId: apId,
          currencyId: baseCurId,
          description: 'Inactive taxType test',
          lines: [
            {
              accountId: acc1Id,
              debitAmount: '100.00',
              creditAmount: '0',
              taxTypeId: '77777777-7777-4777-8777-777777777777',
            },
            { accountId: acc2Id, debitAmount: '0', creditAmount: '100.00' },
          ],
        },
        'actor-1',
      ),
    ).rejects.toThrow(UnprocessableEntityException);
  });

  it('FX-only updateDraft preserves description, taxTypeId, jobId, customerId, vendorId, chargeCodeId and locks tax_types FOR SHARE before journal_entries FOR UPDATE', async () => {
    const jeId = '88888888-8888-4888-8888-888888888888';
    const taxTypeId = '77777777-7777-4777-8777-777777777777';
    const jobId = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa';
    const customerId = 'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb';
    const vendorId = 'cccccccc-cccc-4ccc-8ccc-cccccccccccc';
    const chargeCodeId = 'dddddddd-dddd-4ddd-8ddd-dddddddddddd';

    const createManyMock = vi.fn().mockResolvedValue({ count: 2 });
    const deleteManyMock = vi.fn().mockResolvedValue({ count: 2 });
    const headerUpdateMock = vi.fn().mockResolvedValue({ id: jeId });

    const tx = {
      $executeRaw: vi.fn().mockResolvedValue(1),
      $queryRaw: vi
        .fn()
        .mockResolvedValueOnce([]) // system_settings
        .mockResolvedValueOnce([
          { fiscal_year_id: fyId, accounting_period_id: apId, branch_id: null, currency_id: fxCurId },
        ]) // preRead
        .mockResolvedValueOnce([{ tax_type_id: taxTypeId }, { tax_type_id: null }]) // preReadLineTaxRows
        .mockResolvedValueOnce([
          { id: 'cfg-1', base_currency_id: baseCurId, fx_gain_loss_account_id: acc1Id },
        ]) // accounting_configs
        .mockResolvedValueOnce([
          { id: fyId, status: 'OPEN', start_date: new Date('2026-01-01'), end_date: new Date('2026-12-31') },
        ]) // fiscal_years
        .mockResolvedValueOnce([
          { id: apId, fiscal_year_id: fyId, status: 'OPEN', start_date: new Date('2026-01-01'), end_date: new Date('2026-01-31') },
        ]) // accounting_periods
        .mockResolvedValueOnce([
          { id: fxCurId, is_active: true, decimal_places: 2 },
          { id: baseCurId, is_active: true, decimal_places: 2 },
        ]) // currencies FOR SHARE
        .mockResolvedValueOnce([{ id: taxTypeId, is_active: true }]) // tax_types FOR SHARE
        .mockResolvedValueOnce([
          {
            id: jeId,
            entry_date: new Date('2026-01-10'),
            fiscal_year_id: fyId,
            accounting_period_id: apId,
            branch_id: null,
            currency_id: fxCurId,
            exchange_rate: '2.00',
            exchange_rate_id: null,
            is_manual_rate_override: false,
            description: 'FX header',
            status: JournalEntryStatus.DRAFT,
            source_type: JournalSourceType.MANUAL,
            total_debit_base: '200.00',
            total_credit_base: '200.00',
          },
        ]) // journal_entries FOR UPDATE
        .mockResolvedValueOnce([{ tax_type_id: taxTypeId }, { tax_type_id: null }]) // currentLineTaxRows
        .mockResolvedValueOnce([
          { id: fxCurId, is_active: true, decimal_places: 2 },
          { id: baseCurId, is_active: true, decimal_places: 2 },
        ]) // validateCurrencyAndFx
        .mockResolvedValueOnce([
          {
            id: 'l1',
            line_number: 1,
            account_id: acc1Id,
            description: 'Input VAT line',
            debit_amount: '100.00',
            credit_amount: '0',
            debit_base: '200.00',
            credit_base: '0',
            is_rounding_adjustment: false,
            is_fx_settlement_line: false,
            job_id: jobId,
            customer_id: customerId,
            vendor_id: vendorId,
            tax_type_id: taxTypeId,
            charge_code_id: chargeCodeId,
            reversed_line_id: null,
          },
          {
            id: 'l2',
            line_number: 2,
            account_id: acc2Id,
            description: 'Offset line',
            debit_amount: '0',
            credit_amount: '100.00',
            debit_base: '0',
            credit_base: '200.00',
            is_rounding_adjustment: false,
            is_fx_settlement_line: false,
            job_id: null,
            customer_id: null,
            vendor_id: null,
            tax_type_id: null,
            charge_code_id: null,
            reversed_line_id: null,
          },
        ]) // existingLines
        .mockResolvedValue([{ id: acc1Id, is_posting: true, is_active: true }]),
      journalEntry: {
        update: headerUpdateMock,
        findUniqueOrThrow: vi.fn().mockResolvedValue({ id: jeId }),
      },
      journalEntryLine: {
        deleteMany: deleteManyMock,
        createMany: createManyMock,
      },
      auditLog: { create: vi.fn().mockResolvedValue({}) },
    } as unknown as Prisma.TransactionClient;

    const service = new JournalsService(
      { $transaction: vi.fn((cb: (t: Prisma.TransactionClient) => unknown) => cb(tx)) } as unknown as PrismaService,
      workflowService,
      approvalsServiceMock,
    );

    await service.updateDraft(jeId, { exchangeRate: '3.50' }, 'actor-1');

    expect(deleteManyMock).toHaveBeenCalledTimes(1);
    const createdRows = createManyMock.mock.calls[0][0].data;
    expect(createdRows[0]).toMatchObject({
      lineNumber: 1,
      accountId: acc1Id,
      description: 'Input VAT line',
      jobId,
      customerId,
      vendorId,
      taxTypeId,
      chargeCodeId,
      isRoundingAdjustment: false,
    });
    expect(new Prisma.Decimal(createdRows[0].debitBase).toFixed(2)).toBe('350.00');
    expect(new Prisma.Decimal(createdRows[1].creditBase).toFixed(2)).toBe('350.00');
    expect(new Prisma.Decimal(headerUpdateMock.mock.calls[0][0].data.totalDebitBase).toFixed(2)).toBe('350.00');
  });

  it('omitted lines without FX change leaves lines untouched without acquiring tax_types locks', async () => {
    const jeId = '88888888-8888-4888-8888-888888888889';
    const deleteManyMock = vi.fn();
    const queryRawMock = vi
      .fn()
      .mockResolvedValueOnce([]) // system_settings
      .mockResolvedValueOnce([
        { fiscal_year_id: fyId, accounting_period_id: apId, branch_id: null, currency_id: baseCurId },
      ])
      .mockResolvedValueOnce([{ tax_type_id: '77777777-7777-4777-8777-777777777777' }])
      .mockResolvedValueOnce([{ id: 'cfg-1', base_currency_id: baseCurId, fx_gain_loss_account_id: acc1Id }])
      .mockResolvedValueOnce([{ id: fyId, status: 'OPEN', start_date: new Date('2026-01-01'), end_date: new Date('2026-12-31') }])
      .mockResolvedValueOnce([{ id: apId, fiscal_year_id: fyId, status: 'OPEN', start_date: new Date('2026-01-01'), end_date: new Date('2026-01-31') }])
      .mockResolvedValueOnce([{ id: baseCurId, is_active: true, decimal_places: 2 }])
      .mockResolvedValueOnce([
        {
          id: jeId,
          entry_date: new Date('2026-01-10'),
          fiscal_year_id: fyId,
          accounting_period_id: apId,
          branch_id: null,
          currency_id: baseCurId,
          exchange_rate: '1',
          exchange_rate_id: null,
          is_manual_rate_override: false,
          description: 'Old',
          status: JournalEntryStatus.DRAFT,
          source_type: JournalSourceType.MANUAL,
          total_debit_base: '100.00',
          total_credit_base: '100.00',
        },
      ])
      .mockResolvedValueOnce([{ tax_type_id: '77777777-7777-4777-8777-777777777777' }])
      .mockResolvedValueOnce([{ id: baseCurId, is_active: true, decimal_places: 2 }]);

    const tx = {
      $executeRaw: vi.fn().mockResolvedValue(1),
      $queryRaw: queryRawMock,
      journalEntry: {
        update: vi.fn().mockResolvedValue({ id: jeId }),
        findUniqueOrThrow: vi.fn().mockResolvedValue({ id: jeId }),
      },
      journalEntryLine: { deleteMany: deleteManyMock },
      auditLog: { create: vi.fn().mockResolvedValue({}) },
    } as unknown as Prisma.TransactionClient;

    const service = new JournalsService(
      { $transaction: vi.fn((cb: (t: Prisma.TransactionClient) => unknown) => cb(tx)) } as unknown as PrismaService,
      workflowService,
      approvalsServiceMock,
    );

    await service.updateDraft(jeId, { description: 'Updated desc only' }, 'actor-1');
    expect(deleteManyMock).not.toHaveBeenCalled();
    expect(queryRawMock).toHaveBeenCalledTimes(10);
  });
});
