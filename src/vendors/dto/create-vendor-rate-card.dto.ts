import { TransportMode } from '@prisma/client';
import { Transform } from 'class-transformer';
import {
  IsDateString,
  IsEnum,
  IsOptional,
  IsString,
  IsUUID,
  Matches,
} from 'class-validator';

export class CreateVendorRateCardDto {
  @IsUUID()
  vendorId!: string;

  @IsUUID()
  chargeCodeId!: string;

  @IsUUID()
  currencyId!: string;

  @IsOptional()
  @IsUUID()
  originPortId?: string | null;

  @IsOptional()
  @IsUUID()
  destinationPortId?: string | null;

  @IsOptional()
  @IsEnum(TransportMode)
  mode?: TransportMode | null;

  @IsOptional()
  @IsUUID()
  containerTypeId?: string | null;

  @Transform(({ value }: { value: unknown }) => {
    if (typeof value === 'number') {
      return Number.isFinite(value) ? String(value) : value;
    }
    if (typeof value === 'string') {
      return value.trim();
    }
    return value;
  })
  @IsString()
  @Matches(/^\d{1,14}(\.\d{1,4})?$/, {
    message:
      'rate must be a non-negative decimal with up to 14 integer digits and 4 decimal places',
  })
  rate!: string;

  @IsDateString()
  validFrom!: string;

  @IsOptional()
  @IsDateString()
  validTo?: string | null;

  @IsOptional()
  @Transform(({ value }: { value: unknown }) =>
    typeof value === 'string' ? value.trim() : value,
  )
  @IsString()
  notes?: string | null;
}
