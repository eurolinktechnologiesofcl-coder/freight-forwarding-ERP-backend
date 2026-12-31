import { Type } from 'class-transformer';
import {
  IsInt,
  IsNumber,
  IsOptional,
  IsPositive,
  IsString,
  IsUUID,
  MaxLength,
  Min,
  ValidateIf,
} from 'class-validator';

export class QuotationLineInputDto {
  @Type(() => Number)
  @IsInt()
  @Min(1)
  lineNo!: number;

  @IsUUID()
  chargeCodeId!: string;

  @IsOptional()
  @ValidateIf((_, value: unknown) => value !== null)
  @IsString()
  @MaxLength(255)
  description?: string | null;

  @IsOptional()
  @ValidateIf((_: unknown, value: unknown) => value !== null && value !== '')
  @IsString()
  @MaxLength(40)
  basis?: string | null;

  @Type(() => Number)
  @IsNumber({ maxDecimalPlaces: 4 })
  @IsPositive()
  quantity!: number;

  @Type(() => Number)
  @IsNumber({ maxDecimalPlaces: 4 })
  @Min(0)
  unitPrice!: number;

  @IsOptional()
  @ValidateIf((_, value: unknown) => value !== null)
  @IsUUID()
  taxTypeId?: string | null;
}
