import { IsDateString, IsOptional, IsUUID } from 'class-validator';

export class EffectiveExchangeRateQueryDto {
  @IsUUID()
  fromCurrencyId!: string;

  @IsUUID()
  toCurrencyId!: string;

  @IsOptional()
  @IsDateString()
  asOf?: string;
}
