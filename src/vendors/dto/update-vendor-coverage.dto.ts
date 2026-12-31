import { IsBoolean, IsOptional, IsUUID } from 'class-validator';

export class UpdateVendorCoverageDto {
  @IsOptional()
  @IsBoolean()
  allCountries?: boolean;

  @IsOptional()
  @IsUUID()
  countryId?: string | null;

  @IsOptional()
  @IsUUID()
  stateId?: string | null;

  @IsOptional()
  @IsUUID()
  cityId?: string | null;
}
