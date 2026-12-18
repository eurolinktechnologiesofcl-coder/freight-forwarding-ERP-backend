import {
  ConflictException,
  ForbiddenException,
  UnprocessableEntityException,
} from '@nestjs/common';
import { AccountType, JobClosureStatus, Prisma } from '@prisma/client';
import { vi } from 'vitest';
import { ApprovalWorkflowPolicyService } from '../approvals/approval-workflow-policy.service.js';
import { ApprovalsService } from '../approvals/approvals.service.js';
import { PrismaService } from '../database/prisma.service.js';
import type { ExchangeRatesService } from '../exchange-rates/exchange-rates.service.js';
import { JournalsService } from '../journals/journals.service.js';
import { ApBillsService } from './ap-bills.service.js';

describe('ApBillsService (Unit)', () => {
  const actorId = '11111111-1111-4111-8111-111111111111';
  const vendorId = '22222222-2222-4222-8222-222222222222';
  const currencyId = '33333333-3333-4333-8333-333333333333';
  const baseCurrencyId = '44444444-4444-4444-8444-444444444444';
  const expenseAccountId = '55555555-5555-4555-8555-555555555555';
  const taxAccountId = '66666666-6666-4666-8666-666666666666';
  const taxTypeId = '77777777-7777-4777-8777-777777777777';
  const job1Id = '88888888-8888-4888-8888-888888888888';
  const job2Id = '99999999-9999-4999-8999-999999999999';

  function buildTxMock(overrides?: {
    vendorActive?: boolean;
    vendorMissing?: boolean;
    currencyActive?: boolean;
    currencyMissing?: boolean;
    txDecimalPlaces?: number;
    baseDecimalPlaces?: number;
    existingBill?: { id: string; status: string } | null;
    expenseAccountType?: AccountType;
    expenseAccountActive?: boolean;
    expenseAccountPosting?: boolean;
    taxAccountType?: AccountType;
    taxTypeActive?: boolean;
    taxTypeMissing?: boolean;
    jobRows?: Array<{ id: string; is_read_only: boolean; closure_status: JobClosureStatus }>;
  }) {
    const createMock = vi.fn().mockImplementation(async ({ data }) => ({
      id: 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa',
      ...data,
    }));
    const auditMock = vi.fn().mockResolvedValue({});

    const tx = {
      $queryRaw: vi.fn().mockImplementation(async (strings: TemplateStringsArray) => {
        const sql = strings.join(' ');
        if (sql.includes('FROM accounting_configs')) {
          return [{ id: 'cfg-1', base_currency_id: baseCurrencyId }];
        }
        if (sql.includes('FROM jobs')) {
          return (
            overrides?.jobRows ?? [
              { id: job1Id, is_read_only: false, closure_status: JobClosureStatus.OPEN },
            ]
          );
        }
        if (sql.includes('FROM currencies')) {
          const rows = [
            {
              id: baseCurrencyId,
              is_active: true,
              decimal_places: overrides?.baseDecimalPlaces ?? 2,
            },
          ];
          if (!overrides?.currencyMissing) {
            rows.push({
              id: currencyId,
              is_active: overrides?.currencyActive ?? true,
              decimal_places: overrides?.txDecimalPlaces ?? 2,
            });
          }
          return rows;
        }
        if (sql.includes('FROM vendors')) {
          if (overrides?.vendorMissing) return [];
          return [{ id: vendorId, is_active: overrides?.vendorActive ?? true }];
        }
        if (sql.includes('FROM tax_types')) {
          if (overrides?.taxTypeMissing) return [];
          return [
            {
              id: taxTypeId,
              is_active: overrides?.taxTypeActive ?? true,
              percentage: new Prisma.Decimal('5.000'),
              ledger_account_id: taxAccountId,
            },
          ];
        }
        if (sql.includes('FROM chart_of_accounts')) {
          return [
            {
              id: expenseAccountId,
              account_type: overrides?.expenseAccountType ?? AccountType.EXPENSE,
              is_posting: overrides?.expenseAccountPosting ?? true,
              is_active: overrides?.expenseAccountActive ?? true,
            },
            {
              id: taxAccountId,
              account_type: overrides?.taxAccountType ?? AccountType.ASSET,
              is_posting: true,
              is_active: true,
            },
          ];
        }
        return [];
      }),
      currency: {
        findUnique: vi.fn().mockImplementation(async ({ where }) => {
          if (where.id === currencyId) {
            if (overrides?.currencyMissing) return null;
            return {
              id: currencyId,
              isActive: overrides?.currencyActive ?? true,
              decimalPlaces: overrides?.txDecimalPlaces ?? 2,
            };
          }
          if (where.id === baseCurrencyId) {
            return {
              id: baseCurrencyId,
              isActive: true,
              decimalPlaces: overrides?.baseDecimalPlaces ?? 2,
            };
          }
          return null;
        }),
      },
      apBill: {
        findFirst: vi.fn().mockResolvedValue(overrides?.existingBill ?? null),
        create: createMock,
      },
      chargeCode: { findMany: vi.fn().mockResolvedValue([]) },
      taxType: {
        findMany: vi.fn().mockResolvedValue(
          overrides?.taxTypeMissing
            ? []
            : [
                {
                  id: taxTypeId,
                  isActive: overrides?.taxTypeActive ?? true,
                  percentage: new Prisma.Decimal('5.000'),
                  ledgerAccountId: taxAccountId,
                },
              ],
        ),
      },
      auditLog: { create: auditMock },
    };

    return { tx, createMock, auditMock };
  }

  function makeService(
    tx: unknown,
    approvalsMock?: Partial<ApprovalsService>,
    journalsMock?: Partial<JournalsService>,
  ) {
    const prisma = {
      $transaction: vi.fn().mockImplementation((cb: (t: unknown) => Promise<unknown>) => cb(tx)),
    } as unknown as PrismaService;
    const approvals = (approvalsMock ?? {
      submitTargetApproval: vi.fn(),
    }) as ApprovalsService;
    const journals = (journalsMock ?? {
      createAndPostSystemJournalInTx: vi.fn(),
    }) as JournalsService;
    const workflowPolicy = {
      readAndSnapshotJournalWorkflowPolicy: vi.fn().mockResolvedValue({}),
    } as unknown as ApprovalWorkflowPolicyService;
    return new ApBillsService(prisma, approvals, journals, workflowPolicy);
  }

  it('computes server-side line, tax, base amounts, and roundingBase using Prisma.Decimal ROUND_HALF_UP', async () => {
    const { tx, createMock, auditMock } = buildTxMock();
    const service = makeService(tx);

    // 3 lines totaling 100.00 @ 3.6725: 33.33 -> 122.40, 33.33 -> 122.40, 33.34 -> 122.44 (sum=367.24 vs totalBase=367.25)
    await service.createDraft(
      {
        vendorId,
        vendorInvoiceNumber: ' inv-100 ',
        invoiceDate: '2026-01-10',
        currencyId,
        exchangeRate: '3.6725',
        lines: [
          { expenseAccountId, description: 'L1', quantity: '1', unitPrice: '33.33' },
          { expenseAccountId, description: 'L2', quantity: '1', unitPrice: '33.33' },
          { expenseAccountId, description: 'L3', quantity: '1', unitPrice: '33.34' },
        ],
      },
      actorId,
    );

    expect(createMock).toHaveBeenCalledTimes(1);
    const createdData = createMock.mock.calls[0][0].data;
    expect(createdData.normalizedInvoiceKey).toBe('INV-100');
    expect(createdData.subtotalAmount.eq(new Prisma.Decimal('100.00'))).toBe(true);
    expect(createdData.taxAmount.eq(new Prisma.Decimal('0'))).toBe(true);
    expect(createdData.totalAmount.eq(new Prisma.Decimal('100.00'))).toBe(true);
    expect(createdData.subtotalBase.eq(new Prisma.Decimal('367.24'))).toBe(true);
    expect(createdData.totalBase.eq(new Prisma.Decimal('367.25'))).toBe(true);
    expect(createdData.roundingBase.eq(new Prisma.Decimal('0.01'))).toBe(true);
    expect(auditMock).toHaveBeenCalledTimes(1);
  });

  it('handles ROUND_HALF_UP edge cases for quantity * unitPrice, tax percentage, and 0/3-decimal currencies', async () => {
    // 0-decimal tx currency (e.g. JPY), 3-decimal base currency (e.g. BHD):
    // 3 * 10.1667 = 30.5001 -> rounds to 31; tax 5% of 31 = 1.55 -> rounds to 2; total = 33
    const { tx, createMock } = buildTxMock({ txDecimalPlaces: 0, baseDecimalPlaces: 3 });
    await makeService(tx).createDraft(
      {
        vendorId,
        vendorInvoiceNumber: 'INV-HALFUP',
        invoiceDate: '2026-01-10',
        currencyId,
        exchangeRate: '0.00255',
        lines: [
          {
            expenseAccountId,
            taxTypeId,
            description: 'Half-up edge',
            quantity: '3',
            unitPrice: '10.1667',
          },
        ],
      },
      actorId,
    );

    const createdData = createMock.mock.calls[0][0].data;
    expect(createdData.subtotalAmount.eq(new Prisma.Decimal('31'))).toBe(true);
    expect(createdData.taxAmount.eq(new Prisma.Decimal('2'))).toBe(true);
    expect(createdData.totalAmount.eq(new Prisma.Decimal('33'))).toBe(true);
    // 31 * 0.00255 = 0.07905 -> 0.079; 2 * 0.00255 = 0.0051 -> 0.005; 33 * 0.00255 = 0.08415 -> 0.084
    expect(createdData.subtotalBase.eq(new Prisma.Decimal('0.079'))).toBe(true);
    expect(createdData.taxBase.eq(new Prisma.Decimal('0.005'))).toBe(true);
    expect(createdData.totalBase.eq(new Prisma.Decimal('0.084'))).toBe(true);
    expect(createdData.roundingBase.eq(new Prisma.Decimal('0'))).toBe(true);
  });

  it('validates base-currency exchangeRate = 1, foreign-currency > 0, and dueDate >= invoiceDate', async () => {
    const baseRateErr = buildTxMock();
    await expect(
      makeService(baseRateErr.tx).createDraft(
        {
          vendorId,
          vendorInvoiceNumber: 'INV-BR',
          invoiceDate: '2026-01-10',
          currencyId: baseCurrencyId,
          exchangeRate: '1.25',
          lines: [{ expenseAccountId, description: 'L1', quantity: '1', unitPrice: '10.00' }],
        },
        actorId,
      ),
    ).rejects.toThrow(UnprocessableEntityException);

    const fxRateZero = buildTxMock();
    await expect(
      makeService(fxRateZero.tx).createDraft(
        {
          vendorId,
          vendorInvoiceNumber: 'INV-FX0',
          invoiceDate: '2026-01-10',
          currencyId,
          exchangeRate: '0',
          lines: [{ expenseAccountId, description: 'L1', quantity: '1', unitPrice: '10.00' }],
        },
        actorId,
      ),
    ).rejects.toThrow(UnprocessableEntityException);

    const badDueDate = buildTxMock();
    await expect(
      makeService(badDueDate.tx).createDraft(
        {
          vendorId,
          vendorInvoiceNumber: 'INV-DT',
          invoiceDate: '2026-01-10',
          dueDate: '2026-01-05',
          currencyId,
          exchangeRate: '3.67',
          lines: [{ expenseAccountId, description: 'L1', quantity: '1', unitPrice: '10.00' }],
        },
        actorId,
      ),
    ).rejects.toThrow(UnprocessableEntityException);
  });

  it('rejects zero/negative line quantity, negative unitPrice, and zero lineAmount', async () => {
    const service = makeService(buildTxMock().tx);
    await expect(
      service.createDraft(
        {
          vendorId,
          vendorInvoiceNumber: 'INV-Q0',
          invoiceDate: '2026-01-10',
          currencyId,
          exchangeRate: '3.67',
          lines: [{ expenseAccountId, description: 'L1', quantity: '0', unitPrice: '10.00' }],
        },
        actorId,
      ),
    ).rejects.toThrow(UnprocessableEntityException);

    await expect(
      service.createDraft(
        {
          vendorId,
          vendorInvoiceNumber: 'INV-UPNEG',
          invoiceDate: '2026-01-10',
          currencyId,
          exchangeRate: '3.67',
          lines: [{ expenseAccountId, description: 'L1', quantity: '1', unitPrice: '-5.00' }],
        },
        actorId,
      ),
    ).rejects.toThrow(UnprocessableEntityException);

    await expect(
      service.createDraft(
        {
          vendorId,
          vendorInvoiceNumber: 'INV-AMT0',
          invoiceDate: '2026-01-10',
          currencyId,
          exchangeRate: '3.67',
          lines: [{ expenseAccountId, description: 'L1', quantity: '1', unitPrice: '0.00' }],
        },
        actorId,
      ),
    ).rejects.toThrow(UnprocessableEntityException);
  });

  it('rejects missing/inactive vendor, currency, TaxType, and invalid expense/tax accounts', async () => {
    for (const overrides of [
      { vendorMissing: true },
      { vendorActive: false },
      { currencyMissing: true },
      { currencyActive: false },
      { expenseAccountActive: false },
      { expenseAccountPosting: false },
      { expenseAccountType: AccountType.LIABILITY },
    ]) {
      const { tx } = buildTxMock(overrides);
      await expect(
        makeService(tx).createDraft(
          {
            vendorId,
            vendorInvoiceNumber: 'INV-MD',
            invoiceDate: '2026-01-10',
            currencyId,
            exchangeRate: '3.67',
            lines: [{ expenseAccountId, description: 'L1', quantity: '1', unitPrice: '10.00' }],
          },
          actorId,
        ),
      ).rejects.toThrow(UnprocessableEntityException);
    }

    for (const overrides of [{ taxTypeMissing: true }, { taxTypeActive: false }]) {
      const { tx } = buildTxMock(overrides);
      await expect(
        makeService(tx).createDraft(
          {
            vendorId,
            vendorInvoiceNumber: 'INV-TT',
            invoiceDate: '2026-01-10',
            currencyId,
            exchangeRate: '3.67',
            lines: [
              {
                expenseAccountId,
                taxTypeId,
                description: 'L1',
                quantity: '1',
                unitPrice: '10.00',
              },
            ],
          },
          actorId,
        ),
      ).rejects.toThrow(UnprocessableEntityException);
    }

    const dupInv = buildTxMock({ existingBill: { id: 'b-1', status: 'DRAFT' } });
    await expect(
      makeService(dupInv.tx).createDraft(
        {
          vendorId,
          vendorInvoiceNumber: 'INV-1',
          invoiceDate: '2026-01-10',
          currencyId,
          exchangeRate: '3.67',
          lines: [{ expenseAccountId, description: 'L1', quantity: '1', unitPrice: '10.00' }],
        },
        actorId,
      ),
    ).rejects.toThrow(ConflictException);
  });

  it('rejects closed/read-only/missing jobs and mismatched header/line jobId', async () => {
    const closedJob = buildTxMock({
      jobRows: [{ id: job1Id, is_read_only: false, closure_status: JobClosureStatus.CLOSED }],
    });
    await expect(
      makeService(closedJob.tx).createDraft(
        {
          vendorId,
          vendorInvoiceNumber: 'INV-JC',
          invoiceDate: '2026-01-10',
          currencyId,
          exchangeRate: '3.67',
          jobId: job1Id,
          lines: [{ expenseAccountId, description: 'L1', quantity: '1', unitPrice: '10.00' }],
        },
        actorId,
      ),
    ).rejects.toThrow(ConflictException);

    const missingJob = buildTxMock({ jobRows: [] });
    await expect(
      makeService(missingJob.tx).createDraft(
        {
          vendorId,
          vendorInvoiceNumber: 'INV-JM',
          invoiceDate: '2026-01-10',
          currencyId,
          exchangeRate: '3.67',
          jobId: job1Id,
          lines: [{ expenseAccountId, description: 'L1', quantity: '1', unitPrice: '10.00' }],
        },
        actorId,
      ),
    ).rejects.toThrow(UnprocessableEntityException);

    const badJob = buildTxMock();
    await expect(
      makeService(badJob.tx).createDraft(
        {
          vendorId,
          vendorInvoiceNumber: 'INV-JOB',
          invoiceDate: '2026-01-10',
          currencyId,
          exchangeRate: '3.67',
          jobId: job1Id,
          lines: [
            {
              expenseAccountId,
              jobId: job2Id,
              description: 'Mismatched job line',
              quantity: '1',
              unitPrice: '100.00',
            },
          ],
        },
        actorId,
      ),
    ).rejects.toThrow(UnprocessableEntityException);
  });

  it('postBill rejects non-APPROVED bills and constructs balanced lines with positive/negative roundingBase', async () => {
    const apControlId = 'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb';
    const fxAccountId = 'cccccccc-cccc-4ccc-8ccc-cccccccccccc';
    const fyId = 'dddddddd-dddd-4ddd-8ddd-dddddddddddd';
    const apId = 'eeeeeeee-eeee-4eee-8eee-eeeeeeeeeeee';
    const billId = 'ffffffff-ffff-4fff-8fff-ffffffffffff';

    const makePostTx = (status: string, roundingBase: string, totalBase: string) => ({
      $queryRaw: vi.fn().mockImplementation(async (strings: TemplateStringsArray) => {
        const sql = strings.join(' ');
        if (sql.includes('FROM accounting_configs')) {
          return [
            {
              id: 'cfg-1',
              base_currency_id: baseCurrencyId,
              ap_control_account_id: apControlId,
              fx_gain_loss_account_id: fxAccountId,
            },
          ];
        }
        if (sql.includes('FROM fiscal_years') || sql.includes('FROM accounting_periods')) {
          return [
            {
              id: sql.includes('FROM fiscal_years') ? fyId : apId,
              fiscal_year_id: fyId,
              status: 'OPEN',
              start_date: new Date('2026-01-01'),
              end_date: new Date('2026-01-31'),
            },
          ];
        }
        if (sql.includes('FROM currencies')) {
          return [
            { id: currencyId, is_active: true, decimal_places: 2 },
            { id: baseCurrencyId, is_active: true, decimal_places: 2 },
          ];
        }
        if (sql.includes('FROM vendors')) {
          return [{ id: vendorId, is_active: true }];
        }
        if (sql.includes('FROM ap_bills')) {
          return [
            {
              id: billId,
              bill_number: null,
              vendor_id: vendorId,
              vendor_invoice_number: 'INV-POST-UNIT',
              invoice_date: new Date('2026-01-10'),
              currency_id: currencyId,
              base_currency_id: baseCurrencyId,
              exchange_rate: new Prisma.Decimal('3.6725'),
              job_id: null,
              subtotal_amount: new Prisma.Decimal('100.00'),
              tax_amount: new Prisma.Decimal('0'),
              total_amount: new Prisma.Decimal('100.00'),
              subtotal_base: new Prisma.Decimal('367.24'),
              tax_base: new Prisma.Decimal('0'),
              rounding_base: new Prisma.Decimal(roundingBase),
              total_base: new Prisma.Decimal(totalBase),
              status,
              journal_entry_id: null,
            },
          ];
        }
        if (sql.includes('FROM ap_bill_lines')) {
          return [
            {
              id: 'l-1',
              line_number: 1,
              charge_code_id: null,
              expense_account_id: expenseAccountId,
              job_id: null,
              description: 'Line 1',
              line_amount: new Prisma.Decimal('100.00'),
              line_base: new Prisma.Decimal('367.24'),
              tax_type_id: null,
              tax_account_id: null,
              tax_amount: new Prisma.Decimal('0'),
              tax_base: new Prisma.Decimal('0'),
            },
          ];
        }
        return [];
      }),
      apBill: {
        findUnique: vi.fn().mockResolvedValue({
          id: billId,
          vendorId,
          currencyId,
          invoiceDate: new Date('2026-01-10'),
          jobId: null,
          lines: [],
        }),
        update: vi.fn().mockResolvedValue({ id: billId, status: 'POSTED' }),
      },
      currency: {
        findUnique: vi.fn().mockResolvedValue({ id: currencyId, isActive: true, decimalPlaces: 2 }),
      },
      auditLog: { create: vi.fn().mockResolvedValue({}) },
    });

    // Rejects DRAFT
    await expect(
      makeService(makePostTx('DRAFT', '0.01', '367.25')).postBill(
        billId,
        { fiscalYearId: fyId, accountingPeriodId: apId },
        actorId,
      ),
    ).rejects.toThrow(ConflictException);

    // Positive roundingBase (+0.01) -> base-only debit on fxAccountId
    const createSysJePos = vi.fn().mockResolvedValue({ id: 'je-1', entryNumber: 'JE-000001' });
    await makeService(makePostTx('APPROVED', '0.01', '367.25'), undefined, {
      createAndPostSystemJournalInTx: createSysJePos,
    }).postBill(billId, { fiscalYearId: fyId, accountingPeriodId: apId }, actorId);

    const posLines = createSysJePos.mock.calls[0][1].lines;
    const posRound = posLines.find((l: { isRoundingAdjustment?: boolean }) => l.isRoundingAdjustment);
    expect(posRound.accountId).toBe(fxAccountId);
    expect(posRound.debitBase.eq(new Prisma.Decimal('0.01'))).toBe(true);
    expect(posRound.creditBase.eq(new Prisma.Decimal('0'))).toBe(true);
    expect(posRound.isFxSettlementLine).toBeUndefined();

    // Negative roundingBase (-0.01) -> base-only credit on fxAccountId
    const txNeg = makePostTx('APPROVED', '-0.01', '367.23');
    const createSysJeNeg = vi.fn().mockResolvedValue({ id: 'je-2', entryNumber: 'JE-000002' });
    await makeService(txNeg, undefined, {
      createAndPostSystemJournalInTx: createSysJeNeg,
    }).postBill(billId, { fiscalYearId: fyId, accountingPeriodId: apId }, actorId);

    const negLines = createSysJeNeg.mock.calls[0][1].lines;
    const negRound = negLines.find((l: { isRoundingAdjustment?: boolean }) => l.isRoundingAdjustment);
    expect(negRound.debitBase.eq(new Prisma.Decimal('0'))).toBe(true);
    expect(negRound.creditBase.eq(new Prisma.Decimal('0.01'))).toBe(true);
  });

  it('rejects addLine, updateLine, and deleteLine with ConflictException when bill currency changes concurrently', async () => {
    const billId = '88888888-8888-4888-8888-888888888888';
    const otherCurrencyId = '99999999-9999-4999-8999-999999999999';
    const lineId = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa';

    const makeConcurrentLineTx = () => ({
      $queryRaw: vi.fn(async (strings: TemplateStringsArray) => {
        const sql = strings.join(' ');
        if (sql.includes('FROM accounting_configs')) {
          return [
            {
              id: 'cfg-1',
              base_currency_id: baseCurrencyId,
              ap_control_account_id: 'ap-1',
              fx_gain_loss_account_id: 'fx-1',
            },
          ];
        }
        if (sql.includes('FROM currencies')) {
          return [
            { id: currencyId, is_active: true, decimal_places: 2 },
            { id: baseCurrencyId, is_active: true, decimal_places: 2 },
          ];
        }
        if (sql.includes('FROM ap_bills')) {
          return [
            {
              id: billId,
              vendor_id: vendorId,
              vendor_invoice_number: 'INV-RACE',
              normalized_invoice_key: 'inv-race',
              invoice_date: new Date('2026-01-10'),
              due_date: null,
              currency_id: otherCurrencyId,
              base_currency_id: baseCurrencyId,
              exchange_rate: '1',
              job_id: null,
              status: 'DRAFT',
              notes: null,
            },
          ];
        }
        return [];
      }),
      apBill: {
        findUnique: vi.fn().mockResolvedValue({
          id: billId,
          currencyId,
          jobId: null,
          lines: [{ id: lineId, taxTypeId: null }],
        }),
      },
    });

    await expect(
      makeService(makeConcurrentLineTx()).addLine(
        billId,
        {
          expenseAccountId,
          description: 'Concurrent add',
          quantity: '1',
          unitPrice: '10.00',
        },
        actorId,
      ),
    ).rejects.toThrow(ConflictException);

    await expect(
      makeService(makeConcurrentLineTx()).updateLine(
        billId,
        lineId,
        { description: 'Concurrent update' },
        actorId,
      ),
    ).rejects.toThrow(ConflictException);

    await expect(
      makeService(makeConcurrentLineTx()).deleteLine(billId, lineId, actorId),
    ).rejects.toThrow(ConflictException);
  });

  it('captures taxPercentageSnapshot on createDraft and preserves it on updateDraft FX recalculation', async () => {
    const { tx, createMock } = buildTxMock();
    await makeService(tx).createDraft(
      {
        vendorId,
        vendorInvoiceNumber: 'INV-SNAP',
        invoiceDate: '2026-01-10',
        currencyId,
        exchangeRate: '3.67',
        lines: [
          {
            expenseAccountId,
            taxTypeId,
            description: 'Taxable freight',
            quantity: '1',
            unitPrice: '100.00',
          },
        ],
      },
      actorId,
    );
    const createdLine = createMock.mock.calls[0][0].data.lines.create[0];
    expect(new Prisma.Decimal(createdLine.taxPercentageSnapshot).eq(new Prisma.Decimal('5.000'))).toBe(true);

    // updateDraft with exchangeRate change must use stored taxPercentageSnapshot (5%), not live TaxType (10%)
    const billId = '88888888-8888-4888-8888-888888888888';
    const lineId = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa';
    const lineUpdateMock = vi.fn().mockResolvedValue({});
    const headerUpdateMock = vi.fn().mockResolvedValue({ id: billId });
    const updateTx: any = {
      $queryRaw: vi.fn(async (strings: TemplateStringsArray) => {
        const sql = strings.join(' ');
        if (sql.includes('FROM accounting_configs')) {
          return [{ id: 'cfg-1', base_currency_id: baseCurrencyId, ap_control_account_id: 'ap-1', fx_gain_loss_account_id: 'fx-1' }];
        }
        if (sql.includes('FROM currencies')) {
          return [
            { id: currencyId, is_active: true, decimal_places: 2 },
            { id: baseCurrencyId, is_active: true, decimal_places: 2 },
          ];
        }
        if (sql.includes('FROM tax_types')) {
          return [{ id: taxTypeId, is_active: true, percentage: new Prisma.Decimal('10.000'), ledger_account_id: taxAccountId }];
        }
        if (sql.includes('FROM vendors')) {
          return [{ id: vendorId, is_active: true }];
        }
        if (sql.includes('FROM ap_bills')) {
          return [{
            id: billId,
            vendor_id: vendorId,
            vendor_invoice_number: 'INV-SNAP',
            normalized_invoice_key: 'inv-snap',
            invoice_date: new Date('2026-01-10'),
            due_date: null,
            currency_id: currencyId,
            base_currency_id: baseCurrencyId,
            exchange_rate: '3.67',
            job_id: null,
            status: 'DRAFT',
            notes: null,
          }];
        }
        return [];
      }),
      apBill: {
        findFirst: vi.fn().mockResolvedValue(null),
        findUnique: vi.fn().mockResolvedValue({
          id: billId,
          vendorId,
          currencyId,
          jobId: null,
          lines: [{ id: lineId, jobId: null, taxTypeId }],
        }),
        update: headerUpdateMock,
        findUniqueOrThrow: vi.fn().mockResolvedValue({ id: billId }),
      },
      apBillLine: {
        findMany: vi.fn().mockResolvedValue([
          {
            id: lineId,
            billId,
            lineNumber: 1,
            quantity: new Prisma.Decimal('1'),
            unitPrice: new Prisma.Decimal('100'),
            taxTypeId,
            taxPercentageSnapshot: new Prisma.Decimal('5.000'),
            taxAmount: new Prisma.Decimal('5.00'),
          },
        ]),
        update: lineUpdateMock,
      },
      auditLog: { create: vi.fn().mockResolvedValue({}) },
    };

    await makeService(updateTx).updateDraft(billId, { exchangeRate: '4.00' }, actorId);
    const updatedLineData = lineUpdateMock.mock.calls[0][0].data;
    expect(new Prisma.Decimal(updatedLineData.taxAmount).toFixed(2)).toBe('5.00');
    expect(new Prisma.Decimal(updatedLineData.taxBase).toFixed(2)).toBe('20.00');
  });

  describe('Automatic FX Rate Lookup & Controlled Finance Override', () => {
    const fxBillId = 'cccccccc-cccc-4ccc-8ccc-cccccccccccc';
    const kwdId = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa';
    const inrId = 'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb';

    function makeFxTx(opts: { hasOverridePerm?: boolean; txDecimalPlaces?: number; baseDecimalPlaces?: number }) {
      const createMock = vi.fn().mockImplementation(async ({ data }) => ({
        id: fxBillId,
        ...data,
      }));
      const auditCreateMock = vi.fn().mockResolvedValue({});
      const tx = {
        $queryRaw: vi.fn().mockImplementation(async (strings: TemplateStringsArray) => {
          const sql = strings.join(' ');
          if (sql.includes('FROM accounting_configs')) {
            return [{ id: 'cfg-1', base_currency_id: kwdId, ap_control_account_id: 'ap-1', fx_gain_loss_account_id: 'fx-1' }];
          }
          if (sql.includes('FROM currencies')) {
            return [
              { id: inrId, code: 'INR', is_active: true, decimal_places: opts.txDecimalPlaces ?? 2 },
              { id: kwdId, code: 'KWD', is_active: true, decimal_places: opts.baseDecimalPlaces ?? 3 },
            ];
          }
          if (sql.includes('FROM vendors')) {
            return [{ id: vendorId, is_active: true }];
          }
          if (sql.includes('FROM chart_of_accounts')) {
            return [{ id: expenseAccountId, account_type: 'EXPENSE', is_posting: true, is_active: true }];
          }
          return [];
        }),
        userRole: {
          findFirst: vi.fn().mockResolvedValue(opts.hasOverridePerm ? { id: 'ur-1' } : null),
        },
        apBill: {
          findFirst: vi.fn().mockResolvedValue(null),
          create: createMock,
        },
        auditLog: {
          create: auditCreateMock,
        },
      };
      return { tx, createMock, auditCreateMock };
    }

    function makeFxService(tx: unknown, findEffectiveRateInTx: ReturnType<typeof vi.fn>) {
      const prisma = {
        $transaction: vi.fn(async (cb: (client: unknown) => Promise<unknown>) => cb(tx)),
      } as unknown as PrismaService;
      const exchangeRatesService = {
        findEffectiveRateInTx,
      } as unknown as ExchangeRatesService;
      return new ApBillsService(
        prisma,
        {} as ApprovalsService,
        {} as JournalsService,
        {} as ApprovalWorkflowPolicyService,
        exchangeRatesService,
      );
    }

    it('auto-fetches INR->KWD rate by invoiceDate and computes INR 10,000 * 0.0036 = 36 KWD', async () => {
      const { tx, createMock } = makeFxTx({ hasOverridePerm: false });
      const findRate = vi.fn().mockResolvedValue({
        id: 'rate-1',
        rate: new Prisma.Decimal('0.003600'),
        effectiveFrom: new Date('2026-12-01T00:00:00.000Z'),
        effectiveTo: null,
      });

      await makeFxService(tx, findRate).createDraft(
        {
          vendorId,
          vendorInvoiceNumber: 'VINV-INR-1',
          invoiceDate: '2026-12-09',
          currencyId: inrId,
          lines: [
            {
              expenseAccountId,
              description: 'Origin handling',
              quantity: '1',
              unitPrice: '10000',
            },
          ],
        },
        actorId,
      );

      expect(findRate).toHaveBeenCalledWith(tx, {
        fromCurrencyId: inrId,
        toCurrencyId: kwdId,
        asOf: new Date('2026-12-09T00:00:00.000Z'),
      });
      const createdData = createMock.mock.calls[0][0].data;
      expect(new Prisma.Decimal(createdData.exchangeRate).toFixed(6)).toBe('0.003600');
      expect(createdData.fxRateSource).toBe('EXCHANGE_RATE_MASTER');
      expect(new Prisma.Decimal(createdData.totalAmount).toFixed(2)).toBe('10000.00');
      expect(new Prisma.Decimal(createdData.totalBase).toFixed(3)).toBe('36.000');
    });

    it('rejects foreign-currency bill when no effective exchange rate exists (never defaults to 1)', async () => {
      const { tx } = makeFxTx({ hasOverridePerm: false });
      const findRate = vi.fn().mockResolvedValue(null);

      await expect(
        makeFxService(tx, findRate).createDraft(
          {
            vendorId,
            vendorInvoiceNumber: 'VINV-INR-MISSING',
            invoiceDate: '2026-12-09',
            currencyId: inrId,
            lines: [
              {
                expenseAccountId,
                description: 'Origin handling',
                quantity: '1',
                unitPrice: '10000',
              },
            ],
          },
          actorId,
        ),
      ).rejects.toThrow(UnprocessableEntityException);
    });

    it('rejects FX override from user without ap_bills.override_fx permission', async () => {
      const { tx } = makeFxTx({ hasOverridePerm: false });
      const findRate = vi.fn().mockResolvedValue({
        id: 'rate-1',
        rate: new Prisma.Decimal('0.003600'),
        effectiveFrom: new Date('2026-12-01T00:00:00.000Z'),
        effectiveTo: null,
      });

      await expect(
        makeFxService(tx, findRate).createDraft(
          {
            vendorId,
            vendorInvoiceNumber: 'VINV-UNAUTH-OVR',
            invoiceDate: '2026-12-09',
            currencyId: inrId,
            exchangeRate: '0.004000',
            fxOverrideReason: 'Trying to override without permission',
            lines: [
              {
                expenseAccountId,
                description: 'Origin handling',
                quantity: '1',
                unitPrice: '10000',
              },
            ],
          },
          actorId,
        ),
      ).rejects.toThrow(ForbiddenException);
    });

    it('allows FX override without fxOverrideReason when user has ap_bills.override_fx', async () => {
      const { tx, createMock } = makeFxTx({ hasOverridePerm: true });
      const findRate = vi.fn().mockResolvedValue({
        id: 'rate-1',
        rate: new Prisma.Decimal('0.003600'),
        effectiveFrom: new Date('2026-12-01T00:00:00.000Z'),
        effectiveTo: null,
      });

      await makeFxService(tx, findRate).createDraft(
        {
          vendorId,
          vendorInvoiceNumber: 'VINV-NOREASON',
          invoiceDate: '2026-12-09',
          currencyId: inrId,
          exchangeRate: '0.004000',
          lines: [
            {
              expenseAccountId,
              description: 'Origin handling',
              quantity: '1',
              unitPrice: '10000',
            },
          ],
        },
        actorId,
      );

      const createdData = createMock.mock.calls[0][0].data;
      expect(createdData.fxRateSource).toBe('MANUAL_OVERRIDE');
      expect(createdData.fxOverrideReason).toBeNull();
    });

    it('allows authorized Finance user to override with reason and writes AP_BILL_FX_OVERRIDDEN audit log', async () => {
      const { tx, createMock, auditCreateMock } = makeFxTx({ hasOverridePerm: true });
      const findRate = vi.fn().mockResolvedValue({
        id: 'rate-1',
        rate: new Prisma.Decimal('0.003600'),
        effectiveFrom: new Date('2026-12-01T00:00:00.000Z'),
        effectiveTo: null,
      });

      await makeFxService(tx, findRate).createDraft(
        {
          vendorId,
          vendorInvoiceNumber: 'VINV-AUTH-OVR',
          invoiceDate: '2026-12-09',
          currencyId: inrId,
          exchangeRate: '0.004000',
          fxOverrideReason: 'Vendor agreed spot contract rate',
          lines: [
            {
              expenseAccountId,
              description: 'Origin handling',
              quantity: '1',
              unitPrice: '10000',
            },
          ],
        },
        actorId,
      );

      const createdData = createMock.mock.calls[0][0].data;
      expect(createdData.fxRateSource).toBe('MANUAL_OVERRIDE');
      expect(new Prisma.Decimal(createdData.fxOriginalMasterRate).toFixed(6)).toBe('0.003600');
      expect(new Prisma.Decimal(createdData.exchangeRate).toFixed(6)).toBe('0.004000');
      expect(createdData.fxOverrideReason).toBe('Vendor agreed spot contract rate');
      expect(createdData.fxOverriddenById).toBe(actorId);
      expect(new Prisma.Decimal(createdData.totalBase).toFixed(3)).toBe('40.000');

      const overrideAudit = auditCreateMock.mock.calls.find(
        (c) => c[0]?.data?.action === 'AP_BILL_FX_OVERRIDDEN',
      );
      expect(overrideAudit).toBeDefined();
      const parsedDesc = JSON.parse(overrideAudit![0].data.description);
      expect(parsedDesc.originalMasterRate).toBe('0.003600');
      expect(parsedDesc.overriddenRate).toBe('0.004000');
      expect(parsedDesc.reason).toBe('Vendor agreed spot contract rate');
    });

    it('prevents overriding same-currency KWD rate', async () => {
      const { tx } = makeFxTx({ hasOverridePerm: true });
      const findRate = vi.fn();

      await expect(
        makeFxService(tx, findRate).createDraft(
          {
            vendorId,
            vendorInvoiceNumber: 'VINV-KWD-OVR',
            invoiceDate: '2026-12-09',
            currencyId: kwdId,
            exchangeRate: '1.05',
            fxOverrideReason: 'Not allowed',
            lines: [
              {
                expenseAccountId,
                description: 'Local charge',
                quantity: '1',
                unitPrice: '100',
              },
            ],
          },
          actorId,
        ),
      ).rejects.toThrow(UnprocessableEntityException);
    });
  });
});
