import { IsOptional, IsUUID } from 'class-validator';

export class CreateVendorCoverageDto {
  @IsUUID()
  countryId!: string;

  @IsOptional()
  @IsUUID()
  stateId?: string | null;

  @IsOptional()
  @IsUUID()
  cityId?: string | null;
}
