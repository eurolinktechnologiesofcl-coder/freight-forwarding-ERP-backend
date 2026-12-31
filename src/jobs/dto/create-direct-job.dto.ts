import { TransportMode } from '@prisma/client';
import { Transform, Type } from 'class-transformer';
import {
  IsEnum,
  IsNotEmpty,
  IsNumber,
  IsObject,
  IsOptional,
  IsPositive,
  IsString,
  IsUUID,
  MaxLength,
  ValidateIf,
} from 'class-validator';

export class CreateDirectJobDto {
  @Transform(({ value }: { value: unknown }) =>
    typeof value === 'string' ? value.trim().toUpperCase() : value,
  )
  @IsString()
  @IsNotEmpty()
  @MaxLength(40)
  jobType!: string;

  @IsUUID()
  customerId!: string;

  @IsEnum(TransportMode)
  mode!: TransportMode;

  @IsUUID()
  currencyId!: string;

  @IsOptional()
  @Type(() => Number)
  @IsNumber({ maxDecimalPlaces: 6 })
  @IsPositive()
  exchangeRateSnapshot?: number;

  @IsOptional()
  @ValidateIf((_: unknown, value: unknown) => value !== null && value !== '')
  @IsUUID()
  originPortId?: string | null;

  @IsOptional()
  @ValidateIf((_: unknown, value: unknown) => value !== null && value !== '')
  @IsUUID()
  destinationPortId?: string | null;

  @Transform(({ value }: { value: unknown }) =>
    typeof value === 'string' ? value.trim() : value,
  )
  @IsString()
  @IsNotEmpty()
  @MaxLength(200)
  originText!: string;

  @Transform(({ value }: { value: unknown }) =>
    typeof value === 'string' ? value.trim() : value,
  )
  @IsString()
  @IsNotEmpty()
  @MaxLength(200)
  destinationText!: string;

  @IsOptional()
  @IsObject()
  directDetails?: Record<string, unknown> | null;
}
