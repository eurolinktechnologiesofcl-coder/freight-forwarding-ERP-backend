import { IsOptional, IsUUID } from 'class-validator';

export class UpdateVendorCoverageDto {
  @IsOptional()
  @IsUUID()
  countryId?: string;

  @IsOptional()
  @IsUUID()
  stateId?: string | null;

  @IsOptional()
  @IsUUID()
  cityId?: string | null;
}
