import { IsBoolean, IsOptional, IsUUID } from 'class-validator';

export class UpsertVendorCurrencyDto {
  @IsUUID()
  currencyId!: string;

  @IsOptional()
  @IsBoolean()
  isDefault?: boolean;
}
