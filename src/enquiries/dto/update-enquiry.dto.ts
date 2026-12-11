import { TransportMode } from '@prisma/client';
import { Transform, Type } from 'class-transformer';
import {
  IsArray,
  IsEnum,
  IsInt,
  IsNumber,
  IsOptional,
  IsString,
  IsUUID,
  Min,
  ValidateIf,
  ValidateNested,
} from 'class-validator';
import { PackageDimensionItemDto } from '../../leads/dto/package-dimension-item.dto.js';

export class UpdateEnquiryDto {
  @IsOptional()
  @IsEnum(TransportMode)
  mode?: TransportMode;

  @IsOptional()
  @ValidateIf((_, value: unknown) => value !== null)
  @IsUUID()
  customerId?: string | null;

  @IsOptional()
  @ValidateIf((_, value: unknown) => value !== null)
  @IsUUID()
  originPortId?: string | null;

  @IsOptional()
  @ValidateIf((_, value: unknown) => value !== null)
  @IsUUID()
  destinationPortId?: string | null;

  @IsOptional()
  @ValidateIf((_, value: unknown) => value !== null)
  @IsUUID()
  incotermId?: string | null;

  @IsOptional()
  @Transform(({ value }: { value: unknown }) => {
    if (value === null) return null;
    if (typeof value === 'string') {
      const trimmed = value.trim();
      return trimmed.length === 0 ? null : trimmed;
    }
    return value;
  })
  @ValidateIf((_, value: unknown) => value !== null)
  @IsString()
  cargoDescription?: string | null;

  @IsOptional()
  @Transform(({ value }: { value: unknown }) => {
    if (value === null) return null;
    if (typeof value === 'string') {
      const trimmed = value.trim();
      return trimmed.length === 0 ? null : trimmed;
    }
    return value;
  })
  @ValidateIf((_, value: unknown) => value !== null)
  @IsString()
  commodityDescription?: string | null;

  @IsOptional()
  @ValidateIf((_, value: unknown) => value !== null && value !== '')
  @Type(() => Number)
  @IsNumber()
  @Min(0)
  weight?: number | null;

  @IsOptional()
  @ValidateIf((_, value: unknown) => value !== null && value !== '')
  @Type(() => Number)
  @IsInt()
  @Min(1)
  packageCount?: number | null;

  @IsOptional()
  @ValidateIf((_, value: unknown) => value !== null)
  @IsArray()
  @ValidateNested({ each: true })
  @Type(() => PackageDimensionItemDto)
  packageDimensions?: PackageDimensionItemDto[] | null;
}
