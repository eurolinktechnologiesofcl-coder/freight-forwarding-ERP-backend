import { TransportMode } from '@prisma/client';
import { Transform, Type } from 'class-transformer';
import {
  IsArray,
  IsEmail,
  IsEnum,
  IsInt,
  IsNotEmpty,
  IsNumber,
  IsObject,
  IsOptional,
  IsString,
  IsUUID,
  MaxLength,
  Min,
  ValidateIf,
  ValidateNested,
} from 'class-validator';
import { PackageDimensionItemDto } from './package-dimension-item.dto.js';

export class CreateLeadDto {
  @IsOptional()
  @ValidateIf((_: unknown, value: unknown) => value !== null && value !== '')
  @IsUUID()
  customerId?: string | null;

  @Transform(({ value }: { value: unknown }) =>
    typeof value === 'string' ? value.trim() : value,
  )
  @IsString()
  @IsNotEmpty()
  @MaxLength(200)
  customerName!: string;

  @IsOptional()
  @Transform(({ value }: { value: unknown }) =>
    typeof value === 'string' ? value.trim() : value,
  )
  @IsString()
  @MaxLength(150)
  contactPerson?: string | null;

  @IsOptional()
  @Transform(({ value }: { value: unknown }) =>
    typeof value === 'string' ? value.trim().toLowerCase() : value,
  )
  @IsEmail()
  @MaxLength(255)
  contactEmail?: string | null;

  @IsOptional()
  @Transform(({ value }: { value: unknown }) =>
    typeof value === 'string' ? value.trim() : value,
  )
  @IsString()
  @MaxLength(50)
  contactPhone?: string | null;

  @IsOptional()
  @ValidateIf((o: CreateLeadDto) => !o.originPortId)
  @Transform(({ value }: { value: unknown }) =>
    typeof value === 'string' ? value.trim() : value,
  )
  @IsString()
  @IsNotEmpty()
  @MaxLength(200)
  origin?: string;

  @IsOptional()
  @ValidateIf((o: CreateLeadDto) => !o.destinationPortId)
  @Transform(({ value }: { value: unknown }) =>
    typeof value === 'string' ? value.trim() : value,
  )
  @IsString()
  @IsNotEmpty()
  @MaxLength(200)
  destination?: string;

  @IsOptional()
  @ValidateIf((_, value: unknown) => value !== null && value !== '')
  @IsUUID()
  originPortId?: string | null;

  @IsOptional()
  @ValidateIf((_, value: unknown) => value !== null && value !== '')
  @IsUUID()
  destinationPortId?: string | null;

  @IsEnum(TransportMode)
  mode!: TransportMode;

  @IsOptional()
  @ValidateIf((_, value: unknown) => value !== null)
  @IsUUID()
  incotermId?: string | null;

  @IsOptional()
  @Transform(({ value }: { value: unknown }) =>
    typeof value === 'string' ? value.trim() : value,
  )
  @IsString()
  cargoDescription?: string | null;

  @IsOptional()
  @Transform(({ value }: { value: unknown }) =>
    typeof value === 'string' ? value.trim() : value,
  )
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

  @IsOptional()
  @ValidateIf((_, value: unknown) => value !== null)
  @IsObject()
  operationsDetails?: Record<string, unknown> | null;

  @IsOptional()
  @Transform(({ value }: { value: unknown }) =>
    typeof value === 'string' ? value.trim() : value,
  )
  @IsString()
  notes?: string | null;

  @IsUUID()
  countryId!: string;

  @IsOptional()
  @ValidateIf((_: unknown, value: unknown) => value !== null && value !== '')
  @IsUUID()
  originCountryId?: string | null;

  @IsOptional()
  @ValidateIf((_: unknown, value: unknown) => value !== null && value !== '')
  @IsUUID()
  destinationCountryId?: string | null;

  @IsOptional()
  @IsUUID()
  stateId?: string | null;

  @IsOptional()
  @IsUUID()
  cityId?: string | null;

  @IsOptional()
  @IsUUID()
  assignedToId?: string | null;

  @IsOptional()
  @ValidateIf((_: unknown, value: unknown) => value !== null && value !== '')
  @IsUUID()
  salesPersonId?: string | null;

  @IsOptional()
  @Transform(({ value }: { value: unknown }) =>
    typeof value === 'string' ? value.trim() || null : value,
  )
  @IsString()
  @MaxLength(150)
  salesPersonName?: string | null;

  @IsOptional()
  @IsArray()
  @IsUUID(undefined, { each: true })
  selectedVendorIds?: string[];
}
