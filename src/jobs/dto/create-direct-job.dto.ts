import { TransportMode } from '@prisma/client';
import { Transform, Type } from 'class-transformer';
import {
  IsEnum,
  IsIn,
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

export const DIRECT_JOB_TYPES = [
  'FEDEX_COURIER',
  'CUSTOMS_CLEARANCE',
  'ROAD_TRUCKING',
] as const;

export type DirectJobType = (typeof DIRECT_JOB_TYPES)[number];

export class CreateDirectJobDto {
  @Transform(({ value }: { value: unknown }) =>
    typeof value === 'string' ? value.trim().toUpperCase() : value,
  )
  @IsString()
  @IsNotEmpty()
  @IsIn(DIRECT_JOB_TYPES, {
    message:
      'jobType must be one of FEDEX_COURIER, CUSTOMS_CLEARANCE, ROAD_TRUCKING',
  })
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
