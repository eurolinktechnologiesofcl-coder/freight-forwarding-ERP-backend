import { Transform } from 'class-transformer';
import {
  IsBoolean,
  IsDateString,
  IsEnum,
  IsOptional,
  IsUUID,
} from 'class-validator';
import {
  IsToDateOnOrAfterFromDate,
  LedgerDateBasis,
  transformQueryBoolean,
} from './ledger-query-common.js';

export class TrialBalanceQueryDto {
  @IsOptional()
  @IsUUID()
  fiscalYearId?: string;

  @IsOptional()
  @IsUUID()
  accountingPeriodId?: string;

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
  branchId?: string;

  @IsOptional()
  @Transform(transformQueryBoolean)
  @IsBoolean()
  includeZeroBalances?: boolean = false;

  @IsOptional()
  @Transform(transformQueryBoolean)
  @IsBoolean()
  includeInactive?: boolean = true;
}
