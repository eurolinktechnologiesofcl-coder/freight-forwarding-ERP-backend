import { IsOptional, IsUUID } from 'class-validator';

export class UpdateAgentCoverageDto {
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
