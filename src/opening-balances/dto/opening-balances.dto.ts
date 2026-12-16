import {
  OpeningBalanceDirection,
  OpeningBalanceStatus,
  OpeningBalanceType,
} from '@prisma/client';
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

export class CreateOpeningBalanceDto {
  @IsEnum(OpeningBalanceType)
  balanceType!: OpeningBalanceType;

  @IsDateString()
  asOfDate!: string;

  @IsOptional()
  @IsDateString()
  dueDate?: string;

  @IsUUID()
  glAccountId!: string;

  @IsUUID()
  offsetAccountId!: string;

  @IsOptional()
  @IsUUID()
  customerId?: string;

  @IsOptional()
  @IsUUID()
  vendorId?: string;

  @IsOptional()
  @Transform(({ value }: { value: unknown }) =>
    typeof value === 'string' ? value.trim() || undefined : value,
  )
  @IsString()
  @MaxLength(100)
  referenceNo?: string;

  @IsOptional()
  @IsEnum(OpeningBalanceDirection)
  direction?: OpeningBalanceDirection;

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
  notes?: string;
}

export class UpdateOpeningBalanceDto {
  @IsOptional()
  @IsDateString()
  asOfDate?: string;

  @IsOptional()
  @IsDateString()
  dueDate?: string | null;

  @IsOptional()
  @IsUUID()
  glAccountId?: string;

  @IsOptional()
  @IsUUID()
  offsetAccountId?: string;

  @IsOptional()
  @IsUUID()
  customerId?: string | null;

  @IsOptional()
  @IsUUID()
  vendorId?: string | null;

  @IsOptional()
  @Transform(({ value }: { value: unknown }) =>
    typeof value === 'string' ? value.trim() || null : value,
  )
  @IsString()
  @MaxLength(100)
  referenceNo?: string | null;

  @IsOptional()
  @IsEnum(OpeningBalanceDirection)
  direction?: OpeningBalanceDirection;

  @IsOptional()
  @IsUUID()
  currencyId?: string;

  @IsOptional()
  @Type(() => Number)
  @IsNumber({ maxDecimalPlaces: 6 })
  @Min(0.000001)
  exchangeRate?: number;

  @IsOptional()
  @Type(() => Number)
  @IsNumber({ maxDecimalPlaces: 4 })
  @Min(0.01)
  amount?: number;

  @IsOptional()
  @Transform(({ value }: { value: unknown }) =>
    typeof value === 'string' ? value.trim() || null : value,
  )
  @IsString()
  notes?: string | null;
}

export class ListOpeningBalancesQueryDto {
  @IsOptional()
  @IsEnum(OpeningBalanceType)
  balanceType?: OpeningBalanceType;

  @IsOptional()
  @IsEnum(OpeningBalanceStatus)
  status?: OpeningBalanceStatus;

  @IsOptional()
  @IsString()
  search?: string;
}
