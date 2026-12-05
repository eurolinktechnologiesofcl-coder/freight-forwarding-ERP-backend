import { IsUUID, ValidateIf } from 'class-validator';

export class SetDefaultVendorCurrencyDto {
  @ValidateIf((_, value: unknown) => value !== null)
  @IsUUID()
  currencyId!: string | null;
}
