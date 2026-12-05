import {
  IsDateString,
  IsEnum,
  IsOptional,
  IsUUID,
} from 'class-validator';
import {
  IsToDateOnOrAfterFromDate,
  LedgerDateBasis,
} from './ledger-query-common.js';

export class AccountActivityQueryDto {
  @IsOptional()
  @IsDateString({ strict: true })
  fromDate?: string;

  @IsOptional()
  @IsDateString({ strict: true })
  @IsToDateOnOrAfterFromDate('fromDate')
  toDate?: string;

  @IsOptional()
  @IsEnum(LedgerDateBasis)
  dateBasis?: LedgerDateBasis = LedgerDateBasis.POSTING_DATE;

  @IsOptional()
  @IsUUID()
  fiscalYearId?: string;

  @IsOptional()
  @IsUUID()
  accountingPeriodId?: string;

  @IsOptional()
  @IsUUID()
  branchId?: string;
}
