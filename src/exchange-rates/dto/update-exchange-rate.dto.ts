import { Transform } from 'class-transformer';
import {
  IsDateString,
  IsNotEmpty,
  IsNumberString,
  IsOptional,
  IsString,
  MaxLength,
  ValidateIf,
} from 'class-validator';

export class UpdateExchangeRateDto {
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

  @IsOptional()
  @IsNumberString()
  @IsNotEmpty()
  rate?: string;
}
