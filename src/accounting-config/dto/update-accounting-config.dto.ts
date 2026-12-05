import { IsInt, IsOptional, IsUUID, Max, Min, ValidateIf } from 'class-validator';

export class UpdateAccountingConfigDto {
  @IsOptional()
  @IsUUID()
  baseCurrencyId?: string;

  @IsOptional()
  @ValidateIf((_, value) => value !== null && value !== undefined)
  @IsInt()
  @Min(1)
  @Max(12)
  fiscalYearStartMonth?: number | null;

  @IsOptional()
  @IsUUID()
  arControlAccountId?: string;

  @IsOptional()
  @IsUUID()
  apControlAccountId?: string;

  @IsOptional()
  @IsUUID()
  fxGainLossAccountId?: string;

  @IsOptional()
  @IsUUID()
  retainedEarningsAccountId?: string;
}
