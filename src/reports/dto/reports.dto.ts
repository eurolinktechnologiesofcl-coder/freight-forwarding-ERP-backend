import { IsDateString, IsEnum, IsOptional, IsUUID } from 'class-validator';
import { JobOperationalStatus } from '@prisma/client';

export class AnalyticsFilterDto {
  @IsOptional()
  @IsDateString()
  fromDate?: string;

  @IsOptional()
  @IsDateString()
  toDate?: string;

  @IsOptional()
  @IsUUID()
  branchId?: string;

  @IsOptional()
  @IsUUID()
  customerId?: string;

  @IsOptional()
  @IsUUID()
  vendorId?: string;

  @IsOptional()
  @IsEnum(JobOperationalStatus)
  jobStatus?: JobOperationalStatus;

  @IsOptional()
  @IsUUID()
  currencyId?: string;
}

export class FinancialReportFilterDto {
  @IsOptional()
  @IsUUID()
  fiscalYearId?: string;

  @IsOptional()
  @IsUUID()
  accountingPeriodId?: string;

  @IsOptional()
  @IsDateString()
  fromDate?: string;

  @IsOptional()
  @IsDateString()
  toDate?: string;

  @IsOptional()
  @IsDateString()
  asOfDate?: string;

  @IsOptional()
  @IsUUID()
  branchId?: string;

  @IsOptional()
  @IsUUID()
  currencyId?: string;
}

export enum ArReportType {
  MASTER_LISTING = 'MASTER_LISTING',
  DETAILED_LEDGER = 'DETAILED_LEDGER',
  SOA_CURRENCY = 'SOA_CURRENCY',
  SOA_OUTSTANDING = 'SOA_OUTSTANDING',
  AGE_ANALYSIS = 'AGE_ANALYSIS',
  CREDIT_BALANCE = 'CREDIT_BALANCE',
  TRANSACTIONS_LIST = 'TRANSACTIONS_LIST',
  CANCELLED_SAME_DAY = 'CANCELLED_SAME_DAY',
}

export enum ArAgeingMode {
  CURRENT = 'CURRENT',
  AUDIT = 'AUDIT',
  AS_ON_DATE = 'AS_ON_DATE',
}

export class ArReportFilterDto {
  @IsOptional()
  @IsEnum(ArReportType)
  reportType?: ArReportType;

  @IsOptional()
  @IsEnum(ArAgeingMode)
  ageingMode?: ArAgeingMode;

  @IsOptional()
  @IsUUID()
  customerId?: string;

  @IsOptional()
  @IsUUID()
  currencyId?: string;

  @IsOptional()
  @IsDateString()
  fromDate?: string;

  @IsOptional()
  @IsDateString()
  toDate?: string;

  @IsOptional()
  @IsDateString()
  asOfDate?: string;
}

export enum ApReportType {
  MASTER_LISTING = 'MASTER_LISTING',
  AGE_ANALYSIS = 'AGE_ANALYSIS',
  DETAILED_LEDGER = 'DETAILED_LEDGER',
  SOA_DAILY_CURRENCY = 'SOA_DAILY_CURRENCY',
  TRANSACTIONS_LIST = 'TRANSACTIONS_LIST',
  DEBIT_BALANCE = 'DEBIT_BALANCE',
  CONSOLIDATED_SOA = 'CONSOLIDATED_SOA',
}

export enum ApAgeingMode {
  AUDIT = 'AUDIT',
  CURRENCY_CONVERSION = 'CURRENCY_CONVERSION',
}

export class ApReportFilterDto {
  @IsOptional()
  @IsEnum(ApReportType)
  reportType?: ApReportType;

  @IsOptional()
  @IsEnum(ApAgeingMode)
  ageingMode?: ApAgeingMode;

  @IsOptional()
  @IsUUID()
  vendorId?: string;

  @IsOptional()
  @IsUUID()
  currencyId?: string;

  @IsOptional()
  @IsDateString()
  fromDate?: string;

  @IsOptional()
  @IsDateString()
  toDate?: string;

  @IsOptional()
  @IsDateString()
  asOfDate?: string;
}
