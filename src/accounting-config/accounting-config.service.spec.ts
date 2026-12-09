import { BadRequestException, ConflictException, NotFoundException } from '@nestjs/common';
import { AccountType } from '@prisma/client';
import { vi } from 'vitest';
import type { PrismaService } from '../database/prisma.service.js';
import { AccountingConfigService } from './accounting-config.service.js';

describe('AccountingConfigService', () => {
  const actorId = '11111111-1111-4111-8111-111111111111';
  const configId = '22222222-2222-4222-8222-222222222222';
  const baseCurrencyId = '33333333-3333-4333-8333-333333333333';
  const arId = '44444444-4444-4444-8444-444444444444';
  const apId = '55555555-5555-4555-8555-555555555555';
  const fxId = '66666666-6666-4666-8666-666666666666';
  const reId = '77777777-7777-4777-8777-777777777777';

  const validAccounts = [
    { id: arId, account_code: '1100', name: 'AR', account_type: AccountType.ASSET, is_posting: true, is_active: true },
    { id: apId, account_code: '2100', name: 'AP', account_type: AccountType.LIABILITY, is_posting: true, is_active: true },
    { id: fxId, account_code: '4900', name: 'FX', account_type: AccountType.REVENUE, is_posting: true, is_active: true },
    { id: reId, account_code: '3100', name: 'RE', account_type: AccountType.EQUITY, is_posting: true, is_active: true },
  ];

  const validBaseCurrencyRow = [{ id: baseCurrencyId, code: 'USD', is_active: true, is_base: true }];

  let service: AccountingConfigService;
  let txMock: {
    $executeRaw: ReturnType<typeof vi.fn>;
    $queryRaw: ReturnType<typeof vi.fn>;
    accountingConfig: { create: ReturnType<typeof vi.fn>; update: ReturnType<typeof vi.fn> };
    auditLog: { create: ReturnType<typeof vi.fn> };
  };
  let prismaMock: {
    $transaction: ReturnType<typeof vi.fn>;
    accountingConfig: { findFirst: ReturnType<typeof vi.fn> };
  };

  beforeEach(() => {
    txMock = {
      $executeRaw: vi.fn().mockResolvedValue(1),
      $queryRaw: vi.fn(),
      accountingConfig: { create: vi.fn(), update: vi.fn() },
      auditLog: { create: vi.fn().mockResolvedValue({ id: 'audit-1' }) },
    };
    prismaMock = {
      $transaction: vi.fn((cb: (tx: typeof txMock) => unknown) => cb(txMock)),
      accountingConfig: { findFirst: vi.fn() },
    };
    service = new AccountingConfigService(prismaMock as unknown as PrismaService);
  });

  describe('getActiveConfig', () => {
    it('returns active config and throws NotFoundException when absent', async () => {
      prismaMock.accountingConfig.findFirst.mockResolvedValueOnce({ id: configId });
      await expect(service.getActiveConfig()).resolves.toEqual({ id: configId });

      prismaMock.accountingConfig.findFirst.mockResolvedValueOnce(null);
      await expect(service.getActiveConfig()).rejects.toThrow(NotFoundException);
    });
  });

  describe('createConfig', () => {
    const validDto = {
      baseCurrencyId,
      fiscalYearStartMonth: 4,
      arControlAccountId: arId,
      apControlAccountId: apId,
      fxGainLossAccountId: fxId,
      retainedEarningsAccountId: reId,
    };

    it('creates initial active configuration and writes AuditLog', async () => {
      txMock.$queryRaw
        .mockResolvedValueOnce([]) // no existing active config
        .mockResolvedValueOnce(validAccounts)
        .mockResolvedValueOnce(validBaseCurrencyRow);
      txMock.accountingConfig.create.mockResolvedValue({ id: configId, ...validDto });

      const result = await service.createConfig(validDto, actorId);

      expect(result.id).toBe(configId);
      expect(txMock.$executeRaw).toHaveBeenCalledTimes(1);
      expect(txMock.auditLog.create).toHaveBeenCalledWith(
        expect.objectContaining({
          data: expect.objectContaining({
            userId: actorId,
            module: 'ACCOUNTING_CONFIG',
            action: 'ACCOUNTING_CONFIG_CREATED',
          }),
        }),
      );
    });

    it('rejects duplicate active configuration', async () => {
      txMock.$queryRaw.mockResolvedValueOnce([{ id: configId }]);

      await expect(service.createConfig(validDto, actorId)).rejects.toThrow(ConflictException);
      expect(txMock.accountingConfig.create).not.toHaveBeenCalled();
    });

    it('rejects duplicate control-account IDs without writing config or AuditLog', async () => {
      txMock.$queryRaw.mockResolvedValueOnce([]); // no existing active config

      await expect(
        service.createConfig(
          {
            ...validDto,
            apControlAccountId: arId,
          },
          actorId,
        ),
      ).rejects.toThrow(BadRequestException);

      expect(txMock.accountingConfig.create).not.toHaveBeenCalled();
      expect(txMock.auditLog.create).not.toHaveBeenCalled();
    });

    it('rejects missing, non-base, or inactive currency', async () => {
      txMock.$queryRaw
        .mockResolvedValueOnce([])
        .mockResolvedValueOnce(validAccounts)
        .mockResolvedValueOnce([]);
      await expect(service.createConfig(validDto, actorId)).rejects.toThrow(BadRequestException);

      txMock.$queryRaw
        .mockResolvedValueOnce([])
        .mockResolvedValueOnce(validAccounts)
        .mockResolvedValueOnce([{ id: baseCurrencyId, code: 'EUR', is_active: true, is_base: false }]);
      await expect(service.createConfig(validDto, actorId)).rejects.toThrow(BadRequestException);

      txMock.$queryRaw
        .mockResolvedValueOnce([])
        .mockResolvedValueOnce(validAccounts)
        .mockResolvedValueOnce([{ id: baseCurrencyId, code: 'USD', is_active: false, is_base: true }]);
      await expect(service.createConfig(validDto, actorId)).rejects.toThrow(BadRequestException);
    });

    it('rejects wrong account type, inactive account, and non-posting account', async () => {
      txMock.$queryRaw
        .mockResolvedValueOnce([])
        .mockResolvedValueOnce([
          { ...validAccounts[0], account_type: AccountType.LIABILITY },
          ...validAccounts.slice(1),
        ]);
      await expect(service.createConfig(validDto, actorId)).rejects.toThrow(BadRequestException);

      txMock.$queryRaw
        .mockResolvedValueOnce([])
        .mockResolvedValueOnce([
          { ...validAccounts[0], is_active: false },
          ...validAccounts.slice(1),
        ]);
      await expect(service.createConfig(validDto, actorId)).rejects.toThrow(BadRequestException);

      txMock.$queryRaw
        .mockResolvedValueOnce([])
        .mockResolvedValueOnce([
          { ...validAccounts[0], is_posting: false },
          ...validAccounts.slice(1),
        ]);
      await expect(service.createConfig(validDto, actorId)).rejects.toThrow(BadRequestException);
    });

    it('propagates AuditLog failure so transaction rolls back', async () => {
      txMock.$queryRaw
        .mockResolvedValueOnce([])
        .mockResolvedValueOnce(validAccounts)
        .mockResolvedValueOnce(validBaseCurrencyRow);
      txMock.accountingConfig.create.mockResolvedValue({ id: configId, ...validDto });
      txMock.auditLog.create.mockRejectedValue(new Error('audit_insert_failed'));

      await expect(service.createConfig(validDto, actorId)).rejects.toThrow('audit_insert_failed');
    });
  });

  describe('updateConfig', () => {
    it('locks active config FOR UPDATE, locks accounts & currency FOR SHARE, updates, and logs before/after', async () => {
      txMock.$queryRaw
        .mockResolvedValueOnce([
          {
            id: configId,
            base_currency_id: baseCurrencyId,
            fiscal_year_start_month: 1,
            ar_control_account_id: arId,
            ap_control_account_id: apId,
            fx_gain_loss_account_id: fxId,
            retained_earnings_account_id: reId,
          },
        ])
        .mockResolvedValueOnce(validAccounts)
        .mockResolvedValueOnce(validBaseCurrencyRow);
      txMock.accountingConfig.update.mockResolvedValue({
        id: configId,
        baseCurrencyId,
        fiscalYearStartMonth: 4,
        arControlAccountId: arId,
        apControlAccountId: apId,
        fxGainLossAccountId: fxId,
        retainedEarningsAccountId: reId,
      });

      const updated = await service.updateConfig({ fiscalYearStartMonth: 4 }, actorId);

      expect(updated.fiscalYearStartMonth).toBe(4);
      expect(txMock.auditLog.create).toHaveBeenCalledWith(
        expect.objectContaining({
          data: expect.objectContaining({
            userId: actorId,
            module: 'ACCOUNTING_CONFIG',
            action: 'ACCOUNTING_CONFIG_UPDATED',
          }),
        }),
      );
    });

    it('throws NotFoundException when updating without an active config', async () => {
      txMock.$queryRaw.mockResolvedValueOnce([]);
      await expect(service.updateConfig({ fiscalYearStartMonth: 4 }, actorId)).rejects.toThrow(
        NotFoundException,
      );
    });

    it('allows changing critical fields when no posted journal entries exist', async () => {
      const altCurrencyId = '88888888-8888-4888-8888-888888888888';
      const altArId = '99999999-9999-4999-8999-999999999999';
      txMock.$queryRaw
        .mockResolvedValueOnce([
          {
            id: configId,
            base_currency_id: baseCurrencyId,
            fiscal_year_start_month: 1,
            ar_control_account_id: arId,
            ap_control_account_id: apId,
            fx_gain_loss_account_id: fxId,
            retained_earnings_account_id: reId,
          },
        ])
        .mockResolvedValueOnce([]) // no posted or reversed journal entries
        .mockResolvedValueOnce([
          { id: altArId, account_code: '1101', name: 'AR Alt', account_type: AccountType.ASSET, is_posting: true, is_active: true },
          ...validAccounts.slice(1),
        ])
        .mockResolvedValueOnce([{ id: altCurrencyId, code: 'KWD', is_active: true, is_base: true }]);
      txMock.accountingConfig.update.mockResolvedValue({
        id: configId,
        baseCurrencyId: altCurrencyId,
        fiscalYearStartMonth: 1,
        arControlAccountId: altArId,
        apControlAccountId: apId,
        fxGainLossAccountId: fxId,
        retainedEarningsAccountId: reId,
      });

      const updated = await service.updateConfig(
        { baseCurrencyId: altCurrencyId, arControlAccountId: altArId },
        actorId,
      );
      expect(updated.baseCurrencyId).toBe(altCurrencyId);
      expect(updated.arControlAccountId).toBe(altArId);
    });

    it.each([
      ['baseCurrencyId', { baseCurrencyId: '88888888-8888-4888-8888-888888888888' }],
      ['arControlAccountId', { arControlAccountId: '88888888-8888-4888-8888-888888888888' }],
      ['apControlAccountId', { apControlAccountId: '88888888-8888-4888-8888-888888888888' }],
      ['fxGainLossAccountId', { fxGainLossAccountId: '88888888-8888-4888-8888-888888888888' }],
      ['retainedEarningsAccountId', { retainedEarningsAccountId: '88888888-8888-4888-8888-888888888888' }],
    ])('rejects changing %s after posted/reversed journal entries exist', async (fieldName, dto) => {
      txMock.$queryRaw
        .mockResolvedValueOnce([
          {
            id: configId,
            base_currency_id: baseCurrencyId,
            fiscal_year_start_month: 1,
            ar_control_account_id: arId,
            ap_control_account_id: apId,
            fx_gain_loss_account_id: fxId,
            retained_earnings_account_id: reId,
          },
        ])
        .mockResolvedValueOnce([{ id: 'je-posted-1' }]);

      await expect(service.updateConfig(dto, actorId)).rejects.toThrow(ConflictException);
      expect(txMock.accountingConfig.update).not.toHaveBeenCalled();
      expect(txMock.auditLog.create).not.toHaveBeenCalled();
    });

    it('allows submitting unchanged critical fields and changing fiscalYearStartMonth even when posted journals exist', async () => {
      txMock.$queryRaw
        .mockResolvedValueOnce([
          {
            id: configId,
            base_currency_id: baseCurrencyId,
            fiscal_year_start_month: 1,
            ar_control_account_id: arId,
            ap_control_account_id: apId,
            fx_gain_loss_account_id: fxId,
            retained_earnings_account_id: reId,
          },
        ])
        .mockResolvedValueOnce(validAccounts)
        .mockResolvedValueOnce(validBaseCurrencyRow);
      txMock.accountingConfig.update.mockResolvedValue({
        id: configId,
        baseCurrencyId,
        fiscalYearStartMonth: 7,
        arControlAccountId: arId,
        apControlAccountId: apId,
        fxGainLossAccountId: fxId,
        retainedEarningsAccountId: reId,
      });

      const updated = await service.updateConfig(
        {
          baseCurrencyId,
          arControlAccountId: arId,
          apControlAccountId: apId,
          fxGainLossAccountId: fxId,
          retainedEarningsAccountId: reId,
          fiscalYearStartMonth: 7,
        },
        actorId,
      );

      expect(updated.fiscalYearStartMonth).toBe(7);
      // Only 3 $queryRaw calls: config FOR UPDATE, chart_of_accounts FOR SHARE, currencies FOR SHARE (no journal_entries query needed)
      expect(txMock.$queryRaw).toHaveBeenCalledTimes(3);
    });
  });
});
