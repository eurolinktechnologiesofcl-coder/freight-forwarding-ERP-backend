import { BadRequestException, ConflictException, NotFoundException } from '@nestjs/common';
import { AccountType } from '@prisma/client';
import { vi } from 'vitest';
import type { PrismaService } from '../database/prisma.service.js';
import { ChartOfAccountsService } from './chart-of-accounts.service.js';

describe('ChartOfAccountsService', () => {
  const actorId = '11111111-1111-4111-8111-111111111111';
  const accountId = '22222222-2222-4222-8222-222222222222';
  const parentId = '33333333-3333-4333-8333-333333333333';
  const grandParentId = '44444444-4444-4444-8444-444444444444';

  let service: ChartOfAccountsService;
  let txMock: {
    $executeRaw: ReturnType<typeof vi.fn>;
    $queryRaw: ReturnType<typeof vi.fn>;
    chartOfAccount: {
      findUnique: ReturnType<typeof vi.fn>;
      create: ReturnType<typeof vi.fn>;
      update: ReturnType<typeof vi.fn>;
      count: ReturnType<typeof vi.fn>;
    };
    taxType: {
      count: ReturnType<typeof vi.fn>;
    };
    chargeCode: {
      count: ReturnType<typeof vi.fn>;
    };
    auditLog: {
      create: ReturnType<typeof vi.fn>;
    };
  };
  let prismaMock: {
    $transaction: ReturnType<typeof vi.fn>;
    chartOfAccount: {
      findUnique: ReturnType<typeof vi.fn>;
      findMany: ReturnType<typeof vi.fn>;
      count: ReturnType<typeof vi.fn>;
    };
  };

  beforeEach(() => {
    txMock = {
      $executeRaw: vi.fn().mockResolvedValue(1),
      $queryRaw: vi.fn().mockResolvedValue([]),
      chartOfAccount: {
        findUnique: vi.fn(),
        create: vi.fn(),
        update: vi.fn(),
        count: vi.fn().mockResolvedValue(0),
      },
      taxType: {
        count: vi.fn().mockResolvedValue(0),
      },
      chargeCode: {
        count: vi.fn().mockResolvedValue(0),
      },
      auditLog: {
        create: vi.fn().mockResolvedValue({ id: 'audit-1' }),
      },
    };

    prismaMock = {
      $transaction: vi.fn((cb: (tx: typeof txMock) => unknown) => cb(txMock)),
      chartOfAccount: {
        findUnique: vi.fn(),
        findMany: vi.fn(),
        count: vi.fn(),
      },
    };

    service = new ChartOfAccountsService(prismaMock as unknown as PrismaService);
    });

  describe('createAccount', () => {
    it('creates an account and writes an AuditLog entry', async () => {
      const created = {
        id: accountId,
        accountCode: '1100',
        name: 'Accounts Receivable',
        accountType: AccountType.ASSET,
        parentId: null,
        isPosting: true,
        isActive: true,
        createdAt: new Date(),
        updatedAt: new Date(),
        parent: null,
        _count: { children: 0 },
      };
      txMock.chartOfAccount.create.mockResolvedValue(created);

      const result = await service.createAccount(
        {
          accountCode: '1100',
          name: 'Accounts Receivable',
          accountType: AccountType.ASSET,
        },
        actorId,
      );

      expect(result).toEqual(created);
      expect(txMock.$executeRaw).not.toHaveBeenCalled();
      expect(txMock.auditLog.create).toHaveBeenCalledWith({
        data: {
          userId: actorId,
          module: 'CHART_OF_ACCOUNTS',
          action: 'CHART_OF_ACCOUNT_CREATED',
          description: 'Created chart of account 1100 (Accounts Receivable)',
        },
        });
      });

    it('acquires hierarchy advisory lock and validates active parent even when parent has isPosting=true', async () => {
      txMock.chartOfAccount.findUnique.mockResolvedValue({ id: parentId, isActive: true   });
      txMock.chartOfAccount.create.mockResolvedValue({
        id: accountId,
        accountCode: '1101',
        name: 'Trade Receivables',
        accountType: AccountType.ASSET,
        parentId,
        isPosting: true,
        isActive: true,
        });

      await service.createAccount(
        {
          accountCode: '1101',
          name: 'Trade Receivables',
          accountType: AccountType.ASSET,
          parentId,
          isPosting: true,
        },
        actorId,
      );

      expect(txMock.$executeRaw).toHaveBeenCalledTimes(1);
      expect(txMock.chartOfAccount.findUnique).toHaveBeenCalledWith({
        where: { id: parentId },
        select: { id: true, isActive: true },
        });
      });

    it('rejects duplicate account code with ConflictException', async () => {
      txMock.chartOfAccount.create.mockRejectedValue({ code: 'P2002'   });

      await expect(
        service.createAccount(
          {
            accountCode: '1100',
            name: 'Duplicate',
            accountType: AccountType.ASSET,
          },
          actorId,
        ),
      ).rejects.toThrow(ConflictException);
      expect(txMock.auditLog.create).not.toHaveBeenCalled();
      });

    it('rejects missing parent account', async () => {
      txMock.chartOfAccount.findUnique.mockResolvedValue(null);

      await expect(
        service.createAccount(
          {
            accountCode: '1101',
            name: 'Child',
            accountType: AccountType.ASSET,
            parentId,
          },
          actorId,
        ),
      ).rejects.toThrow(BadRequestException);
      expect(txMock.chartOfAccount.create).not.toHaveBeenCalled();
      });

    it('rejects inactive parent account', async () => {
      txMock.chartOfAccount.findUnique.mockResolvedValue({ id: parentId, isActive: false   });

      await expect(
        service.createAccount(
          {
            accountCode: '1101',
            name: 'Child',
            accountType: AccountType.ASSET,
            parentId,
          },
          actorId,
        ),
      ).rejects.toThrow(BadRequestException);
      expect(txMock.chartOfAccount.create).not.toHaveBeenCalled();
      });
    });

  describe('getAccountById & listAccounts', () => {
    it('returns account by id and throws NotFoundException when missing', async () => {
      prismaMock.chartOfAccount.findUnique.mockResolvedValueOnce({ id: accountId   });
      await expect(service.getAccountById(accountId)).resolves.toEqual({ id: accountId   });

      prismaMock.chartOfAccount.findUnique.mockResolvedValueOnce(null);
      await expect(service.getAccountById(accountId)).rejects.toThrow(NotFoundException);
      });

    it('lists paginated accounts with filters', async () => {
      prismaMock.chartOfAccount.findMany.mockResolvedValue([{ id: accountId }]);
      prismaMock.chartOfAccount.count.mockResolvedValue(1);

      const res = await service.listAccounts({
        page: 2,
        limit: 10,
        accountType: AccountType.EXPENSE,
        isActive: true,
        rootOnly: true,
        search: 'freight',
        });

      expect(res.meta).toEqual({ page: 2, limit: 10, total: 1, totalPages: 1   });
      expect(prismaMock.chartOfAccount.findMany).toHaveBeenCalledWith(
        expect.objectContaining({
          where: {
            accountType: AccountType.EXPENSE,
            isActive: true,
            parentId: null,
            OR: [
              { accountCode: { contains: 'freight', mode: 'insensitive' } },
              { name: { contains: 'freight', mode: 'insensitive' } },
            ],
          },
          skip: 10,
          take: 10,
        }),
      );
      });
    });

  describe('updateAccount', () => {
    it('rejects self-parent assignment', async () => {
      txMock.$queryRaw.mockResolvedValue([
        { id: accountId, account_code: '1000', name: 'Cash', is_active: true },
      ]);

      await expect(
        service.updateAccount(accountId, { parentId: accountId }, actorId),
      ).rejects.toThrow(BadRequestException);
      expect(txMock.chartOfAccount.update).not.toHaveBeenCalled();
      });

    it('rejects indirect cycle (A -> B -> C -> A)', async () => {
      txMock.$queryRaw.mockResolvedValue([
        { id: accountId, account_code: '1000', name: 'A', is_active: true },
      ]);
      // assertValidActiveParent(proposedParentId = parentId)
      txMock.chartOfAccount.findUnique
        .mockResolvedValueOnce({ id: parentId, isActive: true })
        // walk from parentId -> grandParentId -> accountId (cycle!)
        .mockResolvedValueOnce({ parentId: grandParentId })
        .mockResolvedValueOnce({ parentId: accountId   });

      await expect(
        service.updateAccount(accountId, { parentId }, actorId),
      ).rejects.toThrow(BadRequestException);
      expect(txMock.chartOfAccount.update).not.toHaveBeenCalled();
      });

    it('updates allowed fields and records AuditLog without modifying children', async () => {
      txMock.$queryRaw.mockResolvedValue([
        { id: accountId, account_code: '1000', name: 'Cash', is_active: true },
      ]);
      txMock.chartOfAccount.update.mockResolvedValue({
        id: accountId,
        accountCode: '1000',
        name: 'Cash & Bank',
        accountType: AccountType.ASSET,
        parentId: null,
        isPosting: false,
        isActive: true,
        });

      const updated = await service.updateAccount(
        accountId,
        { name: 'Cash & Bank', isPosting: false },
        actorId,
      );

      expect(updated.name).toBe('Cash & Bank');
      expect(txMock.auditLog.create).toHaveBeenCalledWith({
        data: {
          userId: actorId,
          module: 'CHART_OF_ACCOUNTS',
          action: 'CHART_OF_ACCOUNT_UPDATED',
          description: 'Updated chart of account 1000 (Cash & Bank)',
        },
        });
      });
    });

  describe('deactivateAccount', () => {
    it('blocks deactivation when account is referenced by active AccountingConfig', async () => {
      txMock.$queryRaw
        .mockResolvedValueOnce([
          {
            id: 'cfg-1',
            ar_control_account_id: accountId,
            ap_control_account_id: 'other-1',
            fx_gain_loss_account_id: 'other-2',
            retained_earnings_account_id: 'other-3',
          },
        ])
        .mockResolvedValueOnce([
          { id: accountId, account_code: '1100', name: 'AR Control', is_active: true },
        ]);

      await expect(service.deactivateAccount(accountId, actorId)).rejects.toThrow(
        ConflictException,
      );
      expect(txMock.chartOfAccount.update).not.toHaveBeenCalled();
      expect(txMock.auditLog.create).not.toHaveBeenCalled();
      });

    it('blocks deactivation when active child accounts exist without writing AuditLog', async () => {
      txMock.$queryRaw
        .mockResolvedValueOnce([])
        .mockResolvedValueOnce([
          { id: accountId, account_code: '1000', name: 'Assets', is_active: true },
        ]);
      txMock.chartOfAccount.count.mockResolvedValueOnce(2);

      await expect(service.deactivateAccount(accountId, actorId)).rejects.toThrow(
        ConflictException,
      );
      expect(txMock.$executeRaw).toHaveBeenCalledTimes(1);
      expect(txMock.chartOfAccount.count).toHaveBeenCalledWith({
        where: { parentId: accountId, isActive: true },
        });
      expect(txMock.chartOfAccount.update).not.toHaveBeenCalled();
      expect(txMock.auditLog.create).not.toHaveBeenCalled();
      });

    it('deactivates an unreferenced account when only inactive children exist and writes AuditLog', async () => {
      txMock.$queryRaw
        .mockResolvedValueOnce([])
        .mockResolvedValueOnce([
          { id: accountId, account_code: '5100', name: 'Misc Expense', is_active: true },
        ]);
      txMock.chartOfAccount.count.mockResolvedValueOnce(0);
      txMock.chartOfAccount.update.mockResolvedValue({
        id: accountId,
        accountCode: '5100',
        name: 'Misc Expense',
        isActive: false,
        });

      const result = await service.deactivateAccount(accountId, actorId);

      expect(result.isActive).toBe(false);
      expect(txMock.$executeRaw).toHaveBeenCalledTimes(1);
      expect(txMock.$executeRaw.mock.invocationCallOrder[0]).toBeLessThan(
        txMock.$queryRaw.mock.invocationCallOrder[0],
      );
      expect(txMock.chartOfAccount.count).toHaveBeenCalledWith({
        where: { parentId: accountId, isActive: true },
        });
      expect(txMock.auditLog.create).toHaveBeenCalledWith({
        data: {
          userId: actorId,
          module: 'CHART_OF_ACCOUNTS',
          action: 'CHART_OF_ACCOUNT_DEACTIVATED',
          description: 'Deactivated chart of account 5100 (Misc Expense)',
        },
      });
    });

    it('blocks deactivation when an active TaxType references the account', async () => {
      txMock.$queryRaw
        .mockResolvedValueOnce([])
        .mockResolvedValueOnce([
          { id: accountId, account_code: '1310', name: 'Input VAT', is_active: true },
        ]);
      txMock.taxType.count.mockResolvedValueOnce(1);

      await expect(service.deactivateAccount(accountId, actorId)).rejects.toThrow(
        ConflictException,
      );
      expect(txMock.chartOfAccount.update).not.toHaveBeenCalled();
    });

    it('blocks deactivation and isPosting=false when an active ChargeCode or TaxType references the account', async () => {
      txMock.$queryRaw
        .mockResolvedValueOnce([])
        .mockResolvedValueOnce([
          { id: accountId, account_code: '4100', name: 'Freight Rev', is_active: true },
        ]);
      txMock.chargeCode.count.mockResolvedValueOnce(1);

      await expect(service.deactivateAccount(accountId, actorId)).rejects.toThrow(
        ConflictException,
      );
      expect(txMock.chartOfAccount.update).not.toHaveBeenCalled();

      txMock.$queryRaw.mockResolvedValueOnce([
        { id: accountId, account_code: '4100', name: 'Freight Rev', is_active: true },
      ]);
      txMock.taxType.count.mockResolvedValueOnce(0);
      txMock.chargeCode.count.mockResolvedValueOnce(1);
      await expect(
        service.updateAccount(accountId, { isPosting: false }, actorId),
      ).rejects.toThrow(ConflictException);

      txMock.$queryRaw.mockResolvedValueOnce([
        { id: accountId, account_code: '4100', name: 'Freight Rev', is_active: true },
      ]);
      txMock.taxType.count.mockResolvedValueOnce(1);
      txMock.chargeCode.count.mockResolvedValueOnce(0);
      await expect(
        service.updateAccount(accountId, { isPosting: false }, actorId),
      ).rejects.toThrow(ConflictException);
    });
  });
});
