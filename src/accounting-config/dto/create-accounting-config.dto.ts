import { IsInt, IsOptional, IsUUID, Max, Min } from 'class-validator';

export class CreateAccountingConfigDto {
  @IsUUID()
  baseCurrencyId!: string;

  @IsOptional()
  @IsInt()
  @Min(1)
  @Max(12)
  fiscalYearStartMonth?: number;

  @IsUUID()
  arControlAccountId!: string;

  @IsUUID()
  apControlAccountId!: string;

  @IsUUID()
  fxGainLossAccountId!: string;

  @IsUUID()
  retainedEarningsAccountId!: string;
}
