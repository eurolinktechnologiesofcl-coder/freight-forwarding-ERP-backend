import { Transform } from 'class-transformer';
import {
  IsDateString,
  IsNotEmpty,
  IsNumberString,
  IsOptional,
  IsString,
  IsUUID,
  MaxLength,
  ValidateIf,
} from 'class-validator';

export class CreateExchangeRateDto {
  @IsUUID()
  fromCurrencyId!: string;

  @IsUUID()
  toCurrencyId!: string;

  @IsNumberString()
  @IsNotEmpty()
  rate!: string;

  @IsDateString()
  effectiveFrom!: string;

  @IsOptional()
  @ValidateIf((_, value) => value !== null)
  @IsDateString()
  effectiveTo?: string | null;

  @IsOptional()
  @ValidateIf((_, value) => value !== null)
  @IsString()
  @MaxLength(100)
  @Transform(({ value }) => (typeof value === 'string' ? value.trim() : value))
  source?: string | null;
}
