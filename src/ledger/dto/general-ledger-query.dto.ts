import { JournalSourceType } from '@prisma/client';
import { Type } from 'class-transformer';
import {
  IsDateString,
  IsEnum,
  IsInt,
  IsOptional,
  IsUUID,
  Max,
  Min,
} from 'class-validator';
import {
  IsToDateOnOrAfterFromDate,
  LedgerDateBasis,
} from './ledger-query-common.js';

export class GeneralLedgerQueryDto {
  @IsUUID()
  accountId!: string;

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
  @IsUUID()
  jobId?: string;

  @IsOptional()
  @IsUUID()
  customerId?: string;

  @IsOptional()
  @IsUUID()
  vendorId?: string;

  @IsOptional()
  @IsUUID()
  taxTypeId?: string;

  @IsOptional()
  @IsUUID()
  chargeCodeId?: string;

  @IsOptional()
  @IsEnum(JournalSourceType)
  sourceType?: JournalSourceType;

  @IsOptional()
  @Type(() => Number)
  @IsInt()
  @Min(1)
  page?: number = 1;

  @IsOptional()
  @Type(() => Number)
  @IsInt()
  @Min(1)
  @Max(200)
  pageSize?: number = 50;
}
