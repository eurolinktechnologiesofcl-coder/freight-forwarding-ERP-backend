import { CarrierBookingStatus } from '@prisma/client';
import { Transform } from 'class-transformer';
import {
  IsDateString,
  IsEnum,
  IsOptional,
  IsString,
  MaxLength,
} from 'class-validator';

export class UpdateCarrierBookingDto {
  @IsOptional()
  @IsEnum(CarrierBookingStatus)
  status?: CarrierBookingStatus;

  @IsOptional()
  @Transform(({ value }: { value: unknown }) =>
    typeof value === 'string' ? value.trim() : value,
  )
  @IsString()
  @MaxLength(100)
  vesselFlightNo?: string | null;

  @IsOptional()
  @Transform(({ value }: { value: unknown }) =>
    typeof value === 'string' ? value.trim() : value,
  )
  @IsString()
  @MaxLength(100)
  voyage?: string | null;

  @IsOptional()
  @IsDateString()
  etd?: string | null;

  @IsOptional()
  @IsDateString()
  eta?: string | null;
}
