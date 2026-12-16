import { CashBookEntryType, CashBookStatus } from '@prisma/client';
import { Transform, Type } from 'class-transformer';
import {
  IsDateString,
  IsEnum,
  IsNumber,
  IsOptional,
  IsString,
  IsUUID,
  MaxLength,
  Min,
} from 'class-validator';

export class CreateCashBookEntryDto {
  @IsEnum(CashBookEntryType)
  entryType!: CashBookEntryType;

  @IsDateString()
  entryDate!: string;

  @IsOptional()
  @IsDateString()
  valueDate?: string;

  @IsOptional()
  @Transform(({ value }: { value: unknown }) =>
    typeof value === 'string' ? value.trim() || undefined : value,
  )
  @IsString()
  @MaxLength(80)
  chequeNo?: string;

  @IsOptional()
  @Transform(({ value }: { value: unknown }) =>
    typeof value === 'string' ? value.trim() || undefined : value,
  )
  @IsString()
  @MaxLength(150)
  bankName?: string;

  @IsUUID()
  cashOrBankGlAccountId!: string;

  @IsUUID()
  offsetGlAccountId!: string;

  @IsOptional()
  @IsUUID()
  jobId?: string;

  @IsOptional()
  @Transform(({ value }: { value: unknown }) =>
    typeof value === 'string' ? value.trim() || undefined : value,
  )
  @IsString()
  @MaxLength(100)
  requisitionRef?: string;

  @IsOptional()
  @IsUUID()
  customerId?: string;

  @IsOptional()
  @IsUUID()
  vendorId?: string;

  @IsUUID()
  currencyId!: string;

  @IsOptional()
  @Type(() => Number)
  @IsNumber({ maxDecimalPlaces: 6 })
  @Min(0.000001)
  exchangeRate?: number;

  @Type(() => Number)
  @IsNumber({ maxDecimalPlaces: 4 })
  @Min(0.01)
  amount!: number;

  @IsOptional()
  @Transform(({ value }: { value: unknown }) =>
    typeof value === 'string' ? value.trim() || undefined : value,
  )
  @IsString()
  @MaxLength(100)
  referenceNo?: string;

  @IsOptional()
  @Transform(({ value }: { value: unknown }) =>
    typeof value === 'string' ? value.trim() || undefined : value,
  )
  @IsString()
  remarks?: string;
}

export class ListCashBookQueryDto {
  @IsOptional()
  @IsEnum(CashBookEntryType)
  entryType?: CashBookEntryType;

  @IsOptional()
  @IsEnum(CashBookStatus)
  status?: CashBookStatus;

  @IsOptional()
  @IsUUID()
  cashOrBankGlAccountId?: string;

  @IsOptional()
  @IsUUID()
  jobId?: string;

  @IsOptional()
  @IsString()
  search?: string;
}

export class CreateBankReconciliationDto {
  @IsUUID()
  bankGlAccountId!: string;

  @IsDateString()
  statementDate!: string;

  @Type(() => Number)
  @IsNumber({ maxDecimalPlaces: 4 })
  statementClosingBalance!: number;

  @IsOptional()
  @IsString()
  notes?: string;
}
