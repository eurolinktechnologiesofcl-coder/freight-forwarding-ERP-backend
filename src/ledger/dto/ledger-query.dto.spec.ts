import { BadRequestException, ValidationPipe } from '@nestjs/common';
import { JournalSourceType } from '@prisma/client';
import { AccountActivityQueryDto } from './account-activity-query.dto.js';
import { GeneralLedgerQueryDto } from './general-ledger-query.dto.js';
import { LedgerDateBasis } from './ledger-query-common.js';
import { TrialBalanceQueryDto } from './trial-balance-query.dto.js';

describe('Phase 3A.6-A Ledger Reporting Query DTOs', () => {
  const pipe = new ValidationPipe({
    whitelist: true,
    transform: true,
    forbidNonWhitelisted: true,
  });

  const validUuid = '11111111-1111-4111-8111-111111111111';
  const validUuid2 = '22222222-2222-4222-8222-222222222222';

  async function validateDto<T extends object>(
    metatype: new () => T,
    raw: Record<string, unknown>,
  ): Promise<T> {
    return (await pipe.transform(raw, {
      type: 'query',
      metatype,
    })) as T;
  }

  describe('GeneralLedgerQueryDto', () => {
    it('accepts valid minimal and full inputs with defaults', async () => {
      const minimal = await validateDto(GeneralLedgerQueryDto, {
        accountId: validUuid,
      });
      expect(minimal.accountId).toBe(validUuid);
      expect(minimal.dateBasis).toBe(LedgerDateBasis.POSTING_DATE);
      expect(minimal.page).toBe(1);
      expect(minimal.pageSize).toBe(50);

      const full = await validateDto(GeneralLedgerQueryDto, {
        accountId: validUuid,
        fiscalYearId: validUuid2,
        accountingPeriodId: validUuid,
        fromDate: '2026-01-01',
        toDate: '2026-01-31',
        dateBasis: 'ENTRY_DATE',
        branchId: validUuid,
        jobId: validUuid2,
        customerId: validUuid,
        vendorId: validUuid2,
        taxTypeId: validUuid,
        chargeCodeId: validUuid2,
        sourceType: JournalSourceType.REVERSAL,
        page: '2',
        pageSize: '200',
      });
      expect(full.dateBasis).toBe(LedgerDateBasis.ENTRY_DATE);
      expect(full.sourceType).toBe(JournalSourceType.REVERSAL);
      expect(full.page).toBe(2);
      expect(full.pageSize).toBe(200);
    });

    it('rejects missing or invalid accountId and invalid optional UUIDs', async () => {
      await expect(validateDto(GeneralLedgerQueryDto, {})).rejects.toThrow(
        BadRequestException,
      );
      await expect(
        validateDto(GeneralLedgerQueryDto, { accountId: 'not-a-uuid' }),
      ).rejects.toThrow(BadRequestException);
      await expect(
        validateDto(GeneralLedgerQueryDto, {
          accountId: validUuid,
          jobId: 'bad-job-uuid',
        }),
      ).rejects.toThrow(BadRequestException);
      await expect(
        validateDto(GeneralLedgerQueryDto, {
          accountId: validUuid,
          taxTypeId: 'bad-tax-uuid',
        }),
      ).rejects.toThrow(BadRequestException);
    });

    it('rejects invalid ISO dates and fromDate later than toDate', async () => {
      await expect(
        validateDto(GeneralLedgerQueryDto, {
          accountId: validUuid,
          fromDate: '2026-02-30',
        }),
      ).rejects.toThrow(BadRequestException);

      await expect(
        validateDto(GeneralLedgerQueryDto, {
          accountId: validUuid,
          toDate: 'invalid-date',
        }),
      ).rejects.toThrow(BadRequestException);

      await expect(
        validateDto(GeneralLedgerQueryDto, {
          accountId: validUuid,
          fromDate: '2026-02-10',
          toDate: '2026-02-01',
        }),
      ).rejects.toThrow(BadRequestException);
    });

    it('rejects invalid dateBasis and sourceType', async () => {
      await expect(
        validateDto(GeneralLedgerQueryDto, {
          accountId: validUuid,
          dateBasis: 'CREATED_AT',
        }),
      ).rejects.toThrow(BadRequestException);

      await expect(
        validateDto(GeneralLedgerQueryDto, {
          accountId: validUuid,
          sourceType: 'INVALID_SOURCE',
        }),
      ).rejects.toThrow(BadRequestException);
    });

    it('enforces page and pageSize positive integer boundaries and max 200', async () => {
      await expect(
        validateDto(GeneralLedgerQueryDto, {
          accountId: validUuid,
          page: '0',
        }),
      ).rejects.toThrow(BadRequestException);

      await expect(
        validateDto(GeneralLedgerQueryDto, {
          accountId: validUuid,
          page: '1.5',
        }),
      ).rejects.toThrow(BadRequestException);

      await expect(
        validateDto(GeneralLedgerQueryDto, {
          accountId: validUuid,
          pageSize: '0',
        }),
      ).rejects.toThrow(BadRequestException);

      await expect(
        validateDto(GeneralLedgerQueryDto, {
          accountId: validUuid,
          pageSize: '201',
        }),
      ).rejects.toThrow(BadRequestException);

      await expect(
        validateDto(GeneralLedgerQueryDto, {
          accountId: validUuid,
          pageSize: 'abc',
        }),
      ).rejects.toThrow(BadRequestException);
    });
  });

  describe('TrialBalanceQueryDto', () => {
    it('applies defaults and transforms boolean query strings accurately', async () => {
      const defaults = await validateDto(TrialBalanceQueryDto, {});
      expect(defaults.dateBasis).toBe(LedgerDateBasis.POSTING_DATE);
      expect(defaults.includeZeroBalances).toBe(false);
      expect(defaults.includeInactive).toBe(true);

      const transformed = await validateDto(TrialBalanceQueryDto, {
        includeZeroBalances: 'true',
        includeInactive: 'false',
        fromDate: '2026-01-01',
        toDate: '2026-01-01',
        branchId: validUuid,
      });
      expect(transformed.includeZeroBalances).toBe(true);
      expect(transformed.includeInactive).toBe(false);
    });

    it('rejects malformed booleans, invalid UUIDs, and reversed date ranges', async () => {
      await expect(
        validateDto(TrialBalanceQueryDto, { includeZeroBalances: 'yes' }),
      ).rejects.toThrow(BadRequestException);

      await expect(
        validateDto(TrialBalanceQueryDto, { includeInactive: '1' }),
      ).rejects.toThrow(BadRequestException);

      await expect(
        validateDto(TrialBalanceQueryDto, { fiscalYearId: 'bad-fy' }),
      ).rejects.toThrow(BadRequestException);

      await expect(
        validateDto(TrialBalanceQueryDto, {
          fromDate: '2026-03-15',
          toDate: '2026-03-01',
        }),
      ).rejects.toThrow(BadRequestException);
    });
  });

  describe('AccountActivityQueryDto', () => {
    it('accepts valid filters and rejects invalid dateBasis, UUIDs, and date ranges', async () => {
      const valid = await validateDto(AccountActivityQueryDto, {
        fromDate: '2026-01-01',
        toDate: '2026-12-31',
        dateBasis: 'POSTING_DATE',
        fiscalYearId: validUuid,
        accountingPeriodId: validUuid2,
        branchId: validUuid,
      });
      expect(valid.dateBasis).toBe(LedgerDateBasis.POSTING_DATE);

      await expect(
        validateDto(AccountActivityQueryDto, {
          dateBasis: 'BAD_BASIS',
        }),
      ).rejects.toThrow(BadRequestException);

      await expect(
        validateDto(AccountActivityQueryDto, {
          accountingPeriodId: 'bad-period',
        }),
      ).rejects.toThrow(BadRequestException);

      await expect(
        validateDto(AccountActivityQueryDto, {
          fromDate: '2026-05-10',
          toDate: '2026-05-01',
        }),
      ).rejects.toThrow(BadRequestException);
    });
  });
});
