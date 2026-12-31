import { Transform, Type } from 'class-transformer';
import {
  IsArray,
  IsDateString,
  IsNotEmpty,
  IsNumber,
  IsOptional,
  IsPositive,
  IsString,
  IsUUID,
  MaxLength,
  Min,
  ValidateIf,
  ValidateNested,
} from 'class-validator';
import { QuotationLineInputDto } from './quotation-line-input.dto.js';

export class CreateQuotationDto {
  @Transform(({ value }: { value: unknown }) =>
    typeof value === 'string' ? value.trim().toUpperCase() : value,
  )
  @IsString()
  @IsNotEmpty()
  @MaxLength(40)
  quotationNo!: string;

  @IsUUID()
  enquiryId!: string;

  @IsOptional()
  @ValidateIf((_, value: unknown) => value !== null)
  @IsUUID()
  customerId?: string | null;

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
  @ValidateIf((_, value: unknown) => value !== null)
  @IsUUID()
  costingVersionId?: string | null;

  @IsOptional()
  @ValidateIf((_, value: unknown) => value !== null)
  @IsUUID()
  documentTemplateId?: string | null;

  @IsUUID()
  currencyId!: string;

  @IsOptional()
  @Type(() => Number)
  @IsNumber({ maxDecimalPlaces: 6 })
  @IsPositive()
  exchangeRateSnapshot?: number;

  @IsDateString()
  validUntil!: string;

  @IsOptional()
  @ValidateIf((_: unknown, value: unknown) => value !== null)
  @IsString()
  termsAndConditions?: string | null;

  @IsOptional()
  @ValidateIf((_, value: unknown) => value !== null && value !== '')
  @Type(() => Number)
  @IsNumber()
  @Min(0)
  chargeableWeight?: number | null;

  @IsOptional()
  @ValidateIf((_, value: unknown) => value !== null && value !== '')
  @Type(() => Number)
  @IsNumber()
  @Min(0)
  courierCharges?: number | null;

  @IsOptional()
  @IsArray()
  @ValidateNested({ each: true })
  @Type(() => QuotationLineInputDto)
  lines?: QuotationLineInputDto[];
}
