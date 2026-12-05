import { Transform, Type } from 'class-transformer';
import {
  ArrayMinSize,
  IsArray,
  IsBoolean,
  IsDateString,
  IsNotEmpty,
  IsNumberString,
  IsOptional,
  IsString,
  IsUUID,
  MaxLength,
  ValidateNested,
} from 'class-validator';

export class JournalLineInputDto {
  @IsUUID()
  accountId!: string;

  @IsOptional()
  @IsString()
  @Transform(({ value }: { value: unknown }) =>
    typeof value === 'string' ? value.trim() : value,
  )
  @MaxLength(300)
  description?: string;

  @IsNumberString()
  debitAmount!: string;

  @IsNumberString()
  creditAmount!: string;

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
}

export class CreateJournalDto {
  @IsDateString()
  entryDate!: string;

  @IsUUID()
  fiscalYearId!: string;

  @IsUUID()
  accountingPeriodId!: string;

  @IsOptional()
  @IsUUID()
  branchId?: string;

  @IsUUID()
  currencyId!: string;

  @IsOptional()
  @IsNumberString()
  exchangeRate?: string;

  @IsOptional()
  @IsUUID()
  exchangeRateId?: string;

  @IsOptional()
  @IsBoolean()
  isManualRateOverride?: boolean;

  @Transform(({ value }: { value: unknown }) =>
    typeof value === 'string' ? value.trim() : value,
  )
  @IsString()
  @IsNotEmpty()
  @MaxLength(2000)
  description!: string;

  @IsArray()
  @ArrayMinSize(2)
  @ValidateNested({ each: true })
  @Type(() => JournalLineInputDto)
  lines!: JournalLineInputDto[];
}
