import { TransportMode } from '@prisma/client';
import { Transform, Type } from 'class-transformer';
import {
  IsArray,
  IsEnum,
  IsInt,
  IsNotEmpty,
  IsNumber,
  IsOptional,
  IsString,
  IsUUID,
  MaxLength,
  Min,
  ValidateIf,
  ValidateNested,
} from 'class-validator';
import { PackageDimensionItemDto } from '../../leads/dto/package-dimension-item.dto.js';

export class CreateEnquiryDto {
  @Transform(({ value }: { value: unknown }) =>
    typeof value === 'string' ? value.trim().toUpperCase() : value,
  )
  @IsString()
  @IsNotEmpty()
  @MaxLength(40)
  enquiryNo!: string;

  @IsOptional()
  @IsEnum(TransportMode)
  mode?: TransportMode;

  @ValidateIf(
    (o: CreateEnquiryDto) =>
      !o.leadId || (o.customerId !== undefined && o.customerId !== null),
  )
  @IsUUID()
  customerId?: string | null;

  @IsOptional()
  @ValidateIf((_, value: unknown) => value !== null)
  @IsUUID()
  leadId?: string | null;

  @IsOptional()
  @IsUUID()
  originPortId?: string;

  @IsOptional()
  @IsUUID()
  destinationPortId?: string;

  @IsOptional()
  @IsUUID()
  incotermId?: string;

  @IsOptional()
  @Transform(({ value }: { value: unknown }) =>
    typeof value === 'string' ? value.trim() || undefined : value,
  )
  @IsString()
  cargoDescription?: string;

  @IsOptional()
  @Transform(({ value }: { value: unknown }) =>
    typeof value === 'string' ? value.trim() || undefined : value,
  )
  @IsString()
  commodityDescription?: string;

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

  @IsOptional()
  @IsUUID()
  assignedToId?: string;
}
