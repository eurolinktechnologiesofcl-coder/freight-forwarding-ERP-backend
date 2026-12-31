import { IsBoolean, IsOptional, IsUUID, ValidateIf } from 'class-validator';

export class CreateVendorCoverageDto {
  @IsOptional()
  @IsBoolean()
  allCountries?: boolean;

  @ValidateIf((o) => !o.allCountries)
  @IsUUID()
  countryId?: string | null;

  @IsOptional()
  @IsUUID()
  stateId?: string | null;

  @IsOptional()
  @IsUUID()
  cityId?: string | null;
}
