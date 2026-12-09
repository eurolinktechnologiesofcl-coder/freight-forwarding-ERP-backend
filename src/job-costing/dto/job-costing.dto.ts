import { Transform } from 'class-transformer';
import {
  IsDateString,
  IsNotEmpty,
  IsNumberString,
  IsOptional,
  IsString,
  IsUUID,
  MaxLength,
} from 'class-validator';

export class CreateJobAccrualDto {
  @IsUUID()
  jobId!: string;

  @IsUUID()
  currencyId!: string;

  @IsOptional()
  @IsNumberString()
  exchangeRate?: string;

  @IsDateString()
  accrualDate!: string;

  @IsNumberString()
  amount!: string;

  @IsUUID()
  expenseAccountId!: string;

  @IsUUID()
  accrualAccountId!: string;

  @Transform(({ value }: { value: unknown }) =>
    typeof value === 'string' ? value.trim() : value,
  )
  @IsString()
  @IsNotEmpty()
  @MaxLength(2000)
  reason!: string;
}

export class ReverseJobAccrualDto {
  @Transform(({ value }: { value: unknown }) =>
    typeof value === 'string' ? value.trim() : value,
  )
  @IsString()
  @IsNotEmpty()
  @MaxLength(1000)
  reason!: string;
}

export class ReopenJobDto {
  @Transform(({ value }: { value: unknown }) =>
    typeof value === 'string' ? value.trim() : value,
  )
  @IsString()
  @IsNotEmpty()
  @MaxLength(2000)
  reason!: string;
}
