import { Type } from 'class-transformer';
import {
  IsArray,
  IsDateString,
  IsNumber,
  IsOptional,
  IsPositive,
  IsString,
  IsUUID,
  Min,
  ValidateIf,
  ValidateNested,
} from 'class-validator';
import { QuotationLineInputDto } from './quotation-line-input.dto.js';

export class UpdateQuotationVersionDto {
  @IsOptional()
  @ValidateIf((_, value: unknown) => value !== null)
  @IsUUID()
  costingVersionId?: string | null;

  @IsOptional()
  @ValidateIf((_, value: unknown) => value !== null)
  @IsUUID()
  documentTemplateId?: string | null;

  @IsOptional()
  @IsUUID()
  currencyId?: string;

  @IsOptional()
  @Type(() => Number)
  @IsNumber({ maxDecimalPlaces: 6 })
  @IsPositive()
  exchangeRateSnapshot?: number;

  @IsOptional()
  @IsDateString()
  validUntil?: string;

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
